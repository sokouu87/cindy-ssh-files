'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const {createHash,randomUUID} = require('node:crypto');
const childProcess = require('node:child_process');
const MODELS = [{id:'deepseek-flash',name:'DS 智能协作 · Flash'}, {id:'deepseek-v4-pro',name:'DS 智能协作 · Pro'}];
const version = require('../ghost.json').version;
class Notice extends Error {}
const hash = text => createHash('sha256').update(text).digest('hex');
const home = () => os.userInfo().homedir;
const canonical = p => fs.realpathSync.native(p);
function brainOf(dir=__dirname) {
  let cur=dir;
  for(let i=0;i<7;i++){
    if(path.basename(cur).toLowerCase()==='cindy-brain')return cur;
    cur=path.dirname(cur);
  }
  return null;
}
const root = () => path.join(home(),'AppData','Local','Cindy-DS-Workbench',
  hash((brainOf()||__dirname).toLowerCase()).slice(0,20));
function folderId(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir))throw new Notice('请在本机选择项目文件夹。');
  const real=canonical(dir);
  const stat=fs.statSync(real,{bigint:true});
  if(!stat.isDirectory())throw new Notice('项目目录不可用。');
  return {real,key:hash([real.toLowerCase(),stat.dev,stat.ino,stat.birthtimeNs].join('|'))};
}
function windowsEnv(){
  const env={};
  for(const k of ['SystemRoot','WINDIR','COMSPEC','ProgramFiles','ProgramData','SystemDrive','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','PATH','PATHEXT','HOMEDRIVE','HOMEPATH','OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERDOMAIN','LANG','TERM','GIT_INSTALL_ROOT','JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','GOPATH','CARGO_HOME','RUSTUP_HOME','PYTHONUTF8']){
    if(process.env[k])env[k]=process.env[k];
  }
  env.GIT_TERMINAL_PROMPT='0';
  return env;
}
const winPS = () => path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function privateCall(operation,input='',retry=true){
  const scripts={
    read:"[Console]::Write([Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','User'))",
    seal:'$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',
    open:'try{$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))}catch{exit 65}'
  };
  if(process.platform!=='win32'||!Object.hasOwn(scripts,operation))throw new Notice('仅支持 Windows 桌面版。');
  return new Promise((resolve,reject)=>{
    const code="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+scripts[operation];
    const child=childProcess.execFile(winPS(),['-NoProfile','-NonInteractive','-Command',code],{
      windowsHide:true,env:windowsEnv(),cwd:path.dirname(winPS()),timeout:10000,maxBuffer:4*1024*1024
    },(err,out)=>{
      if(!err)return resolve(out.trim());
      // 仅对无副作用的 DPAPI 子进程异常终止做一次原样重试。正常报错和超时直接停止。
      if(retry&&operation!=='read'&&!err.killed&&Number.isInteger(err.code)&&
         [0xc0000005,0xe0434352].includes(err.code>>>0)){
        setTimeout(()=>resolve(privateCall(operation,input,false)),250);
        return;
      }
      const error=new Notice('Windows 本人凭据存储暂不可用。');
      if(operation==='open'&&err.code===65&&!err.killed)error.code='UNSEAL_FAILED';
      reject(error);
    });
    child.stdin.on('error',()=>{}); child.stdin.end(input);
  });
}
const seal = str => privateCall('seal',Buffer.from(str).toString('base64'));
const unseal = async str => Buffer.from(await privateCall('open',str),'base64').toString('utf8');
function atomic(file,body) {
  const dir=path.dirname(file);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.lstatSync(dir).isSymbolicLink())throw new Notice('不支持链接形式的保存目录。');
  const tmp=path.join(dir,'.ds-'+randomUUID()+'.tmp');
  fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
  try{fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
const validKey = s => typeof s==='string'&&/^[\x21-\x7e]{10,512}$/.test(s);
async function apiKey(dir){
  if(dir!==undefined&&dir!==null){
    if(!path.isAbsolute(dir))throw new Notice('账号目录无效。');
    const file=path.join(dir,'ds-user.dat');
    if(!fs.existsSync(file))return '';
    const v=await unseal(fs.readFileSync(file,'utf8'));
    return validKey(v)?v:'';
  }
  const primary=path.join(root(),'primary');
  if(fs.existsSync(path.join(primary,'ds-user.dat')))return apiKey(primary);
  const key=process.env.DEEPSEEK_API_KEY || await privateCall('read');
  return validKey(key)?key:'';
}
async function saveKey(dir,key){
  if(!dir||!path.isAbsolute(dir)||!validKey(key))throw new Notice('请输入有效的 DeepSeek API Key。');
  atomic(path.join(dir,'ds-user.dat'),await seal(key));
}
function clip(text,max=12000){
  const buf=Buffer.from(String(text));
  if(buf.length<=max)return buf.toString();
  return buf.subarray(0,Math.max(0,max-40)).toString('utf8').replace(/\ufffd$/,'')+'\n…（超出上限，已截断）';
}
const sensitivePattern=/(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)|\b(?:sk-(?:ant-|proj-)?[a-z0-9_-]{15,}|gh[pousr]_[a-z0-9_]{15,}|github_pat_[a-z0-9_]{15,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{12,})|(?:^|\s)(?:authorization\s*:\s*|bearer\s+)[a-z0-9_.:\/+-]{6,}|(?:^|\n)\s*(?:set-cookie|cookie)\s*:|(?:password|passwd|private_key|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|口令|密码|令牌)["']?\s*[:=]\s*["']?[^\s"'<>]{5,}|https?:\/\/[^\s\/@]+:[^\s\/@]+@|\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})/im;
const contactPattern=/(?<email>(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})|(?<phone>(?<!\d)1[3-9]\d{9}(?!\d))/i;
const contactOnly=reason=>reason==='邮箱地址'||reason==='疑似手机号的 11 位数字';
const privateText=/(?:(?<invite>\bDS6\.[\w-]{32,}|\bCINDY-(?:INVITE|OK)\s+)|(?:^|\s)ssh-ed25519\s+AAAA|(?:^|[\s'"=\\/])(?:\.env(?:\.\w+)?|\.ssh|id_(?:rsa|ed25519)|\.netrc|\.npmrc|\.aws|\.gnupg)(?:$|[\s'"/\\])|(?:\b(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY)\b|(?:api|client|access|refresh)[_-]?(?:secret|token|key)|密码|口令|验证码|密钥|令牌)["']?\s*(?::|：|=|是)\s*["']?[^\s"'<>]{4,}|(?<identity>(?:^|[^\w])(?:\d{17}[\dxX])(?:[^\w]|$))|-----BEGIN (?!PUBLIC KEY)|\b(?:internal only|confidential|do not share)\b|不得外传|禁止外传|内部机密|涉及隐私)/i;
// 只返回固定类别，避免把命中值、路径或上下文放进任务记录。
function sensitiveReason(v,secrets=[]){
  if(secrets.some(s=>s&&s.length>8&&v.includes(s)))return '凭据';
  // 先检查整段高风险内容，避免前面的邮箱遮住后面的凭据。
  const marked=privateText.exec(v);
  if(marked?.groups.identity)return '疑似身份证号';
  if(marked?.groups.invite)return '接入邀请或配对信息';
  if(marked||sensitivePattern.test(v))return '凭据、私密路径或保密标记';
  const hit=contactPattern.exec(v);
  return !hit?'':hit.groups.email?'邮箱地址':'疑似手机号的 11 位数字';
}
const sensitive=(v,secrets)=>!!sensitiveReason(v,secrets);
// 混合命中时保留原文交由现有高风险检查拒绝，不能先替换掉凭据的一部分。
function redactContacts(text,secrets=[]){
  if(!contactOnly(sensitiveReason(text,secrets)))return text;
  return text.replace(new RegExp(contactPattern.source,'gi'),(_,email)=>email?'[邮箱已脱敏]':'[疑似手机号已脱敏]');
}
const maskedContact=/\[(?:邮箱|疑似手机号)已脱敏\]/;
const contacts=text=>text.match(new RegExp(contactPattern.source,'gi'))||[];
const privatePath=v=>/(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.ssh|\.gnupg|\.aws|\.cindy-ssh-files|\.npmrc|\.netrc|id_(?:ed25519|rsa)|.*\.(?:pem|p12|pfx|key)|Cindy-DS-Workbench|Cindy-Irvine-[^\\/]+)(?:$|[\\/])/i.test(v);
function today(now=new Date()){return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');}
module.exports={Notice,MODELS,version,hash,root,brainOf,folderId,windowsEnv,winPS,seal,unseal,atomic,apiKey,saveKey,validKey,clip,sensitive,sensitiveReason,contactOnly,redactContacts,maskedContact,contacts,privatePath,today};
