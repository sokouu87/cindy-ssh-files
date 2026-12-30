// Personal SSH Files — local, user-selected folders. No identities in the distribution.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {protectedName} from './file-guard.mjs';

const limit=8;
const idOK=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const modeOK=x=>x==='read'||x==='review';
export function inside(root,target){
  const rel=path.relative(root,target);
  return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
}
function refuse(message){throw new FolderNotice(message)}
export class FolderNotice extends Error {}
export function excludedName(s){
  return protectedName(s)||/^(?:AppData|WindowsApps|System Volume Information|\$Recycle\.Bin|\.kube|\.azure|\.docker|\.config|\.t3|\.cindy|\.password-store|credentials(?:\.json)?|\.git-credentials|\.pypirc|\.npmrc|\.netrc|.*\.(?:kdbx|p12|pfx|key|pem))$/i.test(s);
}
function rawDir(s){
  return typeof s==='string'&&s.length<=1024&&/^[a-z]:[\\/]/i.test(s)&&
    !/[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/.test(s.slice(2))&&
    !s.split(/[\\/]/).slice(1).some(c=>c==='.'||c==='..'||/[ .]$/.test(c)||excludedName(c));
}
function checkDir(dir){
  const st=fs.lstatSync(dir,{bigint:true});
  if(!st.isDirectory()||st.isSymbolicLink())refuse('请选择真实的普通文件夹，不使用链接或目录联接。');
  return st;
}
export function inspectFolder(dir,home=os.userInfo().homedir) {
  if(!rawDir(dir))refuse('请选择本机磁盘上的普通资料文件夹。');
  const root=path.resolve(dir), drive=path.parse(root).root;
  if(root===drive||inside(root,home)||inside(root,os.userInfo().homedir))
    refuse('请选择具体文件夹，不能选择整个磁盘、用户主目录或其上级。');
  const systemDirs=[process.env.SystemRoot||'C:\\Windows',process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData,
    path.join(home,'.cindy-ssh-files'),path.join(home,'AppData')];
  if(systemDirs.some(d=>d&&(inside(d,root)||inside(root,d))))refuse('请避开系统、应用数据和插件运行目录。');
  let current=drive,st;
  for(const component of root.slice(drive.length).split(path.sep)){
    current=path.join(current,component);st=checkDir(current);
  }
  const canonical=fs.realpathSync.native(root);
  if(!st?.ino||!rawDir(canonical)||path.relative(root,canonical)!=='')refuse('无法确认文件夹身份，请重新选择原始目录。');
  return {path:canonical,key:[st.dev,st.ino,st.birthtimeNs].join('.')};
}

export function folderStore(stateDir,home=path.dirname(path.dirname(stateDir))){
  const file=path.join(stateDir,'folder-access-v1.json');
  const invalid=()=>refuse('目录授权记录无法核对。已暂停额外目录访问，请检查原始文件。');
  function load(){
    checkDir(path.dirname(stateDir));checkDir(stateDir);
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st)return {schema:1,revision:null,items:[]};
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>65536)invalid();
    let v;try{v=JSON.parse(fs.readFileSync(file,'utf8'))}catch{invalid()}
    if(v?.schema!==1||!idOK(v.revision)||!Array.isArray(v.items)||v.items.length>limit)invalid();
    for(const [i,a] of v.items.entries()){
      if(!a||!idOK(a.id)||!modeOK(a.mode)||!rawDir(a.path)||!path.isAbsolute(a.path)||
        typeof a.key!=='string'||!/^\d+\.\d+\.-?\d+$/.test(a.key)||v.items.slice(0,i).some(b=>
          b.id===a.id||inside(a.path,b.path)||inside(b.path,a.path)))invalid();
    }
    return v;
  }
  function valid(item){
    try {const current=inspectFolder(item.path,home);return current.key===item.key&&current.path===item.path}
    catch{return false}
  }
  function list(){
    const v=load();
    return {revision:v.revision,limit,items:v.items.map(({id,path,mode,...m})=>({id,path,mode,available:valid({path,...m})}))};
  }
  function update(rev,fn){
    checkDir(path.dirname(stateDir));checkDir(stateDir);
    const lock=file+'.lock';
    let fd;
    try{fd=fs.openSync(lock,'wx',0o600)}catch{refuse('另一份向导正在修改授权，请重新检测后再试。')}
    try{
      const data=load();
      if(data.revision!==rev)refuse('目录授权已更新。请刷新后重新核对。');
      fn(data.items);
      data.revision=randomUUID();
      const next=file+'.'+data.revision+'.tmp';
      fs.writeFileSync(next,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(next,file);
      return list();
    }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
  }
  return {
    list,
    active(){
      try{return load().items.filter(valid)}catch{return []}
    },
    verify(id,key,mode){
      const item=load().items.find(a=>a.id===id);
      if(!item||item.key!==key||item.mode!==mode||!valid(item))refuse('目录权限已撤销或发生变化。请重新核对。');
      return item;
    },
    inspect(dir){return inspectFolder(dir,home)},
    grant(rev,selection,mode){
      return update(rev,items=>{
        if(!modeOK(mode)||!selection||!valid(selection))refuse('已选文件夹发生变化，请重新选择。');
        if(items.length>=limit)refuse('最多授权 8 个额外文件夹，请先撤销不用的授权。');
        if(items.some(x=>inside(selection.path,x.path)||inside(x.path,selection.path)||x.key===selection.key))
          refuse('此目录与已有授权重叠，请直接使用已授权目录，或先撤销原授权。');
        items.push({id:randomUUID(),path:selection.path,key:selection.key,mode});
      });
    },
    change(rev,id,mode){
      return update(rev,items=>{
        const i=items.findIndex(a=>a.id===id);
        if(i<0)refuse('此目录授权已失效，请重新检测。');
        if(mode==='remove'){items.splice(i,1);return}
        if(!modeOK(mode)||!valid(items[i]))refuse('文件夹已移动或不可用，请重新选择。');
        items[i]={...items[i],mode,id:randomUUID()};
      });
    }
  };
}
