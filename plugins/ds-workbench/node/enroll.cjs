'use strict';
const {isIPv4}=require('node:net');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {winPS,windowsEnv}=require('./common.cjs');
const pair=require('./pairing.cjs');
const routes=['TUN','WLAN','LAN','UNKNOWN'];
function candidate(ip){
  if(!isIPv4(ip))return false;
  const [a,b,c]=ip.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||
    a===172&&b>=16&&b<32||a===192&&(b===168||b===0&&[0,2].includes(c)||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
async function route(host){
  if(process.platform!=='win32'||!isIPv4(host))return 'UNKNOWN';
  // Only canonical dotted IPv4 reaches PowerShell. Never return adapter names.
  const cmd="$ErrorActionPreference='Stop'; $n=(Find-NetRoute -RemoteIPAddress "+host+" | Select-Object -First 1).InterfaceIndex; $a=Get-NetAdapter -InterfaceIndex $n; if(!$a.HardwareInterface -or $a.Name -match 'Meta|tun|vpn|clash'){'TUN'}elseif($a.Name -match 'wi-fi|wlan'){'WLAN'}else{'LAN'}";
  const {stdout}=await promisify(execFile)(winPS(),['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,env:windowsEnv(),timeout:8500,maxBuffer:4096});
  return stdout.trim();
}
async function lookup(){
  const response=await fetch('https://ip.3322.net/',{signal:AbortSignal.timeout(6000),redirect:'error',credentials:'omit'});
  if(!response.ok||Number(response.headers.get('content-length'))>128)return '-';
  const reader=response.body.getReader();
  let out='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.length+out.length>128)return '-';
      out+=Buffer.from(value).toString('utf8');
    }
    return out.trim();
  }finally{await reader.cancel();}
}
async function request(view,probe=route,web=lookup){
  if(view.stage!=='reply'||view.busy)pair.stop('请在新机生成公钥后再检测。');
  const pub=pair.publicLine(view.publicKey);
  if(pub.user!==view.user)pair.stop('新机账号不一致，请刷新。');
  const {address,port}=pair.invitation('CINDY-INVITE '+view.address+' '+view.port);
  const [r,w]=await Promise.allSettled([probe(address),web()]);
  const via=routes.includes(r.value)?r.value:'UNKNOWN',ip=candidate(w.value)?w.value:'-';
  return {line:['CINDY-REQUEST',address,port,via,ip,pub.publicKey].join(' '),via,ip};
}
function inspect(input,host,port){
  if(typeof input!=='string'||input.length>512||/[\r\n\0]/.test(input.trim()))pair.stop('请粘贴一行申请或公钥。');
  const words=input.trim().split(/[ \t]+/);
  if(words[0]!=='CINDY-REQUEST')return pair.provision(input);
  const [,address,num,via,ip,...key]=words;
  if(words.length!==8||!routes.includes(via)||ip!=='-'&&!candidate(ip))pair.stop('申请格式或出口 IP 无效，请重新生成。');
  const target=pair.invitation('CINDY-INVITE '+address+' '+num);
  if(!host)pair.stop('请先在上方指定你管理的服务器。');
  if(target.address.toLowerCase()!==host.trim().toLowerCase()||target.port!==Number(port))pair.stop('申请与上方服务器或端口不一致，已停止。');
  const pub=pair.provision(key.join(' '));
  return {...pub,address,port:target.port,via,ip};
}
module.exports={request,inspect,candidate};