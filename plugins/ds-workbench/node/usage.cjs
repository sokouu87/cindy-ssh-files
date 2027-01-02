'use strict';
const {randomUUID}=require('node:crypto');
const {today,Notice,MODELS}=require('./common.cjs');
const quota=require('./quota.cjs');
const fields=['calls','input','output','cacheRead','cacheWrite','pending','unknown'];
const models=MODELS.map(x=>x.id);
const sites=['ds','irvine','legacy'];
const siteOf=site=>site==='irvine'?'irvine':/^ssh:[a-f0-9]{64}$/.test(site)?site.slice(0,16):'legacy';
const count=n=>Number.isSafeInteger(n)&&n>=0;
function monday(now){
  const d=new Date(now);
  d.setDate(d.getDate()-(d.getDay()+6)%7);
  return today(d);
}
// 从白名单字段重建快照，不转发项目、原始请求或其他电脑的快照。
function local(db,now){
  const week=monday(now),day=today(now),groups=new Map();
  function group(date,site,model){
    if(!(site==='ds'?models.includes(model):['sonnet','opus','haiku','fable'].includes(model)))model='other';
    const key=[date,site,model].join('/');
    if(!groups.has(key))groups.set(key,{day:date,site,model,calls:0,input:0,output:0,cacheRead:0,cacheWrite:0,pending:0,unknown:0});
    return groups.get(key);
  }
  for(const x of Object.values(db.usage)){
    if(x.day<week||x.day>day)continue;
    const row=group(x.day,x.provider==='ds'?'ds':siteOf(x.site),x.model);
    for(const k of fields)row[k]+=x[k]??0;
  }
  for(const x of db.ledger){
    if(x.day<week||x.day>day||!['unknown','reserved'].includes(x.status))continue;
    const row=group(x.day,siteOf(x.site),x.model);
    row[x.status==='reserved'?'pending':'unknown']++;
  }
  return {format:'ds-week-2',device:db.device,week,day,ts:now.getTime(),rows:[...groups.values()],history:quota.history(db,now.getTime())};
}
function validate(raw,here){
  const fail=()=>{throw new Notice('内容不对。请到另一台电脑重新复制本周的用量，完整粘贴过来。');};
  if(typeof raw!=='string'||raw.length>60000)fail();
  let x;
  try{x=JSON.parse(raw);}catch{fail();}
  const exact=(obj,keys)=>obj&&typeof obj==='object'&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
  const date=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&s>=here.week&&s<=here.day;
  const v2=x?.format===here.format;
  if(!exact(x,['format','device','week','day','ts','rows',...(v2?['history']:[])])||
    !(v2?quota.checkHistory(x.history,x.ts):x.format==='ds-week-1')||x.week!==here.week||!date(x.day)||
    typeof x.device!=='string'||!/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(x.device)||
    !count(x.ts)||x.ts>here.ts+300000||today(new Date(x.ts))!==x.day||!Array.isArray(x.rows)||x.rows.length>350)fail();
  if(x.device===here.device)throw new Notice('这就是这台电脑自己的用量，不用导入。');
  const seen=new Set();
  for(const r of x.rows){
    if(!exact(r,['day','site','model',...fields])||!date(r.day)||r.day>x.day||typeof r.site!=='string'||
      !(sites.includes(r.site)||/^ssh:[a-f0-9]{12}$/.test(r.site))||typeof r.model!=='string'||
      !(r.model==='other'||(r.site==='ds'?models.includes(r.model):['sonnet','opus','haiku','fable'].includes(r.model)))||
      fields.some(k=>!count(r[k])||r[k]>1e11))fail();
    const key=[r.day,r.site,r.model].join('/');
    if(seen.has(key))fail();
    seen.add(key);
  }
  return x;
}
function report(db,raw,now=new Date()){
  db.device??=randomUUID();
  const here=local(db,now);
  const peers=db.peers??={};
  const sources=db.quotaPeers??={};
  for(const [id,x] of Object.entries(sources))if(x.ts<=here.ts-quota.WEEK)delete sources[id];
  for(const [id,x] of Object.entries(peers)){
    if(x.ts>here.ts-quota.WEEK)sources[id]??={device:id,ts:x.ts,history:x.history};
  }
  for(const [key,x] of Object.entries(peers))if(x.week!==here.week)delete peers[key];
  if(raw!==undefined){
    const next=validate(raw,here),prev=peers[next.device];
    if(prev&&next.ts<=prev.ts)throw new Notice('已经导入过一样的或更新的，没有重复计算。');
    if(!prev&&Object.keys(peers).length>=32)throw new Notice('本周已经导入 32 台电脑，不能再加了。');
    if(!sources[next.device]&&Object.keys(sources).length>=32)throw new Notice('最近七天已经导入 32 台电脑，不能再加了。');
    sources[next.device]={device:next.device,ts:next.ts,history:next.history};
    const {history,...summary}=next;
    peers[next.device]=summary;
  }
  // 用量表只需要日汇总，不经面板转发其他设备的逐笔明细。
  const summaries=Object.values(peers).map(({history,...summary})=>summary);
  const result=quota.estimate(db,here,here.ts);
  const tooLarge=here.history.events.length>1500||JSON.stringify(here).length>60000;
  return {here,peers:summaries,quota:result,tooLarge};
}
module.exports={report,monday,count};
