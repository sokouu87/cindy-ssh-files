// Direct OpenSSH transport. A single pinned destination and no automatic replay.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {randomBytes} from 'node:crypto';
import desktop from './node/desktop.cjs';
export const remotePath=value=>"'"+String(value).replaceAll("'","'\\''")+"'";
function category(code,stderr){
  if(!code)return null;
  if(/permission denied|authentication failed|too many authentication failures/i.test(stderr))return 'auth-failed';
  if(/host key verification failed|remote host identification has changed/i.test(stderr))return 'host-key-failed';
  if(/could not resolve hostname|name or service not known/i.test(stderr))return 'dns-failed';
  if(/connection refused/i.test(stderr))return 'connection-refused';
  if(/timed out|connection timeout/i.test(stderr))return 'connection-timeout';
  return code===255?'unknown':'remote-command-failed';
}
export function runSshOneShot(config,command,options={}){
  const {timeout=25000,maxOutputBytes=32768,signal,body,guard,dispatching,spawnImpl=spawn}=options;
  const route=config.sshRoutes[0];
  if(config.sshRoutes.length!==1||route.kind!=='direct'||route.host!=='cindy-auto')throw Error('SSH 配置无效。');
  const marker=body===undefined?'':randomBytes(18).toString('hex');
  const cmd=marker?command.replace('__READY__',marker):command;
  if(marker&&!cmd.includes(marker))throw Error('缺少发送握手。');
  const args=[...route.extraArgs,'-o','BatchMode=yes','-o','ConnectTimeout='+String(options.connectTimeout||15),
    '-o','ConnectionAttempts=1','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=2','-T',route.host,cmd];
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawnImpl(config.sshPath,args,{cwd:path.dirname(config.sshPath),env:desktop.baseEnv(),windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
    let stdout='',stderr='',failed=null,bodySent=false;
    const decoder=new StringDecoder('utf8');
    const stop=()=>{failed=Object.assign(Error('SSH 已取消或超时。'),{name:'AbortError'});child.kill();};
    const timer=setTimeout(stop,timeout);
    signal?.addEventListener('abort',stop,{once:true});
    child.stderr.on('data',b=>{if(stderr.length<32768)stderr+=b.toString('utf8').slice(0,32768-stderr.length);});
    child.stdin.on('error',()=>{});
    if(!marker)child.stdin.end();
    child.stdout.on('data',b=>{
      if(failed)return;
      stdout+=decoder.write(b);
      if(Buffer.byteLength(stdout)>maxOutputBytes){failed=Error('SSH 响应过大。');child.kill();return;}
      if(marker&&!bodySent&&stdout.includes('\n')){
        const eol=stdout.indexOf('\n');
        if(stdout.slice(0,eol)!==marker){failed=Error('SSH 握手未通过。');child.kill();return;}
        stdout=stdout.slice(eol+1);
        try{
          signal?.throwIfAborted();guard?.();
          bodySent=true;dispatching?.();
          child.stdin.end(body,'utf8');
        }catch(err){failed=err;child.kill();}
      }
    });
    child.once('error',err=>{failed=err;});
    child.once('close',(code,sig)=>{
      clearTimeout(timer);signal?.removeEventListener('abort',stop);
      if(failed){reject(failed);return;}
      resolve({code,signal:sig,stdout:stdout+decoder.end(),stderr,bodySent,category:category(code,stderr)});
    });
  });
}
