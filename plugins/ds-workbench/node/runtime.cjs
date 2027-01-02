// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isIP} = require('node:net');
const json = file => JSON.parse(fs.readFileSync(file,'utf8'));
const bad = () => { throw new Error('请到「连接 Claude」重新检查服务器连接。'); };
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
module.exports={alias,linkHome,validAddress,validBlob,checkLink,transportArgs};
