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
    p.gcp&&![p.gcp.project,p.gcp.zone,p.gcp.vm,p.gcp.rule].every(valid))pair.stop('请检查管理设置、密钥位置和服务器指纹。');
  if(active&&p.transport!=='iap'||p.transport!==undefined&&!['iap','direct'].includes(p.transport)||p.transport==='iap'&&(!p.gcp||p.port!==22))pair.stop('请检查 Google IAP 的设置。');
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
  const script=pair.fillPrompt(pub.script,'approved','approved=YES');
  if(script.includes('/dev/tty'))pair.stop('开通用的脚本不完整。');
  return script+'\n';
}
async function ssh(p,pub,script){
  const exe=path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe');
  const sdk=p.transport==='iap'?iap.sdk():null;
  const probe=!pub;
  const out=await run(exe,['-F','none','-T',...iap.proxy(p,()=>sdk),'-o','BatchMode=yes','-o','ConnectTimeout=25','-o','IdentitiesOnly=yes',
    '-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519','-o','HostKeyAlias=ds-admin',
    '-o','UserKnownHostsFile=~/.ssh/cindy-admin/known_hosts','-o','GlobalKnownHostsFile=none',
    '-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-i',path.join(dir,'..',p.identity),
    '-p',String(p.port),p.login+'@'+p.address,probe?'sudo -n /bin/bash --noprofile --norc -c "id -u"':'sudo -n /bin/bash --noprofile --norc -s'],probe?'':script,probe?40000:900000,sdk?path.dirname(sdk):undefined);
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
  if(ref.sourceRanges?.includes(cidr))return '原来的规则已经放行了这个 IP。';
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
  return '已经单独放行这个 IP：'+ip+'，规则名 '+name+'。';
}
// PowerShell 把弯引号也当成单引号，备注里的都要写两遍。
const quoted=s=>s.replace(/['‘’‚‛]/g,'$&$&');
async function confirm(p,pub,ip,note){
  const msg=['确定给“'+note+'”开通账号吗？',p.transport==='iap'?'通过 Google IAP 连接 '+p.gcp.vm:'直接连接服务器',p.address+' 端口 '+p.port,pub.user,pub.keyFingerprint,ip?'同时在防火墙放行 '+ip+'，可以连 '+p.gcp.vm+' 的 '+p.port+' 端口':'不改防火墙','请先和新电脑那边对过公钥指纹。'].join('\n');
  const code="Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('"+quoted(msg)+"','Claude 远程',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Warning,[Windows.Forms.MessageBoxDefaultButton]::Button2).ToString()";
  return await run(shell,['-NoProfile','-STA','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],'',120000)==='Yes';
}
function manager(config=profile,approve=confirm,connect=ssh,client=apiClient,book=require('./notes.cjs').notes()){
  let job;
  return async(method,data)=>{
    if(method==='adminStatus')return job||{state:'idle'};
    if(method==='adminDevices')return {devices:book.list()};
    if(method==='adminNote'){
      if(job?.state==='running')pair.stop('正在开通，请等这次结束再改备注。');
      return book.save(data);
    }
    const p=config();
    if(method==='adminProfile')return p?{address:p.address,port:p.port,cloud:!!p.gcp,transport:p.transport||'direct',vm:p.gcp?.vm}:{};
    if(!p||job?.state==='running')pair.stop('请先设置好管理电脑，或者等上一次开通做完。');
    if((p.transport||'direct')!==(data.transport||'direct'))pair.stop('连接方式有变化，请重新读取管理设置。');
    if(method==='adminCheck'){
      if(data.host!==p.address||Number(data.port)!==p.port)pair.stop('要管理的服务器有变化，请重新读取管理设置。');
      try{
        if(await connect(p,null)!=='0')throw Error('sudo');
        return {ok:true,message:'检查通过：是同一台服务器，管理员能登录，也有管理权限。'};
      }catch(e){return {ok:false,message:iap.reason(p,e)};}
    }
    if(method!=='adminStart')pair.stop('这个操作不支持。');
    const pub=enroll.inspect(data.publicKey,p.address,p.port);
    if(data.host!==p.address||String(data.port)!==String(p.port)||pub.keyFingerprint!==data.fp)pair.stop('服务器或公钥有变化，请重新检查申请。');
    const ip=data.ip||'';
    if(ip&&(typeof ip!=='string'||!p.gcp||!enroll.candidate(ip)))pair.stop('IP 地址不对，请填一个公网 IPv4 地址。');
    const note=book.check(pub.user,data.note,pub.keyFingerprint);
    // Fail locally before asking for approval or recording an attempt.
    const script=batch(pub);
    const j=job={state:'running',id:require('node:crypto').randomUUID(),user:pub.user,fp:pub.keyFingerprint,host:p.address,port:p.port,note,message:'请在弹出的 Windows 窗口里核对服务器和指纹，再确认。'};
    let marked=false;
    (async()=>{
      try{
        if(!await approve(p,pub,ip,note)){j.message='已取消，什么都没做。';return;}
        if(p.transport==='iap'){
          j.message='正在检查 Google IAP 能不能连上、有没有管理权限。';
          try{if(await connect(p,null)!=='0')throw Error('sudo');}
          catch(e){j.message=iap.reason(p,e);return;}
        }
        // 先记下来再开通。中途断了，也查得到是哪台电脑。
        try{book.put(pub.user,{note,fingerprint:pub.keyFingerprint,state:'unknown'});}
        catch{j.message='备注没能保存，所以没有开通。请检查硬盘空间和 .ssh\\cindy-admin 文件夹，再试一次。';return;}
        j.message='正在服务器上开通账号并检查。';
        const result=pair.receipt(await connect(p,pub,script),pub.user);
        if(result.receipt!=='CINDY-OK '+pub.user+' '+p.pin)throw Error('pin');
        Object.assign(j,result);j.message='账号已经开通好。';
        try{book.put(pub.user,{state:'ok',fingerprint:pub.keyFingerprint});marked=true;}catch{}
        if(ip){j.message+='正在检查 Google 云防火墙。';j.message='账号已经开通好。'+await firewall(p,pub.user,ip,await client());}
      }catch{j.message=j.receipt?'账号已经开通好，但没能确认 Google 云防火墙有没有放行。请检查 Google 云的权限、服务器标签和防火墙规则，再试一次。':'不能确定有没有开通成功。请检查管理员能不能登录服务器、运行 sudo 时会不会要密码，再看安装记录。用同一个公钥再试一次没有问题。';}
      finally{if(j.receipt&&!marked)j.message+='「已开通的电脑」里的状态没能更新。';j.state='done';}
    })();
    return j;
  };
}
module.exports={manager,firewall,batch};