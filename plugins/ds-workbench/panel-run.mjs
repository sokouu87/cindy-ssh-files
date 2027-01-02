// Adapted from Personal SSH Files 1.3.0, afdf763. LGPL-3.0-only. DS advisory path, 2026-12-31.
// Runs in a new local console. OpenSSH and the official Claude Code CLI own their
// interactive streams. Nothing from their terminal is piped to the Cindy worker.
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {wizard} from './connect.mjs';
import {withOwnerLock} from './bridge/src/core/atomic-file.mjs';
import {isDeepStrictEqual} from 'node:util';
import pairing from './node/pairing.cjs';
import diagnosis from './node/connection-error.cjs';

export function exitFor(error) {
  if(error?.code==='ADVISER_MODE')return 56;
  if(diagnosis.describe(error?.sshExit))return error.sshExit;
  if(error?.name==='AbortError')return 43;
  const message=String(error?.message||'');
  const stage=/^本机 \[LOCAL-2([A-E])(?:-|\])/.exec(message);
  if(message.startsWith('本机 [LOCAL-2A-SDK]'))return 55;
  if(stage)return 50+'ABCDE'.indexOf(stage[1]);
  if(error?.code==='LOGIN_REQUIRED'||/登录未完成|暂停|Claude 订阅|Claude Code 版本/.test(message))return 23;
  if(/未加载|密钥代理|密钥未加入/.test(message))return 22;
  if(/服务器身份|主机指纹/.test(message))return 24;
  if(/SSH 未接通|SSH 无交互|用户名与预期/.test(message))return 25;
  if(/配对|公钥|口令|密钥|回执|已取消/.test(message))return 21;
  if(/Another operation holds the lock/.test(message))return 26;
  if(/npm|依赖|编译器|Command failed|启动器/.test(message))return 27;
  return 28;
}
export async function perform(home,options,overrides={}) {
  const lock=path.join(home,'.cindy-ssh-files-setup.lock');
  return withOwnerLock(lock,async()=>{
    const state=pairing.inspect(home);
    const request=pairing.operation(state,options.action,{
      invite:'CINDY-INVITE '+options.address+' '+options.port,receipt:options.receipt,renewLogin:options.renewLogin,
      expected:state.serverFingerprint??(options.receipt?pairing.receipt(options.receipt,state.user).serverFingerprint:undefined)
    });
    if(!isDeepStrictEqual(options,request))throw new Error('配对信息有变化，请回到 Cindy 刷新。');
    await wizard(home,{...overrides,panel:request});
  });
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href.toLowerCase()===import.meta.url.toLowerCase()) {
  const raw=process.env.CINDY_PUBLIC_PAIRING;
  delete process.env.CINDY_PUBLIC_PAIRING;
  process.title='Claude 远程 · 连接服务器';
  try {
    if(!raw||raw.length>2048)throw Error('请在 Cindy 的「连接 Claude」里打开这个窗口。');
    const plan=JSON.parse(raw);
    console.log('请本人操作，先停止屏幕共享。密钥密码、登录链接和登录码不要发给任何人。');
    if(plan.action==='finish')console.log('如果网页给了一串登录码，把它粘贴到这个窗口。登录好以后会自动继续。\n');
    await perform(os.userInfo().homedir,plan);
  } catch(error) {
    process.exitCode=exitFor(error);
    console.error('\n没有做完  '+diagnosis.explain(error));
    if(process.stdin.isTTY) {
      const io=createInterface({input:process.stdin,output:process.stdout});
      try {await io.question('按回车返回 Cindy。');} finally {io.close();}
    }
  }
}
