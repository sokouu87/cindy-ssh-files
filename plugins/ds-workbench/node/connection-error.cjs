'use strict';
// Only these fixed labels reach the panel. Never forward ssh stderr, terminal prompts or login data.
const messages = {
  30:'SSH 未接通，连接服务器超时。请核对当前网络出口、端口和管理员放行的地址。',
  31:'TCP 已连上，但没有收到 SSH 协议应答，握手超时。请核对当前网络的代理或分流和服务器放行的来源。',
  32:'SSH 连接在身份验证前中断或被重置。请核对网络、代理分流和服务器记录。',
  33:'服务器拒绝连接。请核对目标地址、SSH 端口和服务状态。',
  34:'服务器身份与回执不匹配，或本机无法核实主机指纹。已停止，请勿删除记录或跳过验证。',
  35:'本机 OpenSSH 无法使用密钥或主机记录。请用生成密钥的普通 Windows 账号检查文件路径和权限。',
  36:'SSH 已收到服务器应答，但密钥协商未完成。请核对 Windows OpenSSH 版本和管理员提供的主机密钥类型。',
  37:'服务器未接受本人公钥，或密钥代理未能签名。请核对这台电脑的公钥指纹，勿发送密钥口令。',
  38:'本机 OpenSSH 客户端或配置不兼容。请检查 Windows 的 OpenSSH 客户端和安装路径。',
  39:'SSH 未接通，网络不可达或域名无法解析。请检查地址和当前网络。',
  40:'SSH 未接通。没有收到可识别的连接结果。请把本行诊断编号和发生时间告诉管理员。',
  41:'SSH 已认证，但远端检查命令执行失败。请管理员核对普通用户主目录和登录环境。',
  42:'SSH 已连接并核对主机，但个人账号验证没有完成。请核对个人公钥和密钥代理状态。',
  43:'SSH 操作超过等待时间。请核对网络和服务器状态后重试。',
  44:'TCP 连接在收到 SSH 协议应答前断开。请检查这个网络到服务器的 SSH 路径和代理分流。'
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
  if(msg.startsWith('Another operation holds the lock'))return '另一个向导正在运行，请关闭旧窗口后重试。';
  if(msg.startsWith('Command failed:'))return '安装命令未完成。请检查本机运行环境和安装目录。';
  if(/^(?:[\u4e00-\u9fff]|SSH |OpenSSH |Windows |Node\.js |Claude Code )/.test(msg))return msg.slice(0,208);
  return ({EACCES:'本机拒绝访问文件，请用原 Windows 账号检查权限。',EPERM:'本机操作被拒绝。请检查文件权限及占用情况。',ENOENT:'找不到所需程序或文件。请检查本机环境和解压目录。',ENOSPC:'本机磁盘空间不足。'})[e?.code]||'当前步骤没有完成，请提供最后一条进度提示。保留原来的密钥和回执。';
}
module.exports={classify,describe,explain,fault};
