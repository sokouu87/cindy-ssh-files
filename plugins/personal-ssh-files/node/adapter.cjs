'use strict';
// A local, text-only Cindy ACP entry. No browser login, personal URL, API key or built-in account.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const typed=id=>typeof id+':'+id;
const localDir=p=>typeof p==='string' && /^[a-z]:[\\/]/i.test(p);
const key=p=>fs.realpathSync.native(p).toLowerCase();
const error=(id,message,code=-32602)=>({jsonrpc:'2.0',id,error:{code,message}});
const askMethods=new Set(['session/new','session/load','session/resume']);
const allowedMethods=new Set(['session/set_config_option','session/set_model','session/set_mode','session/cancel','session/prompt']);
const isId=s=>typeof s==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);

function taskRoot(cwd,base) {
  if (!localDir(cwd)) throw new Error('请选择本机 Windows 项目。');
  const real=fs.realpathSync.native(cwd);
  const folder=real.toLowerCase();
  const installation=key(base);
  const parent=path.relative(folder,installation);
  if (!localDir(real) || !fs.statSync(real).isDirectory() || path.dirname(real)===real ||
      folder===key(os.userInfo().homedir) || folder===installation || folder.startsWith(installation+path.sep) ||
      (parent!=='' && !path.isAbsolute(parent) && parent!=='..' && !parent.startsWith('..'+path.sep)) ||
      real.split(path.sep).some(c=>/^(\.ssh|\.claude|\.git|\.cindy-ssh-files|\.gnupg|\.aws)$/i.test(c)))
    throw new Error('请单独选一个普通项目目录，不能使用盘符根目录、用户主目录或配置目录。');
  return real;
}
function childEnv(rt, source=process.env) {
  const env={};
  for (const k of ['SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramData','COMSPEC','PATHEXT','TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']) {
    if (source[k]) env[k]=source[k];
  }
  const win=env.SystemRoot||'C:\\Windows';
  Object.assign(env,{
    USERPROFILE:os.userInfo().homedir, HOME:os.userInfo().homedir,
    PATH:[path.join(win,'System32'),win,path.join(win,'System32','OpenSSH')].join(';'),
    CLAUDE_CODE_EXECUTABLE:rt.exe, CLAUDE_VPS_CONFIG:rt.connection, CLAUDE_VPS_SSH_MUX:'0',
    CLAUDE_VPS_ACP_DISABLE_MIRROR:'1', CLAUDE_VPS_ACP_MIRROR_DIR:rt.mirror, CLAUDE_CONFIG_DIR:rt.mirror
  });
  return env;
}
function makeGate(cwd,rt) {
  const decisions = new Map(), starting=new Map();
  let session=null;
  function incoming(msg) {
    const send=message=>({send:message});
    const reject=(note,code)=>({reply:msg.id==null?null:error(msg.id,note,code)});
    const p=msg.params||{};
    if (msg.method===undefined) {
      const ids=decisions.get(typed(msg.id));
      if(!ids) return {};
      decisions.delete(typed(msg.id));
      const selected=msg.result?.outcome;
      const outcome=selected?.outcome==='selected' && ids.has(selected.optionId) ?
        {outcome:'selected',optionId:selected.optionId} : {outcome:'cancelled'};
      return send({jsonrpc:'2.0',id:msg.id,result:{outcome}});
    }
    if(msg.method==='initialize') {
      return send({jsonrpc:'2.0',id:msg.id,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
    }
    if(askMethods.has(msg.method)) {
      if(session || starting.size) return reject('一个任务只可打开一个会话。');
      if(!localDir(p.cwd) || key(p.cwd)!==key(cwd)) return reject('请选择与任务一致的本机项目目录。');
      const restore=msg.method!=='session/new';
      if(restore) {
        let previous;
        try {
          if (isId(p.sessionId)) previous=JSON.parse(fs.readFileSync(path.join(rt.mirror,'.mirror-index.json'),'utf8')).sessions?.[p.sessionId]?.localCwd;
        } catch {}
        if (!localDir(previous) || key(previous)!==key(cwd)) return reject('仅能恢复这个项目在当前连接上建立的会话，请新建任务。');
      }
      starting.set(typed(msg.id),restore?p.sessionId:null);
      return send({...msg,params:{cwd,mcpServers:[],...(restore?{sessionId:p.sessionId}:{}),
        _meta:{claudeCode:{options:{allowDangerouslySkipPermissions:false}}}}});
    }
    if(!allowedMethods.has(msg.method)) return reject('本机文件模式不支持这项操作。',-32601);
    if(!session || p.sessionId!==session) return reject('会话不匹配。');
    if(msg.method==='session/prompt') {
      const actor=p._meta?.cindy?.actor?.kind;
      if(actor && actor!=='owner') return reject('仅支持设备本人发起的本机交互任务。');
      if(!Array.isArray(p.prompt) || !p.prompt.length || !p.prompt.every(x=>x?.type==='text' && typeof x.text==='string'))
        return reject('只接收文本。请把要读取的文件放在项目内，再给出相对路径。');
      return send({...msg,params:{sessionId:session,prompt:p.prompt.map(x=>({type:'text',text:x.text}))}});
    }
    if(msg.method==='session/cancel') { decisions.clear(); return send({...msg,params:{sessionId:session}}); }
    if(msg.method==='session/set_mode' && p.modeId!=='default') return reject('请使用默认权限或逐项确认。');
    if(msg.method==='session/set_config_option') {
      if(!['mode','model','effort','reasoning_effort','thought_level','reasoningEffort'].includes(p.configId)
        || typeof p.value!=='string' || (p.configId==='mode' && p.value!=='default')) return reject('仅支持默认权限、模型与思考强度。');
      return send({...msg,params:{sessionId:session,configId:p.configId,value:p.value}});
    }
    return send({...msg,params:msg.method==='session/set_mode'?{sessionId:session,modeId:'default'}:{sessionId:session,modelId:p.modelId}});
  }
  function outgoing(msg) {
    if(!msg.method && starting.has(typed(msg.id))) {
      const old=starting.get(typed(msg.id)); starting.delete(typed(msg.id));
      if(!msg.error) {
        const next=msg.result?.sessionId || old;
        if(!isId(next) || (old && old!==next)) return {reply:error(msg.id,'无法核对会话标识。')};
        session=next;
      }
    }
    if(msg.method==='session/request_permission' && msg.id!=null) {
      const opts=(msg.params?.options||[]).filter(x=>['allow_once','reject_once'].includes(x.kind));
      if(!session || session!==msg.params?.sessionId || !opts.some(x=>x.kind==='allow_once') || !opts.some(x=>x.kind==='reject_once'))
        return {send:{jsonrpc:'2.0',id:msg.id,result:{outcome:{outcome:'cancelled'}}}};
      decisions.set(typed(msg.id),new Set(opts.map(x=>x.optionId)));
      return {reply:{...msg,params:{...msg.params,options:opts}}};
    }
    if(msg.method && msg.id!=null) return {send:error(msg.id,'未启用其他本机能力。',-32601)};
    if(msg.result?.agentCapabilities) {
      delete msg.result.agentCapabilities.sessionCapabilities?.list;
      delete msg.result.agentCapabilities.sessionCapabilities?.fork;
      if(msg.result._meta) delete msg.result._meta.steering;
    }
    return {reply:msg};
  }
  return {incoming,outgoing};
}

function launch(rt, cwd) {
  const gate=makeGate(cwd,rt);
  const app=spawn(rt.acp,[],{cwd,env:childEnv(rt),windowsHide:true,stdio:['pipe','pipe','pipe']});
  const input=createInterface({input:process.stdin,crlfDelay:Infinity});
  const output=createInterface({input:app.stdout,crlfDelay:Infinity});
  const reply=msg=>process.stdout.write(JSON.stringify(msg)+'\n');
  const send=msg=>app.stdin.writable && app.stdin.write(JSON.stringify(msg)+'\n');
  function forward(side,line) {
    let m;
    try {
      m=JSON.parse(line);
      if(!m || typeof m!=='object' || Array.isArray(m)) throw Error();
      const event=gate[side](m);
      if(event.reply && !reply(event.reply)) output.pause();
      if(event.send && !send(event.send)) input.pause();
    } catch {
      if(side==='incoming' && m?.id!=null) reply(error(m.id,'请检查本机目录和请求格式。'));
      else { process.stderr.write('通信内容不完整，请先核对文件再重连。\n'); app.kill(); }
    }
  }
  input.on('line',line=>forward('incoming',line));
  output.on('line',line=>forward('outgoing',line));
  app.stdin.on('drain',()=>input.resume());
  process.stdout.on('drain',()=>output.resume());
  app.stdin.on('error',()=>input.close());
  app.stderr.resume(); // No transport diagnostics, account names or tool output go into Cindy plugin logs.
  input.on('close',()=>{ app.stdin.end(); setTimeout(()=>app.kill(),3500).unref(); });
  app.on('error',()=>{process.stderr.write('未能启动 ACP，请运行 node setup.mjs check。\n');});
  app.on('close',code=>{input.close();process.stdin.pause();process.exitCode=code??1;});
  for(const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>app.kill());
}
module.exports={taskRoot,childEnv,makeGate,launch};
