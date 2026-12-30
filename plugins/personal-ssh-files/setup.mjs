// Personal SSH Files 1.3.0 | Windows x64 | LGPL-3.0-only. Run with Node.js 24+.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { deployRemote } from './bridge/src/cli/manage.mjs';
import { installBundle as installLocal } from './offline-local.mjs';
import { remotePath, runSshOneShot } from './bridge/src/core/ssh.mjs';
import { PROTOCOL_VERSION } from './bridge/src/shared/wire.mjs';
import { workspaceToolNames } from './bridge/src/core/file-guard.mjs';
import link from './node/runtime.cjs';
import diagnosis from './node/connection-error.cjs';

const exec = promisify(execFile);
export const product = 'personal-ssh-files-v1';
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const saveNew = (file, object) => fs.writeFile(file, JSON.stringify(object, null, 2) + '\n', {flag:'wx', mode:0o600});
const fail = msg => { throw new Error(msg); };
const idOK = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const privateFolder = '.cindy-ssh-files';
const isPath = p => typeof p === 'string' && /^\/[A-Za-z0-9_.+@/-]+$/.test(p) && !p.split('/').includes('..');
export function sshExe() {
  const win = process.env.SystemRoot || 'C:\\Windows';
  const prog = process.env.ProgramFiles || 'C:\\Program Files';
  return [path.join(win,'System32','OpenSSH','ssh.exe'), path.join(prog,'OpenSSH','ssh.exe'),
    path.join(prog,'OpenSSH','OpenSSH-Win64','ssh.exe')].find(existsSync)
    ?? fail('未找到 Windows OpenSSH 客户端。安装后重试，无需启动 SSH 服务器。');
}

