'use strict';
const {version}=require('./common.cjs');
const {validVersion,checked,validId}=require('./issue.cjs');

// Fixed HTTPS origin from the relay's v1 contract.
// There is deliberately no override from a panel, project, env var or response.
const ORIGIN='https://cindy-report-relay.sokouu.workers.dev';
const HOUR=3600000;
const backoff=[60000,300000,1800000,2*HOUR,6*HOUR];
function newer(a,b){
  if(!validVersion(a)||!validVersion(b))return false;
  const left=a.split('.').map(Number),right=b.split('.').map(Number);
  for(let i=0;i<3;i++)if(left[i]!==right[i])return left[i]>right[i];
  return false;
}
async function payload(response){
  let text='',size=0;
  if(!response.body||!/^application\/json\b/i.test(response.headers.get('content-type')||''))return;
  const decoder=new TextDecoder();
  for await(const bytes of response.body){
    size+=bytes.length;
    if(size>4096)return;
    text+=decoder.decode(bytes,{stream:true});
  }
  try{return JSON.parse(text+decoder.decode());}catch{}
}
async function request(url,method,body,stop){
  const timeout=AbortSignal.timeout(10000);
  const signal=stop?AbortSignal.any([stop,timeout]):timeout;
  const response=await fetch(url,{method,signal,credentials:'omit',redirect:'manual',
    referrerPolicy:'no-referrer',cache:'no-store',
    ...(body?{body,headers:{'content-type':'application/json'}}:{})});
  const data=await payload(response).catch(()=>undefined);
  if(response.body&&!response.bodyUsed)await response.body.cancel().catch(()=>{});
  const wait=Number(response.headers.get('retry-after')||data?.retryAfter);
  return {status:response.status,data,waitMs:Number.isSafeInteger(wait)&&wait>0?Math.min(wait,86400)*1000:60000};
}
async function post(r,id,stop){
  const clean=checked(r,id,Date.now());
  if(!clean)return {result:'drop'};
  if(!ORIGIN)return {result:'unconfigured'};
  try{
    const body=JSON.stringify(clean);
    if(Buffer.byteLength(body)>1024)return {result:'drop'};
    const {data,status,waitMs}=await request(ORIGIN+'/v1/reports','POST',body,stop);
    if(data?.ok===true&&((status===202&&data.status==='accepted')||(status===200&&data.status==='duplicate')))return {result:'sent'};
    if(status===429)return {result:'limited',waitMs};
    if(status>=300&&status<500&&status!==408)return {result:'drop'};
  }catch{}
  return {result:'retry'};
}
async function updates(id,stop){
  if(!ORIGIN||!validId(id))return;
  try{
    const query=new URLSearchParams({installId:id,plugin:'ds-workbench',pluginVersion:version});
    const {status,data}=await request(ORIGIN+'/v1/updates?'+query,'GET',undefined,stop);
    if(status===200&&data?.ok===true&&data.update===true&&data.plugin==='ds-workbench'&&newer(data.version,version))return data.version;
  }catch{}
}
module.exports={configured:!!ORIGIN,post,updates,newer,backoff,HOUR};
