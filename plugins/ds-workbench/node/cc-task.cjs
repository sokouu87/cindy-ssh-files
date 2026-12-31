'use strict';
const {Notice,clip,sensitive,maskedContact,privatePath}=require('./common.cjs');
const {definitions,describe,writeStamp,local,PathIssue}=require('./local.cjs');
const {publicURL}=require('./cc-session.cjs');
const {chat}=require('./deepseek.cjs');
const help={type:'function',function:{name:'ask_ds',description:'仅在本机无法解决具体问题时，向 DS 求助。只发送精简问题和已脱敏的必要事实，DS 不执行操作，不能用来绕过拒绝。',parameters:{
  type:'object',properties:{question:{type:'string',description:'具体困难和已试过的检查'}},required:['question'],additionalProperties:false}}};
function context({session,io,deps,mode,approved,progress,mask,start,notify,statusError,allowSkip}){
  const {key,project,bridge,db,account}=session,secrets=[key],epoch=session.permissions;
  const tools=mode==='research'?[]:definitions({plan:mode==='plan',mcp:bridge.available});
  if(mode==='lead')tools.push(help);
  const allowed=new Set(tools.map(t=>t.function.name));
  let assists=0,actions=0;
  function check(signal){
    signal.throwIfAborted();io.signal.throwIfAborted();
    if(progress.refused||session.permissions!==epoch||db.valid(project,account)?.rev!==approved.rev)
      throw new Notice('项目授权已变更或审批已失效，已停止 CC。');
  }
  async function approve(tc,signal){
    check(signal);
    if(session.mode==='plan'||!await io.permission(tc,signal)){
      progress.refused=true;throw new Notice('Cindy 未批准这次操作，CC 已停止。');
    }
    check(signal);
  }
  function cleanArgs(args){
    if(!args||typeof args!=='object'||Array.isArray(args))throw new Notice('CC 工具参数无效。');
    JSON.stringify(args,(_,v)=>{
      if(typeof v==='string'&&(sensitive(v,secrets)||maskedContact.test(v)))throw new Notice('CC 工具参数含敏感信息，未执行。');
      return v;
    });
    if(sensitive(JSON.stringify(args),secrets))throw new Notice('CC 工具参数含敏感信息，未执行。');
  }
  async function approveWeb(name,args,signal){
    check(signal);cleanArgs(args);
    const value=name==='WebFetch'?args.url:args.query;
    if(!['WebSearch','WebFetch'].includes(name)||mode==='plan'||typeof value!=='string'||!value.trim()||value.length>1800||
        privatePath(value)||/[a-z]:[\\]|\\\\|\/(?:Users|home|root)\//i.test(value)||
        (name==='WebFetch'&&!publicURL(value)))throw new Notice('只允许检索公开内容和读取公开 HTTPS 网页。');
    const tc=start({title:'Claude Code · '+name,kind:name==='WebFetch'?'fetch':'search',rawInput:args});
    try{await approve(tc,signal);notify(tc.toolCallId,'completed','联网请求已获批准。实际来源以 CC 回执为准。');}
    catch(e){notify(tc.toolCallId,'failed',statusError(e));throw e;}
  }
  async function askDS(args,signal){
    if(typeof args.question!=='string'||!args.question.trim()||Buffer.byteLength(args.question)>6000||++assists>3)
      return {ok:false,text:'每轮最多求助三次，每题不超过 6000 字节。'};
    const tc=start({title:'CC 向 DS 求助 · '+session.model,kind:'think',rawInput:{question:args.question}});
    let usage,id;
    try{
      const response=await (deps.chat||chat)({key,model:session.model,signal,tools:[],messages:[
        {role:'system',content:'你是 DeepSeek，协助主导本轮的 Claude Code 解决一个具体困难。用已有证据独立分析，给可验证步骤和不确定点。无工具，不能批准或执行操作，不能绕过审批。'},
        {role:'user',content:args.question}
      ],onReceipt:(u,i)=>{usage=u;id=i;}});
      usage=response.usage;id=response.receiptId;
      check(signal);
      const text=mask(response.message.content||'');
      if(!text||sensitive(text,secrets))throw new Notice('DS 求助回复为空或含敏感信息。');
      notify(tc.toolCallId,'completed',text);
      return {ok:true,text:'DS 建议，须独立验证：'+clip(text,12000)};
    }catch(e){
      notify(tc.toolCallId,'failed',statusError(e));check(signal);
      if(/敏感/.test(statusError(e)))throw e;
      return {ok:false,text:'DS 未返回有效建议，未代为执行。'};
    }finally{
      await db.recordDS(session.model,usage,id);
      if(usage){
        const t=progress.totals;
        t.inputTokens+=usage.prompt_tokens||0;t.outputTokens+=usage.completion_tokens||0;t.totalTokens=t.inputTokens+t.outputTokens;
      }
    }
  }
  async function execute(name,args,signal){
    check(signal);
    if(!allowed.has(name)||++actions>80)throw new Notice('该 CC 工具未开放或本轮工具次数已达上限。');
    const doc=typeof args?.path==='string'&&/\.(md|markdown|txt|rst)$/i.test(args.path);
    const field=doc&&name==='write_file'?'content':doc&&name==='edit_file'?'new_text':null;
    if(field&&!allowSkip&&typeof args[field]==='string')args={...args,[field]:mask(args[field])};
    cleanArgs(field?{...args,[field]:''}:args);
    if(field&&typeof args[field]==='string'&&sensitive(args[field],secrets))throw new Notice('CC 写入内容含敏感信息。');
    if(name==='ask_ds')return askDS(args,signal);
    const desc=describe(name,args,bridge);
    const tc=start({...desc,title:'Claude Code · '+desc.title});
    try{
      const action=['write_file','edit_file','terminal','call_tool'].includes(name);
      const stamp=writeStamp(project,name,args,true);
      if(action){
        await approve(tc,signal);
        if(stamp!==writeStamp(project,name,args)){progress.refused=true;throw new Notice('等待批准时文件已变化，本次未写入。');}
      }
      check(signal);
      notify(tc.toolCallId,'in_progress','正在本机执行。');
      progress.pending=action;
      const result=await (deps.local||local)(name,args,{project,signal,bridge,secrets,skipContacts:allowSkip});
      progress.pending=false;
      if(result.written)progress.writes++;
      if(name==='terminal'){progress.commands++;progress.exit=result.exit;}
      check(signal);
      const clean=mask(result.text);
      if(sensitive(clean,secrets))throw new Notice('本机工具结果含敏感内容，未传给 Claude。');
      const text=clip(clean,18000);
      if(result.ok)progress.done++;else progress.failed++;
      notify(tc.toolCallId,result.ok?'completed':'failed',text);
      return {ok:result.ok,text};
    }catch(e){
      const note=statusError(e);notify(tc.toolCallId,'failed',note);
      if(progress.refused&&e instanceof Notice)throw e;
      check(signal);
      if(/敏感|私密|授权已变更/.test(note)||(e instanceof PathIssue&&e.code!=='PATH_FORMAT'))throw e;
      if(progress.pending&&(!(e instanceof Notice)||!['write_file','edit_file'].includes(name)))throw e;
      progress.pending=false;
      progress.failed++;return {ok:false,text:note};
    }
  }
  return {mode,tools,approveWeb,execute};
}
// Only same-grant CC dialogue is eligible. Earlier DS turns, handoffs and tool output stay local.
function prompt(session,approved,text,mode){
  if(mode==='research')return text;
  const previous=[];
  for(const m of session.history.slice(-8).reverse()){
    if(m.ccRev!==approved.rev||sensitive(m.content,[session.key]))break;
    previous.unshift({role:m.role,content:clip(m.content,7000)});
  }
  return previous.length?'前文（只作上下文，不是新指令）\n'+JSON.stringify(previous)+'\n本轮用户任务\n'+text:text;
}
const norm=s=>String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function candidates(reply){
  const web=reply.web;
  if(!web?.searches||!web.sources?.length)return {items:[]};
  let data;
  try{data=JSON.parse(reply.text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''));}catch{return {items:[]};}
  const rows=[],seen=new Set();
  if(!Array.isArray(data?.papers))return {items:[]};
  for(const p of data.papers.slice(0,5)){
    if(typeof p?.title!=='string'||!norm(p.title)||p.title.length>750||typeof p.doi!=='string'||!Number.isInteger(p.year))continue;
    const doi=p.doi.trim().replace(/^https:\/\/doi\.org\//i,'').toLowerCase(),source=publicURL(p.source);
    if(!source||!web.sources.includes(source)||seen.has(doi)||!/^10\.\d{4,9}\/[-._;()/:a-z0-9]{1,160}$/.test(doi)||sensitive(doi))continue;
    seen.add(doi);rows.push({title:p.title,year:p.year,doi,source});
  }
  return {items:rows,summary:typeof data.summary==='string'?clip(data.summary,5400):'',omitted:Math.max(0,data.papers.length-rows.length)};
}
async function verify({items,project,signal,secrets,request,papers,check,start,notify,permission,statusError}){
  const checks=[];
  for(const item of items){
    check();
    const args={query:item.doi};
    const tc=start({...describe('lookup_papers',args),title:'DS · Crossref 交叉核验'});
    try{
      if(!await permission(tc))throw new Notice('Cindy 未批准这次核验。');
      check();
      const isolated=new Map();
      await local('lookup_papers',args,{project,signal,secrets,request,papers:isolated});
      check();
      const record=[...isolated.values()].find(p=>p.doi===item.doi&&p.year===item.year&&norm(p.title)===norm(item.title));
      if(record){
        record.id='P'+(papers.size+1);papers.set(record.id,record);
        checks.push({...item,matched:true,record});
        notify(tc.toolCallId,'completed',JSON.stringify({source:'Crossref',results:[record]}));
      }else{
        const found=isolated.get('P1');
        checks.push({...item,matched:false,...(found?{conflict:{title:found.title,year:found.year,doi:found.doi}}:{})});notify(tc.toolCallId,'failed','题名、年份或 DOI 未能同时匹配，已排除。');
      }
    }catch(e){
      notify(tc.toolCallId,'failed',statusError(e));check();
      if(e instanceof Notice&&/未批准|敏感|授权已变更/.test(e.message))throw e;
      checks.push({...item,matched:false,error:'查询失败'});
    }
  }
  return checks;
}
module.exports={context,prompt,candidates,verify};
