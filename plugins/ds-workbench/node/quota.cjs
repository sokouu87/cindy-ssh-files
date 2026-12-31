'use strict';
const {Notice}=require('./common.cjs');
const DAY=86400000,WEEK=7*DAY;
const models=['sonnet','opus','haiku','fable'];
// 相对权重仅用于分摊。默认模型等权，四类 Token 分开计。
const defaults={sonnet:1,opus:1,haiku:1,fable:1,input:1,output:5,read:0.1,write:1.25};
const validTime=t=>Number.isSafeInteger(t)&&t>0;
const validCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=1e11;
function history(db,ts){
  const events=[];
  for(const r of db.ledger){
    if(r.status==='not-sent'||(r.end||r.ts)<=ts-WEEK)continue;
    const done=r.status==='ok'&&r.tokens&&models.includes(r.model);
    if(!r.end&&r.status==='ok')continue;
    events.push([r.ts,r.end||0,done?r.model:'?',...(done?r.tokens:[])]);
  }
  events.sort((a,b)=>a[0]-b[0]);
  const start=Math.max(db.trackingSince??ts,ts-WEEK);
  return {start,events};
}
function checkHistory(h,ts){
  if(!h||Object.keys(h).length!==2||!validTime(h.start)||h.start>ts||h.start<ts-WEEK||
    !Array.isArray(h.events)||h.events.length>1500)return false;
  return h.events.every(e=>Array.isArray(e)&&validTime(e[0])&&e[0]<=ts&&
    (e[1]===0||(validTime(e[1])&&e[1]>=e[0]&&e[1]<=ts))&&
    (e[2]==='?'?e.length===3:e.length===7&&e[1]>0&&models.includes(e[2])&&e.slice(3).every(validCount)));
}
function save(db,p,now){
  const samples=db.samples??=[];
  const last=samples.at(-1);
  if(p.action==='undo'){
    if(!last||last.ts!==p.ts)throw new Notice('读数已变化，请刷新核对。');
    samples.pop();return;
  }
  if(p.action==='weights'){
    const weights={};
    for(const k of Object.keys(defaults)){
      const v=p.weights?.[k];
      if(!Number.isFinite(v)||v<0.01||v>100)throw new Notice('每项权重应为 0.01 至 100 的数字。');
      weights[k]=v;
    }
    db.weights=weights;return;
  }
  const {ts,reset,used}=p;
  if(p.action!=='record'||!validTime(ts)||!validTime(reset)||ts>now||reset<=now||reset-ts>WEEK||
     !Number.isFinite(used)||used<0||used>100)throw new Notice('请核对已用百分比和时间。采集不能晚于现在，重置必须在采集后七天内且尚未到期。');
  if(last&&ts<=last.ts)throw new Notice('已有相同或更新读数，未重复记录。');
  if(last&&ts<last.reset&&(last.reset!==reset||used<last.used))
    throw new Notice('同一窗口的重置时间必须一致，已用比例不能倒退。请核对或撤销上次读数。');
  if(last&&ts>=last.reset&&reset-WEEK<last.reset)throw new Notice('新旧窗口重叠，请核对重置时间。');
  if(!last||last.reset!==reset)samples.length=0;
  if(samples.length>=512)throw new Notice('本周已保存 512 条读数。');
  samples.push({ts,reset,used,clean:!!samples.length&&p.clean===true});
}
function score(e,w){
  return w[e[2]]*(e[3]*w.input+e[4]*w.output+e[5]*w.read+e[6]*w.write);
}
function estimate(db,here,now){
  const samples=db.samples||[],latest=samples.at(-1),weights=db.weights||defaults;
  const base={latest,weights,defaults,samples:samples.length,intervals:[],devices:[]};
  if(!latest)return {...base,reason:'尚未录入官方读数。'};
  if(now>=latest.reset)return {...base,reason:'上个窗口已重置，请录入新窗口读数。',expired:true};
  const start=latest.reset-WEEK;
  const devices=[here,...Object.values(db.quotaPeers||{})].map(x=>{
    const events=x.history?.events||[];
    const inside=events.filter(e=>e[0]>=start&&e[1]&&e[1]<=latest.ts&&e[2]!=='?');
    return {id:x.device,ts:x.ts,from:x.history?.start,events,
      weighted:inside.reduce((n,e)=>n+score(e,weights),0),points:0,rounding:0,variation:0};
  });
  let covered=0;
  for(let i=1;i<samples.length;i++){
    const a=samples[i-1],b=samples[i],delta=b.used-a.used;
    let reason=!b.clean?'未确认独占使用或存在其他来源':b.ts-a.ts>DAY?'两次采集间隔超过 24 小时':!delta?'读数无可分辨增量':'';
    const shares=devices.map(d=>{
      if(!d.from||d.from>a.ts||d.ts<b.ts)reason||='设备快照或记录未覆盖整个区间';
      let weight=0,raw=0;
      for(const e of d.events){
        if(e[0]>b.ts||(e[1]&&e[1]<=a.ts))continue;
        if(e[2]==='?'||e[0]<=a.ts||e[1]>b.ts){
          reason||='存在旧账、未知回执或跨采集点请求';continue;
        }
        weight+=score(e,weights);raw+=e[3]+e[4]+e[5]+e[6];
      }
      return {weight,raw};
    });
    const total=shares.reduce((n,x)=>n+x.weight,0),raw=shares.reduce((n,x)=>n+x.raw,0);
    if(!total)reason||='没有可核对的 Claude 回执';
    if(!reason){
      covered+=delta;
      shares.forEach((s,j)=>{
        const fraction=s.weight/total,d=devices[j];
        d.points+=delta*fraction;
        d.rounding+=fraction;
        d.variation+=delta*Math.abs(fraction-s.raw/raw);
      });
    }
    base.intervals.push({from:a.ts,to:b.ts,delta,reason,fromUsed:a.used,toUsed:b.used});
  }
  const total=devices.reduce((n,d)=>n+d.weighted,0);
  const stale=now-latest.ts>DAY;
  base.devices=devices.map(({events,weighted,...d})=>({...d,share:total?weighted/total:null,
    points:covered&&!stale?d.points:null}));
  const usable=base.intervals.filter(x=>!x.reason);
  const confidence=!covered||stale?'暂不可估':usable.length===base.intervals.length&&
    usable.every(x=>x.delta>=2)&&devices.every(d=>d.variation<0.5)?'中等':'较低';
  return {...base,start,stale,covered,confidence,unassigned:Math.max(0,latest.used-covered),
    reason:stale?'读数超过 24 小时，请更新后再估算。':samples.length<2?'需要同一窗口的第二次读数。':
      !covered?'没有足够依据分摊，请查看依据。':''};
}
module.exports={history,checkHistory,save,estimate,WEEK,validCount};
