'use strict';
const {randomUUID}=require('node:crypto');
const {tag,tagOf}=require('./issue.cjs');
const {Notice,visibleMaterial,clip,sensitive,sensitiveReason,contactOnly,redactContacts}=require('./common.cjs');

// 当前引擎只接受本人发起的任务，不支持 Orca 的派发与自动回传。
const delegation=/(?:^|[.:/_-])(?:start_team|create_worker|send_to_worker|send_to_lead|dispatch_worker|spawn_worker|delegate_task|cindy_orca|orca_worker_bridge)(?:$|[.:/_-])/i;
function checkTool(name,args){
  if(delegation.test(name)||(/(?:^|[.:/_-])call_tool$/i.test(name)&&delegation.test(args?.name)))
    throw new Notice('Claude 远程不能再派发子任务，这次没有执行。请直接完成这台电脑上的任务。');
}

// Accept only loopback bridges attached to the current task by Cindy.
// No URL, auth header, session token or arbitrary remote connection from a prompt.
function connect(server,request=fetch){
  if(delegation.test(server?.name))return null;
  let url;try{url=new URL(server.url);}catch{return null;}
  if(server.type!=='http'||!['http:','https:'].includes(url.protocol)||url.username||url.password||
    !['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!server.name)return null;
  const fixed=new Headers();
  for(const h of server.headers||[]){
    if(!h.name||typeof h.value!=='string'||/^(?:host|connection|content-length|transfer-encoding|accept|content-type|mcp-session-id)$/i.test(h.name))return null;
    fixed.set(h.name,h.value);
  }
  const quiet=[...fixed.values(),url.href,url.search].filter(x=>x.length>8);
  for(const x of [...quiet])if(/^Bearer /i.test(x))quiet.push(x.slice(7));
  let session,version='2025-06-18',ready=false;
  async function rpc(method,params,signal,notification=false){
    const id=randomUUID(),headers=new Headers(fixed);
    headers.set('Accept','application/json, text/event-stream');
    headers.set('Content-Type','application/json');
    if(ready||session){headers.set('MCP-Protocol-Version',version);if(session)headers.set('Mcp-Session-Id',session);}
    const payload={jsonrpc:'2.0',method,params,...(notification?{}:{id})};
    const response=await request(url,{method:'POST',headers,signal:AbortSignal.any([signal,AbortSignal.timeout(method==='tools/call'?180000:15000)]),redirect:'error',body:JSON.stringify(payload)});
    const unavailable=method==='tools/call'?'TOOL_FAILED':'TOOLS_EMPTY';
    if(!response.ok){
      await response.body?.cancel().catch(()=>{});
      const e=new Notice('连不上 Cindy 的工具，请检查这个任务的权限。');
      throw response.status>=500?tag(e,unavailable):e;
    }
    if(method==='initialize'){session=response.headers.get('Mcp-Session-Id');if(session)quiet.push(session);}
    if(notification){await response.body?.cancel();return;}
    if(!response.body)throw tag(new Notice('工具没有返回内容。'),unavailable);
    const stream=response.headers.get('Content-Type')?.includes('text/event-stream');
    const decoder=new TextDecoder();let pending='',size=0;
    const check=msg=>{
      if(msg?.id!==id)return;
      if(msg.error||!msg.result){
        const e=new Notice('Cindy 的工具拒绝了，或者出错了。');
        if(msg.error?.code===-32601)throw tag(e,'TOOL_MISSING');
        throw msg.error?.code===-32603?tag(e,unavailable):e;
      }
      return msg.result;
    };
    for await(const chunk of response.body){
      size+=chunk.byteLength;
      if(size>2*1024*1024)throw new Notice('工具返回的内容太大（超过 2 MiB），请缩小范围。');
      pending+=decoder.decode(chunk,{stream:true});
      if(!stream)continue;
      pending=pending.replaceAll('\r\n','\n');
      let nl;
      while((nl=pending.indexOf('\n\n'))!==-1){
        const data=pending.slice(0,nl).split('\n').filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n');
        pending=pending.slice(nl+2);
        if(!data)continue;
        const result=check(JSON.parse(data));if(result)return result;
      }
    }
    if(!stream){const result=check(JSON.parse(pending+decoder.decode()));if(result)return result;}
    throw tag(new Notice('工具返回的内容不完整。'),unavailable);
  }
  async function list(signal){
    if(!ready){
      const cap=await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'ds-workbench',version:require('../ghost.json').version}},signal);
      if(!cap.protocolVersion||!cap.capabilities?.tools)throw tag(new Notice('这个连接没有能用的工具。'),'TOOLS_EMPTY');
      version=cap.protocolVersion;
      await rpc('notifications/initialized',{},signal,true);
      ready=true;
    }
    const tools=[];let cursor,advertised=false;
    for(let i=0;i<12;i++){
      const page=await rpc('tools/list',cursor?{cursor}:{},signal);
      if(page.tools?.length)advertised=true;
      for(const t of page.tools||[]){
        if(!t?.name||typeof t.name!=='string'||t.name.length>180||delegation.test(t.name))continue;
        const info={name:t.name,description:clip(t.description||'',800),inputSchema:t.inputSchema||{type:'object'}};
        if(!sensitive(JSON.stringify(info),quiet))tools.push(info);
      }
      cursor=page.nextCursor;if(!cursor)break;
    }
    return advertised?tools:tag(tools,'TOOLS_EMPTY');
  }
  async function invoke(name,args,signal,secrets=[],skipContacts=false){
    checkTool(name,args);
    const res=await rpc('tools/call',{name,arguments:args},signal);
    const text=res.content?.filter(t=>t.type==='text').map(t=>t.text).join('\n')||JSON.stringify(res.structuredContent||{})||'';
    const protectedValues=Object.assign([...quiet,...secrets],{personal:secrets.personal});
    let reason=sensitiveReason(text,protectedValues);
    // Preserve the server's success/error receipt even when part of its
    // response cannot be returned. Decode JSON escapes before checking it.
    if(secrets.personal){
      let value=text;
      if(/^\s*[\[{]/.test(text)){
        try{
          let hidden=false;
          const decoded=JSON.parse(text,(k,v)=>{
            if(sensitive(k,protectedValues))hidden=true;
            return typeof v==='string'?visibleMaterial(v,protectedValues).text:v;
          });
          value=hidden?'〔返回内容已隐藏〕':JSON.stringify(decoded);
        }catch{/* Plain text starting with a bracket. */}
      }
      const shown=visibleMaterial(value,protectedValues);
      return {ok:!res.isError,text:shown.opaque?'〔已经做完，返回的内容已隐藏〕':shown.text};
    }
    const read=server.name==='cindy_browser'&&name==='call_tool'&&args?.name==='browser'&&args.args?.action==='read';
    const stop=why=>{throw new Notice((read?'网页':'Cindy 工具')+'返回的内容里有敏感内容（'+why+'），已经停下，没有发给模型。');};
    if(reason&&!contactOnly(reason))stop(reason);
    // 先解码结构化结果，识别被 JSON 换行和 Unicode 转义隐藏的内容。
    let clean=text;
    if(/^\s*[\[{]/.test(text)){
      let changed=false;
      try{
        const data=JSON.parse(text,(k,v)=>{
          const keyReason=sensitiveReason(k,protectedValues);
          if(keyReason)stop(keyReason);
          if(typeof v!=='string'&&typeof v!=='number')return v;
          const raw=String(v),why=sensitiveReason(raw,protectedValues);
          if(!why)return v;
          if(!contactOnly(why))stop(why);
          changed=true;reason=why;
          return redactContacts(raw,protectedValues);
        });
        if(changed)clean=JSON.stringify(data);
      }catch(err){
        if(!(err instanceof SyntaxError))throw err;
        // 工具也可直接返回以方括号开头的普通文本。
      }
    }
    if(reason){
      if(!skipContacts){
        const masked=redactContacts(clean,protectedValues);
        if(sensitive(masked,protectedValues))stop(reason);
        return {ok:!res.isError,text:masked};
      }
      if(!read||res.isError||!contactOnly(reason))stop(reason);
      let body;
      try{body=JSON.parse(text);}catch{stop(reason);}
      if(body?.ok!==true||body.action!=='read'||!Array.isArray(body.pages)||!body.pages.length)stop(reason);
      // 仅分离 Cindy 明确返回的独立页面。受限页连同标题、地址和其他字段一起丢弃。
      const skipped=[];
      const pages=body.pages.map((page,i)=>{
        if(page?.ok!==true||typeof page.text!=='string')stop(reason);
        const why=sensitiveReason(page.text,protectedValues)||sensitiveReason(JSON.stringify(page),protectedValues);
        if(!why)return page;
        if(!contactOnly(why))stop(why);
        const note='第 '+(i+1)+' 页（'+why+'）';
        skipped.push(note);
        return {ok:false,skipped:true,note};
      });
      if(!skipped.length)stop(reason);
      const filtered=JSON.stringify({action:'read',pages});
      if(sensitive(filtered,protectedValues))stop(reason);
      return {ok:skipped.length<pages.length,text:filtered,skipped};
    }
    return {ok:!res.isError,text};
  }
  return {server:server.name,list,invoke};
}
function bridge(servers,request){
  const links=(Array.isArray(servers)?servers:[]).map(x=>connect(x,request)).filter(Boolean);
  const known=new Map();
  let loaded=false,failures=0;
  async function discover(find,signal){
    let empty=false;
    if(!loaded){
      const all=await Promise.allSettled(links.map(l=>l.list(signal)));
      // A filter with no matches, policy-filtered tools, and explicit refusals
      // are distinct from a failed handshake or a genuinely empty catalog.
      empty=all.length>0&&all.every(a=>a.status==='fulfilled'?!!tagOf(a.value):
        !!tagOf(a.reason)||a.reason?.name==='TimeoutError'||a.reason instanceof TypeError);
      signal.throwIfAborted();failures=0;
      for(let i=0;i<all.length;i++){
        const a=all[i];if(a.status!=='fulfilled'){failures++;continue;}
        for(const tool of a.value){
          const id='t'+(known.size+1);
          known.set(id,{...tool,id,link:links[i]});
        }
      }
      loaded=known.size>0;
    }
    const query=String(find||'').toLowerCase();
    const matches=[...known.values()].filter(t=>!query||[t.name,t.description,t.link.server,t.id].some(x=>String(x).toLowerCase().includes(query)));
    const items=matches.slice(0,40).map(({id,name,description,link,inputSchema})=>({id,name,server:link.server,description,...(matches.length<=4||query===id?{inputSchema}:{})}));
    const result={ok:true,text:JSON.stringify({count:matches.length,unavailable:failures,items,note:'用 lookup_tools 输入精确编号查看参数结构。'})};
    return empty?tag(result,'TOOLS_EMPTY'):result;
  }
  return {available:links.length>0,discover,get:id=>known.get(id)};
}
module.exports={connect,bridge,checkTool};
