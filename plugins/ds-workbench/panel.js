'use strict';
const $=id=>document.getElementById(id);
const bus=new BroadcastChannel('ds-workbench-v2'),pending=new Map();
let irvineReady=false,current='desk',pairState={},preview=null,hostPin='',choice=null,checked='',timer,noticeTimer;
const shown=(id,yes=true)=>{$(id).hidden=!yes;};
const set=(id,v)=>{$(id).textContent=v;};
const names={other:'其他模型',sonnet:'Sonnet',haiku:'Haiku',opus:'Opus',fable:'Fable'};
const routeName=id=>id==='irvine'?'尔湾':'我自己的服务器';
const number=n=>String((n||0).toLocaleString('zh-CN'));

/* ---------- 播报、焦点 ---------- */
let sayTimer;
// One live region that is always present. Visible boxes carry no live role, so nothing is read twice.
function say(text){
  clearTimeout(sayTimer);set('say','');
  if(text)sayTimer=setTimeout(()=>{set('say',text);sayTimer=setTimeout(()=>set('say',''),6000);},60);
}
function info(msg,error=false){
  clearTimeout(noticeTimer);set('notice',msg);
  $('notice').classList.toggle('info',!error);
  if(msg)say(msg);
  if(msg&&!error)noticeTimer=setTimeout(()=>set('notice',''),9000);
}
const visible=el=>!!el&&el.isConnected&&el.checkVisibility();
let wanted=null;
// Never pull focus out of the host window. Apply it once the user is back in the panel.
function focusOn(el){
  if(!visible(el))return;
  if(document.hasFocus()){wanted=null;el.focus();}else wanted=el;
}
window.addEventListener('focus',()=>{
  const el=wanted;wanted=null;
  if(el)setTimeout(()=>{if((document.activeElement===document.body||!visible(document.activeElement))&&visible(el))el.focus({preventScroll:true});});
});
const heading=()=>document.querySelector('#'+current+' h1');
// Re-rendering must not drop a keyboard or screen reader user at the top of the document.
function keepFocus(render,fallback){
  const id=document.activeElement?.id;
  render();
  if(!id||visible(document.activeElement)&&document.activeElement!==document.body)return;
  focusOn(visible($(id))?$(id):visible($(fallback))?$(fallback):heading());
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
      pending.delete(id);reject(Error('插件还没有回应。请先刷新，看看有没有做成。'));
    },picker?300000:['adminCheck','check'].includes(method)?80000:38000);
    const send=()=>bus.postMessage({type:'request',method,id,params});
    const retry=setTimeout(()=>{
      if(!pending.has(id)||pending.get(id).acked)return;
      if(!picker){send();return;}
      clearTimeout(stop);pending.delete(id);reject(Error('插件还没有回应。请先看看弹出的窗口和左边的任务列表。'));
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
/* ---------- 页面 ---------- */
const parents={grantEdit:'grant',quota:'usage',exchange:'usage','device-page':'control',managed:'control',opened:'invite'};
const pages=['desk','ssh','grant','grantEdit','usage','quota','exchange','invite','opened','control','device-page','managed','help'];
let trail=[{page:'desk'}],step=0;
function show(name){
  if(current!==name){
    clearProject();
    if(current==='grantEdit')clearChoice();
    if(current==='control'){$('hubCode').value='';shown('hubCodeBox',false);}
    if(current==='managed')$('manageCode').value='';
  }
  closeMenu();current=name;
  for(const id of pages)shown(id,id===name);
  const top=parents[name]||name;
  document.querySelectorAll('nav [data-tab]').forEach(b=>{
    if(b.dataset.tab===top)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
  });
  retitle();window.scrollTo(0,0);info('');
}
function retitle(){document.title=heading().textContent;}
async function load(name){
  try{
    if(name==='control')showControl(await rpc('control',{action:'view'}));
    if(name==='usage')updateReport(await rpc('report'));
    if((name==='ssh'||name==='desk')&&pairState.busy)await refreshSSH(false);
    if(name==='opened')showOpened((await rpc('adminDevices')).devices);
  }catch(err){info(err.message,true);}
}
function go(name,arg){
  trail[step].focus=document.activeElement?.id;
  trail=trail.slice(0,step+1);trail.push({page:name,arg});step++;
  return enter();
}
function enter(returning=false){
  const {page,arg,focus}=trail[step];
  if(page==='device-page')openDevice(arg);
  show(page);
  const target=returning&&focus?$(focus):null;
  if(visible(target)&&target!==heading()){focusOn(target);say(document.title);}
  else focusOn(heading());
  return load(page);
}
function travel(by){if(trail[step+by]){trail[step].focus=document.activeElement?.id;step+=by;enter(true);}}
function up(){
  const parent=parents[current];if(!parent)return;
  if(trail[step-1]?.page===parent)travel(-1);else go(parent);
}

/* ---------- 菜单和选择按钮 ---------- */
let menu;
function closeMenu(refocus=false){
  if(!menu)return;
  const {box,owner}=menu;menu=null;box.remove();owner.setAttribute('aria-expanded','false');
  if(refocus)focusOn(owner);
}
// items: {label,action,checked,disabled,danger,run}
function openMenu(owner,title,items){
  const again=menu?.owner===owner;closeMenu();if(again)return;
  const box=document.createElement('div');box.className='menu';box.setAttribute('role','menu');box.setAttribute('aria-label',title);
  for(const item of items){
    const b=document.createElement('button');b.type='button';b.tabIndex=-1;b.textContent=item.label;
    b.setAttribute('role',item.checked===undefined?'menuitem':'menuitemradio');
    if(item.checked!==undefined)b.setAttribute('aria-checked',String(item.checked));
    if(item.disabled)b.setAttribute('aria-disabled','true');
    if(item.action)b.dataset.action=item.action;
    if(item.value!==undefined)b.dataset.value=item.value;
    if(item.danger)b.classList.add('danger');
    b.onclick=e=>{e.stopPropagation();if(item.disabled)return;closeMenu(true);item.run();};
    box.append(b);
  }
  owner.setAttribute('aria-expanded','true');owner.after(box);menu={box,owner};
  box.style.top=owner.offsetTop+owner.offsetHeight+4+'px';box.style.left=owner.offsetLeft+'px';
  const over=box.getBoundingClientRect().right-document.documentElement.clientWidth+8;
  if(over>0)box.style.left=owner.offsetLeft-over+'px';
  (box.querySelector('[aria-checked=true]')||box.firstElementChild)?.focus();
}
document.addEventListener('pointerdown',e=>{if(menu&&!menu.box.contains(e.target)&&!menu.owner.contains(e.target))closeMenu();});
// Native selects cannot be browsed by the screen reader inside Cindy. Each one stays as the hidden
// value store, and a menu button in front of it does the talking.
function syncPicks(){
  for(const box of document.querySelectorAll('.pick')){
    const select=box.querySelector('select'),label=box.querySelector('span');
    let b=box.querySelector('button');
    if(!b){
      b=document.createElement('button');b.type='button';b.id=select.id+'-pick';label.id=select.id+'-name';
      b.setAttribute('aria-haspopup','menu');b.setAttribute('aria-expanded','false');
      b.setAttribute('aria-labelledby',label.id+' '+b.id);b.className='value';label.after(b);
      b.onclick=e=>{
        e.stopPropagation();
        openMenu(b,label.textContent,[...select.options].map(o=>({label:o.textContent,value:o.value,checked:o.selected,run(){
          if(select.value===o.value)return;
          select.value=o.value;select.dispatchEvent(new Event('change',{bubbles:true}));syncPicks();
        }})));
      };
    }
    b.textContent=select.selectedOptions[0]?.textContent||'还没选';
  }
}
function ask(title,text,ok,issue=false){
  const box=$('ask');
  set('askTitle',title);set('askText',text);set('askOk',ok);
  set('askNo',issue?'不用':'取消');
  $('askOk').className=issue?'primary':'danger';
  box.classList.toggle('report-choice',issue);
  return new Promise(resolve=>{
    $('askOk').onclick=e=>{e.stopPropagation();box.close('yes');};
    $('askNo').onclick=e=>{e.stopPropagation();box.close('');};
    box.onclose=()=>resolve(box.returnValue==='yes');
    // Start on the harmless choice.
    box.returnValue='';box.showModal();$('askNo').focus();
  });
}
async function reportIssue(){
  const {ticket,title}=await rpc('reportIssue');
  if(!ticket||!title)throw Error('打开报障窗口失败，请稍后再试。');
  const decide=choice=>rpc('reportIssue',{ticket,choice});
  const dismiss=()=>decide('dismiss').catch(()=>{});
  const hold=setInterval(()=>decide('hold').catch(()=>{}),15000);
  window.addEventListener('pagehide',dismiss,{once:true});
  let send;
  try{send=await ask(title+'，要发给开发者修复吗？','只发版本和错误信息，不含聊天内容','发送',true);}
  catch(e){dismiss();throw e;}
  finally{
    clearInterval(hold);window.removeEventListener('pagehide',dismiss);
  }
  if(send)info('正在发送…');
  const {status}=await decide(send?'send':'decline');
  if(!send)return;
  const feedback={sent:'已发送，修好会提醒你更新',queued:'已保存，联网后自动发送',limited:'已保存，稍后自动发送'};
  info(feedback[status]||'没有发出，请稍后点「报告问题」重试',!feedback[status]);
}
document.addEventListener('keydown',e=>{
  if($('ask').open)return;
  if(menu&&!e.altKey&&!e.ctrlKey){
    const all=[...menu.box.children],at=all.indexOf(document.activeElement);
    const to={ArrowDown:(at+1)%all.length,ArrowUp:(at-1+all.length)%all.length,Home:0,End:all.length-1}[e.key];
    if(to!==undefined){e.preventDefault();all[to].focus();return;}
    if(e.key==='Escape'||e.key==='Backspace'){e.preventDefault();closeMenu(true);return;}
    if(e.key==='Tab')closeMenu(true);
    return;
  }
  if(e.altKey&&!e.ctrlKey&&!e.shiftKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
    e.preventDefault();travel(e.key==='ArrowLeft'?-1:1);return;
  }
  if(e.key==='F5'&&!e.ctrlKey){e.preventDefault();$('refresh').click();return;}
  if(e.key==='Backspace'&&!e.altKey&&!e.ctrlKey&&!e.target.matches('textarea,input:not([type=checkbox]):not([type=radio])')&&parents[current]){
    e.preventDefault();up();
  }
});

async function copy(id,b){
  const field=$(id);if(!field.value)return;
  const done=()=>{b.classList.add('copied');setTimeout(()=>b.classList.remove('copied'),2000);};
  try{await navigator.clipboard.writeText(field.value);done();return;}catch{}
  // Cindy may refuse the async clipboard. The copy event keeps focus where it is.
  let ok=false;
  const fill=e=>{e.clipboardData.setData('text/plain',field.value);e.preventDefault();ok=true;};
  document.addEventListener('copy',fill,{once:true});
  try{document.execCommand('copy');}catch{}
  document.removeEventListener('copy',fill);
  if(ok){done();return;}
  field.focus();field.select();info('没能自动复制，已经帮你选中了，请按 Ctrl+C。',true);
}
function option(value,name){const x=document.createElement('option');x.value=value;x.textContent=name;return x;}
function row(root,title,detail,button,tag='h3'){
  const box=document.createElement('div');box.className='item';
  const inner=document.createElement('div'),b=document.createElement(tag),note=document.createElement('p');
  b.textContent=title;note.textContent=detail;inner.append(b,note);box.append(inner);if(button)box.append(button);root.append(box);
}
let usageRequest=0,usageApplied=0,grantVersion=-1;
function usage(data,request){
  const version=Number.isSafeInteger(data.grantVersion)?data.grantVersion:0;
  if(version<grantVersion||version===grantVersion&&request<usageApplied)return false;
  grantVersion=version;usageApplied=request;
  const {projects,last}=data;
  badge('grantCount',projects.length+' 个',projects.length>0);
  const list=$('grants');list.replaceChildren();
  if(!projects.length){const p=document.createElement('p');p.textContent='还没有项目';list.append(p);}
  for(const p of projects){
    const b=document.createElement('button');b.textContent='取消授权';b.dataset.action='revoke';b.dataset.key=p.key;b.id='revoke-'+p.key;
    b.setAttribute('aria-label','取消授权 '+p.name);b.className='danger';
    const count=p.limit==='unlimited'?p.used+' 次':p.used+' / '+p.limit+' 次';
    row(list,p.name,[p.ccRole==='lead'?'Claude 干活':p.ccRole==='research'?'DeepSeek 干活，Claude 只上网查文献':p.literature?'DeepSeek 干活，Claude 仍可查资料':'DeepSeek 干活',
      names[p.model],routeName(p.site),p.includeSubdirs?'包括子文件夹':p.automatic?'按这台电脑的默认设置':'只有这个文件夹','今天 '+count].join(' · '),b);
  }
  set('last',last?'上次问 Claude · '+routeName(last.site)+' · '+new Date(last.ts).toLocaleString('zh-CN')+' · '+
    (last.status==='ok'?'收到回答':last.code==='SUBSCRIPTION_LIMIT'?'Claude 额度用完了，这次没有算进项目次数':last.code==='SUBSCRIPTION_PARTIAL'?'Claude 额度用完了，任务可能只做了一半，请看看做到哪一步':last.code==='LOGIN_REQUIRED'?'Claude 登录过期了，请到「连接 Claude」重新登录':last.code==='DENIED'?'Claude 拒绝了，请检查有没有登录、这台电脑能不能用这个模型':last.status==='not-sent'?'没有发出去':last.status==='reserved'?'还在等结果':'不知道有没有成功，没有重发'):'');
  return true;
}

/* ---------- 项目授权 ---------- */
let grantRevision=0;
function clearChoice(){grantRevision++;choice=null;shown('consent',false);}
function roleNote(role){
  if(role==='lead')return '由 Claude 干活。这次的任务、这个项目最近和 Claude 的对话，以及需要的运行结果，都会发给 Claude。它可以上网、读写这个项目的文件、运行 PowerShell、使用 Cindy 的工具，需要时找 DeepSeek 帮忙。命令有可能动到这个文件夹以外的文件，要不要你点同意，看 Cindy 的权限设置。这样会用掉更多 Claude 额度。';
  if(role==='research')return 'Claude 只负责上网查资料。你要查的主题会发给 Claude，它可以搜索和看公开网页。其他活还是 DeepSeek 干。';
  return '由 DeepSeek 干活。Claude 只用文字出主意，需要时才把这次的问题和有关的片段发给它。';
}
function chooseRole(){
  clearChoice();
  const role=$('ccRole').value;
  set('ccScope',role==='lead'?'Claude 动手做并检查结果，遇到困难找 DeepSeek 帮忙。查到的文献由 DeepSeek 到 Crossref 再核对。':'DeepSeek 动手做，需要时请 Claude 用文字出主意。');
  for(const opt of $('model').options){
    if(opt.dataset.effort)opt.textContent=names[opt.value]+' · 思考强度'+(levels[role==='text'?opt.dataset.effort:opt.dataset.ccEffort]||opt.dataset.effort);
  }
  syncPicks();
}
function resetModels(keepRole=false){
  shown('ccOptions',$('site').value==='ssh');
  const old=$('site').value!=='ssh';
  set('modelTip',old?'尔湾这个旧连接只能让 Claude 用文字回答，不能指定具体版本。':'');shown('modelTip',old);
  if(keepRole!==true||old)$('ccRole').value=old?'text':'lead';
  checked='';$('model').replaceChildren(option('','请先检查 Claude 能不能用'));$('pick').disabled=true;
  shown('grantOptions',false);set('linkNote','');$('loadModels').classList.add('primary');
  chooseRole();
}

/* ---------- 连接 Claude ---------- */
let phaseSeen;
function clearPin(){
  hostPin='';$('trust').checked=false;$('finish').disabled=true;shown('confirmFields',false);
  $('renewLogin').checked=false;shown('renewRow',false);$('relogin').setAttribute('aria-expanded','false');
}
function renderSSH(s){
  // Pairing changes do not invalidate a local workspace selection on the desk.
  if(current!=='desk'&&pairState.ready!==undefined&&(s.ready!==pairState.ready||!!s.busy!==!!pairState.busy||s.serverFingerprint!==pairState.serverFingerprint)){
    if(folderPending||lateWorkspace)info('连接有变化，请先看看刚才的窗口和左边的任务列表。');
    clearProject();
  }
  pairState=s;clearTimeout(timer);
  shown('reuseHost',!!(s.ready&&s.address&&s.port));
  shown('requestBox',false);$('requestOut').value='';
  const single=!!s.ready!==irvineReady;
  shown('siteChoice',!single);
  const site=s.ready?'ssh':'irvine';
  if(single&&$('site').value!==site){$('site').value=site;resetModels();}
  const phase=s.busy?'busy':s.stage||'blocked';
  const moved=phaseSeen!==undefined&&phaseSeen!==phase,inside=$('join').contains(document.activeElement)||document.activeElement===document.body;
  phaseSeen=phase;
  clearPin();preview=null;
  const n=({start:1,key:2,reply:3,login:4,ready:4})[phase]||0;
  const labels={start:'填写邀请码',key:'生成公钥',reply:'发出申请，等回执',login:'登录 Claude',ready:'服务器已经连好',busy:'请在弹出的窗口里操作',blocked:'以前的连接有问题'};
  set('sshTitle',labels[phase]);badge('sshStep',s.ready?'已连好':n?'第 '+n+' 步，共 4 步':s.busy?'进行中':'有问题',s.ready);
  [...$('track').children].forEach((x,i)=>x.classList.toggle('done',i<n));
  set('sshState',s.ready?'已经连好':s.busy?'正在连接':s.stage==='blocked'?'以前的连接记录有问题，请检查':n>1?'做了一半，可以接着做':'还没连接');
  set('deskSsh',s.ready?'查看连接':n>1?'继续连接':'连接');
  set('sshInfo',s.busy?'请到刚弹出的窗口里操作，做完这里会自动更新。':s.reason||(s.user?s.user+' @ '+s.address+' · '+s.port:''));
  shown('needs',!!s.need);
  set('needText',({platform:'这台电脑不支持，需要 64 位（x64）的 Windows。',powershell:'没有找到 Windows PowerShell，需要先装好。',openssh:'请先在 Windows 的可选功能里开启“OpenSSH 客户端”。',node:'请先安装官方的 64 位 Node.js，24 或更高版本。'})[s.need]||'');
  shown('install',s.need==='node'&&s.winget);
  shown('joinFields',!s.need&&phase==='start');
  shown('pairFields',!s.need&&phase==='key');
  shown('replyFields',!s.need&&phase==='reply');
  shown('readyRow',!!s.ready);
  if(phase==='key'){preview=s;set('pairInfo','上次做了一半，会接着用原来的公钥');}
  $('publicLine').value=s.publicKey||'';set('pubFp','这台电脑的公钥指纹　'+(s.keyFingerprint||''));
  if((phase==='login'||phase==='ready')&&!s.need){
    hostPin=s.serverFingerprint;shown('confirmFields',phase==='login');set('serverFp','已记录的服务器指纹　'+hostPin);
    shown('renewRow');
  }
  set('finish',s.ready?'打开窗口检查或登录':'打开窗口登录 Claude');
  const last=s.last;
  set('sshResult',last&&!last.ok?last.reason:'');
  if(s.busy)timer=setTimeout(()=>{if(current==='ssh'||current==='desk')refreshSSH(false).catch(e=>info(e.message,true));},2400);
  if(moved&&current==='ssh'){
    if(inside)focusOn($('sshTitle'));else say(labels[phase]);
    if(last&&!last.ok)say(last.reason);
  }
}
let sshId=0,refreshId=0;
async function updateSSH(method,params){
  clearTimeout(timer);
  const id=++sshId,view=projectView,revision=grantRevision,page=current;
  // A background login can finish while the desk is waiting for a local folder.
  const deskPoll=page==='desk'&&method==='sshView'&&!params.recheck;
  const valid=()=>id===sshId&&page===current&&revision===grantRevision&&(deskPoll||view===projectView);
  let state;
  try{state=await rpc(method,params);}
  catch(err){if(valid())throw err;return false;}
  if(!valid())return false;
  renderSSH(state);return true;
}
function refreshSSH(recheck=true){return updateSSH('sshView',{recheck});}
async function refresh(initial=false){
  const id=++refreshId,revision=grantRevision,request=++usageRequest,view=projectView;
  const data=await rpc('view');
  if(id!==refreshId||!initial&&view!==projectView)return false;
  if(!usage(data.usage,request)||revision!==grantRevision)return false;
  set('version',data.version);
  set('personalTip',data.personal?(data.ssh.ready?'新项目默认由 Claude 干活，遇到困难找 DeepSeek 帮忙。':'现在只能用 DeepSeek。'):'这台电脑由主控电脑管理，能不能用 Claude，看主控电脑的规则和项目授权。');
  const prev=$('account').value;
  $('account').replaceChildren(...data.accounts.map(a=>option(a.id,a.name)));
  if(data.accounts.some(a=>a.id===prev))$('account').value=prev;
  else if(data.current)$('account').value=data.current;
  if(!data.accounts.length)$('account').append(option('','请先到「工作台」添加 DeepSeek 账号'));
  shown('accountPick',data.accounts.length!==1);
  set('ready',data.accounts.length?'已有账号，还没检查':'还没有账号');
  set('oldState',data.irvine?'已安装 0.20.5，能不能提问要检查一下':'没有找到能用的 0.20.5 版');
  irvineReady=!!data.irvine;
  if(data.ssh.ready&&(!data.irvine||!checked))$('site').value='ssh';
  renderSSH(data.ssh);resetModels();return true;
}

/* ---------- 用量 ---------- */
let meter;
function renderReport(){
  if(!meter)return;
  const {here,peers}=meter,week=document.querySelector('[name=period]:checked').value==='week';
  const label=x=>x===here?'这台电脑':'导入的电脑 '+x.device.slice(0,8);
  const active=[here,...peers].filter(x=>$('device').value==='all'||x.device===$('device').value);
  set('day',week?here.week.slice(5)+' 至 '+here.day.slice(5):here.day);
  const outside=active.some(x=>x!==here);
  set('coverage',outside?active.length+' 台电脑。其他电脑的用量是手动导入的，没有核实过来源。':'');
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
    time.textContent='更新时间：'+new Date(device.ts).toLocaleString('zh-CN');list.append(time);
    if(!groups.size){const p=document.createElement('p');p.textContent=device.day<here.day?'还没有今天的用量，没算进去':'没有记录';list.append(p);}
    for(const g of groups.values()){
      const site=g.site==='ds'?'DeepSeek':g.site==='legacy'?'Claude · 旧版记录，不知道走哪台服务器':g.site==='irvine'?'Claude · 尔湾':'Claude · 我的服务器 '+g.site.slice(4);
      row(list,site+' · '+(names[g.model]||g.model),
        g.calls+' 次'+(g.calls?' · 输入 '+number(g.input)+' · 输出 '+number(g.output)+' · 读取缓存 '+number(g.cacheRead)+' · 写入缓存 '+number(g.cacheWrite):'')+
        (g.pending?' · 还在等结果 '+g.pending:'')+(g.unknown?' · 结果不明 '+g.unknown:''),null,'h4');
    }
  }
  const unavailable=active.every(x=>!week&&x.day<here.day);
  for(const id of ['ds','claude']){
    set(id==='ds'?'dsTokens':'ccTokens',unavailable||(!confirmed.has(id)&&incomplete.has(id))?'未知':number(sums[id]));
  }
  shown('unknown',!!(pendingCount+missing));
  set('unknown',[pendingCount&&pendingCount+' 次还在等结果',missing&&missing+' 次结果或用量不明'].filter(Boolean).join('，')+'，没有算进总数。');
}
const weightTitles={sonnet:'Sonnet',opus:'Opus',haiku:'Haiku',fable:'Fable',input:'输入',output:'输出',read:'读取缓存',write:'写入缓存'};
const stamp=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const decimal=n=>Number(n.toFixed(3)).toString();
// Plain text instead of spin fields, so arrow keys can never change a value by accident.
const two=n=>String(n).padStart(2,'0');
function timeText(ms){const t=new Date(ms);return t.getFullYear()+'-'+two(t.getMonth()+1)+'-'+two(t.getDate())+' '+two(t.getHours())+':'+two(t.getMinutes());}
function readTime(text){
  const m=/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\s*[:：点]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?\D*$/.exec(text.trim());
  if(!m)return NaN;
  const [y,mo,d,h,mi,s]=m.slice(1).map(x=>Number(x||0)),t=new Date(y,mo-1,d,h,mi,s);
  return t.getFullYear()===y&&t.getMonth()===mo-1&&t.getDate()===d&&h<24&&mi<60&&s<60?t.getTime():NaN;
}
const readNumber=text=>/^\s*\d+(\.\d+)?\s*%?\s*$/.test(text)?parseFloat(text):NaN;
function wrong(id,msg){focusOn($(id));return Error(msg);}
function renderQuota(q){
  const last=q.latest;
  const live=last&&!q.expired;
  set('qState',!last?'还没填':q.expired?'已重置':q.stale?'数字太旧':q.reason?'还估不出来':'可信度：'+q.confidence);
  shown('qState',!!last);
  set('qUsed',live?'已用 '+decimal(last.used)+'%':'还没填');
  set('qBrief',live?'已用 '+decimal(last.used)+'%'+(q.stale?'，数字太旧':''):last?'已重置，请填新的数字':'还没填');
  shown('qBar',!!live);$('qBar').value=live?last.used:0;
  set('qTimes',last?(q.expired?'上次已用 '+last.used+'% · ':'')+'填写 '+stamp(last.ts)+' · 重置 '+stamp(last.reset):'');
  set('qSummary',q.reason||('已经分到每台电脑的有 '+decimal(q.covered)+' 个百分点，还有 '+decimal(q.unassigned)+' 个百分点不知道是谁用的。'));
  set('qBasis',live?'本周期开始 '+stamp(q.start)+' · '+q.samples+' 次填写 · '+q.intervals.filter(x=>!x.reason).length+' 段能对得上 · 不知道是谁用的 '+decimal(q.unassigned)+' 个百分点（包括第一次填写之前用掉的）。':'请先填写这个周期的官方数字');
  $('qDevices').replaceChildren();$('qIntervals').replaceChildren();
  if(!q.devices.length){const p=document.createElement('p');p.textContent='还估不出来';$('qDevices').append(p);}
  for(const d of q.devices){
    const label=d.id===meter.here.device?'这台电脑':'导入的电脑 '+d.id.slice(0,8);
    const estimate=d.points===null?'还估不出来':decimal(d.points)+' 个百分点';
    const detail='占已记录用量的 '+(d.share===null?'多少还不知道':decimal(d.share*100)+'%')+' · '+(!d.from?'导入的用量太旧，缺少明细':d.ts<last.ts?'请重新导入这台电脑的用量':'截至 '+stamp(last.ts));
    row($('qDevices'),label+' · '+estimate,detail+(d.points===null?'':' · 四舍五入可能差 ±'+decimal(d.rounding)+'，换算影响 '+decimal(d.variation)+' 个百分点'));
  }
  for(const x of [...q.intervals].reverse())row($('qIntervals'),stamp(x.from)+' 至 '+stamp(x.to),x.fromUsed+'% → '+x.toUsed+'% · 增加 '+decimal(x.delta)+' 个百分点 · '+(x.reason||'已按用量分到每台电脑'),null,'h4');
  shown('qUndo',!!last);shown('qConfirm',!!live);
  $('qReset').value=live?timeText(last.reset):'';
  $('qClean').checked=false;
  $('qWeights').replaceChildren();
  for(const [k,v] of Object.entries(q.weights)){
    const label=document.createElement('label'),field=document.createElement('input');
    label.textContent=weightTitles[k];field.type='text';field.inputMode='decimal';field.value=v;field.id='weight-'+k;
    label.append(field);$('qWeights').append(label);
  }
}
function updateReport(data){
  meter=data;renderQuota(data.quota);
  const select=$('device'),prev=select.value;
  select.replaceChildren(option('all','全部电脑'),option(data.here.device,'这台电脑'),
    ...data.peers.map(x=>option(x.device,'导入的电脑 '+x.device.slice(0,8))));
  if([...select.options].some(x=>x.value===prev))select.value=prev;
  shown('devicePick',!!data.peers.length);
  set('peerBrief',data.peers.length?'已导入 '+data.peers.length+' 台':'没有导入');
  $('outgoing').value=data.tooLarge?'':JSON.stringify(data.here);
  $('outgoing').placeholder=data.tooLarge?'用量记录太多，没法复制给别的电脑':'';
  $('copyOutgoing').disabled=!!data.tooLarge;
  syncPicks();renderReport();
}
$('device').onchange=renderReport;
for(const r of document.querySelectorAll('[name=period]'))r.onchange=renderReport;

/* ---------- 主控 ---------- */
let hub={devices:[],projects:[],history:[]},draft=null;
const levels={low:'低',medium:'中',high:'高',xhigh:'很高',max:'极高'};
const stages={'授权':'测试项目','隔离':'没同意的文件夹','配对':'服务器连接','DS':'DeepSeek','PowerShell':'运行命令','用量':'用量记录'};
const jobs={'等待领取':'等待对方开始','执行中':'正在测试'};
const testing=d=>['执行中','等待领取'].includes(d.job);
const line=(root,text,cls)=>{const p=document.createElement('p');p.textContent=text;if(cls)p.className=cls;root.append(p);};
const scope=p=>p.models.map(k=>names[k]).join('、')+'，思考强度最高到“'+levels[p.max]+'”';
function deviceState(d){return [d.online?'在线':'离线',d.policy.paused?'已暂停':'可以用',d.confirmed?'规则已生效':'规则还没生效'].join(' · ');}
function showControl(v){keepFocus(()=>renderControl(v),current==='control'?'devicesTitle':undefined);}
function renderControl(v){
  closeMenu();hub=v;
  set('hubStatus',v.warning||(v.running?'正在管理 · 已加入 '+v.devices.length+' 台电脑':'还没开始管理'));
  shown('hubStart',!v.running);shown('hubInvite',v.running);
  shown('hubMore',!!(v.running||v.direct||v.retryDirect));
  set('directStatus',v.direct?'Tailscale 直连已开启 · '+v.direct:v.retryDirect?'Tailscale 直连还没恢复，请确认 Tailscale 已经连上。':'');
  shown('devices',!!(v.running||v.devices.length||v.history.length));
  shown('removedList',!!v.history.length);$('removedRows').replaceChildren();
  for(const h of [...v.history].reverse()){
    row($('removedRows'),h.name+' · '+h.id.slice(0,8),stamp(h.at)+' · '+(h.replacement?'已换成 '+h.replacement.slice(0,8):'已移除')+
      ' · 原指纹 '+h.fingerprint+(h.success?' · 上次成功 '+stamp(h.success):''));
  }
  $('hubCode').value=v.code||'';shown('hubCodeBox',!!v.code);
  if(v.code)setTimeout(()=>{if($('hubCode').value===v.code){$('hubCode').value='';shown('hubCodeBox',false);}},600000);
  const joined=v.bound&&!v.revoked;
  set('managedStatus',v.missing?'和主控电脑的连接信息丢了，已经暂停问 Claude。请恢复原来的文件，或者重新加入。':v.revoked?'主控电脑已经不认这台电脑了。请用新的邀请码重新加入，再重新设置项目。':!v.bound?'没有加入':!v.last?'已提交，等主控电脑确认':
    '已加入 · '+(v.last.policy.paused?'已暂停':scope(v.last.policy))+' · 指纹 '+v.last.fingerprint+' · '+stamp(v.last.at));
  set('managedBrief',v.missing?'连接信息丢了，已经暂停问 Claude':v.revoked?'主控电脑已经不认这台电脑':!v.bound?'没有加入':!v.last?'等主控电脑确认':v.last.policy.paused?'已加入，已暂停':'已加入');
  set('goManaged',joined?'远程测试':'加入主控电脑');
  shown('manageJoin',!v.bound||!!v.revoked);shown('probeSettings',!!joined);
  $('probeProject').replaceChildren(option('','请选一个专门用来测试的项目'),...v.projects.map(x=>option(x.key,x.name)));
  $('probeProject').value=v.selected||'';$('allowProbe').checked=false;
  set('probeState',v.testing?'正在测试':v.selected?'已经同意测试':'还没同意测试');
  const list=$('deviceList');list.replaceChildren();
  if(!v.devices.length)line(list,'还没有电脑加入');
  for(const d of v.devices){
    const card=document.createElement('div');card.className='item';card.dataset.id=d.id;
    const text=document.createElement('div'),title=document.createElement('h3');
    const twin=v.devices.some(x=>x!==d&&x.name===d.name);
    title.textContent=d.name+(twin?' · '+d.id.slice(0,8):'');title.tabIndex=-1;title.id='name-'+d.id;text.append(title);
    line(text,deviceState(d));line(text,scope(d.policy),'small');
    if(d.job)line(text,'测试 · '+(jobs[d.job]||d.job),'small');
    else if(d.result)line(text,'上次测试'+(d.result.ok?'通过':'未通过'),'small');
    const buttons=document.createElement('div');buttons.className='row';
    const open=document.createElement('button');open.textContent='设置';open.id='set-'+d.id;open.setAttribute('aria-label','设置 '+title.textContent);open.dataset.device=d.id;
    const more=document.createElement('button');more.textContent='更多';more.id='more-'+d.id;more.setAttribute('aria-label','更多 '+title.textContent);
    more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');more.dataset.more=d.id;
    buttons.append(open,more);card.append(text,buttons);list.append(card);
  }
  if(current==='device-page')renderDevice();
  syncPicks();
}
function openDevice(id){draft={id};renderDevice();}
function renderDevice(){
  const d=hub.devices.find(x=>x.id===draft?.id);
  if(!d){if(current==='device-page')up();return;}
  // Keep unsaved ticks across a refresh, but never on top of a policy that changed meanwhile.
  if(draft.rev!==d.rev){
    draft={id:d.id,rev:d.rev};
    const box=$('policyModels');box.replaceChildren();
    for(const id of ['sonnet','opus','haiku','fable']){
      const l=document.createElement('label'),c=document.createElement('input');l.className='tick';
      c.type='checkbox';c.value=id;c.id='allow-'+id;c.checked=d.policy.models.includes(id);l.append(c,names[id]);box.append(l);
    }
    $('policyMax').value=d.policy.max;
  }
  set('deviceName',d.name);$('savePolicy').disabled=!hub.running;
  const box=$('deviceInfo');box.replaceChildren();
  line(box,deviceState(d));
  line(box,'指纹 '+d.fingerprint);line(box,'编号 '+d.id.slice(0,8)+(d.version?' · 插件版本 '+d.version:''));
  line(box,'连接 '+siteText(d));line(box,d.online&&d.active!=null?d.active+' 次提问还在等结果':'不知道有没有正在问的');
  const t=$('deviceTest');t.replaceChildren();
  if(d.job)line(t,jobs[d.job]||d.job);
  if(!d.online)line(t,'不在线，现在不能测试');
  else if(!d.ready&&!d.job)line(t,'要先在那台电脑上同意测试');
  if(d.result){
    const failed=d.result.steps.find(x=>!x.ok);
    const hints={'授权':'检查默认的 DeepSeek 账号，以及测试文件夹有没有设置好','隔离':'检查没有同意的文件夹是不是真的用不了','配对':'检查主控电脑允许的模型、服务器连接和 Claude 登录','DS':'检查 DeepSeek 能不能连上、还有没有余额','Claude':'检查 Claude 额度有没有用完、有没有回答','PowerShell':'检查文件夹还在不在、这台电脑能不能运行命令','用量':'检查这次提问有没有记到用量里'};
    line(t,'最近结果 · '+(d.result.ok?'通过':'未通过')+' · '+stamp(d.result.at));
    if(failed)line(t,'可以这样查 · '+hints[failed.stage]);
    const ol=document.createElement('ul');
    for(const x of d.result.steps){const li=document.createElement('li');li.textContent=(stages[x.stage]||x.stage)+' '+(x.ok?'通过':'失败')+'，'+x.ms+' 毫秒';ol.append(li);}
    t.append(ol);
  }else if(!d.job&&d.online&&d.ready)line(t,'还没测试过');
  if(d.success)line(t,'上次成功 · '+stamp(d.success));
  syncPicks();
}
const siteText=d=>d.sites?.map(routeName).join('、')||(d.sites?'还没有能用的 Claude 连接':'不知道用哪个连接');
function hubMenu(b){
  const v=hub,items=[];
  const add=(label,action,extra={})=>items.push({label,action,run:()=>perform(action,b),...extra});
  if(v.running&&!v.direct)add('开启 Tailscale 直连','controlDirect');
  if(v.direct||v.retryDirect)add('关闭 Tailscale 直连','controlLocal');
  if(v.running)add('停止管理','controlStop',{danger:true});
  openMenu(b,'更多',items);
}
function deviceMenu(b){
  const d=hub.devices.find(x=>x.id===b.dataset.more);if(!d)return;
  const off=!hub.running,title=d.name;
  const check='指纹 '+d.fingerprint+' · 连接 '+siteText(d);
  // id, rev and fingerprint are frozen here. If the device changes meanwhile, the hub refuses the request.
  const arg={id:d.id,rev:d.rev,policy:d.policy,fingerprint:d.fingerprint};
  const item=(label,action,confirm,ok)=>({label,action,disabled:off,danger:!!confirm&&action!=='controlReplace',
    run:async()=>{if(!confirm||await ask(confirm,check,ok))await perform(action,b,arg);}});
  const test=item('测试','controlTest');
  test.disabled=off||!d.ready||!d.confirmed||d.policy.paused||testing(d);
  openMenu(b,'更多 '+title,[
    item(d.policy.paused?'恢复使用':'暂停使用','controlPause'),test,
    item('换一台电脑','controlReplace','给「'+title+'」换一台电脑？','生成邀请码'),
    item('立即断开','controlCut','断开并暂停「'+title+'」？','断开并暂停'),
    item('移除','controlRemove','移除「'+title+'」？','移除')
  ]);
}
async function controlAction(act,arg){
  const p={action:act.slice(7).toLowerCase()};
  if(['replace','remove','cut','test','pause','policy'].includes(p.action)){
    if(p.action==='policy'){
      const d=hub.devices.find(x=>x.id===draft?.id);
      if(!d)throw Error('电脑有变化，请刷新。');
      p.policy={paused:d.policy.paused,max:$('policyMax').value,models:[...$('policyModels').querySelectorAll('input:checked')].map(x=>x.value)};
      if(!p.policy.models.length)throw Error('请至少选一个模型。');
      p.id=d.id;p.rev=draft.rev;
    }else{
      p.id=arg.id;p.rev=arg.rev;
      if(p.action==='pause'){p.action='policy';p.policy={...arg.policy,paused:!arg.policy.paused};}
      if(['replace','remove'].includes(p.action))p.confirm=arg.fingerprint;
    }
  }
  if(p.action==='join'){
    p.code=$('manageCode').value.trim();p.name=$('managedName').value.trim();
    if(!p.name)throw wrong('managedName','请给这台电脑起个名字。');
    if(!p.code)throw wrong('manageCode','请填邀请码。');
    p.url=$('hubUrl').value.trim();$('manageCode').value='';shown('hubUrlRow');
  }
  if(p.action==='consent'){
    if(!$('allowProbe').checked||!$('probeProject').value)throw Error('请先选一个测试项目，再勾选允许测试。');
    p.key=$('probeProject').value;p.confirm=true;
  }
  if(p.action==='revoke'){p.action='consent';p.key=null;}
  const from=current,v=await rpc('control',p);
  // An invitation that arrives after the user left the page must not stay on a hidden page.
  if(v.code&&current!=='control')v.code='';
  showControl(v);
  if(from!==current)return;
  if(v.code)focusOn($('copyHub'));
  if(p.action==='remove'){focusOn($('devicesTitle'));info('已移除。');}
  if(p.action==='replace')info('邀请码已生成。新电脑加入之前，旧电脑还能用。');
  if(p.action==='cut')info('已暂停，正在断开。已经发出去的提问可能还会算用量。');
  if(p.action==='policy')info('已保存，对方电脑收到后生效。');
  if(p.action==='test')info('测试已开始。');
  if(p.action==='join')info(v.bound?'已加入。':'');
  if(p.action==='consent')info(p.key?'已同意测试。':'已经不再允许测试。');
  if(p.action==='start')info('已开始管理。');
  if(p.action==='stop')info('已停止管理。');
  if(p.action==='direct')info('Tailscale 直连已开启。');
  if(p.action==='local')info('Tailscale 直连已关闭。');
}

/* ---------- 开通新电脑 ---------- */
let adminSite,verified,adminPoll,adminRunning=false,adminSaid='',manualScript='';
function readNote(id){
  const note=$(id).value.normalize('NFC').replace(/\s/g,' ').replace(/\p{C}/gu,'').replace(/ +/g,' ').trim();
  if(!note)throw wrong(id,'请写备注。');
  if([...note].length>40)throw wrong(id,'备注最多 40 个字。');
  return note;
}
function hideScript(){shown('manualScript',false);$('script').value='';}
$('adminNote').oninput=hideScript;
$('fpChecked').onchange=()=>{$('adminStart').disabled=adminRunning||!$('fpChecked').checked;};
$('addSource').onchange=()=>shown('sourceRow',$('addSource').checked);
let adminRevision=0,adminUser='',adminJob='';
function clearReceipt(){
  shown('adminResult',false);shown('issued',false);$('issuedLine').value='';
  set('issuedPin','');set('adminProgress','');adminSaid='';
}
// Each fresh application invalidates both scheduled polls and requests already in flight.
async function checkAdmin(method='adminStatus',params){
  const revision=++adminRevision;
  clearTimeout(adminPoll);
  let r;
  try{r=await rpc(method,params);}
  catch(err){if(revision===adminRevision)throw err;return;}
  if(revision!==adminRevision)return;
  const selected=$('pubIn').value.trim();
  const mismatch=selected&&(!verified||r.fp!==verified||r.user!==adminUser)||
    $('host').value&&(r.host!==$('host').value||String(r.port)!==$('port').value);
  if(r.state!=='idle'&&(mismatch||!r.id||adminJob&&r.id!==adminJob)){
    clearReceipt();adminRunning=false;$('fpChecked').onchange();
    if(current==='invite')info('上一次的结果和当前申请不同，没有显示回执。请检查申请和公钥指纹。',true);
    return;
  }
  if(r.id)adminJob=r.id;
  adminRunning=r.state==='running';$('fpChecked').onchange();
  const text=((r.note?r.note+' · ':'')+(r.user||'')+' '+(r.message||'还没有开通记录。')).trim();
  keepFocus(()=>{shown('adminResult');set('adminProgress',text);
    shown('issued',!!r.receipt);$('issuedLine').value=r.receipt||'';set('issuedPin',r.serverFingerprint||'');},'adminStatus');
  if(text!==adminSaid){adminSaid=text;if(current==='invite')say(text);}
  if(adminRunning)adminPoll=setTimeout(()=>checkAdmin().catch(()=>{if(current==='invite')info('请点「查看开通结果」。',true);}),2200);
}
function resetAdmin(){
  adminRevision++;clearTimeout(adminPoll);adminUser=adminJob='';adminRunning=false;clearReceipt();
  $('fpChecked').checked=false;$('fpChecked').onchange();verified='';$('addSource').checked=false;shown('sourceRow',false);$('sourceIp').value='';$('adminNote').value='';
  shown('admin',false);manualScript='';hideScript();
}
/* ---------- 已开通的电脑 ---------- */
const openedStates={ok:'已开通',manual:'手动开通，结果未核实',added:'以前开通的',unknown:'不确定有没有开通成功'};
function showOpened(rows){
  const list=$('openedList');list.replaceChildren();
  if(!rows.length)line(list,'还没有记录');
  for(const d of [...rows].sort((a,b)=>b.at-a.at)){
    const card=document.createElement('div');card.className='item';
    const text=document.createElement('div'),title=document.createElement('h2');
    title.textContent=d.note;title.tabIndex=-1;title.id='opened-'+d.user;text.append(title);
    line(text,(openedStates[d.state]||openedStates.unknown)+' · '+(d.state==='added'?'补记于 ':'')+stamp(d.at));line(text,d.user,'small');
    if(d.fingerprint)line(text,'公钥指纹 '+d.fingerprint,'small');
    const edit=document.createElement('button');edit.textContent='改备注';edit.id='note-'+d.user;
    edit.setAttribute('aria-label','改备注 '+d.note);edit.setAttribute('aria-expanded','false');
    edit.onclick=()=>{
      const old=$('noteForm'),again=old?.dataset.user===d.user;
      if(old){$('note-'+old.dataset.user).setAttribute('aria-expanded','false');old.remove();}
      if(again)return;
      const form=document.createElement('div');form.id='noteForm';form.dataset.user=d.user;
      const label=document.createElement('label'),input=document.createElement('input');
      label.textContent='备注';input.type='text';input.id='newNote';input.required=true;input.autocomplete='off';input.value=d.note;label.append(input);
      const save=document.createElement('button');save.id='saveNote';save.textContent='保存';save.dataset.action='saveNote';
      input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();save.click();}if(e.key==='Escape'){e.preventDefault();edit.click();focusOn(edit);}};
      form.append(label,save);card.after(form);edit.setAttribute('aria-expanded','true');focusOn(input);input.select();
    };
    card.append(text,edit);list.append(card);
  }
}
function networkNote(r){
  const tip=r.via==='TUN'?'你开着代理或 VPN 的虚拟网卡（TUN）。如果连不上服务器，不用关掉它，只要把服务器的 IP 设成不走代理，再检查一次。':
    r.via==='UNKNOWN'?'没认出走的是哪种网络，请检查一下网络设置。':'';
  return '网络类型 '+r.via+' · 对外 IP '+(r.ip==='-'?'没有查到':r.ip)+'。'+tip;
}

