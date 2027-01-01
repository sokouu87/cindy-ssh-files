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
  throw new Notice('请先安装 Google Cloud CLI 并完成 cindy-admin 登录。');
}
function proxy(p,find=sdk){
  if(p.transport===undefined||p.transport==='direct')return [];
  const g=p.gcp;
  if(p.transport!=='iap'||!g||p.port!==22||![g.project,g.zone,g.vm].every(x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(x)))throw new Notice('IAP 管理配置无效，未改走公网。');
  const cmd=path.join(process.env.SystemRoot,'System32','cmd.exe'),exe=find();
  if(!/^[a-z]:\\[\w .()\\\-\u0080-\uffff]+\\gcloud\.cmd$/i.test(exe)||!/^[a-z]:\\[\w.\\-]+$/i.test(cmd))throw new Notice('请使用标准路径的 Google Cloud CLI。');
  return ['-o','ProxyCommand='+cmd+' /d /c .\\gcloud.cmd compute start-iap-tunnel '+g.vm+' 22 --listen-on-stdin --configuration=cindy-admin --project='+g.project+' --zone='+g.zone+' --quiet --verbosity=error'];
}
function reason(p,error){
  if(error instanceof Notice)return error.message;
  const s=String(error?.stderr||'');
  if(/host key verification|REMOTE HOST IDENTIFICATION/i.test(s))return '主机指纹不匹配，已停止。请通过可信渠道核对。';
  if(/permission denied \(publickey/i.test(s))return 'SSH 公钥未获授权或未解锁，请核对管理员公钥和密钥代理。';
  if(/sudo:/.test(s))return '登录已通过，请核对管理员免交互 sudo 权限。';
  if(p.transport!=='iap')return '直连未通过，请检查主控出口白名单、SSH 密钥与管理员权限。';
  if(/403|accessViaIAP|not authorized|permission denied/i.test(s))return 'IAP 拒绝访问。核对 Google 登录、实例权限和端口条件。';
  if(/4003|failed to connect to backend/i.test(s))return 'IAP 无法连接实例，请检查 IAP 来源网段的 TCP 22 入站规则。';
  return 'IAP 管理检查未通过。请检查 cindy-admin 登录、隧道权限、SSH 密钥和实例状态。未改走公网。';
}
module.exports={proxy,reason,sdk};