'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFile}=require('node:child_process');
const {windowsEnv,winPS}=require('./common.cjs');
const ps7=path.join(process.env.ProgramFiles||'C:\\Program Files','PowerShell','7','pwsh.exe');
const shell=fs.existsSync(ps7)?ps7:winPS();
const pair=require('./pairing.cjs'),enroll=require('./enroll.cjs');
const dir=path.join(os.userInfo().homedir,'.ssh','cindy-admin');
function profile(){
  const tunnel=path.join(dir,'iap-profile.json');
  const active=fs.existsSync(tunnel);
  const file=active?tunnel:path.join(dir,'profile.json');
  if(!fs.existsSync(file))return null;
  const p=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const valid=s=>typeof s==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(s);
  if(typeof p.address!=='string'||!enroll.candidate(p.address)||!Number.isInteger(p.port)||p.port<1||p.port>65535||
    !/^[a-z_][a-z0-9_-]{0,30}$/.test(p.login)||!/^[-A-Za-z0-9_]+$/.test(p.identity)||
    !fs.existsSync(path.join(dir,'..',p.identity))||!require('./runtime.cjs').validBlob(p.pin)||
    fs.readFileSync(path.join(dir,'known_hosts'),'utf8').trim()!=='ds-admin ssh-ed25519 '+p.pin||
    p.gcp&&![p.gcp.project,p.gcp.zone,p.gcp.vm,p.gcp.rule].every(valid))pair.stop('请检查管理员配置、密钥路径和主机指纹。');
  if(active&&p.transport!=='iap'||p.transport!==undefined&&!['iap','direct'].includes(p.transport)||p.transport==='iap'&&(!p.gcp||p.port!==22))pair.stop('请核对 IAP 管理配置。');
  return p;
}
const iap=require('./iap.cjs');
function run(exe,args,input,timeout,cwd){
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,args,{windowsHide:true,env:windowsEnv(),timeout,cwd,maxBuffer:524288},(err,out,stderr)=>err?reject(Object.assign(Error("process"),{stderr})):resolve(out.trim()));
    child.stdin.on('error',()=>{});child.stdin.end(input);
  });
}
function batch(pub){
  const lines=pub.script.split('\n');
  const start=lines.findIndex(s=>s.startsWith("printf '仅为你认可的用户"));
  if(start<0||!lines[start+1].startsWith('IFS= read -r approved </dev/tty')||!lines[start+2].startsWith('[[ "$approved" == YES ]]'))pair.stop('模板不匹配。');
  lines.splice(start,2,'approved=YES');
  if(lines.some(s=>s.includes('/dev/tty')))pair.stop('模板需要交互。');
  return lines.join('\n')+'\n';
}
async function ssh(p,pub){
  const exe=path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe');
  const sdk=p.transport==='iap'?iap.sdk():null;
  const probe=!pub;
  const out=await run(exe,['-F','none','-T',...iap.proxy(p,()=>sdk),'-o','BatchMode=yes','-o','ConnectTimeout=25','-o','IdentitiesOnly=yes',
    '-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519','-o','HostKeyAlias=ds-admin',
    '-o','UserKnownHostsFile=~/.ssh/cindy-admin/known_hosts','-o','GlobalKnownHostsFile=none',
    '-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-i',path.join(dir,'..',p.identity),
    '-p',String(p.port),p.login+'@'+p.address,probe?'sudo -n /bin/bash --noprofile --norc -c "id -u"':'sudo -n /bin/bash --noprofile --norc -s'],probe?'':batch(pub),probe?40000:900000,sdk?path.dirname(sdk):undefined);
  return out.split(/\r?\n/).at(-1);
}
async function apiClient(){
  const code="& '"+iap.sdk().replaceAll("'","''")+"' auth print-access-token --configuration=cindy-admin --quiet; exit $LASTEXITCODE";
  const token=await run(shell,['-NoProfile','-NonInteractive','-Command',code],'',30000);
  if(!/^[\w.~+-]{20,4096}$/.test(token))throw Error('auth');
  return async(endpoint,body)=>{
    const res=await fetch('https://compute.googleapis.com/compute/v1/projects/'+endpoint,{method:body?'POST':'GET',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
    if(res.status===404&&!body)return null;
    if(!res.ok)throw Error('cloud');
    return res.json();
  };
}
async function firewall(p,user,ip,api){
  if(!p.gcp||!enroll.candidate(ip)||!/^cindy-[a-f0-9]{8}$/.test(user))throw Error('input');
  const {project,zone,vm,rule}=p.gcp;
  const base=project+'/global/firewalls',cidr=ip+'/32',port=String(p.port);
  const ref=await api(base+'/'+rule),machine=await api(project+'/zones/'+zone+'/instances/'+vm);
  const nic=machine?.networkInterfaces?.find(n=>n.network===ref?.network&&n.accessConfigs?.some(a=>a.natIP===p.address));
  const matches=r=>r&&r.direction==='INGRESS'&&!r.disabled&&r.network===ref.network&&r.targetTags?.length===1&&
    machine.tags?.items?.includes(r.targetTags[0])&&r.allowed?.length===1&&r.allowed[0].IPProtocol==='tcp'&&
    r.allowed[0].ports?.length===1&&r.allowed[0].ports[0]===port;
  if(!nic||!matches(ref))throw Error('binding');
  if(ref.sourceRanges?.includes(cidr))return '原规则已包含该 /32';
  const tag=ref.targetTags[0];
  let page,found=false;
  do{
    const list=await api(project+'/aggregated/instances?returnPartialSuccess=false'+(page?'&pageToken='+encodeURIComponent(page):''));
    for(const group of Object.values(list.items)){
      if(group.warning&&group.warning.code!=='NO_RESULTS_ON_PAGE')throw Error('partial');
      for(const item of group.instances||[])if(item.tags?.items?.includes(tag)&&item.networkInterfaces?.some(n=>n.network===ref.network)){
        if(!machine.id||item.id!==machine.id)throw Error('shared tag');
        found=true;
      }
    }
    page=list.nextPageToken;
  }while(page);
  if(!found)throw Error('target');
  const name=user+'-ssh-'+ip.replaceAll('.','-'),url=base+'/'+name;
  let result=await api(url);
  if(!result){
    let op=await api(base,{name,network:ref.network,direction:'INGRESS',priority:ref.priority,targetTags:[tag],sourceRanges:[cidr],allowed:[{IPProtocol:'tcp',ports:[port]}]});
    for(let i=0;i<20&&op.status!=='DONE';i++){
      await new Promise(r=>setTimeout(r,1500));
      op=await api(project+'/global/operations/'+encodeURIComponent(op.name));
    }
    if(op.status!=='DONE'||op.error)throw Error('operation');
    result=await api(url);
  }
  if(!matches(result)||result.targetTags[0]!==tag||result.sourceRanges?.length!==1||result.sourceRanges[0]!==cidr||result.sourceTags?.length||result.sourceServiceAccounts?.length)throw Error('verify');
  return '已核实独立规则 '+name+' · '+cidr;
}
async function confirm(p,pub,ip){
  const msg=['确认开通普通 SSH 账号？',p.transport==='iap'?'Google IAP · '+p.gcp.vm:'公网直连',p.address+' 端口 '+p.port,pub.user,pub.keyFingerprint,ip?'同时允许 '+ip+'/32 访问 '+p.gcp.vm+' TCP '+p.port:'不修改防火墙','请与新机单独核对公钥指纹。'].join('\n');
  const code="Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('"+msg+"','Cindy DS',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Warning,[Windows.Forms.MessageBoxDefaultButton]::Button2).ToString()";
  return await run(shell,['-NoProfile','-STA','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],'',120000)==='Yes';
}
function manager(config=profile,approve=confirm,connect=ssh,client=apiClient){
  let job;
  return async(method,data)=>{
    if(method==='adminStatus')return job||{state:'idle'};
    const p=config();
    if(method==='adminProfile')return p?{address:p.address,port:p.port,cloud:!!p.gcp,transport:p.transport||'direct',vm:p.gcp?.vm}:{};
    if(!p||job?.state==='running')pair.stop('请先配置管理端，或等待上次办理完成。');
    if((p.transport||'direct')!==(data.transport||'direct'))pair.stop('管理通道已改变，请重新载入。');
    if(method==='adminCheck'){
      if(data.host!==p.address||Number(data.port)!==p.port)pair.stop('管理目标已改变，请重新载入。');
      try{
        if(await connect(p,null)!=='0')throw Error('sudo');
        return {ok:true,message:'SSH 主机指纹、管理员登录和 sudo 检查通过。'};
      }catch(e){return {ok:false,message:iap.reason(p,e)};}
    }
    if(method!=='adminStart')pair.stop('不支持的管理操作。');
    const pub=enroll.inspect(data.publicKey,p.address,p.port);
    if(data.host!==p.address||String(data.port)!==String(p.port)||pub.keyFingerprint!==data.fp)pair.stop('目标或公钥变化，请重新核对。');
    const ip=data.ip||'';
    if(ip&&(typeof ip!=='string'||!p.gcp||!enroll.candidate(ip)))pair.stop('请核对单个公网 IPv4。');
    const j=job={state:'running',user:pub.user,message:'请在 Windows 确认目标和指纹。'};
    (async()=>{
      try{
        if(!await approve(p,pub,ip)){j.message='已取消，没有执行。';return;}
        if(p.transport==='iap'){
          j.message='正在检查 IAP 隧道和管理权限。';
          try{if(await connect(p,null)!=='0')throw Error('sudo');}
          catch(e){j.message=iap.reason(p,e);return;}
        }
        j.message='正在通过 SSH 安装并核对账号。';
        const result=pair.receipt(await connect(p,pub),pub.user);
        if(result.receipt!=='CINDY-OK '+pub.user+' '+p.pin)throw Error('pin');
        Object.assign(j,result);j.message='SSH 账号已核实。';
        if(ip){j.message+='正在核对 GCP。';j.message='SSH 已完成。'+await firewall(p,pub.user,ip,await client());}
      }catch{j.message=j.receipt?'SSH 已完成。GCP 未核实，请检查授权、目标标签和规则后重试。':'未取得可靠回执。检查管理员 SSH、免交互 sudo 和安装记录，同一公钥可重试。';}
      finally{j.state='done';}
    })();
    return j;
  };
}
module.exports={manager,firewall,batch};