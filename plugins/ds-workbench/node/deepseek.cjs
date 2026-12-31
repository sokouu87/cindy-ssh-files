'use strict';
const {Notice,MODELS}=require('./common.cjs');
const errorHint=code=>({400:'请求格式或上下文长度不合适，请缩短材料后重试。',401:'DeepSeek 密钥无效。请在模型供应商中检查账号。',402:'DeepSeek 余额不足。',403:'当前账号未开放该能力。',429:'DeepSeek 请求过于频繁，稍后再试。'}[code]||'DeepSeek 暂时无法响应。');
async function models(key,request=fetch){
  if(!key)throw new Notice('未配置 DeepSeek 账号。');
  const res=await request('https://api.deepseek.com/models',{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(14000),redirect:'error'});
  if(!res.ok)throw new Notice(errorHint(res.status));
  const data=await res.json();
  return MODELS.filter(m=>data.data?.some(x=>x.id===m.id));
}
async function* events(res,signal){
  const dec=new TextDecoder();let buf='';
  for await (const part of res.body){
    signal.throwIfAborted();buf+=dec.decode(part,{stream:true});
    if(buf.length>4*1024*1024)throw new Notice('模型返回了过大的数据。');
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
  if(!MODELS.some(m=>m.id===model))throw new Notice('无效的 DS 模型。');
  const timer=new AbortController(),abort=AbortSignal.any([signal,timer.signal]);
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
      catch{throw new Notice('DeepSeek 连接失败。请核对网络后重试。');}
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
      if([400,401,402,403,413,422,429].includes(res.status))err.rejected=true;
      if([400,413,422].includes(res.status)&&messages.some(m=>m.role==='user'&&Array.isArray(m.content)))err.imageRejected=true;
      throw err;
    }
  }catch(e){
    signal.throwIfAborted();
    if(timer.signal.aborted)throw new Notice('DS 长时间未返回新内容。没有重放未确认的请求。');
    if(e instanceof Notice)throw e;
    throw new Notice('DS 回复流中断。未执行不完整的工具请求。');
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
    if(frame.error)throw new Notice('DS 返回错误，本轮已停止。');
    if(typeof frame.id==='string'&&frame.id.length<=160)receiptId=frame.id;
    if(frame.usage){
      usage=frame.usage;
      onReceipt?.(usage,receiptId);
    }
    const c=frame.choices?.[0];if(!c)continue;
    if(finish&&(c.delta?.content||c.delta?.tool_calls?.length))throw new Notice('DS 结束后仍返回了新的内容，已停止。');
    const d=c.delta||{};
    if(typeof d.content==='string'&&d.content){text+=d.content;onText?.(d.content);}
    for(const t of d.tool_calls||[]){
      if(!Number.isInteger(t.index)||t.index<0||t.index>=32)throw new Notice('模型工具调用格式无效。');
      const call=calls.get(t.index)||{id:'',type:'function',function:{name:'',arguments:''}};
      if(t.id)call.id=t.id;
      if(t.function?.name)call.function.name+=t.function.name;
      if(t.function?.arguments)call.function.arguments+=t.function.arguments;
      if(call.function.arguments.length>300000)throw new Notice('单次工具参数太长，请拆分。');
      calls.set(t.index,call);
    }
    if(c.finish_reason)finish=c.finish_reason;
  }
  if(!['stop','tool_calls'].includes(finish))throw new Notice(finish==='length'?'DS 输出已达上限，未执行未完成的工具。':'DS 回复不完整，已停止，不自动重发。');
  const list=[...calls.values()];
  if(list.some(x=>!x.id||!x.function.name)||new Set(list.map(x=>x.id)).size!==list.length||(!list.length&&!text.trim()))throw new Notice('DS 没有返回完整内容。');
  return {message:{role:'assistant',content:text||null,...(list.length?{tool_calls:list}:{})},calls:list,usage,receiptId,...(trailerLost?{trailerLost:true}:{})};
}
module.exports={models,chat,events};
