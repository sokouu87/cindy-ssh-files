'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {checkTool}=require('./mcp.cjs');
const {tag,tagOf}=require('./issue.cjs');
const {Notice,hiddenValue,visibleMaterial,winPS,windowsEnv,clip,privatePath,sensitive,sensitiveReason,toolReason,contactOnly,contacts,hash,folderId,atomic}=require('./common.cjs');
// Decide before starting a command. Use a regular, canonical installation,
// never PATH or the project. A failure cannot switch shells and replay work.
function terminalHost(){
  // Cindy's plugin environment can omit both Program Files variables.
  const root=path.parse(process.env.SystemRoot||process.env.WINDIR||'').root||
    (process.env.SystemDrive||'')+'\\';
  const dir=process.env.ProgramW6432||process.env.ProgramFiles||
    (/^[a-z]:[\\/]$/i.test(root)&&path.join(root,'Program Files'));
  if(dir&&/^[a-z]:[\\/]/i.test(dir)){
    const exe=path.join(dir,'PowerShell','7','pwsh.exe');
    try{
      if(fs.lstatSync(exe).isFile()&&fs.realpathSync.native(exe).toLowerCase()===exe.toLowerCase())
        return {exe,label:'PowerShell 7'};
    }catch{/* Windows PowerShell is included with Windows. */}
  }
  return {exe:winPS(),label:'Windows PowerShell 5.1'};
}
const terminal=terminalHost();
const schema=(name,description,properties,required=[])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}});
const str=description=>({type:'string',description});
const int=description=>({type:'integer',description});
const filename=str('项目内相对路径，或 Cindy 允许的额外目录中的绝对路径');
const readTools=[
  schema('list_files','列出目录，不会切换工作目录。子目录文件不能省略目录前缀。返回 next_start 时用 start 继续。',{path:str('相对目录'),start:int('从第几项开始，默认 1')}),
  schema('read_file','读取文本和原文件指纹。普通文本首行报告全文件编码、换行和正文 TAB，核对格式优先复读，不需要运行命令。行号后的第一个 TAB 是显示分隔符。支持 UTF-8、带 BOM 的 UTF-16 及常见 GBK。返回 next_start 和 next_column 时用 start、column 继续。',{path:filename,start:int('起始行，默认 1'),column:int('首行起始列，按 UTF-16 计数，默认 1'),lines:int('行数，默认 180')},['path']),
  schema('search_text','递归查找文本，默认跳过依赖、版本库和常用 .gitignore 规则。收到 next_cursor 后原样传入 cursor 继续。',{query:str('字面量'),path:str('相对目录或文件'),pattern:str('文件名或路径模式，如 *.ts、src/**/*.js'),ignore_case:{type:'boolean'},include_ignored:{type:'boolean'},cursor:str('续查位置')},['query'])
];
const writeTools=[
  schema('write_file','新建 UTF-8 文件，也可用 read_file 返回的 sha256 覆盖旧文件。',{path:filename,content:str('文件全文'),sha256:str('原样使用读取到的旧文件指纹，保留分隔符，新建时省略')},['path','content']),
  schema('edit_file','替换文件中唯一匹配的一段文本。保留换行与编码。用户要求全部替换时可明确传 replace_all=true。',{path:filename,old_text:str('精确的原文，不含行号'),new_text:str('替换内容，可空'),replace_all:{type:'boolean'}},['path','old_text','new_text']),
  schema('terminal','在当前项目运行非交互 '+terminal.label+' 命令，可以构建、测试、使用本地 CLI。操作 UTF-8 文本时请给 Get-Content、Set-Content、Add-Content 显式指定 -Encoding UTF8。沿用原脚本的编码。请用完整命令名。命令回执自带退出码，测试单独运行，不拼接回显退出码的命令。为兼容 Windows PowerShell 5.1，尽量分开执行，不用 &&。含 [] 的路径使用 -LiteralPath，移动文件后核对源和目标。',{command:str('PowerShell 命令'),timeout_seconds:int('最长秒数，默认 90，最高 600')},['command'])
];
const batchTool=schema('batch_files','原样整理普通文件。copy 或 move 填 items，写完整文件名，不用通配符，转换格式用 write_file。移动会保留原件并返回恢复清单。需要还原整批时选 restore，只填 manifest，由本机复制备份回原路径，保留归档和备份。整批预检，不覆盖。',{
  operation:{type:'string',enum:['copy','move','restore']},
  manifest:str('restore 专用，本项目 .cindy-undo 下的 index.json 完整路径'),
  items:{type:'array',minItems:1,items:{type:'object',properties:{from:filename,to:filename},required:['from','to'],additionalProperties:false}}
},['operation']);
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
const personalReads=readTools.map(tool=>tool.function.name!=='search_text'?tool:
  schema('search_text','递归找文件或文本。只传 pattern（例 *.xlsx、src/**/*.ts）时列出匹配文件名，不读文件内容。query 默认为字面量，regex=true 时逐行匹配 JavaScript 正则。默认遵守常用 .gitignore 规则。按 next_cursor 续查。',
    {...tool.function.parameters.properties,query:str('要搜索的文字或正则表达式。仅按文件名查找时省略。'),regex:{type:'boolean'}}));