/* ---------- 工作台 ---------- */
const projectErrors={
  CANCELLED:'已取消，或者账号换过了。请先看看左边的任务列表，任务可能已经建好了。',
  BUSY:'已有选择窗口开着，请先处理它。',
  RATE_LIMITED:'点得太快了，请等 3 秒再选。',
  PERMISSION_DENIED:'没有「工作区」权限，或者账号换过了。请先看看左边的任务列表和现在的账号，再到 Cindy 的插件页检查这个权限。',
  UNSUPPORTED:'这里不能选文件夹，请在电脑上的 Cindy 里手动选。',
  INVALID_REQUEST:'这里不能直接选文件夹，请在这台电脑的 Cindy 里新建任务时选。',
  DIR_NOT_FOUND:'找不到文件夹。请检查移动硬盘有没有插好、文件夹有没有挪走，再看看左边的任务列表。',
  NOT_DIRECTORY:'请选一个能打开的文件夹。也先看看左边的任务列表。',
  HOST_NOT_READY:'Cindy 还没准备好。请先看看左边的任务列表，或者手动选。',
  INTERNAL:'不知道有没有做成。请先看看选择窗口和左边的任务列表。没有新任务的话，到 Cindy 设置的「模型供应商」检查默认模型能不能用，再手动选项目。'
};
let folderPending=false,projectView=0;
function clearProject(){
  projectView++;lateWorkspace=null;
  $('projectResult').replaceChildren();shown('projectResult',false);
  shown('projectHint',false);$('projectPath').value='';
}
function projectFeedback(r){
  const root=$('projectResult'),created=r?.state==='created',reused=r?.state==='reused';
  // An accidental second click must not erase the task we just found.
  if(!root.hidden&&r?.state==='RATE_LIMITED'){info(projectErrors.RATE_LIMITED);return;}
  // Finding the existing task is a success. Only results that need checking use the warning colour.
  root.replaceChildren();root.classList.toggle('warn',!created&&!reused&&!['CANCELLED','BUSY','RATE_LIMITED'].includes(r?.state));
  root.classList.toggle('found',reused);
  const add=(tag,value,style)=>{const el=document.createElement(tag);el.textContent=value;if(style)el.className=style;root.append(el);};
  if(created||reused){
    add('h3',created?'已经建好一个空任务，在左边的任务列表里':'找到以前的任务，没有自动打开');
    if(r.name)add('p','文件夹「'+r.name+'」');
    add('p',created?'任务叫「本机项目任务」，也可能在「对话」分组里。发送前看一下，模型要选「Claude 远程」。':
      '在左边的项目或「对话」分组里。它用的可能是项目的另一份副本，请看看文件夹位置、分支和模型对不对。要做新的事，请新建任务。');
  }else add('p',Object.hasOwn(projectErrors,r?.state)?projectErrors[r.state]:projectErrors.INTERNAL);
  shown('projectResult');say([...root.children].map(x=>x.textContent).join('。'));
}
async function openProject(){
  const view=++projectView;
  shown('projectHint',false);$('projectPath').value='';
  const display=r=>{if(view===projectView)projectFeedback(r);};
  try{display(await rpc('ensureProject',{},display));}
  catch{display({state:'INTERNAL'});}
}

