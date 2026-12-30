'use strict';
// Use the verified plug-in source with existing Windows launcher and ACP dependencies.
// This helper makes no network request and never modifies the registered installation.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

function localEngine(runtime) {
  const source=path.resolve(__dirname,'..','bridge');
  const prior=path.dirname(runtime.exe);
  const fail=()=>{throw Error('本机文件桥组件不完整。请重新安装本插件。')};
  function plain(file,dir=false){
    const st=fs.lstatSync(file);
    if(st.isSymbolicLink()||!(dir?st.isDirectory():st.isFile()&&st.nlink===1))fail();
    if(!dir&&st.size>8*1024*1024)fail();
    return file;
  }
  const assets=new Map();
  const take=(name,file)=>assets.set(name,fs.readFileSync(plain(file)));
  for(const sub of ['src/core','src/t3','src/shared','src/cli']){
    const parent=plain(path.join(source,sub),true);
    for(const name of fs.readdirSync(parent).sort()){
      if(/^[a-z0-9-]+\.mjs$/i.test(name))take(sub+'/'+name,path.join(parent,name));
    }
  }
  for(const name of ['package.json','acp/session-mirror.mjs'])take(name,path.join(source,name));
  if(!assets.has('src/core/scoped-workspace.mjs')||!assets.has('src/t3/bridge.mjs'))fail();
  take('claude-vps.exe',runtime.exe);
  take('node-path.txt',path.join(prior,'node-path.txt'));
  assets.set('entry.txt',Buffer.from('src/t3/bridge.mjs\n'));
  const matches=root=>{
    try{
      plain(root,true);
      for(const [name,b] of assets){
        const file=path.join(root,name);
        if(path.relative(root,fs.realpathSync.native(file))!==path.normalize(name)||
           !fs.readFileSync(plain(file)).equals(b))return false;
      }
      return true;
    }catch{return false}
  };
  if(matches(prior))return runtime;
  const hash=crypto.createHash('sha256');
  for(const [k,v] of assets)hash.update(k+'\0'+v.length+'\0').update(v);
  const dir=path.join(runtime.base,'engines');
  if(!fs.existsSync(dir))try{fs.mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  plain(dir,true);
  const current=path.join(dir,hash.digest('hex'));
  if(!fs.existsSync(current)){
    const tmp=fs.mkdtempSync(path.join(dir,'.build-'));
    try{
      for(const [name,data] of assets){
        const file=path.join(tmp,name);
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.writeFileSync(file,data,{flag:'wx'});
      }
      if(!matches(tmp))fail();
      try{fs.renameSync(tmp,current)}catch(e){if(!matches(current))throw e}
    }finally{
      if(path.dirname(tmp)===dir&&/^\.build-[\w-]{6}$/.test(path.basename(tmp))&&fs.existsSync(tmp)){
        plain(tmp,true);fs.rmSync(tmp,{recursive:true,force:true});
      }
    }
  }
  if(!matches(current))fail();
  return {...runtime,exe:path.join(current,'claude-vps.exe')};
}
module.exports={localEngine};
