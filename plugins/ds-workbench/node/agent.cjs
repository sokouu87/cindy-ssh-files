'use strict';
const readline=require('node:readline'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {Notice,MODELS,version,folderId,apiKey,hash}=require('./common.cjs');
const {turn,statusError,acceptsLocalOwner}=require('./turn.cjs');
const {bridge}=require('./mcp.cjs');
const {state,personalState}=require('./state.cjs');
const argv=process.argv.slice(2);
const idx=argv.indexOf('--cindy-account-dir');
const accountDir=idx<0?undefined:argv[idx+1];
if(idx>=0&&(!accountDir||!path.isAbsolute(accountDir)||!fs.existsSync(accountDir)||!fs.statSync(accountDir).isDirectory())){
  process.stderr.write('DeepSeek 账号的文件夹打不开。请重新连接这个账号。\n');process.exit(1);
}
const remote=argv.some(arg=>['--cindy-remote-workspace','--cindy-guest-workspace','--cindy-host-tools-only'].includes(arg));
const modes=[{id:'default',name:'每一步都问我'},{id:'auto',name:'自动同意'},{id:'plan',name:'只看不改，先出计划'}];
function config(s){
  const select=(id,name,currentValue,options)=>({id,name,category:id,type:'select',currentValue,options:options.map(x=>({value:x.id,name:x.name}))});
  return [select('model','模型',s.model,MODELS),select('mode','模式',s.mode,modes)];
}
let phase='start',session=null,active=null;
const pending=new Map();
function emit(msg){if(!process.stdout.destroyed)process.stdout.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');}
function update(sessionId,update){emit({method:'session/update',params:{sessionId,update}});}
function cancelPermissions(){for(const finish of [...pending.values()])finish(false);}
function permission(s,signal,toolCall,gate,routine=false){
  const canAsk=()=>s.mode!=='plan'||(routine&&['read','search'].includes(toolCall.kind));
  if(signal.aborted||!canAsk())return Promise.resolve(false);
  const id='perm-'+randomUUID(),epoch=s.permissions;
  return new Promise(resolve=>{
    const onCancel=()=>finish(false);
    function finish(yes){
      pending.delete(id);signal.removeEventListener('abort',onCancel);clearTimeout(timer);
      resolve(yes&&epoch===s.permissions&&canAsk()&&!signal.aborted);
    }
    const timer=setTimeout(onCancel,600000);
    signal.addEventListener('abort',onCancel,{once:true});
    pending.set(id,finish);
    emit({id,method:'session/request_permission',params:{sessionId:s.id,toolCall,
      ...(gate?.turnId?{_meta:{permissionGate:{turnId:gate.turnId,...(routine?{routine:true}:{})}}}:{}),options:[
      {optionId:'allow-once',kind:'allow_once',name:'允许本次'},{optionId:'reject-once',kind:'reject_once',name:'拒绝'}
    ]}});
  });
}
async function handle(x){
  if(!x||x.jsonrpc!=='2.0')return;
  const {method,id,params:p={}}=x;
  if(method===undefined){
    const out=x.result?.outcome;
    pending.get(id)?.(!x.error&&out?.outcome==='selected'&&out.optionId==='allow-once');return;
  }
  const reply=result=>{if(id!=null)emit({id,result});};
  const fail=(message,code=-32602)=>{if(id!=null)emit({id,error:{code,message}});};
  const started=Date.now();
  try{
    if(method==='initialize'&&phase==='start'){
      if(remote||process.platform!=='win32')return fail('只能处理你自己这台 Windows 电脑上的任务，不能用在远程或访客工作区。');
      phase='ready';
      return reply({protocolVersion:1,_meta:{permissionGate:{supported:true}},agentCapabilities:{loadSession:true,sessionCapabilities:{close:{},resume:{}},
        promptCapabilities:{image:!!personalState().personal,audio:false,embeddedContext:false},mcpCapabilities:{http:true,sse:false}},
        authMethods:[],agentInfo:{name:'ds-workbench',title:'Claude 远程',version}});
    }
    if(['session/new','session/load','session/resume'].includes(method)){
      if(phase!=='ready'||!acceptsLocalOwner(p,{opening:true}))return fail('请在这台电脑上新建一个自己的任务。');
      phase='opening';
      let project;
      try{project=folderId(p.cwd);}
      catch{throw new Notice('这个任务的文件夹打不开。请点「返回编辑」，检查文件夹、写好的内容、附件和模型。要换文件夹，就在原来的输入框里选项目。不知道文件夹在哪，到「Claude 远程」的工作台点「只查位置」。');}
      const key=await apiKey(accountDir);
      if(!key){phase='ready';return fail('还没有 DeepSeek 密钥。请到「Claude 远程」的工作台，点「管理 DeepSeek 账号」添加。',-32000);}
      if(phase!=='opening')return fail('任务已经关闭。');
      const account=hash(key),db=personalState(),historyDb=accountDir?state(path.join(accountDir,'ds-history')):db;
      const restoring=method!=='session/new';
      const saved=restoring?await historyDb.loadSession(p.sessionId,project,account,{allowMissing:true}):null;
      const s={id:restoring?p.sessionId:randomUUID(),missingHistory:restoring&&!saved,project,account,key,db,historyDb,history:saved?.history||[],model:saved?.model||MODELS[0].id,
        taskLimits:saved?.taskLimits,solo:saved?.solo===true,permissions:0,mode:db.personal?'auto':'default',bridge:bridge(p.mcpServers)};
      if(!restoring)await historyDb.saveSession(s,{createOnly:true});
      if(phase!=='opening')return fail('任务已经关闭。');
      session=s;phase='open';
      if(method==='session/load'){
        for(const entry of s.history)update(s.id,{sessionUpdate:entry.role==='user'?'user_message_chunk':'agent_message_chunk',content:{type:'text',text:entry.content}});
      }
      return reply({sessionId:s.id,configOptions:config(s),models:{currentModelId:s.model,availableModels:MODELS.map(m=>({modelId:m.id,name:m.name}))},modes:{currentModeId:s.mode,availableModes:modes}});
    }
    if(!session||phase!=='open'||p.sessionId!==session.id)return fail('这个任务还没打开。',-32002);
    const s=session;
    const modelWrite=method==='session/set_model'||(method==='session/set_config_option'&&p.configId==='model');
    if(method==='session/cancel'||method==='session/close')s.cancelEpoch=(s.cancelEpoch||0)+1;
    // 保持切换模型、提问和关闭的接收顺序。模式切换、权限失效和取消必须立即生效。
    if(method==='session/close'||method==='session/prompt'||modelWrite){
      const epoch=s.cancelEpoch;
      while(s.savingModel){
        try{await s.savingModel;}catch(e){if(method==='session/prompt')throw e;}
        if(session!==s||phase!=='open')return fail('这个任务已经关闭。',-32002);
        if(method==='session/prompt'&&s.cancelEpoch!==epoch)return reply({stopReason:'cancelled'});
      }
    }
    if(method==='session/cancel'||method==='session/close'){
      active?.abort();cancelPermissions();
      if(method==='session/close'){phase='ready';session=null;}
      return reply({});
    }
    if(method==='_cindy/invalidateSessionPermissions'){
      s.permissions++;delete s.locations;delete s.namedScope;delete s.continueAt;cancelPermissions();if(p.planMode===true)s.mode='plan';return reply({});
    }
    if(['session/set_config_option','session/set_model','session/set_mode'].includes(method)){
      const key=method==='session/set_model'?'model':method==='session/set_mode'?'mode':p.configId;
      const value=p.value??p.modelId??p.modeId;
      if(key==='mode'&&modes.some(m=>m.id===value)){
        if(value!==s.mode){s.permissions++;delete s.locations;delete s.namedScope;delete s.continueAt;cancelPermissions();s.mode=value;}
      }else if(key==='model'&&MODELS.some(m=>m.id===value)&&!active){
        if(value!==s.model&&!s.missingHistory){
          s.savingModel=s.historyDb.saveSession({...s,model:value});
          try{await s.savingModel;}finally{s.savingModel=null;}
        }
        s.model=value;
      }else return fail('请等这次做完，再换模型或模式。');
      return reply(method==='session/set_config_option'?{configOptions:config(s)}:{});
    }
    if(method!=='session/prompt')return fail('这个操作不支持。',-32601);
    if(active)return fail('上一次还没做完，请稍等。');
    const controller=new AbortController();active=controller;
    const signal=controller.signal;
    let visible=false;
    const send=data=>{
      if(!signal.aborted&&session===s){
        if(data.sessionUpdate==='agent_message_chunk'&&data.content?.text?.trim())visible=true;
        update(s.id,data);
      }
    };
    try{
      const result=await turn(s,p,{send,signal,hasReply:()=>visible,permission:(tool,active=signal,routine=false)=>permission(s,active,tool,p._meta?.permissionGate,routine)});
      return reply(signal.aborted?{stopReason:'cancelled'}:result);
    }catch(e){
      const usage=e.usage?{usage:e.usage}:{};
      if(signal.aborted)return reply({stopReason:'cancelled',...usage});
      send({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'\n\n'+statusError(e)+(e.checkpoint?'\n'+e.checkpoint:'')}});
      return reply({stopReason:e.stopReason||'end_turn',...usage});
    }finally{if(active===controller)active=null;}
  }catch(e){
    if((phase==='opening'||method==='initialize')&&phase!=='closed'&&!remote&&
      !(e instanceof Notice)&&!['ENOENT','ENOTDIR','ABORT_ERR','EACCES','EPERM','LOGIN_REQUIRED'].includes(e?.code)){
      require('./issue.cjs').signalFault('HARNESS_UNAVAILABLE',started);
    }
    if(phase==='opening')phase='ready';
    return fail(statusError(e),-32603);
  }
}
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',line=>{try{void handle(JSON.parse(line));}catch{emit({id:null,error:{code:-32700,message:'看不懂 Cindy 发来的内容。'}});}});
lines.on('close',()=>{phase='closed';active?.abort();cancelPermissions();});
process.stdout.on('error',()=>{active?.abort();cancelPermissions();process.exitCode=1;});
