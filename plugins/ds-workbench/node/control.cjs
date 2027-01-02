'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const {Notice,hash,root,atomic,seal,unseal}=require('./common.cjs');
const direct=require('./direct.cjs');
const models=['sonnet','opus','haiku','fable'],levels=['low','medium','high','xhigh','max'];
const ensure=(ok,msg='主控电脑收到的内容不对。')=>{if(!ok)throw new Notice(msg);};
const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
const secret=()=>randomBytes(32).toString('hex');
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const online=(x,t)=>x&&t-x.at<30000;
function policy(p){
  ensure(typeof p?.paused==='boolean'&&levels.includes(p.max)&&Array.isArray(p.models)&&p.models.length&&p.models.every(x=>models.includes(x)),'请选好模型和最高思考强度。');
  return {paused:p.paused,max:p.max,models:[...new Set(p.models)]};
}
function permits(p,model,effort){
  return !p.paused&&p.models.includes(model)&&levels.includes(effort)&&levels.indexOf(effort)<=levels.indexOf(p.max);
}
function filter(list,p){
  if(!p)return list;
  ensure(!p.paused,'主控电脑已经暂停这台电脑使用 Claude，DeepSeek 照常能用。');
  const available=list.flatMap(m=>{
    const efforts=m.efforts.filter(x=>permits(p,m.id,x));
    if(!efforts.length)return [];
    const effort=efforts.includes(m.effort)?m.effort:levels.filter(x=>efforts.includes(x)).at(-1);
    return [{...m,efforts,effort}];
  });
  ensure(available.length,'主控电脑允许的模型或思考强度，这个连接都用不了。');
  return available;
}
function origin(value){
  let u;
  try{u=new URL(value);}catch{throw new Notice('请填主控电脑的地址，以 https:// 开头。');}
  ensure((u.protocol==='https:'||(u.protocol==='http:'&&u.hostname==='127.0.0.1'))&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash,'地址要以 https:// 开头，只有这台电脑自己（127.0.0.1）可以例外。');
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
    }catch{warning='管理记录损坏或打不开，没有启动。请恢复原来的文件再试。';}
  }
  restoreState();
  const live=new Map(),jobs=new Map();
  let invite,server,link,staged,opening=false;
  function persist(on=true,direct=wantDirect){
    atomic(file,JSON.stringify({enabled:on,devices,archive,direct:on&&direct}));
    enabled=on;wantDirect=on&&direct;
  }
  function issue(replace){
    ensure(server?.listening,'请先点「开始管理其他电脑」。');
    const code=secret();staged=null;
    invite={digest:hash(code),until:clock()+600000,replace};
    return link?direct.encode(link,code):code;
  }
  function list(){
    return Object.entries(devices).map(([id,d])=>{
      const l=live.get(id),job=jobs.get(id),up=!!online(l,clock());
      return {id,name:d.name,fingerprint:d.digest.slice(0,16),sites:l?.sites,active:l?.active,policy:d.policy,rev:d.rev,online:up,confirmed:up&&l.rev===d.rev,
        at:l?.at,version:l?.version,ready:up&&l.ready,job:job&&job.until>clock()?job.status:job?'等太久没有结果，未重发':null,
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
    ensure(server?.listening,'请先点「开始管理其他电脑」。');
    const d=uuid(p.id)&&devices[p.id],now=clock();
    ensure(d&&p.rev===d.rev,'电脑或规则有变化，请刷新。');
    if(['remove','replace'].includes(p.action)){
      ensure(p.confirm===d.digest.slice(0,16),'请先看清指纹再确认。');
      if(p.action==='replace')return issue({id:p.id,rev:d.rev});
      retire(p.id);return;
    }
    if(p.action==='test'){
      const l=live.get(p.id);
      ensure(online(l,now),'对方电脑已离线，没有开始测试。请让对方打开 Cindy，再试一次。');
      ensure(l.ready,'对方电脑还未授权测试，请先在那台电脑上同意测试。');
      ensure(l.rev===d.rev,'新规则还没在对方电脑上生效，请稍后再试。');
      ensure(!d.policy.paused,'这台电脑已经暂停。');
      ensure(!(jobs.get(p.id)?.until>now)&&(!d.lastTest||now-d.lastTest>=60000),'正在测试，或者刚测过不到一分钟，请稍等。');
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
      ensure(invite&&now<invite.until&&hash(key)===invite.digest&&!devices[p.id]&&(invite.replace||Object.keys(devices).length<64),'邀请码不对或已过期，或者这台电脑已经加入过。');
      ensure(typeof p.name==='string'&&/^[\p{L}\p{N} _.-]{1,36}$/u.test(p.name)&&typeof p.digest==='string'&&/^[a-f0-9]{64}$/.test(p.digest));
      const prior=archive.filter(x=>x.id===p.id);
      const rev=(prior.at(-1)?.rev||0)+1;
      const device={digest:p.digest,name:p.name,rev,policy:prior.at(-1)?.policy||{paused:false,max:'max',models:[...models]}};
      ensure(!archive.some(x=>x.digest===p.digest)&&!Object.values(devices).some(x=>x.digest===p.digest));
      if(p.op==='prepare'){
        staged={...invite,id:p.id,device};invite=null;
        return {prepared:true,fresh:!!staged.replace||prior.length>0};
      }
      ensure(!invite.replace&&!prior.length,'请把那台电脑上的插件更新后再加入。');
      devices[p.id]=device;
      try{persist();}catch(err){delete devices[p.id];throw err;}
      invite=null;return {joined:true};
    }
    if(p.op==='activate'&&staged&&staged.id===p.id&&staged.device.digest===hash(key)){
      ensure(staged.until>now);
      const {replace,device}=staged;
      if(replace){
        ensure(devices[replace.id]?.rev===replace.rev,'旧电脑的规则改过了，请重新生成邀请码。');
        retire(replace.id,{id:p.id,device});
      }else{
        devices[p.id]=device;
        try{persist();}catch(err){delete devices[p.id];throw err;}
        staged=null;
      }
    }
    const d=devices[p.id];
    if(archive.some(x=>x.id===p.id&&x.digest===hash(key)))return {revoked:true};
    ensure(d&&d.digest===hash(key),'主控电脑不认识这台电脑。');
    if(p.op==='activate')return {joined:true};
    const result={policy:d.policy,rev:d.rev,cut:d.cut||0};
    if(p.op==='policy')return result;
    if(p.op==='permit'){
      ensure(p.rev===d.rev&&permits(d.policy,p.model,p.effort),'主控电脑已经暂停，或者改了能用的模型，请刷新。');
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
    ensure(server?.listening&&!opening,'请先开始管理其他电脑，或者等直连准备好。');
    if(on&&!link){
      opening=true;
      try{
        const owner=server;
        const next=await direct.listen(dir,server.listeners('request')[0],await direct.address());
        if(owner!==server||!server?.listening){next.server.close();throw new Notice('已经停止管理。');}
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
    ensure(!server,'正在启动，请稍等。');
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
    }catch{server.close();server=null;throw new Notice('没能启动。请检查端口 17864 是不是被别的程序占用，硬盘还有没有空间。');}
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
    if(r.status===410)throw Object.assign(new Notice('这台电脑已经被主控电脑移除，请用新的邀请码重新加入。'),{revoked:true});
    if(op==='prepare'&&r.status===403)throw new Notice('没能加入。请检查邀请码有没有超过十分钟，主控电脑的插件是不是新版，名字里有没有特殊符号。名字只能用中文、英文、数字、空格、点、横线和下划线。');
    if(op==='activate'&&r.status===403)throw Object.assign(new Notice('加入没有完成，请换一个新的邀请码。'),{revoked:true});
    ensure(r.ok,op==='permit'?'主控电脑未批准使用这个模型或思考强度。':'主控电脑没有认出这台电脑，或者等太久过期了。');
    const data=await r.json();
    if(['policy','beat'].includes(op)){data.policy=policy(data.policy);ensure(Number.isSafeInteger(data.rev));}
    return data;
  }catch(err){if(err instanceof Notice)throw err;throw new Notice('连不上主控电脑，这台电脑暂时不能问 Claude，DeepSeek 照常能用。');}
}
function client(dir=root(),binding){
  const file=path.join(dir,'managed.json');
  let cached;
  const missing=()=>!fs.existsSync(file)&&binding?.required()===true;
  async function config(){
    const stored=read(file);
    if(!stored){
      ensure(!fs.existsSync(file),'和主控电脑的连接记录有误，已经暂停问 Claude。');
      ensure(!missing(),'和主控电脑的连接信息丢了，已经暂停问 Claude。请恢复原来的文件，或者重新加入。');
      return null;
    }
    if(!cached||cached.box!==stored.box){
      const credentials=JSON.parse(await unseal(stored.box));
      if(binding&&!binding.required())await binding.remember();
      ensure(read(file)?.box===stored.box,'和主控电脑的连接有变化，请再试一次。');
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
      ensure(revoked,'这台电脑还由原来的主控电脑管理。');
    }
    let cert;
    if(typeof code==='string'&&code.startsWith('DS6.')){
      const parsed=direct.decode(code);url=parsed.url;code=parsed.code;cert=parsed.cert;
    }
    const cfg={url:origin(url),id,key:secret(),cert};
    ensure(typeof code==='string'&&/^[a-f0-9]{64}$/.test(code),'请填邀请码。');
    const box=await seal(JSON.stringify(cfg));
    const r=await call({...cfg,key:code},'prepare',{name,digest:hash(cfg.key),prepare:true});
    ensure(r.prepared===true,'主控电脑上的插件太旧，请更新到 0.6 或更高版本。');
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
    ensure(cfg&&view&&view.binding===hash(cfg.key),'和主控电脑的连接有变化，请再试一次。');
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
        if(latest?.binding!==view.binding||latest?.cut>view.rev)stop.abort(new Notice('主控电脑中断了这次提问。如果已经发出去，结果未知，不会重发。'));
      }catch(err){if(err.revoked)stop.abort(err);}finally{busy=false;}
    },2000);
    timer.unref();
    return {signal:AbortSignal.any([signal,stop.signal]),close:()=>clearInterval(timer)};
  }
  return {join,config,current,authorize,monitor,missing,epoch:()=>read(file)?.epoch,bound:()=>fs.existsSync(file)};
}
module.exports={hub,client,filter,call,origin,stages,permits};
