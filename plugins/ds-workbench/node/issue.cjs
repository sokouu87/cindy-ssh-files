'use strict';
// The ACP worker only leaves a typed local signal. No prompt, output, exception,
// credentials or arbitrary strings cross into the reporting worker.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {atomic,root,version,Notice}=require('./common.cjs');
const {AsyncLocalStorage}=require('node:async_hooks');
const turns=new AsyncLocalStorage();
const DAY=86400000, STALL=180000;
const codes=Object.freeze({
  ...Object.fromEntries([30,31,32,33,36,38,39,40,41,43,44].map(n=>['SSH-'+n,'connect'])),
  LINK_DOWN:'request',UNKNOWN:'reply_error',HARNESS_UNAVAILABLE:'startup',
  STALLED:'waiting',NO_REPLY:'reply_empty',DS_TIMEOUT:'waiting',
  DS_CONNECTION:'request',DS_UNAVAILABLE:'reply_error',DS_EMPTY:'reply_empty',
  DS_INTERRUPTED:'interrupted',STREAM_CLOSED:'interrupted',MAX_TURNS:'interrupted',
  EACCES:'file_access',EPERM:'file_access',EBUSY:'file_access',ENOSPC:'file_access',EIO:'file_access',EROFS:'file_access',
  CC_TOOLS_UNAVAILABLE:'tool_unavailable',TOOLS_EMPTY:'tool_unavailable',TOOL_MISSING:'tool_unavailable',
  TOOL_FAILED:'tool_error',TOOL_TIMEOUT:'tool_error',MANUAL:'manual'
});
const validCode=c=>typeof c==='string'&&Object.hasOwn(codes,c);
const validVersion=v=>typeof v==='string'&&/^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/.test(v);
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
function storage(){
  const base=root(),dir=path.join(base,'issue-reports');
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  if(fs.lstatSync(base).isSymbolicLink())throw Error('storage');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.lstatSync(dir).isSymbolicLink())throw Error('storage');
  return dir;
}
function read(file,max=1024){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.isSymbolicLink()||stat.size>max)return;
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function signalFault(code,start,signal,ds=typeof code==='string'&&code.startsWith('DS_')){
  if(signal?.aborted||!validCode(code)||code==='MANUAL')return;
  const turn=turns.getStore();
  if(turn){turn.problem={code,start,ds};return;}
  writeFault(code,start,signal,ds);
}
function writeFault(code,start,signal,ds){
  if(signal?.aborted||!validCode(code)||process.env.CINDY_GHOST_ID!=='ds-workbench'||process.platform!=='win32')return;
  try{
    const now=Date.now();
    const data={version,errorCode:code,at:now,elapsedMs:Math.min(DAY,Math.max(0,now-start)),...(ds?{ds:true}:{})};
    atomic(path.join(storage(),code+'.fault'),JSON.stringify(data));
  }catch{} // An optional diagnostic must never change the outcome of a turn.
}
function fault(input,now){
  if(!input||input.version!==version||!validCode(input.errorCode)||!Number.isSafeInteger(input.at)||
    input.at>now||now-input.at>10*60000||!Number.isSafeInteger(input.elapsedMs)||input.elapsedMs<0||input.elapsedMs>DAY)return;
  return {at:input.at,errorCode:input.errorCode,elapsedMs:input.elapsedMs,ds:input.ds===true};
}
function heading(event){
  const actor=event?.ds?'DeepSeek':'Claude';
  switch(codes[event?.errorCode]){
    case 'manual':return '遇到问题了';
    case 'file_access':return actor+' 无法读写文件';
    case 'tool_unavailable':return actor+' 缺少工具，无法继续';
    case 'tool_error':case 'interrupted':return '任务中断，无法继续';
    default:return actor+' 没有回复';
  }
}
// No new fields in tool receipts, model input, error messages or approval cards.
const tags=new WeakMap();
function tag(value,code){tags.set(value,code);return value;}
const files=new Set(['read_file','write_file','edit_file','batch_files','list_files','search_text','save_references']);
const priority=['file_access','tool_unavailable','tool_error','connect','startup','request','interrupted','waiting','reply_error','reply_empty'];
function toolResult(name,args,result,error,ds){
  const turn=turns.getStore();
  if(!turn)return;
  const file=files.has(name);
  // A retry of A clears A, not a failure reading a different file B. The
  // comparison key lives for this turn only and is never passed to writeFault.
  let key=name;
  if(file&&typeof args?.path==='string'){
    const op=['write_file','edit_file'].includes(name)?'write':name;
    key=op+'|'+path.win32.normalize(args.path).toLowerCase();
  }else if(name==='call_tool'&&typeof args?.id==='string')key+='|'+args.id;
  let code=tags.get(error)||tags.get(result);
  if(!code&&result?.ok){turn.tools.delete(key);return;}
  const diagnostic=error?.code||result?.code;
  if(!code&&file&&validCode(diagnostic)&&codes[diagnostic]==='file_access')code=diagnostic;
  if(!code&&['ENOENT','ENOTDIR','EISDIR','ABORT_ERR','ERR_ACCESS_DENIED','OUTSIDE_PROJECT','DENIED','LOGIN_REQUIRED','QUOTA','LIMIT','CANCELLED'].includes(diagnostic))return;
  if(!code&&(error instanceof Notice||result?.skipped||result?.executed===false))return;
  if(!code&&(error?.name==='TimeoutError'||diagnostic==='ETIMEDOUT'))code='TOOL_TIMEOUT';
  if(!code&&['call_tool','terminal'].includes(name)&&(result?.ok===false||error))code='TOOL_FAILED';
  if(!code&&file&&error&&!(error instanceof Notice)&&!diagnostic)code='TOOL_FAILED';
  if(validCode(code))turn.tools.set(key,{code,start:turn.start,ds});
}
function resetRoute(){
  const turn=turns.getStore();
  if(turn){turn.problem=null;turn.tools.clear();}
}
function observeTurn(progress,io,run){
  const state={tools:new Map(),start:Date.now()};
  return turns.run(state,async()=>{
    let result,error;
    try{return result=await run();}
    catch(e){error=e;throw e;}
    finally{
      // Evaluate once after recovery, before the ACP caller formats a failure.
      // This observer must never replace either a result or the original error.
      try{
        if(!io.signal.aborted&&!progress.refused&&!progress.invalidated&&!progress.subscription&&
           !error?.rejected&&!['LOGIN_REQUIRED','SUBSCRIPTION_LIMIT','SUBSCRIPTION_PARTIAL','QUOTA','LIMIT','DENIED'].includes(error?.code)&&
           result?.stopReason!=='cancelled'){
          const failed=!!error||result?.stopReason!=='end_turn';
          let issue=failed?state.problem:null;
          const code=tags.get(error)||error?.code;
          if(failed&&['CC_TOOLS_UNAVAILABLE','TOOL_MISSING','TOOLS_EMPTY','STREAM_CLOSED','MAX_TURNS'].includes(code))issue={code,start:state.start,ds:false};
          if(!issue&&(error?.stopReason==='max_turn_requests'||result?.stopReason==='max_turn_requests'))issue={code:'MAX_TURNS',start:state.start};
          if(!failed&&io.hasReply?.()===false)issue={code:'NO_REPLY',start:state.start,ds:!progress.ccRev||progress.takeover};
          for(const t of state.tools.values()){
            if(!issue||priority.indexOf(codes[t.code])<priority.indexOf(codes[issue.code]))issue=t;
          }
          if(issue)writeFault(issue.code,issue.start,io.signal,issue.ds);
        }
      }catch{}
      state.tools.clear();
    }
  });
}
function winVersion(release=os.release()){
  const [major,,build]=release.split('.').map(Number);
  return major===10?(build>=22000?'win11-x64':'win10-x64'):'win-other-x64';
}
function report(event,installId,cindyVersion){
  return {plugin:'ds-workbench',pluginVersion:version,cindyVersion,os:winVersion(),
    stage:codes[event.errorCode],errorCode:event.errorCode,elapsedMs:event.elapsedMs,
    occurredAt:new Date(event.at).toISOString(),installId,reportId:randomUUID()};
}
// Rebuild an exact v1 object even after a restart. A corrupt queue is never
// forwarded as-is or used to choose a URL, header, or executable.
function checked(r,id,now){
  if(!r||!validId(id)||!validId(r.reportId)||r.installId!==id||r.reportId===id||
    !validVersion(r.pluginVersion)||!validVersion(r.cindyVersion)||r.plugin!=='ds-workbench'||
    !['win11-x64','win10-x64','win-other-x64'].includes(r.os)||
    !validCode(r.errorCode)||r.stage!==codes[r.errorCode]||
    !Number.isSafeInteger(r.elapsedMs)||r.elapsedMs<0||r.elapsedMs>DAY||
    typeof r.occurredAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.occurredAt))return;
  const at=Date.parse(r.occurredAt);
  if(!Number.isFinite(at)||new Date(at).toISOString()!==r.occurredAt||at>now+600000||now-at>29*DAY)return;
  const {plugin,pluginVersion,cindyVersion,os,stage,errorCode,elapsedMs,occurredAt,installId,reportId}=r;
  return {plugin,pluginVersion,cindyVersion,os,stage,errorCode,elapsedMs,occurredAt,installId,reportId};
}
module.exports={DAY,STALL,validCode,validVersion,validId,storage,read,signalFault,fault,report,checked,heading,observeTurn,toolResult,tag,tagOf:value=>tags.get(value),resetRoute};
