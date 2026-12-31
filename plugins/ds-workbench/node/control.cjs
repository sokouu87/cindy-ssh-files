'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const {Notice,hash,root,atomic,seal,unseal}=require('./common.cjs');
const direct=require('./direct.cjs');
const models=['sonnet','opus','haiku','fable'],levels=['low','medium','high','xhigh','max'];
const ensure=(ok,msg='主控请求无效。')=>{if(!ok)throw new Notice(msg);};
const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
const secret=()=>randomBytes(32).toString('hex');
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const online=(x,t)=>x&&t-x.at<30000;
function policy(p){
  ensure(typeof p?.paused==='boolean'&&levels.includes(p.max)&&Array.isArray(p.models)&&p.models.length&&p.models.every(x=>models.includes(x)),'请选择模型和有效的强度上限。');
  return {paused:p.paused,max:p.max,models:[...new Set(p.models)]};
}
function permits(p,model,effort){
  return !p.paused&&p.models.includes(model)&&levels.includes(effort)&&levels.indexOf(effort)<=levels.indexOf(p.max);
}
function filter(list,p){
  if(!p)return list;
  ensure(!p.paused,'主控已暂停这台电脑的新咨询，DS 仍可使用。');
  const available=list.flatMap(m=>{
    const efforts=m.efforts.filter(x=>permits(p,m.id,x));
    if(!efforts.length)return [];
    const effort=efforts.includes(m.effort)?m.effort:levels.filter(x=>efforts.includes(x)).at(-1);
    return [{...m,efforts,effort}];
  });
  ensure(available.length,'主控允许的模型或强度与站点没有交集。');
  return available;
}
function origin(value){
  let u;
  try{u=new URL(value);}catch{throw new Notice('请填写主控 HTTPS 地址或回环地址。');}
  ensure((u.protocol==='https:'||(u.protocol==='http:'&&u.hostname==='127.0.0.1'))&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash,'只支持 HTTPS 或 127.0.0.1 回环地址。');
  return u.origin;
}
const stages=['授权','隔离','配对','DS','Claude','PowerShell','用量'];
function hub(dir=root(),clock=Date.now){
  const file=path.join(dir,'controller.json');
  let devices={},archive=[],enabled=false,wantDirect=false,warning;
  function restoreState(){
    try{
      if(!fs.existsSync(file)){
        ensure(!enabled&&!Object.keys(devices).length&&!archive.length&&!warning);
        return;
      }
      const saved=read(file);
      ensure(typeof saved?.enabled==='boolean'&&saved.devices&&typeof saved.devices==='object'&&!Array.isArray(saved.devices));
      ensure((saved.archive===undefined||Array.isArray(saved.archive))&&(saved.direct===undefined||typeof saved.direct==='boolean'));
      const valid=(id,d)=>uuid(id)&&typeof d?.name==='string'&&/^[a-f0-9]{64}$/.test(d.digest)&&Number.isSafeInteger(d.rev)&&d.rev>0&&policy(d.policy);
      for(const [id,d] of Object.entries(saved.devices))ensure(valid(id,d));
      for(const d of saved.archive||[])ensure(valid(d.id,d));
      devices=saved.devices;archive=saved.archive||[];enabled=saved.enabled;
      wantDirect=enabled&&saved.direct===true;warning=undefined;
    }catch{warning='主控记录损坏或不可读。已停止启动，请恢复原记录后重试。';}
  }
  restoreState();
  const live=new Map(),jobs=new Map();
  let invite,server,link,staged,opening=false;
  function persist(on=true,direct=wantDirect){
    atomic(file,JSON.stringify({enabled:on,devices,archive,direct:on&&direct}));
    enabled=on;wantDirect=on&&direct;
  }
  function issue(replace){
    ensure(server?.listening,'请先启动主控。');
    const code=secret();staged=null;
    invite={digest:hash(code),until:clock()+600000,replace};
    return link?direct.encode(link,code):code;
  }
  function list(){
    return Object.entries(devices).map(([id,d])=>{
      const l=live.get(id),job=jobs.get(id),up=!!online(l,clock());
      return {id,name:d.name,fingerprint:d.digest.slice(0,16),sites:l?.sites,active:l?.active,policy:d.policy,rev:d.rev,online:up,confirmed:up&&l.rev===d.rev,
        at:l?.at,version:l?.version,ready:up&&l.ready,job:job&&job.until>clock()?job.status:job?'超时，未重发':null,
        result:d.result,success:d.success};
    });
  }
  function retire(id,replacement){
    const d=devices[id];
    archive.push({id,digest:d.digest,name:d.name,rev:d.rev,at:clock(),replacement:replacement?.id,policy:d.policy,
      success:d.success,result:d.result,sites:live.get(id)?.sites});
    delete devices[id];
    if(replacement)devices[replacement.id]={...replacement.device,policy:d.policy};
    try{persist();}catch(err){
      if(replacement)delete devices[replacement.id];
      archive.pop();devices[id]=d;throw err;
    }
    jobs.delete(id);live.delete(id);invite=null;staged=null;
  }
  function manage(p){
    ensure(server?.listening,'请先启动主控。');
    const d=uuid(p.id)&&devices[p.id],now=clock();
    ensure(d&&p.rev===d.rev,'设备或策略已变化，请刷新。');
    if(['remove','replace'].includes(p.action)){
      ensure(p.confirm===d.digest.slice(0,16),'请核对设备指纹后确认。');
      if(p.action==='replace')return issue({id:p.id,rev:d.rev});
      retire(p.id);return;
    }
    if(p.action==='test'){
      const l=live.get(p.id);
      ensure(online(l,now)&&l.ready&&l.rev===d.rev,'终端离线、未授权自检或策略待确认，未下发。');
      ensure(!d.policy.paused,'该终端已暂停。');
      ensure(!(jobs.get(p.id)?.until>now)&&(!d.lastTest||now-d.lastTest>=60000),'有自检在途或距上次不足一分钟。');
      d.lastTest=now;persist();
      jobs.set(p.id,{id:randomUUID(),status:'等待领取',issued:now,until:now+20000});return;
    }
    ensure(['policy','cut'].includes(p.action));
    const next={...d,rev:d.rev+1};
    if(p.action==='cut'){
      next.policy={...d.policy,paused:true};next.cut=next.rev;
    }else next.policy=policy(p.policy);
    devices[p.id]=next;
    try{persist();}catch(err){devices[p.id]=d;throw err;}
    if(jobs.get(p.id)?.status==='等待领取')jobs.delete(p.id);
  }
  function handle(p,key){
    const now=clock();
    ensure(typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&uuid(p?.id));
    if(p.op==='join'||p.op==='prepare'){
      ensure(invite&&now<invite.until&&hash(key)===invite.digest&&!devices[p.id]&&(invite.replace||Object.keys(devices).length<64),'邀请无效、过期或终端已登记。');
      ensure(typeof p.name==='string'&&/^[\p{L}\p{N} _.-]{1,36}$/u.test(p.name)&&typeof p.digest==='string'&&/^[a-f0-9]{64}$/.test(p.digest));
      const prior=archive.filter(x=>x.id===p.id);
      const rev=(prior.at(-1)?.rev||0)+1;
      const device={digest:p.digest,name:p.name,rev,policy:prior.at(-1)?.policy||{paused:false,max:'max',models:[...models]}};
      ensure(!archive.some(x=>x.digest===p.digest)&&!Object.values(devices).some(x=>x.digest===p.digest));
      if(p.op==='prepare'){
        staged={...invite,id:p.id,device};invite=null;
        return {prepared:true,fresh:!!staged.replace||prior.length>0};
      }
      ensure(!invite.replace&&!prior.length,'请使用新版终端重新接入。');
      devices[p.id]=device;
      try{persist();}catch(err){delete devices[p.id];throw err;}
      invite=null;return {joined:true};
    }
    if(p.op==='activate'&&staged&&staged.id===p.id&&staged.device.digest===hash(key)){
      ensure(staged.until>now);
      const {replace,device}=staged;
      if(replace){
        ensure(devices[replace.id]?.rev===replace.rev,'原设备策略已变化，需重新邀请。');
        retire(replace.id,{id:p.id,device});
      }else{
        devices[p.id]=device;
        try{persist();}catch(err){delete devices[p.id];throw err;}
        staged=null;
      }
    }
    const d=devices[p.id];
    if(archive.some(x=>x.id===p.id&&x.digest===hash(key)))return {revoked:true};
    ensure(d&&d.digest===hash(key),'终端身份未获确认。');
    if(p.op==='activate')return {joined:true};
    const result={policy:d.policy,rev:d.rev,cut:d.cut||0};
    if(p.op==='policy')return result;
    if(p.op==='permit'){
      ensure(p.rev===d.rev&&permits(d.policy,p.model,p.effort),'主控已暂停咨询或变更模型范围，请刷新。');
      return {allowed:true};
    }
    const job=jobs.get(p.id);
    if(p.op==='beat'){
      ensure(typeof p.version==='string'&&/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(p.version));
      const sites=Array.isArray(p.sites)?['irvine','ssh'].filter(x=>p.sites.includes(x)):undefined;
      const active=Number.isSafeInteger(p.active)&&p.active>=0?p.active:undefined;
      live.set(p.id,{at:now,version:p.version,rev:p.rev,ready:p.ready===true,sites,active});
      if(job?.status==='等待领取'&&job.until>now&&p.ready===true&&p.rev===d.rev&&!d.policy.paused){
        job.status='执行中';job.until=now+180000;result.test=job.id;
      }
      return result;
    }
    ensure(p.op==='result'&&job?.id===p.job&&job?.status==='执行中'&&job.until>now);
    ensure(Array.isArray(p.steps)&&p.steps.length>0&&p.steps.length<=stages.length);
    const steps=p.steps.map((x,i)=>{
      ensure(typeof x.ok==='boolean'&&Number.isInteger(x.ms)&&x.ms>=0&&x.ms<=180000);
      return {stage:stages[i],ok:x.ok,ms:x.ms};
    });
    const ok=steps.length===stages.length&&steps.every(x=>x.ok);
    d.result={at:now,ok,steps};if(ok)d.success=now;
    persist();jobs.delete(p.id);return {saved:true};
  }
  async function network(on){
    ensure(server?.listening&&!opening,'请先启动主控或等待直连初始化。');
    if(on&&!link){
      opening=true;
      try{
        const owner=server;
        const next=await direct.listen(dir,server.listeners('request')[0],await direct.address());
        if(owner!==server||!server?.listening){next.server.close();throw new Notice('主控已停止。');}
        link=next;
      }finally{opening=false;}
    }
    try{persist(true,on);}catch(err){
      if(on){link?.server.close();link?.server.closeAllConnections();link=null;}
      throw err;
    }
    if(!on){link?.server.close();link?.server.closeAllConnections();link=null;}
    invite=null;staged=null;
  }
  async function start(port=17864){
    if(server?.listening)return server.address().port;
    ensure(!server,'主控正在启动。');
    restoreState();ensure(!warning,warning);
    server=http.createServer({requestTimeout:6000,headersTimeout:5000},async(req,res)=>{
      res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
      try{
        ensure(req.method==='POST'&&req.url==='/ds-control/v1'&&!req.headers.origin);
        let body='';
        for await(const chunk of req){body+=chunk;ensure(body.length<=4096);}
        const result=handle(JSON.parse(body),req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]);
        if(result.revoked)res.statusCode=410;
        res.end(JSON.stringify(result));
      }catch(err){res.writeHead(403);res.end(JSON.stringify({denied:true}));}
    });
    try{
      await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
      persist();return server.address().port;
    }catch{server.close();server=null;throw new Notice('主控启动失败，请检查回环端口和本机存储。');}
  }
  function stop(disable=false){if(disable&&server?.listening)persist(false);invite=null;staged=null;
    link?.server.close();link?.server.closeAllConnections();link=null;server?.close();server?.closeAllConnections();server=null;live.clear();jobs.clear();}
  return {start,stop,issue,list,manage,network,direct:()=>link?.url,restore:()=>wantDirect,warning:()=>warning,
    history:()=>archive.map(({digest,...x})=>({...x,fingerprint:digest.slice(0,16)})),running:()=>!!server?.listening,configured:()=>enabled&&!warning};
}
async function call(cfg,op,p={}){
  try{
    const body=JSON.stringify({...p,id:cfg.id,op});
    const r=cfg.cert?await direct.request(cfg,body):await fetch(origin(cfg.url)+'/ds-control/v1',{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
      headers:{Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},body});
    if(r.status===410)throw Object.assign(new Notice('此终端已被主控移除，请使用新邀请重新授权。'),{revoked:true});
    if(op==='prepare'&&r.status===403)throw new Notice('请检查主控版本、十分钟邀请和设备名称。名称只接受中英文、数字、空格、点、横线与下划线。');
    if(op==='activate'&&r.status===403)throw Object.assign(new Notice('登记未完成，请使用新的邀请。'),{revoked:true});
    ensure(r.ok,op==='permit'?'主控未批准本次模型或强度。':'主控未确认身份或请求已过期。');
    const data=await r.json();
    if(['policy','beat'].includes(op)){data.policy=policy(data.policy);ensure(Number.isSafeInteger(data.rev));}
    return data;
  }catch(err){if(err instanceof Notice)throw err;throw new Notice('主控不可达，受管终端已停止新咨询。DS 仍可独立使用。');}
}
function client(dir=root(),binding){
  const file=path.join(dir,'managed.json');
  let cached;
  const missing=()=>!fs.existsSync(file)&&binding?.required()===true;
  async function config(){
    const stored=read(file);
    if(!stored){
      ensure(!fs.existsSync(file),'主控记录无效，已暂停咨询。');
      ensure(!missing(),'管理凭据缺失，已暂停咨询。请恢复原管理凭据或重新接入。');
      return null;
    }
    if(!cached||cached.box!==stored.box){
      const credentials=JSON.parse(await unseal(stored.box));
      if(binding&&!binding.required())await binding.remember();
      ensure(read(file)?.box===stored.box,'主控绑定有变化，请重试。');
      cached={box:stored.box,credentials};
    }
    if(stored.pending){
      const activated=await call(cached.credentials,'activate');
      ensure(activated.joined===true);
      if(read(file)?.box===stored.box)atomic(file,JSON.stringify({...stored,pending:false}));
    }
    return cached.credentials;
  }
  async function join(url,code,name,id){
    ensure(uuid(id));
    const previous=read(file);
    if(previous){
      let revoked=false;
      try{await current();}catch(err){if(!err.revoked)throw err;revoked=true;}
      ensure(revoked,'该终端仍在使用原主控。');
    }
    let cert;
    if(typeof code==='string'&&code.startsWith('DS6.')){
      const parsed=direct.decode(code);url=parsed.url;code=parsed.code;cert=parsed.cert;
    }
    const cfg={url:origin(url),id,key:secret(),cert};
    ensure(typeof code==='string'&&/^[a-f0-9]{64}$/.test(code),'请填写一次性邀请。');
    const box=await seal(JSON.stringify(cfg));
    const r=await call({...cfg,key:code},'prepare',{name,digest:hash(cfg.key),prepare:true});
    ensure(r.prepared===true,'请使用 0.6 或更高版本的主控。');
    const epoch=previous||r.fresh||missing()?randomUUID():undefined;
    atomic(file,JSON.stringify({box,pending:true,epoch}));
    await config();
  }
  async function current(){
    const cfg=await config();
    if(!cfg)return null;
    return {...await call(cfg,'policy'),binding:hash(cfg.key)};
  }
  async function authorize(view,model,effort){
    const cfg=await config();
    if(!cfg&&!view)return;
    ensure(cfg&&view&&view.binding===hash(cfg.key),'主控绑定有变化，请重试。');
    ensure((await call(cfg,'permit',{rev:view.rev,model,effort})).allowed===true);
  }
  // 只对受管且正在执行的咨询查询紧急中止标记。普通暂停保留在途咨询。
  function monitor(view,signal){
    if(!view)return {signal,close(){}};
    const stop=new AbortController();
    let busy=false;
    const timer=setInterval(async()=>{
      if(busy||stop.signal.aborted)return;
      busy=true;
      try{
        const latest=await current();
        if(latest?.binding!==view.binding||latest?.cut>view.rev)stop.abort(new Notice('主控已断开本次咨询。若已发出，结果未知，不会重发。'));
      }catch(err){if(err.revoked)stop.abort(err);}finally{busy=false;}
    },2000);
    timer.unref();
    return {signal:AbortSignal.any([signal,stop.signal]),close:()=>clearInterval(timer)};
  }
  return {join,config,current,authorize,monitor,missing,epoch:()=>read(file)?.epoch,bound:()=>fs.existsSync(file)};
}
module.exports={hub,client,filter,call,origin,stages,permits};