/* ---------- 操作 ---------- */
async function action(act,button,arg){
  if(act==='reportIssue')return reportIssue();
  if(act==='ensureProject')return openProject();
  if(act==='chooseProject'){
    const view=projectView;
    const r=await rpc(act);
    if(view!==projectView)return;
    if(r.cancelled){info('已取消，什么都没改。');return;}
    $('projectPath').value=r.path;shown('projectHint');info('已找到位置。');focusOn($('copyPath'));return;
  }
  if(act?.startsWith('control'))return controlAction(act,arg);
  if(['saveQuota','undoQuota','saveWeights','resetWeights'].includes(act)){
    const q=meter.quota;
    let params;
    if(act==='saveQuota'){
      const used=readNumber($('qPercent').value),reset=readTime($('qReset').value),ts=$('qAt').value.trim()?readTime($('qAt').value):Date.now();
      if(!(used>=0&&used<=100))throw wrong('qPercent','已用百分之几要填 0 到 100 的数字。');
      if(Number.isNaN(reset))throw wrong('qReset','重置时间的格式不对。');
      if(Number.isNaN(ts))throw wrong('qAt','查看时间的格式不对。');
      params={action:'record',used,reset,ts,clean:$('qClean').checked};
    }else if(act==='undoQuota')params={action:'undo',ts:q.latest.ts};
    else if(act==='resetWeights')params={action:'weights',weights:q.defaults};
    else{
      const weights={};
      for(const k of Object.keys(q.weights)){
        const n=readNumber($('weight-'+k).value);
        if(!(n>=0.01&&n<=100))throw wrong('weight-'+k,weightTitles[k]+'要填 0.01 到 100 的数字。');
        weights[k]=n;
      }
      params={action:'weights',weights};
    }
    const data=await rpc('quota',params);keepFocus(()=>updateReport(data),button.id);
    $('qPercent').value='';$('qAt').value='';
    info(act==='undoQuota'?'已撤销最近一次填写。':params.action==='weights'?'比例已保存。':'已保存。');return;
  }
  if(act==='importReport'){
    const snapshot=$('incoming').value.trim();
    if(!snapshot)throw wrong('incoming','请先粘贴其他电脑的用量。');
    updateReport(await rpc('importReport',{snapshot}));
    $('incoming').value='';$('device').value='all';syncPicks();renderReport();info('已导入。');return;
  }
  if(act==='refresh'){
    const hadPicker=folderPending||!!lateWorkspace;
    clearProject();
    if((parents[current]||current)==='control'){await controlAction('controlView');info('已刷新。');return;}
    if(current==='opened'){const r=await rpc('adminDevices');keepFocus(()=>showOpened(r.devices));info('已刷新。');return;}
    if(current==='ssh'&&!await refreshSSH())return;
    if(!await refresh())return;
    if((parents[current]||current)==='usage'){const r=await rpc('report');keepFocus(()=>updateReport(r));}
    info(hadPicker?'已刷新。刚才选文件夹的结果不会再显示，请看看原来的窗口和左边的任务列表。':'已刷新。');return;
  }
  if(act==='settings'){
    const r=await fetch('/harnesses/open-settings',{method:'POST',body:JSON.stringify({id:'ds-router'})});
    if(!r.ok)throw Error('没能自动打开。请到 Cindy 设置的「模型供应商」里找「Claude 远程」。');
    return;
  }
  if(act==='dsCheck'){
    const account=$('account').value;
    if(!account)throw Error('请先点「管理 DeepSeek 账号」添加账号，再点「刷新」。');
    const r=await rpc(act,{account});if(!r.models.length)throw Error('这个账号里没有能用的模型。');
    set('ready','可以用 · '+r.models.join('、'));info('DeepSeek 可以用。');return;
  }
  if(act==='check'||act==='old'||act==='sshCheck'){
    const site=act==='old'?'irvine':act==='sshCheck'?'ssh':$('site').value;
    const prevModel=checked===site?$('model').value:'';
    if(act==='check')resetModels(true);
    const checkView=projectView,checkRevision=grantRevision;
    const r=await rpc('check',{site});
    if(act==='check'&&(checkView!==projectView||checkRevision!==grantRevision))return;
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
      shown('grantOptions');$('loadModels').classList.remove('primary');$('pick').disabled=!$('account').value;
    }
    info(act==='check'?'Claude 可以用。':msg);return;
  }
  if(act==='pick'){
    if(checked!==$('site').value)throw Error('请先检查 Claude 能不能用。');
    const cfg={site:checked,ccRole:$('ccRole').value,account:$('account').value,model:$('model').value,includeSubdirs:$('includeSubdirs').checked};
    clearChoice();
    const view=projectView;
    const r=await rpc('pick',{account:cfg.account});
    if(view!==projectView)return;
    if(checked!==cfg.site||cfg.site!==$('site').value||cfg.account!==$('account').value||cfg.model!==$('model').value||cfg.ccRole!==$('ccRole').value||cfg.includeSubdirs!==$('includeSubdirs').checked)throw Error('设置改过了，请重新选择文件夹。');
    if(r.cancelled){clearChoice();info('已取消，什么都没改。');return;}
    choice={...cfg,ticket:r.ticket};
    set('choice',r.path);set('policy',roleNote(cfg.ccRole)+'同意后，'+(cfg.includeSubdirs?'这个文件夹和里面的子文件夹':'只有这个文件夹')+'可以通过'+routeName(cfg.site)+'使用 Claude '+names[cfg.model]+'，任务需要的内容会原样发过去。次数不限，用量和费用照算。');
    shown('inheritChoice',!!r.parent);shown('inheritNote',!!r.parent);
    if(r.parent)set('inheritNote','也可以不单独设置，直接用上一层文件夹 '+r.parent.name+' 的设置：'+routeName(r.parent.site)+'，Claude '+names[r.parent.model]+'。'+roleNote(r.parent.ccRole)+(r.parent.literature&&!r.parent.ccRole?'上一层原来允许的查资料也保留。':''));
    shown('consent');focusOn($('consentTitle'));return;
  }
  if(act==='cancelGrant'){clearChoice();focusOn($('pick'));return;}
  if(act==='grant'||act==='inherit'){
    if(!choice)throw Error('请先选择项目。');
    const p=choice;clearChoice();
    const view=projectView,revision=grantRevision,request=++usageRequest;
    let r;
    try{r=await rpc('grant',{...p,inherit:act==='inherit'});}
    catch(err){if(view===projectView&&revision===grantRevision)throw err;return;}
    if(!usage(r.usage,request))return;
    if(view!==projectView||revision!==grantRevision||current!=='grantEdit')return;
    $('includeSubdirs').checked=false;$('ccRole').value=$('site').value==='ssh'?'lead':'text';chooseRole();
    up();
    info(act==='inherit'?'已改用上一层文件夹的设置。':'设置好了。');return;
  }
  if(act==='revoke'){
    const request=++usageRequest,view=projectView;
    const r=await rpc(act,{key:button.dataset.key});
    if(!usage(r.usage,request)||view!==projectView||current!=='grant')return;
    focusOn($('grantsTitle'));
    info(r.revoked===false?'列表有变化，已更新。请核对当前授权。':'已取消授权。',r.revoked===false);return;
  }
  if(act==='adminCheck'){
    const site=adminSite;
    if(!site?.address)throw Error('请先读取管理设置。');
    set('laneInfo','正在检查能不能连上、是不是那台服务器、有没有管理权限。不会开通账号。');
    let r;
    try{r=await rpc(act,{host:site.address,port:site.port,transport:site.transport});}
    catch(err){if(site===adminSite)set('laneInfo','检查没有完成');throw err;}
    if(site===adminSite){set('laneInfo',r.message);badge('lane',laneName()+(r.ok?' · 检查通过':' · 检查未通过'),r.ok);if(current==='invite')say(r.message);}
    return;
  }
  if(act==='adminProfile'){
    const site=await rpc(act);adminSite=site;
    if(!adminSite.address)throw Error('这台电脑还没设置成管理电脑，请先运行管理员包里的 Start.cmd。只是想连接服务器的话，不用管这一页。');
    badge('lane',laneName()+' · 还没检查',false);
    set('laneInfo',(adminSite.vm||adminSite.address)+' · '+(adminSite.transport==='iap'?'Google IAP 连不上就停下，不会改成直接连接。':'这台电脑的 IP 要先在服务器的允许名单里。'));
    shown('adminCheck');
    $('host').value=adminSite.address;$('port').value=adminSite.port;resetAdmin();shown('invitation',false);act='makeInvite';
  }
  if(act==='adminStatus')return checkAdmin();
  if(act==='copyScript'){
    const key=$('pubIn').value,fp=verified,note=readNote('adminNote'),script=manualScript;
    if(!fp||!script)throw Error('请先检查申请。');
    await rpc('adminNote',{key,note,state:'manual'});
    // 等待保存时，可能已切换申请、修改备注或离开页面。
    if(current!=='invite'||verified!==fp||$('pubIn').value!==key||script!==manualScript||readNote('adminNote')!==note)return;
    $('script').value=script;shown('manualScript');await copy('script',button);return;
  }
  if(act==='adminStart'){
    if(!$('fpChecked').checked||!verified||!adminSite?.address)throw Error('请先读取管理设置，检查申请，再勾选指纹已经对过。');
    const note=readNote('adminNote');
    const ip=$('addSource').checked?$('sourceIp').value.trim():'';
    if($('addSource').checked&&!ip)throw wrong('sourceIp','请填要放行的 IP 地址。');
    adminJob='';clearReceipt();$('adminStatus').disabled=true;
    try{await checkAdmin(act,{publicKey:$('pubIn').value,host:$('host').value,port:$('port').value,fp:verified,ip,note,transport:adminSite.transport});}
    finally{$('adminStatus').disabled=false;}
    return;
  }
  if(act==='saveNote'){
    const note=readNote('newNote'),user=$('noteForm').dataset.user;
    const r=await rpc('adminNote',{key:user,note});showOpened(r.devices);focusOn($('note-'+user));info('已保存。');return;
  }
  if(act==='addNote'){
    const key=$('oldKey').value.trim();
    if(!key)throw wrong('oldKey','请填公钥或账号名。');const note=readNote('oldNote');
    const r=await rpc('adminNote',{key,note});$('oldKey').value=$('oldNote').value='';showOpened(r.devices);focusOn($('opened-'+r.user));info('已保存。');return;
  }
  if(act==='newRequest'){
    const before=pairState;shown('requestBox',false);$('requestOut').value='';
    const r=await rpc(act);
    if(before!==pairState||r.line!==['CINDY-REQUEST',before.address,before.port,r.via,r.ip,before.publicKey].join(' '))throw Error('申请内容变了，请刷新再试。');
    $('requestOut').value=r.line;set('networkHint',networkNote(r));shown('requestBox');focusOn($('copyRequest'));return;
  }
  if(act==='reuseHost'){
    if(!pairState.ready)throw Error('请先把这台电脑连好。');
    $('host').value=pairState.address;$('port').value=pairState.port;resetAdmin();shown('invitation',false);act='makeInvite';
  }
  if(act==='makeInvite'||act==='provision'){
    const host=$('host').value,port=$('port').value,publicKey=$('pubIn').value;
    if(act==='provision')resetAdmin();
    const revision=adminRevision;
    const r=await rpc(act,act==='makeInvite'?{host,port}:{publicKey,host,port});
    if(host!==$('host').value||port!==$('port').value)return;
    if(act==='makeInvite'){$('inviteOut').value=r.invite;shown('invitation');focusOn($('copyInvite'));return;}
    if(revision!==adminRevision||publicKey!==$('pubIn').value)return;
    set('adminInfo',r.user+'　公钥指纹　'+r.keyFingerprint);manualScript=r.script;shown('adminRequest',!!r.address);
    if(r.address)set('adminNetwork',r.address+' · '+r.port+'。'+networkNote(r));
    $('manualAdmin').open=!adminSite;
    verified=r.keyFingerprint;adminUser=r.user;
    shown('directAdmin',adminSite?.address===host&&String(adminSite.port)===port);
    shown('cloudChoice',!!adminSite?.cloud);
    if(r.ip&&r.ip!=='-'&&['WLAN','LAN'].includes(r.via))$('sourceIp').value=r.ip;
    shown('admin');focusOn($('adminTitle'));
    // 以前开通过的，把备注带出来。
    const known=await rpc('adminDevices').catch(()=>null);
    if(revision===adminRevision&&verified===r.keyFingerprint&&adminUser===r.user&&!$('adminNote').value)$('adminNote').value=known?.devices.find(x=>x.user===r.user)?.note||'';
    return;
  }
  if(act==='inspectInvite'){
    const invite=$('inviteLine').value.trim();const r=await rpc(act,{invite});if(invite!==$('inviteLine').value.trim())return;
    preview={...r,invite};set('pairInfo','服务器 '+r.address+' · 端口 '+r.port);shown('pairFields');focusOn($('pair'));return;
  }
  if(act==='inspectReply'){
    const receipt=$('receipt').value.trim();
    const r=await rpc(act,{receipt});if(receipt!==$('receipt').value.trim())return;
    clearPin();hostPin=r.serverFingerprint;set('serverFp','回执里的服务器指纹　'+hostPin);shown('confirmFields');focusOn($('trust'));return;
  }
  if(act==='finish'||act==='pair'||act==='node-install'){
    if(act==='finish'&&(!hostPin||!$('trust').checked))throw Error('请先和管理员对过服务器指纹，再勾选。');
    if(act==='pair'&&!preview)throw Error('请先检查邀请码里的地址。');
    const params=act==='finish'?{expected:hostPin,receipt:$('receipt').value.trim(),renewLogin:$('renewLogin').checked}:act==='pair'?{invite:preview.invite}:{};
    await updateSSH(act,params);return;
  }
}
const laneName=()=>adminSite.transport==='iap'?'Google IAP':'直接连接';
async function perform(act,b,arg){
  if(b.disabled||b.getAttribute('aria-busy')==='true')return;
  const selecting=pickers.has(act);
  if(selecting){
    if(folderPending){info('请先处理已打开的选择窗口。');return;}
    if(lateWorkspace){info('上次选的还没有结果，请先看看原来的窗口和左边的任务列表。窗口已经关了的话，请点「刷新」再选。');return;}
    folderPending=true;
    if(act!=='ensureProject')clearProject();
  }
  const view=projectView,page=current;
  info('');const label=b.querySelector('[data-label]')||b,old=label.textContent;b.setAttribute('aria-busy','true');
  const later=setTimeout(()=>{label.textContent='等待中…';},350);
  const slow=selecting?0:setTimeout(()=>say('请稍候'),1200);
  try{await action(act,b,arg);}
  catch(err){if(!selecting||view===projectView)info(err.message,true);}
  finally{
    if(selecting)folderPending=false;
    clearTimeout(later);clearTimeout(slow);if(label.textContent==='等待中…')label.textContent=old;b.removeAttribute('aria-busy');
    // The pressed button may be gone by now. Stay on the page instead of falling back to the document.
    if(page===current&&!visible(document.activeElement))focusOn(visible(b)?b:current==='ssh'?$('sshTitle'):heading());
  }
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b||b.disabled||b.getAttribute('aria-busy')==='true')return;
  const d=b.dataset;
  if(d.tab){if(d.tab===current){focusOn(heading());load(current);}else go(d.tab);return;}
  if(d.go){go(d.go);return;}
  if(d.device){go('device-page',d.device);return;}
  if('back'in d){up();return;}
  if(d.more){deviceMenu(b);return;}
  if(b.id==='hubMore'){hubMenu(b);return;}
  if(d.local==='relogin'){
    const open=b.getAttribute('aria-expanded')!=='true';
    b.setAttribute('aria-expanded',String(open));shown('confirmFields',open);if(open)focusOn($('trust'));return;
  }
  if(d.copy){copy(d.copy,b);return;}
  if(d.action)perform(d.action,b);
});
for(const [id,note] of [['pair','pairInfo'],['trust','serverFp'],['copyRequest','networkHint'],['fpChecked','adminInfo'],['copyPath','projectPath']])$(id).setAttribute('aria-describedby',note);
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
$('manageCode').oninput=()=>shown('hubUrlRow',!$('manageCode').value.trim().startsWith('DS6.'));
syncPicks();focusOn(heading());
refresh(true).catch(e=>{set('ready','没连上');info(e.message,true);});
