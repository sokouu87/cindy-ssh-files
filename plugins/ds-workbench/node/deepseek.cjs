'use strict';
const {Notice,MODELS}=require('./common.cjs');
const {signalFault}=require('./issue.cjs');
const errorHint=code=>({400:'发给 DeepSeek 的内容太长或格式不对，请缩短一些再试。',401:'DeepSeek 密钥不对。请到 Cindy 设置的「模型供应商」里检查账号。',402:'DeepSeek 余额不够了。',403:'这个 DeepSeek 账号不能用这项功能。',429:'用得太频繁，DeepSeek 暂时不接，请过一会儿再试。'}[code]||'DeepSeek 暂时没有回应，请过一会儿再试。');
async function models(key,request=fetch){
  if(!key)throw new Notice('还没有添加 DeepSeek 账号。');
  const res=await request('https://api.deepseek.com/models',{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(14000),redirect:'error'});
  if(!res.ok)throw new Notice(errorHint(res.status));
  const data=await res.json();
  return MODELS.filter(m=>data.data?.some(x=>x.id===m.id));
}
async function* events(res,signal){
  const dec=new TextDecoder();let buf='';
  for await (const part of res.body){
    signal.throwIfAborted();buf+=dec.decode(part,{stream:true});
    if(buf.length>4*1024*1024)throw new Notice('DeepSeek 发回的内容太大，已经停下。');
    let nl;
    while((nl=buf.indexOf('\n'))>=0){
      const line=buf.slice(0,nl).trim();buf=buf.slice(nl+1);
      if(!line.startsWith('data:'))continue;
      const raw=line.slice(5).trim();
      if(raw==='[DONE]')return;
      if(raw)yield JSON.parse(raw);
    }
  }
  // Some compatible streams omit the last newline after a complete event.
  const last=(buf+dec.decode()).trim();
  if(last.startsWith('data:')){
    const raw=last.slice(5).trim();
    if(raw&&raw!=='[DONE]')yield JSON.parse(raw);
  }
}
function retryDelay(res,attempt){
  if(attempt>=2||![429,500,502,503,504].includes(res.status))return;
  const value=res.headers?.get?.('retry-after')?.trim();
  if(!value)return attempt===0?650:1900;
  const ms=/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-Date.now();
  if(Number.isFinite(ms)&&ms<=30000)return Math.max(250,ms);
}
async function chat({key,model,messages,tools,signal,onText,onReceipt,request=fetch,beforeRetry}){
  if(!MODELS.some(m=>m.id===model))throw new Notice('没有这个 DeepSeek 模型。');
  const timer=new AbortController(),abort=AbortSignal.any([signal,timer.signal]);
  const started=Date.now();
  let idle;
  const reset=()=>{clearTimeout(idle);idle=setTimeout(()=>timer.abort(),180000);idle.unref?.();};
  const body={model,messages,stream:true,stream_options:{include_usage:true},thinking:{type:'disabled'},max_tokens:8192};
  if(tools?.length)body.tools=tools;
  const options={method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Accept':'text/event-stream'},
    body:JSON.stringify(body),signal:abort,redirect:'error'};
  try{
    for(let attempt=0;;attempt++){
      abort.throwIfAborted();reset();
      let res;
      try{res=await request('https://api.deepseek.com/chat/completions',options);}
      catch{throw Object.assign(new Notice('连不上 DeepSeek。请检查网络再试。'),{issue:'DS_CONNECTION'});}
      // Only retry a rejected HTTP request. An accepted stream never replays,
      // even on a broken connection or a partial tool call.
      if(res.ok)return await readReply(res,abort,onText,onReceipt,reset);
      await res.body?.cancel().catch(()=>{});
      const wait=beforeRetry&&retryDelay(res,attempt);
      if(typeof wait==='number'){
        await require('node:timers/promises').setTimeout(wait,undefined,{signal:abort});
        abort.throwIfAborted();beforeRetry(res.status);
        continue;
      }
      const err=new Notice(errorHint(res.status));
      if(res.status>=500)err.issue='DS_UNAVAILABLE';
      if([400,401,402,403,413,422,429].includes(res.status))err.rejected=true;
      if([400,413,422].includes(res.status)&&messages.some(m=>m.role==='user'&&Array.isArray(m.content)))err.imageRejected=true;
      throw err;
    }
  }catch(e){
    signal.throwIfAborted();
    if(timer.signal.aborted){
      signalFault('DS_TIMEOUT',started,signal);
      throw new Notice('DeepSeek 很久没有回应，已经停下，没有自动重发。');
    }
    if(e?.issue)signalFault(e.issue,started,signal);
    if(e instanceof Notice)throw e;
    signalFault('DS_INTERRUPTED',started,signal);
    throw new Notice('DeepSeek 说到一半断了，没说完的操作没有执行。');
  }finally{clearTimeout(idle);}
}
async function readReply(res,abort,onText,onReceipt,reset){
  const calls=new Map();let text='',usage,finish,receiptId;
  // A transport failure in the usage trailer does not invalidate a completed
  // text choice. Never soften a refusal, incomplete tool call or callback error.
  let trailerLost=false;
  async function* frames(){
    try{yield* events(res,abort);}
    catch(e){
      if(abort.aborted||e instanceof Notice||finish!=='stop'||calls.size||!text.trim())throw e;
      trailerLost=true;
    }
  }
  for await(const frame of frames()){
    reset();
    if(frame.error)throw new Notice('DeepSeek 出错了，这次已经停下。');
    if(typeof frame.id==='string'&&frame.id.length<=160)receiptId=frame.id;
    if(frame.usage){
      usage=frame.usage;
      onReceipt?.(usage,receiptId);
    }
    const c=frame.choices?.[0];if(!c)continue;
    if(finish&&(c.delta?.content||c.delta?.tool_calls?.length))throw new Notice('DeepSeek 说完以后又发来内容，已经停下。');
    const d=c.delta||{};
    if(typeof d.content==='string'&&d.content){text+=d.content;onText?.(d.content);}
    for(const t of d.tool_calls||[]){
      if(!Number.isInteger(t.index)||t.index<0||t.index>=32)throw new Notice('DeepSeek 要做的操作格式不对，没有执行。');
      const call=calls.get(t.index)||{id:'',type:'function',function:{name:'',arguments:''}};
      if(t.id)call.id=t.id;
      if(t.function?.name)call.function.name+=t.function.name;
      if(t.function?.arguments)call.function.arguments+=t.function.arguments;
      if(call.function.arguments.length>300000)throw new Notice('一次要做的内容太长，请分成几次。');
      calls.set(t.index,call);
    }
    if(c.finish_reason)finish=c.finish_reason;
  }
  if(!finish)throw Object.assign(new Notice('DeepSeek 的回答不完整，已经停下，没有自动重发。'),{issue:text.trim()||calls.size?'DS_INTERRUPTED':'DS_EMPTY'});
  if(!['stop','tool_calls'].includes(finish))throw new Notice(finish==='length'?'DeepSeek 这次的回答太长被截断了，没写完的操作没有执行。':'DeepSeek 的回答不完整，已经停下，没有自动重发。');
  const list=[...calls.values()];
  if(!list.length&&!text.trim())throw Object.assign(new Notice('DeepSeek 没有把内容回答完整。'),{issue:'DS_EMPTY'});
  if(list.some(x=>!x.id||!x.function.name)||new Set(list.map(x=>x.id)).size!==list.length)throw new Notice('DeepSeek 没有把内容回答完整。');
  return {message:{role:'assistant',content:text||null,...(list.length?{tool_calls:list}:{})},calls:list,usage,receiptId,...(trailerLost?{trailerLost:true}:{})};
}
module.exports={models,chat,events};
