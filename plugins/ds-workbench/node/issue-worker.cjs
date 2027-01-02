'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {atomic,version}=require('./common.cjs');
const {DAY,validCode,validId,validVersion,checked,storage,fault,read,report,heading}=require('./issue.cjs');
const transport=require('./issue-client.cjs');
const {HOUR,backoff,newer}=transport;
const {openWindow}=require('./issue-window.cjs');
const manualError={notice:'打开报障窗口失败，请稍后再试。'};

// The panel has no native helper. Read only the identity of the installed
// host, never a caller-supplied version or a package in the project.
async function hostVersion(){
  const asar=path.join(path.dirname(process.execPath),'resources','app.asar');
  let manifest;
  try{manifest=await fs.promises.readFile(path.join(asar,'package.json'),'utf8');}
  catch{
    // In Node mode Electron may expose the archive as a normal file.
    const fd=await fs.promises.open(asar,'r');
    try{
      async function part(pos,len,max){
        if(!Number.isSafeInteger(pos)||pos<0||!Number.isSafeInteger(len)||len<1||len>max)throw Error();
        const b=Buffer.alloc(len);
        if((await fd.read(b,0,len,pos)).bytesRead!==len)throw Error();
        return b;
      }
      const header=await part(0,16,16),size=header.readUInt32LE(4);
      const tree=JSON.parse(await part(16,header.readUInt32LE(12),16*1024*1024));
      const pkg=tree.files['package.json'];
      manifest=await part(8+size+Number(pkg.offset),pkg.size,256*1024);
    }finally{await fd.close();}
  }
  return JSON.parse(manifest).version;
}
function panelDialog(onChoice,onClose,event){
  const ticket=randomUUID();
  let ended=false,expiry;
  function finish(){
    clearTimeout(expiry);
    if(!ended){ended=true;onClose();}
  }
  // Unmount can destroy a webview before it gets to send pagehide.
  function renew(){
    clearTimeout(expiry);expiry=setTimeout(finish,45000);expiry.unref?.();
  }
  renew();
  async function decide(input){
    if(ended||input.ticket!==ticket)return manualError;
    if(input.choice==='hold'){renew();return {ok:true};}
    if(input.choice==='dismiss'){finish();return {ok:true};}
    if(!['send','decline'].includes(input.choice))return manualError;
    // Consume the ticket before yielding. No second click or late ACK can
    // submit another report, or change which fault the user just approved.
    clearTimeout(expiry);ended=true;
    try{
      const yes=input.choice==='send';
      const status=await onChoice(yes,yes?await hostVersion():'');
      return {status:yes?status:'declined'};
    }catch{return {status:'failed'};}
    finally{onClose();}
  }
  return {ready:Promise.resolve({ticket,title:heading(event)}),decide,stop:finish};
}
function worker({dir=storage(),client=transport,dialog,now=Date.now}={}){
  const file=path.join(dir,'queue.json'),stop=new AbortController();
  const items=x=>Array.isArray(x)?x:[];
  const future=(t,max)=>Number.isSafeInteger(t)&&t>now()&&t<=now()+max?t:0;
  let saved;
  try{saved=read(file,65536);}catch{}
  const id=validId(saved?.id)?saved.id:undefined;
  const state={id,answered:{},pending:[],sent:[],rateUntil:future(saved?.rateUntil,DAY),
    lastNotice:validVersion(saved?.lastNotice)?saved.lastNotice:undefined};
  const persist=()=>atomic(file,JSON.stringify(state));
  if(saved?.version===version)for(const [code,until] of Object.entries(saved.answered||{})){
    if(validCode(code)&&future(until,DAY))state.answered[code]=until;
  }
  state.version=version;
  if(id){
    for(const entry of items(saved.pending).slice(-20)){
      const data=checked(entry?.data,id,now());
      // A restart retries pending work immediately, except for server throttling.
      if(data)state.pending.push({data,attempt:Number.isInteger(entry.attempt)?Math.max(0,Math.min(4,entry.attempt)):0,next:0});
    }
    for(const entry of items(saved.sent)){
      if(!validVersion(entry?.version)||!Number.isSafeInteger(entry.at)||entry.at>now()||now()-entry.at>=90*DAY)continue;
      if(validVersion(entry.fixed)&&!newer(entry.fixed,version))continue;
      state.sent.push({version:entry.version,at:entry.at,...(validVersion(entry.fixed)?{fixed:entry.fixed}:{})});
    }
  }
  if(saved)persist();
  let showing,offer,latest,busy=false,wakeTimer,watcher,scanTimer,closed=false;
  let lastPost=future(saved?.spacingUntil,2000),nextCheck=state.sent.length?0:Infinity;
  const waiting=new Map(),callbacks=new Map(),attempted=new Map();
  function finish(entry,result){
    const key=entry.data.reportId;
    callbacks.get(key)?.(result);callbacks.delete(key);
  }
  function saveDecision(event,consent,hostVersion){
    if(closed)return 'failed';
    state.answered[event.errorCode]=now()+DAY;
    if(!consent){persist();return;}
    if(!client.configured){persist();return 'unconfigured';}
    const cindyVersion=/^(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(hostVersion)?.[1];
    if(!validVersion(cindyVersion)){persist();return 'failed';}
    const installId=state.id||randomUUID();
    const data=checked(report(event,installId,cindyVersion),installId,now());
    if(!data)return 'failed';
    const pending=[...state.pending,{data,attempt:0,next:0}].slice(-20);
    // Commit before touching the network. A storage error is not consent to
    // send an untracked report and cannot produce a "saved" acknowledgement.
    atomic(file,JSON.stringify({...state,id:installId,pending}));
    if(pending.length===state.pending.length)finish(state.pending[0],'failed');
    state.pending=pending;state.id=installId;
    if(busy||lastPost>now()||state.rateUntil>now()||pending.some(p=>p.data!==data&&p.next<=now())){
      schedule();return 'limited';
    }
    return new Promise(resolve=>{callbacks.set(data.reportId,resolve);void pump();});
  }
  function open(mode,event){
    if(showing||closed)return;
    try{
      const choose=(consent,host)=>saveDecision(event,consent,host);
      const done=()=>{
        showing=null;
        if(!closed)setImmediate(present);
      };
      showing=mode==='manual'&&!dialog?panelDialog(choose,done,event):(dialog||openWindow)(mode,choose,done,event);
      return showing.ready;
    }catch{}
  }
  function present(){
    if(showing||closed)return;
    if(offer){
      const target=offer;offer=null;
      open('fixed')?.then(ok=>{
        if(!ok||closed)return;
        state.lastNotice=target;
        // The relay confirms an installation, not an individual report.
        // Never mark a newer report received while the lookup was in flight.
        for(const row of state.sent)if(row.at<=lastLookup)row.fixed=target;
        persist();
      }).catch(()=>{});
      return;
    }
    for(const [code,event] of waiting){
      waiting.delete(code);
      if(state.answered[code]>now()||!fault({...event,version},now()))continue;
      attempted.set(code,event.at);
      open('auto',event);break;
    }
  }
  function discover(show=true){
    if(closed)return;
    for(const name of fs.readdirSync(dir)){
      const code=name.slice(0,-6);
      if(!name.endsWith('.fault')||!validCode(code)||code==='MANUAL')continue;
      try{
        const event=fault(read(path.join(dir,name)),now());
        if(!event||event.errorCode!==code)continue;
        if(!latest||event.at>latest.at)latest=event;
        if(!(state.answered[code]>now())&&attempted.get(code)!==event.at)waiting.set(code,event);
      }catch{}
    }
    if(show)present();
  }
  async function manual(input={}){
    if(closed)return manualError;
    if(input.choice||input.ticket)return showing?.decide?.(input)??manualError;
    if(showing)return {notice:'请先处理已经打开的「Claude 远程」窗口。'};
    // A click may arrive during the filesystem watcher's debounce interval.
    try{discover(false);}catch{}
    const event=latest&&now()-latest.at<=600000?latest:{errorCode:'MANUAL',elapsedMs:0,at:now()};
    waiting.delete(event.errorCode);
    const response=await open('manual',event);
    return response?{opened:true,...response}:manualError;
  }
  let lastLookup=0;
  function schedule(){
    clearTimeout(wakeTimer);
    if(closed||busy||!client.configured)return;
    const due=Math.min(nextCheck,...state.pending.map(p=>Math.max(p.next,state.rateUntil,lastPost)));
    if(Number.isFinite(due)){
      wakeTimer=setTimeout(pump,Math.max(1,due-now()));
      wakeTimer.unref?.();
    }
  }
  async function pump(){
    if(closed||busy||!client.configured)return;
    busy=true;
    let current;
    try{
      const before=state.pending.length+state.sent.length;
      state.pending=state.pending.filter(p=>checked(p.data,state.id,now()));
      state.sent=state.sent.filter(r=>now()-r.at<90*DAY);
      if(before!==state.pending.length+state.sent.length)persist();
      if(!state.sent.length)nextCheck=Infinity;
      if(lastPost<=now()&&state.rateUntil<=now())current=state.pending.find(p=>p.next<=now());
      if(current){
        const response=await client.post(current.data,state.id,stop.signal);
        if(closed)return;
        state.spacingUntil=lastPost=now()+2000;
        const success=response.result==='sent';
        if(success||response.result==='drop'){
          state.pending=state.pending.filter(p=>p!==current);
          if(success){
            if(!state.sent.length)nextCheck=now()+6*HOUR;
            const v=current.data.pluginVersion;
            state.sent=state.sent.filter(r=>r.version!==v);
            state.sent.push({version:v,at:now()});
          }
        }else if(response.result==='limited'){
          state.rateUntil=now()+response.waitMs;current.next=state.rateUntil;
        }else{
          current.next=now()+backoff[current.attempt];
          current.attempt=Math.min(current.attempt+1,backoff.length-1);
        }
        persist();
        finish(current,success?'sent':response.result==='drop'?'failed':response.result==='limited'?'limited':'queued');
      }else if(state.sent.length&&nextCheck<=now()){
        lastLookup=now();nextCheck=lastLookup+6*HOUR;
        const found=await client.updates(state.id,stop.signal);
        if(!closed&&newer(found,version)&&(!state.lastNotice||newer(found,state.lastNotice))){
          offer=found;present();
        }
      }
    }catch{
      if(current){current.next=now()+60000;finish(current,'failed');}
      else nextCheck=now()+6*HOUR;
    }finally{busy=false;schedule();}
  }
  function online(){
    if(closed||!state.pending.length)return;
    for(const entry of state.pending)entry.next=0;
    schedule();
  }
  function close(){
    closed=true;stop.abort();watcher?.close();showing?.stop();
    clearTimeout(wakeTimer);clearTimeout(scanTimer);
    for(const resolve of callbacks.values())resolve('failed');
    callbacks.clear();
  }
  function scan(){try{discover();}catch{}}
  try{
    watcher=fs.watch(dir,{persistent:false},(_,name)=>{
      if(name&&!name.endsWith('.fault'))return;
      clearTimeout(scanTimer);scanTimer=setTimeout(scan,80);scanTimer.unref?.();
    });
    watcher.on('error',()=>{watcher.close();watcher=null;});
  }catch{}
  scan();schedule();
  return {manual,close,online,pump,check:()=>{if(!watcher)scan();}};
}
function start(){
  if(process.platform==='win32'&&process.env.CINDY_GHOST_ID==='ds-workbench'){
    try{return worker();}catch{}
  }
  return {manual:()=>manualError,close(){},online(){},check(){}};
}
module.exports={start,worker};
