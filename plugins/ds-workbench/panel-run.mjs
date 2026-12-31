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
    if(!isDeepStrictEqual(options,request))throw new Error('配对信息已变化，请刷新向导。');
    await wizard(home,{...overrides,panel:request});
  });
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href.toLowerCase()===import.meta.url.toLowerCase()) {
  const raw=process.env.CINDY_PUBLIC_PAIRING;
  delete process.env.CINDY_PUBLIC_PAIRING;
  process.title='Cindy | DS SSH';
  try {
    if(!raw||raw.length>2048)throw Error('请从 Cindy 向导启动。');
    const plan=JSON.parse(raw);
    console.log('请由本人操作。请先暂停屏幕共享，勿转发密钥口令、登录链接或登录码。');
    if(plan.action==='finish')console.log('若官方网页给出登录码，请按提示粘贴到当前窗口。登录完成后会自动继续。\n');
    await perform(os.userInfo().homedir,plan);
  } catch(error) {
    process.exitCode=exitFor(error);
    console.error('\n未完成  '+diagnosis.explain(error));
    if(process.stdin.isTTY) {
      const io=createInterface({input:process.stdin,output:process.stdout});
      try {await io.question('按回车返回 Cindy。');} finally {io.close();}
    }
  }
}
