// Personal SSH Files 1.3.0 | LGPL-3.0-only | Interactive Windows setup.
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {userInfo} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {main,preflight,profile,product,sshExe} from './setup.mjs';
import {runSshOneShot} from './bridge/src/core/ssh.mjs';
import link from './node/runtime.cjs';
import diagnosis from './node/connection-error.cjs';

const pkg=path.dirname(fileURLToPath(import.meta.url));
import {readFileSync as readPluginFile} from 'node:fs';
const version=JSON.parse(readPluginFile(path.join(pkg,'ghost.json'),'utf8')).version;
const fail=message=>{ throw new Error(message); };
const read=async f=>(await fs.readFile(f,'utf8')).trim();
const create=(f,s)=>fs.writeFile(f,s+'\n',{mode:0o600,flag:'wx'});
const win=process.env.SystemRoot||'C:\\Windows';
const sshTool=name=>path.join(path.dirname(sshExe()),name+'.exe');
async function ask(question) {
  const input=createInterface({input:process.stdin,output:process.stdout});
  try {return (await input.question(question+' ')).trim();} finally {input.close();}
}
function interactive(exe,args) {
  const result=spawnSync(exe,args,{stdio:'inherit',shell:false});
  if(result.error) fail('无法启动 '+path.basename(exe)+'，请检查安装。');
  return result.status===0;
}
function preconditions() {
  if(process.platform!=='win32'|| process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)
    fail('请在 Windows x64 使用 Node.js 24 或更高版本。');
  for(const exe of [sshExe(),sshTool('ssh-keygen'),sshTool('ssh-add')])
    if(!existsSync(exe))fail('请在 Windows 可选功能中安装 OpenSSH 客户端。');
  if(!existsSync(path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js')))
    fail('请安装含 npm 的 Windows x64 官方 Node.js。');
  if(!['Framework64','Framework'].some(d=>existsSync(path.join(win,'Microsoft.NET',d,'v4.0.30319','csc.exe'))))
    fail('找不到系统 .NET Framework 4 编译器。');
  for(const f of ['ghost.json','bridge/src/core/file-guard.mjs','bridge/src/launcher/launcher.cs'])
    if(!existsSync(path.join(pkg,f)))fail('请先完整解压分享包。');
}
async function ensureFolder(dir,make=true) {
  if(make)try{await fs.mkdir(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  const s=await fs.lstat(dir);
  if(!s.isDirectory()||s.isSymbolicLink())fail('安装目录包含链接或类型不正确，已停止。');
}
async function regular(file) {
  try {
    const s=await fs.lstat(file);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size===0||s.size>8192)fail('发现异常配置或链接，已停止。');
    return true;
  } catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function makeKey(f,user) {
  if(!interactive(sshTool('ssh-keygen'),['-q','-t','ed25519','-f',f,'-C',user]))
    fail('未完成密钥生成。请检查后重新打开向导。');
}
function fingerprint(pub) {
  const r=spawnSync(sshTool('ssh-keygen'),['-lf',pub,'-E','sha256'],{encoding:'utf8',windowsHide:true});
  const value=r.stdout?.match(/SHA256:[A-Za-z0-9+/]{43}/)?.[0];
  if(r.status!==0||!value)fail('无法验证本机公钥。');
  return value;
}
export function serverReply(answer,user) {
  const parts=answer.trim().split(/\s+/);
  if(parts.length!==3||parts[0]!=='CINDY-OK'||parts[1]!==user||!link.validBlob(parts[2]))
    fail('回执与此用户不符。只接受管理员返回的那一整行 CINDY-OK。');
  return 'pin-'+user+' ssh-ed25519 '+parts[2];
}
export async function loadKey(key,askUser,run=spawnSync,add=interactive) {
  const agent=sshTool('ssh-add');
  const ps=path.join(win,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const ready=()=>run(ps,['-NoProfile','-NonInteractive','-Command',
    "if((Get-Service -Name ssh-agent -ErrorAction SilentlyContinue).Status -eq 'Running'){exit 0};exit 1"],
    {stdio:'ignore',windowsHide:true,timeout:15000}).status===0;
  if(!ready()) {
    if((await askUser('带口令的密钥需要 Windows 密钥代理。允许将系统 ssh-agent 设为自动启动并启动服务吗？会弹出系统授权窗口 [y/N]')).toLowerCase()!=='y')
      fail('未更改系统服务。可自行启动 Windows ssh-agent 后重新打开向导。');
    // Only the fixed service command is elevated. The wizard, key and SSH stay under the current user.
    const line="$ErrorActionPreference='Stop';$p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -Command Set-Service -Name ssh-agent -StartupType Automatic -ErrorAction Stop; Start-Service -Name ssh-agent -ErrorAction Stop' -Wait -PassThru;exit $p.ExitCode";
    const done=run(ps,['-NoProfile','-NonInteractive','-Command',line],{stdio:'inherit',windowsHide:true});
    if(done.status!==0||!ready())fail('密钥代理未就绪。请在自己的 Windows 用户下启用 ssh-agent 后重试。');
  }
  if(!add(agent,[key]))fail('密钥未加入本人的 Windows 密钥代理，请核对口令。');
}
function authLogin(config) {
  // Use the pinned endpoint and allocated account. Only the foreground official CLI handles the authorization.
  const flags=[...config.sshRoutes[0].extraArgs];
  const tty=flags.indexOf('RequestTTY=no');
  if(tty<0)fail('SSH 登录参数不完整。');
  flags[tty]='RequestTTY=force';
  const args=[...flags,'-o','BatchMode=yes','-o','ConnectTimeout=15',link.alias,
    'cd "$HOME" && exec "$HOME/.local/bin/claude" auth login'];
  if(!interactive(config.sshPath,args))fail('登录未完成。重新启动可继续，已生成的密钥会保留。');
}
export async function ensureRemote(cfg,user,key,io) {
  // Ask the same SSH client about this one login attempt, with no extra network probe.
  // Verbose mode is confined to id -un. Do not enable it on Claude or relay traffic.
  const check=cfg.sshRoutes?.[0]?.extraArgs?{...cfg,sshRoutes:cfg.sshRoutes.map(route=>({...route,extraArgs:['-v',...route.extraArgs]}))}:cfg;
  const probe=async()=>{
    let r;
    try{r=await io.remote(check,'id -un',{timeout:24000,connectTimeout:16,maxOutputBytes:32768});}
    catch(e){if(e?.name==='AbortError')throw diagnosis.fault(43);throw e;}
    if(r.code!==0){
      const reason=diagnosis.classify(r);
      if(reason!==37||r.category!=='auth-failed')throw diagnosis.fault(reason);
    }
    return r;
  };
  io.say('正在用 Windows OpenSSH 连接，核对主机密钥与本人公钥…');
  let r=await probe();
  if(r.category==='auth-failed') {
    io.say('如已设置密钥口令，需要先把密钥加载到本人 Windows 密钥代理，以便 Cindy 连接。');
    if(!/^y$/i.test(await io.ask('需要把这把个人密钥加入 Windows 密钥代理吗？[y/N]')))
      fail('未加载密钥。请确认公钥或先用 ssh-add 加载后再试。');
    await io.loadKey(key,io.ask);
    r=await probe();
  }
  if(r.code!==0)throw diagnosis.fault(diagnosis.classify(r));
  if(r.stdout.trim()!==user)fail('远端用户名与预期不符，已停止。');
  io.say('已通过 SSH 主机与个人账号验证。正在检查远端运行环境和 Claude 登录状态…');
  try{await io.preflight(cfg);}catch(e){
    if(e.code!=='LOGIN_REQUIRED')throw e;
    io.say('\n轮到账号本人操作。请先暂停屏幕共享。仅在官方 Claude Code 中登录，勿转发授权链接或验证码。');
    if(!/^y$/i.test(await io.ask('本人现在准备好登录 Claude 了吗？[y/N]')))fail('已暂停。本人稍后重新打开向导即可继续。');
    await io.login(cfg);
    await io.preflight(cfg);
  }
}
async function getPairing(home,base,io) {
  const dir=link.linkHome(home), file=path.join(dir,'link.json');
  const key=path.join(dir,'id_ed25519'), pub=key+'.pub', pins=path.join(dir,'known_hosts');
  const active=path.join(base,'active.json'), owner=path.join(base,'owner.json');
  if(existsSync(base)) {
    await ensureFolder(base,false);
    if(await regular(owner)) {
      const old=JSON.parse(await read(owner));
      if(old.product!==product||old.host!==link.alias)fail('已有其他连接，向导不会接管。请用原包的 node setup.mjs check。');
      if(!existsSync(file)||!existsSync(key)||!existsSync(pub)||!existsSync(pins))fail('此连接先前已安装，但配对文件缺失。请检查备份，已停止。');
    } else if(await regular(active)||(await fs.readdir(base)).length)fail('已有其他安装目录。为避免覆盖，已停止。');
  }
  await ensureFolder(path.join(home,'.ssh'));
  await ensureFolder(dir);
  let info;
  if(await regular(file)) {
    info=link.checkLink(JSON.parse(await read(file)));
    io.say('继续此电脑上的连接  '+info.user+' @ '+info.address+'  端口 '+info.port);
  } else {
    if((await fs.readdir(dir)).length)fail('现有连接记录不完整，已停止。');
    if(io.panel && io.panel.action!=='pair') fail('请先在插件内生成个人公钥。');
    const address=io.panel?.address??(await io.ask('SSH 服务器 IP 或域名（不要带 ssh://、用户名或端口）')).trim();
    const raw=io.panel?String(io.panel.port):(await io.ask('SSH 端口 [22]'))||'22';
    if(!link.validAddress(address)||!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>65535)
      fail('地址或端口无效。请输入服务器 IP 或域名，端口范围 1–65535。');
    const user='cindy-'+randomBytes(4).toString('hex');
    info={schema:1,address,port:Number(raw),user};
    io.say('即将连接 '+address+'  端口 '+raw+'  独立 Linux 用户 '+user);
    if(!io.panel&&!/^y$/i.test(await io.ask('确认地址并创建个人密钥？[y/N]')))fail('已取消，未生成密钥。');
    await create(file,JSON.stringify(info));
  }
  if(io.panel && (io.panel.address!==info.address || io.panel.port!==info.port ||
      (io.panel.user && io.panel.user!==info.user))) fail('本机配对信息已变化，请刷新后核对。');
  const hasKey=await regular(key),hasPub=await regular(pub),bound=await regular(pins);
  if(hasKey!==hasPub||(!hasKey&&bound))fail('个人密钥文件不完整，已停止，未覆盖。');
  if(!hasKey) {
    if(io.panel && io.panel.action!=='pair') fail('请先在插件内生成个人公钥。');
    io.say('\n请由本人在 OpenSSH 提示处设置密钥口令，输入不会显示。密钥只保存在本人电脑。');
    await io.makeKey(key,info.user);
    if(!await regular(key)||!await regular(pub))fail('密钥未完整生成。');
  }
  const row=await read(pub);
  const pieces=row.split(' ');
  if(pieces.length!==3||pieces[0]!=='ssh-ed25519'||!link.validBlob(pieces[1])||pieces[2]!==info.user)
    fail('公钥不属于本次安装，已停止。');
  if(io.panel?.action==='pair') {
    await io.fingerprint(pub);
    return {pending:true};
  }
  if(io.panel && (!io.panel.user || io.panel.user!==info.user || io.panel.publicKey!==row)) fail('请刷新后核对本机公钥。');
  if(!bound) {
    if(!io.panel) {
      io.say('\n只把下面一整行发给服务器管理员。不要转发其他文件或密钥口令。\n\n'+row+'\n');
      io.say('本机公钥指纹  '+await io.fingerprint(pub));
      io.say('若窗口换行不易复制，可用记事本打开此公钥文件，只复制其中一行。\n'+pub);
      io.say('管理员在自己的服务器 root 终端运行随包 Server.txt。请通过可信渠道收取回执。');
    }
    const answer=io.panel?io.panel.receipt:await io.ask('粘贴完整的 CINDY-OK 行，或直接回车稍后继续');
    if(!answer)fail('已保存进度。收到回执后再次运行 node connect.mjs。');
    await create(pins,serverReply(answer,info.user));
  } else if(io.panel && (await read(pins))!==serverReply(io.panel.receipt,info.user)) {
    fail('服务器身份与回执不符，请重新核对。');
  }
  const abs='/home/'+info.user+'/.local/bin/';
  const cfg=profile(base,link.alias,randomUUID(),abs+'node',abs+'claude');
  return {cfg,key,user:info.user};
}
export async function wizard(home,opts={}) {
  const io={ask,say:console.log,preconditions,makeKey,fingerprint,loadKey,login:authLogin,
    remote:runSshOneShot,preflight,install:main,verify:link.getRuntime,...opts};
  io.say('个人 SSH · 本机文件  '+version+'\n在本人 Windows 账号下运行。只在自己的电脑输入密钥口令和登录信息。\n');
  await io.preconditions();
  const base=path.join(home,'.cindy-ssh-files');
  const {cfg,key,user,pending}=await getPairing(home,base,io);
  if(pending) { io.say('本机公钥已就绪，回到 Cindy 继续。'); return; }
  io.say('\n正在验证服务器身份、个人账号和 Claude 登录…');
  await ensureRemote(cfg,user,key,io);
  if(!existsSync(path.join(base,'active.json'))) {
    io.say('接下来安装本机桥和远端中继。初次安装若缺少 SDK，将从 npm 官方源下载校验。');
    await io.install(['init',link.alias,cfg.remoteNode,cfg.remoteClaude]);
  }
  await io.install(['check']);
  io.verify(base);
  if(io.panel)io.say('\nPASS  已通过连接检查。请回到 Cindy。');
  else io.say('\n已通过连接检查。请在 Cindy 的「插件 → ＋ → 添加插件市场」填入 sokouu87/cindy-ssh-files 并安装本插件。');
  io.say('新建「本机」任务 → 选择练习文件夹 → 引擎「个人 SSH · 本机文件」→ 保持默认权限。');
  io.say('先测试读、拒绝一次编辑、再只允许一次。缺少练习目录时，在解压目录运行 node setup.mjs sample。');
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href.toLowerCase()===import.meta.url.toLowerCase()) {
  wizard(userInfo().homedir).catch(e=>{
    console.error('\n未完成  '+diagnosis.explain(e));
    process.exitCode=1;
  });
}
