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
    }catch{item.message='插件没能启动。请确认这是 64 位（x64）的 Windows，再把「Claude 远程」关掉重新启用。';}
    const res=await fetch('/harnesses',{method:'PUT',body:JSON.stringify({harnesses:[item]})});
    if(!res.ok)throw Error('插件没能启动');
  })().finally(()=>{refreshing=null;});
  return refreshing;
}
function requestRefresh(){refresh().catch(()=>console.warn('插件还没有准备好。'));}
cindy.onHostMessage(msg=>{if(msg.type==='harnesses-refresh-requested')requestRefresh();});
requestRefresh();
globalThis.addEventListener?.('online',event=>{
  if(event.isTrusted)cindy.node.request({method:'issueOnline',params:{},timeoutMs:5000}).catch(()=>{});
});
if(typeof BroadcastChannel==='function'){
  const channel=new BroadcastChannel('ds-workbench-v2');
  const allowed=new Set(['view','control','report','quota','importReport','dsCheck','check','pick','chooseProject','ensureProject','grant','revoke','makeInvite','newRequest','adminProfile','adminCheck','adminStatus','adminStart','adminDevices','adminNote','sshView','inspectInvite','inspectReply','provision','pair','finish','node-install']);
  allowed.add('reportIssue');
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
      if(selecting)return {notice:'选择文件夹的窗口已经开着，请先处理那个窗口。'};
      if(typeof cindy.pick!=='function')return {notice:'这里不能选文件夹，请在电脑上的 Cindy 里新建任务时选。'};
      let chosen;
      selecting=true;
      try{chosen=await cindy.pick({mode:'directory',title:justPath?'选一个文件夹，只查它的位置':'选择可以用 Claude 的文件夹，下一步再确认'});}
      catch(e){chosen={ok:false,errorCode:errorCode(e)};}
      finally{selecting=false;}
      if(chosen?.ok!==true){
        const code=errorCode(chosen);
        if(code==='CANCELLED')return {cancelled:true};
        return {notice:code==='BUSY'?'选择文件夹的窗口已经开着，请先处理那个窗口。':code==='RATE_LIMITED'?'点得太快了，请等 3 秒再选。':
          code==='PERMISSION_DENIED'?'没有选文件夹的权限。请检查现在的账号，以及 Cindy 给这个插件的权限。':
          code==='UNSUPPORTED'?'这里不能选文件夹，请在电脑上的 Cindy 里操作。':
          code==='DIR_NOT_FOUND'||code==='NOT_DIRECTORY'?'这个文件夹打不开，请检查它还在不在。':'不知道有没有选成。请先看看弹出的窗口和现在的账号。'};
      }
      if(typeof chosen.path!=='string'||!chosen.path.trim())return {notice:'没有拿到文件夹位置，请在 Windows 电脑上的 Cindy 里操作。'};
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
      const task=run(method,params||{}).catch(()=>({notice:'插件还没有回应。请先点「刷新」看看有没有做成，别急着再点一次。'}));
      seen.set(id,task);setTimeout(()=>{if(seen.get(id)===task)seen.delete(id);},100000);
    }
    seen.get(id).then(result=>channel.postMessage({type:'result',id,result}));
  };
}
