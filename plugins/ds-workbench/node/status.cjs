'use strict';
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const readline=require('node:readline');
const {randomUUID}=require('node:crypto');
const {MODELS,version,Notice,root,folderId,apiKey,hash,validKey,saveKey}=require('./common.cjs');
const {personalState}=require('./state.cjs');
const {models}=require('./deepseek.cjs');
const {catalog,installed}=require('./advisor.cjs');
const {createSSH,routeFrom}=require('./ssh-route.cjs');
const pairing=require('./pairing.cjs');
const guide=require('./guide.cjs').createGuide();
const db=personalState();
const issues=require('./issue-worker.cjs').start();
const {filter}=require('./control.cjs');
const control=require('./managed.cjs').manager(db);
const permitted=async route=>filter(await catalog(route),(await db.management.current())?.policy);
if(control.host.configured())control.host.start().then(()=>control.host.restore()&&control.host.network(true)).catch(()=>{});
const pulse=setInterval(()=>{issues.check();control.tick().catch(()=>{});},10000);
pulse.unref();
control.tick().catch(()=>{});
process.stdin.once('end',()=>{clearInterval(pulse);issues.close();control.host.stop();});
const accounts=new Map(),selections=new Map();
const supported=process.platform==='win32'&&process.arch==='x64';
let busyLogin=false;
function remember(key,dir){
  if(!key)return null;
  const id=hash(key).slice(0,16);
  accounts.set(id,{id,name:dir?'Cindy 账号 · '+id.slice(0,6):'这台电脑的默认账号',dir});
  return id;
}
async function primary(){
  const key=await apiKey();
  const id=remember(key);
  for(const [k,a] of accounts)if(!a.dir&&k!==id)accounts.delete(k);
  return id;
}
async function account(id){
  const a=accounts.get(id);
  if(!a)throw new Notice('请先添加 DeepSeek 账号，再点「刷新」。');
  const key=await apiKey(a.dir);
  if(!key||hash(key).slice(0,16)!==id)throw new Notice('账号有变化，请点「刷新」。');
  return key;
}
async function snapshot(){
  const current=await primary();
  let irvine=false;
  try{installed();irvine=true;}catch{}
  const ssh=await guide('view');
  return {version,supported,accounts:[...accounts.values()].map(x=>({id:x.id,name:x.name})),current,
    irvine,ssh,personal:db.personal,usage:db.summary(true)};
}
const admin=require('./admin.cjs').manager();
async function handle(method,p){
  if(method==='reportIssue')return issues.manual(p);
  if(method==='issueOnline'){issues.online();return {ok:true};}
  if(['adminProfile','adminCheck','adminStatus','adminStart','adminDevices','adminNote'].includes(method))return admin(method,p);
  if(method==='status')return {supported,models:MODELS,version,personal:db.personal};
  if(method==='accountStatus'){
    const key=await apiKey(p.accountDir);const id=remember(key,p.accountDir);
    if(!id)return {state:'signed-out'};
    return {state:'signed-in',identity:{name:p.accountDir?'DeepSeek · '+id.slice(0,6):'DeepSeek · 这台电脑的默认账号'},fingerprint:id};
  }
  if(method==='accountLogin'){
    if(p.methodId!=='api-key')return {ok:false,error:'unsupported'};
    if(busyLogin)return {ok:false,error:'busy'};
    if(!validKey(p.secret))return {ok:false,error:'invalid-secret'};
    busyLogin=true;
    try{
      const available=await models(p.secret);
      if(!available.length)return {ok:false,error:'invalid-secret',message:'这个账号里没有能用的 DeepSeek 模型。'};
      await saveKey(p.accountDir??path.join(root(),'primary'),p.secret);
      remember(p.secret,p.accountDir);return {ok:true};
    }catch(e){return {ok:false,error:'failed',message:e instanceof Notice?e.message:'没能验证 DeepSeek 账号，请检查网络。'};}
    finally{busyLogin=false;}
  }
  if(method==='accountLoginCancel')return {ok:true};
  if(method==='view')return snapshot();
  if(method==='control')return control.handle(p);
  if(method==='report')return db.report();
  if(method==='quota')return db.quota(p);
  if(method==='importReport')return db.report(p.snapshot??'');
  if(method==='dsCheck'){
    const found=await models(await account(p.account));
    return {models:found.map(m=>m.name.replace('Claude 远程 · ','DeepSeek '))};
  }
  if(method==='check'){
    if(p.site==='ssh'){
      const route=createSSH(routeFrom());await route.check(AbortSignal.timeout(65000));
      return {models:await permitted(route),note:'服务器能连上，Claude 也已登录。能用哪些模型和功能，要在任务里真正用过才知道。'};
    }
    if(p.site!=='irvine')throw new Notice('请选择一个已经连好的 Claude 连接。');
    return {models:await permitted(),note:'已读到尔湾能用的模型。第一次真正提问时，会再检查这台电脑有没有权限。'};
  }
  if(method==='picked'){
    const project=folderId(p.path);
    const real=project.real;
    if(real===path.parse(real).root||real.toLowerCase()===os.userInfo().homedir.toLowerCase()||real.startsWith('\\\\')||fs.lstatSync(p.path).isSymbolicLink())throw new Notice('请选一个具体的项目文件夹，不能选整个硬盘、用户主文件夹或快捷链接。');
    selections.clear();const ticket=randomUUID(),stamp=db.grantStamp(project);
    const parent=p.account?db.parentChoice(project,hash(await account(p.account))):null;
    selections.set(ticket,{project,parent,stamp,account:p.account,until:Date.now()+180000});
    return {ticket,path:real,...(parent?{parent:{name:parent.name,site:parent.site,model:parent.model,limit:parent.limit,literature:parent.literature,ccRole:parent.ccRole}}:{})};
  }
  if(method==='grant'){
    const choice=selections.get(p.ticket);selections.delete(p.ticket);
    if(!choice||p.account!==choice.account||Date.now()>choice.until||folderId(choice.project.real).key!==choice.project.key)throw new Notice('选择已经过期，或者文件夹有变化，请重新选择。');
    const key=await account(p.account);
    if(p.inherit===true){
      await db.inherit(choice.project,hash(key),choice.parent,choice);
      return {usage:db.summary(true)};
    }
    if(!['irvine','ssh'].includes(p.site))throw new Notice('请选择用哪个 Claude 连接。');
    const site=p.site==='irvine'?'irvine':routeFrom();
    const available=await permitted(site==='irvine'?installed():createSSH(site));
    if(!available.some(m=>m.id===p.model))throw new Notice('选的模型现在不能用，请先点「检查 Claude 能不能用」。');
    await db.grant(choice.project,hash(key),p.model,'unlimited',site,p.includeSubdirs,p.literature,p.ccRole,choice);
    return {usage:db.summary(true)};
  }
  if(method==='revoke'){
    if(!/^[a-f0-9]{64}$/.test(p.key))throw new Notice('设置不对，请重新选择。');
    const revoked=await db.revoke(p.key);return {revoked,usage:db.summary(true)};
  }
  if(method==='newRequest')return require('./enroll.cjs').request(await guide('view',{}));
  if(method==='provision')return require('./enroll.cjs').inspect(p.publicKey,p.host,p.port);
  if(method==='makeInvite'){
    const value=pairing.invitation('CINDY-INVITE '+String(p.host||'').trim()+' '+p.port);
    return {invite:'CINDY-INVITE '+value.address+' '+value.port};
  }
  if(method==='sshView')return guide('view',{recheck:p.recheck===true});
  if(['inspectInvite','inspectReply','pair','finish','node-install'].includes(method))return guide(method,p);
  throw new Notice('这个操作不支持。');
}
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',async line=>{
  let x;try{x=JSON.parse(line);}catch{return;}
  if(x?.id==null)return;
  let result;
  try{
    if(line.length>(x.method==='importReport'?131072:16384))throw new Notice('内容太长了，请只粘贴要求的那一行。');
    result=await handle(x.method,x.params||{});
  }catch(e){
    const notice=e instanceof Notice||e instanceof pairing.Notice?e.message:'没有做成。请检查账号、指纹、文件夹和网络。';
    result=x.method==='accountStatus'?{state:'signed-out'}:{notice};
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:x.id,result})+'\n');
});
