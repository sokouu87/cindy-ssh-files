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
const {filter}=require('./control.cjs');
const control=require('./managed.cjs').manager(db);
const permitted=async route=>filter(await catalog(route),(await db.management.current())?.policy);
if(control.host.configured())control.host.start().then(()=>control.host.restore()&&control.host.network(true)).catch(()=>{});
const pulse=setInterval(()=>control.tick().catch(()=>{}),10000);
pulse.unref();
control.tick().catch(()=>{});
process.stdin.once('end',()=>{clearInterval(pulse);control.host.stop();});
const accounts=new Map(),selections=new Map();
const supported=process.platform==='win32'&&process.arch==='x64';
let busyLogin=false;
function remember(key,dir){
  if(!key)return null;
  const id=hash(key).slice(0,16);
  accounts.set(id,{id,name:dir?'Cindy 账号 · '+id.slice(0,6):'本机默认',dir});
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
  if(!a)throw new Notice('请先配置 DeepSeek 账号并刷新。');
  const key=await apiKey(a.dir);
  if(!key||hash(key).slice(0,16)!==id)throw new Notice('账号状态已变化，请刷新。');
  return key;
}
async function snapshot(){
  const current=await primary();
  let irvine=false;
  try{installed();irvine=true;}catch{}
  const ssh=await guide('view');
  return {version,supported,accounts:[...accounts.values()].map(x=>({id:x.id,name:x.name})),current,
    irvine,ssh,personal:db.personal,usage:db.summary()};
}
const admin=require('./admin.cjs').manager();
async function handle(method,p){
  if(['adminProfile','adminCheck','adminStatus','adminStart'].includes(method))return admin(method,p);
  if(method==='status')return {supported,models:MODELS,version,personal:db.personal};
  if(method==='accountStatus'){
    const key=await apiKey(p.accountDir);const id=remember(key,p.accountDir);
    if(!id)return {state:'signed-out'};
    return {state:'signed-in',identity:{name:p.accountDir?'DeepSeek · '+id.slice(0,6):'DeepSeek · 本机默认'},fingerprint:id};
  }
  if(method==='accountLogin'){
    if(p.methodId!=='api-key')return {ok:false,error:'unsupported'};
    if(busyLogin)return {ok:false,error:'busy'};
    if(!validKey(p.secret))return {ok:false,error:'invalid-secret'};
    busyLogin=true;
    try{
      const available=await models(p.secret);
      if(!available.length)return {ok:false,error:'invalid-secret',message:'没有可用的 DS 模型。'};
      await saveKey(p.accountDir??path.join(root(),'primary'),p.secret);
      remember(p.secret,p.accountDir);return {ok:true};
    }catch(e){return {ok:false,error:'failed',message:e instanceof Notice?e.message:'账号验证失败，请检查网络。'};}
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
    return {models:found.map(m=>m.name)};
  }
  if(method==='check'){
    if(p.site==='ssh'){
      const route=createSSH(routeFrom());await route.check(AbortSignal.timeout(65000));
      return {models:await permitted(route),note:'SSH 和订阅登录检查通过。模型、联网及工具支持以任务中的实际回执为准。'};
    }
    if(p.site!=='irvine')throw new Notice('请选择已配对的顾问连接。');
    return {models:await permitted(),note:'已读到尔湾模型目录。首次实际咨询会再检查终端授权。'};
  }
  if(method==='picked'){
    const project=folderId(p.path);
    const real=project.real;
    if(real===path.parse(real).root||real.toLowerCase()===os.userInfo().homedir.toLowerCase()||real.startsWith('\\\\')||fs.lstatSync(p.path).isSymbolicLink())throw new Notice('请选择具体的本机项目目录，不选整盘、主目录或链接。');
    selections.clear();const ticket=randomUUID();
    const parent=p.account?db.parentChoice(project,hash(await account(p.account))):null;
    selections.set(ticket,{project,parent,until:Date.now()+180000});
    return {ticket,path:real,...(parent?{parent:{name:parent.name,site:parent.site,model:parent.model,limit:parent.limit,literature:parent.literature,ccRole:parent.ccRole}}:{})};
  }
  if(method==='grant'){
    const choice=selections.get(p.ticket);selections.delete(p.ticket);
    if(!choice||Date.now()>choice.until||folderId(choice.project.real).key!==choice.project.key)throw new Notice('选择已过期或目录发生变化，请重新选择。');
    const key=await account(p.account);
    if(p.inherit===true){
      await db.inherit(choice.project,hash(key),choice.parent);
      return {usage:db.summary()};
    }
    if(!['irvine','ssh'].includes(p.site))throw new Notice('请选择顾问连接。');
    const site=p.site==='irvine'?'irvine':routeFrom();
    const available=await permitted(site==='irvine'?installed():createSSH(site));
    if(!available.some(m=>m.id===p.model))throw new Notice('所选模型不可用，请先检测。');
    await db.grant(choice.project,hash(key),p.model,'unlimited',site,p.includeSubdirs,p.literature,p.ccRole);
    return {usage:db.summary()};
  }
  if(method==='revoke'){
    if(!/^[a-f0-9]{64}$/.test(p.key))throw new Notice('无效授权。');
    await db.revoke(p.key);return {usage:db.summary()};
  }
  if(method==='newRequest')return require('./enroll.cjs').request(await guide('view',{}));
  if(method==='provision')return require('./enroll.cjs').inspect(p.publicKey,p.host,p.port);
  if(method==='makeInvite'){
    const value=pairing.invitation('CINDY-INVITE '+String(p.host||'').trim()+' '+p.port);
    return {invite:'CINDY-INVITE '+value.address+' '+value.port};
  }
  if(method==='sshView')return guide('view',{recheck:p.recheck===true});
  if(['inspectInvite','inspectReply','pair','finish','node-install'].includes(method))return guide(method,p);
  throw new Notice('未支持此面板操作。');
}
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',async line=>{
  let x;try{x=JSON.parse(line);}catch{return;}
  if(x?.id==null)return;
  let result;
  try{
    if(line.length>(x.method==='importReport'?131072:16384))throw new Notice('输入过长，请只粘贴指定一行。');
    result=await handle(x.method,x.params||{});
  }catch(e){
    const notice=e instanceof Notice||e instanceof pairing.Notice?e.message:'操作未完成，请核对账号、指纹、目录或网络连接。';
    result=x.method==='accountStatus'?{state:'signed-out'}:{notice};
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:x.id,result})+'\n');
});
