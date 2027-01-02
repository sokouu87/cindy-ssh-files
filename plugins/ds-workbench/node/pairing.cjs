// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
'use strict';
// All accepted messages consist of public material only. Never accept shell options or login codes.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const link = require('./runtime.cjs');

class Notice extends Error {}
const stop = message => { throw new Notice(message); };
const line = value => {
  if (typeof value !== 'string' || value.length > 512 || /[\r\n\0]/.test(value.trim())) stop('请只粘贴一整行。');
  return value.trim();
};
function address(host, port) {
  if (typeof host!=='string' || !link.validAddress(host) || !/^[0-9]{1,5}$/.test(String(port))
    || Number(port)<1 || Number(port)>65535) stop('地址或端口不对。地址填 IP 或域名，端口填 1 到 65535 的数字。');
  return { address:host, port:Number(port) };
}
function invitation(value) {
  const fields=line(value).split(/[ \t]+/);
  if(fields.length!==3 || fields[0]!=='CINDY-INVITE')stop('邀请码不对，要以 CINDY-INVITE 开头，后面是服务器地址和端口。');
  return address(fields[1],fields[2]);
}
const fingerprint = blob => 'SHA256:'+createHash('sha256').update(Buffer.from(blob,'base64')).digest('base64').replace(/=+$/,'');
function publicLine(value) {
  const p=line(value).split(/[ \t]+/);
  if (p.length!==3 || p[0]!=='ssh-ed25519' || !link.validBlob(p[1]) || !/^cindy-[a-f0-9]{8}$/.test(p[2]))
    stop('公钥不对。请粘贴新电脑上显示的整行公钥，以 ssh-ed25519 开头。');
  return { publicKey:p.join(' '), user:p[2], keyFingerprint:fingerprint(p[1]) };
}
function receipt(value,expected) {
  const p=line(value).split(/[ \t]+/);
  if(p.length!==3 || p[0]!=='CINDY-OK' || !/^cindy-[a-f0-9]{8}$/.test(p[1]) || !link.validBlob(p[2]))
    stop('内容不对。请粘贴管理员发来的、以 CINDY-OK 开头的整行。Claude 登录码不要填在这里，到官方窗口里输入。');
  if (!expected || p[1]!==expected)stop('这条回执不是给这台电脑的，请找管理员核对。');
  return {receipt:p.join(' '), serverFingerprint:fingerprint(p[2])};
}
// The prompts are translatable. Only replace a unique marked input block from our local template.
function fillPrompt(script,field,replacement){
  const lines=script.split('\n'),mark='# CINDY_PROMPT '+field,i=lines.indexOf(mark);
  if(i<0||i!==lines.lastIndexOf(mark)||!lines[i+1]?.startsWith("printf '")||
     !lines[i+1].endsWith("' >/dev/tty")||!lines[i+2]?.startsWith('IFS= read -r '+field+' </dev/tty || die ')||
     field==='approved'&&!lines[i+3]?.startsWith('[[ "$approved" == YES ]] || die '))
    stop('开通用的脚本对不上，请重新安装原版插件。');
  lines.splice(i,3,replacement);
  return lines.join('\n');
}
function provision(value) {
  const pub=publicLine(value);
  // The administrator always runs the template from their own local package.
  const template=fs.readFileSync(path.join(__dirname,'../Server.txt'),'utf8').replaceAll('\r\n','\n');
  const start=template.indexOf("bash --noprofile --norc <<'CINDY_ADMIN_SCRIPT'");
  if(start<0||!template.includes('[[ "$approved" == YES ]]'))stop('开通用的脚本不完整，请重新安装原版插件。');
  const header='# Cindy Personal SSH • '+pub.user+' • '+pub.keyFingerprint+'\n# 新电脑的公钥已经填好。这会开通一个普通账号，只给信得过的人用。确认前先和对方对一遍指纹。\n';
  return {...pub,script:header+fillPrompt(template.slice(start),'line',"line='"+pub.publicKey+"'")};
}
function stat(file,dir=false) {
  let s;
  try {s=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return false;throw e;}
  if (s.isSymbolicLink() || (dir ? !s.isDirectory() : (!s.isFile()||s.nlink!==1||s.size<1||s.size>8192)))
    stop('配对文件有异常，已经停下。请先检查原来的设置。');
  return true;
}
function inspect(home) {
  const root=path.join(home,'.cindy-ssh-files'),dir=link.linkHome(home);
  const at=name=>path.join(dir,name);
  const rootExists=stat(root,true);
  if(rootExists)stat(path.join(root,'active.json'));
  const hasOwner=rootExists && stat(path.join(root,'owner.json'));
  if (hasOwner) {
    const owner=JSON.parse(fs.readFileSync(path.join(root,'owner.json'),'utf8'));
    if (owner.product!=='personal-ssh-files-v1' || owner.host!==link.alias) stop('这台电脑已经和另一台服务器配对，不会替你改掉。请先检查原来的连接。');
  } else if(rootExists && fs.readdirSync(root).length)stop('安装文件夹里已经有别的文件，不会覆盖它们。');
  const hasDir=stat(path.join(home,'.ssh'),true) && stat(dir,true);
  let stage='start';
  if(!hasDir || !stat(at('link.json'))) {
    if(hasOwner || (hasDir && fs.readdirSync(dir).length))stop('配对记录不完整，请先检查以前的安装。');
    return {stage,ready:false};
  }
  const info=link.checkLink(JSON.parse(fs.readFileSync(at('link.json'),'utf8')));
  const view={...address(info.address,info.port),user:info.user,ready:false};
  const key=stat(at('id_ed25519')),pub=stat(at('id_ed25519.pub')),pinned=stat(at('known_hosts'));
  if(key!==pub || (!key&&pinned) || (hasOwner&&!pinned))stop('连接文件不完整，已经停下。原来的密钥没有动。');
  if(!key)return {...view,stage:'key'};
  const row=publicLine(fs.readFileSync(at('id_ed25519.pub'),'utf8'));
  if(row.user!==info.user)stop('这台电脑的公钥和申请时的不一样，请检查以前的安装。');
  Object.assign(view,row);
  if(!pinned)return {...view,stage:'reply'};
  const parts=fs.readFileSync(at('known_hosts'),'utf8').trim().split(' ');
  if(parts.length!==3 || parts[0]!=='pin-'+info.user || parts[1]!=='ssh-ed25519'||!link.validBlob(parts[2]))
    stop('以前记录的服务器身份有错，已经停下。请先找管理员核对。');
  Object.assign(view,receipt('CINDY-OK '+info.user+' '+parts[2],info.user));
  const expected=deviceId(view);
  const marker=path.join(dir,'ds-advisory-v1.json');
  const ready=stat(marker)&&JSON.parse(fs.readFileSync(marker,'utf8')).id===expected;
  return {...view,deviceId:expected,stage:ready?'ready':'login',ready};
}
function deviceId(view){
  return createHash('sha256').update(JSON.stringify([view.address,view.port,view.user,view.keyFingerprint,view.serverFingerprint])).digest('hex');
}
function visible(state) {
  const {receipt:omit,...view}=state;
  if(view.stage!=='reply')delete view.publicKey;
  return view;
}
function operation(state,action,input={}) {
  if(action==='pair' && state.stage==='start')return {action,...invitation(input.invite)};
  if(action==='pair' && state.stage==='key')return {action,address:state.address,port:state.port,user:state.user};
  if(action==='finish' && ['reply','login','ready'].includes(state.stage)){
    const checked=receipt(state.receipt||input.receipt,state.user);
    if(input.expected!==checked.serverFingerprint)stop('服务器指纹和刚才看到的不一样。请重新核对，对不上就不要继续。');
    const renew=input.renewLogin===true&&state.stage!=='reply';
    return {action,address:state.address,port:state.port,user:state.user,publicKey:state.publicKey,receipt:checked.receipt,...(renew?{renewLogin:true}:{})};
  }
  stop('步骤有变化，请刷新后接着做。');
}
module.exports={Notice,stop,invitation,publicLine,receipt,provision,fillPrompt,inspect,visible,operation,stat};
