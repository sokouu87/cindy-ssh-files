'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {isIP} = require('node:net');
const root = path.join(os.userInfo().homedir, '.cindy-ssh-files');
const json = file => JSON.parse(fs.readFileSync(file,'utf8'));
const bad = () => { throw new Error('请先按说明完成个人 SSH 配置，再运行 node setup.mjs check。'); };
// The launcher and the installer derive exactly the same SSH arguments.
// No arbitrary SSH options, ProxyCommand or shell fragments in the saved profile.
const alias = 'cindy-auto';
const scope = 'cindy-personal-v1';
const linkHome = home => path.join(home,'.ssh',scope);
const safety = ['-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes',
  '-o','ForwardX11=no','-o','RequestTTY=no','-o','ControlMaster=no','-o','ControlPath=none'];
function validAddress(s) {
  if (typeof s!=='string' || s.length>253 || !s || !/^[a-z0-9.:-]+$/i.test(s)) return false;
  if (isIP(s)) return true;
  if (/^[0-9.]+$/.test(s)) return false;
  return s.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}
function validBlob(v) {
  if (typeof v!=='string' || !/^[A-Za-z0-9+/]{68}$/.test(v)) return false;
  const buf=Buffer.from(v,'base64');
  return buf.length===51 && buf.subarray(0,19).toString('hex')==='0000000b7373682d6564323535313900000020';
}
function checkLink(info) {
  if (info?.schema!==1 || typeof info.user!=='string' || !/^cindy-[0-9a-f]{8}$/.test(info.user) ||
      !validAddress(info.address) || !Number.isInteger(info.port) || info.port<1 || info.port>65535) bad();
  return info;
}
function transportArgs(base, target) {
  if (target!==alias) return [...safety];
  const home=path.dirname(base), folder=linkHome(home);
  for(const name of [path.join(home,'.ssh'),folder]) {
    const d=fs.lstatSync(name);
    if(!d.isDirectory() || d.isSymbolicLink()) bad();
  }
  for(const name of ['link.json','id_ed25519','id_ed25519.pub','known_hosts']) {
    const f=fs.lstatSync(path.join(folder,name));
    if(!f.isFile() || f.isSymbolicLink() || f.nlink!==1 || !f.size || f.size>8192) bad();
  }
  const {user,address,port}=checkLink(json(path.join(folder,'link.json')));
  const hostAlias='pin-'+user;
  const row=fs.readFileSync(path.join(folder,'known_hosts'),'ascii').trim().split(' ');
  const pub=fs.readFileSync(path.join(folder,'id_ed25519.pub'),'ascii').trim().split(' ');
  if (row.length!==3 || row[0]!==hostAlias || row[1]!=='ssh-ed25519' || !validBlob(row[2]) ||
      pub.length!==3 || pub[0]!=='ssh-ed25519' || !validBlob(pub[1]) || pub[2]!==user) bad();
  return ['-F','none',...safety,'-o','HostName='+address,'-o','Port='+port,'-o','User='+user,
    '-o','HostKeyAlias='+hostAlias,'-o','HostKeyAlgorithms=ssh-ed25519','-o','UpdateHostKeys=no',
    '-o','UserKnownHostsFile=~/.ssh/'+scope+'/known_hosts','-o','GlobalKnownHostsFile=none',
    '-o','IdentityFile=~/.ssh/'+scope+'/id_ed25519','-o','IdentitiesOnly=yes','-o','PreferredAuthentications=publickey'];
}
function getRuntime(base = root) {
  if (process.platform !== 'win32' || process.arch !== 'x64') bad();
  const active = json(path.join(base, 'active.json'));
  if (active.product !== 'personal-ssh-files-v1' || !/^v2-[0-9a-f-]{36}$/.test(active.version)) bad();
  const dir = path.join(base, 'releases', active.version);
  const connection = path.join(dir, 'connection.json');
  const cfg = json(connection);
  const acp = path.join(dir,'acp','claude-vps-acp.exe');
  const exe = path.join(dir,'claude-vps.exe');
  const knownSsh = [path.join(process.env.SystemRoot||'C:\\Windows','System32','OpenSSH','ssh.exe'),
    ...['OpenSSH','OpenSSH/OpenSSH-Win64'].map(dir=>path.join(process.env.ProgramFiles||'C:\\Program Files',dir,'ssh.exe'))];
  if (!knownSsh.includes(cfg.sshPath) || !fs.existsSync(cfg.sshPath) ||
    ![cfg.remoteNode,cfg.remoteClaude].every(v=>typeof v==='string' && /^\/[A-Za-z0-9_.+@/-]+$/.test(v) && !v.split('/').includes('..'))) bad();
  if (cfg.enableTerminal !== false || cfg.allowVpsBash !== false || cfg.allowUnsafeChatTerminal !== false
    || cfg.sshMux !== false || cfg.sshRoutes?.length !== 1 || cfg.sshRoutes[0]?.host !== cfg.sshHost
    || cfg.sshRoutes[0]?.kind !== 'direct' || Object.keys(cfg.sshRoutes[0]).sort().join()!=='extraArgs,host,kind'
    || !/^[a-z0-9][a-z0-9_.-]{0,100}$/i.test(cfg.sshHost)
    || JSON.stringify(cfg.allowedWorkspaceTools) !== '["read","glob","grep","edit","write"]'
    || JSON.stringify(cfg.sshRoutes[0].extraArgs) !== JSON.stringify(transportArgs(base,cfg.sshHost))
    || cfg.stateDir !== path.join(base,'state') || !/^[0-9a-f-]{36}$/.test(cfg.machineId)
    || cfg.remoteRoot !== '~/.cindy-ssh-files/'+cfg.machineId || cfg.remoteWorkspaceRoot !== cfg.remoteRoot+'/work'
    || cfg.remoteRelay || cfg.forwards || cfg.fastctxPath || cfg.mcpOverrideFile) bad();
  if (fs.readFileSync(path.join(cfg.stateDir,'machine-id'),'utf8').trim()!==cfg.machineId) bad();
  for (const f of [base,cfg.stateDir,path.join(base,'releases'),dir,path.join(dir,'acp')]) {
    const st=fs.lstatSync(f);
    if (!st.isDirectory() || st.isSymbolicLink()) bad();
  }
  for (const f of [acp,exe,connection,path.join(dir,'src','core','file-guard.mjs'),
      path.join(dir,'acp','claude-vps-acp.mjs'),path.join(dir,'acp','node_modules','@agentclientprotocol','claude-agent-acp','dist','index.js'),
      path.join(dir,'deps','node_modules','@fastctx','win32-x64','bin','fastctx.exe')]) {
    if (!fs.lstatSync(f).isFile()) bad();
  }
  if (fs.readFileSync(path.join(dir,'entry.txt'),'utf8').trim() !== 'src/t3/bridge.mjs' ||
      fs.readFileSync(path.join(dir,'acp','entry.txt'),'utf8').trim() !== 'claude-vps-acp.mjs') bad();
  const node=fs.readFileSync(path.join(dir,'node-path.txt'),'utf8').trim();
  if (!/^[a-z]:[\\/]/i.test(node) || path.basename(node).toLowerCase()!=='node.exe' || !fs.statSync(node).isFile() ||
      fs.readFileSync(path.join(dir,'acp','node-path.txt'),'utf8').trim()!==node) bad();
  return {base,acp,exe,connection,mirror:path.join(cfg.stateDir,'acp')};
}
module.exports = {getRuntime,alias,linkHome,validAddress,validBlob,checkLink,transportArgs};
