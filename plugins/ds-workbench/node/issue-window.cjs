'use strict';
const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {windowsEnv,hash}=require('./common.cjs');
const {heading,storage}=require('./issue.cjs');

// The market accepts source only. Build the fixed WinForms program once per
// resident process, in a new per-user directory. No task or relay input is code.
let build;
async function compile(){
  const framework=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319');
  const dir=fs.mkdtempSync(path.join(storage(),'dialog-'));
  const file=path.join(dir,'CindyIssueDialog.exe');
  function dispose(){
    try{fs.unlinkSync(file);}catch{}
    try{fs.rmdirSync(dir);}catch{}
  }
  try{
    await promisify(execFile)(path.join(framework,'csc.exe'),[
      '/noconfig','/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/nostdlib+',
      ...['mscorlib','System','System.Drawing','System.Windows.Forms'].map(n=>'/reference:'+path.join(framework,n+'.dll')),
      '/out:'+file,path.join(__dirname,'issue-window.cs')
    ],{env:windowsEnv(),cwd:framework,timeout:12000,windowsHide:true});
    const digest=hash(fs.readFileSync(file));
    process.once('exit',dispose);
    return {file,digest};
  }catch(e){dispose();throw e;}
}
async function program(){
  build??=compile().catch(e=>{build=null;throw e;});
  const {file,digest}=await build;
  if(!fs.lstatSync(file).isFile()||hash(fs.readFileSync(file))!==digest)throw Error('dialog unavailable');
  return file;
}

// One owner for the entire series. A timeout *requests* termination. Only
// 'close' releases the slot, after the process and both pipes are gone.
function openWindow(mode,onChoice,onClose,event){
  let child,retry,closed=false,settled=false,stopped=false,attempt=0,resolve;
  const ready=new Promise(done=>{resolve=done;});
  function finish(){
    if(closed)return;
    closed=true;clearTimeout(retry);resolve(false);onClose();
  }
  function stop(){
    stopped=true;
    if(child)child.kill();else finish();
  }
  function failed(){
    if(closed||stopped||settled||attempt>=3)return finish();
    retry=setTimeout(start,attempt*350);
  }
  async function start(){
    attempt++;
    try{
      const file=await program();
      if(stopped||closed)return;
      child=spawn(file,[],{
        windowsHide:true,stdio:['pipe','pipe','ignore'],cwd:path.dirname(file),
        env:{...windowsEnv(),CINDY_ISSUE_WINDOW:mode,CINDY_ISSUE_EXE:process.execPath,CINDY_ISSUE_HEADING:heading(event)}
      });
    }catch{return failed();}
    const proc=child;
    let shown=false,timedOut=false;
    const startup=setTimeout(()=>{timedOut=true;proc.kill();},8000);
    proc.once('error',()=>{}); // a failed spawn is followed by close
    proc.once('close',(code,signal)=>{
      clearTimeout(startup);child=null;
      if(!settled&&!stopped&&(!shown||code!==0||signal))failed();
      else finish();
    });
    proc.stdin.on('error',()=>{});
    const lines=readline.createInterface({input:proc.stdout,crlfDelay:Infinity});
    lines.on('error',()=>{});
    lines.on('line',line=>{
      if(closed||stopped||child!==proc||timedOut)return;
      if(line==='ready'){shown=true;clearTimeout(startup);resolve(true);return;}
      if(!shown||settled||mode==='fixed')return;
      if(line!=='decline'&&!line.startsWith('send '))return;
      settled=true;
      const consent=line!=='decline';
      Promise.resolve().then(()=>onChoice(consent,line.slice(5))).catch(()=>'failed').then(result=>{
        if(consent&&!closed&&child===proc&&!proc.stdin.destroyed)proc.stdin.write(result+'\n');
      });
    });
  }
  void start();
  return {ready,stop};
}
module.exports={openWindow};
