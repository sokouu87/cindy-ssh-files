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
  const allowed=new Set(['view','control','report','quota','importReport','dsCheck','check','pick','grant','revoke','makeInvite','sshView','inspectInvite','inspectReply','provision','pair','finish','node-install']);
  const seen=new Map();
  async function run(method,params){
    if(method==='pick'){
      const chosen=await cindy.pick({mode:'directory',title:'选择允许咨询 Claude 的项目，核对后再授权'});
      if(!chosen?.ok)return /BUSY|RATE_LIMITED/.test(String(chosen?.code||chosen?.error?.code||''))?{notice:'选择器正忙，请稍后重试。'}:{cancelled:true};
      if(typeof chosen.path!=='string')return {notice:'未获取项目路径，请用 Windows 桌面版。'};
      method='picked';params={path:chosen.path,account:params?.account};
    }
    const response=await cindy.node.request({method,params,timeoutMs:method==='check'?75000:30000});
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
