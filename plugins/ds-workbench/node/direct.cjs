'use strict';
const https=require('node:https'),net=require('node:net'),path=require('node:path'),fs=require('node:fs');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {X509Certificate}=require('node:crypto');
const {Notice,atomic,seal,unseal,winPS,windowsEnv}=require('./common.cjs');
const execute=promisify(execFile);
const options={windowsHide:true,env:windowsEnv(),timeout:15000,maxBuffer:1024*1024};
const servername='ds-controller.internal';
const tailIP=ip=>net.isIPv4(ip)&&ip.split('.')[0]==='100'&&+ip.split('.')[1]>=64&&+ip.split('.')[1]<=127;
async function address(){
  try{
    const exe=path.join(process.env.ProgramFiles,'Tailscale','tailscale.exe');
    const {stdout}=await execute(exe,['status','--json','--peers=false'],options);
    const status=JSON.parse(stdout),ip=status.Self.TailscaleIPs.find(tailIP);
    if(status.BackendState==='Running'&&ip)return ip;
  }catch{}
  throw new Notice('没有找到 Tailscale。请先在这台电脑上打开 Tailscale 并连上。');
}
// 只在内存中生成证书。私钥用当前 Windows 用户 DPAPI 保护，不写入系统信任库。
async function certificate(dir){
  const file=path.join(dir,'direct-tls.dat');
  try{
    let pair;
    if(fs.existsSync(file))pair=JSON.parse(await unseal(fs.readFileSync(file,'utf8')));
    else{
      const script=`$ErrorActionPreference='Stop'
$rsa=[Security.Cryptography.RSACng]::new(2048)
$r=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=ds-controller.internal',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
$s=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$s.AddDnsName('ds-controller.internal')
$r.CertificateExtensions.Add($s.Build())
$c=$r.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddYears(3))
[Console]::Write([Convert]::ToBase64String($c.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx,''))+' '+[Convert]::ToBase64String($c.RawData))`;
      const {stdout}=await execute(winPS(),['-NoProfile','-NonInteractive','-Command',script],options);
      const [pfx,cert]=stdout.trim().split(' ');
      pair={pfx,cert};
      new X509Certificate(Buffer.from(cert,'base64'));
      atomic(file,await seal(JSON.stringify(pair)));
    }
    return {pfx:Buffer.from(pair.pfx,'base64'),cert:pair.cert};
  }catch{throw new Notice('没能生成或打开安全证书。请检查是不是原来的 Windows 账号，以及 .NET 能不能用。');}
}
async function listen(dir,handler,ip,port=17865){
  if(!tailIP(ip)&&ip!=='127.0.0.1')throw new Notice('只能用 Tailscale 的地址。');
  const pair=await certificate(dir);
  let server;
  try{
    server=https.createServer({pfx:pair.pfx,passphrase:'',minVersion:'TLSv1.2',requestTimeout:6000,headersTimeout:5000},handler);
    await new Promise((resolve,reject)=>server.once('error',reject).listen(port,ip,resolve));
    return {server,cert:pair.cert,url:'https://'+ip+':'+server.address().port};
  }catch{server?.close();throw new Notice('直连没能开启。请检查 Tailscale 有没有连上，端口 17865 是不是被占用。');}
}
function encode(link,code){
  return 'DS6.'+Buffer.from(JSON.stringify([link.url,link.cert,code])).toString('base64url');
}
function decode(value){
  try{
    if(typeof value!=='string'||value.length>8192||!/^DS6\.[\w-]+$/.test(value))throw Error();
    const [url,cert,code]=JSON.parse(Buffer.from(value.slice(4),'base64url'));
    const u=new URL(url);
    if(!tailIP(u.hostname)||u.protocol!=='https:'||u.port!=='17865'||u.origin!==url||
      typeof cert!=='string'||typeof code!=='string'||!/^[a-f0-9]{64}$/.test(code))throw Error();
    const x=new X509Certificate(Buffer.from(cert,'base64'));
    if(!x.checkHost(servername)||!x.verify(x.publicKey)||Date.parse(x.validTo)<=Date.now())throw Error();
    return {url,cert,code};
  }catch{throw new Notice('邀请码不对，或者证书过期了。请重新生成一个。');}
}
function request(cfg,body){
  const ca=new X509Certificate(Buffer.from(cfg.cert,'base64')).toString();
  return new Promise((resolve,reject)=>{
    const req=https.request(cfg.url+'/ds-control/v1',{method:'POST',ca,servername,agent:false,
      signal:AbortSignal.timeout(4500),headers:{Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'}},res=>{
      let raw='';
      res.on('data',chunk=>{raw+=chunk;if(raw.length>8192)res.destroy(Error('response'));});
      res.on('error',reject);
      res.on('end',()=>resolve({ok:res.statusCode===200,status:res.statusCode,json:()=>JSON.parse(raw)}));
    });
    req.on('error',reject);req.end(body);
  });
}
module.exports={address,listen,encode,decode,request,tailIP};
