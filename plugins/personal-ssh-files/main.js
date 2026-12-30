'use strict';
let refreshing;
function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const engine = { id: 'personal-files', available: false, modes: ['default'], defaultMode: 'default' };
    try {
      const answer = await cindy.node.request({ method: 'status', params: {}, timeoutMs: 6000 });
      if (answer?.ok === false || typeof answer?.result?.ready !== 'boolean') throw new Error('status');
      engine.available = answer.result.ready;
      if (!engine.available) engine.message = '请在「插件 → 个人 SSH · 本机文件 → 使用」打开「我来接入」，完成个人配对和检查。';
    } catch {
      engine.message = '未收到文件桥状态。请重新启用插件，打开「使用」里的接入向导后重新检测。';
    }
    const response = await fetch('/harnesses', { method: 'PUT', body: JSON.stringify({ harnesses: [engine] }) });
    if (!response.ok) throw new Error('引擎注册失败');
  })().finally(() => { refreshing = null; });
  return refreshing;
}
cindy.onHostMessage(msg => {
  if (msg.type === 'harnesses-refresh-requested') refresh().catch(() => console.warn('无法刷新引擎。'));
});
refresh().catch(() => console.warn('引擎未注册，请重新启用插件。'));

// Only our own tab shares this origin. This is not exposed as an agent tool.
if (typeof BroadcastChannel === 'function') {
  const bus=new BroadcastChannel('personal-ssh-files-guide-13');
  const allowed=new Set(['view','inspectInvite','inspectReply','provision','pair','finish','sample','node-install','folderList','folderPick','folderConfirm','folderChange']);
  const seen=new Map();
  async function handle(method,params) {
    if(method==='folderPick'){
      // The panel may request the system picker. It can never nominate an absolute path.
      let selection;
      try{selection=await cindy.pick({mode:'directory',title:'选择一个额外文件夹，核对后才会授权'});}
      catch{return {notice:'未能打开系统选择器，请稍后在本机的 Cindy 重试。'}}
      if(!selection?.ok){
        if(/BUSY|RATE_LIMITED/.test(String(selection?.code||selection?.error?.code||'')))return {notice:'选择器正忙，请稍候再试。'};
        return {cancelled:true};
      }
      if(typeof selection.path!=='string')return {notice:'未取得本机目录，请在 Windows 桌面版操作。'};
      method='folderChosen';params={path:selection.path};
    }
    const reply=await cindy.node.request({method,params,timeoutMs:15000});
    if (!reply?.result || reply.ok===false)throw Error('no worker reply');
    const result=reply.result;
    if(method==='view' && !result.busy && !result.notice){
      try {
        if(refreshing)await refreshing;
        await refresh();
      }catch{result.pendingRefresh=true;}
    }
    return result;
  }
  bus.onmessage=({data})=>{
    if(data?.type!=='request'|| !allowed.has(data.method) ||
        typeof data.id!=='string'||!/^[0-9a-f-]{36}$/.test(data.id))return;
    const {id,method,params}=data;
    bus.postMessage({type:'ack',id});
    if(!seen.has(id)){
      if(seen.size>=40)seen.delete(seen.keys().next().value);
      const job=handle(method,params).catch(()=>({notice:'Windows 向导没有应答。请重开插件，先检查当前进度。'}));
      seen.set(id,job);
      setTimeout(()=>{if(seen.get(id)===job)seen.delete(id);},45000);
    }
    seen.get(id).then(result=>bus.postMessage({type:'reply',id,result}));
  };
}
