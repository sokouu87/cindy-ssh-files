'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Notice,root,atomic,hash,folderId,today,seal,unseal}=require('./common.cjs');
const {report,count}=require('./usage.cjs');
const quota=require('./quota.cjs');
const nap=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const siteOK=s=>s==='irvine'||/^ssh:[a-f0-9]{64}$/.test(s);
const limitOK=n=>n==='unlimited'||(Number.isInteger(n)&&n>=1&&n<=100);
const integer=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const counters=['input','output','cacheRead','cacheWrite','calls'];
function state(dir=root()){
  const file=path.join(dir,'state-v1.json'),lock=file+'.lock';
  function read(){
    if(!fs.existsSync(file))return {schema:1,projects:{},ledger:[],usage:{}};
    try{
      const db=JSON.parse(fs.readFileSync(file,'utf8'));
      const record=x=>x&&typeof x==='object'&&!Array.isArray(x);
      if(db.schema===1&&record(db.projects)&&Array.isArray(db.ledger)&&record(db.usage))return db;
    }catch{}
    throw new Notice('本机记录读取失败，未覆盖原数据。请在设置中检查。');
  }
  async function change(fn){
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    let held=false;
    for(let i=0;i<80;i++){
      try{fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});held=true;break;}
      catch(e){
        if(e.code!=='EEXIST')throw e;
        try{const st=fs.statSync(lock);if(Date.now()-st.mtimeMs>60000){
          const pid=Number(fs.readFileSync(lock,'ascii'));
          try{if(pid>0)process.kill(pid,0);}catch(err){if(err.code==='ESRCH'&&fs.statSync(lock).ino===st.ino)fs.unlinkSync(lock);}
        }}catch{}
        await nap(20+Math.random()*20);
      }
    }
    if(!held)throw new Notice('本机用量记录忙，请重试。');
    try{
      const db=read();
      db.trackingSince??=Date.now();
      const answer=fn(db);
      db.ledger=db.ledger.filter(row=>row.ts>Date.now()-35*86400000);
      atomic(file,JSON.stringify(db));return answer;
    }finally{fs.unlinkSync(lock);}
  }
  function valid(project,account){
    const p=read().projects[project.key];
    if(p&&p.epoch===management.epoch()&&p.account===account&&siteOK(p.site)&&folderId(project.real).key===project.key)return p;
    return null;
  }
  async function grant(project,account,model,limit,site='irvine'){
    if(!siteOK(site))throw new Notice('顾问连接无效。');
    if(!/^(sonnet|opus|haiku|fable)$/.test(model)||!limitOK(limit)||!account)throw new Notice('请选择有效模型，设置每天 1–100 次或勾选「每日不限次」。');
    return change(db=>{db.projects[project.key]={name:project.real,account,site,model,limit,rev:randomUUID(),epoch:management.epoch()};});
  }
  const revoke=key=>change(db=>{delete db.projects[key];});
  async function reserve(project,account,unique){
    return change(db=>{
      const p=db.projects[project.key];
      if(!p||p.epoch!==management.epoch()||!siteOK(p.site)||p.account!==account||folderId(project.real).key!==project.key)throw new Notice('该项目未授权或授权已变更。');
      const rows=db.ledger.filter(r=>r.project===project.key&&r.day===today()&&r.status!=='not-sent');
      if(rows.some(r=>r.digest===unique))throw new Notice('今天已提交相同问题和材料，不重复发送。');
      if(!limitOK(p.limit))throw new Notice('项目每日上限无效，请重新确认项目授权。');
      if(p.limit!=='unlimited'&&rows.length>=p.limit)throw new Notice('今天的项目顾问预算已用完。');
      const job=randomUUID().replaceAll('-','');
      db.ledger.push({project:project.key,job,day:today(),ts:Date.now(),digest:unique,model:p.model,site:p.site,status:'reserved'});
      return {job,rev:p.rev,model:p.model};
    });
  }
  function add(db,day,provider,model,usage,site){
    if(!/^[a-z0-9.-]{1,90}$/.test(model))return;
    const k=[day,provider,model,site].join('/');
    const row=db.usage[k]??={day,provider,model,site,input:0,output:0,cacheRead:0,cacheWrite:0,calls:0};
    if(!count(usage?.input)||!count(usage?.output)||!count(usage.cacheRead??0)||!count(usage.cacheWrite??0)){
      row.unknown=(row.unknown||0)+1;return;
    }
    for(const c of counters)row[c]+=c==='calls'?1:integer(usage[c]);
  }
  const recordDS=(model,u,id=randomUUID())=>change(db=>{
    // 同一批流式回执只结算一次。仅存请求编号的摘要。
    const day=today(),key=hash(id),seen=db.dsSeen??={};
    if(seen[key])return;
    for(const [k,ts] of Object.entries(seen))if(ts<Date.now()-8*86400000)delete seen[k];
    seen[key]=Date.now();
    const hit=u?.prompt_cache_hit_tokens??u?.prompt_tokens_details?.cached_tokens??0;
    const valid=count(u?.prompt_tokens)&&count(hit)&&hit<=u.prompt_tokens;
    add(db,day,'ds',model,valid?{input:u.prompt_tokens-hit,output:u.completion_tokens,cacheRead:hit}:null,'ds');
  });
  const finish=(job,status,usage,code)=>change(db=>{
    const r=db.ledger.find(x=>x.job===job);
    if(!r||r.status!=='reserved')return;
    r.status=status;
    r.end=Date.now();
    if(code&&/^[A-Z_]{1,40}$/.test(code))r.code=code;
    if(status==='ok'){
      if(['sonnet','haiku','opus','fable'].includes(usage?.model))r.model=usage.model;
      const tokens=[usage?.input,usage?.output,usage?.cacheRead??0,usage?.cacheWrite??0];
      if(tokens.every(quota.validCount))r.tokens=tokens;
      add(db,r.day,'claude',r.model,usage,r.site);
    }
  });
  function summary(){
    const db=read(),day=today(),rows=db.ledger.filter(r=>r.day===day&&r.status!=='not-sent');
    const last=db.ledger.at(-1),epoch=management.epoch();
    return {day,last:last?{ts:last.ts,status:last.status,code:last.code,site:last.site==='irvine'?'irvine':'ssh'}:null,projects:Object.entries(db.projects).filter(([,p])=>p.epoch===epoch).map(([key,p])=>({key,name:p.name,limit:p.limit,model:p.model,site:p.site==='irvine'?'irvine':'ssh',used:rows.filter(r=>r.project===key).length})),
      usage:Object.values(db.usage).filter(row=>row.day===day),unknown:rows.filter(r=>r.status!=='ok').length};
  }
  const sessionFile=id=>{if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id))throw new Notice('无效会话。');return path.join(dir,'sessions',id+'.dat');};
  async function saveSession(session,{createOnly=false}={}){
    const {id,project,account,history,model}=session;
    const target=sessionFile(id),body=await seal(JSON.stringify({id,project:project.key,account,history,model,solo:session.solo===true}));
    if(!createOnly)return atomic(target,body);
    const parent=path.dirname(target);
    fs.mkdirSync(parent,{recursive:true,mode:0o700});
    if(fs.lstatSync(parent).isSymbolicLink())throw new Notice('不支持链接形式的保存目录。');
    fs.writeFileSync(target,body,{flag:'wx',mode:0o600});
  }
  async function loadSession(id,project,account,{allowMissing=false}={}){
    const target=sessionFile(id);
    let encrypted;
    try{encrypted=fs.readFileSync(target,'utf8');}
    catch(e){
      if(allowMissing&&e.code==='ENOENT'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return null;
      throw e;
    }
    const data=JSON.parse(await unseal(encrypted));
    if(data.id!==id||data.project!==project.key||data.account!==account||!Array.isArray(data.history))throw new Notice('请用原项目和原账号继续任务。');
    return data;
  }
  async function usageReport(raw){
    if(raw===undefined){
      const db=read();
      if(db.device&&db.trackingSince)return report(db);
    }
    return change(db=>report(db,raw));
  }
  const recordQuota=p=>change(db=>{
    quota.save(db,p,Date.now());
    return report(db);
  });
  // 即使只还原了账本，也不能把受管电脑当成独立电脑发出咨询。
  const management=require('./control.cjs').client(dir,{
    required:()=>read().managed===true,
    remember:()=>change(db=>{db.managed=true;})
  });
  function probe(){
    const db=read(),key=db.probe?.key,p=db.projects[key];
    if(!p||p.epoch!==management.epoch()||p.rev!==db.probe.rev)return null;
    return {key,...p};
  }
  const consent=key=>change(db=>{
    if(key===null){delete db.probe;return;}
    if(!/^[a-f0-9]{64}$/.test(key)||!db.projects[key])throw new Notice('请先授权独立测试项目。');
    db.probe={key,rev:db.projects[key].rev};
  });
  const claim=id=>change(db=>{
    if(db.lastProbe===id||Date.now()-(db.lastProbeAt||0)<60000)return false;
    db.lastProbe=id;db.lastProbeAt=Date.now();return true;
  });
  function presence(){
    const db=read(),epoch=management.epoch();
    return {active:db.ledger.filter(r=>r.status==='reserved').length,
      sites:[...new Set(Object.values(db.projects).filter(p=>p.epoch===epoch).map(p=>p.site==='irvine'?'irvine':'ssh'))]};
  }
  const settled=(project,job)=>read().ledger.some(r=>r.project===project.key&&r.job===job&&r.status==='ok');
  return {management,settled,presence,probe,consent,claim,quota:recordQuota,report:usageReport,valid,grant,revoke,reserve,finish,recordDS,summary,saveSession,loadSession};
}
module.exports={state};