export function profile(root, host, machineId, node='node', claude='claude') {
  if (typeof host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(host)) fail('请使用 SSH 别名，例如 my-ai。');
  if (!idOK(machineId)) fail('本机标识不完整，请检查此前的安装。');
  if (!(node === 'node' || isPath(node)) || !(claude === 'claude' || isPath(claude)))
    fail('可选的两个程序路径必须是 Linux 绝对路径，请勿使用波浪号、空格或命令参数。');
  const remoteRoot = '~/' + privateFolder + '/' + machineId;
  return {
    sshHost:host, sshRoutes:[{kind:'direct',host,extraArgs:link.transportArgs(root,host)}], sshMux:false, sshPath:sshExe(),
    startupTimeoutMs:45000, remoteNode:node, remoteClaude:claude, remoteRoot, remoteWorkspaceRoot:remoteRoot+'/work',
    stateDir:path.join(root,'state'), machineId, allowedWorkspaceTools:workspaceToolNames,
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
export async function preflight(config, run=runSshOneShot) {
  const detect = 'test "$(id -u)" -ne 0 || exit 41\n' +
    'test "$(uname -s)" = Linux && command -v bash >/dev/null && command -v base64 >/dev/null || exit 42\n' +
    'N=$(command -v ' + remotePath(config.remoteNode) + ') || exit 43\n' +
    'C=$(command -v ' + remotePath(config.remoteClaude) + ') || ' +
    (config.remoteClaude==='claude'?'C="$HOME/.local/bin/claude"':'exit 44') + '\n' +
    'test -x "$N" && "$N" -e \'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)\' || exit 43\n' +
    'test -x "$C" || exit 44\nprintf "%s\\n%s\\n" "$N" "$C"';
  const probe=await remote(config,detect,run);
  if(probe.code!==0) fail(({41:'请改用自己的 Linux 普通用户，不能用 root。',42:'服务器需要 Linux、Bash 和 base64。',
    43:'远端需要 Node.js 22+。可给 init 追加 node 和 claude 的绝对路径。',44:'找不到远端 Claude Code。请先安装，再给出两个程序的绝对路径。'})[probe.code] ?? '远端依赖检查失败。');
  const parts=probe.stdout.trim().split(/\r?\n/);
  if(parts.length!==2 || !parts.every(isPath)) fail('SSH 输出不符合预期。请检查非交互登录的欢迎语和程序绝对路径。');
  const resolved={...config,remoteNode:parts[0],remoteClaude:parts[1]};
  // Only the login status and type cross SSH for this check, never the account profile.
  const filter='let s="";process.stdin.setEncoding("utf8").on("data",d=>s+=d).on("end",()=>{try{const a=JSON.parse(s);'+
    'console.log(JSON.stringify({loggedIn:a.loggedIn===true,authMethod:a.authMethod==="claude.ai"?"claude.ai":"other"}))}catch{process.exitCode=1}})';
  const status=await remote(resolved,'account=$('+remotePath(resolved.remoteClaude)+' auth status) || exit 45\n'+
    'printf "%s" "$account" | '+remotePath(resolved.remoteNode)+' -e '+remotePath(filter),run);
  let account;
  try { account=JSON.parse(status.stdout); } catch {}
  if(status.code===45 || (status.code===0 && account?.loggedIn===false))
    throw Object.assign(new Error('请用远端本人账号运行 claude auth login 完成授权。'),{code:'LOGIN_REQUIRED'});
  if(status.code!==0 || account?.loggedIn!==true) fail('无法确认登录状态，请核实远端官方 Claude Code 版本。');
  if(account.authMethod !== 'claude.ai') fail('没有确认是本人的 Claude 订阅登录。请在远端检查 claude auth status 和 /status，排除其他计费来源。');
  return resolved;
}
export async function verifyLocal(local) {
  for(const file of [local.binaryPath,local.acpPath]) {
    const {stdout} = await exec(file,['--self-test'],{timeout:30000,windowsHide:true});
    if(JSON.parse(stdout)?.ok!==true) fail('本机桥接程序未通过自检。');
  }
}
async function health(config,run=runSshOneShot) {
  const result=await remote(config,'exec '+remotePath(config.remoteNode)+' '+remotePath(config.remoteRoot+'/current/relay.mjs')+
    ' --health --claude-bin '+remotePath(config.remoteClaude),run);
  let data;
  try { data=JSON.parse(result.stdout); } catch {}
  if (result.code!==0 || data?.ok!==true || data.version!==PROTOCOL_VERSION) fail('远端中继未通过检查，请核对该用户的安装目录和运行版本。');
}

export async function createSample(home) {
  const dir = await fs.mkdtemp(path.join(home,'Cindy-SSH-Test-'));
  await fs.writeFile(path.join(dir,'probe.txt'),'check='+randomBytes(7).toString('hex')+'\r\nstate=ready\r\n',{flag:'wx'});
  return dir;
}

export async function main(args) {
  const [action,host,node,claude]=args;
  const home = userInfo().homedir;
  const root = path.join(home,privateFolder);
  const active=path.join(root,'active.json');
  if (action==='sample' && args.length===1) {
    console.log('请在 Cindy 本机选择这个新目录，然后核对 probe.txt：\n'+await createSample(home)); return;
  }
  if (!((action==='check' && args.length===1) || (action==='init' && (args.length===2 || args.length===4)))) {
    console.log('首次安装     node setup.mjs init my-ai [远端node绝对路径 远端claude绝对路径]\n' +
      '检查现有连接 node setup.mjs check\n生成空白练习目录和随机样例 node setup.mjs sample');
    if(args.length) process.exitCode=2;
    return;
  }
  if (process.platform!=='win32' || process.arch!=='x64' || Number(process.versions.node.split('.')[0])<24)
    fail('需要 Windows x64 和含 npm 的 Node.js 24+。');
  if (existsSync(root) && ((await fs.lstat(root)).isSymbolicLink() || !(await fs.stat(root)).isDirectory())) fail('独立目录不可用。');
  if(action==='check' || existsSync(active)) {
    if(!existsSync(active)) fail('尚未安装，请先运行 init。');
    const saved=await readJson(active);
    if(saved.product!==product || !/^v2-[0-9a-f-]{36}$/.test(saved.version)) fail('现有目录不属于此版本，已停止。');
    const release=path.join(root,'releases',saved.version);
    const config=await readJson(path.join(release,'connection.json'));
    if(host && host!==config.sshHost) fail('已绑定其他 SSH 别名。本工具不会改绑或覆盖此前的配置。');
    const expected=profile(root,config.sshHost,config.machineId,config.remoteNode,config.remoteClaude);
    if(JSON.stringify(config)!==JSON.stringify(expected)) fail('连接配置已变化，请核实原配置。');
    if((await fs.readFile(path.join(config.stateDir,'machine-id'),'utf8')).trim()!==config.machineId) fail('本机设备标识已变化。');
    await verifyLocal({binaryPath:path.join(release,'claude-vps.exe'),acpPath:path.join(release,'acp','claude-vps-acp.exe')});
    await preflight(expected);
    await health(expected);
    console.log('PASS  本机桥和 ACP、SSH、远端个人订阅登录和中继均通过。没有发送模型请求。');return;
  }

  if(existsSync(root) && !existsSync(path.join(root,'owner.json')) && (await fs.readdir(root)).length)
    fail('目标目录已有未知文件。已停止，不会覆盖。');
  const pending=path.join(root,'owner.json');
  const owner=existsSync(pending)?await readJson(pending):{product,host,machineId:randomUUID()};
  if(owner.product!==product || owner.host!==host) fail('存在不同的安装记录，已停止。');
  console.log('1/4  检查 SSH、普通用户、Linux、Node 和本人 Claude 登录。');
  const config=await preflight(profile(root,host,owner.machineId,node,claude));
  await fs.mkdir(root,{recursive:true});
  if(!existsSync(pending)) await saveNew(pending,owner);
  await fs.mkdir(config.stateDir,{recursive:true});
  const machine=path.join(config.stateDir,'machine-id');
  if(!existsSync(machine)) await fs.writeFile(machine,owner.machineId,{flag:'wx'});
  if((await fs.readFile(machine,'utf8')).trim()!==owner.machineId) fail('本机标识不匹配。');
  console.log('2/4  在个人目录核对依赖、编译并自检。');
  const local=await installLocal({installDir:root,homeDir:root,withAcp:true,activate:false});
  await saveNew(path.join(local.releaseDir,'connection.json'),config);
  console.log('3/4  在本人服务器的独立目录部署 SSH 中继。');
  await deployRemote(config);
  await health(config);
  console.log('4/4  本机启用此版本，不改 T3 配置。');
  await saveNew(active,{product,version:local.version});
  const sample=await createSample(home);
  await fs.writeFile(path.join(config.stateDir,'wizard-sample.txt'),path.basename(sample),{flag:'wx',mode:0o600}).catch(()=>{});
  console.log('PASS  文件桥已安装。请在 Cindy 中选择本机项目和「个人 SSH · 本机文件」。\n练习目录：'+sample);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error=>{
    const outcome=String(error.message||'安装未完成。').split(/\r?\n/)[0];
    console.error('未完成  '+(outcome.startsWith('Command failed:')?'请检查本机安装目录、Node.js 和 .NET Framework 4。':outcome));
    process.exitCode=1;
  });
}
