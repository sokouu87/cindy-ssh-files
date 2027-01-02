'use strict';
// Only these fixed labels reach the panel. Never forward ssh stderr, terminal prompts or login data.
const messages = {
  30:'连不上服务器，等太久没有回应。请检查网络和端口，并请管理员确认有没有放行你的 IP。',
  31:'找到了服务器，但它一直没有回应。多半是代理挡住了，或者服务器没放行你的 IP，请检查这两处。',
  32:'还没登录，连接就断了。请检查网络和代理设置，也可以请管理员看一下服务器记录。',
  33:'服务器拒绝连接。请检查地址和端口对不对，服务器上的 SSH 有没有开。',
  34:'这台服务器和回执里写的对不上，或者没法确认是不是同一台，可能有风险，已经停下。请找管理员核对，不要删除记录，也不要跳过检查。',
  35:'这台电脑打不开密钥或服务器记录文件。请换回当初生成密钥的那个 Windows 账号，再检查文件还在不在、有没有权限打开。',
  36:'服务器有回应，但两边的加密方式谈不拢。请更新 Windows 的 OpenSSH，并请管理员检查服务器的密钥类型。',
  37:'服务器不认这台电脑的公钥，或者密钥没有解锁。请和管理员对一下公钥指纹，不要把密钥密码发给任何人。',
  38:'这台电脑的 OpenSSH 或它的设置有问题。请检查 Windows 的“OpenSSH 客户端”有没有装好。',
  39:'连不上服务器，网络不通，或者找不到这个地址。请检查地址有没有写错、网络是不是正常。',
  40:'连不上服务器，原因不明。请把这一行开头的编号和现在的时间告诉管理员。',
  41:'已经登录服务器，但检查没有做成。请管理员检查你在服务器上的账号设置。',
  42:'服务器没有认错，但你的账号没能登录。请检查公钥对不对，密钥有没有解锁。',
  43:'等太久没有结果。请检查网络和服务器，再试一次。',
  44:'刚连上服务器就断了。多半是网络或代理的问题，可以让这台服务器不走代理再试。'
};
function describe(code) {
  return Object.hasOwn(messages,code)?'[SSH-'+code+'] '+messages[code]:'';
}
function fault(code) {return Object.assign(new Error(describe(code)),{sshExit:code});}
function classify({stderr='',category,code}={}){
  const s=String(stderr).toLowerCase();
  if(category==='host-key-failed'||/host key verification failed|remote host identification has changed|no .* host key is known|offending .* key in/.test(s))return 34;
  if(/bad permissions|unprotected private key|bad owner or permissions|identity file .* not accessible|load key .*: (invalid format|permission denied|error in libcrypto)|cannot open user key|could not open user .*known.hosts/.test(s))return 35;
  if(/bad configuration option|bad owner for configuration|unknown option|unsupported option|invalid format for host|could not open user config file|no such file or directory.*ssh\.exe|invalid command-line|illegal option/.test(s))return 38;
  if(category==='connection-refused'||/connection refused|积极拒绝/.test(s))return 33;
  if(['dns-failed','network-unreachable','proxy-error'].includes(category)||/no route to host|network is unreachable|could not resolve hostname|network unreachable/.test(s))return 39;
  if(category==='auth-failed'||/permission denied \(publickey|sign_and_send_pubkey|agent refused operation/.test(s))return 37;
  const tcp=s.includes('connection established.'), version=s.includes('remote protocol version');
  const delayed=category==='connection-timeout'||/timed out|timeout|超时/.test(s);
  if(/authenticated to |authentication succeeded/.test(s))return 41;
  if(/is known and matches the|authentications that can continue/.test(s))return 42;
  if(!version && (s.includes('banner exchange')||tcp) && delayed)return 31;
  if(!version && (tcp||s.includes('banner exchange'))&&/connection (closed|reset|aborted)|broken pipe|unexpected eof/.test(s))return 44;
  if(/no matching (host key|key exchange|cipher|mac)|unable to negotiate|protocol mismatch/.test(s))return 36;
  if(/connection (reset|aborted|closed)|kex_exchange_identification|broken pipe|closed by remote/.test(s))return 32;
  if(version)return 36;
  if(delayed)return 30;
  if(category==='remote-command-failed'||(code>0&&code!==255))return 41;
  return 40;
}
function explain(e) {
  if(describe(e?.sshExit))return describe(e.sshExit);
  if(e?.name==='AbortError')return describe(43);
  const msg=String(e?.message||'').split(/\r?\n/)[0];
  if(msg.startsWith('Another operation holds the lock'))return '之前打开的窗口还没关，请先关掉再试。';
  if(msg.startsWith('Command failed:'))return '安装没有完成。请检查需要的软件有没有装好，安装文件夹还在不在。';
  if(/^(?:[\u4e00-\u9fff]|SSH |OpenSSH |Windows |Node\.js |Claude Code )/.test(msg))return msg.slice(0,208);
  return ({EACCES:'没有权限打开文件。请换回原来的 Windows 账号再试。',EPERM:'Windows 不让这样操作。请检查文件是不是正被别的程序使用，或者没有权限。',ENOENT:'找不到需要的程序或文件。请检查软件有没有装好、文件有没有解压完整。',ENOSPC:'硬盘空间不够了。'})[e?.code]||'这一步没有完成。请把窗口里最后一行提示告诉管理员。原来的密钥和回执不要删。';
}
module.exports={classify,describe,explain,fault};
