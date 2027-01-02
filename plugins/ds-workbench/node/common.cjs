'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const {createHash,randomUUID} = require('node:crypto');
const childProcess = require('node:child_process');
const MODELS = [{id:'deepseek-flash',name:'Claude 远程 · Flash'}, {id:'deepseek-v4-pro',name:'Claude 远程 · Pro'}];
const version = require('../ghost.json').version;
class Notice extends Error {}
const hash = text => createHash('sha256').update(text).digest('hex');
const home = () => os.userInfo().homedir;
const canonical = p => fs.realpathSync.native(p);
function brainOf(dir=__dirname) {
  let cur=dir;
  for(let i=0;i<7;i++){
    if(path.basename(cur).toLowerCase()==='cindy-brain')return cur;
    cur=path.dirname(cur);
  }
  return null;
}
const root = () => path.join(home(),'AppData','Local','Cindy-DS-Workbench',
  hash((brainOf()||__dirname).toLowerCase()).slice(0,20));
function folderId(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir))throw new Notice('请选择这台电脑上的项目文件夹。');
  const real=canonical(dir);
  const stat=fs.statSync(real,{bigint:true});
  if(!stat.isDirectory())throw new Notice('项目文件夹打不开。');
  return {real,key:hash([real.toLowerCase(),stat.dev,stat.ino,stat.birthtimeNs].join('|'))};
}
function windowsEnv(){
  const env={};
  for(const k of ['SystemRoot','WINDIR','COMSPEC','ProgramFiles','ProgramData','SystemDrive','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','PATH','PATHEXT','HOMEDRIVE','HOMEPATH','OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERDOMAIN','LANG','TERM','GIT_INSTALL_ROOT','JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','GOPATH','CARGO_HOME','RUSTUP_HOME','PYTHONUTF8']){
    if(process.env[k])env[k]=process.env[k];
  }
  env.GIT_TERMINAL_PROMPT='0';
  return env;
}
const winPS = () => path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function privateCall(operation,input='',retry=true){
  const scripts={
    read:"[Console]::Write([Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','User'))",
    seal:'$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',
    open:'try{$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))}catch{exit 65}'
  };
  if(process.platform!=='win32'||!Object.hasOwn(scripts,operation))throw new Notice('只能在 Windows 电脑上使用。');
  return new Promise((resolve,reject)=>{
    const code="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+scripts[operation];
    const child=childProcess.execFile(winPS(),['-NoProfile','-NonInteractive','-Command',code],{
      windowsHide:true,env:windowsEnv(),cwd:path.dirname(winPS()),timeout:10000,maxBuffer:4*1024*1024
    },(err,out)=>{
      if(!err)return resolve(out.trim());
      // 仅对无副作用的 DPAPI 子进程异常终止做一次原样重试。正常报错和超时直接停止。
      if(retry&&operation!=='read'&&!err.killed&&Number.isInteger(err.code)&&
         [0xc0000005,0xe0434352].includes(err.code>>>0)){
        setTimeout(()=>resolve(privateCall(operation,input,false)),250);
        return;
      }
      const error=new Notice('Windows 的加密功能暂时用不了，没法读取或保存账号。');
      if(operation==='open'&&err.code===65&&!err.killed)error.code='UNSEAL_FAILED';
      reject(error);
    });
    child.stdin.on('error',()=>{}); child.stdin.end(input);
  });
}
const seal = str => privateCall('seal',Buffer.from(str).toString('base64'));
const unseal = async str => Buffer.from(await privateCall('open',str),'base64').toString('utf8');
function atomic(file,body) {
  const dir=path.dirname(file);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.lstatSync(dir).isSymbolicLink())throw new Notice('保存记录的文件夹是快捷链接，不能用。');
  const tmp=path.join(dir,'.ds-'+randomUUID()+'.tmp');
  fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
  try{fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
const validKey = s => typeof s==='string'&&/^[\x21-\x7e]{10,512}$/.test(s);
async function apiKey(dir){
  if(dir!==undefined&&dir!==null){
    if(!path.isAbsolute(dir))throw new Notice('账号文件夹不对。');
    const file=path.join(dir,'ds-user.dat');
    if(!fs.existsSync(file))return '';
    const v=await unseal(fs.readFileSync(file,'utf8'));
    return validKey(v)?v:'';
  }
  const primary=path.join(root(),'primary');
  if(fs.existsSync(path.join(primary,'ds-user.dat')))return apiKey(primary);
  const key=process.env.DEEPSEEK_API_KEY || await privateCall('read');
  return validKey(key)?key:'';
}
async function saveKey(dir,key){
  if(!dir||!path.isAbsolute(dir)||!validKey(key))throw new Notice('请填正确的 DeepSeek 密钥（API Key）。');
  atomic(path.join(dir,'ds-user.dat'),await seal(key));
}
function clip(text,max=12000){
  const buf=Buffer.from(String(text));
  if(buf.length<=max)return buf.toString();
  return buf.subarray(0,Math.max(0,max-40)).toString('utf8').replace(/\ufffd$/,'')+'\n…（超出上限，已截断）';
}
const sensitivePattern=/(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)|\b(?:sk-(?:ant-|proj-)?[a-z0-9_-]{15,}|gh[pousr]_[a-z0-9_]{15,}|github_pat_[a-z0-9_]{15,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{12,})|(?:^|\s)(?:authorization\s*:\s*|bearer\s+)[a-z0-9_.:\/+-]{6,}|(?:^|\n)\s*(?:set-cookie|cookie)\s*:|(?:password|passwd|private_key|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|口令|密码|令牌)["']?\s*[:=]\s*["']?[^\s"'<>]{5,}|https?:\/\/[^\s\/@]+:[^\s\/@]+@|\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})/im;
const contactPattern=/(?<email>(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})|(?<phone>(?<!\d)1[3-9]\d{9}(?!\d))/i;
const contactOnly=reason=>reason==='邮箱地址'||reason==='疑似手机号的 11 位数字';
const privateText=/(?:(?<invite>\bDS6\.[\w-]{32,}|\bCINDY-(?:INVITE|OK)\s+)|(?:^|\s)ssh-ed25519\s+AAAA|(?:^|[\s'"=\\/])(?:\.env(?:\.\w+)?|\.ssh|id_(?:rsa|ed25519)|\.netrc|\.npmrc|\.aws|\.gnupg)(?:$|[\s'"/\\])|(?:\b(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY)\b|(?:api|client|access|refresh)[_-]?(?:secret|token|key)|(?:密码|验证码)(?!是(?:怎么|如何)生成的[？?。]?(?:$|["'\n]))|口令|密钥|令牌)["']?\s*(?::|：|=|是)\s*["']?[^\s"'<>]{4,}|(?<identity>(?:^|[^\w])(?:\d{17}[\dxX])(?:[^\w]|$))|-----BEGIN (?!PUBLIC KEY)|\b(?:internal only|confidential(?![ \t]+computing\b)|do not share)\b|不得外传|禁止外传|内部机密|涉及隐私)/i;
// Personal sessions transfer task text verbatim, including contact details and
// source identifiers. Protect live authentication material separately from prose.
const taskSecrets=(key,personal)=>personal?Object.assign([key],{personal:true}):[key];
const authMaterial=/(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)|\b(?:DS6\.[\w-]{32,}|CINDY-(?:INVITE|OK)\s+|sk-(?:ant-|proj-)?[a-z0-9_-]{15,}|gh[pousr]_[a-z0-9_]{15,}|github_pat_[a-z0-9_]{15,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{12,}|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})|\b(?:bearer(?!\s+(?:authentication|authorization|token|scheme|headers?|credentials?)(?:\s|[,.;:]|$))|authorization\s*:\s*(?:basic|bearer))\s+[a-z0-9_.:\/+-]{6,}|(?:^|\n)\s*(?:set-cookie|cookie)\s*:\s*[^\s=;]+=[^\s;]+|[a-z][a-z0-9+.-]{1,18}:\/\/[^\s\/@:]+:(?!\$\{[^}]+\}@|\{[^}]+\}@|<[^>]+>@|%s@)[^\s\/@]+@)/i;
const secretKey=/(?:^|[^a-z0-9])[\w$-]{0,40}(?:password|passwd|pwd|private_key|secret|token|api[_-]?key|口令|密码|令牌|密钥)["']?/i;
const assignment=new RegExp('('+secretKey.source+/[ \t]*(?::|=(?!=|>))[ \t]*/.source+')'+
  /(?:"((?:\\[^\r\n]|[^"\\\r\n])*)"|'((?:\\[^\r\n]|[^'\\\r\n])*)'|([^\s,;'"{}()<>]+))/.source,'gi');
