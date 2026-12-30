// Locked Windows dependencies. The SDK is acquired by its user from the npm registry.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildLauncher,installLocal} from './bridge/src/cli/manage.mjs';
import {bundledFastctxPath,probeFastctx} from './bridge/src/core/fastctx.mjs';
const exec=promisify(execFile);
const root=path.dirname(fileURLToPath(import.meta.url));
const lockDigests={deps:'ab5939b1ef26d78b3ac553aa88ef9a48b46f5976d8d2d738b9d90f4a1324bab8',acp:'3e3721aeec42958eeb4955fea52d27d16e9a7f768b28bd21f21f432bc720d6b0'};
const help={
  '2A':'依赖校验失败。请检查安装包是否完整，保留原密钥。',
  '2B':'Windows 启动器编译或自检失败。请核对系统 .NET Framework 4 和应用运行权限。',
  '2C':'本机搜索组件离线安装或自检失败。请确认使用官方 Windows x64 Node.js 24+，检查临时目录和应用运行权限。',
  '2D':'本机 ACP 依赖离线安装失败。请确认有足够空间，使用含 npm 的 Windows x64 Node.js 24+。',
  '2E':'本机 ACP 启动器或版本目录自检失败。请检查文件占用与应用运行权限。'
};
function problem(step,e){
  const err=String(e?.stderr||'').slice(0,4096).match(/\b(?:ENOTCACHED|EINTEGRITY|EACCES|ENOSPC|EPERM|ENOENT|ENOEXEC|ENAMETOOLONG|EBUSY|EBADPLATFORM|ETIMEDOUT|ELOCKVERIFY|EBADENGINE|EUSAGE)\b/)?.[0];
  const code=err||(/^(?:EPERM|EACCES|EBUSY|ENOSPC|ENOENT|ETIMEDOUT|ENAMETOOLONG)$/.test(e?.code)?e.code:e?.killed?'TIMEOUT':'');
  return Error('本机 [LOCAL-'+step+(code?'-'+code:'')+'] '+help[step]+' 原账号和回执保留。');
}
async function regular(file,max) {
  const s=await fs.lstat(file);
  if(!s.isFile()||s.isSymbolicLink()||!s.size||s.size>max)throw Error('bad file');
  return fs.readFile(file);
}
const sdk='https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.331.tgz';
const sdkDigest='sha512-ml/MPqgO95tG5zcApBFxEyoDk57d9htP09R8AtPbKPUCHpsobf84IjkN4zhGvQgk8zsA9dXoeMGrQcCc8gQE/w==';
async function sdkPackage(hash){
  const valid=b=>createHash('sha512').update(b).digest('hex')===hash;
  const local=process.env.LOCALAPPDATA;
  const files=[path.join(os.userInfo().homedir,'Downloads','claude-agent-sdk-0.3.331.tgz')];
  if(local&&path.isAbsolute(local))files.push(path.join(local,'npm-cache','_cacache','content-v2','sha512',hash.slice(0,2),hash.slice(2,4),hash.slice(4)));
  for(const file of files){
    try{const bytes=await regular(file,8*1024*1024);if(valid(bytes))return bytes}catch{}
  }
  console.log('  正在从 registry.npmjs.org 获取锁定的 Claude Agent SDK。');
  try{
    const result=await fetch(sdk,{signal:AbortSignal.timeout(29000),redirect:'error',credentials:'omit'});
    if(!result.ok||!result.body)throw Error();
    let size=0;const blocks=[];
    for await(const block of result.body){
      size+=block.length;if(size>8*1024*1024)throw Error();
      blocks.push(block);
    }
    const bytes=Buffer.concat(blocks);
    if(!valid(bytes))throw Error();
    return bytes;
  }catch{throw Object.assign(Error('registry'),{sdkFailure:true})}
}
async function populate(dir){
  const hashes=new Set();let external;
  for(const name of ['deps','acp']){
    const file=path.join(root,'bridge',name,'package-lock.json');
    const b=await regular(file,2*1024*1024);
    if(createHash('sha256').update(b).digest('hex')!==lockDigests[name])throw Error('lock changed');
    for(const [k,entry] of Object.entries(JSON.parse(b).packages)){
      if(!k||entry.dev||(entry.optional&&(name==='acp'||k!=='node_modules/@fastctx/win32-x64')))continue;
      if(!/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)||!entry.resolved.startsWith('https://registry.npmjs.org/'))throw Error('integrity missing');
      const digest=Buffer.from(entry.integrity.slice(7),'base64').toString('hex');
      if(entry.resolved===sdk&&entry.integrity===sdkDigest)external=digest;
      hashes.add(digest);
    }
  }
  if(!external||hashes.size!==106)throw Error('wrong release');
  const source=path.join(root,'offline');
  const info=await fs.lstat(source);
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('bad folder');
  const items=[...hashes].sort();
  for(const [i,h] of items.entries()){
    const bytes=h===external?await sdkPackage(h):await regular(path.join(source,String(i+1).padStart(3,'0')+'.tgz'),32*1024*1024);
    if(createHash('sha512').update(bytes).digest('hex')!==h)throw Error('package mismatch');
    const at=path.join(dir,'_cacache','content-v2','sha512',h.slice(0,2),h.slice(2,4));
    await fs.mkdir(at,{recursive:true});
    await fs.writeFile(path.join(at,h.slice(4)),bytes,{flag:'wx',mode:0o600});
  }
  await fs.writeFile(path.join(dir,'empty.npmrc'),'',{flag:'wx'});
}
export async function installBundle(options){
  let phase='2A',temp,tempRoot;
  const start=(code,label)=>{phase=code;console.log('  '+code+'  '+label+'…');};
  try{
    start('2A','校验随包依赖和指定版本的 Claude Agent SDK');
    tempRoot=await fs.realpath(os.tmpdir());
    temp=await fs.mkdtemp(path.join(tempRoot,'CindyPkg-'));
    await populate(temp);
    const run=async(directory,flags=[])=>{
      const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
      const env={};
      for(const [key,value] of Object.entries(process.env)){
        if(/^(?:SystemRoot|WINDIR|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|ProgramData|ComSpec|Path|PATHEXT|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|PROCESSOR_ARCHITECTURE|USERNAME|USERDOMAIN|OS)$/i.test(key))env[key]=value;
      }
      Object.assign(env,{npm_config_cache:temp,npm_config_offline:'true',npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_logs_max:'0',npm_config_userconfig:path.join(temp,'empty.npmrc')});
      await exec(process.execPath,[npm,'ci','--offline','--cache',temp,'--omit=dev',...flags,'--ignore-scripts','--no-audit','--no-fund','--no-update-notifier','--fetch-retries=0'],
        {cwd:directory,windowsHide:true,timeout:180000,env,maxBuffer:2*1024*1024});
    };
    start('2B','编译并自检 Windows 启动器');
    return await installLocal({...options,buildLauncher,
      installFastctx:async folder=>{
        start('2C','离线安装并测试本机搜索组件');
        await run(folder);
        await probeFastctx({fastctxPath:bundledFastctxPath(folder)});
      },
      installAcpDependencies:async folder=>{
        start('2D','离线安装 ACP 组件');
        await run(folder,['--omit=optional']);
        start('2E','自检 ACP 启动器和本机版本目录');
      }
    });
  }catch(e){if(e?.sdkFailure)throw Error('本机 [LOCAL-2A-SDK] 请检查 npm 官方源访问，或按说明补齐 SDK 后重试。个人密钥不变。');throw problem(phase,e);}
  finally{
    // Only this run's newly created scratch copy. The source archives remain in the extracted kit.
    if(temp&&path.dirname(temp)===tempRoot&&/^CindyPkg-[A-Za-z0-9_-]{6}$/.test(path.basename(temp))){
      try{
        const info=await fs.lstat(temp);
        if(info.isDirectory()&&!info.isSymbolicLink()&&await fs.realpath(temp)===temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:2});
      }catch{console.log('本次临时依赖副本尚未清理，不影响已完成的步骤。');}
    }
  }
}
