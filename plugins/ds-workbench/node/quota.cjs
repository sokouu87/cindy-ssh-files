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
    if(!last||last.ts!==p.ts)throw new Notice('数字有变化，请刷新看看。');
    samples.pop();return;
  }
  if(p.action==='weights'){
    const weights={};
    for(const k of Object.keys(defaults)){
      const v=p.weights?.[k];
      if(!Number.isFinite(v)||v<0.01||v>100)throw new Notice('每项比例要填 0.01 到 100 的数字。');
      weights[k]=v;
    }
    db.weights=weights;return;
  }
  const {ts,reset,used}=p;
  if(p.action!=='record'||!validTime(ts)||!validTime(reset)||ts>now||reset<=now||reset-ts>WEEK||
     !Number.isFinite(used)||used<0||used>100)throw new Notice('请检查百分比和时间。查看时间不能晚于现在，重置时间要在查看之后的七天以内，而且还没到。');
  if(last&&ts<=last.ts)throw new Notice('已经有一样的或更新的数字，这次没有保存。');
  if(last&&ts<last.reset&&(last.reset!==reset||used<last.used))
    throw new Notice('同一个周期里，重置时间要一样，百分比也不能变小。请检查一下，或者撤销上次填的。');
  if(last&&ts>=last.reset&&reset-WEEK<last.reset)throw new Notice('和上一个周期的时间重叠了，请检查重置时间。');
  if(!last||last.reset!==reset)samples.length=0;
  if(samples.length>=512)throw new Notice('本周已经填了 512 次，不能再填了。');
  samples.push({ts,reset,used,clean:!!samples.length&&p.clean===true});
}
function score(e,w){
  return w[e[2]]*(e[3]*w.input+e[4]*w.output+e[5]*w.read+e[6]*w.write);
}
function estimate(db,here,now){
  const samples=db.samples||[],latest=samples.at(-1),weights=db.weights||defaults;
  const base={latest,weights,defaults,samples:samples.length,intervals:[],devices:[]};
  if(!latest)return {...base,reason:'还没填官方数字。'};
  if(now>=latest.reset)return {...base,reason:'额度已经重置，请填新的数字。',expired:true};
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
    let reason=!b.clean?'没有确认只有这些电脑在用，或者别处也用过':b.ts-a.ts>DAY?'两次填写隔了超过 24 小时':!delta?'两次的数字没有变化':'';
    const shares=devices.map(d=>{
      if(!d.from||d.from>a.ts||d.ts<b.ts)reason||='有的电脑缺少这段时间的用量';
      let weight=0,raw=0;
      for(const e of d.events){
        if(e[0]>b.ts||(e[1]&&e[1]<=a.ts))continue;
        if(e[2]==='?'||e[0]<=a.ts||e[1]>b.ts){
          reason||='有旧记录、结果不明的提问，或者正好跨过填写时间的提问';continue;
        }
        weight+=score(e,weights);raw+=e[3]+e[4]+e[5]+e[6];
      }
      return {weight,raw};
    });
    const total=shares.reduce((n,x)=>n+x.weight,0),raw=shares.reduce((n,x)=>n+x.raw,0);
    if(!total)reason||='这段时间没有用过 Claude 的记录';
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
  const confidence=!covered||stale?'还估不出来':usable.length===base.intervals.length&&
    usable.every(x=>x.delta>=2)&&devices.every(d=>d.variation<0.5)?'中等':'较低';
  return {...base,start,stale,covered,confidence,unassigned:Math.max(0,latest.used-covered),
    reason:stale?'数字是 24 小时以前填的，请填新的再估算。':samples.length<2?'要在同一个周期里再填一次才能估算。':
      !covered?'资料不够，没法分到每台电脑，原因可以看下面的说明。':''};
}
module.exports={history,checkHistory,save,estimate,WEEK,validCount};
