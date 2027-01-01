'use strict';
const $=id=>document.getElementById(id);
const bus=new BroadcastChannel('ds-workbench-v2'),pending=new Map();
let irvineReady=false,current='desk',pairState={},preview=null,hostPin='',choice=null,checked='',timer,noticeTimer;
const shown=(id,yes=true)=>{$(id).hidden=!yes;};
const set=(id,v)=>{$(id).textContent=v;};
const names={other:'其他模型',sonnet:'Sonnet',haiku:'Haiku',opus:'Opus',fable:'Fable'};
const routeName=id=>id==='irvine'?'尔湾':'个人 SSH';
const number=n=>String((n||0).toLocaleString('zh-CN'));
function info(msg,error=false){
  clearTimeout(noticeTimer);set('notice',msg);shown('notice',!!msg);
  $('notice').classList.toggle('info',!error);
  if(msg&&!error)noticeTimer=setTimeout(()=>shown('notice',false),9000);
}
function badge(id,msg,ok){set(id,msg);$(id).classList.toggle('ok',!!ok);}
const pickers=new Set(['ensureProject','chooseProject','pick']);
let lateWorkspace;
function rpc(method,params={},onLate){
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    // A selection can create a task. A missing ACK is not permission to open a second dialog.
    const picker=pickers.has(method),view=projectView;
    const stop=setTimeout(()=>{
      // A native picker can outlive our wait. Only its original view may accept a late result.
      if(onLate&&view===projectView&&pending.get(id)?.acked)lateWorkspace={id,display:onLate};
      pending.delete(id);reject(Error('尚未收到插件确认，请先刷新核对状态。'));
    },picker?300000:['adminCheck','check'].includes(method)?80000:38000);
    const send=()=>bus.postMessage({type:'request',method,id,params});
    const retry=setTimeout(()=>{
      if(!pending.has(id)||pending.get(id).acked)return;
      if(!picker){send();return;}
      clearTimeout(stop);pending.delete(id);reject(Error('插件还未确认，请先核对窗口和侧栏。'));
    },picker?5000:900);
    pending.set(id,{finish:r=>{
      clearTimeout(stop);clearTimeout(retry);pending.delete(id);
      if(r?.notice)reject(Error(r.notice));else resolve(r);
    }});send();
  });
}
bus.onmessage=({data})=>{
  const hit=pending.get(data?.id);
  if(!hit){
    if(lateWorkspace&&data?.id===lateWorkspace.id&&data.type==='result'){
      const {display}=lateWorkspace;lateWorkspace=null;display(data.result);
    }
    return;
  }
  if(data.type==='ack')hit.acked=true;
  if(data.type==='result')hit.finish(data.result);
};
function tab(name){
  if(current!==name){clearProject();if(current==='grant')clearChoice();}
  current=name;
  if(name!=='control'){$('hubCode').value='';shown('hubCodeBox',false);$('manageCode').value='';}
  for(const id of ['desk','ssh','grant','usage','control'])shown(id,id===name);
  document.querySelectorAll('nav [data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===name)));
  window.scrollTo(0,0);info('');
}
function side(id){
  clearProject();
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
  const {projects,last}=data;
  badge('grantCount',projects.length+' 个项目',projects.length>0);
  const list=$('grants');list.replaceChildren();
  if(!projects.length)row(list,'还没有项目记录','配对后可以直接工作。用过的项目会出现在这里。');
  for(const p of projects){
    const b=document.createElement('button');b.textContent='撤销';b.dataset.action='revoke';b.dataset.key=p.key;
    const count=p.limit==='unlimited'?p.used+' 次 · 每日不限次':p.used+' / '+p.limit+' 次';
    row(list,p.name,(p.automatic?'自动 · ':'')+routeName(p.site)+' · '+names[p.model]+(p.ccRole==='lead'?' · CC 主导':p.ccRole==='research'?' · DS 主导，CC 仅联网查文献':p.literature?' · DS 主导，保留原调研授权':' · DS 主导')+' · 今日 '+count+' · '+(p.includeSubdirs?'包含子目录':p.automatic?'按本机默认':'仅此目录'),b);
  }
  set('last',last?'上次咨询 · '+routeName(last.site)+' · '+new Date(last.ts).toLocaleString('zh-CN')+' · '+
    (last.status==='ok'?'收到回复':last.code==='SUBSCRIPTION_LIMIT'?'Claude 订阅已达上限，本次未计入项目额度':last.code==='SUBSCRIPTION_PARTIAL'?'Claude 订阅已达上限，请核对已执行的步骤':last.code==='LOGIN_REQUIRED'?'登录已过期，请在新机接入中重新登录本人 Claude':last.code==='DENIED'?'请求被拒绝，请检查 Claude 登录和终端的模型权限':last.status==='not-sent'?'未发送':last.status==='reserved'?'等待回执':'结果未知，未重发'):'');
}
function clearChoice(){choice=null;shown('consent',false);}
function roleNote(role){
  if(role==='lead')return 'CC 主导。本轮任务、同授权下近期 CC 对话和必要工具结果会发往 Claude。可联网、读写项目、运行 PowerShell、使用 Cindy 工具并按需向 DS 求助。命令可访问项目外，审批沿用 Cindy。文献检索由 DS 用 Crossref 复核。多步操作会消耗更多订阅用量。';
  if(role==='research')return 'CC 联网调研。研究主题发给 Claude，可搜索和读取公开网页。常规任务仍由 DS 负责。';
  return 'DS 主导。Claude 只提供文字建议，按需接收本轮问题和必要片段。';
}
function chooseRole(){
  clearChoice();
  const role=$('ccRole').value;
  set('ccScope',role==='lead'?'CC 执行并检查结果，遇阻请 DS 协助。文献检索由 DS 用 Crossref 复核。':'DS 执行任务，按需请 Claude 提供文字建议。');
  for(const opt of $('model').options){
    if(opt.dataset.effort)opt.textContent=names[opt.value]+' · '+(role==='text'?opt.dataset.effort:opt.dataset.ccEffort);
  }
}
function resetModels(keepRole=false){
  shown('ccOptions',$('site').value==='ssh');
  set('modelTip',$('site').value==='ssh'?'例如「用 Opus 5.6 检查项目」，仅本轮有效。项目默认模型保持不变。说「只用 DS」可跳过 Claude。':'旧尔湾连接仅支持文字咨询，不能锁定具体版本。');
  if(keepRole!==true||$('site').value!=='ssh'){
    $('ccRole').value=$('site').value==='ssh'?'lead':'text';
  }
  chooseRole();
  clearChoice();checked='';$('model').replaceChildren(option('','请先检测'));$('model').disabled=true;$('pick').disabled=true;
  set('linkNote','读取目录或核验登录不会向 Claude 提问。');
}
function clearPin(){
  hostPin='';$('trust').checked=false;$('finish').disabled=true;shown('confirmFields',false);
  $('renewLogin').checked=false;shown('renewRow',false);
}
function renderSSH(s){
  // Pairing changes do not invalidate a local workspace selection on the desk.
  if(current!=='desk'&&pairState.ready!==undefined&&(s.ready!==pairState.ready||!!s.busy!==!!pairState.busy||s.serverFingerprint!==pairState.serverFingerprint)){
    if(folderPending||lateWorkspace)info('接入状态已变化，请先核对原窗口和侧栏。');
    clearProject();
  }
  pairState=s;clearTimeout(timer);
  shown('reuseHost',!!(s.ready&&s.address&&s.port));
  shown('requestBox',false);$('requestOut').value='';
  const single=!!s.ready!==irvineReady;
  shown('siteChoice',!single);
  const site=s.ready?'ssh':'irvine';
  if(single&&$('site').value!==site){$('site').value=site;resetModels();}
  set('loadModels',single?'检查 '+routeName(site)+' 连接':'检查顾问连接');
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
  shown('sshCheck',s.ready);shown('toGrant',s.ready);shown('joinProject',!!s.ready&&!s.busy);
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
  set('version',data.version);set('build','文件、编程与联网');
  set('personalTip',data.personal?(data.ssh.ready?'个人 SSH 已配对。新项目由 CC 主导，遇阻请 DS 协助。':'未完成个人 SSH 配对，当前可用 DS。配对后新项目由 CC 主导。')+'说「只用 DS」可跳过 CC。':'受管设备按主控策略和项目授权协作。');
  const prev=$('account').value;
  $('account').replaceChildren(...data.accounts.map(a=>option(a.id,a.name)));
  if(data.accounts.some(a=>a.id===prev))$('account').value=prev;
  else if(data.current)$('account').value=data.current;
  if(!data.accounts.length)$('account').append(option('','请先在工作台管理账号'));
  badge('ready',data.accounts.length?'已配置账号':'需配置账号',data.accounts.length);
  set('oldState',data.irvine?'已安装 0.20.5，需核对实际提问权限':'没有检测到兼容的 0.20.5 终端');
  irvineReady=!!data.irvine;
  if(data.ssh.ready&&(!data.irvine||!checked))$('site').value='ssh';
  renderSSH(data.ssh);usage(data.usage);resetModels();
}
let meter;
function renderReport(){
  if(!meter)return;
  const {here,peers}=meter,week=$('period').value==='week';
  const label=x=>(x===here?'本机 ':'快照 ')+x.device.slice(0,8);
  const active=[here,...peers].filter(x=>$('device').value==='all'||x.device===$('device').value);
  set('day',week?here.week.slice(5)+' 至 '+here.day.slice(5):here.day);
  set('coverage',active.length+' 台设备 · '+(active.some(x=>x!==here)?'外部快照为手动导入，未核验来源。':'仅含本机已记录的请求。'));
  const sums={ds:0,claude:0},confirmed=new Set(),incomplete=new Set();
  let pendingCount=0,missing=0;
  const list=$('counts');list.replaceChildren();
  for(const device of active){
    const groups=new Map();
    for(const r of device.rows){
      if(!week&&r.day!==here.day)continue;
      const key=r.site+'/'+r.model;
      const g=groups.get(key)||{site:r.site,model:r.model,input:0,output:0,cacheRead:0,cacheWrite:0,calls:0,pending:0,unknown:0};
      for(const k of ['input','output','cacheRead','cacheWrite','calls','pending','unknown'])g[k]+=r[k];
      groups.set(key,g);
      pendingCount+=r.pending;missing+=r.unknown;
      const provider=r.site==='ds'?'ds':'claude';
      if(r.calls)confirmed.add(provider);
      if(r.unknown||r.pending)incomplete.add(provider);
      sums[provider]+=r.input+r.output+r.cacheRead+r.cacheWrite;
    }
    const h=document.createElement('h3');h.textContent=label(device);list.append(h);
    const time=document.createElement('p');time.className='small';
    time.textContent='采集于 '+new Date(device.ts).toLocaleString('zh-CN');list.append(time);
    if(!groups.size)row(list,device.day<here.day?'尚无今日快照':'所选时段暂无记录','未提供的数据不参与汇总。');
    for(const g of groups.values()){
      const site=g.site==='ds'?'DS':g.site==='legacy'?'Claude · 旧版站点未知':g.site==='irvine'?'Claude · 尔湾':'Claude · SSH '+g.site.slice(4);
      row(list,site+' · '+(names[g.model]||g.model)+' · '+g.calls+' 次已确认',
        (g.calls?'输入 '+number(g.input)+'　输出 '+number(g.output)+'　读缓存 '+number(g.cacheRead)+'　写缓存 '+number(g.cacheWrite):'无已确认用量')+
        (g.pending?'　待回执 '+g.pending:'')+(g.unknown?'　未知 '+g.unknown:''));
    }
  }
  const unavailable=active.every(x=>!week&&x.day<here.day);
  for(const id of ['ds','claude']){
    set(id==='ds'?'dsTokens':'ccTokens',unavailable||(!confirmed.has(id)&&incomplete.has(id))?'—':number(sums[id]));
  }
  shown('unknown',!!(pendingCount+missing));
  set('unknown',pendingCount+' 笔待回执，'+missing+' 笔结果或用量未知，未计入 Token。');
}
const weightTitles={sonnet:'Sonnet',opus:'Opus',haiku:'Haiku',fable:'Fable',input:'普通输入',output:'输出',read:'缓存读取',write:'缓存写入'};
const stamp=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const decimal=n=>Number(n.toFixed(3)).toString();
function renderQuota(q){
  const last=q.latest;
  const live=last&&!q.expired;
  set('qState',!last?'等待读数':q.expired?'已重置':q.stale?'读数过期':q.reason?'暂不可估':'可信度 · '+q.confidence);
  set('qUsed',live?decimal(last.used)+'% 已用':'—');
  shown('qBar',!!live);$('qBar').value=live?last.used:0;
  set('qTimes',last?(q.expired?'上次已用 '+last.used+'% · ':'')+'采集 '+stamp(last.ts)+' · 重置 '+stamp(last.reset):'从官方页面记录本周已用百分比和重置时间。');
  set('qSummary',q.reason||('已分摊 '+decimal(q.covered)+' 个百分点，未归因 '+decimal(q.unassigned)+' 个百分点。'));
  set('qBasis',live?'窗口起点 '+stamp(q.start)+' · '+q.samples+' 次读数 · '+q.intervals.filter(x=>!x.reason).length+' 个可核对区间 · 未归因 '+decimal(q.unassigned)+' 个百分点（含首次读数）。':'等待当前窗口的读数。');
  $('qDevices').replaceChildren();$('qIntervals').replaceChildren();
  for(const d of q.devices){
    const label=(d.id===meter.here.device?'本机 ':'快照 ')+d.id.slice(0,8);
    const estimate=d.points===null?'暂不可估':decimal(d.points)+' 个百分点';
    const detail='已记录加权占比 '+(d.share===null?'—':decimal(d.share*100)+'%')+' · '+(!d.from?'旧快照缺明细':d.ts<last.ts?'快照待更新':'截至 '+stamp(last.ts));
    row($('qDevices'),label+' · '+estimate,detail+(d.points===null?'':' · 取整影响约 ±'+decimal(d.rounding)+'，权重敏感度 '+decimal(d.variation)+' 个百分点'));
  }
  for(const x of [...q.intervals].reverse())row($('qIntervals'),stamp(x.from)+' 至 '+stamp(x.to),x.fromUsed+'% → '+x.toUsed+'% · 增加 '+decimal(x.delta)+' 个百分点 · '+(x.reason||'已按回执分摊'));
  shown('qUndo',!!last);shown('qConfirm',!!live);
  if(live){
    const t=new Date(last.reset);
    $('qReset').value=new Date(t.getTime()-t.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }else $('qReset').value='';
  $('qClean').checked=false;
  $('qWeights').replaceChildren();
  for(const [k,v] of Object.entries(q.weights)){
    const label=document.createElement('label'),field=document.createElement('input');
    label.textContent=weightTitles[k];field.type='number';field.min='0.01';field.max='100';field.step='any';field.value=v;field.id='weight-'+k;
    label.append(field);$('qWeights').append(label);
  }
}
function updateReport(data){
  meter=data;renderQuota(data.quota);
  const select=$('device'),prev=select.value;
  select.replaceChildren(option('all','全部设备'),option(data.here.device,'本机 '+data.here.device.slice(0,8)),
    ...data.peers.map(x=>option(x.device,'快照 '+x.device.slice(0,8))));
  if([...select.options].some(x=>x.value===prev))select.value=prev;
  $('outgoing').value=data.tooLarge?'':JSON.stringify(data.here);
  $('outgoing').placeholder=data.tooLarge?'快照超过交换上限，本机统计仍可查看。':'';
  document.querySelector('[data-copy="outgoing"]').disabled=data.tooLarge;
  renderReport();
}
$('device').onchange=$('period').onchange=renderReport;
function showControl(v){
  set('hubStatus',v.warning||(v.running?'运行中 · 回环端口 17864 · '+v.devices.length+' 台已登记':'主控未运行'));
  shown('hubStart',!v.running);shown('hubStop',v.running);shown('hubInvite',v.running);
  shown('hubDirect',v.running&&!v.direct);shown('hubLocal',!!v.direct||v.retryDirect);
  set('directStatus',v.direct?'私网直连已开启 · '+v.direct+' · 生成的邀请已包含地址与证书。':v.retryDirect?'私网直连尚未恢复。请确认 Tailscale 在线后重试，或关闭直连以取消下次启动时重试。':'私网直连关闭。可使用原有隧道或 HTTPS 反向代理。');
  shown('removedList',!!v.history.length);$('removedRows').replaceChildren();
  for(const h of [...v.history].reverse()){
    row($('removedRows'),h.name+' · '+h.id.slice(0,8),stamp(h.at)+' · '+(h.replacement?'已换至 '+h.replacement.slice(0,8):'已撤权')+
      ' · 原指纹 '+h.fingerprint+(h.success?' · 上次成功 '+stamp(h.success):''));
  }
  $('hubCode').value=v.code||'';shown('hubCodeBox',!!v.code);
  if(v.code)setTimeout(()=>{if($('hubCode').value===v.code){$('hubCode').value='';shown('hubCodeBox',false);}},600000);
  set('managedStatus',v.missing?'管理凭据缺失，咨询已暂停。请恢复原凭据或重新接入主控。':v.revoked?'授权已失效。请用新邀请接入，并重新授权项目。':!v.bound?'未接入 · 保持原有咨询方式':!v.last?'已绑定，待主控确认':
    '已接入 · 指纹 '+v.last.fingerprint+' · '+(v.last.policy.paused?'已暂停':v.last.policy.models.map(k=>names[k]).join(' / ')+' · 最高 '+v.last.policy.max)+' · '+stamp(v.last.at));
  shown('manageJoin',!v.bound||v.revoked);shown('probeSettings',v.bound&&!v.revoked);
  $('probeProject').replaceChildren(option('','请选择独立测试项目'),...v.projects.map(x=>option(x.key,x.name)));
  $('probeProject').value=v.selected||'';$('allowProbe').checked=false;
  set('probeState',v.testing?'检查中':v.selected?'已授权。变更项目授权后需重新确认。':'未授权，主控不能发起自检。');
  const list=$('deviceList');list.replaceChildren();
  for(const d of v.devices){
    const card=document.createElement('section'),title=document.createElement('h3');
    card.dataset.id=d.id;card.dataset.rev=d.rev;
    title.textContent=d.name+' · '+d.id.slice(0,8);card.append(title);
    const note=text=>{const el=document.createElement('p');el.textContent=text;card.append(el);};
    note((d.online?'在线':'离线')+' · '+(d.policy.paused?'暂停':'可咨询')+' · '+(d.confirmed?'终端已确认':'待终端确认')+(d.version?' · v'+d.version:''));
    const sites=d.sites?.map(routeName).join('、')||(d.sites?'无已授权站点':'站点未知');
    const active=d.online&&d.active!=null?d.active+' 笔咨询待回执':'在途咨询未知';
    note('指纹 '+d.fingerprint+' · '+sites+' · '+active);
    const group=document.createElement('div');group.className='policyModels';card.append(group);
    for(const id of ['sonnet','opus','haiku','fable']){
      const l=document.createElement('label'),c=document.createElement('input');l.className='tick';
      c.type='checkbox';c.value=id;c.checked=d.policy.models.includes(id);l.append(c,names[id]);group.append(l);
    }
    const cap=document.createElement('select');cap.setAttribute('aria-label','最高思考强度');
    for(const level of ['low','medium','high','xhigh','max'])cap.append(option(level,'最高 '+level));
    cap.value=d.policy.max;card.append(cap);
    const buttons=document.createElement('div');buttons.className='row';card.append(buttons);
    function add(text,act,disabled){
      const b=document.createElement('button');b.textContent=text;b.dataset.action=act;b.disabled=disabled||!v.running;buttons.append(b);
    }
    add('保存范围','controlPolicy',false);add(d.policy.paused?'恢复咨询':'暂停咨询','controlPause',false);
    add('立即断开','controlCut',false);
    add('发起自检','controlTest',!d.ready||!d.confirmed||d.policy.paused||['执行中','等待领取'].includes(d.job));
    add('换机邀请','controlReplace',false);add('移除终端','controlRemove',false);
    card.saved=d.policy;card.dataset.fingerprint=d.fingerprint;
    const warning=document.createElement('p');warning.className='warn';warning.hidden=true;warning.setAttribute('role','alert');
    card.append(warning);
    if(d.job)note('自检 · '+d.job);
    if(!d.online)note('当前离线，未测试。');
    else if(!d.ready&&!d.job)note('等待目标电脑授权自检。');
    if(d.result){
      const failed=d.result.steps.find(x=>!x.ok);
      const hints={'授权':'核对默认 DS 账号和测试目录授权','隔离':'检查未授权目录是否被拦截','配对':'核对主控范围、站点和登录状态','DS':'检查 DS 连接、余额及回执','Claude':'检查订阅、限额及顾问回执','PowerShell':'检查目录和本机命令执行权限','用量':'核对本次咨询的项目和用量回执'};
      if(failed)note('检查建议 · '+hints[failed.stage]);
      note('最近结果 · '+stamp(d.result.at)+' · '+(d.result.ok?'通过':'未通过'));
      note(d.result.steps.map(x=>x.stage+' '+(x.ok?'通过':'失败')+' '+x.ms+'ms').join(' · '));
    }
    if(d.success)note('上次成功 · '+stamp(d.success));
    list.append(card);
  }
}
async function controlAction(act,button){
  const p={action:act.slice(7).toLowerCase()};
  const card=button.closest('[data-rev]');
  if(card){
    if(['replace','remove'].includes(p.action)){
      const warning=card.querySelector('.warn');
      if(button.dataset.armed!=='yes'){
        const old=button.textContent;
        for(const b of card.querySelectorAll('button[data-armed]')){b.dataset.armed='';b.textContent=b.dataset.action==='controlReplace'?'换机邀请':b.dataset.action==='controlRemove'?'移除终端':'立即断开';}
        button.dataset.armed='yes';button.textContent=p.action==='remove'?'确认移除':'确认生成换机邀请';
        warning.hidden=false;
        warning.textContent=(p.action==='remove'?'确认后立即撤销主控身份。':'新电脑确认后撤销原身份，仅继承模型与暂停策略。')+
          '请核对上方指纹和站点。自检将取消，已发送的咨询仍可能计费。保留历史、项目文件和独立 SSH 账号。';
        setTimeout(()=>{if(button.dataset.armed==='yes'){button.dataset.armed='';button.textContent=old;warning.hidden=true;}},12000);
        return;
      }
      p.confirm=card.dataset.fingerprint;
    }
    if(p.action==='cut'&&button.dataset.armed!=='yes'){
      button.dataset.armed='yes';button.textContent='确认断开并暂停';
      setTimeout(()=>{button.dataset.armed='';button.textContent='立即断开';},6000);
      return;
    }
    p.id=card.dataset.id;p.rev=Number(card.dataset.rev);
    if(p.action==='pause'){p.action='policy';p.policy={...card.saved,paused:!card.saved.paused};}
    else if(p.action==='policy')p.policy={paused:card.saved.paused,max:card.querySelector('select').value,
      models:[...card.querySelectorAll('input:checked')].map(x=>x.value)};
  }
  if(p.action==='join'){
    p.url=$('hubUrl').value.trim();p.name=$('managedName').value.trim();p.code=$('manageCode').value.trim();
    $('manageCode').value='';
  }
  if(p.action==='consent'){
    if(!$('allowProbe').checked||!$('probeProject').value)throw Error('请选择测试项目并勾选自检授权。');
    p.key=$('probeProject').value;p.confirm=true;
  }
  if(p.action==='revoke'){p.action='consent';p.key=null;}
  showControl(await rpc('control',p));
  if(p.action==='remove')info('主控已撤权，原设备须重新接入。');
  if(p.action==='replace'){info('换机邀请已生成。新机确认前，旧机继续可用。');$('hubCodeBox').scrollIntoView({block:'center'});}
  if(p.action==='cut')info('已暂停并请求断开。已到达模型的请求仍可能产生用量。');
  if(p.action==='policy')info('主控已保存，刷新可核对终端确认状态。');
  if(p.action==='test')info('已请求自检。请稍后刷新查看步骤结果。');
}
let adminSite,verified,adminPoll,adminRunning=false;
$('fpChecked').onchange=()=>{$('adminStart').disabled=adminRunning||!$('fpChecked').checked;};
$('addSource').onchange=()=>shown('sourceRow',$('addSource').checked);
function resultAdmin(r){
  clearTimeout(adminPoll);
  adminRunning=r.state==='running';$('fpChecked').onchange();
  shown('adminResult');set('adminProgress',(r.user||'')+' '+(r.message||'本次运行尚无记录。'));
  shown('issued',!!r.receipt);$('issuedLine').value=r.receipt||'';set('issuedPin',r.serverFingerprint||'');
  if(r.state==='running')adminPoll=setTimeout(()=>rpc('adminStatus').then(resultAdmin).catch(()=>info('请点击查看本次办理结果。',true)),2200);
}
function resetAdmin(){
  $('fpChecked').checked=false;$('fpChecked').onchange();verified='';$('addSource').checked=false;shown('sourceRow',false);$('sourceIp').value='';
  shown('admin',false);$('script').value='';shown('adminResult',false);$('issuedLine').value='';
}
function networkNote(r){
  const tip=r.via==='TUN'?'检测到虚拟网卡。若 SSH 失败，可保留 TUN，仅排除目标服务器 IP 后重测。':
    r.via==='UNKNOWN'?'未确认网卡，请核对路由。':'';
  return '网卡 '+r.via+' · 网页出口 '+(r.ip==='-'?'未取得':r.ip)+'。'+tip+'网页出口仅供参考，SSH 来源以服务器记录为准。';
}
const projectErrors={
  CANCELLED:'已取消或账号已切换。请先检查侧栏，任务可能已经创建。不会自动重试。',
  BUSY:'已有选择窗口或确认卡，请先处理它。',
  RATE_LIMITED:'刚刚打开过选择器，请稍等 3 秒再选。',
  PERMISSION_DENIED:'工作区权限或当前账号可能已变化。先核对侧栏和账号，再检查 Cindy 插件更新权限。',
  UNSUPPORTED:'此版本或环境无法从工作台选目录，请在 Cindy 桌面版手动选择。',
  INVALID_REQUEST:'这里不能直接选择工作区，请在本机的 Cindy 新建任务时选目录。',
  DIR_NOT_FOUND:'找不到文件夹。请检查移动硬盘或目录位置，再核对侧栏。',
  NOT_DIRECTORY:'请选择一个可打开的本机文件夹。请先核对侧栏中的任务。',
  HOST_NOT_READY:'Cindy 的任务服务还没准备好，请先查看侧栏，或手动选择。',
  INTERNAL:'暂时无法确认结果。先检查选择窗口和侧栏。没有新任务时，检查 Cindy 默认模型的供应商连接，再手动选择项目和可用模型。'
};
let folderPending=false,projectView=0;
function clearProject(){
  projectView++;lateWorkspace=null;
  for(const id of ['projectResult','joinProjectResult']){$(id).replaceChildren();shown(id,false);}
  shown('projectHint',false);$('projectPath').value='';
}
function projectFeedback(id,r){
  const root=$(id),created=r?.state==='created',reused=r?.state==='reused';
  // An accidental second click must not erase the task we just found.
  if(!root.hidden&&r?.state==='RATE_LIMITED'){info(projectErrors.RATE_LIMITED);return;}
  root.replaceChildren();root.classList.toggle('warn',!created&&r?.state!=='CANCELLED');
  function line(tag,value,style){
    const el=document.createElement(tag);el.textContent=value;if(style)el.className=style;root.append(el);
  }
  if(created||reused){
    line('strong',created?'已在侧栏新建空任务':'找到已有任务，未自动跳转');
    if(created){
      line('p','请在侧栏打开「本机项目任务」，也可能在「对话」分组。发送前在输入框右下角确认模型为「DS 智能协作」。');
    }else{
      line('p','先在侧栏的项目或「对话」分组找最近的任务。旧任务可能使用其他工作副本或模型，请核对分支、历史和模型。做新事情请新建任务。');
    }
    line('p',(r.name?'所选文件夹「'+r.name+'」。':'')+'点任务输入框下方的目录名，用文件管理器核对实际工作目录。','small');
  }else{
    line('p',Object.hasOwn(projectErrors,r?.state)?projectErrors[r.state]:projectErrors.INTERNAL);
    if(!['CANCELLED','BUSY','RATE_LIMITED'].includes(r?.state))
      line('p','手动选择时，在「新建」页或原草稿上方点「对话」或项目名，选已有项目。若需添加，点「新建项目」，首次使用点「继续新建项目」，再点「选择已有文件夹」。','small');
  }
  shown(id);
}
async function openProject(button){
  const id=button.id==='joinOpenProject'?'joinProjectResult':'projectResult';
  const view=++projectView;
  shown('projectHint',false);$('projectPath').value='';
  const display=r=>{if(view===projectView)projectFeedback(id,r);};
  try{display(await rpc('ensureProject',{},display));}
  catch{display({state:'INTERNAL'});}
}
async function action(act,button){
  if(act==='ensureProject')return openProject(button);
  if(act==='chooseProject'){
    const view=projectView;
    const r=await rpc(act);
    if(view!==projectView)return;
    if(r.cancelled){info('已取消路径查找，未切换任务。');return;}
    $('projectPath').value=r.path;shown('projectHint');info('已找到路径。如需复制，请点「复制路径」。');return;
  }
  if(act?.startsWith('control'))return controlAction(act,button);
  if(['saveQuota','undoQuota','saveWeights','resetWeights'].includes(act)){
    const q=meter.quota;
    let params;
    if(act==='saveQuota'){
      if(!$('qPercent').value||!$('qReset').value)throw Error('请填写已用比例和重置时间。');
      params={action:'record',used:$('qPercent').valueAsNumber,reset:Date.parse($('qReset').value),
        ts:$('qAt').value?Date.parse($('qAt').value):Date.now(),clean:$('qClean').checked};
    }else if(act==='undoQuota')params={action:'undo',ts:q.latest.ts};
    else params={action:'weights',weights:act==='resetWeights'?q.defaults:
      Object.fromEntries(Object.keys(q.weights).map(k=>[k,$('weight-'+k).valueAsNumber]))};
    updateReport(await rpc('quota',params));
    $('qPercent').value='';$('qAt').value='';
    info(act==='undoQuota'?'已撤销最近一次读数。':params.action==='weights'?'已更新估算权重。':'已保存账户读数。');return;
  }
  if(act==='importReport'){
    updateReport(await rpc('importReport',{snapshot:$('incoming').value.trim()}));
    $('incoming').value='';$('device').value='all';renderReport();info('已更新该设备的本周快照。');return;
  }
  if(act==='refresh'){
    const hadPicker=folderPending||!!lateWorkspace;
    clearProject();
    if(current==='control')return controlAction('controlView',button);
    await refresh();
    if(current==='usage')updateReport(await rpc('report'));
    info(hadPicker?'已刷新本机状态。旧的选择结果不会再显示，请先核对原窗口和侧栏。':'已刷新本机状态。');return;
  }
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
    const prevModel=checked===site?$('model').value:'';
    if(act==='check')resetModels(true);
    const r=await rpc('check',{site});
    const msg=r.note+' '+r.models.map(m=>names[m.id]).join(' / ');
    if(act==='old')set('oldState',msg);
    if(act==='sshCheck')set('sshResult',msg);
    if(act==='check'&&site===$('site').value){
      checked=site;set('linkNote',r.note);
      $('model').replaceChildren(...r.models.map(x=>{
        const opt=option(x.id,names[x.id]);
        opt.dataset.effort=x.effort;
        opt.dataset.ccEffort=x.efforts?.includes('high')?'high':x.effort;
        return opt;
      }));
      if(prevModel&&r.models.some(m=>m.id===prevModel))$('model').value=prevModel;
      chooseRole();
      $('model').disabled=false;$('pick').disabled=!$('account').value;
    }
    info(msg);return;
  }
  if(act==='pick'){
    if(checked!==$('site').value)throw Error('请先核对连接。');
    const cfg={site:checked,ccRole:$('ccRole').value,account:$('account').value,model:$('model').value,includeSubdirs:$('includeSubdirs').checked};
    clearChoice();
    const view=projectView;
    const r=await rpc('pick',{account:cfg.account});
    if(view!==projectView)return;
    if(checked!==cfg.site||cfg.site!==$('site').value||cfg.account!==$('account').value||cfg.model!==$('model').value||cfg.ccRole!==$('ccRole').value||cfg.includeSubdirs!==$('includeSubdirs').checked)throw Error('配置已变化，请重新核对后选择协作目录。');
    if(r.cancelled){clearChoice();info('已取消选择，没有新增授权。');return;}
    choice={...cfg,ticket:r.ticket};
    set('choice',r.path);set('policy',roleNote(cfg.ccRole)+'将允许'+(cfg.includeSubdirs?'这个项目及其子目录':'仅这个项目')+'向 '+routeName(cfg.site)+' '+names[cfg.model]+' 发送任务所需原文。每日不限次，服务商用量照常计算。');
    shown('inheritChoice',!!r.parent);
    if(r.parent)set('inheritNote',roleNote(r.parent.ccRole)+'也可移除此项目的单独设置，沿用上级 '+r.parent.name+' 的 '+routeName(r.parent.site)+' '+names[r.parent.model]+'。'+(r.parent.literature&&!r.parent.ccRole?'保留上级原有调研授权。':''));
    shown('consent');return;
  }
  if(act==='cancelGrant'){clearChoice();return;}
  if(act==='grant'||act==='inherit'){
    if(!choice)throw Error('请先选择项目。');
    const p=choice;clearChoice();const r=await rpc('grant',{...p,inherit:act==='inherit'});
    $('includeSubdirs').checked=false;$('ccRole').value=$('site').value==='ssh'?'lead':'text';chooseRole();

    usage(r.usage);info(act==='inherit'?'已改用上级授权，发送「顾问状态」即可核对。':'已授权。回到这个项目的 DS 任务即可使用。');return;
  }
  if(act==='revoke'){const r=await rpc(act,{key:button.dataset.key});usage(r.usage);info('已撤销，后续咨询将停下。');return;}
  if(act==='adminCheck'){
    const site=adminSite;
    if(!site?.address)throw Error('请先载入管理端。');
    set('laneInfo','正在核对隧道、主机指纹和 sudo，不会创建账号。');
    const r=await rpc(act,{host:site.address,port:site.port,transport:site.transport});
    if(site===adminSite)set('laneInfo',r.message);
    return;
  }
  if(act==='adminProfile'){
    adminSite=await rpc(act);
    if(!adminSite.address)throw Error('本机未配置管理员，请先运行管理端配置脚本。普通新机无需配置。');
    set('lane',adminSite.transport==='iap'?'Google IAP':'公网直连');
    set('laneInfo',(adminSite.vm||adminSite.address)+' · 已载入，尚未检测。'+(adminSite.transport==='iap'?'IAP 失败时停止，不走公网。':'主控出口需已在白名单内。'));
    shown('adminCheck');
    $('host').value=adminSite.address;$('port').value=adminSite.port;resetAdmin();shown('invitation',false);act='makeInvite';
  }
  if(act==='adminStatus'){resultAdmin(await rpc(act));return;}
  if(act==='adminStart'){
    if(!$('fpChecked').checked||!verified||!adminSite?.address)throw Error('请先载入管理端并核对申请。');
    const ip=$('addSource').checked?$('sourceIp').value.trim():'';
    if($('addSource').checked&&!ip)throw Error('请核对并输入 SSH 出口 IPv4。');
    resultAdmin(await rpc(act,{publicKey:$('pubIn').value,host:$('host').value,port:$('port').value,fp:verified,ip,transport:adminSite.transport}));return;
  }
  if(act==='newRequest'){
    const before=pairState;shown('requestBox',false);$('requestOut').value='';
    const r=await rpc(act);
    if(before!==pairState||r.line!==['CINDY-REQUEST',before.address,before.port,r.via,r.ip,before.publicKey].join(' '))throw Error('申请已变化，请刷新重试。');
    $('requestOut').value=r.line;set('networkHint',networkNote(r));shown('requestBox');return;
  }
  if(act==='reuseHost'){
    if(!pairState.ready)throw Error('请先核对本机配对。');
    $('host').value=pairState.address;$('port').value=pairState.port;resetAdmin();shown('invitation',false);act='makeInvite';
  }
  if(act==='makeInvite'||act==='provision'){
    const host=$('host').value,port=$('port').value,publicKey=$('pubIn').value;
    if(act==='provision')resetAdmin();
    const r=await rpc(act,act==='makeInvite'?{host,port}:{publicKey,host,port});
    if(host!==$('host').value||port!==$('port').value)return;
    if(act==='makeInvite'){$('inviteOut').value=r.invite;shown('invitation');return;}
    if(publicKey!==$('pubIn').value)return;
    set('adminInfo',r.user+'　'+r.keyFingerprint);$('script').value=r.script;shown('adminRequest',!!r.address);
    if(r.address){
      set('adminNetwork',r.address+' · '+r.port+'。'+networkNote(r));
    }
    $('script').closest('details').open=!adminSite;
    verified=r.keyFingerprint;
    shown('directAdmin',adminSite?.address===host&&String(adminSite.port)===port);
    shown('cloudChoice',!!adminSite?.cloud);
    if(r.ip&&r.ip!=='-'&&['WLAN','LAN'].includes(r.via))$('sourceIp').value=r.ip;
    shown('admin');return;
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
  if(b.dataset.tab){tab(b.dataset.tab);if(b.id==='toGrant'){$('site').value='ssh';resetModels();}if(current==='control')try{showControl(await rpc('control',{action:'view'}));}catch(err){info(err.message,true);}if(current==='usage')try{updateReport(await rpc('report'));}catch(err){info(err.message,true);}return;}
  if(b.dataset.view){side(b.dataset.view);return;}
  if(b.dataset.copy){await copy(b.dataset.copy);return;}
  const selecting=pickers.has(b.dataset.action);
  if(selecting){
    if(folderPending){info('请先处理已打开的选择窗口。');return;}
    if(lateWorkspace){info('上次选择仍待确认，请先看原窗口和侧栏。若窗口已关闭，请点「刷新」核对后再选。');return;}
    folderPending=true;
    if(b.dataset.action!=='ensureProject')clearProject();
  }
  const view=projectView;
  info('');const label=b.querySelector('[data-label]')||b,old=label.textContent;b.setAttribute('aria-busy','true');
  const later=setTimeout(()=>{label.textContent='等待中…';},350);
  try{await action(b.dataset.action,b);}
  catch(err){if(!selecting||view===projectView)info(err.message,true);}
  finally{
    if(selecting)folderPending=false;
    clearTimeout(later);if(label.textContent==='等待中…')label.textContent=old;b.removeAttribute('aria-busy');
  }
});
$('trust').onchange=()=>{$('finish').disabled=!$('trust').checked;};
$('inviteLine').oninput=()=>{preview=null;shown('pairFields',false);};
$('receipt').oninput=clearPin;
$('site').onchange=resetModels;
$('ccRole').onchange=chooseRole;
$('account').onchange=()=>{clearChoice();$('pick').disabled=!checked||!$('account').value;};
$('model').onchange=clearChoice;
$('includeSubdirs').onchange=clearChoice;
$('host').oninput=$('port').oninput=()=>{shown('invitation',false);$('inviteOut').value='';resetAdmin();};
$('pubIn').oninput=resetAdmin;
refresh().catch(e=>{badge('ready','未连接',false);info(e.message,true);});