const placeholder=v=>/^(?:undefined|null|optional|true|false|your[_-].*|example|placeholder|changeme|[*]+)$/i.test(v);
// Configuration scalars are data, even when they look like function calls.
// A Java property consumes a logical line. Only structured formats give a
// comma a structural meaning, and only outside a quoted value.
function* configValues(text,file){
  const properties=/\.properties(?:\.|$)/i.test(file);
  const yaml=/\.ya?ml(?:\.|$)/i.test(file);
  const json=/\.json[c5]?(?:\.|$)/i.test(file),toml=/\.toml(?:\.|$)/i.test(file);
  const sep=properties?/(?:[ \t]*[=:][ \t]*|[ \t]+)/:json?/\s*:\s*/:/[ \t]*[=:][ \t]*/;
  const rule=new RegExp(secretKey.source+sep.source,'gi');
  const quoted=/"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:''|\\[^\r\n]|[^'\\\r\n])*'/y;
  const triple=/"""(?:\\[\s\S]|"(?!")|""(?!")|[^"\\])*"""|'''[\s\S]*?'''/y;
  const plain=/[^\r\n]*/y,field=/[^,\r\n}\]]*/y;
  while(rule.exec(text)){
    const start=rule.lastIndex;
    const prefix=yaml?text.slice(text.lastIndexOf('\n',start-1)+1,start):'';
    const structured=json||toml||yaml&&prefix.includes('{');
    quoted.lastIndex=triple.lastIndex=start;
    const multi=toml&&triple.exec(text);
    const token=multi||(structured||yaml)&&quoted.exec(text);
    let end;
    if(token)end=start+token[0].length;
    else{
      const value=structured?field:plain;
      value.lastIndex=start;value.exec(text);end=value.lastIndex;
      if(properties||yaml&&!structured){
        const indent=yaml?/^[ \t]*/.exec(prefix)[0].length:0;
        while(end<text.length){
          const next=end+(text.startsWith('\r\n',end)?2:1);
          if(properties){
            let p=end;while(p>start&&text[p-1]==='\\')p--;
            if((end-p)%2===0)break;
          }else{
            let p=next;while(text[p]===' '||text[p]==='\t')p++;
            if(p-next<=indent&&p<text.length&&!/[\r\n]/.test(text[p]))break;
          }
          plain.lastIndex=next;plain.exec(text);end=plain.lastIndex;
        }
      }
    }
    rule.lastIndex=end;
    const v=text.slice(start,end);
    if(token){
      const n=multi?3:1,content=v.slice(n,-n);
      if(content&&!placeholder(content))yield {start:start+n,end:end-n,v:content};
    }else if(v&&!placeholder(v))yield {start,end,v};
  }
}
function sourceAssignment(v,prefix,tail){
  if(/["']$/.test(prefix))return false;
  if(/^\/[\w.-]+(?:\/[\w.-]+)+$/.test(v))return true;
  if(!/^[a-z_$][\w$]*(?:\??\.[a-z_$][\w$]*)*$/i.test(v))return false;
  if(/^\s*[(\[]/.test(tail))return true;
  if(/^(?:process\.env|os\.(?:environ|getenv)|import\.meta\.env)(?:\.[\w$]+)*$/i.test(v))return true;

  if(/(?:^|[^\w$])(?:const|let|var|val|final)\s+[\w$]*\s*=\s*$/i.test(prefix))return true;
  if(/[(,]\s*[\w$]+\s*=\s*$/.test(prefix)&&/^\s*[,)]/.test(tail))return true;
  if(/[\w$]\.[\w$]+\s*=\s*$/.test(prefix)&&/^\s*;/.test(tail))return true;
  // A bare dotted expression in a source file may use any identifier.
  return v.includes('.')&&/(?:^|[^\w$.])[\w$]+\s*=\s*$/.test(prefix)&&
    (/^\s*(?:[;,)\]}#]|$)|^[ \t]*\r?\n/.test(tail)||/\s=\s+$/.test(prefix));
}
// Detection and display must parse the exact same span. Stopping at the
// first punctuation can leak the rest of the value or let an edit hit it.
function assignedValue(all,key,dq,sq,plain,offset,whole){
  const v=dq??sq??plain;
  if(!v||v.includes(hiddenValue))return;
  if(placeholder(v))return;
  if(plain!==undefined){
    const end=offset+all.length;
    // Escaped newlines in serialized tool arguments separate source lines.
    const expression=v.split(/\\[rnt]/,1)[0];
    if(sourceAssignment(expression,whole.slice(Math.max(0,offset-40),end-v.length),whole.slice(end,end+48)))return;
  }
  if(v.length>=8&&/[a-z]/i.test(v)&&/[\d+/@!=%$#^&*~?:\\-]/.test(v))return v;
}
// Parse the same spans for tool output, pasted logs, edits and plain source.
// DB fields may arrive one per line or one literal per field in concatenated
// source. A semicolon inside quotes belongs to the value.
const connectionAuth=/\b(?:db[._-])?(?:password|pwd|passwd|account[ _-]?key|sharedaccess(?:key|signature)|access[ _-]?token|client[ _-]?secret)[ \t]*=(?!=|>)[ \t]*/i;
const dbField=/\b(?:db[._-])?(?:server|driver|dsn|address|host|port|data[ _-]?source|initial[ _-]?catalog|database|user(?:[ _-]?(?:id|name))?|uid|encrypt|trustservercertificate|provider|integrated[ _-]?security|accountname)[ \t]*=(?!=|>)/i;
// Connection providers can introduce new keys. Treat a sequence of
// assignments as a record, without depending on every provider's spelling.
const fieldList=/(?:^|[\s;"'\x60])[\w.-][\w .-]{0,46}=[^;\r\n]*;[ \t]*[\w.-][\w .-]{0,46}=(?!=|>)/;
const firstField=/^[ \t;]*[\w.-][\w .-]{0,46}=(?!=|>)/;
const connectionLiteral=/"(?:\\[^\r\n]|""|[^"\\\r\n])*"|'(?:''|\\[^\r\n]|[^'\\\r\n])*'|\x60(?:\\[^\r\n]|[^\x60\\\r\n])*\x60/g;
// ODBC escapes a closing brace as }}. Quotes can also be escaped by
// the surrounding programming language or by log serialization.
const dbValue=new RegExp('('+connectionAuth.source+')'+
  /(\{(?:}}|[^}])*(?:}|$)|\\".*?\\"(?=[ \t]*(?:;|$))|"".*?""(?=[ \t]*(?:;|$))|"(?:\\.|""|[^"\\])*"|'(?:''|\\.|[^'\\])*'|[^;]*)/.source,'gi');
function coverConnections(input,hide=()=>hiddenValue,config=false){
  if(!connectionAuth.test(input))return input;
  const hasDelimiters=input.includes(';');
  return input.replace(/[^\r\n]+/g,(line,offset)=>{
    if(!connectionAuth.test(line))return line;
    const near=input.slice(Math.max(0,offset-512),offset+line.length+512);
    const database=config&&hasDelimiters||dbField.test(near)||fieldList.test(line);
    // Treat each field literal independently. The separator may occur
    // at either end of this literal, in another literal or on another line.
    const clean=line.replace(connectionLiteral,lit=>{
      const raw=lit.slice(1,-1);
      if(!connectionAuth.test(raw))return lit;
      // Markdown can quote a source declaration. Only a complete member
      // access with an optional empty fallback goes on to the code checks.
      if(!config&&lit[0]==='\x60'&&/^\s*(?:const|let|var)\s+[\w$]+\s*=\s*[a-z_$][\w$]*(?:\??\.[a-z_$][\w$]*)+(?:\s*(?:\?\?|\|\|)\s*(?:""|''))?\s*;\s*$/i.test(raw))return lit;
      if(!firstField.test(raw)&&!dbField.test(raw)&&!fieldList.test(raw))return lit;
      const field=connectionAuth.exec(raw);
      if(field.index+field[0].length===raw.length)return lit;
      return lit[0]+hide(raw)+lit[0];
    });
    return clean.replace(dbValue,(all,key,value,index)=>{
      if(!value||value===hiddenValue||value==='""'||value==="''")return all;
      const end=index+all.length,prefix=clean.slice(Math.max(0,index-80),index+key.length);
      const term=value.trim().split(/(?:[([]|\s*(?:\?\?|\|\|)\s*(?:""|'')\s*$)/,1)[0];
      // In a DB record "Password = dev.example" is data regardless of
      // whitespace. Only actual code context can override the record.
      const declaration=/\b(?:const|let|var|val|final|string)\s+\w+\s*=\s*$/i.test(prefix)||/\w\.\w+\s*=\s*$/.test(prefix);
      const member=/^([a-z_$][\w$]*)\??\./i.exec(term);
      const related=member&&!/\b(?:database|uid|user id|initial catalog|driver|dsn)\s*=/i.test(clean)&&
        clean.slice(Math.max(0,index-512),index).split(';').some(field=>{
          // Read and search can prefix the first assignment with a path
          // and line number. Match the identifier just before '='.
          const name=/([a-z_$][\w$]*)\s*$/i.exec(field.slice(0,field.indexOf('=')))?.[1];
          const rhs=field.slice(field.indexOf('=')+1).trim();
          return name&&(rhs===member[1]+'.'+name||rhs===member[1]+'?.'+name);
        });
      if(!config&&(!database||declaration||related)&&sourceAssignment(term,prefix,clean.slice(index+key.length+term.length,end+6)))return all;
      if(!database){
        if(clean[end]!==';')return all;
        if(!/(?:^|;)[ \t]*$/.test(clean.slice(0,index))&&!/^(?:["']|.*[!@#$%])/.test(value))return all;
      }
      return key+hide(value);
    });
  });
}
function credential(text,envelope){
  if(authMaterial.test(text)||!envelope&&coverConnections(text)!==text)return true;
  for(const hit of text.matchAll(assignment)){
    if(assignedValue(...hit,hit.index,text))return true;
  }
  return false;
}
// 只返回固定类别，避免把命中值、路径或上下文放进任务记录。
function sensitiveReason(v,secrets=[],envelope=false){
  if(secrets.some(s=>s&&s.length>8&&v.includes(s)))return '凭据';
  if(secrets.personal)return credential(v,envelope)?'凭据':'';
  // 先检查整段高风险内容，避免前面的邮箱遮住后面的凭据。
  const marked=privateText.exec(v);
  if(marked?.groups.identity)return '疑似身份证号';
  if(marked?.groups.invite)return '接入邀请或配对信息';
  if(marked||sensitivePattern.test(v))return '凭据、私密路径或保密标记';
  const hit=contactPattern.exec(v);
  return !hit?'':hit.groups.email?'邮箱地址':'疑似手机号的 11 位数字';
}
// Inspect the actual argument strings, including embedded newlines. The
// outer JSON still needs key/value and token checks. Its quotation marks
// are transport syntax, not connection-string literals in the user's code.
function toolReason(args,secrets=[],serialized=JSON.stringify(args)){
  let reason=sensitiveReason(serialized,secrets,true);
  if(!reason||contactOnly(reason)){
    JSON.stringify(args,(key,v)=>{
      if(typeof v==='string'){
        const inner=sensitiveReason(v,secrets);
        if(inner&&(!reason||!contactOnly(inner)))reason=inner;
      }
      return v;
    });
  }
  return reason;
}
const sensitive=(v,secrets)=>!!sensitiveReason(v,secrets);
// 混合命中时保留原文交由现有高风险检查拒绝，不能先替换掉凭据的一部分。
function redactContacts(text,secrets=[]){
  if(!contactOnly(sensitiveReason(text,secrets)))return text;
  return text.replace(new RegExp(contactPattern.source,'gi'),(_,email)=>email?'[邮箱已脱敏]':'[疑似手机号已脱敏]');
}
const maskedContact=/\[(?:邮箱|疑似手机号)已脱敏\]/;
const contacts=text=>text.match(new RegExp(contactPattern.source,'gi'))||[];
const privatePath=v=>/(?:^|[\\/])(?:\.env(?:\.(?!(?:example|sample|template|dist)(?:$|[\\/]))[^\\/]*)?|\.ssh|\.gnupg|\.aws|\.cindy-ssh-files|\.npmrc|\.netrc|id_(?:ed25519|rsa)|.*\.(?:pem|p12|pfx|key)|Cindy-DS-Workbench|Cindy-Irvine-[^\\/]+)(?:$|[\\/])/i.test(v);
function today(now=new Date()){return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');}
const hiddenValue='〔凭据已隐藏〕';
// Filter before paging, searching or taking log excerpts. The fingerprint is
// local: it lets a targeted edit prove that no hidden value changed or moved
// into the clear. Never send the values, their hashes, or the source map.
function visibleMaterial(input,secrets=[],file=''){
  const config=/(?:\.(?:properties|ya?ml|json[c5]?|toml|ini|cnf|conf|config|xml|cfg|env)(?:\.[\w-]+)*|[\\/]\.env)$/i.test(file);
  if(!secrets.personal||!config&&!sensitiveReason(input,secrets))return {text:input};
  const digest=createHash('sha256');
  let count=0;
  const hide=value=>{
    digest.update(JSON.stringify([++count,value]));
    return hiddenValue;
  };
  let text=coverConnections(input,hide,config);
  if(config){
    const parts=[];let pos=0;
    for(const {start,end,v} of configValues(text,path.basename(file))){
      parts.push(text.slice(pos,start),v.replace(/[^\r\n]+/g,hide));
      pos=end;
    }
    if(pos)text=parts.join('')+text.slice(pos);
    if(!count&&!sensitiveReason(text,secrets))return {text};
  }
  for(const value of secrets)if(value&&value.length>8&&text.includes(value))text=text.replaceAll(value,hide);
  text=text.replace(/-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)[\s\S]*?(?:-----END [A-Z ]+-----|$)/gi,block=>{
    hide(block);return block.replace(/[^\r\n]+/g,hiddenValue);
  }).replace(/\bCINDY-(?:INVITE|OK)\s+[^\r\n]*/gi,hide)
    .replace(/((?:^|[\r\n])\s*(?:set-cookie|cookie)\s*:\s*)([^\r\n]+)/gi,(_,p,v)=>p+hide(v))
    .replace(/(\b(?:bearer|authorization\s*:\s*basic)\s+)([^\s"',;<>]+)/gi,(_,p,v)=>p+hide(v))
    .replace(/([a-z][a-z0-9+.-]{1,18}:\/\/)([^\s\/@:]+:[^\s\/@]+)@/gi,(_,p,v)=>p+hide(v)+'@')
    .replace(new RegExp(authMaterial.source,'gi'),hide);
  text=text.replace(assignment,(...args)=>{
    const v=assignedValue(...args);
    if(!v)return args[0];
    const quote=args[2]!==undefined?'"':args[3]!==undefined?"'":'';
    return args[1]+quote+hide(v)+quote;
  });
  // Unrecognised formats that still trigger the original detector cannot
  // be edited. Do not turn a partial match into a false receipt.
  if(!count||sensitiveReason(text,secrets))return {text:hiddenValue,opaque:true};
  return {text,fingerprint:digest.digest('hex')};
}
module.exports={hiddenValue,coverConnections,visibleMaterial,Notice,MODELS,version,hash,root,brainOf,folderId,windowsEnv,winPS,seal,unseal,atomic,apiKey,saveKey,validKey,clip,taskSecrets,sensitive,sensitiveReason,toolReason,contactOnly,redactContacts,maskedContact,contacts,privatePath,today};