function definitions({plan,mcp,advice,literature,personal}){
  if(literature&&!plan)return [...readTools,...papersTools];
  return [...(personal?personalReads:readTools),...(plan?[]:writeTools),...(personal&&!plan?[batchTool]:[]),...(mcp&&!plan?mcpTools:[]),...(advice?[askTool]:[])];
}
const doiPattern=/^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i;
function publicQuery(raw){
  const q=allowedText(raw,2,180).trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i,'');
  if(q.length<2||privatePath(q)||sensitive(q))throw new Notice('只可提交公开检索词、论文题名或一个 DOI。');
  if(!doiPattern.test(q)){
    const normalized=q.normalize('NFKC');
    if(/(?:^|\s)[^\s.][^\s]*[\\/][^\s]+\.[\w-]{1,12}\b|(?:^|\s)[a-z]:[\\/]|^[a-z]:/i.test(normalized))
      throw new Notice('只可提交公开检索词、论文题名或一个 DOI。');
    const text=normalized.replace(/(?<![\w.\/-])[A-Z]{1,4}\/[A-Z]{1,4}(?![\w.\/-])/g,'');
    if(/[\x00-\x1f\\/@<>{}=]|%[0-9a-f]{2}|\b(?:https?|file|ftp|ssh|mailto):|\bdata:\s*(?:[a-z0-9.+-]+\/|[,;])|:[^\s\u3400-\u9fff]|(?:^|\s)\S+\.(?:txt|md|docx?|pdf|tex|bib|json|csv)\b/i.test(text))
      throw new Notice('只可提交公开检索词、论文题名或一个 DOI。');
  }
  return q;
}
function paperText(value){
  if(typeof value!=='string')return '';
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”',times:'×'};
  // Some deposited XML is escaped twice, e.g. &amp;#160;. Decode bounded text only.
  for(let i=0;i<2;i++)value=value.replace(/&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/gi,(whole,key)=>{
    if(key[0]!=='#')return Object.hasOwn(named,key)?named[key]:whole;
    const n=Number(key[1].toLowerCase()==='x'?'0x'+key.slice(2):key.slice(1));
    return n>=32&&n<=0x10ffff&&(n<0xd800||n>0xdfff)?String.fromCodePoint(n):whole;
  });
  return value.replace(/<\/?[a-z][^<>]*>/gi,'').replace(/\s+/g,' ').trim();
}
async function lookupPapers(query,{signal,request=fetch,papers,secrets,source}){
  if(sensitive(allowedText(query,2,180),secrets))throw new Notice('只可提交公开检索词、论文题名或一个 DOI。');
  const q=publicQuery(query),byDoi=doiPattern.test(q);
  const url=new URL('https://api.crossref.org/works');
  url.searchParams.set(byDoi?'filter':'query.bibliographic',byDoi?'doi:'+q:q);
  url.searchParams.set('rows','5');
  url.searchParams.set('select','DOI,title,subtitle,author,published,published-print,published-online,issued,container-title');
  const res=await request(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(16000)]),headers:{Accept:'application/json'}});
  if(!res.ok){await res.body?.cancel();throw new Notice('Crossref 查询失败（HTTP '+res.status+'），本次未取得可核实条目。');}
  const rows=(await res.json())?.message?.items;
  if(!Array.isArray(rows))throw new Notice('Crossref 未返回有效记录。');
  const results=[];
  for(const item of rows.slice(0,5)){
    const doi=typeof item?.DOI==='string'?item.DOI.trim().toLowerCase():'';
    if(!doiPattern.test(doi)||doi.length>180||(byDoi&&doi!==q.toLowerCase()))continue;
    const main=Array.isArray(item.title)?paperText(item.title[0]):'';
    const sub=Array.isArray(item.subtitle)?paperText(item.subtitle[0]):'';
    const title=sub&&!main.toLowerCase().endsWith(sub.toLowerCase())?main+': '+sub:main;
    const dates={};
    for(const field of ['published-print','published','published-online','issued']){
      const n=item[field]?.['date-parts']?.[0]?.[0];
      if(Number.isInteger(n)&&n>=1000&&n<=9999)dates[field]=n;
    }
    const years=[...new Set(Object.values(dates))];
    if(!main||title.length>750||!years.length)continue;
    const author=paperText(item.author?.[0]?.family||item.author?.[0]?.name),journal=paperText(item['container-title']?.[0]);
    const entry={doi,title,year:years[0],author:author.slice(0,100),journal:journal.slice(0,180)};
    if(title!==main)entry.mainTitle=main;
    if(years.length>1)entry.dates=dates;
    if(sensitive(JSON.stringify(entry),secrets))continue;
    const prior=[...papers.values()].find(x=>x.doi===doi);
    if(!prior){entry.id='P'+(papers.size+1);papers.set(entry.id,entry);}
    const mismatch=source?.conflict(entry);
    results.push(mismatch?{...(prior||entry),originalConflict:mismatch,writable:false}:prior||entry);
  }
  return {ok:true,text:JSON.stringify({source:'Crossref',results}),empty:rows.length===0};
}
// Match whole identifiers. Do not turn the prefix of a different DOI into a match.
function* referenceDois(text){
  for(const m of text.matchAll(/(?<![a-z0-9])10\.\d{4,9}(?:\/|%2f)[-._;()/:a-z0-9%]+/gi)){
    if(m[0].length>570)continue;
    // An unsupported continuation is still part of the identifier. Never
    // treat its prefix as a match or use it to suppress an unrelated entry.
    if(/^(?:[+~][a-z0-9]|<[a-z0-9]+>[a-z0-9])/i.test(text.slice(m.index+m[0].length,m.index+m[0].length+64)))continue;
    let value;
    try{value=decodeURIComponent(m[0]).toLowerCase();}catch{continue;}
    if(value.length>190)continue;
    // Our own citation carries an explicit end marker. In that format even
    // punctuation immediately before the marker belongs to the identifier.
    if(/\bDOI $/i.test(text.slice(Math.max(0,m.index-5),m.index))&&
       /^ \(Crossref\)(?=\s|$)/i.test(text.slice(m.index+m[0].length,m.index+m[0].length+13))){
      if(value.length<=180&&doiPattern.test(value))yield value;
      continue;
    }
    // A semicolon can be part of a DOI. Only treat it as a list separator
    // before another complete DOI, outside the exact generated format above.
    if(/;10\.\d{4,9}\/[-._;()/:a-z0-9]/i.test(m[0])){
      for(const item of m[0].split(/;(?=10\.\d{4,9}\/[-._;()/:a-z0-9])/i))yield* referenceDois(item);
      continue;
    }
    const mark=text.slice(Math.max(0,m.index-2),m.index).match(/_+$/)?.[0];
    value=value.replace(/[.;:]+$/,'');
    if(mark&&value.endsWith(mark))value=value.slice(0,-mark.length);
    let balance=0;
    for(const ch of value)balance+=ch==='('?1:ch===')'?-1:0;
    while(balance<0&&value.endsWith(')')){
      value=value.slice(0,-1).replace(/[.;:]+$/,'');balance++;
    }
    if(value.length<=180&&doiPattern.test(value))yield value;
  }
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
// Recognize a citation only within its own line or structured BibTeX/RIS record.
// A DOI occurring elsewhere in the same file cannot resolve a conflicting title or year.
const titleKey=s=>paperText(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
// Match balanced BibTeX groups, including protected capitalization and quoted
// titles. An incomplete field must not accidentally validate its first word.
function titleField(entry){
  const ris=entry.match(/^TI\s+-\s*([^\r\n]+)/im);
  const explicit=entry.match(/^[ \t]*(?:-\s*)?["']?(?:题名|标题|title)["']?\s*[:：][ \t]*(.+?)(?=\s+(?:(?:18|19|20)\d{2}\b|DOI\b|(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/)|[ \t]*$)/im);
  if(explicit)return explicit[1].trim().replace(/,\s*$/,'').replace(/^["'《](.+)["'》]$/,'$1');
  if(ris)return ris[1];
  const head=/\btitle\s*=\s*([{"])/i.exec(entry);
  if(!head)return;
  const start=head.index+head[0].length,quoted=head[1]==='"';
  let depth=0;
  for(let i=start;i<entry.length;i++){
    if(entry[i]==='\\'){i++;continue;}
    if(!depth&&entry[i]===(quoted?'"':'}'))return entry.slice(start,i);
    if(entry[i]==='{')depth++;
    if(entry[i]==='}'&&--depth<0)break;
  }
  return '';
}
function originalDetails(entry,fromFile){
  // Use the exact field boundaries of our own format. A period or a date
  // inside the title is not a separator or the publication year.
  const generated=entry.match(/^\s*-\s+(.+)\. (\d{4})\. DOI 10\.\d{4,9}\/[-._;()/:a-z0-9]+ \(Crossref\)\s*$/i);
  if(generated)return {year:Number(generated[2]),fields:titleKey(generated[1])};
  const published=entry.match(/(?:\byear\s*=\s*[{"]*\s*|^PY\s+-\s*|^[ \t]*["']?(?:year|issued|年份)["']?\s*[:：]\s*["']?)((?:18|19|20)\d{2})\b/im);
  const field=titleField(entry)??entry.match(/《([^》\r\n]+)》/u)?.[1];
  const link=entry.match(/\[([^\]\n]{1,1024})\]\(\s*https?:\/\/(?:dx\.)?doi\.org\//i);
  const label=link&&!/^(?:doi(?:\s*:.*)?|https?:.*|10\.\d{4,9}.*|paper|link|source|全文|链接|原文|\d+)$/i.test(link[1].trim())?link[1]:'';
  // A year can follow a DOI link. Remove the identifier first so its own
  // four-digit prefix or suffix is never evidence of a publication date.
  const plain=entry.replace(/(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}(?:\/|%2f)[-._;()/:a-z0-9%]+/gi,' ')
    .replace(/^.*?(?:核查|核对|校验|验证|检查|查证|比对|verify|check)[^：:\n]{0,48}[：:]\s*/i,'')
    .replace(/\bdoi\b\s*:?/gi,' ').replace(/^\s*(?:\[\d+\]|\d+[.)])\s*/,'');
  const year=published||[...plain.matchAll(/\b((?:18|19|20)\d{2})\b/g)].at(-1);
  let titles=[];
  if(field!==undefined||label)titles=[titleKey(field??label)];
  else if(!field&&!/^(?:@\w+\s*[{(]|TY\s+-)/i.test(entry)){
    // A full title may be one field in an author/year citation. Compare the
    // field as a unit, never accept a shorter title inside an unrelated one.
    const body=year&&!published?plain.slice(0,year.index)+' '+plain.slice(year.index+year[0].length):plain;
    const parts=body.split(/\.\s+|[|;。]|\(\s*\)/);
    if(parts.length>1)parts.push(body);
    const keys=parts.map(titleKey).filter(x=>x&&/[^\d]/.test(x));
    // Chinese titles need not contain spaces or punctuation. Do not mistake
    // instructions surrounding an inline DOI for a title from a document.
    if(year||/\w+\s+\w+|[。|]|\.\s/.test(plain)||(fromFile&&/\p{Script=Han}/u.test(plain)&&!/^(?:参考文献|文献|原文|链接|见|编号|论文|来源|出处)$/.test(titleKey(plain))))titles=keys;
  }
  return {year:year?Number(year[1]):null,titles};
}
// A citation may occupy more than one line, and adjacent citations on
// one line can have different titles. Never borrow an unrelated paragraph.
function* referenceEntries(group){
  if(/^(?:@\w+\s*[{(]|TY\s+-\s)/i.test(group)){yield group;return;}
  // Keep each JSON record together, irrespective of property order.
  if(/^\s*[\[{]/.test(group)){
    let data;
    try{data=JSON.parse(group);}catch{}
    const records=Array.isArray(data)?data:[data];
    if(records.length&&records.every(x=>x&&typeof x==='object'&&!Array.isArray(x))){
      for(const row of records)yield JSON.stringify(row,null,2);
      return;
    }
  }
  // Keep a multi-line tagged citation intact (including fields after its DOI).
  // Numbered citations and Markdown records below also have to support inline lists.
  if(/^\s*(?:TI|TY|DO|PY)\s+-\s+/im.test(group)){
    for(const part of group.split(/^ER\s+-.*$/im))if(part.trim())yield part;
    return;
  }
  // Some lists place the identifier on the first line of each record.
  // Split at the next *leading* DOI, not the next title or an empty line.
  const lead=/^\s*(?:(?:[-*]|\d+[.)、]|\[\d+\])\s*)?(?:DOI\s*[:：]?\s*)?(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+\s*$/i;
  const lines=group.trim().split(/\r?\n/);
  if(lines.length>1&&lead.test(lines[0])){
    // A complete citation after a blank line can switch back to title-first
    // order. A title or year alone across the gap is still part of its record.
    const blocks=group.trim().split(/\r?\n[ \t]*\r?\n/);
    if(blocks.length>1&&blocks.every(block=>!referenceDois(block).next().done)){
      for(const block of blocks)yield* referenceEntries(block);
      return;
    }
    // With an identifier at each end the intervening title is ambiguous.
    // Keep both identifiers in view so the existing conflict check applies.
    if(lead.test(lines.at(-1))&&lines.some(line=>line.trim()&&!lead.test(line))){
      yield group;return;
    }
    let row=[];
    for(const text of lines){
      if(lead.test(text)&&row.length){yield row.join('\n');row=[];}
      row.push(text);
    }
    if(row.length)yield row.join('\n');
    return;
  }
  if(/^\s*(?:-\s*)?(?:title|doi|year|题名|年份|标题)\s*[:：]/im.test(group)&&
     /^\s*(?:-\s*)?(?:title|题名|标题)\s*[:：]/im.test(group)){
    for(const part of group.split(/(?=^[ \t]*-\s+(?:title|doi|year|题名|年份|标题)\s*[:：])|(?=^(?:title|题名|标题)\s*[:：])/im)){
      if(part.trim())yield part;
    }
    return;
  }
  let pending=[],gap=false;
  for(const row of group.split(/\r?\n|[；;。]\s*(?=(?:[-*]\s*)?《)/u)){
    const text=row.replace(/^\s*(?:>\s*)+/,'').trim();
    if(!text){gap=true;continue;}
    const heading=text.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if(/^(?:文献|参考文献|文献清单|论文清单|References|Bibliography)\s*[:：]?$/i.test(heading?.[1]||text)){
      pending=[];gap=false;continue;
    }
    const hasId=!referenceDois(text).next().done;
    if(heading&&!hasId){pending=['题名：'+heading[1]];gap=false;continue;}
    // A blank line is common between Markdown fields. It is a boundary
    // only if the next paragraph starts something other than metadata.
    const field=/^(?:[-*]\s*)?(?:[*_(（]*(?:18|19|20)\d{2}[*_)）]*\s*$|(?:作者|年份|期刊|年|出版年|authors?|year|journal|doi)\s*[:：]?\s*|(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/)/i.test(text);
    if((gap&&!field&&!hasId)||(!field&&!(hasId&&lead.test(text))&&/^(?:\[\d+\]|\d+[.)、]|[-*]\s|《)|《[^》\r\n]+》/.test(text)))pending=[];
    gap=false;
    if(hasId){
      const idLine=lead.test(text)?text.replace(/^(?:[-*]|\d+[.)、]|\[\d+\])\s*(?=DOI|https?:|10\.)/i,''):text;
      yield pending.length?[...pending,idLine].join('\n'):text;
      pending=[];
    }else pending.push(text);
  }
}
// Tie both local readers to the same source set for this turn. Listing, searching,
// and empty or out-of-range reads do not establish a bibliography.
function bibliography(project,files,secrets,destinations=[]){
  const pending=new Set(files),dois=new Set(),facts=new Map(),outputs=new Map();
  let read=false;
  // A write destination is not an input source. Files explicitly named as
  // sources stay readable, including a bibliography updated in place.
  const outputOnly=file=>!files.some(f=>sameProjectFile(project,f,file))&&
    (destinations.some(f=>sameProjectFile(project,f,file))||[...outputs.keys()].some(f=>sameProjectFile(project,f,file)));
  function check(name,args){
    if(name==='read_file'){
      for(const [file,receipt] of outputs)if(sameProjectFile(project,file,args.path))return receipt;
      if(outputOnly(args.path))throw new Notice('这是本轮输出目标，旧内容未读取。追加文献时会自动查重并回读核对。');
    }
    if(!files.length)return;
    if(name==='search_text'||(name==='read_file'&&!files.some(f=>sameProjectFile(project,f,args.path))))
      throw new Notice('核对指定书目时请用 read_file 读取用户点名的文档，未访问其他文件。');
  }
  function record(file,text){
    const body=text.replace(/^sha256 [^\n]*\n/,'').replace(/^\d+\t/gm,'').replace(/\n（续读 next_start=\d+ next_column=\d+）$/,'');
    if(!body.trim())return;
    check('read_file',{path:file});
    for(const f of pending)if(sameProjectFile(project,f,file))pending.delete(f);
    read=true;
    const groups=body.split(/(?=^(?:@\w+\s*[{(]|TY\s+-\s))/gm);
    for(const group of groups){
      for(const entry of referenceEntries(group)){
        const ids=new Set(referenceDois(entry));
        for(const value of ids){
          if((dois.size>=200&&!dois.has(value))||sensitive(value,secrets))continue;
          dois.add(value);
          const details=originalDetails(entry,!!file);
          if(ids.size!==1){
            if(!details.titles?.length&&details.fields===undefined&&!details.year)continue;
            details.ambiguous=true;
          }
          if(!facts.has(value))facts.set(value,[]);
          facts.get(value).push(details);
        }
      }
    }
  }
  function conflict(record){
    if(!dois.has(record.doi))return '已读书目或用户指定的原文中没有该 DOI。';
    const years=[record.year,...Object.values(record.dates||{})];
    const titles=[record.title,record.mainTitle].filter(Boolean).map(titleKey).filter(Boolean);
    for(const row of facts.get(record.doi)||[]){
      if(row.ambiguous)return '原文含多个 DOI 和书目信息，无法可靠对应。请按条目分行再核对。';
      if(row.year&&!years.includes(row.year))return '该 DOI 所在原文的年份与 Crossref 登记不符。';
      if(row.fields!==undefined){
        const author=titleKey(record.author),journal=titleKey(record.journal);
        if(!titles.some(t=>[t,author+t,t+journal,author+t+journal].includes(row.fields)))
          return '该 DOI 所在原文的题名与 Crossref 登记未能匹配。';
      }else if(row.titles.length&&!row.titles.some(t=>titles.includes(t)))return '该 DOI 所在原文的题名与 Crossref 登记未能匹配。';
    }
    return '';
  }
  function saved(file,digest,content){
    outputs.set(file,{digest,content});
  }
  return {check,record,dois,conflict,saved,outputOnly,get ready(){return read&&pending.size===0;}};
}
function sameProjectFile(project,expected,actual){
  if(typeof expected!=='string'||typeof actual!=='string'||!expected.trim()||!actual.trim())return false;
  // Compare before opening anything. The normal path, link and permission checks still apply.
  const a=path.resolve(project.real,expected),b=path.resolve(project.real,actual);
  if(path.relative(a,b)==='')return true;
  // On Windows a short name can identify an existing long name. Resolve only
  // validated project entries, without following reparse points or reading data.
  if(process.platform!=='win32'||!/~[a-z0-9]/i.test(a+b))return false;
  try{
    const id=file=>fs.statSync(resolveInside(project,file),{bigint:true});
    const x=id(expected),y=id(actual);
    return x.ino!==0n&&x.ino===y.ino&&x.dev===y.dev;
  }catch{return false;}
}
const contains=(dir,target)=>{
  const rel=path.relative(dir,target);
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
};
function externalRead(project,name,args){
  if(!project.locations||!['list_files','search_text','read_file'].includes(name)||typeof args?.path!=='string'||
     !path.isAbsolute(args.path)||contains(project.real,path.resolve(args.path)))return false;
  // An invalid path can be corrected without a pointless approval.
  resolveInside(project,args.path);
  return true;
}
function namedRoot(project,target,write){
  const scope=project.locations;
  if(!scope)return null;
  const roots=scope.roots.filter(r=>contains(r.real,target)).sort((a,b)=>b.real.length-a.real.length);
  if(write&&roots.some(r=>!r.writable))throw new PathIssue('REFERENCE_ONLY','参考目录只能读取，未修改。');
  if(roots.length){
    if(folderId(roots[0].real).key!==roots[0].key)throw new PathIssue('CHANGED_PATH','额外目录已变化，请重新选择。');
    return roots[0].real;
  }
  if(contains(project.real,target))return project.real;
  if(!write&&scope.files?.has(target.toLowerCase())){
    const parent=path.dirname(target);
    // Selection of a single file does not select the directory or siblings.
    if(parent!==target&&folderId(parent).real.toLowerCase()===parent.toLowerCase()&&fs.lstatSync(target).isFile())return parent;
  }
  if(!scope.unrestricted)return null;
  const task=scope.current.replaceAll('/','\\').toLowerCase().replace(/\\+(?=(?:里的|中的|下的)(?=[\s，,。；;！!？?“"'])|$|[\s，,。；;！!？?））」”"'\x60])/g,'');
  // Full access is still limited to paths the user actually named in this turn.
  for(let p=target;p!==path.dirname(p);p=path.dirname(p)){
    const needle=p.toLowerCase();
    let at=task.indexOf(needle);
    while(at>=0){
      const rest=task.slice(at+needle.length);
      if(/^(?:$|[\s，,。；;！!？?））」”"'\x60]|(?:里的|中的|下的|里的文件|里面|中|里|下)(?=$|[\s，,。；;！!？?“"']))/.test(rest))break;
      at=task.indexOf(needle,at+1);
    }
    if(at<0)continue;
    const base=p===target&&(!fs.existsSync(p)||!fs.statSync(p).isDirectory())?path.dirname(p):p;
    const root=folderId(base);
    if(root.real.toLowerCase()===base.toLowerCase())return root.real;
  }
  return null;
}
function resolveInside(project,relative='.',create=false){
  let root=project.real;
  if(folderId(root).key!==project.key)throw new Notice('项目根目录已经变化。请新建任务。');
  const p=allowedText(relative,1,2048);
  if(privatePath(p))throw new PathIssue('PRIVATE_PATH','已拦截私密路径，本轮停止。');
  // 只兼容完整盘符路径，不能借用当前盘符、设备命名空间、数据流或父目录。
  const drive=/^[A-Za-z]:[\\/]/.test(p);
  if((path.isAbsolute(p)&&!drive)||(drive?p.slice(2):p).includes(':')||
     p.split(/[\\/]/).some(x=>x==='..'||(x!=='.'&&/[. ]$/.test(x))))
    throw new PathIssue('PATH_FORMAT','请使用当前项目内的普通相对路径，不含上级目录或特殊路径。');
  const absolute=path.resolve(root,p);
  if(project.locations)root=namedRoot(project,absolute,create)||root;
  const rel=path.relative(root,absolute);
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
// Node decodes Windows GBK through ICU. Build the inverse map lazily, only for
// writes. Require byte-for-byte round trips before touching a legacy file.
let gbkMap;
function encodeGBK(text){
  if(!gbkMap){
    const decoder=new TextDecoder('gbk'),table=new Map();
    for(let lead=0x81;lead<=0xfe;lead++)for(let tail=0x40;tail<=0xfe;tail++){
      if(tail===0x7f)continue;
      const char=decoder.decode(Uint8Array.of(lead,tail));
      if(char.length===1&&char!=='\ufffd'&&!table.has(char))table.set(char,lead*256+tail);
    }
    gbkMap=table;
  }
  const bytes=Buffer.allocUnsafe(text.length*2);let i=0;
  for(const c of text){
    if(c.charCodeAt(0)<128){bytes[i++]=c.charCodeAt(0);continue;}
    if(c==='€'){bytes[i++]=0x80;continue;}
    const v=gbkMap.get(c);
    if(!v)throw new Notice('新文字不能无损保存为 GBK，原文件未改动。');
    bytes[i++]=v>>8;bytes[i++]=v&255;
  }
  return bytes.subarray(0,i);
}
function documentOf(file){
  const st=fs.statSync(file);
  if(st.isDirectory())throw new Notice('该路径是目录，请用 list_files 查看。');
  if(!st.isFile()||st.size>32*1024*1024)throw new Notice('文件超过内置文本窗口或不是普通文件。大文件请用终端按需分段读取。');
  const data=fs.readFileSync(file);
  let encoding='utf-8',bom=0,text;
  if(data[0]===0xff&&data[1]===0xfe){encoding='utf-16le';bom=2;}
  else if(data[0]===0xfe&&data[1]===0xff){encoding='utf-16be';bom=2;}
  else if(data[0]===0xef&&data[1]===0xbb&&data[2]===0xbf)bom=3;
  const decode=() => new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(data.subarray(bom));
  try{text=decode();}
  catch{
    try{
      if(bom)throw Error();
      encoding='gbk';text=decode();
      if(!/[\u3400-\u9fff]/.test(text))throw Error();
    }catch{throw new Notice('不是可识别的文本编码，未改动原文件。');}
  }
  if(text.includes('\0')||encoding==='gbk'&&/[\x01-\x08\x0e-\x1f]/.test(text))throw new Notice('无法读取二进制文件。');
  const digest=encoding==='utf-8'&&!bom?hash(text):hash(data);
  function encode(content){
    let bytes;
    if(encoding==='gbk'){
      if(!data.equals(encodeGBK(text)))throw new Notice('原始 GBK 字节无法无损还原，未写入。');
      bytes=encodeGBK(content);
    }else{
      bytes=Buffer.from(content,encoding==='utf-8'?'utf8':'utf16le');
      if(encoding==='utf-16be')bytes.swap16();
    }
    if(new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes)!==content)
      throw new Notice('无法按原编码无损写入，文件未变化。');
    return bom?Buffer.concat([data.subarray(0,bom),bytes]):bytes;
  }
  return {text,digest,bytes:data.length,encoding:encoding.toUpperCase()+(bom?' BOM':''),encode};
}
function read(file){
  const doc=documentOf(file);
  // Citation appends use exact UTF-8 byte digests throughout.
  if(!doc.encoding.startsWith('UTF-8'))throw new Notice('文献追加仅支持 UTF-8，请另选新文档。');
  return (doc.encoding==='UTF-8'?'':'\ufeff')+doc.text;
}
function* linesOf(text){
  let offset=0;
  for(const m of text.matchAll(/\r\n?|\n/g)){
    yield text.slice(offset,m.index);offset=m.index+m[0].length;
  }
  yield text.slice(offset);
}
function readPage(doc,args,continuation,describeFormat,location){
  const start=Number.isSafeInteger(args.start)?Math.max(1,args.start):1;
  const col=Number.isSafeInteger(args.column)?Math.max(1,args.column):1;
  const lines=Number.isSafeInteger(args.lines)?Math.min(500,Math.max(1,args.lines)):180;
  const rows=[];let number=0,room=16800,next;
  for(const line of linesOf(doc.text)){
    number++;
    if(number<start)continue;
    if(number>=start+lines){if(continuation)next=[number,1];break;}
    const index=number===start?col-1:0;
    if((index>0&&index>=line.length)||/[\udc00-\udfff]/.test(line.charAt(index)))throw new Notice('本行没有该列或列落在一个字符中间。');
    const prefix=number+'\t';
    if(room<64){next=[number,index+1];break;}
    let body=line.slice(index);
    if(Buffer.byteLength(body)+prefix.length+1>room){
      const bytes=Buffer.from(body.slice(0,room));
      body=new TextDecoder('utf8',{ignoreBOM:true}).decode(bytes.subarray(0,room-prefix.length-1),{stream:true});
      next=[number,index+body.length+1];
    }
    rows.push(prefix+body);room-=prefix.length+Buffer.byteLength(body)+1;
    if(next)break;
  }
  // The UI numbers lines and normalizes separators in the preview. Include
  // full-document format facts so a text conversion can be checked by Read.
  let total=1,format=doc.encoding==='UTF-8'?'':' · '+doc.encoding;
  if(describeFormat){
    const ends=/\r\n?|\n/g,counts={'\r\n':0,'\n':0,'\r':0};
    let m;
    while((m=ends.exec(doc.text))){counts[m[0]]++;total++;}
    const separators=[];
    for(const [eol,name] of [['\r\n','CRLF'],['\n','LF'],['\r','CR']]){
      if(counts[eol])separators.push(name+'×'+counts[eol]);
    }
    format=' · '+(doc.encoding==='UTF-8'?'UTF-8 无 BOM':doc.encoding)+' · '+doc.bytes+' 字节 · '+
      (separators.join('、')||'无换行符')+' · 末尾'+(/[\r\n]$/.test(doc.text)?'有':'无')+'换行 · 正文'+(doc.text.includes('\t')?'含':'无')+' TAB';
  }else{
    const ends=/\r\n?|\n/g;
    while(ends.test(doc.text))total++;
  }
  const source=location?' · 来源'+(location.includes('/')?'':'（项目根目录，不能代替子目录同名文件）')+' '+JSON.stringify(location):'';
  return 'sha256 '+wireDigest(doc.digest)+' · '+total+' 行'+format+source+'\n'+
    (rows.length?rows.join('\n'):continuation?'已超过文件末尾':'')+(next?'\n（续读 next_start='+next[0]+' next_column='+next[1]+'）':'');
}
// Keep the actual resolved path with the evidence. A directory listing
// never changes the base used by a later read, edit or shell command.
function toolPath(project,absolute){
  return (contains(project.real,absolute)?path.relative(project.real,absolute):absolute).replaceAll(path.sep,'/');
}
function listPage(project,args,personal){
  const directory=resolveInside(project,args.path||'.');
  const parent=personal?toolPath(project,directory):'';
  const prefix=parent?parent.replace(/\/$/,'')+'/':'';
  const entries=fs.readdirSync(directory,{withFileTypes:true})
    .filter(x=>!x.isSymbolicLink()&&!privatePath(x.name)).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  let pos=Number.isSafeInteger(args.start)?Math.max(0,args.start-1):0,bytes=0;
  const names=[];
  for(;pos<entries.length&&names.length<400;pos++){
    const e=entries[pos],line=prefix+e.name+(e.isDirectory()?'/':'');
    bytes+=Buffer.byteLength(line)+1;if(bytes>16800)break;names.push(line);
  }
  return (names.join('\n')||(entries.length?'已到目录末尾':'空目录'))+
    (pos<entries.length?'\n（共 '+entries.length+' 项，续读 next_start='+(pos+1)+'）':'');
}
function search(project,args,exclude,secrets){
  const names=secrets?.personal&&args.pattern&&(args.query===undefined||args.query==='')&&args.regex!==true;
  const query=names?'':allowedText(args.query,1,300);
  // Match offsets in the original string. Unicode casing can change its length.
  let matcher;
  if(secrets?.personal&&args.regex===true){
    const insensitive=query.startsWith('(?i)')&&query.length>4;
    try{matcher=new RegExp(insensitive?query.slice(4):query,insensitive||args.ignore_case===true?'iu':'u');}
    catch{throw new Notice('正则表达式不合法，请检查括号、转义或改用字面量。');}
  }else matcher=args.ignore_case===true?new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&'),'iu'):null;
  const cursor=args.cursor??'1:1';
  if(typeof cursor!=='string'||!/^[1-9]\d{0,8}:[1-9]\d{0,8}$/.test(cursor))throw new Notice('请原样使用上次返回的 next_cursor。');
  const [first,lineStart]=cursor.split(':').map(Number),rows=[];
  let index=0,bytes=0,length=0,skipped=0,next;
  const pattern=args.pattern===undefined?'':allowedText(args.pattern,1,180).replaceAll('\\','/');
  if(pattern&&typeof path.matchesGlob!=='function')throw new Notice('此 Node 版本不支持文件名筛选，请省略 pattern。');
  const ignore=['.git','.codex','.agents','.codegraph','.cindy-undo'];
  if(args.include_ignored!==true)ignore.push('node_modules','dist','build','.venv','target');
  function* files(dir,rules=[]){
    let entries;
    try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{skipped++;return;}
    // Read project-local ignore patterns as data, without invoking repository
    // hooks. Explicitly named directories form a fresh search root.
    if(args.include_ignored!==true&&typeof path.matchesGlob==='function'){
      const spec=entries.find(e=>e.name==='.gitignore'&&e.isFile());
      if(spec)try{
        const name=path.join(dir,spec.name),st=fs.lstatSync(name);
        if(st.nlink===1&&!st.isSymbolicLink()&&st.size<=65536){
          const lines=Array.from(linesOf(documentOf(name).text),v=>v.trim()).filter(v=>v&&!v.startsWith('#'));
          rules=rules.concat(lines.map(v=>({dir,exclude:!v.startsWith('!'),pattern:v.replace(/^!/,'').replace(/\/$/,''),folder:v.endsWith('/')})));
        }
      }catch{skipped++;}
    }
    for(const ent of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      if(ent.isSymbolicLink()||privatePath(ent.name)||ignore.includes(ent.name))continue;
      const f=path.join(dir,ent.name);
      let ignored=false;
      for(const rule of rules){
        if(rule.folder&&!ent.isDirectory())continue;
        const name=rule.pattern.includes('/')?path.relative(rule.dir,f):ent.name;
        if(path.matchesGlob(name,rule.pattern.replace(/^\//,'')))ignored=rule.exclude;
      }
      if(ignored)continue;
      if(ent.isDirectory()){yield* files(f,rules);continue;}
      if(!ent.isFile()||exclude?.(f))continue;
      if(pattern&&!path.matchesGlob(pattern.includes('/')?path.relative(root,f):ent.name,pattern))continue;
      yield f;
    }
  }
  const root=resolveInside(project,args.path||'.');
  const single=fs.statSync(root).isFile();
  const settings=[];
  const candidates=single?(exclude?.(root)||pattern&&!path.matchesGlob(path.basename(root),pattern)?[]:[root]):files(root);
  scan:for(const f of candidates){
    if(++index<first)continue;
    if(index-first>=3000||bytes>=32*1024*1024){next=[index,1];break;}
    let doc;
    try{
      const st=fs.lstatSync(f);if(!st.isFile()||st.nlink>1||st.isSymbolicLink()){skipped++;continue;}
      if(names){
        const row=contains(project.real,f)?path.relative(project.real,f):f;
        if(rows.length>=250||(length&&length+Buffer.byteLength(row)>16300)){next=[index,1];break;}
        rows.push(row);length+=Buffer.byteLength(row)+1;
        continue;
      }
      bytes+=st.size;doc=documentOf(f);
    }catch{skipped++;continue;}
    let n=0;
    const view=visibleMaterial(doc.text,secrets,f).text;
    // For a single mixed file point to ordinary setting lines, without
    // returning unmatched content or reading any other file.
    const mixedFile=single&&secrets?.personal&&view!==doc.text;
    for(const line of linesOf(view)){
      if(++n<(index===first?lineStart:1))continue;
      if(mixedFile&&settings.length<8&&!line.includes(hiddenValue)&&/^\s*["']?[\p{L}_][\p{L}\p{N}_.-]*["']?\s*[:=](?!=|>)/u.test(line))settings.push(n);
      const match=matcher?line.search(matcher):line.indexOf(query);if(match<0)continue;
      let from=Math.max(0,match-100),to=match+query.length+150;
      if(/[\udc00-\udfff]/.test(line.charAt(from)))from--;
      if(/[\udc00-\udfff]/.test(line.charAt(to)))to++;
      const row=(contains(project.real,f)?path.relative(project.real,f):f)+':'+n+' '+(from?'…':'')+line.slice(from,to)+(to<line.length?'…':'');
      if(rows.length>=100||length&&length+Buffer.byteLength(row)>16300){next=[index,n];break scan;}
      rows.push(row);length+=Buffer.byteLength(row)+1;
    }
  }
  const mixed=secrets?.personal&&!names&&rows.some(row=>row.includes(hiddenValue));
  const hint=settings.length&&(!rows.length||mixed)?
    '关键词匹配不代表完整配置。本文件第 '+settings.join('、')+' 行含其他可核对的赋值。请用 read_file 按行核对键名和原值（start 传行号，lines 传 1），勿复述连接信息。\n':
    mixed?'本次只列匹配行，其中含已隐藏的凭据。核对配置时请用 read_file 查看完整键名和上下文，勿用相近字段代替。\n':'';
  return hint+(rows.join('\n')||(next||skipped?'本页可读部分无匹配':'未发现匹配'))+
    (skipped?'\n（跳过 '+skipped+' 项二进制、超大或不可读内容）':'')+
    (next?'\n（续查 next_cursor='+next.join(':')+'）':'');
}
// PS 5.1 sets $? to false for redirecting native stderr even on exit 0.
// When a later cmdlet can also suppress an error, locate unambiguous sites
// via the built-in parser. The optional parser returns numeric positions only.
// It never invokes the submitted command, which must run at most once.
const readScript=require('node:util').promisify(require('node:child_process').execFile);
// A bad jump can make Windows PowerShell leave with exit 0. A label
// must enclose the jump, or the actual call of the containing function.
// A similarly named loop somewhere else in the script is not a target.
const labelSyntax=String.raw`$ast=[Management.Automation.Language.Parser]::ParseInput($env:CINDY_DS_COMMAND,[ref]$null,[ref]$null)
$nodes=$ast.FindAll({$true},$true)
function Test-CindyEnclosingLoop($node,$name){
  for($p=$node.Parent;$p;$p=$p.Parent){
    if($p -is [Management.Automation.Language.FunctionDefinitionAst]){return $false}
    if($p -is [Management.Automation.Language.ScriptBlockExpressionAst] -and $p.Parent -isnot [Management.Automation.Language.CommandAst]){return $false}
    if($p -is [Management.Automation.Language.LabeledStatementAst] -and $p.Label -eq $name){return $true}
  }
  return $false
}
foreach($n in $nodes){
  if($n.GetType().Name -notin 'BreakStatementAst','ContinueStatementAst' -or $null -eq $n.Label){continue}
  if($n.Label -isnot [Management.Automation.Language.ConstantExpressionAst]){
    [Console]::WriteLine('unbound');exit 0
  }
  $name=[string]$n.Label.Value
  if(!$name -or (Test-CindyEnclosingLoop $n $name)){continue}
  $bound=$false
  for($owner=$n.Parent;$owner;$owner=$owner.Parent){
    if($owner -isnot [Management.Automation.Language.FunctionDefinitionAst]){continue}
    foreach($call in $nodes){
      if($call -isnot [Management.Automation.Language.CommandAst] -or $call.GetCommandName() -ne $owner.Name){continue}
      $bound=Test-CindyEnclosingLoop $call $name
      if(!$bound){break}
    }
    break
  }
  if(!$bound){[Console]::WriteLine('unbound');exit 0}
}
[Console]::WriteLine('ok')`;
const warningSyntax=String.raw`$ast=[Management.Automation.Language.Parser]::ParseInput($env:CINDY_DS_COMMAND,[ref]$null,[ref]$null)
$first=$ast.EndBlock.Statements[0].Extent
[Console]::WriteLine("body $($first.StartLineNumber)")
foreach($n in $ast.FindAll({$true},$true)){
  $e=$n.Extent
  if($n -is [Management.Automation.Language.LoopStatementAst] -or $n.GetType().Name -in 'ScriptBlockExpressionAst','FunctionDefinitionAst'){
    [Console]::WriteLine("repeat $($e.StartOffset) $($e.EndOffset)")
  }
  switch($n.GetType().Name){
    CommandAst { [Console]::WriteLine("command $($e.StartOffset) $($e.EndOffset) $($e.StartLineNumber) $($e.StartColumnNumber)") }
    CommandParameterAst {
      if($n.ParameterName -match '^(EA|ErrorA[a-z]*)$'){
        $a=$n.Parent.CommandElements
        $v=$n.Argument
        if(!$v){$v=$a[$a.IndexOf($n)+1]}
        if($v.Value -notin 'Stop','Continue','SilentlyContinue'){ [Console]::WriteLine("risk $($n.Parent.Extent.StartOffset) $($n.Parent.Extent.EndOffset)") }
      }
    }
    VariableExpressionAst { if($n.Splatted){ [Console]::WriteLine("risk $($n.Parent.Extent.StartOffset) $($n.Parent.Extent.EndOffset)") } }
    StatementBlockAst {
      if($n.Parent.GetType().Name -in 'IfStatementAst','TryStatementAst'){
        $end=$n.Parent.Extent.EndOffset
        if($n.Parent.Finally){$end=$n.Parent.Finally.Extent.StartOffset}
        [Console]::WriteLine("arm $($e.StartOffset) $($e.EndOffset) $end")
      }
    }
  }
}`;
async function syntaxReport(parser,command,signal,timeout){
  if(timeout<1)throw new Notice('PowerShell 检查超时，命令未执行。');
  let stdout;
  try{
    ({stdout}=await readScript(terminal.exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',parser],{
      windowsHide:true,env:{...windowsEnv(),CINDY_DS_COMMAND:command},signal,timeout:Math.min(timeout,8000)
    }));
  }catch{
    signal.throwIfAborted();
    throw new Notice('PowerShell 语法检查未完成，命令未执行。');
  }
  return stdout.trim();
}
async function warningSites(command,signal,timeout){
  if(/\b(?:break|continue)\b/i.test(command)){
    const start=Date.now(),reply=await syntaxReport(labelSyntax,command,signal,timeout);
    if(reply==='unbound')throw new Notice('PowerShell 的 break 或 continue 未能确认目标标签，请使用包围跳转语句的循环或固定标签，命令未执行。');
    if(reply!=='ok')throw new Notice('PowerShell 语法检查未完成，命令未执行。');
    timeout-=Date.now()-start;
  }
  if(!command.includes('>')||!/(?:[-–—―](?:EA|ErrorA[a-z]*)\b|@[\p{L}\p{N}_])/iu.test(command))return '*';
  const stdout=await syntaxReport(warningSyntax,command,signal,timeout);
  const sites=[],arms=[],risks=[],repeat=[];
  let first;
  for(const row of stdout.trim().split(/\r?\n/)){
    const [kind,...fields]=row.trim().split(' '),values=fields.map(Number);
    if(!values.length||!values.every(Number.isInteger))return '-';
    if(kind==='command')sites.push(values);
    else if(kind==='arm')arms.push(values);
    else if(kind==='risk')risks.push(values);
    else if(kind==='repeat')repeat.push(values);
    else if(kind==='body')first=values[0];
    else return '-';
  }
  if(!risks.length)return '*';
  // The order of two executions of a loop or callback cannot be inferred
  // from source offsets. Preserve failure when either may have hidden it.
  if(!first||sites.length>1000||risks.some(([r])=>repeat.some(([lo,hi])=>lo<=r&&r<hi)))return '-';
  const safe=[];
  for(const [start,end,line,column] of sites){
    // A sibling else/catch cannot run after this site. A finally block can.
    const skipped=arms.filter(([a,b])=>a<=start&&start<b);
    // An outer cmdlet runs after the commands used to evaluate its arguments.
    if(risks.some(([r,last])=>(r<start&&last>=end)||
       (r>=end&&!skipped.some(([,b,limit])=>b<=r&&r<limit))))continue;
    // The execution wrapper inserts "try { " before the first statement.
    safe.push(line+'/'+(line===first?column+6:column));
  }
  return ','+safe.join(',')+',';
}
// Only the approved local command needs SDK and virtual environment paths.
// Keep the parser, SSH and credential helpers on their minimal environment.
function terminalEnv(personal){
  const env=windowsEnv();
  if(!personal)return env;
  for(const key of ['ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','VIRTUAL_ENV',
    'CONDA_PREFIX','CONDA_DEFAULT_ENV','NVM_HOME','NVM_SYMLINK','PNPM_HOME','VOLTA_HOME','BUN_INSTALL','DENO_INSTALL',
    'GOROOT','GOBIN','DOTNET_ROOT','DOTNET_ROOT(x86)','GRADLE_USER_HOME','ANDROID_NDK_HOME','MAVEN_HOME','M2_HOME',
    'VCPKG_ROOT','MSYSTEM','NO_PROXY']){
    if(process.env[key])env[key]=process.env[key];
  }
  for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']){
    const raw=process.env[key];
    if(!raw)continue;
    try{
      const proxy=new URL(raw);
      if(/^(?:https?|socks[45]h?):$/.test(proxy.protocol)&&proxy.hostname&&!proxy.username&&!proxy.password&&
        !proxy.search&&!proxy.hash&&['','/'].includes(proxy.pathname))env[key]=raw;
    }catch{/* Skip malformed proxies without affecting other tools. */}
  }
  return env;
}
async function runPowerShell(project,command,seconds,signal,secrets){
  signal.throwIfAborted();
  if(folderId(project.real).key!==project.key)throw new Notice('项目目录已变化。');
  const limit=Math.min(600,Math.max(1,Number.isFinite(seconds)?seconds:90))*1000;
  const started=Date.now(),sites=await warningSites(command,signal,limit);
  signal.throwIfAborted();
  const timeout=limit-(Date.now()-started);
  if(timeout<1)throw new Notice('PowerShell 检查超时，命令未执行。');
  if(folderId(project.real).key!==project.key)throw new Notice('项目目录已变化。');
  // 先配置 UTF-8 再解析。PS 5.1 将重定向的原生 stderr 视作错误，按语法树区分字面量。
  // Start-Process -Wait -PassThru does not set LASTEXITCODE. Read the
  // assigned variables by name, without generating executable expressions.
  const checks=[];
  for(const [,variable,options] of command.matchAll(/(?:^|[;\n])\s*\$([a-z_][a-z0-9_]*)\s*=\s*Start-Process\b([^;\r\n]*)/gi)){
    if(/-Wait\b/i.test(options)&&/-PassThru\b/i.test(options))checks.push("'"+variable+"'");
  }
  const nativeReceipt='CINDY_RESULT_'+require('node:crypto').randomUUID();
  const failure='; if ($LASTEXITCODE -and !$cindyPriorExit) { $cindyPriorExit=$LASTEXITCODE }';
  const source=[
    "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding',
    'try {',
    "  $cindySource=$env:CINDY_DS_COMMAND; Remove-Item -LiteralPath 'Env:CINDY_DS_COMMAND' -ErrorAction Stop",
    "  $cindySites=$env:CINDY_DS_SITES; Remove-Item -LiteralPath 'Env:CINDY_DS_SITES' -ErrorAction Stop",
    // Windows PowerShell expands [] in its initial location even though
    // CreateProcess received the correct working directory from spawn.
    '  Set-Location -LiteralPath ([Environment]::CurrentDirectory) -ErrorAction Stop',
    "  if ($PWD.ProviderPath -ne [Environment]::CurrentDirectory) {throw 'Project working directory mismatch'}",
    '  $global:LASTEXITCODE=$null',
    "  if ($cindySource.Length -ne "+command.length+") {throw 'Incomplete command input'}",
    '  $cindyCommand=[ScriptBlock]::Create($cindySource)',
    // Clear the failed program's status only when its fallback actually
    // runs. A second native failure inside the fallback then has its own
    // exit code, even if a later cmdlet succeeds.
    '  $cindyStatusRef={param($v) $v -is [Management.Automation.Language.VariableExpressionAst] -and $v.VariablePath.UserPath -match "(^|:)(LASTEXITCODE|\\?)$"}',
    '  $cindyHandlesStatus=$cindyCommand.Ast.Find($cindyStatusRef,$true)',
    '  $cindyReported=$null',
    '  if ($cindySource.Contains("||")) {',
    '    $cindyEdits=@{}',
    '    foreach ($cindyChain in $cindyCommand.Ast.FindAll({param($v) $v.GetType().Name -eq "PipelineChainAst" -and $v.Operator -eq "OrOr"},$true)){',
    '      $cindyRhs=$cindyChain.RhsPipeline.Extent',
    // Observe a final, explicit status report only if the fallback
    // actually ran. A function, script or native program can set a new
    // exit code even when it returns ordinary output.
    '      if ($cindyHandlesStatus){',
    '        $cindyTail=$cindyCommand.Ast.EndBlock.Statements[-1]',
    '        while($cindyTail -is [Management.Automation.Language.AssignmentStatementAst]){ $cindyTail=$cindyTail.Right }',
    '        if ($cindyChain -ne $cindyTail -or !$cindyChain.RhsPipeline.Find($cindyStatusRef,$true)){ continue }',
    '        $cindyOutputOnly=$cindyChain.RhsPipeline.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true)',
    '        if (!$cindyOutputOnly.Count -or $cindyChain.RhsPipeline.Find({param($n) $n -is [Management.Automation.Language.ScriptBlockExpressionAst]},$true)){ continue }',
    "        $cindyEdits[$cindyRhs.StartOffset]='$(try { '",
    "        $cindyEdits[$cindyRhs.EndOffset]=' } finally { $cindyReported=$? })'",
    '      } else {',
    "        $cindyEdits[$cindyRhs.StartOffset]='$( $global:LASTEXITCODE=0; '",
    "        $cindyEdits[$cindyRhs.EndOffset]=')'",
    '      }',
    '    }',
    '    if ($cindyEdits.Count) {',
    '      foreach ($cindyPos in ($cindyEdits.Keys | Sort-Object -Descending)){ $cindySource=$cindySource.Insert($cindyPos,$cindyEdits[$cindyPos]) }',
    '      $cindyCommand=[ScriptBlock]::Create($cindySource)',
    '    }',
    '  }',
    "  if ($cindyCommand.Ast.Find({param($n) $n -is [System.Management.Automation.Language.RedirectionAst] -and ('Error','All' -contains $n.FromStream)},$true)) { $ErrorActionPreference='Continue'; $PSDefaultParameterValues['*:ErrorAction']='Stop' }",
    // Capture $? inside the original command: dot-sourcing clears it on return.
    '  $cindySucceeded=$true; $cindyPriorExit=0; $cindyEnd=$cindyCommand.Ast.EndBlock',
    '  $cindyOffsets=[System.Collections.Stack]::new()',
    '  if ($cindyEnd -and $cindyEnd.Statements.Count) {',
    '    $cindyFirst=$cindyEnd.Statements[0].Extent.StartOffset; $cindyLast=$cindyEnd.Statements[-1].Extent.EndOffset',
    // Preserve a native failure before a later command can overwrite its exit
    // code. A script that reads $? or LASTEXITCODE handles its own recovery.
    '    if ($cindyEnd.Statements.Count -gt 1 -and !$cindyHandlesStatus) {',
    "      $cindyTrack='"+failure+"'",
    '      for($cindyI=$cindyEnd.Statements.Count-2;$cindyI -ge 0;$cindyI--){',
    '        $cindyStmt=$cindyEnd.Statements[$cindyI]',
    // "&" ends its own statement and cannot be followed by another separator.
    '        $cindyStep=$cindyStmt',
    '        while($cindyStep -is [Management.Automation.Language.AssignmentStatementAst]){ $cindyStep=$cindyStep.Right }',
    '        $cindyPipeline=$cindyStep -is [Management.Automation.Language.PipelineAst] -or $cindyStep.GetType().Name -eq "PipelineChainAst"',
    '        $cindyBlock=$cindyStep -is [Management.Automation.Language.LoopStatementAst] -or $cindyStep.GetType().Name -in "IfStatementAst","TryStatementAst","SwitchStatementAst"',
    '        if($cindyBlock -or ($cindyPipeline -and -not $cindyStep.Background)){',
    '          if($cindySites -notin "*","-"){ $cindyOffsets.Push($cindyStmt.Extent) }',
    '          $cindySource=$cindySource.Insert($cindyStmt.Extent.EndOffset,$cindyTrack)',
    '          $cindyLast+=$cindyTrack.Length',
    '        }',
    '      }',
    '    }',
    "    $cindyCommand=[ScriptBlock]::Create($cindySource.Insert($cindyLast,[Environment]::NewLine+'} finally { $cindySucceeded=$? }').Insert($cindyFirst,'try { '))",
    '  }',
    '  $cindyReturned=$false',
    '  do { . $cindyCommand; $cindyReturned=$true } while ($false)',
    ...(checks.length?[
      '  foreach ($cindyName in @('+checks.join(',')+')) {',
      '    $cindyChild=$ExecutionContext.SessionState.PSVariable.GetValue($cindyName)',
      "    if ($cindyChild -is [Diagnostics.Process] -and $cindyChild.HasExited -and $cindyChild.ExitCode -ne 0) {[Console]::Error.Write('"+nativeReceipt+"'); exit $cindyChild.ExitCode}",
      '  }'
    ]:[]),
    '  if ($cindyReported -eq $false) { $cindySucceeded=$false }',
    '  if ($LASTEXITCODE -and $cindyReported) {',
    '    foreach($cindyOutput in $cindyOutputOnly){',
    '      $cindyName=$cindyOutput.GetCommandName()',
    '      if (!$cindyName -or $cindyName -notmatch "^(?:Write-(?:Output|Warning|Information|Host|Verbose|Debug)|Out-(?:Host|Null)|echo|write)$"){ $cindyReported=$false; break }',
    '      $cindyCmd=$ExecutionContext.InvokeCommand.GetCommand($cindyName,"All")',
    '      if ($cindyCmd -is [Management.Automation.AliasInfo]){ $cindyCmd=$cindyCmd.ResolvedCommand }',
    '      if ($cindyCmd -isnot [Management.Automation.CmdletInfo]){ $cindyReported=$false; break }',
    '    }',
    '  }',
    "  if ($LASTEXITCODE -and !$cindyReported) { [Console]::Error.Write('"+nativeReceipt+"'); exit $LASTEXITCODE }",
    "  if ($cindyPriorExit) { [Console]::Error.Write('"+nativeReceipt+"'); exit $cindyPriorExit }",
    "  if (-not $cindyReturned) { [Console]::Error.WriteLine('PowerShell break/continue interrupted the command.'); exit 1 }",
    '  if (-not $cindySucceeded) {',
    '    if ($LASTEXITCODE -eq 0 -and $Error.Count -and $Error[0].FullyQualifiedErrorId -in "NativeCommandError","NativeCommandErrorMessage") {',
    '      $at=$Error[0].InvocationInfo',
      // Map the redirected native error back to its original column. Extents
      // were pushed in reverse order and warningSites already includes "try { ".
      '      $cindyColumn=$at.OffsetInLine',
      '      foreach($cindyExtent in $cindyOffsets){',
      '        if($cindyExtent.EndLineNumber -ne $at.ScriptLineNumber){continue}',
      '        $cindyBoundary=$cindyExtent.EndColumnNumber',
      '        if($at.ScriptLineNumber -eq $cindyEnd.Statements[0].Extent.StartLineNumber){$cindyBoundary+=6}',
      '        if($cindyBoundary -lt $cindyColumn){$cindyColumn-=$cindyTrack.Length}',
      '      }',
    '      if ($at.MyCommand.CommandType -eq "Application" -and ($cindySites -eq "*" -or $cindySites.Contains(",$($at.ScriptLineNumber)/$cindyColumn,"))) {exit 0}',
    "      [Console]::Error.WriteLine('PowerShell failure after native output. Verify the result before retrying.')",
    '    }',
    '    exit 1',
    '  }',
    '} catch { [Console]::Error.WriteLine(($_ | Out-String)); exit 1 }'
  ].join('\n');
  return new Promise((resolve,reject)=>{
    const child=spawn(terminal.exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{cwd:project.real,env:{...terminalEnv(secrets?.personal),CINDY_DS_COMMAND:command,CINDY_DS_SITES:sites},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let size=0,lost=false,timeoutHit=false,closed=false;
    const chunks=[],tail=[];let tailBytes=0;
    function append(bytes){
      if(size<256000)chunks.push(bytes.subarray(0,256000-size));
      const rest=bytes.subarray(Math.max(0,256000-size));
      size+=bytes.length;
      if(!rest.length)return;
      tail.push(rest);tailBytes+=rest.length;
      while(tailBytes>256000){
        lost=true;
        const drop=Math.min(tail[0].length,tailBytes-256000);
        if(drop===tail[0].length)tail.shift();else tail[0]=tail[0].subarray(drop);
        tailBytes-=drop;
      }
    }
    child.stdout.on('data',append);child.stderr.on('data',append);
    const stop=()=>{
      if(!child.pid||closed)return;
      const killer=spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',env:windowsEnv()});
      killer.once('error',()=>child.kill());killer.once('exit',code=>{if(code&&!closed)child.kill();});
    };
    signal.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(()=>{timeoutHit=true;stop();},timeout);
    const cleanup=()=>{closed=true;clearTimeout(timer);signal.removeEventListener('abort',stop);};
    child.once('error',()=>{cleanup();reject(new Notice(terminal.label+' 无法启动。'));});
    child.once('close',code=>{
      cleanup();
      let body=Buffer.concat([...chunks,...tail]);
      const at=body.lastIndexOf(nativeReceipt);
      const returnedNativeExit=at>=0;
      if(returnedNativeExit)body=Buffer.concat([body.subarray(0,at),body.subarray(at+nativeReceipt.length)]);
      if(secrets?.personal){
        const raw=body.toString('utf8'),shown=visibleMaterial(raw,secrets);
        if(shown.text!==raw)body=Buffer.from(shown.text+'\n（输出中的凭据已隐藏，命令已执行，请勿为查看凭据而重试。）');
      }
      const data=body.length>17400?new TextDecoder().decode(body.subarray(0,8400),{stream:true})+'\n…截断…\n'+
        body.subarray(-8400).toString('utf8').replace(/^\ufffd{1,3}/,''):body.toString('utf8');
      // A command can write files before the shell crashes or times out.
      // Keep ordinary program exit codes available to the model for debugging.
      const fatal=code==null||!returnedNativeExit&&[0xc0000005,0xc0000409,0xc0000374,0xc000013a,0xc00000fd].includes(code>>>0);
      const unconfirmed=timeoutHit||signal.aborted||fatal;
      const label=timeoutHit?'命令已超时':signal.aborted?'命令已取消':
        fatal?terminal.label+' 进程异常结束'+(code==null?'':'（0x'+(code>>>0).toString(16).toUpperCase()+'）'):
        /\bStart-Process\b/i.test(command)&&!checks.length?'PowerShell exit '+code+'（仅外层，子进程须核对 ExitCode）':'exit '+code;
      const receipt={ok:code===0&&!unconfirmed,exit:code,unconfirmed,text:label+'\n'+data+(lost?'\n（达到 500 KiB 采集上限）':'')};
      resolve(unconfirmed?tag(receipt,timeoutHit?'TOOL_TIMEOUT':'TOOL_FAILED'):receipt);
    });
  });
}
function describe(name,args,bridge){
  if(name==='batch_files'){
    if(!Array.isArray(args.items)||!args.items.length)throw new Notice('请列出文件清单。');
    const backup=backupName(args),restore=restorePlans.get(args),preview={},paths=[];
    // For multi-path edits Cindy passes only the title and paths to its
    // reviewer. Preserve source/destination pairs, including restore copies.
    for(const [i,item] of args.items.entries()){
      const from=allowedText(item?.from,1,2048),to=allowedText(item?.to,1,2048);
      if(i<6)preview['第'+(i+1)+'项']=from+' → '+to;
      paths.push(from,to);
      if(backup)paths.push(savedName(backup,i,from));
    }
    if(backup)for(const name of ['pending.json','index.json','.gitignore'])paths.push(path.join(backup,name));
    if(args.items.length>6)preview['其余']=(args.items.length-6)+' 项见下方完整清单';
    return {kind:backup?'move':'edit',title:(backup?'移动':restore?'按清单恢复':'复制')+' '+args.items.length+' 个文件'+(backup?' · 保留原件':' · 左边是原来的，右边是新的，不会覆盖'),
      rawInput:{...preview,operation:args.operation,items:args.items,paths,...(restore?{manifest:restore.manifest}:{}),...(backup?{backup}:{})}};
  }
  // Cindy derives the edit preview from these exact field names on the Edit card.
  if(name==='edit_file')return {title:'Edit',kind:'edit',rawInput:{path:args.path,file_path:args.path,old_string:args.old_text,new_string:args.new_text,replace_all:allMatches(args)}};
  if(name==='lookup_papers')return {title:'Crossref · 核对文献',kind:'search',rawInput:{query:args.query}};
  if(name==='save_references')return {title:'把核对过的文献加进文档',kind:'edit',rawInput:{file_path:args.path,content:args.items.map(citation).join('\n')}};
  const desc={list_files:['List','search'],read_file:['Read','read'],search_text:['Search','search'],write_file:['Write','edit'],terminal:['PowerShell','execute'],lookup_tools:['查找 Cindy 工具','search'],ask_adviser:['请 Claude 出主意','think']};
  if(name==='call_tool'){
    const tool=bridge.get(args.id);
    if(!tool&&bridge.available&&/^t\d+$/.test(args.id))throw tag(new Notice('先查找并选择有效工具及参数。'),'TOOL_MISSING');
    if(!tool||!args.arguments||Array.isArray(args.arguments)||typeof args.arguments!=='object')throw new Notice('先查找并选择有效工具及参数。');
    checkTool(tool.name,args.arguments);
    return {title:tool.name,kind:({Bash:'execute',Read:'read',Write:'edit',Edit:'edit'})[tool.name]||'other',rawInput:args.arguments};
  }
  if(!Object.hasOwn(desc,name))throw new Notice('本轮未开放该工具。');
  const [title,kind]=desc[name];
  const rawInput=args.path?{...args,file_path:args.path}:args;
  return {title,kind,rawInput};
}
// Format only a digest we computed locally. Do not exempt matching text
// in user files, tool arguments or model output from contact masking.
const wireDigest=digest=>contactOnly(sensitiveReason(digest))?digest.replace(/.{8}(?=.)/g,'$&-'):digest;
// Native Edit aliases are output only. They may not change replacement scope.
const allMatches=args=>args.replace_all===true&&!Object.hasOwn(args,'old_string')&&!Object.hasOwn(args,'new_string');
// Receipt identity follows the same defaults and newline handling as the
// file tools. It never grants access: resolveInside and the preview run as usual.
function fileAction(project,name,args){
  const location=p=>{
    if(typeof p!=='string')return null;
    let file=path.resolve(project.real,p);
    if(process.platform==='win32'&&/~[a-z0-9]/i.test(file)){
      try{file=fs.realpathSync.native(resolveInside(project,p));}catch{/* Keep the literal name. */}
    }
    return process.platform==='win32'?file.toLowerCase():file;
  };
  if(name==='batch_files'){
    const items=Array.isArray(args.items)?args.items.map(i=>JSON.stringify([location(i?.from),location(i?.to)])).sort():[];
    return {key:hash(JSON.stringify([name,args.operation,items]))};
  }
  const file=hash(JSON.stringify([name,location(args.path)]));
  const lines=s=>typeof s==='string'?s.replace(/\r\n?/g,'\n'):null;
  const payload=name==='edit_file'?[lines(args.old_text),lines(args.new_text),allMatches(args)]:[args.content];
  return {key:hash(JSON.stringify([file,...payload])),file};
}
function fileChange(name,args,was,digest,receipt={}){
  if(name==='write_file'){
    if(was!==null&&wireDigest(digest)!==args.sha256&&digest!==args.sha256)throw new Notice('已有同名文件，请先读取、核对指纹后再覆盖。');
    return allowedText(args.content,0);
  }
  if(was===null)throw new Notice('原文件不存在。');
  const normalized=was.replace(/\r\n?/g,'\n'),needle=allowedText(args.old_text).replace(/\r\n?/g,'\n');
  const replacement=allowedText(args.new_text,0),all=allMatches(args);
  let pos=normalized.indexOf(needle);
  if(pos<0||(!all&&pos!==normalized.lastIndexOf(needle)))throw new Notice('原文不唯一或已变化，请重读。');
  const fallback=was.match(/\r\n?|\n/)?.[0]||'\n';
  let raw=0,norm=0,breakAt=was.indexOf('\r\n'),content='';
  function advance(index){
    let end=raw+index-norm;
    while(breakAt!==-1&&breakAt<end){end++;breakAt=was.indexOf('\r\n',breakAt+2);}
    raw=end;norm=index;return end;
  }
  // Keep a lone CR and the next LF as two line breaks even if an
  // intervening string was removed or became an empty replacement line.
  let endsInCR=false;
  function append(part){
    if(!part)return;
    if(endsInCR&&part[0]==='\n')content+='\n';
    content+=part;endsInCR=part.endsWith('\r');
  }
  receipt.count=0;
  while(pos>=0){
    const previous=raw,start=advance(pos),end=advance(pos+needle.length);
    const ends=was.slice(start,end).match(/\r\n?|\n/g)||[];
    append(was.slice(previous,start));
    let n=0,offset=0;
    for(const m of replacement.matchAll(/\r\n?|\n/g)){
      append(replacement.slice(offset,m.index));
      append(ends[n++]||ends.at(-1)||fallback);
      offset=m.index+m[0].length;
    }
    append(replacement.slice(offset));
    receipt.count++;
    if(content.length>32*1024*1024)throw new Notice('替换结果过大，未写入。请缩小修改范围。');
    if(!all)break;
    pos=normalized.indexOf(needle,norm);
  }
  append(was.slice(raw));return content;
}
function fileStamp(file,digest){
  const stat=fs.statSync(file,{bigint:true});
  return [stat.dev,stat.ino,stat.mtimeNs,digest].join('/');
}
function newReferences(items,before){
  const seen=new Set(referenceDois(before));
  return items.filter(p=>!seen.has(p.doi));
}
// Derive both the displayed additions and the approval stamp from one read.
// Never send a document's old text to the model as part of this preview.
function previewReferences(project,args){
  const file=writeTarget(project,args.path);
  if(!fs.existsSync(file))return {items:args.items,stamp:'new'};
  const was=read(file),digest=hash(was);
  return {items:newReferences(args.items,was),stamp:fileStamp(file,digest),digest};
}
// A move keeps the original in a fresh recovery directory. Targets are always
// exclusive copies, so an existing name is never overwritten, even in a race.
const recovery=new WeakMap();
function backupName(args){
  if(args.operation!=='move')return;
  if(!recovery.has(args))recovery.set(args,path.join('.cindy-undo',require('node:crypto').randomUUID()));
  return recovery.get(args);
}
const savedName=(backup,i,from)=>path.join(backup,String(i+1)+path.extname(from));
function transferStamp(file){
  const st=fs.lstatSync(file,{bigint:true});
  if(!st.isFile()||st.nlink!==1n)throw new PathIssue('REGULAR_FILE','只能整理普通文件，不能处理目录或链接。');
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
}
// The model names a journal, never the direction of a restore. Expand it
// into ordinary non-overwriting copies before deduplication and approval.
// A journal is untrusted project data. It cannot expand the workspace.
const restorePlans=new WeakMap();
function batchInput(project,args,secrets){
  if(args?.operation!=='restore'){
    if(args?.manifest!==undefined)throw new Notice('按清单恢复请只指定 operation=restore 和 manifest。');
    return args;
  }
  if(!secrets?.personal||args.items!==undefined)throw new Notice('恢复只需要清单路径 manifest，请勿另填 items。');
  const root={real:project.real,key:project.key};
  const file=resolveInside(root,allowedText(args.manifest,1,2048)),manifest=path.relative(root.real,file);
  if(!/^\.cindy-undo[\\/][a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}[\\/]index\.json$/i.test(manifest))
    throw new Notice('请选择本项目移动工具生成的 .cindy-undo 恢复清单。');
  const stamp=transferStamp(file);
  let rows;
  try{rows=JSON.parse(documentOf(file).text);}catch{throw new Notice('无法读取恢复清单，未复制任何文件。');}
  if(!Array.isArray(rows)||!rows.length)throw new Notice('清单中没有可恢复的文件。');
  const items=rows.map((row,i)=>{
    const to=allowedText(row?.from,1,2048),from=allowedText(row?.original,1,2048);
    const source=resolveInside(root,from),target=resolveInside(project,to,true);
    if(source!==savedName(path.dirname(file),i,to)||insideUndo(root,target)||
       /[\r\n]/.test(from+to)||sensitive(from,secrets)||sensitive(to,secrets))
      throw new Notice('清单条目与当前备份不匹配，未恢复文件。');
    return {from,to};
  });
  const result={operation:'copy',items};
  restorePlans.set(result,{manifest,stamp});
  return result;
}
const insideUndo=(project,file)=>contains(path.join(project.real,'.cindy-undo'),file);
function writeTarget(project,name){
  const target=resolveInside(project,allowedText(name),true);
  if(insideUndo(project,target))throw new Notice('内置文件工具不能修改恢复目录。请将副本恢复到原位置或另存后再编辑。');
  return target;
}
function transfers(project,args){
  const restore=restorePlans.get(args);
  if(restore&&transferStamp(resolveInside(project,restore.manifest))!==restore.stamp)
    throw new Notice('恢复清单已变化，请重新核对。');
  if(!['move','copy'].includes(args.operation)||!Array.isArray(args.items)||!args.items.length)
    throw new Notice('请明确指定复制或移动，并列出来源和完整目标文件名。');
  const move=args.operation==='move',targets=new Set(),sources=new Set(),backup=backupName(args);
  const volume=fs.statSync(project.real,{bigint:true}).dev;
  if(backup&&fs.existsSync(resolveInside(project,backup,true)))throw new Notice('恢复目录已存在，请重新确认。');
  const files=args.items.map((item,i)=>{
    const to=resolveInside(project,allowedText(item?.to),true);
    if(insideUndo(project,to))throw new Notice('目标指向备份目录，请核对方向。整批恢复只传 operation=restore 和 manifest。');
    const from=resolveInside(project,allowedText(item.from),move);
    if(move&&insideUndo(project,from))throw new Notice('原件留在备份目录。要恢复文件，请从备份复制或指定恢复清单。');
    const stamp=transferStamp(from);
    if(move&&fs.statSync(from,{bigint:true}).dev!==volume)
      throw new Notice('原件和项目不在同一卷，无法保留原件。可先复制，不能直接移动。');
    if(fs.existsSync(to)||targets.has(to.toLowerCase())||(move&&sources.has(from.toLowerCase())))
      throw new PathIssue('COLLISION','有同名目标或重复移动项，本批未执行。请核对 '+path.basename(to)+'，不要改用覆盖。');
    let parent=path.dirname(to);
    while(!fs.existsSync(parent)&&parent!==path.dirname(parent))parent=path.dirname(parent);
    if(!fs.statSync(parent).isDirectory())throw new Notice('目标的上级不是目录，本批未执行。');
    targets.add(to.toLowerCase());sources.add(from.toLowerCase());
    return {from,to,stamp,...(backup?{saved:savedName(backup,i,from)}:{})};
  });
  for(const file of files){
    for(let p=path.dirname(file.to);p!==path.dirname(p);p=path.dirname(p)){
      if(targets.has(p.toLowerCase()))throw new Notice('文件与目录的目标名称冲突，本批未执行。');
    }
  }
  return files;
}
async function fileHash(file,signal){
  const digest=require('node:crypto').createHash('sha256');
  for await(const chunk of fs.createReadStream(file,{signal}))digest.update(chunk);
  return digest.digest('hex');
}
async function batchFiles(project,args,{signal,secrets,checkBatch}){
  if(!secrets?.personal)throw new Notice('当前角色不允许批量整理。');
  const files=transfers(project,args),backup=backupName(args),made=[],moved=[];
  // Journal the plan before moving anything. Only publish an index for
  // originals that really reached the recovery folder.
  let planStamp,ignoreStamp,indexReady=false;
  function publishIndex(){
    if(!planStamp)return;
    if(moved.length&&!indexReady){
      const rows=moved.map(({saved},i)=>({from:args.items[i].from,to:args.items[i].to,original:saved}));
      fs.writeFileSync(resolveInside(project,path.join(backup,'index.json'),true),JSON.stringify(rows,null,2),{flag:'wx',flush:true});
      indexReady=true;
    }
    const pending=resolveInside(project,path.join(backup,'pending.json'),true);
    stable(pending,planStamp);
    fs.unlinkSync(pending);planStamp=null;
    if(!moved.length){
      const ignore=resolveInside(project,path.join(backup,'.gitignore'),true);
      stable(ignore,ignoreStamp);
      fs.unlinkSync(ignore);
      fs.rmdirSync(resolveInside(project,backup,true));
    }
  }
  const check=()=>{signal.throwIfAborted();checkBatch?.();};
  const stable=(file,stamp)=>{
    if(transferStamp(file)!==stamp)throw new Notice('文件在整理过程中已变化。');
  };
  try{
    for(const f of files){
      check();
      stable(resolveInside(project,f.from,!!backup),f.stamp);
      resolveInside(project,f.to,true);
      fs.mkdirSync(path.dirname(f.to),{recursive:true});
      resolveInside(project,f.to,true);
      await fs.promises.copyFile(f.from,f.to,fs.constants.COPYFILE_EXCL);
      f.created=transferStamp(f.to);made.push(f);
      check();
      const original=await fileHash(f.from,signal);
      if(original!==await fileHash(f.to,signal))throw new Notice('复制后内容校验未通过。');
      stable(f.from,f.stamp);stable(f.to,f.created);
      const times=fs.statSync(f.from);
      fs.utimesSync(f.to,times.atime,times.mtime);f.created=transferStamp(f.to);
    }
    check();
    for(const f of made){
      stable(resolveInside(project,f.from,!!backup),f.stamp);
      stable(resolveInside(project,f.to,true),f.created);
    }
    if(backup){
      const dir=resolveInside(project,backup,true);
      fs.mkdirSync(path.dirname(dir),{recursive:true});
      fs.mkdirSync(resolveInside(project,backup,true));
      fs.writeFileSync(path.join(dir,'.gitignore'),'*\n',{flag:'wx'});
      ignoreStamp=transferStamp(path.join(dir,'.gitignore'));
      const pending=path.join(dir,'pending.json');
      const manifest=files.map(({saved},i)=>({from:args.items[i].from,to:args.items[i].to,original:saved}));
      fs.writeFileSync(pending,JSON.stringify(manifest,null,2),{flag:'wx',flush:true});
      planStamp=transferStamp(pending);
      for(const f of files){
        check();stable(resolveInside(project,f.from,true),f.stamp);stable(resolveInside(project,f.to,true),f.created);
        const saved=resolveInside(project,f.saved,true);
        if(fs.existsSync(saved))throw new Notice('恢复文件名已占用。');
        fs.renameSync(f.from,saved);moved.push(f);
      }
    }
    for(const f of made){
      stable(resolveInside(project,f.to,true),f.created);
      if(backup&&(fs.existsSync(f.from)||!fs.existsSync(resolveInside(project,f.saved))))throw new Notice('移动后核验未通过。');
    }
    publishIndex();
  }catch(e){
    // Do not overwrite a concurrent edit during recovery. Only discard the
    // unchanged copies created by this call, never an uncertain destination.
    let uncertain=false;
    try{publishIndex();}catch{uncertain=true;}
    for(const f of moved.reverse()){
      try{
        fs.copyFileSync(resolveInside(project,f.saved),resolveInside(project,f.from,true),fs.constants.COPYFILE_EXCL);
        f.stamp=transferStamp(f.from);
      }catch{uncertain=true;}
    }
    for(const f of made){
      try{
        stable(resolveInside(project,f.from,!!backup),f.stamp);
        stable(resolveInside(project,f.to,true),f.created);
        fs.unlinkSync(f.to);
      }catch{uncertain=true;}
    }
    const reason=({EBUSY:'文件正在使用。',EPERM:'系统拒绝了操作或文件正在使用。',EACCES:'目标或原件权限不足。',ENOSPC:'磁盘空间不足。'})[e?.code]||'';
    const note=uncertain?'部分文件状态已变化，结果未知。请核对目标和原件，不会自动重做。':
      '批量整理中断。已保留或还原原文件，未完成的空目录可能保留。';
    const hint=indexReady?' 恢复清单 '+path.join(backup,'index.json'):planStamp?' 请核对未完成的移动计划 '+path.join(backup,'pending.json'):'';
    throw new Notice(reason+note+hint);
  }
  const text='已'+(backup?'移动':restorePlans.has(args)?'恢复':'复制')+'并核对 '+files.length+' 个文件。逐一比对了每对源文件和目标文件的 SHA-256，全部一致。'+
    (backup?'原件和恢复清单保留在 '+path.join(backup,'index.json')+'。':'');
  return {ok:true,written:true,verified:true,count:files.length,text};
}
function rememberWrite(progress,name,args,result,secrets,project){
  const batch=name==='batch_files';
  progress.writes+=batch?result.count:1;
  if(batch&&args.operation==='move')progress.recovery=path.join(backupName(args),'index.json');
  const paths=batch?args.items.map(item=>item.to):[args.path];
  for(const p of paths){
    const absolute=secrets?.personal&&project?.real?path.resolve(project.real,p):'';
    const file=absolute&&contains(project.real,absolute)?path.relative(project.real,absolute):path.basename(p);
    const size=Buffer.byteLength(file)+4;
    if(!secrets?.personal&&progress.files?.size>=3)break;
    if((progress.pathBytes||0)+size>6000){progress.pathsClipped=true;continue;}
    if(!progress.files?.has(file)&&file.length<=(secrets?.personal?1024:100)&&!/[\p{Cc}\p{Cf}<>]/u.test(file)&&!privatePath(file)&&!sensitive(file,secrets)){
      progress.files?.add(file);progress.pathBytes=(progress.pathBytes||0)+size;
    }
  }
}
function verifyEdit(name,args,before,after,secrets){
  if(!secrets?.personal)return false;
  const old=visibleMaterial(before||'',secrets,args.path),now=visibleMaterial(after,secrets,args.path);
  if(!old.opaque&&!now.opaque&&!old.fingerprint&&!now.fingerprint)return false;
  if(name!=='edit_file'||old.opaque||now.opaque||old.fingerprint!==now.fingerprint)
    throw new Notice('文件包含未展示的凭据，未写入。请用 edit_file 只修改其他段落。');
  // The exact same edit must work on the visible document as well. A
  // replacement cannot match inside a protected span, even with replace_all.
  if(fileChange(name,args,old.text)!==now.text)
    throw new Notice('编辑会影响未展示的凭据，未写入。请只修改其他段落。');
  return true;
}
function noPlaceholder(name,args){
  if(['edit_file','write_file','terminal','call_tool','batch_files'].includes(name)&&JSON.stringify(args).includes(hiddenValue))
    throw new Notice('参数包含凭据占位符，本次未执行。请只处理可见的原文。');
}
function writeStamp(project,name,args,preflight=false,secrets){
  if(secrets?.personal)noPlaceholder(name,args);
  if(name==='batch_files')return hash(JSON.stringify(transfers(project,args)));
  if(!['edit_file','write_file','save_references'].includes(name))return '';
  const file=writeTarget(project,args.path);
  if(!fs.existsSync(file)){
    if(preflight&&name!=='save_references')fileChange(name,args,null);
    return 'new';
  }
  const doc=documentOf(file);
  if(preflight&&name!=='save_references'){
    const content=fileChange(name,args,doc.text,doc.digest);
    verifyEdit(name,args,doc.text,content,secrets);
    doc.encode(content);
  }
  return fileStamp(file,doc.digest);
}
function unchangedAfterApproval(project,name,args,stamp){
  // An unreadable, relinked, or newly non-text target cannot be verified either.
  try{return stamp===writeStamp(project,name,args);}catch{return false;}
}
async function local(name,args,ctx){
  const {project,signal,bridge,secrets}=ctx;
  signal.throwIfAborted();
  if(secrets?.personal)noPlaceholder(name,args);
  if(toolReason(args,secrets))throw new Notice('工具参数出现敏感信息，已暂停。');
  const ok=text=>({ok:true,text});
  switch(name){
    case 'lookup_papers':return lookupPapers(args.query,ctx);
    case 'batch_files':return batchFiles(project,args,ctx);
    case 'list_files':return ok(listPage(project,args,secrets?.personal&&!ctx.references));
    case 'read_file':{
      const file=resolveInside(project,allowedText(args.path));
      const doc=documentOf(file);
      if(ctx.outputReceipt){
        // Never promote a saved entry to evidence or expose the old contents of the destination.
        if(doc.digest!==ctx.outputReceipt.digest)throw new Notice('回读时目标文档已变更，结果未知。请先核对，不自动重写。');
        if(!ctx.outputReceipt.content)return ok('已回读核对，所选 DOI 已存在，本次没有追加。');
        return ok('已回读核对，仅展示最近一次实际追加的文献。\n'+ctx.outputReceipt.content);
      }
      const original=doc.text,personal=secrets?.personal&&!ctx.references;
      if(personal)doc.text=visibleMaterial(original,secrets,args.path).text;
      return ok(readPage(doc,args,!ctx.references,personal&&original===doc.text,personal&&toolPath(project,file)));
    }
    case 'search_text':
      if(secrets?.personal&&!ctx.references&&(args.regex===true||args.pattern!==undefined))
        return ok(await projectSearch(project,args,secrets,signal));
      return ok(search(project,args,ctx.references?.outputOnly,ctx.references?undefined:secrets));
    case 'write_file':
    case 'save_references':
    case 'edit_file':{
      const file=writeTarget(project,args.path);
      const exists=fs.existsSync(file);
      const doc=exists&&name!=='save_references'?documentOf(file):null,receipt={};
      const was=exists?(doc?doc.text:read(file)):null;let content,appended,added;
      if(name==='save_references'){
        const before=(was||'').toLowerCase();
        const additions=newReferences(args.items,before);
        if(!additions.length){
          ctx.references?.saved(args.path,hash(was||''),'');
          return {...ok('文档中已有所选 DOI，没有重复写入。'),written:false,verified:true,added:0};
        }
        const nl=before.includes('\r\n')?'\r\n':'\n';
        added=additions.length;
        appended=additions.map(citation).join(nl);
        // Preserve existing line endings without adding an extra blank line per append.
        const gap=!was||/\n[ \t]*\r?\n$/.test(was)?'':was.endsWith('\n')?nl:nl+nl;
        content=(was||'')+gap+appended+nl;
        if(Buffer.byteLength(content)>2*1024*1024)throw new Notice('追加后文档将超过 2 MiB，未写入。请另选文件。');
      }else content=fileChange(name,args,was,doc?.digest,receipt);
      const kept=verifyEdit(name,args,was,content,secrets);
      if(!secrets?.personal){
        const original=exists&&sensitiveReason(was,secrets);
        if(original&&!contactOnly(original))throw new Notice('原文件中检测到敏感信息，已暂停。');
        if(original&&name==='write_file')return {ok:false,executed:false,text:'原文含未展示的联系方式，未覆盖。请用 edit_file 局部修改其余段落，保留原有联系方式。'};
        const edited=sensitiveReason(content,secrets);
        if(edited&&!contactOnly(edited))throw new Notice('拼接后的文件含敏感信息，未写入。');
        if((original||edited)&&JSON.stringify(contacts(was||''))!==JSON.stringify(contacts(content)))
          return {ok:false,executed:false,text:'本次编辑会改变未展示的联系方式，未写入。请只编辑其他段落。'};
      }
      const payload=doc?doc.encode(content):content;
      if(Buffer.byteLength(payload)>32*1024*1024)throw new Notice('写入后的文件过大，未改动。');
      if(exists){
        const current=documentOf(resolveInside(project,args.path));
        if(current.digest!==(doc?.digest??hash(was)))throw new Notice('文件被其他程序修改，已暂停。');
        try{atomic(file,payload);}
        catch(e){
          if(['EPERM','EACCES','EBUSY'].includes(e.code)){
            const unchanged=documentOf(resolveInside(project,args.path)).digest===current.digest;
            if(unchanged)return tag({ok:false,executed:false,text:'文件只读、被占用或无写入权限，已核对原文件内容未变，未写入。检查属性和权限后可重试。'},e.code);
          }
          throw e;
        }
      }
      else{fs.mkdirSync(path.dirname(file),{recursive:true});resolveInside(project,args.path,true);fs.writeFileSync(file,content,{flag:'wx'});}
      const digest=doc&&doc.encoding!=='UTF-8'?hash(payload):hash(content);
      if(name==='save_references'){
        let confirmed=false;
        try{confirmed=read(resolveInside(project,args.path))===content;}catch{}
        if(!confirmed)throw new Notice('追加后未能回读确认，结果未知。请先核对文档，不自动重写。');
        ctx.references?.saved(args.path,digest,appended);
        return {...ok('已追加并回读核对 '+args.path+' · sha256 '+wireDigest(digest)),written:true,verified:true,added,appended};
      }
      return {...ok('已写入 '+args.path+(receipt.count?' · 替换 '+receipt.count+' 处':'')+(doc?' · 保留原编码 '+doc.encoding:' · UTF-8')+(kept?' · 未改动隐藏凭据':'')+' · sha256 '+wireDigest(digest)),written:true};
    }
    case 'terminal':{
      const result=await runPowerShell(project,allowedText(args.command,1,24000),args.timeout_seconds,signal,secrets);
      if(result.unconfirmed)throw tag(new Notice(result.text.split('\n',1)[0]+'，执行结果未知。请先核对现场，不会重复执行。'),tagOf(result));
      return result;
    }
    case 'lookup_tools':return bridge.discover(args.find,signal);
    case 'call_tool':{
      const tool=bridge.get(args.id);if(!tool)throw new Notice('未找到该 Cindy 工具。');
      return tool.link.invoke(tool.name,args.arguments,signal,secrets,ctx.skipContacts);
    }
    default:throw new Notice('本轮未开放该工具。');
  }
}
// A user-supplied expression may take unbounded time. Run pattern searches
// on their own thread so cancellation and interactive approvals still work.
function projectSearch(project,args,secrets,signal){
  const {Worker}=require('node:worker_threads');
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{execArgv:[],env:windowsEnv(),workerData:{project,args,secrets:[...secrets]}});
    let finished=false;
    const done=(error,value)=>{
      if(finished)return;
      finished=true;clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      void worker.terminate().catch(()=>{});
      if(error)reject(error);else resolve(value);
    };
    const abort=()=>done(signal.reason);
    const timer=setTimeout(()=>done(new Notice('搜索耗时过长。请限定子目录、简化表达式或使用字面量。')),15000);
    signal.addEventListener('abort',abort,{once:true});
    worker.once('error',()=>done(new Notice('无法启动搜索，请重试或使用字面量。')));
    worker.once('exit',()=>done(new Notice('搜索未完成，请缩小范围。')));
    worker.once('message',msg=>done(msg.issue?new PathIssue(msg.issue,msg.error):msg.error?new Notice(msg.error):null,msg.text));
  });
}
if(require.main===module){
  const {parentPort,workerData}=require('node:worker_threads');
  if(parentPort){
    const {project,args,secrets}=workerData;
    try{parentPort.postMessage({text:search(project,args,undefined,Object.assign(secrets,{personal:true}))});}
    catch(err){parentPort.postMessage({issue:err instanceof PathIssue?err.code:undefined,
      error:err instanceof Notice?err.message:'搜索失败，请核对路径及表达式。'});}
  }
}
module.exports={definitions,batchInput,rememberWrite,externalRead,citation,paperText,referenceDois,describe,local,resolveInside,sameProjectFile,fileAction,bibliography,titleKey,runPowerShell,writeStamp,unchangedAfterApproval,PathIssue,referenceArgs,previewReferences};
