// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
// Personal SSH Files 1.3.0 | LGPL-3.0-only | Interactive Windows setup.
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {userInfo} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {preflight,profile,product,sshExe} from './setup.mjs';
import {runSshOneShot} from './ssh-once.mjs';
import pairing from './node/pairing.cjs';
import common from './node/common.cjs';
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
  if(result.error) fail('打不开 '+path.basename(exe)+'，请检查有没有装好。');
  return result.status===0;
}
function preconditions() {
  if(process.platform!=='win32'|| process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)
    fail('需要 64 位（x64）的 Windows，以及 Node.js 24 或更高版本。');
  for(const exe of [sshExe(),sshTool('ssh-keygen'),sshTool('ssh-add')])
    if(!existsSync(exe))fail('请先在 Windows 的可选功能里开启“OpenSSH 客户端”。');
}
async function ensureFolder(dir,make=true) {
  if(make)try{await fs.mkdir(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  const s=await fs.lstat(dir);
  if(!s.isDirectory()||s.isSymbolicLink())fail('安装文件夹有问题（可能是快捷链接），已经停下。');
}
async function regular(file) {
  try {
    const s=await fs.lstat(file);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size===0||s.size>8192)fail('设置文件有问题，已经停下。');
    return true;
  } catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function makeKey(f,user) {
  if(!interactive(sshTool('ssh-keygen'),['-q','-t','ed25519','-f',f,'-C',user]))
    fail('密钥没有生成完。请回到 Cindy 重新打开这个窗口。');
}
function fingerprint(pub) {
  const r=spawnSync(sshTool('ssh-keygen'),['-lf',pub,'-E','sha256'],{encoding:'utf8',windowsHide:true});
  const value=r.stdout?.match(/SHA256:[A-Za-z0-9+/]{43}/)?.[0];
  if(r.status!==0||!value)fail('没法检查这台电脑的公钥。');
  return value;
}
export function serverReply(answer,user) {
  const parts=answer.trim().split(/\s+/);
  if(parts.length!==3||parts[0]!=='CINDY-OK'||parts[1]!==user||!link.validBlob(parts[2]))
    fail('这条回执不是给这台电脑的。请粘贴管理员发来的、以 CINDY-OK 开头的整行。');
  return 'pin-'+user+' ssh-ed25519 '+parts[2];
}
export async function loadKey(key,askUser,run=spawnSync,add=interactive) {
  const agent=sshTool('ssh-add');
  const ps=path.join(win,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const ready=()=>run(ps,['-NoProfile','-NonInteractive','-Command',
    "if((Get-Service -Name ssh-agent -ErrorAction SilentlyContinue).Status -eq 'Running'){exit 0};exit 1"],
    {stdio:'ignore',windowsHide:true,timeout:15000}).status===0;
  if(!ready()) {
    if((await askUser('密钥设了密码，要用 Windows 自带的密钥代理（ssh-agent）来记住它。要现在打开这个服务，并让它以后自动启动吗？Windows 会弹窗让你确认。同意输入 y，不同意直接按回车')).toLowerCase()!=='y')
      fail('没有改动 Windows 的设置。要接着做，请自己打开 Windows 的 ssh-agent 服务，再回到 Cindy 重新打开这个窗口。');
    // Only the fixed service command is elevated. The wizard, key and SSH stay under the current user.
    const line="$ErrorActionPreference='Stop';$p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -Command Set-Service -Name ssh-agent -StartupType Automatic -ErrorAction Stop; Start-Service -Name ssh-agent -ErrorAction Stop' -Wait -PassThru;exit $p.ExitCode";
    const done=run(ps,['-NoProfile','-NonInteractive','-Command',line],{stdio:'inherit',windowsHide:true});
    if(done.status!==0||!ready())fail('密钥代理没有打开。请用自己的 Windows 账号打开 ssh-agent 服务，再试一次。');
  }
  if(!add(agent,[key]))fail('密钥没有解锁，密钥代理没收下它。请检查密码有没有输对。');
}
function authLogin(config) {
  // Use the pinned endpoint and allocated account. Only the foreground official CLI handles the authorization.
  const flags=[...config.sshRoutes[0].extraArgs];
  const tty=flags.indexOf('RequestTTY=no');
  if(tty<0)fail('SSH 登录的设置不完整。');
  flags[tty]='RequestTTY=force';
  const args=[...flags,'-o','BatchMode=yes','-o','ConnectTimeout=15',link.alias,
    'cd "$HOME" && exec "$HOME/.local/bin/claude" auth login'];
  if(!interactive(config.sshPath,args))fail('登录未完成。重新打开这个窗口可以接着做，生成好的密钥还在。');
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
  io.say('正在连接服务器，检查是不是那一台、认不认这台电脑…');
  let r=await probe();
  if(r.category==='auth-failed') {
    io.say('如果你给密钥设了密码，要先解锁一次，Cindy 才能连上。');
    if(!/^y$/i.test(await io.ask('现在解锁吗？解锁输入 y，不解锁直接按回车')))
      fail('密钥代理里还没有这把密钥。请检查公钥对不对，或者重新打开窗口，选择解锁。');
    await io.loadKey(key,io.ask);
    r=await probe();
  }
  if(r.code!==0)throw diagnosis.fault(diagnosis.classify(r));
  if(r.stdout.trim()!==user)fail('服务器上的用户名与预期的不一样，已经停下。请找管理员核对。');
  io.say('服务器没有认错，账号也能登录。正在检查服务器上的软件和 Claude 有没有登录…');
  try{
    await io.preflight(cfg);
    if(io.panel?.renewLogin!==true)return;
  }catch(e){
    if(e.code!=='LOGIN_REQUIRED')throw e;
  }
  io.say('\n接下来登录 Claude，请账号本人操作。先停止屏幕共享。只在官方的 Claude Code 里登录，登录链接和验证码不要发给任何人。');
  if(!/^y$/i.test(await io.ask('现在登录 Claude 吗？登录输入 y，先不登录直接按回车')))fail('已暂停。以后重新打开这个窗口，可以接着做。');
  await io.login(cfg);
  await io.preflight(cfg);
}
async function getPairing(home,base,io) {
  const dir=link.linkHome(home), file=path.join(dir,'link.json');
  const key=path.join(dir,'id_ed25519'), pub=key+'.pub', pins=path.join(dir,'known_hosts');
  const active=path.join(base,'active.json'), owner=path.join(base,'owner.json');
  if(existsSync(base)) {
    await ensureFolder(base,false);
    if(await regular(owner)) {
      const old=JSON.parse(await read(owner));
      if(old.product!==product||old.host!==link.alias)fail('这台电脑已经有别的连接，不会去动它。请用原来那个插件检查。');
      if(!existsSync(file)||!existsSync(key)||!existsSync(pub)||!existsSync(pins))fail('以前连过，但配对文件不见了，已经停下。请看看有没有备份。');
    } else if(await regular(active)||(await fs.readdir(base)).length)fail('安装文件夹里已经有别的文件。为了不覆盖它们，已经停下。');
  }
  await ensureFolder(path.join(home,'.ssh'));
  await ensureFolder(dir);
  let info;
  if(await regular(file)) {
    info=link.checkLink(JSON.parse(await read(file)));
    io.say('接着上次的连接  '+info.user+' @ '+info.address+'  端口 '+info.port);
  } else {
    if((await fs.readdir(dir)).length)fail('以前的连接记录不完整，已经停下。');
    if(io.panel && io.panel.action!=='pair') fail('请先回到 Cindy，在「连接 Claude」里点「生成公钥」。');
    const address=io.panel?.address??(await io.ask('请输入服务器的 IP 或域名，不要带 ssh://、用户名和端口')).trim();
    const raw=io.panel?String(io.panel.port):(await io.ask('请输入端口，直接按回车就是 22'))||'22';
    if(!link.validAddress(address)||!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>65535)
      fail('地址或端口不对。地址填 IP 或域名，端口填 1 到 65535 的数字。');
    const user='cindy-'+randomBytes(4).toString('hex');
    info={schema:1,address,port:Number(raw),user};
    io.say('要连接的服务器：'+address+'  端口 '+raw+'  给你用的账号 '+user);
    if(!io.panel&&!/^y$/i.test(await io.ask('地址对吗？对就输入 y，开始生成密钥。不对直接按回车')))fail('已取消，没有生成密钥。');
    await create(file,JSON.stringify(info));
  }
  if(io.panel && (io.panel.address!==info.address || io.panel.port!==info.port ||
      (io.panel.user && io.panel.user!==info.user))) fail('这台电脑的配对信息有变化，请回到 Cindy 刷新再看。');
  const hasKey=await regular(key),hasPub=await regular(pub),bound=await regular(pins);
  if(hasKey!==hasPub||(!hasKey&&bound))fail('密钥文件不完整，已经停下，没有覆盖原来的文件。');
  if(!hasKey) {
    if(io.panel && io.panel.action!=='pair') fail('请先回到 Cindy，在「连接 Claude」里点「生成公钥」。');
    io.say('\n接下来给密钥设一个密码，要输入两遍，输入时屏幕上不显示。密钥只留在这台电脑上。');
    await io.makeKey(key,info.user);
    if(!await regular(key)||!await regular(pub))fail('密钥没有生成完整。');
  }
  const row=await read(pub);
  const pieces=row.split(' ');
  if(pieces.length!==3||pieces[0]!=='ssh-ed25519'||!link.validBlob(pieces[1])||pieces[2]!==info.user)
    fail('这个公钥不是这次生成的，已经停下。');
  if(io.panel?.action==='pair') {
    await io.fingerprint(pub);
    return {pending:true};
  }
  if(io.panel && (!io.panel.user || io.panel.user!==info.user || io.panel.publicKey!==row)) fail('这台电脑的公钥对不上，请回到 Cindy 刷新再看。');
  if(!bound) {
    if(!io.panel) {
      io.say('\n把下面这一整行发给服务器管理员。别的文件和密钥密码都不要发。\n\n'+row+'\n');
      io.say('这台电脑的公钥指纹  '+await io.fingerprint(pub));
      io.say('这里不好复制的话，用记事本打开下面这个公钥文件，复制里面那一行。\n'+pub);
      io.say('管理员开通后会发回一条回执。开通用的脚本是插件里的 Server.txt，由管理员在服务器上运行。');
    }
    const answer=io.panel?io.panel.receipt:await io.ask('粘贴以 CINDY-OK 开头的整行。还没收到就直接按回车，以后接着做');
    if(!answer)fail('做到这里已经保存。收到回执后，再运行一次 node connect.mjs。');
    await create(pins,serverReply(answer,info.user));
  } else if(io.panel && (await read(pins))!==serverReply(io.panel.receipt,info.user)) {
    fail('服务器身份和回执里写的不一样，可能有风险，已经停下。请找管理员核对。');
  }
  const abs='/home/'+info.user+'/.local/bin/';
  const cfg=profile(base,link.alias,randomUUID(),abs+'node',abs+'claude');
  return {cfg,key,user:info.user};
}
export async function wizard(home,opts={}) {
  const io={ask,say:console.log,preconditions,makeKey,fingerprint,loadKey,login:authLogin,
    remote:runSshOneShot,preflight,...opts};
  io.say('Claude 远程 · 连接服务器  '+version+'\n请用自己的 Windows 账号运行。密码和登录信息只在自己的电脑上输入。\n');
  await io.preconditions();
  const base=path.join(home,'.cindy-ssh-files');
  const {cfg,key,user,pending}=await getPairing(home,base,io);
  if(pending) { io.say('公钥已经生成好，请回到 Cindy 继续。'); return; }
  io.say('\n正在检查服务器、你的账号和 Claude 登录…');
  await ensureRemote(cfg,user,key,io);
  const state=pairing.inspect(home);
  if(!state.deviceId||state.user!==user||state.publicKey!==io.panel?.publicKey&&io.panel)
    fail('配对信息有变化，请回到 Cindy 刷新。');
  common.atomic(path.join(link.linkHome(home),'ds-advisory-v1.json'),
    JSON.stringify({schema:1,id:state.deviceId,verifiedAt:Date.now()}));
  if(!pairing.inspect(home).ready)fail('没能保存这台电脑的配对记录。');
  io.say('全部通过。服务器没有认错，Claude 也登录好了。回到 Cindy 就能用。');
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href.toLowerCase()===import.meta.url.toLowerCase()) {
  wizard(userInfo().homedir).catch(e=>{
    console.error('\n没有做完  '+diagnosis.explain(e));
    process.exitCode=1;
  });
}
