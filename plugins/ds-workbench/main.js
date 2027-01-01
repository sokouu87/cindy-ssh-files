'use strict';
let refreshing;
function refresh(){
  if(refreshing)return refreshing;
  refreshing=(async()=>{
    const item={id:'ds-router',available:false,modes:['default','auto','plan'],defaultMode:'default'};
    try{
      const r=await cindy.node.request({method:'status',params:{},timeoutMs:10000});
      if(r?.ok===false||!r?.result?.supported)throw Error('runtime');
      item.available=true;item.defaultMode=r.result.personal?'auto':'default';item.version=r.result.version;item.models=r.result.models;
      item.accounts={methods:[{id:'api-key',label:'DeepSeek API Key',kind:'secret',secretLabel:'DeepSeek API Key'}]};
    }catch{item.message='请检查 Windows x64 本机运行环境，重新启用 DS 智能协作。';}
    const res=await fetch('/harnesses',{method:'PUT',body:JSON.stringify({harnesses:[item]})});
    if(!res.ok)throw Error('引擎注册失败');
  })().finally(()=>{refreshing=null;});
  return refreshing;
}
function requestRefresh(){refresh().catch(()=>console.warn('DS 引擎尚未注册。'));}
cindy.onHostMessage(msg=>{if(msg.type==='harnesses-refresh-requested')requestRefresh();});
requestRefresh();
if(typeof BroadcastChannel==='function'){
  const channel=new BroadcastChannel('ds-workbench-v2');
  const allowed=new Set(['view','control','report','quota','importReport','dsCheck','check','pick','chooseProject','ensureProject','grant','revoke','makeInvite','newRequest','adminProfile','adminCheck','adminStatus','adminStart','sshView','inspectInvite','inspectReply','provision','pair','finish','node-install']);
  const seen=new Map();
  const chooserErrors=new Set(['CANCELLED','BUSY','RATE_LIMITED','PERMISSION_DENIED','DIR_NOT_FOUND','NOT_DIRECTORY','INVALID_REQUEST','HOST_NOT_READY','UNSUPPORTED']);
  function errorCode(r){
    const code=r?.errorCode||r?.code||r?.error?.errorCode||r?.error?.code||r?.error||r;
    return chooserErrors.has(code)?code:'INTERNAL';
  }
  let selecting=false,nextWorkspace=0;
  async function ensureProject(){
    if(typeof cindy.workspace!=='function')return {state:'UNSUPPORTED'};
    if(selecting)return {state:'BUSY'};
    const now=Date.now();
    if(now<nextWorkspace)return {state:'RATE_LIMITED'};
    nextWorkspace=now+3000;
    selecting=true;
    try{
      // Only the host picker can select a directory. Do not accept a path, a focus request or a call ID from the panel.
      const r=await cindy.workspace({kind:'ensure-session',mode:'pick',title:'本机项目任务'});
      if(r?.ok!==true)return {state:errorCode(r)};
      if(typeof r.created!=='boolean'||typeof r.sessionId!=='string'||!r.sessionId.trim())return {state:'INTERNAL'};
      // The name describes the selection. Cindy may have reused a task in a different worktree.
      const name=typeof r.name==='string'&&r.name.length<=255&&!/[\\/:<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(r.name)?r.name:'';
      return {state:r.created?'created':'reused',name};
    }catch(e){return {state:errorCode(e)};}
    finally{selecting=false;}
  }
  async function run(method,params){
    if(method==='ensureProject')return ensureProject();
    if(method==='chooseProject'||method==='pick'){
      const justPath=method==='chooseProject';
      if(selecting)return {notice:'已有选择窗口，请先处理它。'};
      if(typeof cindy.pick!=='function')return {notice:'请在 Cindy 桌面版新建任务时选择本机文件夹。'};
      let chosen;
      selecting=true;
      try{chosen=await cindy.pick({mode:'directory',title:justPath?'仅查找本机文件夹路径':'选择 Claude 协作目录，核对后再授权'});}
      catch(e){chosen={ok:false,errorCode:errorCode(e)};}
      finally{selecting=false;}
      if(chosen?.ok!==true){
        const code=errorCode(chosen);
        if(code==='CANCELLED')return {cancelled:true};
        return {notice:code==='BUSY'?'已有选择窗口，请先处理它。':code==='RATE_LIMITED'?'操作太快，请稍等 3 秒。':
          code==='PERMISSION_DENIED'?'请核对当前账号和 Cindy 的目录选择权限。':
          code==='UNSUPPORTED'?'此环境不支持选择本机目录，请使用 Cindy 桌面版。':
          code==='DIR_NOT_FOUND'||code==='NOT_DIRECTORY'?'请确认本机文件夹仍可打开。':'未能确认选择结果。请先检查已打开的窗口和当前账号。'};
      }
      if(typeof chosen.path!=='string'||!chosen.path.trim())return {notice:'未获取项目路径，请用 Windows 桌面版。'};
      if(justPath)return {path:chosen.path};
      method='picked';params={path:chosen.path,account:params?.account};
    }
    const response=await cindy.node.request({method,params,timeoutMs:['adminCheck','check'].includes(method)?75000:30000});
    if(!response?.result||response.ok===false)throw Error('worker');
    if(method==='view')requestRefresh();
    return response.result;
  }
  channel.onmessage=({data})=>{
    if(data?.type!=='request'||!allowed.has(data.method)||!/^[a-f0-9-]{36}$/.test(data.id))return;
    const {method,id,params}=data;channel.postMessage({type:'ack',id});
    if(!seen.has(id)){
      if(seen.size>=80)seen.delete(seen.keys().next().value);
      const task=run(method,params||{}).catch(()=>({notice:'面板没有收到确认，请先刷新核对状态。'}));
      seen.set(id,task);setTimeout(()=>{if(seen.get(id)===task)seen.delete(id);},100000);
    }
    seen.get(id).then(result=>channel.postMessage({type:'result',id,result}));
  };
}
