'use strict';
const {randomUUID,randomInt}=require('node:crypto');
const {Notice,root,apiKey,folderId,hash,version}=require('./common.cjs');
const {hub,call,filter}=require('./control.cjs');
const {catalog,installed,consult}=require('./advisor.cjs');
const {createSSH}=require('./ssh-route.cjs');
const {chat}=require('./deepseek.cjs');
const {runPowerShell}=require('./local.cjs');
const check=ok=>{if(!ok)throw new Notice('测试没有通过。');};
// 只执行本机固定检查。主控不得传入文本、路径、模型或命令。
async function diagnose(db,deps={}){
  const steps=[],signal=AbortSignal.timeout(150000);
  const grant=db.probe();
  let key,project,route,job,expected;
  const valid=()=>{signal.throwIfAborted();check(grant&&db.probe()?.rev===grant.rev&&db.valid(project,grant.account)?.rev===grant.rev);};
  const tasks=[
    async()=>{
      check(grant);key=await (deps.key||apiKey)();check(key&&hash(key)===grant.account);
      project=folderId(grant.name);check(project.key===grant.key);valid();
    },
    async()=>{valid();check(!db.valid({...project,key:hash(randomUUID())},grant.account)&&!db.valid(project,hash(randomUUID())));},
    async()=>{
      valid();route=deps.transport||(grant.site==='irvine'?installed():createSSH(grant.site));
      const view=await db.management.current();
      check(view&&filter(await catalog(route),view.policy).some(x=>x.id===grant.model));
      if(route.check)await route.check(signal);
    },
    async()=>{
      valid();const model='deepseek-flash';
      const answer=await (deps.chat||chat)({key,model,signal,messages:[{role:'user',content:'只回复数字：17 × 3 + 2 等于多少？'}]});
      await db.recordDS(model,answer.usage,answer.receiptId||undefined);
      check(answer.message.content.trim()==='53'&&answer.usage?.completion_tokens>0);
    },
    async()=>{
      valid();const a=randomInt(101,999),b=randomInt(101,999);expected=a+b;
      const reply=await consult({db,project,account:grant.account,signal,secrets:[key],transport:route,
        question:'只回复数字：'+a+' + '+b+' 等于多少？'});
      job=reply.job;check(reply.text.trim()===String(expected)&&reply.output>0);
    },
    async()=>{
      valid();await db.management.current();valid();
      const r=await runPowerShell(project,'Write-Output ('+expected+' * 3 + 1)',10,signal);
      check(r.ok&&r.text.trim()==='exit 0\n'+(expected*3+1));
    },
    async()=>{valid();check(db.settled(project,job));}
  ];
  for(const task of tasks){
    const start=Date.now();let ok=false;
    try{await task();ok=true;}catch{}
    steps.push({ok,ms:Math.max(0,Date.now()-start)});
    if(!ok)break;
  }
  return steps;
}
function manager(db,dir=root(),deps={}){
  const host=hub(dir),client=db.management;
  let busy=false,testing=false,last=null,rev=0,joining=false,revoked=false;
  async function tick(){
    if(busy||!client.bound())return;
    busy=true;
    try{
      const cfg=await client.config();
      const msg=await call(cfg,'beat',{rev,version,...db.presence(),ready:!!db.probe()&&!testing});
      revoked=false;last={at:Date.now(),policy:msg.policy,rev:msg.rev,fingerprint:hash(cfg.key).slice(0,16)};rev=msg.rev;
      if(msg.test&&!msg.policy.paused&&!testing&&/^[a-f0-9-]{36}$/.test(msg.test)&&await db.claim(msg.test)){
        testing=true;
        diagnose(db,deps).then(steps=>call(cfg,'result',{job:msg.test,steps})).catch(()=>{}).finally(()=>{testing=false;});
      }
    }catch(err){if(err.revoked)revoked=true;last=null;}finally{busy=false;}
  }
  async function handle(p){
    let code;
    switch(p.action){
      case 'start':await host.start();break;
      case 'stop':host.stop(true);last=null;break;
      case 'invite':code=host.issue();break;
      case 'replace':case 'remove':code=host.manage(p);break;
      case 'direct':await host.network(true);break;
      case 'local':await host.network(false);break;
      case 'policy':case 'cut':case 'test':host.manage(p);break;
      case 'join':{
        if(joining||(client.bound()&&!revoked))throw new Notice('这台电脑已经加入，或者正在连接。');
        joining=true;
        try{await client.join(p.url,p.code,p.name,(await db.report()).here.device);}
        finally{joining=false;}
        revoked=false;rev=0;await tick();break;
      }
      case 'consent':{
        if(p.key!==null){
          if(!client.bound()||p.confirm!==true)throw new Notice('请先加入主控电脑，再同意测试。');
          const key=await (deps.key||apiKey)(),item=db.summary().projects.find(x=>x.key===p.key);
          if(!key||!item||!db.valid(folderId(item.name),hash(key)))throw new Notice('请用默认的 DeepSeek 账号，在「项目授权」里设置一个专门用来测试的项目。');
        }
        await db.consent(p.key);await tick();break;
      }
      case 'view':if(client.bound()&&!testing)await tick();break;
      default:throw new Notice('这个操作不支持。');
    }
    if(p.action==='remove'&&client.bound())await tick();
    return {code,revoked,warning:host.warning(),retryDirect:host.running()&&host.restore()&&!host.direct(),direct:host.direct(),history:host.history(),running:host.running(),devices:host.list(),bound:client.bound(),missing:client.missing(),last,testing,
      selected:db.probe()?.key,projects:db.summary().projects.map(({name,key})=>({name,key}))};
  }
  return {host,tick,handle};
}
module.exports={manager,diagnose};
