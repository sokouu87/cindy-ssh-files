'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Notice,root,atomic,hash,folderId,privatePath,today,seal,unseal}=require('./common.cjs');
const {report,count}=require('./usage.cjs');
const quota=require('./quota.cjs');
const nap=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const siteOK=s=>s==='irvine'||/^ssh:[a-f0-9]{64}$/.test(s);
const validRole=(role,site)=>role===undefined||role==='text'||(site!=='irvine'&&['research','lead'].includes(role));
const limitOK=n=>n==='unlimited'||(Number.isInteger(n)&&n>=1&&n<=100);
const integer=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const counters=['input','output','cacheRead','cacheWrite','calls'];
// Only the local owner harness and its panel opt in. Management and migration
// clients still use their stored explicit grants. Never persist a derived grant.
function personalState(dir,route=()=>require('./ssh-route.cjs').routeFrom()){
  return state(dir,route);
}
function state(dir=root(),route){
  const personal=db=>!!route&&!db.managed&&!management.bound();
  const file=path.join(dir,'state-v1.json'),lock=file+'.lock';
  function read(){
    if(!fs.existsSync(file))return {schema:1,projects:{},ledger:[],usage:{}};
    try{
      const db=JSON.parse(fs.readFileSync(file,'utf8'));
      const record=x=>x&&typeof x==='object'&&!Array.isArray(x);
      if(db.schema===1&&record(db.projects)&&Array.isArray(db.ledger)&&record(db.usage))return db;
    }catch{}
    throw new Notice('读不出这台电脑上的记录，原来的数据没有动。请到设置里检查。');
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
    if(!held)throw new Notice('用量记录正在使用，请再试一次。');
    try{
      const db=read();
      db.trackingSince??=Date.now();
      const answer=fn(db);
      db.ledger=db.ledger.filter(row=>row.ts>Date.now()-35*86400000);
      atomic(file,JSON.stringify(db));return answer;
    }finally{fs.unlinkSync(lock);}
  }
  // 从当前真实目录逐级向上核对。较近的单独授权、撤销和失效记录不能被更宽的授权覆盖。
  function resolveGrant(db,project,account,parentOnly=false){
    const denied=issue=>({grant:null,issue});
    const changed=()=>denied('项目文件夹有变化，可能被移动或换过。请到「项目授权」重新选择。');
    try{
      const current=folderId(project.real);
      if(current.key!==project.key)return changed();
      const names=new Set(Object.values(db.projects).map(p=>p.name.toLowerCase()));
      for(let dir=current.real;;dir=path.dirname(dir)){
        const normalized=dir.toLowerCase(),inherited=dir!==current.real;
        if(parentOnly&&!inherited){
          if(dir===path.dirname(dir))break;
          continue;
        }
        if(db.blockedInheritance?.[hash(normalized)])return denied('这个文件夹或上一层以前取消过使用 Claude。想用的话，请到「项目授权」重新选择它。');
        if(names.has(normalized)){
          const key=inherited?folderId(dir).key:current.key;
          const p=db.projects[key];
          if(!p||p.name.toLowerCase()!==normalized)return changed();
          if(p.epoch!==management.epoch())return denied('主控电脑改了规则，请到「项目授权」重新设置这个项目。');
          if(!siteOK(p.site))return denied('原来的 Claude 连接不能用了，请重新检查。');
          if(!validRole(p.ccRole,p.site))return denied('由谁干活的设置有误，请到「项目授权」重新设置。');
          if(inherited&&p.includeSubdirs!==true)return denied('上一层文件夹可以用 Claude，但没有勾选「里面的子文件夹也这样设置」。请单独设置这个项目，或者重新选择上一层文件夹并勾上。');
          if(p.account!==account)return denied('这个项目设置时用的是另一个 DeepSeek 账号。请换回那个账号，或者用现在的账号重新设置。');
          if(inherited&&privatePath(current.real))return denied('私密文件夹不会跟着上一层的设置走。');
          return {grant:{...p,key,inherited,...(personal(db)?{limit:'unlimited'}:{})},issue:''};
        }
        if(dir===path.dirname(dir))break;
      }
      if(!parentOnly&&personal(db)&&account&&!privatePath(current.real)&&path.dirname(current.real)!==current.real&&
         !current.real.startsWith('\\\\')&&current.real.toLowerCase()!==require('node:os').homedir().toLowerCase()){
        let site;
        try{site=route();}catch{} // Missing or incomplete pairing leaves DS available.
        if(siteOK(site)&&site!=='irvine'){
          const rev=hash(JSON.stringify(['personal',current.key,account,site]));
          return {grant:{name:current.real,key:current.key,site,account,rev,model:'sonnet',
            ccRole:'lead',literature:true,automatic:true,limit:'unlimited'},issue:''};
        }
        return {grant:null,issue:'还没连好你自己的服务器，或者现在连不上。',unpaired:true};
      }
    }catch(e){if(e instanceof Notice)throw e;return changed();}
    return denied('这个项目还不能用 Claude。');
  }
  const inspectGrant=(project,account)=>resolveGrant(read(),project,account);
  const valid=(project,account)=>inspectGrant(project,account).grant;
  function parentChoice(project,account,db=read()){
    const direct=db.projects[project.key],blocked=db.blockedInheritance?.[hash(project.real.toLowerCase())];
    if((!direct&&!blocked)||(direct&&direct.account!==account))return null;
    const p=resolveGrant(db,project,account,true).grant;
    if(!p)return null;
    return {name:p.name,model:p.model,site:p.site==='irvine'?'irvine':'ssh',limit:p.limit,literature:p.literature===true,...(p.ccRole?{ccRole:p.ccRole}:{}),
      rev:p.rev,directRev:direct?.rev??null,account};
  }
  // Snapshot only this path and its ancestors. A slow account/model check must
  // not resurrect a grant revoked in another panel, or block an unrelated edit.
  function grantStamp(project,db=read()){
    const scope=[project.key,management.epoch(),personal(db),db.grantEdits?.[project.key]];
    const byName=new Map(Object.values(db.projects).map(p=>[p.name.toLowerCase(),p.rev]));
    for(let dir=project.real.toLowerCase();;dir=path.dirname(dir)){
      const id=hash(dir);
      scope.push([byName.get(dir),db.blockedInheritance?.[id],db.grantEdits?.[id]]);
      if(dir===path.dirname(dir))break;
    }
    return hash(JSON.stringify(scope));
  }
  function recordEdit(db,name){
    db.grantVersion=integer(db.grantVersion)+1;
    // Revoking twice, or returning to the original parent grant, can look identical
    // to a pending selection. Record the revision without persisting additional paths.
    db.grantEdits??={};db.grantEdits[hash(name.toLowerCase())]=db.grantVersion;
  }
  function checkSelection(db,project,selection){
    if(folderId(project.real).key!==project.key)throw new Notice('文件夹有变化，请重新选择。');
    if(selection&&(Date.now()>selection.until||selection.stamp!==grantStamp(project,db)))
      throw new Notice('选择已经过期，或者项目授权有变化。请重新选择文件夹。');
    recordEdit(db,project.real);
  }
  const inherit=(project,account,choice,selection)=>change(db=>{
    checkSelection(db,project,selection);
    const current=parentChoice(project,account,db);
    if(!current||!choice||current.rev!==choice.rev||current.directRev!==choice.directRev||account!==choice.account)
      throw new Notice('这个项目或上一层文件夹的设置有变化，请重新选择。');
    delete db.projects[project.key];
    delete db.blockedInheritance?.[hash(project.real.toLowerCase())];
    if(resolveGrant(db,project,account).grant?.rev!==current.rev)throw new Notice('没法确认子文件夹该用哪个设置，原来的设置没有动。');
  });
  async function grant(project,account,model,limit,site='irvine',includeSubdirs=false,literature=false,ccRole='text',selection){
    if(!siteOK(site))throw new Notice('Claude 连接不能用。');
    if(typeof includeSubdirs!=='boolean'||(includeSubdirs&&privatePath(project.real)))throw new Notice('子文件夹的设置有误。');
    if(ccRole!=='text'&&privatePath(project.real))throw new Notice('私密文件夹不能让 Claude 干活。');
    if(!validRole(ccRole,site))throw new Notice('要让 Claude 干活或上网，得连接你自己的服务器。');
    if(typeof literature!=='boolean')throw new Notice('查资料的设置有误。');
    if(!/^(sonnet|opus|haiku|fable)$/.test(model)||!limitOK(limit)||!account)throw new Notice('请选一个能用的模型，再设置每天 1 到 100 次，或者不限次数。');
    return change(db=>{
      checkSelection(db,project,selection);
      delete db.blockedInheritance?.[hash(project.real.toLowerCase())];
      delete db.recentPersonal?.[project.key];
      db.projects[project.key]={name:project.real,account,site,model,limit,includeSubdirs,literature:literature||ccRole!=='text',...(ccRole!=='text'?{ccRole}:{}),rev:randomUUID(),epoch:management.epoch()};
    });
  }
  const revoke=key=>change(db=>{
    const p=db.projects[key]||db.recentPersonal?.[key];
    if(!p){
      // A second window can still show a project just revoked in the first.
      // Its cancellation also invalidates a pending re-grant for that project.
      if(db.grantEdits?.[key]){
        db.grantVersion=integer(db.grantVersion)+1;
        db.grantEdits[key]=db.grantVersion;
      }
      return false;
    }
    recordEdit(db,p.name);
    db.grantEdits[key]=db.grantVersion;
    delete db.recentPersonal?.[key];
    const name=p.name.toLowerCase();
    delete db.projects[key];
    if(!Object.values(db.projects).some(x=>x.name.toLowerCase()===name)){
      db.blockedInheritance??={};db.blockedInheritance[hash(name)]=true;
    }
    return true;
  });
  async function reserve(project,account,unique,model){
    return change(db=>{
      const p=resolveGrant(db,project,account).grant;
      if(!p)throw new Notice('这个项目还没授权，或者授权已变更，请到「项目授权」重新设置。');
      const day=today(),rows=db.ledger.filter(r=>r.day===day&&r.status!=='not-sent');
      if(rows.some(r=>r.project===project.key&&r.digest===unique&&
        (!personal(db)||(r.status==='reserved'&&Date.now()-r.ts<1800000))))
        throw new Notice(personal(db)?'同样的问题正在问，请等结果出来。':'今天已经问过一样的问题，没有重复发送。');
      if(!limitOK(p.limit))throw new Notice('每天的次数设置有误，请到「项目授权」重新设置。');
      if(p.limit!=='unlimited'&&rows.filter(r=>(r.budgetKey??r.project)===p.key).length>=p.limit)throw new Notice('这个项目今天问 Claude 的次数用完了。');
      const job=randomUUID().replaceAll('-','');
      model??=p.model;
      // History for the revoke button only. This map never grants access.
      if(p.automatic)(db.recentPersonal??={})[project.key]={name:p.name,model:p.model,site:p.site};
      db.ledger.push({project:project.key,budgetKey:p.key,job,day,ts:Date.now(),digest:unique,model,site:p.site,status:'reserved'});
      return {job,rev:p.rev,model};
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
  function summary(panel=false){
    const db=read(),day=today(),rows=db.ledger.filter(r=>r.day===day&&r.status!=='not-sent');
    const last=db.ledger.at(-1),epoch=management.epoch(),owner=personal(db);
    const visible=Object.entries(db.projects).filter(([,p])=>p.epoch===epoch);
    if(owner)for(const [key,p] of Object.entries(db.recentPersonal||{})){
      if(db.projects[key]||typeof p?.name!=='string')continue;
      let hidden=false;
      for(let dir=p.name.toLowerCase();;dir=path.dirname(dir)){
        if(db.blockedInheritance?.[hash(dir)]||Object.values(db.projects).some(x=>x.name.toLowerCase()===dir)){hidden=true;break;}
        if(dir===path.dirname(dir))break;
      }
      if(!hidden)visible.push([key,{...p,ccRole:'lead',automatic:true}]);
    }
    return {...(panel?{grantVersion:integer(db.grantVersion)}:{}),day,last:last?{ts:last.ts,status:last.status,code:last.code,site:last.site==='irvine'?'irvine':'ssh'}:null,projects:visible.map(([key,p])=>({key,...(p.automatic?{automatic:true}:{}),name:p.name,limit:owner?'unlimited':p.limit,
      ...(p.includeSubdirs===true?{includeSubdirs:true}:{}),...(p.literature===true?{literature:true}:{}),...(p.ccRole?{ccRole:p.ccRole}:{}),
      model:p.model,site:p.site==='irvine'?'irvine':'ssh',used:rows.filter(r=>(r.budgetKey??r.project)===key).length})),
      usage:Object.values(db.usage).filter(row=>row.day===day),unknown:rows.filter(r=>r.status!=='ok').length};
  }
  const sessionFile=id=>{if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id))throw new Notice('找不到这个任务。');return path.join(dir,'sessions',id+'.dat');};
  async function saveSession(session,{createOnly=false}={}){
    const {id,project,account,history,model}=session;
    const target=sessionFile(id),body=await seal(JSON.stringify({id,project:project.key,account,history,model,...(session.taskLimits?{taskLimits:session.taskLimits}:{}),solo:session.solo===true}));
    if(!createOnly)return atomic(target,body);
    const parent=path.dirname(target);
    fs.mkdirSync(parent,{recursive:true,mode:0o700});
    if(fs.lstatSync(parent).isSymbolicLink())throw new Notice('保存记录的文件夹是快捷链接，不能用。');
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
    let data;
    try{data=JSON.parse(await unseal(encrypted));}
    catch(e){
      if(e.code!=='UNSEAL_FAILED'&&!(e instanceof SyntaxError))throw e;
      throw new Notice('对话记录打不开，可能是损坏了，或者换了 Windows 账号。原来的记录没有动。');
    }
    if(data?.id!==id||data.project!==project.key||data.account!==account||!Array.isArray(data.history))throw new Notice('请用原来的项目和账号接着做这个任务。');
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
    if(!/^[a-f0-9]{64}$/.test(key)||!db.projects[key])throw new Notice('请先到「项目授权」设置一个专门用来测试的项目。');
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
  return {get personal(){return personal(read());},management,settled,presence,probe,consent,claim,quota:recordQuota,report:usageReport,valid,inspectGrant,parentChoice,grantStamp,inherit,grant,revoke,reserve,finish,recordDS,summary,saveSession,loadSession};
}
module.exports={state,personalState};
