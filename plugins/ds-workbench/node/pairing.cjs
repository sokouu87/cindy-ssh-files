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
    || Number(port)<1 || Number(port)>65535) stop('请填写有效的 IP 或域名和 1 到 65535 的 SSH 端口。');
  return { address:host, port:Number(port) };
}
function invitation(value) {
  const fields=line(value).split(/[ \t]+/);
  if(fields.length!==3 || fields[0]!=='CINDY-INVITE')stop('需要 CINDY-INVITE 开头的邀请，也可以手动填写地址。');
  return address(fields[1],fields[2]);
}
const fingerprint = blob => 'SHA256:'+createHash('sha256').update(Buffer.from(blob,'base64')).digest('base64').replace(/=+$/,'');
function publicLine(value) {
  const p=line(value).split(/[ \t]+/);
  if (p.length!==3 || p[0]!=='ssh-ed25519' || !link.validBlob(p[1]) || !/^cindy-[a-f0-9]{8}$/.test(p[2]))
    stop('只接受 SSH 向导生成的 ssh-ed25519 公钥整行。');
  return { publicKey:p.join(' '), user:p[2], keyFingerprint:fingerprint(p[1]) };
}
function receipt(value,expected) {
  const p=line(value).split(/[ \t]+/);
  if(p.length!==3 || p[0]!=='CINDY-OK' || !/^cindy-[a-f0-9]{8}$/.test(p[1]) || !link.validBlob(p[2]))
    stop('只接受管理员给的 CINDY-OK 整行。Claude 登录码请在官方窗口输入。');
  if (!expected || p[1]!==expected)stop('这条回执的 Linux 用户与本机申请不匹配，请找管理员核对。');
  return {receipt:p.join(' '), serverFingerprint:fingerprint(p[2])};
}
function provision(value) {
  const pub=publicLine(value);
  // The administrator always runs the template from their own local package.
  const template=fs.readFileSync(path.join(__dirname,'../Server.txt'),'utf8').replaceAll('\r\n','\n');
  const marker="printf '\\n请粘贴朋友电脑显示的整行 ssh-ed25519 公钥，按回车。\\n' >/dev/tty\nIFS= read -r line </dev/tty || die '需要可交互的管理员终端。'";
  const parts=template.split(marker);
  if (parts.length!==2 || !template.includes('[[ "$approved" == YES ]]'))stop('管理员模板不完整，请使用原版安装包。');
  const start=parts[0].indexOf("bash --noprofile --norc <<'CINDY_ADMIN_SCRIPT'");
  if(start<0)stop('找不到服务器脚本的入口，已停止。');
  const header='# Cindy Personal SSH • '+pub.user+' • '+pub.keyFingerprint+'\n# 已填入个人公钥。仅为可信用户开通普通 Linux 账号，确认前请另行核对指纹。\n';
  return {...pub, script:header+parts[0].slice(start)+"line='"+pub.publicKey+"'"+parts[1]};
}
function stat(file,dir=false) {
  let s;
  try {s=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return false;throw e;}
  if (s.isSymbolicLink() || (dir ? !s.isDirectory() : (!s.isFile()||s.nlink!==1||s.size<1||s.size>8192)))
    stop('发现链接或异常的配对文件，已停止。请先检查原有配置。');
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
    if (owner.product!=='personal-ssh-files-v1' || owner.host!==link.alias) stop('已配置其他连接，向导不会接管。请检查原配对。');
  } else if(rootExists && fs.readdirSync(root).length)stop('本机桥目录已有其他文件，向导不会覆盖。');
  const hasDir=stat(path.join(home,'.ssh'),true) && stat(dir,true);
  let stage='start';
  if(!hasDir || !stat(at('link.json'))) {
    if(hasOwner || (hasDir && fs.readdirSync(dir).length))stop('配对记录不完整，请先核对原来的安装。');
    return {stage,ready:false};
  }
  const info=link.checkLink(JSON.parse(fs.readFileSync(at('link.json'),'utf8')));
  const view={...address(info.address,info.port),user:info.user,ready:false};
  const key=stat(at('id_ed25519')),pub=stat(at('id_ed25519.pub')),pinned=stat(at('known_hosts'));
  if(key!==pub || (!key&&pinned) || (hasOwner&&!pinned))stop('配对文件不完整，已停止。原有密钥不会被覆盖。');
  if(!key)return {...view,stage:'key'};
  const row=publicLine(fs.readFileSync(at('id_ed25519.pub'),'utf8'));
  if(row.user!==info.user)stop('本机公钥与申请账号不一致，请核对原来的安装。');
  Object.assign(view,row);
  if(!pinned)return {...view,stage:'reply'};
  const parts=fs.readFileSync(at('known_hosts'),'utf8').trim().split(' ');
  if(parts.length!==3 || parts[0]!=='pin-'+info.user || parts[1]!=='ssh-ed25519'||!link.validBlob(parts[2]))
    stop('已有的服务器身份记录有误，已停止。请先核对。');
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
    if(input.expected!==checked.serverFingerprint)stop('服务器指纹与刚才的预览不符，请重新核对。');
    const renew=input.renewLogin===true&&state.stage!=='reply';
    return {action,address:state.address,port:state.port,user:state.user,publicKey:state.publicKey,receipt:checked.receipt,...(renew?{renewLogin:true}:{})};
  }
  stop('这一步已经变化，请刷新向导后继续。');
}
module.exports={Notice,stop,invitation,publicLine,receipt,provision,inspect,visible,operation,stat};
