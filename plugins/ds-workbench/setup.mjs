// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
import {existsSync} from 'node:fs';
import path from 'node:path';
import {remotePath,runSshOneShot} from './ssh-once.mjs';
import link from './node/runtime.cjs';
import diagnosis from './node/connection-error.cjs';
export const product='personal-ssh-files-v1';
const fail=msg=>{throw Error(msg);};
const idOK = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const privateFolder = '.cindy-ssh-files';
const isPath = p => typeof p === 'string' && /^\/[A-Za-z0-9_.+@/-]+$/.test(p) && !p.split('/').includes('..');
export function sshExe() {
  const win = process.env.SystemRoot || 'C:\\Windows';
  const prog = process.env.ProgramFiles || 'C:\\Program Files';
  return [path.join(win,'System32','OpenSSH','ssh.exe'), path.join(prog,'OpenSSH','ssh.exe'),
    path.join(prog,'OpenSSH','OpenSSH-Win64','ssh.exe')].find(existsSync)
    ?? fail('没有找到 Windows 的“OpenSSH 客户端”。请在可选功能里开启它再试，不用开 SSH 服务器。');
}

export function profile(root, host, machineId, node='node', claude='claude') {
  if (typeof host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(host)) fail('请填 SSH 设置里的名字，例如 my-ai。');
  if (!idOK(machineId)) fail('这台电脑的编号不完整，请检查以前的安装。');
  if (!(node === 'node' || isPath(node)) || !(claude === 'claude' || isPath(claude)))
    fail('两个程序的位置要写完整，以 / 开头，不能有波浪号、空格或别的参数。');
  const remoteRoot = '~/' + privateFolder + '/' + machineId;
  return {
    sshHost:host, sshRoutes:[{kind:'direct',host,extraArgs:link.transportArgs(root,host)}], sshMux:false, sshPath:sshExe(),
    startupTimeoutMs:45000, remoteNode:node, remoteClaude:claude, remoteRoot, remoteWorkspaceRoot:remoteRoot+'/work',
    stateDir:path.join(root,'state'), machineId, allowedWorkspaceTools:[],
    enableTerminal:false, allowVpsBash:false, allowUnsafeChatTerminal:false
  };
}

async function remote(config, command, run) {
  const result = await run(config,command,{timeout:30000,maxOutputBytes:32768});
  if (result.code===255 || result.code==null || result.signal) {
    throw diagnosis.fault(diagnosis.classify(result));
  }
  return result;
}
const required=['--safe-mode','--restricted','--strict-mcp-config','--tools','--disallowedTools','--no-session-persistence','--permission-mode','--no-chrome','--output-format','--max-turns'];
// Some releases hide --max-turns in help. --version alone also succeeds with
// unknown switches, so require the option's own parser to reject a non-number.
// Both checks stop in argument parsing without a prompt or a model request.
export function advisoryProbe(executable) {
  return [
    'C='+remotePath(executable),
    'export NO_COLOR=1 LC_ALL=C',
    'H=$("$C" --help) || exit 46',
    'for k in '+required.join(' ')+'; do',
    '  case "$H" in *" $k "*|*" $k,"*) continue;; esac',
    '  if [ "$k" = --max-turns ]; then',
    '    diagnostic=$("$C" --max-turns cindy-check --version 2>&1); status=$?',
    '    if [ "$status" = 1 ]; then',
    '      case "$diagnostic" in',
    '        *"option \'--max-turns <turns>\' argument \'cindy-check\' is invalid"*)',
    '          "$C" --max-turns 1 --version >/dev/null 2>&1 && continue;;',
    '      esac',
    '    fi',
    '  fi',
    '  printf "%s" "$k"; exit 46',
    'done',
    'printf ok'
  ].join('\n');
}
export async function preflight(config, run=runSshOneShot) {
  const detect = 'test "$(id -u)" -ne 0 || exit 41\n' +
    'test "$(uname -s)" = Linux && command -v bash >/dev/null && command -v base64 >/dev/null || exit 42\n' +
    'N=$(command -v ' + remotePath(config.remoteNode) + ') || exit 43\n' +
    'C=$(command -v ' + remotePath(config.remoteClaude) + ') || ' +
    (config.remoteClaude==='claude'?'C="$HOME/.local/bin/claude"':'exit 44') + '\n' +
    'test -x "$N" && "$N" -e \'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)\' || exit 43\n' +
    'test -x "$C" || exit 44\nprintf "%s\\n%s\\n" "$N" "$C"';
  const probe=await remote(config,detect,run);
  if(probe.code!==0) fail(({41:'请用服务器上的普通账号，不能用 root。',42:'服务器要用 Linux 系统，并装有 Bash 和 base64。',
    43:'服务器上要有 Node.js 22 或更高版本。装在别处的话，运行 init 时写上 node 和 claude 的完整位置。',44:'服务器上没有找到 Claude Code。请先装好，再写上 node 和 claude 的完整位置。'})[probe.code] ?? '服务器上需要的软件（依赖）检查没有通过。');
  const parts=probe.stdout.trim().split(/\r?\n/);
  if(parts.length!==2 || !parts.every(isPath)) fail('SSH 收到的内容不对。请检查服务器登录时有没有显示欢迎语，以及程序的位置对不对。');
  const resolved={...config,remoteNode:parts[0],remoteClaude:parts[1]};
  // Only the login status and type cross SSH for this check, never the account profile.
  const filter='let s="";process.stdin.setEncoding("utf8").on("data",d=>s+=d).on("end",()=>{try{const a=JSON.parse(s);'+
    'console.log(JSON.stringify({loggedIn:a.loggedIn===true,authMethod:a.authMethod==="claude.ai"?"claude.ai":"other"}))}catch{process.exitCode=1}})';
  const status=await remote(resolved,'account=$('+remotePath(resolved.remoteClaude)+' auth status) || exit 45\n'+
    'printf "%s" "$account" | '+remotePath(resolved.remoteNode)+' -e '+remotePath(filter),run);
  let account;
  try { account=JSON.parse(status.stdout); } catch {}
  if(status.code===45 || (status.code===0 && account?.loggedIn===false))
    throw Object.assign(new Error('请用你在服务器上的账号登录 Claude，命令是 claude auth login。'),{code:'LOGIN_REQUIRED'});
  if(status.code!==0 || account?.loggedIn!==true) fail('没法确认 Claude 有没有登录。请检查服务器上的 Claude Code 版本。');
  if(account.authMethod !== 'claude.ai') fail('没法确认用的是你自己的 Claude 订阅。请在服务器上用 claude auth status 和 /status 检查，看看是不是用了别的付费方式。');
  const caps=await remote(resolved,advisoryProbe(resolved.remoteClaude),run);
  if(caps.code!==0||caps.stdout.trim()!=='ok'){
    const option=required.includes(caps.stdout.trim())?' '+caps.stdout.trim():'';
    throw Object.assign(Error('没法确认 Claude Code 能不能限制成只用文字回答'+option+'。连接先留着，请检查服务器上的 Claude Code 版本，再重新检查。'),{code:'ADVISER_MODE'});
  }
  return resolved;
}
