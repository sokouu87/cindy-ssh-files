'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {checkTool}=require('./mcp.cjs');
const {Notice,winPS,windowsEnv,clip,privatePath,sensitive,sensitiveReason,contactOnly,contacts,hash,folderId,atomic}=require('./common.cjs');
const schema=(name,description,properties,required=[])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}});
const str=description=>({type:'string',description});
const int=description=>({type:'integer',description});
const filename=str('项目内的相对文件路径');
const readTools=[
  schema('list_files','列出某个项目子目录中的名称。默认根目录。',{path:str('相对目录')}),
  schema('read_file','读取 UTF-8 文本。返回行号和文件指纹。',{path:filename,start:int('起始行，默认 1'),lines:int('行数，默认 180')},['path']),
  schema('search_text','在指定项目子目录递归搜索纯文本，跳过依赖和版本库。',{query:str('区分大小写的字面量'),path:str('相对目录')},['query'])
];
const writeTools=[
  schema('write_file','新建 UTF-8 文件，也可用 read_file 返回的 sha256 覆盖旧文件。',{path:filename,content:str('文件全文'),sha256:str('旧文件指纹，新建时省略')},['path','content']),
  schema('edit_file','替换文件中唯一匹配的一段文本。保留换行符。',{path:filename,old_text:str('精确的原文，不含行号'),new_text:str('替换内容，可空')},['path','old_text','new_text']),
  schema('terminal','在当前项目运行非交互 Windows PowerShell 命令，可以构建、测试、使用本地 CLI。请用完整命令名。',{command:str('PowerShell 命令'),timeout_seconds:int('最长秒数，默认 90，最高 600')},['command'])
];
const mcpTools=[
  schema('lookup_tools','查找本任务关联的 Cindy MCP 工具。输入具体编号看参数。',{find:str('关键词、工具名或编号')}),
  schema('call_tool','按已获取的说明调用 Cindy 授权工具，严格遵守参数定义。',{id:str('来自 lookup_tools 的工具编号'),arguments:{type:'object',description:'实际工具参数'}},['id','arguments'])
];
const askTool=schema('ask_adviser','遇到实质技术分歧、卡壳、需要高难判断或用户明确要求时，向已授权的 Claude 顾问请教一次。只发最少的脱敏问题和必要证据。它无操作权限。',{
  reason:{type:'string',enum:['difficult','stuck','requested']},question:str('精简问题、事实、分歧和已排除选项。禁止凭据、路径、个人资料及无关正文。'),
  evidence_ids:{type:'array',items:{type:'string'},maxItems:3,description:'可选，只选本轮结果编号 E1 等。仅送每段前 1200 字节。'}
},['reason','question']);
const papersTools=[
  schema('lookup_papers','联网查 Crossref。输入单条 DOI 或简短英文检索词，每次至多 5 条，返回本轮可引用的 P 编号、登记题名、年份和 DOI。禁止提交本地路径、文档原文或个人信息。',{query:str('公开关键词、正式题名或一条 DOI，最多 180 字符')},['query']),
  schema('save_references','用户要求写文献时，按本轮 Crossref 编号追加登记信息到项目内的 .md 或 .txt 文档，保留原文，跳过已有 DOI。',{path:filename,ids:{type:'array',items:{type:'string'},maxItems:20}},['path','ids'])
];
function definitions({plan,mcp,advice,literature}){
  if(literature&&!plan)return [...readTools,...papersTools];
  return [...readTools,...(plan?[]:writeTools),...(mcp&&!plan?mcpTools:[]),...(advice?[askTool]:[])];
}
const doiPattern=/^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i;
async function lookupPapers(query,{signal,request=fetch,papers,secrets}){
  const q=allowedText(query,2,180).trim().replace(/^https:\/\/doi\.org\//i,'');
  const byDoi=doiPattern.test(q);
  if(q.length<2||privatePath(q)||sensitive(q,secrets)||(!byDoi&&/[\r\n\\\/:@<>{}=\[\]]/.test(q)))
    throw new Notice('只可提交公开检索词、论文题名或一个 DOI。');
  const url=new URL('https://api.crossref.org/works');
  url.searchParams.set(byDoi?'filter':'query.bibliographic',byDoi?'doi:'+q:q);
  url.searchParams.set('rows','5');
  url.searchParams.set('select','DOI,title,author,published,container-title');
  const res=await request(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(16000)]),headers:{Accept:'application/json'}});
  if(!res.ok){await res.body?.cancel();throw new Notice('Crossref 查询失败（HTTP '+res.status+'），本次未取得可核实条目。');}
  const rows=(await res.json())?.message?.items;
  if(!Array.isArray(rows))throw new Notice('Crossref 未返回有效记录。');
  const results=[];
  const plain=s=>typeof s==='string'?s.replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim():'';
  for(const item of rows.slice(0,5)){
    const doi=plain(item?.DOI).toLowerCase(),title=Array.isArray(item?.title)?plain(item.title[0]):'',year=item?.published?.['date-parts']?.[0]?.[0];
    if(!doiPattern.test(doi)||doi.length>180||(byDoi&&doi!==q.toLowerCase())||!title||title.length>750||!Number.isInteger(year)||year<1000||year>9999)continue;
    const author=plain(item.author?.[0]?.family||item.author?.[0]?.name),journal=plain(item['container-title']?.[0]);
    const entry={doi,title,year,author:author.slice(0,100),journal:journal.slice(0,180)};
    if(sensitive(JSON.stringify(entry),secrets))continue;
    const prior=[...papers.values()].find(x=>x.doi===doi);
    if(!prior){entry.id='P'+(papers.size+1);papers.set(entry.id,entry);}
    results.push(prior||entry);
  }
  return {ok:true,text:JSON.stringify({source:'Crossref',results})};
}
function referenceArgs(args,papers){
  const file=allowedText(args.path,1,2048);
  if(!/\.(?:md|txt)$/i.test(file)||!Array.isArray(args.ids)||!args.ids.length||args.ids.length>20||
    args.ids.some(id=>!papers.has(id)))throw new Notice('请先查询 Crossref，只能选择本轮返回的 P 编号，并指定 .md 或 .txt 文件。');
  return {path:file,items:[...new Set(args.ids)].map(id=>papers.get(id))};
}
function citation(p){
  const escape=s=>s.replace(/[\\\x60*_[\]<>!]/g,'\\$&');
  return '- '+[p.author,p.title,p.journal,String(p.year)].filter(Boolean).map(escape).join('. ')+'. DOI '+p.doi+' (Crossref)';
}
const allowedText=(x,min=1,max=180000)=>{
  if(typeof x!=='string'||x.length<min||x.length>max||x.includes('\0'))throw new Notice('工具文本参数不完整或过长。');
  return x;
};
class PathIssue extends Notice {
  constructor(code,message){super(message);this.code=code;}
}
function resolveInside(project,relative='.',create=false){
  const root=project.real;
  if(folderId(root).key!==project.key)throw new Notice('项目根目录已经变化。请新建任务。');
  const p=allowedText(relative,1,2048);
  if(privatePath(p))throw new PathIssue('PRIVATE_PATH','已拦截私密路径，本轮停止。');
  // 只兼容完整盘符路径，不能借用当前盘符、设备命名空间、数据流或父目录。
  const drive=/^[A-Za-z]:[\\/]/.test(p);
  if((path.isAbsolute(p)&&!drive)||(drive?p.slice(2):p).includes(':')||
     p.split(/[\\/]/).some(x=>x==='..'||(x!=='.'&&/[. ]$/.test(x))))
    throw new PathIssue('PATH_FORMAT','请使用当前项目内的普通相对路径，不含上级目录或特殊路径。');
  const rel=path.relative(root,path.resolve(root,p));
  if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))
    throw new PathIssue('OUTSIDE_PROJECT','目标在当前项目外，未访问。请核实项目根目录或请用户切换项目。不要换工具绕过。');
  const target=path.resolve(root,rel);
  let cur=root;
  for(const part of rel.split(path.sep).filter(Boolean)){
    cur=path.join(cur,part);
    try{const st=fs.lstatSync(cur);if(st.isSymbolicLink()||(st.isFile()&&st.nlink>1))throw new PathIssue('LINK_PATH','链接文件不能用内置文件工具访问。');}
    catch(e){if(create&&e.code==='ENOENT')break;throw e;}
  }
  return target;
}
function read(file,max=2*1024*1024){
  const st=fs.statSync(file);
  if(st.isDirectory())throw new Notice('该路径是目录，请用 list_files 查看。');
  if(!st.isFile()||st.size>max)throw new Notice('请选择不超过 2 MiB 的文本文件。');
  const buf=fs.readFileSync(file);
  if(buf.includes(0))throw new Notice('无法读取二进制文件。');
  const text=buf.toString('utf8');
  if(!Buffer.from(text).equals(buf))throw new Notice('仅支持 UTF-8，已保留原文件。');
  return text;
}
function search(project,p,q){
  const rows=[],pending=[resolveInside(project,p||'.')];let count=0,bytes=0;
  while(pending.length&&count<3000&&bytes<16*1024*1024&&rows.length<100){
    const dir=pending.pop();
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      if(++count>3000||bytes>=16*1024*1024||rows.length>=100)break;
      if(ent.isSymbolicLink()||privatePath(ent.name)||['.git','node_modules','dist','build','.venv','target','.codex','.agents','.codegraph'].includes(ent.name))continue;
      const f=path.join(dir,ent.name);
      if(ent.isDirectory()){pending.push(f);continue;}
      if(!ent.isFile())continue;
      try{
        const st=fs.lstatSync(f);if(st.nlink>1||st.size>300000||st.isSymbolicLink())continue;
        bytes+=st.size;const txt=read(f,300000);
        if(!txt.includes(q))continue;
        const lines=txt.split(/\r?\n/);
        for(let i=0;i<lines.length&&rows.length<100;i++)if(lines[i].includes(q))rows.push(path.relative(project.real,f)+':'+(i+1)+' '+clip(lines[i],500));
      }catch{}
    }
  }
  return (rows.join('\n')||'未发现匹配')+((pending.length||count>=3000||rows.length>=100||bytes>=16*1024*1024)?'\n（达到扫描上限，可缩小目录）':'');
}
function runPowerShell(project,command,seconds,signal){
  signal.throwIfAborted();
  if(folderId(project.real).key!==project.key)throw new Notice('项目目录已变化。');
  const timeout=Math.min(600,Math.max(1,Number.isFinite(seconds)?seconds:90))*1000;
  // PS 5.1 把重定向的原生 stderr 包装成 NativeCommandError。仅让 cmdlet 默认遇错停止。
  // 常见的 $p = Start-Process -Wait -PassThru 不更新 LASTEXITCODE。
  // 仅检查明确赋值且已退出的 Process 对象，绝不按命令输出里的字符串推断成败。
  const checks=[];
  for(const [,variable,options] of command.matchAll(/(?:^|[;\n])\s*(\$[a-z_][a-z0-9_]*)\s*=\s*Start-Process\b([^;\r\n]*)/gi)){
    if(/-Wait\b/i.test(options)&&/-PassThru\b/i.test(options))
      checks.push('if ('+variable+' -is [Diagnostics.Process] -and '+variable+'.HasExited -and '+variable+'.ExitCode -ne 0) {exit '+variable+'.ExitCode}');
  }
  const errors=/(?:2|\*)>/.test(command)?"$PSDefaultParameterValues['*:ErrorAction']='Stop'":"$ErrorActionPreference='Stop'";
  const source="$ProgressPreference='SilentlyContinue'; "+errors+"; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding;\n"+command+'\n'+checks.join('\n')+"\nif ($null -ne $LASTEXITCODE) {exit $LASTEXITCODE}";
  return new Promise((resolve,reject)=>{
    const child=spawn(winPS(),['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{cwd:project.real,env:windowsEnv(),windowsHide:true,stdio:['ignore','pipe','pipe']});
    let size=0,lost=false,timeoutHit=false,closed=false;const chunks=[];
    function append(bytes){if(size<512000)chunks.push(bytes.subarray(0,512000-size));size+=bytes.length;if(size>512000)lost=true;}
    child.stdout.on('data',append);child.stderr.on('data',append);
    const stop=()=>{
      if(!child.pid||closed)return;
      const killer=spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',env:windowsEnv()});
      killer.once('error',()=>child.kill());killer.once('exit',code=>{if(code&&!closed)child.kill();});
    };
    signal.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(()=>{timeoutHit=true;stop();},timeout);
    const cleanup=()=>{closed=true;clearTimeout(timer);signal.removeEventListener('abort',stop);};
    child.once('error',()=>{cleanup();reject(new Notice('Windows PowerShell 无法启动。'));});
    child.once('close',code=>{
      cleanup();
      const body=Buffer.concat(chunks).toString('utf8');
      const data=body.length>18000?body.slice(0,8500)+'\n…截断…\n'+body.slice(-8500):body;
      const label=timeoutHit?'命令已超时':/\bStart-Process\b/i.test(command)&&!checks.length?'PowerShell exit '+code+'（仅外层，子进程须核对 ExitCode）':'exit '+code;
      resolve({ok:code===0&&!timeoutHit&&!signal.aborted,exit:code,text:label+'\n'+data+(lost?'\n（达到 500 KiB 采集上限）':'')});
    });
  });
}
function describe(name,args,bridge){
  if(name==='lookup_papers')return {title:'Crossref · 核对文献',kind:'search',rawInput:{query:args.query}};
  if(name==='save_references')return {title:'追加已核对文献',kind:'edit',rawInput:{file_path:args.path,content:args.items.map(citation).join('\n')}};
  const desc={list_files:['List','search'],read_file:['Read','read'],search_text:['Search','search'],edit_file:['Edit','edit'],write_file:['Write','edit'],terminal:['PowerShell','execute'],lookup_tools:['查找 Cindy 工具','search'],ask_adviser:['征询尔湾 Claude','think']};
  if(name==='call_tool'){
    const tool=bridge.get(args.id);
    if(!tool||!args.arguments||Array.isArray(args.arguments)||typeof args.arguments!=='object')throw new Notice('先查找并选择有效工具及参数。');
    checkTool(tool.name,args.arguments);
    return {title:tool.name,kind:({Bash:'execute',Read:'read',Write:'edit',Edit:'edit'})[tool.name]||'other',rawInput:args.arguments};
  }
  if(!Object.hasOwn(desc,name))throw new Notice('本轮未开放该工具。');
  const [title,kind]=desc[name];
  const rawInput=args.path?{...args,file_path:args.path}:args;
  return {title,kind,rawInput};
}
function fileChange(name,args,was){
  if(name==='write_file'){
    if(was!==null&&hash(was)!==args.sha256)throw new Notice('已有同名文件，请先读取、核对指纹后再覆盖。');
    return allowedText(args.content,0);
  }
  if(was===null)throw new Notice('原文件不存在。');
  const normalized=was.replace(/\r\n/g,'\n'),needle=allowedText(args.old_text).replace(/\r\n/g,'\n');
  const pos=normalized.indexOf(needle);
  if(pos<0||pos!==normalized.lastIndexOf(needle))throw new Notice('原文不唯一或已变化，请重读。');
  // 只规范化匹配用的副本。映回原文后，按位置沿用命中段的换行，其他文本逐字保留。
  let start=pos,end=pos+needle.length;
  for(let i=was.indexOf('\r\n');i>=0&&i<end;i=was.indexOf('\r\n',i+2)){
    if(i<start)start++;
    end++;
  }
  const lineEnds=was.slice(start,end).match(/\r?\n/g)||[];
  const fallback=lineEnds.at(-1)||was.slice(end).match(/\r?\n/)?.[0]||was.match(/\r?\n/)?.[0]||'\n';
  let n=0;
  const repl=allowedText(args.new_text,0).replace(/\r?\n/g,()=>lineEnds[n++]||fallback);
  return was.slice(0,start)+repl+was.slice(end);
}
function writeStamp(project,name,args,preflight=false){
  if(!['edit_file','write_file','save_references'].includes(name))return '';
  const file=resolveInside(project,allowedText(args.path),true);
  const was=fs.existsSync(file)?read(file):null;
  if(preflight&&name!=='save_references')fileChange(name,args,was);
  if(was===null)return 'new';
  const stat=fs.statSync(file,{bigint:true});
  return [stat.dev,stat.ino,stat.mtimeNs,hash(was)].join('/');
}
async function local(name,args,ctx){
  const {project,signal,bridge,secrets}=ctx;
  signal.throwIfAborted();
  if(sensitive(JSON.stringify(args),secrets))throw new Notice('工具参数出现敏感信息，已暂停。');
  const ok=text=>({ok:true,text});
  switch(name){
    case 'lookup_papers':return lookupPapers(args.query,ctx);
    case 'list_files':{
      const entries=fs.readdirSync(resolveInside(project,args.path||'.'),{withFileTypes:true}).filter(x=>!x.isSymbolicLink()&&!privatePath(x.name));
      return ok(entries.slice(0,400).map(e=>e.name+(e.isDirectory()?'/':'')).join('\n')+(entries.length>400?'\n…共 '+entries.length+' 项':'' )||'空目录');
    }
    case 'read_file':{
      const text=read(resolveInside(project,allowedText(args.path)));
      const start=Number.isInteger(args.start)?Math.max(args.start,1):1,n=Number.isInteger(args.lines)?Math.min(500,Math.max(1,args.lines)):180;
      const lines=text.split(/\r?\n/);
      return ok('sha256 '+hash(text)+' · '+lines.length+' 行\n'+lines.slice(start-1,start-1+n).map((v,i)=>(start+i)+'\t'+v).join('\n'));
    }
    case 'search_text':return ok(search(project,args.path,allowedText(args.query,1,300)));
    case 'write_file':
    case 'save_references':
    case 'edit_file':{
      const file=resolveInside(project,allowedText(args.path),true);
      const exists=fs.existsSync(file);
      const was=exists?read(file):null;let content;
      if(name==='save_references'){
        const before=(was||'').toLowerCase();
        const additions=args.items.filter(p=>!new RegExp('(?:^|[^a-z0-9])'+p.doi.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&')+'(?=$|[\\s,。；，】\\]>]|[.;)](?:\\s|$))').test(before));
        if(!additions.length)return ok('文档中已有所选 DOI，没有重复写入。');
        const nl=before.includes('\r\n')?'\r\n':'\n';
        content=(was?was+nl+nl:'')+additions.map(citation).join(nl)+nl;
      }else content=fileChange(name,args,was);
      const original=exists&&sensitiveReason(was,secrets);
      if(original&&!contactOnly(original))throw new Notice('原文件中检测到敏感信息，已暂停。');
      // 读到的是脱敏副本，整篇覆盖会丢失未展示的联系方式。仅允许修改其他原文。
      if(original&&name==='write_file')return {ok:false,executed:false,text:'原文含未展示的联系方式，未覆盖。请用 edit_file 局部修改其余段落，保留原有联系方式。'};
      const edited=sensitiveReason(content,secrets);
      if(edited&&!contactOnly(edited))throw new Notice('拼接后的文件含敏感信息，未写入。');
      if((original||edited)&&JSON.stringify(contacts(was||''))!==JSON.stringify(contacts(content)))
        return {ok:false,executed:false,text:'本次编辑会改变未展示的联系方式，未写入。请只编辑其他段落。'};
      if(exists){if(read(file)!==was)throw new Notice('文件被其他程序修改，已暂停。');atomic(file,content);}
      else{fs.mkdirSync(path.dirname(file),{recursive:true});resolveInside(project,args.path,true);fs.writeFileSync(file,content,{flag:'wx'});}
      return {...ok('已写入 '+args.path+' · sha256 '+hash(content)),written:true};
    }
    case 'terminal':return runPowerShell(project,allowedText(args.command,1,24000),args.timeout_seconds,signal);
    case 'lookup_tools':return bridge.discover(args.find,signal);
    case 'call_tool':{
      const tool=bridge.get(args.id);if(!tool)throw new Notice('未找到该 Cindy 工具。');
      return tool.link.invoke(tool.name,args.arguments,signal,secrets,ctx.skipContacts);
    }
    default:throw new Notice('本轮未开放该工具。');
  }
}
module.exports={definitions,describe,local,resolveInside,runPowerShell,writeStamp,PathIssue,referenceArgs};
