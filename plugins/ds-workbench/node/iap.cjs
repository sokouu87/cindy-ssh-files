'use strict';
const fs=require('node:fs'),path=require('node:path');
const {Notice}=require('./pairing.cjs');
function sdk(){
  const drive=path.parse(process.env.SystemRoot||process.env.WINDIR||'').root||(process.env.SystemDrive||'')+'\\';
  const standard=/^[a-z]:[\\/]$/i.test(drive)?['Program Files','Program Files (x86)'].map(n=>path.join(drive,n)):[];
  for(const base of [process.env.LOCALAPPDATA,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],...standard]){
    if(!base)continue;
    const file=path.join(base,'Google','Cloud SDK','google-cloud-sdk','bin','gcloud.cmd');
    if(fs.existsSync(file))return file;
  }
  throw new Notice('请先安装 Google Cloud CLI，并用 cindy-admin 这个配置登录。');
}
function proxy(p,find=sdk){
  if(p.transport===undefined||p.transport==='direct')return [];
  const g=p.gcp;
  if(p.transport!=='iap'||!g||p.port!==22||![g.project,g.zone,g.vm].every(x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(x)))throw new Notice('Google IAP 的设置有误，已经停下，没有改成直接连接。');
  const cmd=path.join(process.env.SystemRoot,'System32','cmd.exe'),exe=find();
  if(!/^[a-z]:\\[\w .()\\\-\u0080-\uffff]+\\gcloud\.cmd$/i.test(exe)||!/^[a-z]:\\[\w.\\-]+$/i.test(cmd))throw new Notice('请把 Google Cloud CLI 装在默认位置。');
  return ['-o','ProxyCommand='+cmd+' /d /c .\\gcloud.cmd compute start-iap-tunnel '+g.vm+' 22 --listen-on-stdin --configuration=cindy-admin --project='+g.project+' --zone='+g.zone+' --quiet --verbosity=error'];
}
function reason(p,error){
  if(error instanceof Notice)return error.message;
  const s=String(error?.stderr||'');
  if(/host key verification|REMOTE HOST IDENTIFICATION/i.test(s))return '服务器指纹对不上，可能有风险，已经停下。请用信得过的办法核对。';
  if(/permission denied \(publickey/i.test(s))return '服务器不认管理员的公钥，或者密钥没有解锁。请检查这两处。';
  if(/sudo:/.test(s))return '能登录，但管理权限不够。请让管理员账号运行 sudo 时不用输密码。';
  if(p.transport!=='iap')return '连不上服务器。请检查这台电脑的 IP 有没有放行、密钥对不对、有没有管理权限。';
  if(/403|accessViaIAP|not authorized|permission denied/i.test(s))return 'Google IAP 拒绝了。请检查 Google 登录、这台服务器的权限和端口设置。';
  if(/4003|failed to connect to backend/i.test(s))return 'Google IAP 连不到服务器。请检查防火墙有没有允许 IAP 访问 22 端口。';
  return 'Google IAP 检查没有通过。请检查 cindy-admin 登录、IAP 权限、密钥，以及服务器有没有开机。没有改成直接连接。';
}
module.exports={proxy,reason,sdk};