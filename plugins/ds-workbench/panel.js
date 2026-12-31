'use strict';
const $=id=>document.getElementById(id);
const bus=new BroadcastChannel('ds-workbench-v2'),pending=new Map();
let current='desk',pairState={},preview=null,hostPin='',choice=null,checked='',timer,noticeTimer;
const shown=(id,yes=true)=>{$(id).hidden=!yes;};
const set=(id,v)=>{$(id).textContent=v;};
const names={sonnet:'Sonnet',haiku:'Haiku',opus:'Opus',fable:'Fable'};
const routeName=id=>id==='irvine'?'尔湾':'个人 SSH';
const number=n=>String((n||0).toLocaleString('zh-CN'));
function info(msg,error=false){
  clearTimeout(noticeTimer);set('notice',msg);shown('notice',!!msg);
  $('notice').classList.toggle('info',!error);
  if(msg&&!error)noticeTimer=setTimeout(()=>shown('notice',false),9000);
}
function badge(id,msg,ok){set(id,msg);$(id).classList.toggle('ok',!!ok);}
function rpc(method,params={}){
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    const stop=setTimeout(()=>{pending.delete(id);reject(Error('尚未收到插件确认，请先刷新核对状态。'));},method==='check'?80000:38000);
    const send=()=>bus.postMessage({type:'request',method,id,params});
    const retry=setTimeout(()=>{if(pending.has(id)&&!pending.get(id).acked)send();},900);
    pending.set(id,{finish:r=>{
      clearTimeout(stop);clearTimeout(retry);pending.delete(id);
      if(r?.notice)reject(Error(r.notice));else resolve(r);
    }});send();
  });
}
bus.onmessage=({data})=>{
  const hit=pending.get(data?.id);
  if(!hit)return;
  if(data.type==='ack')hit.acked=true;
  if(data.type==='result')hit.finish(data.result);
};
function tab(name){
  current=name;
  for(const id of ['desk','ssh','grant','usage'])shown(id,id===name);
  document.querySelectorAll('nav [data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===name)));
  window.scrollTo(0,0);info('');
}
function side(id){
  shown('invite',id==='invite');shown('join',id==='join');
  document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===id)));
}
async function copy(id){
  const field=$(id);if(!field.value)return;
  try{await navigator.clipboard.writeText(field.value);info('已复制。');}
  catch{field.focus();field.select();info('内容已选中，请按 Ctrl+C 复制。');}
}
function option(value,name){const x=document.createElement('option');x.value=value;x.textContent=name;return x;}
function row(root,title,detail,button){
  const box=document.createElement('div');box.className='item';
  const inner=document.createElement('div'),b=document.createElement('b'),note=document.createElement('p');
  b.textContent=title;note.textContent=detail;inner.append(b,note);box.append(inner);if(button)box.append(button);root.append(box);
}
function usage(data){
  const {projects,day,usage:items,unknown,last}=data;
  badge('grantCount',projects.length+' 个项目',projects.length>0);set('day',day);
  const list=$('grants');list.replaceChildren();
  if(!projects.length)row(list,'还没有授权','本机 DS 照常使用。此时没有项目可以自动咨询 Claude。');
  for(const p of projects){
    const b=document.createElement('button');b.textContent='撤销';b.dataset.action='revoke';b.dataset.key=p.key;
    const count=p.limit==='unlimited'?p.used+' 次 · 每日不限次':p.used+' / '+p.limit+' 次';
    row(list,p.name,routeName(p.site)+' · '+names[p.model]+' · 今日 '+count,b);
  }
  const total=x=>x.input+x.output+x.cacheRead+x.cacheWrite;
  for(const id of ['ds','claude'])set(id==='ds'?'dsTokens':'ccTokens',number(items.filter(x=>x.provider===id).reduce((n,x)=>n+total(x),0)));
  $('counts').replaceChildren();
  if(!items.length)row($('counts'),'今天没有已确认的用量','当前设备按本地日期计数。');
  for(const x of items){
    row($('counts'),(x.provider==='ds'?'DS':'Claude')+' · '+(names[x.model]||x.model)+' · '+x.calls+' 次',
      '输入 '+number(x.input)+'　输出 '+number(x.output)+'　读缓存 '+number(x.cacheRead)+'　写缓存 '+number(x.cacheWrite));
  }
  shown('unknown',unknown>0);
  set('unknown',unknown+' 笔咨询在途或结果未知。保留次数记录，不把缺失用量算成零。');
  set('last',last?'上次咨询 · '+routeName(last.site)+' · '+new Date(last.ts).toLocaleString('zh-CN')+' · '+
    (last.status==='ok'?'收到回复':last.code==='LOGIN_REQUIRED'?'登录已过期，请在新机接入中重新登录本人 Claude':last.code==='DENIED'?'请求被拒绝，请检查 Claude 登录和终端的模型权限':last.status==='not-sent'?'未发送':last.status==='reserved'?'等待回执':'结果未知，未重发'):'');
}
function clearChoice(){choice=null;shown('consent',false);}
function resetModels(){
  clearChoice();checked='';$('model').replaceChildren(option('','请先检测'));$('model').disabled=true;$('pick').disabled=true;
  set('linkNote','读取目录或核验登录不会向 Claude 提问。');
}
function clearPin(){
  hostPin='';$('trust').checked=false;$('finish').disabled=true;shown('confirmFields',false);
  $('renewLogin').checked=false;shown('renewRow',false);
}
function renderSSH(s){
  pairState=s;clearTimeout(timer);
  clearPin();preview=null;
  const phase=s.busy?'busy':s.stage||'blocked';
  const n=({start:1,key:2,reply:3,login:4,ready:4})[phase]||0;
  const labels={start:'输入邀请',key:'继续生成公钥',reply:'核对公钥和回执',login:'登录本人 Claude',ready:'个人 SSH 已配对',busy:'等待本机窗口',blocked:'检查原有配对'};
  set('sshTitle',labels[phase]);badge('sshStep',s.ready?'已配对':n?n+' / 4':s.busy?'进行中':'需检查',s.ready);
  [...$('track').children].forEach((x,i)=>x.classList.toggle('done',i<n));
  set('sshState',s.ready?'已在这台电脑配对，实际提问以回执为准':s.busy?'正在接入':s.stage==='blocked'?'需要核对本机记录':n>1?'接入待继续':'尚未配对');
  const title=s.user?s.user+' @ '+s.address+' · '+s.port:'';
  set('sshInfo',s.busy?'请在刚打开的本机窗口完成操作。结束后这里会自动刷新。':s.reason||title||'独立密钥只留在这台电脑。已有 1.3.0 配对可直接复用。');
  shown('needs',!!s.need);
  set('needText',({platform:'需要 Windows x64。',powershell:'需要 Windows PowerShell。',openssh:'请启用 Windows OpenSSH 客户端。',node:'需要 Windows x64 官方 Node.js 24 以上版本。'})[s.need]||'');
  shown('install',s.need==='node'&&s.winget);
  shown('joinFields',!s.need&&phase==='start');
  shown('pairFields',!s.need&&phase==='key');
  shown('replyFields',!s.need&&phase==='reply');
  shown('sshCheck',s.ready);shown('toGrant',s.ready);
  if(phase==='key'){preview=s;set('pairInfo','此电脑已有未完成的申请，继续使用相同身份。');}
  $('publicLine').value=s.publicKey||'';set('pubFp','新机指纹　'+(s.keyFingerprint||''));
  if((phase==='login'||phase==='ready')&&!s.need){
    hostPin=s.serverFingerprint;shown('confirmFields');set('serverFp','已记录的主机指纹　'+hostPin);
    shown('renewRow');set('finish',s.ready?'打开本机窗口检查或登录':'打开本机窗口完成登录');
  }
  const last=s.last;
  set('sshResult',last&&!last.ok?last.reason:s.ready?'已保存个人 SSH 配对。可随时复查登录，不会重复创建用户。':'');
  if(s.busy)timer=setTimeout(()=>refreshSSH(false).catch(e=>info(e.message,true)),2400);
}
async function refreshSSH(recheck=true){renderSSH(await rpc('sshView',{recheck}));}
async function refresh(){
  const data=await rpc('view');
  set('version',data.version);set('build','本机执行 · 文字顾问');
  const prev=$('account').value;
  $('account').replaceChildren(...data.accounts.map(a=>option(a.id,a.name)));
  if(data.accounts.some(a=>a.id===prev))$('account').value=prev;
  else if(data.current)$('account').value=data.current;
  if(!data.accounts.length)$('account').append(option('','请先在工作台管理账号'));
  badge('ready',data.accounts.length?'已配置账号':'需配置账号',data.accounts.length);
  set('oldState',data.irvine?'已安装 0.20.5，需核对实际提问权限':'没有检测到兼容的 0.20.5 终端');
  if(data.ssh.ready&&(!data.irvine||!checked))$('site').value='ssh';
  renderSSH(data.ssh);usage(data.usage);resetModels();
}
async function action(act,button){
  if(act==='refresh'){await refresh();info('已刷新本机状态。');return;}
  if(act==='settings'){
    const r=await fetch('/harnesses/open-settings',{method:'POST',body:JSON.stringify({id:'ds-router'})});
    if(!r.ok)throw Error('请打开 Cindy 设置 → 模型供应商 → DS 智能协作。');
    return;
  }
  if(act==='dsCheck'){
    const account=$('account').value;
    if(!account)throw Error('请先在「管理 API 账号」中添加账号，然后刷新。');
    const r=await rpc(act,{account});if(!r.models.length)throw Error('账号没有开放当前支持的模型。');
    badge('ready','连接正常',true);info('已连接 '+r.models.join(' / ')+'。');return;
  }
  if(act==='sshRefresh'){await refreshSSH();return;}
  if(act==='check'||act==='old'||act==='sshCheck'){
    const site=act==='old'?'irvine':act==='sshCheck'?'ssh':$('site').value;
    if(act==='check')resetModels();
    const r=await rpc('check',{site});
    const msg=r.note+' '+r.models.map(m=>names[m.id]).join(' / ');
    if(act==='old')set('oldState',msg);
    if(act==='sshCheck')set('sshResult',msg);
    if(act==='check'&&site===$('site').value){
      checked=site;set('linkNote',r.note);
      $('model').replaceChildren(...r.models.map(x=>option(x.id,names[x.id]+' · '+x.effort)));
      $('model').disabled=false;$('pick').disabled=!$('account').value;
    }
    info(msg);return;
  }
  if(act==='pick'){
    if(checked!==$('site').value)throw Error('请先核对连接。');
    const limit=$('unlimited').checked?'unlimited':Number($('limit').value);
    if(limit!=='unlimited'&&(!Number.isInteger(limit)||limit<1||limit>100))throw Error('每天上限需为 1 到 100 的整数。');
    const cfg={site:checked,account:$('account').value,model:$('model').value,limit};
    const r=await rpc('pick');
    if(r.cancelled){clearChoice();info('已取消选择，没有新增授权。');return;}
    choice={...cfg,ticket:r.ticket};
    const cap=limit==='unlimited'?'每日不限次，仍计入 Claude 订阅用量':'每天最多 '+limit+' 次';
    set('choice',r.path);set('policy','将允许这个项目按需把问题和必要片段发送给 '+routeName(cfg.site)+' '+names[cfg.model]+'，'+cap+'。');
    shown('consent');return;
  }
  if(act==='cancelGrant'){clearChoice();return;}
  if(act==='grant'){
    if(!choice)throw Error('请先选择项目。');
    const p=choice;clearChoice();const r=await rpc('grant',p);
    $('unlimited').checked=false;$('limit').disabled=false;
    usage(r.usage);info('已授权。回到这个项目的 DS 任务即可使用。');return;
  }
  if(act==='revoke'){const r=await rpc(act,{key:button.dataset.key});usage(r.usage);info('已撤销，后续咨询将停下。');return;}
  if(act==='makeInvite'){
    const r=await rpc(act,{host:$('host').value,port:$('port').value});
    $('inviteOut').value=r.invite;shown('invitation');return;
  }
  if(act==='provision'){
    const r=await rpc(act,{publicKey:$('pubIn').value});
    set('adminInfo',r.user+'　'+r.keyFingerprint);$('script').value=r.script;shown('admin');return;
  }
  if(act==='inspectInvite'){
    const invite=$('inviteLine').value.trim();const r=await rpc(act,{invite});if(invite!==$('inviteLine').value.trim())return;
    preview={...r,invite};set('pairInfo','核对后将在本机生成独立密钥。目标为 '+r.address+'，端口 '+r.port+'。');shown('pairFields');return;
  }
  if(act==='inspectReply'){
    const receipt=$('receipt').value.trim();
    const r=await rpc(act,{receipt});if(receipt!==$('receipt').value.trim())return;
    clearPin();hostPin=r.serverFingerprint;set('serverFp','管理端主机指纹　'+hostPin);shown('confirmFields');return;
  }
  if(act==='finish'||act==='pair'||act==='node-install'){
    if(act==='finish'&&(!hostPin||!$('trust').checked))throw Error('请先确认主机指纹。');
    if(act==='pair'&&!preview)throw Error('请先核对邀请。');
    const params=act==='finish'?{expected:hostPin,receipt:$('receipt').value.trim(),renewLogin:$('renewLogin').checked}:act==='pair'?{invite:preview.invite}:{};
    renderSSH(await rpc(act,params));return;
  }
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b||b.disabled||b.getAttribute('aria-busy')==='true')return;
  if(b.dataset.tab){tab(b.dataset.tab);if(b.id==='toGrant'){$('site').value='ssh';resetModels();}if(current==='usage')try{const v=await rpc('view');usage(v.usage);}catch(err){info(err.message,true);}return;}
  if(b.dataset.view){side(b.dataset.view);return;}
  if(b.dataset.copy){await copy(b.dataset.copy);return;}
  info('');const old=b.textContent;b.setAttribute('aria-busy','true');
  const later=setTimeout(()=>{b.textContent='等待中…';},350);
  try{await action(b.dataset.action,b);}
  catch(err){info(err.message,true);}
  finally{clearTimeout(later);if(b.textContent==='等待中…')b.textContent=old;b.removeAttribute('aria-busy');}
});
$('trust').onchange=()=>{$('finish').disabled=!$('trust').checked;};
$('inviteLine').oninput=()=>{preview=null;shown('pairFields',false);};
$('receipt').oninput=clearPin;
$('site').onchange=resetModels;
$('account').onchange=()=>{clearChoice();$('pick').disabled=!checked||!$('account').value;};
$('model').onchange=clearChoice;$('limit').oninput=clearChoice;
$('unlimited').onchange=()=>{clearChoice();$('limit').disabled=$('unlimited').checked;};
$('host').oninput=$('port').oninput=()=>shown('invitation',false);
$('pubIn').oninput=()=>{shown('admin',false);$('script').value='';};
refresh().catch(e=>{badge('ready','未连接',false);info(e.message,true);});
