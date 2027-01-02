// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
'use strict';
const os=require('node:os');
const fs=require('node:fs');
const path=require('node:path');
const pairing=require('./pairing.cjs');
const desktop=require('./desktop.cjs');
const diagnosis=require('./connection-error.cjs');

const messages={
  56:'没法确认服务器上的 Claude 是不是只会用文字回答。现在的连接先留着，按弹出窗口里的提示检查服务器上的 Claude Code。',
  21:'还没有连好。请检查公钥和回执，再从这一步接着做。',
  22:'密钥还没解锁。请在 Windows 弹出的窗口里点允许，再由你本人输入密钥密码。',
  23:'还没登录 Claude。请接着做，由账号本人在官方的 Claude Code 窗口里登录。',
  24:'这台服务器和以前记录的不一样，可能有风险。请先别连，找管理员核对，不能跳过这一步。',
  25:'连不上服务器。请检查地址、端口和公钥，以及服务器上有没有你的账号。',
  26:'已经有一个窗口在操作。做完后请点「刷新」。',
  27:'请检查有没有装好 Node.js（24 或更高版本）和 OpenSSH。',
  28:'检查没有通过。请看弹出窗口里的提示，再接着做这一步。',
  29:'操作窗口打不开。请检查 PowerShell 能不能用，或者照插件主页的说明用命令安装。'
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
function createGuide({home=os.userInfo().homedir,system=desktop}={}) {
  let task=null,last=null,requirements;
  const tools=()=>requirements??(requirements=system.requirements());
  const isBusy=()=>task|| (running(home)?'resume':null);
  function state(recheck=false){
    if(recheck)requirements=null;
    const busy=isBusy();
    if(busy)return {busy,ready:false};
    const {need,winget}=tools();
    let data;
    try {data=pairing.visible(pairing.inspect(home));}
    catch(e){return {stage:'blocked',ready:false,reason:e instanceof pairing.Notice?e.message:'连接记录不完整。原来的文件不要删，请重新装好完整的插件再检查。'};}

    return {...data,need:need||null,winget:!!winget,last};
  }
  function begin(action,p){
    if(isBusy())pairing.stop('操作窗口已经打开了，不用再点。');
    requirements=null;
    const env=tools();
    if(action==='node-install' && (!env.winget||env.need!=='node'))pairing.stop('这台电脑不能自动安装，或者已经装好了。请点「刷新」。');
    if(action!=='node-install'&&env.need)pairing.stop('请先把需要的软件装好。');
    const plan=action==='node-install'?{action}:pairing.operation(pairing.inspect(home),action,p);
    task=action;last=null;
    Promise.resolve().then(()=>system.launch(plan,env)).catch(()=>29).then(code=>{
      const aborted=code===-1073741510||code===3221225786||code===-1;
      const reason=aborted?'操作窗口已关闭，做完的步骤都还在。':action==='node-install'?'自动安装没有完成。请自己安装 Node.js 24 或更高版本，再点「刷新」。':diagnosis.describe(code)||messages[code]||messages[29];
      last={action,ok:code===0,reason:code===0?'':reason};
      task=null;requirements=null;
    });
    return {busy:action};
  }
  return async function dispatch(method,p={}) {
    if(method==='view')return state(p.recheck===true);
    if(method==='inspectInvite')return pairing.invitation(p.invite);
    if(method==='provision')return pairing.provision(p.publicKey);
    if(method==='inspectReply') {
      const view=pairing.inspect(home);
      if(view.stage!=='reply')pairing.stop('连接有变化，请刷新。');
      const {serverFingerprint}=pairing.receipt(p.receipt,view.user);
      return {serverFingerprint,user:view.user};
    }
    if(['pair','finish','node-install'].includes(method))return begin(method,p);
    throw new pairing.Notice('这个操作不支持。');
  };
}
module.exports={createGuide,running};
