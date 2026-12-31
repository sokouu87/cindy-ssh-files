'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Notice,root,atomic,hash,folderId,today,seal,unseal}=require('./common.cjs');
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
      if(db.schema===1&&db.projects&&Array.isArray(db.ledger)&&db.usage)return db;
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
      const db=read(),answer=fn(db);
      db.ledger=db.ledger.filter(row=>row.ts>Date.now()-35*86400000);
      atomic(file,JSON.stringify(db));return answer;
    }finally{fs.unlinkSync(lock);}
  }
  function valid(project,account){
    const p=read().projects[project.key];
    if(p&&p.account===account&&siteOK(p.site)&&folderId(project.real).key===project.key)return p;
    return null;
  }
  async function grant(project,account,model,limit,site='irvine'){
    if(!siteOK(site))throw new Notice('顾问连接无效。');
    if(!/^(sonnet|opus|haiku|fable)$/.test(model)||!limitOK(limit)||!account)throw new Notice('请选择有效模型，设置每天 1–100 次或勾选「每日不限次」。');
    return change(db=>{db.projects[project.key]={name:project.real,account,site,model,limit,rev:randomUUID()};});
  }
  const revoke=key=>change(db=>{delete db.projects[key];});
  async function reserve(project,account,unique){
    return change(db=>{
      const p=db.projects[project.key];
      if(!p||!siteOK(p.site)||p.account!==account||folderId(project.real).key!==project.key)throw new Notice('该项目未授权或授权已变更。');
      const rows=db.ledger.filter(r=>r.project===project.key&&r.day===today()&&r.status!=='not-sent');
      if(rows.some(r=>r.digest===unique))throw new Notice('今天已提交相同问题和材料，不重复发送。');
      if(!limitOK(p.limit))throw new Notice('项目每日上限无效，请重新确认项目授权。');
      if(p.limit!=='unlimited'&&rows.length>=p.limit)throw new Notice('今天的项目顾问预算已用完。');
      const job=randomUUID().replaceAll('-','');
      db.ledger.push({project:project.key,job,day:today(),ts:Date.now(),digest:unique,model:p.model,site:p.site,status:'reserved'});
      return {job,rev:p.rev,model:p.model};
    });
  }
  function add(db,day,provider,model,usage){
    if(!/^[a-z0-9.-]{1,90}$/.test(model))return;
    const k=[day,provider,model].join('/');
    const row=db.usage[k]??={day,provider,model,input:0,output:0,cacheRead:0,cacheWrite:0,calls:0};
    for(const c of counters)row[c]+=c==='calls'?1:integer(usage[c]);
  }
  const recordDS=(model,u)=>change(db=>add(db,today(),'ds',model,{input:Math.max(0,integer(u.prompt_tokens)-integer(u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens)),output:u.completion_tokens,cacheRead:u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens}));
  const finish=(job,status,usage,code)=>change(db=>{
    const r=db.ledger.find(x=>x.job===job);
    if(!r||r.status!=='reserved')return;
    r.status=status;
    if(code&&/^[A-Z_]{1,40}$/.test(code))r.code=code;
    if(status==='ok'&&usage){r.model=usage.model||r.model;add(db,r.day,'claude',r.model,usage);}
  });
  function summary(){
    const db=read(),day=today(),rows=db.ledger.filter(r=>r.day===day&&r.status!=='not-sent');
    const last=db.ledger.at(-1);
    return {day,last:last?{ts:last.ts,status:last.status,code:last.code,site:last.site==='irvine'?'irvine':'ssh'}:null,projects:Object.entries(db.projects).map(([key,p])=>({key,name:p.name,limit:p.limit,model:p.model,site:p.site==='irvine'?'irvine':'ssh',used:rows.filter(r=>r.project===key).length})),
      usage:Object.values(db.usage).filter(row=>row.day===day),unknown:rows.filter(r=>r.status!=='ok').length};
  }
  const sessionFile=id=>{if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id))throw new Notice('无效会话。');return path.join(dir,'sessions',id+'.dat');};
  async function saveSession(session){
    const {id,project,account,history,model}=session;
    atomic(sessionFile(id),await seal(JSON.stringify({id,project:project.key,account,history,model})));
  }
  async function loadSession(id,project,account){
    const data=JSON.parse(await unseal(fs.readFileSync(sessionFile(id),'utf8')));
    if(data.id!==id||data.project!==project.key||data.account!==account||!Array.isArray(data.history))throw new Notice('请用原项目和原账号继续任务。');
    return data;
  }
  return {valid,grant,revoke,reserve,finish,recordDS,summary,saveSession,loadSession};
}
module.exports={state};
