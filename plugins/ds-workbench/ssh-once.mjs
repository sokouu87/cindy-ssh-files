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
  if(config.sshRoutes.length!==1||route.kind!=='direct'||route.host!=='cindy-auto')throw Error('SSH 设置不对。');
  const marker=body===undefined?'':randomBytes(18).toString('hex');
  const cmd=marker?command.replace('__READY__',marker):command;
  if(marker&&!cmd.includes(marker))throw Error('SSH 连接没有准备好，没有发送。');
  const args=[...route.extraArgs,'-o','BatchMode=yes','-o','ConnectTimeout='+String(options.connectTimeout||15),
    '-o','ConnectionAttempts=1','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=2','-T',route.host,cmd];
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawnImpl(config.sshPath,args,{cwd:path.dirname(config.sshPath),env:desktop.baseEnv(),windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
    let stdout='',stderr='',failed=null,bodySent=false,bytes=0,finished=false;
    let pending=Promise.resolve();
    const disconnected=new AbortController();
    const active=signal?AbortSignal.any([signal,disconnected.signal]):disconnected.signal;
    const fail=err=>{failed??=err;disconnected.abort();child.kill();};
    const continuous=!!(options.exchange&&options.continuous);
    function dispatch(line,consumed){
      // Bound unread frames, not the sum of an active conversation.
      pending=pending.then(async()=>{
        if(failed)return;
        active.throwIfAborted();guard?.();
        if(finished)throw Error('服务器在结果后面又发来内容，已经停下。');
        const reply=await options.exchange(JSON.parse(line),active);
        if(continuous){bytes-=consumed;timer.refresh();}
        active.throwIfAborted();guard?.();
        if(reply?.end){finished=true;child.stdin.end();}
        else if(reply)child.stdin.write(JSON.stringify(reply)+'\n');
      }).catch(fail);
    }
    const decoder=new StringDecoder('utf8');
    const stop=()=>{fail(Object.assign(Error('SSH 已取消，或者等太久没有结果。'),{name:'AbortError'}));};
    const timer=setTimeout(stop,timeout);
    signal?.addEventListener('abort',stop,{once:true});
    child.stderr.on('data',b=>{if(stderr.length<32768)stderr+=b.toString('utf8').slice(0,32768-stderr.length);});
    child.stdin.on('error',()=>{});
    if(!marker)child.stdin.end();
    child.stdout.on('data',b=>{
      if(failed)return;
      options.onData?.();
      if(continuous)timer.refresh();
      stdout+=decoder.write(b);
      if((bytes+=b.length)>maxOutputBytes)return fail(Error('SSH 收到的内容太大，已经停下。'));
      if(marker&&!bodySent&&stdout.includes('\n')){
        const eol=stdout.indexOf('\n');
        if(stdout.slice(0,eol)!==marker){failed=Error('SSH 连接没有通过检查，没有发送。');child.kill();return;}
        if(continuous)bytes-=Buffer.byteLength(stdout.slice(0,eol+1));
        stdout=stdout.slice(eol+1);
        try{
          signal?.throwIfAborted();guard?.();
          bodySent=true;dispatching?.();
          if(options.exchange)child.stdin.write(body,'utf8');else child.stdin.end(body,'utf8');
        }catch(err){return fail(err);}
      }
      if(options.exchange&&bodySent){
        let end;
        while((end=stdout.indexOf('\n'))!==-1){
          const consumed=continuous?Buffer.byteLength(stdout.slice(0,end+1)):0;
          const line=stdout.slice(0,end).trim();stdout=stdout.slice(end+1);
          if(line)dispatch(line,consumed);else if(continuous)bytes-=consumed;
        }
      }
    });
    child.once('error',err=>{failed=err;});
    child.once('close',async(code,sig)=>{
      if(options.exchange){
        disconnected.abort();
        await pending;
        if(bodySent&&(!finished||stdout.trim()))failed??=Object.assign(Error('SSH 收到的回执不完整。'),{code:'SSH_INCOMPLETE'});
      }
      clearTimeout(timer);signal?.removeEventListener('abort',stop);
      if(failed){reject(failed);return;}
      resolve({code,signal:sig,stdout:stdout+decoder.end(),stderr,bodySent,category:category(code,stderr)});
    });
  });
}
