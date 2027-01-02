'use strict';
// 管理员给每台已开通电脑写的备注。只存在管理电脑上，不发给服务器、Google 云或模型。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {atomic}=require('./common.cjs'),pair=require('./pairing.cjs');
const place=path.join(os.userInfo().homedir,'.ssh','cindy-admin','devices.json');
const validUser=s=>typeof s==='string'&&/^cindy-[a-f0-9]{8}$/.test(s);
const validFingerprint=s=>typeof s==='string'&&/^SHA256:[A-Za-z0-9+/]{43}$/.test(s);
function clean(note){
  const s=typeof note==='string'?note.normalize('NFC').replace(/\s/g,' ').replace(/\p{C}/gu,'').replace(/ +/g,' ').trim():'';
  if(!s)pair.stop('请写备注。');
  if([...s].length>40)pair.stop('备注最多 40 个字。');
  return s;
}
function notes(file=place){
  function list(){
    let rows;
    try{
      const st=fs.lstatSync(file);
      if(st.isFile()&&!st.isSymbolicLink())rows=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')).devices;
    }catch(e){if(e.code==='ENOENT')return [];}
    const users=new Set(),labels=new Set();
    const broken=()=>pair.stop('备注记录打不开，没有改动它。请检查文件 '+file+'。');
    if(!Array.isArray(rows))broken();
    for(const r of rows){
      if(!validUser(r?.user)||typeof r.note!=='string'||!r.note.trim()||[...r.note].length>40||
        !['unknown','ok','manual','added'].includes(r.state)||!Number.isSafeInteger(r.at)||r.at<0||
        (r.fingerprint!==undefined||r.state==='ok')&&!validFingerprint(r.fingerprint)||
        users.has(r.user)||labels.has(r.note))broken();
      users.add(r.user);labels.add(r.note);
    }
    return rows;
  }
  // 两台电脑同名就分不清了，所以不收。
  function check(user,note,fingerprint,rows=list()){
    const s=clean(note),old=rows.find(r=>r.user===user);
    if(fingerprint&&old?.fingerprint&&old.fingerprint!==fingerprint)
      pair.stop('这个账号已记录的公钥指纹不同。请和新电脑核对，原记录已保留。');
    if(rows.some(r=>r.user!==user&&r.note===s))pair.stop('已经有一台电脑用了这个备注，请换一个。');
    return s;
  }
  function put(user,change){
    if(!validUser(user))pair.stop('账号名不对。');
    const rows=list(),old=rows.find(r=>r.user===user),next={...old,...change,user};
    if(change.note!==undefined)next.note=check(user,change.note,change.fingerprint,rows);
    else if(!old||!change.fingerprint||old.fingerprint!==change.fingerprint)pair.stop('没有找到对应的公钥记录。');
    // 已经确认开通过的，不会因为再试一次没有结果就变成“不确定”。
    if(old?.state==='ok'&&change.state)next.state='ok';
    next.at=old?.at||Date.now();
    atomic(file,JSON.stringify({devices:[...rows.filter(r=>r!==old),next]},null,2));
    return next;
  }
  // 改备注，或者补上以前开通的电脑。key 可以是账号名，也可以是整行公钥或申请。
  function save({key,note,state}){
    const s=typeof key==='string'?key.trim():'';
    if(s.length>512||/[\r\n\0]/.test(s))pair.stop('请只粘贴一整行的公钥、申请或账号名。');
    const pub=validUser(s)?{user:s}:pair.publicLine(s.replace(/^CINDY-REQUEST\s+\S+\s+\S+\s+\S+\s+\S+\s+/,''));
    const known=list().some(r=>r.user===pub.user);
    if(state==='manual'&&!pub.keyFingerprint)pair.stop('手动开通需要新电脑的公钥。');
    put(pub.user,{note:clean(note),...(known?{}:{state:state==='manual'?'manual':'added'}),...(pub.keyFingerprint?{fingerprint:pub.keyFingerprint}:{})});
    return {devices:list(),user:pub.user};
  }
  return {list,check,put,save};
}
module.exports={notes};
