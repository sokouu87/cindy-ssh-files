'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFile,spawnSync}=require('node:child_process');
const {stop}=require('./pairing.cjs');
const win=process.env.SystemRoot||'C:\\Windows';
const pf=process.env.ProgramFiles||'C:\\Program Files';
const ps=path.join(win,'System32','WindowsPowerShell','v1.0','powershell.exe');
const winget=path.join(process.env.LOCALAPPDATA||'','Microsoft','WindowsApps','winget.exe');
const runner=path.resolve(__dirname,'../panel-run.mjs');

function baseEnv(){
  const env={};
  for(const k of ['SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramData','COMSPEC','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH','ProgramFiles(x86)','CommonProgramFiles','PROCESSOR_ARCHITECTURE','USERNAME','USERDOMAIN','OS']) {
    if(process.env[k])env[k]=process.env[k];
  }
  env.Path=[path.join(win,'System32'),win,path.join(win,'System32','OpenSSH'),path.dirname(ps),path.join(pf,'nodejs')].join(';');
  return env;
}
function hasNode(file) {
  if(!fs.existsSync(file)||!fs.existsSync(path.join(path.dirname(file),'node_modules','npm','bin','npm-cli.js')))return false;
  const args=['-p',"process.arch+' '+process.versions.node.split('.')[0]"];
  const r=spawnSync(file,args,{env:baseEnv(),timeout:4000,windowsHide:true,encoding:'utf8',cwd:win,maxBuffer:256});
  return r.status===0 && /^x64 \d+$/.test(r.stdout.trim()) && Number(r.stdout.split(' ')[1])>=24;
}
function requirements(){
  if(process.platform!=='win32'||process.arch!=='x64')return {need:'platform'};
  if(!fs.existsSync(ps))return {need:'powershell'};
  const ssh=[path.join(win,'System32','OpenSSH'),path.join(pf,'OpenSSH'),path.join(pf,'OpenSSH','OpenSSH-Win64')].find(d=>fs.existsSync(path.join(d,'ssh.exe')));
  if(!ssh||!['ssh-keygen.exe','ssh-add.exe'].every(f=>fs.existsSync(path.join(ssh,f))))return {need:'openssh'};
  if(!['Framework64','Framework'].some(d=>fs.existsSync(path.join(win,'Microsoft.NET',d,'v4.0.30319','csc.exe'))))return {need:'framework'};
  const candidates=[path.join(pf,'nodejs','node.exe')];
  if(process.env.LOCALAPPDATA)candidates.push(path.join(process.env.LOCALAPPDATA,'Programs','nodejs','node.exe'));
  const node=candidates.find(hasNode);
  if(!node)return {need:'node',winget:path.isAbsolute(winget)&&fs.existsSync(winget)};
  return {node};
}
// Only the fixed launcher and a fixed argument list run under PowerShell.
// No address, user input, clipboard text or URL is part of the command.
const openCommand=[
  "$ErrorActionPreference='Stop'",
  "if ($env:CINDY_HELPER_KIND -eq 'node-install') { $a='install --id OpenJS.NodeJS.LTS --exact --source winget' } else { $a=[char]34 + [string]$env:CINDY_HELPER_ENTRY + [char]34 }",
  "$p=Start-Process -FilePath $env:CINDY_HELPER_BIN -ArgumentList $a -WorkingDirectory $env:SystemRoot -WindowStyle Normal -PassThru",
  "$p.WaitForExit()",
  "exit $p.ExitCode"
].join(';');
function launch(plan,tools,run=execFile){
  const install=plan.action==='node-install';
  if(install?(!tools.winget||tools.need!=='node'):(!tools.node||!['pair','finish'].includes(plan.action)))stop('请先检查 Windows 运行环境。');
  const env={...baseEnv(), CINDY_HELPER_KIND:install?'node-install':'setup',
    CINDY_HELPER_BIN:install?winget:tools.node,CINDY_HELPER_ENTRY:runner};
  if(!install)env.CINDY_PUBLIC_PAIRING=JSON.stringify(plan);
  return new Promise(resolve=>{
    run(ps,['-NoProfile','-NonInteractive','-NoLogo','-Command',openCommand],{
      cwd:win,env,shell:false,windowsHide:true,maxBuffer:8192
    },err=>resolve(err?(typeof err.code==='number'?err.code:29):0));
  });
}
module.exports={requirements,launch,openCommand,baseEnv};
