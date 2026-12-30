'use strict';
const os=require('node:os');
const fs=require('node:fs');
const path=require('node:path');
const pairing=require('./pairing.cjs');
const desktop=require('./desktop.cjs');
const diagnosis=require('./connection-error.cjs');
const {getRuntime}=require('./runtime.cjs');
const messages={
  21:'没有完成配对。请检查个人公钥和回执，再从当前步骤继续。',
  22:'密钥未解锁。请让本人在 Windows 提示中允许使用密钥代理并输入口令。',
  23:'登录未完成。请继续连接，由账号本人在官方 Claude Code 窗口操作。',
  24:'SSH 主机身份不符。请停止连接并让管理员核对，不能跳过验证。',
  25:'SSH 连接失败。请核对地址、端口、公钥和服务器上的用户。',
  26:'另一份向导正在运行。完成后请刷新。',
  27:'请检查本机 Node.js 24+、npm 和系统 .NET Framework。',
  50:'[LOCAL-2A] 请确认临时目录和插件完整。若终端标注 SDK，请检查 npm 官方源或按说明补齐 SDK。',
  51:'[LOCAL-2B] 启动器编译或自检失败。请核对 Windows .NET Framework 4 和应用运行权限。',
  52:'[LOCAL-2C] 搜索组件安装或自检失败。请核对 Node.js 24+ x64、npm 和应用运行权限。',
  53:'[LOCAL-2D] ACP 依赖离线安装失败。请检查可用空间、Node.js 和 npm。',
  54:'[LOCAL-2E] 版本目录或启动器自检失败。请检查文件占用和应用运行权限。',
  28:'检查未通过。请查看本机窗口里的提示，再继续当前步骤。',
  55:'[LOCAL-2A-SDK] 无法取得已校验的 Claude Agent SDK。请检查 npm 官方源，或按仓库说明把指定的 SDK 放入下载目录后重试。',
  29:'Windows 未能启动本机窗口。请检查 PowerShell，或参考仓库的命令行安装说明。'
};
function running(home) {
  const dir=path.join(home,'.cindy-ssh-files-setup.lock');
  try {
    if(!pairing.stat(dir,true)||!pairing.stat(path.join(dir,'owner.json')))return false;
    const {pid}=JSON.parse(fs.readFileSync(path.join(dir,'owner.json'),'utf8'));
    if(!Number.isSafeInteger(pid)||pid<1)return false;
    process.kill(pid,0);
    return true;
  }catch(e){return e.code==='EPERM';}
}
function sampleFolder(home){
  try {
    const pointer=path.join(home,'.cindy-ssh-files','state','wizard-sample.txt');
    if(!pairing.stat(pointer))return;
    const name=fs.readFileSync(pointer,'utf8').trim();
    if(!/^Cindy-SSH-Test-[a-zA-Z0-9]{6}$/.test(name))return;
    const dir=path.join(home,name);
    if(pairing.stat(dir,true)&&pairing.stat(path.join(dir,'probe.txt')))return dir;
  }catch{}
}
function createGuide({home=os.userInfo().homedir,system=desktop}={}) {
  let task=null,last=null,requirements,temporarySample,selection;
  async function folders(method,p) {
    if(isBusy()||!pairing.inspect(home).ready)pairing.stop('请先完成个人接入。');
    const {folderStore,FolderNotice}=await import('../bridge/src/core/folder-access.mjs');
    const store=folderStore(path.join(home,'.cindy-ssh-files','state'),home);
    try{
      if(method==='folderList')return store.list();
      if(method==='folderChosen'){
        selection=null;
        const checked=store.inspect(p.path),v=store.list();
        const ticket=require('node:crypto').randomUUID();
        selection={ticket,checked,revision:v.revision,expires:Date.now()+180000};
        return {ticket,path:checked.path};
      }
      if(method==='folderConfirm'){
        const item=selection;
        selection=null;
        if(!item||p.ticket!==item.ticket||Date.now()>item.expires)pairing.stop('选择已过期，请重新选择文件夹。');
        return store.grant(item.revision,item.checked,p.mode);
      }
      if(method==='folderChange'){
        selection=null;
        return store.change(p.revision,p.id,p.mode);
      }
    }catch(e){
      if(e instanceof pairing.Notice)throw e;
      pairing.stop(e instanceof FolderNotice?e.message:'文件夹不可用或授权记录无法保存，请重新检测。');
    }
    pairing.stop('不支持此操作。');
  }
  const tools=()=>requirements??(requirements=system.requirements());
  const isBusy=()=>task|| (running(home)?'resume':null);
  function state(recheck=false){
    if(recheck)requirements=null;
    const busy=isBusy();
    if(busy)return {busy,ready:false};
    const {need,winget}=tools();
    let data;
    try {data=pairing.visible(pairing.inspect(home));}
    catch(e){return {stage:'blocked',ready:false,reason:e instanceof pairing.Notice?e.message:'本机配对或文件桥不完整。请保留原文件，用完整包运行检查。'};}
    if(data.ready)data.sample=temporarySample||sampleFolder(home);
    return {...data,need:need||null,winget:!!winget,last};
  }
  function begin(action,p){
    if(isBusy())pairing.stop('本机窗口正在运行，请不要重复点击。');
    requirements=null;
    const env=tools();
    if(action==='node-install' && (!env.winget||env.need!=='node'))pairing.stop('此电脑无法用 WinGet 安装，或已经安装。请重新检测。');
    if(action!=='node-install'&&env.need)pairing.stop('请先完成 Windows 环境检查。');
    const plan=action==='node-install'?{action}:pairing.operation(pairing.inspect(home),action,p);
    task=action;last=null;
    Promise.resolve().then(()=>system.launch(plan,env)).catch(()=>29).then(code=>{
      const aborted=code===-1073741510||code===3221225786||code===-1;
      const reason=aborted?'本机窗口已关闭，已完成的步骤会保留。':action==='node-install'?'WinGet 未完成。请手动安装 Node.js 24 或更高版本，再重新检测。':diagnosis.describe(code)||messages[code]||messages[29];
      last={action,ok:code===0,reason:code===0?'':reason};
      task=null;requirements=null;
    });
    return {busy:action};
  }
  return async function dispatch(method,p={}) {
    if(method==='status') {
      try {getRuntime(path.join(home,'.cindy-ssh-files'));return {ready:true};}
      catch{return {ready:false};}
    }
    if(['folderList','folderChosen','folderConfirm','folderChange'].includes(method))return folders(method,p||{});
    if(method==='view')return state(p.recheck===true);
    if(method==='inspectInvite')return pairing.invitation(p.invite);
    if(method==='provision')return pairing.provision(p.publicKey);
    if(method==='inspectReply') {
      const view=pairing.inspect(home);
      if(view.stage!=='reply')pairing.stop('配对状态已变化，请刷新。');
      const {serverFingerprint}=pairing.receipt(p.receipt,view.user);
      return {serverFingerprint,user:view.user};
    }
    if(['pair','finish','node-install'].includes(method))return begin(method,p);
    if(method==='sample') {
      if(isBusy()||!pairing.inspect(home).ready)pairing.stop('请先完成接入。');
      const dir=fs.mkdtempSync(path.join(home,'Cindy-SSH-Test-'));
      const token=require('node:crypto').randomBytes(7).toString('hex');
      fs.writeFileSync(path.join(dir,'probe.txt'),'check='+token+'\r\nstate=ready\r\n',{flag:'wx'});
      try {fs.writeFileSync(path.join(home,'.cindy-ssh-files','state','wizard-sample.txt'),path.basename(dir),{flag:'wx',mode:0o600});}catch{}
      temporarySample=dir;
      return state();
    }
    throw new pairing.Notice('此操作不受支持。');
  };
}
module.exports={createGuide,running,sampleFolder};
