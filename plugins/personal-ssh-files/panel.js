'use strict';
(() => {
  const $=id=>document.getElementById(id);
  const out=$('content');
  const text=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const channel=new BroadcastChannel('personal-ssh-files-guide-13');
  const pending=new Map();
  function rpc(method,params={}){
    const id=Array.from(crypto.getRandomValues(new Uint8Array(18)),n=>n.toString(16).padStart(2,'0')).join('');
    return new Promise((resolve,reject)=>{
      const send=()=>channel.postMessage({type:'request',id,method,params});
      const retry=setInterval(send,650);
      const timer=setTimeout(()=>{
        clearInterval(retry);pending.delete(id);
        reject(Error('插件暂时没有响应。请先重新检测，确认进度后再继续。'));
      },method==='folderPick'?185000:25000);
      pending.set(id,{retry,timer,resolve,reject});
      send();
    });
  }
  channel.onmessage=({data})=>{
    const call=pending.get(data?.id);
    if(!call||!['ack','reply'].includes(data.type))return;
    clearInterval(call.retry);
    if(data.type==='ack')return;
    clearTimeout(call.timer);pending.delete(data.id);
    if(data.result?.notice)call.reject(Error(data.result.notice));else call.resolve(data.result);
  };
  const value=id=>$(id)?.value.trim()||'';
  const button=(act,label,css='primary')=>'<button type="button" data-act="'+act+'" class="'+css+'">'+text(label)+'</button>';
  const actions=(...html)=>'<div class="actions">'+html.join('')+'</div>';
  const heading=(title,desc)=>'<h2 id="title" tabindex="-1">'+text(title)+'</h2><p>'+text(desc)+'</p>';
  const note=(s,warn=false)=>'<div class="note'+(warn?' warn':'')+'">'+text(s)+'</div>';
  const pair=(name,x)=>'<div class="val"><span>'+text(name)+'</span><code>'+text(x)+'</code></div>';
  const box=(...rows)=>'<div class="box">'+rows.join('')+'</div>';
  const input=(id,label,hint,v='',size=512)=>'<label for="'+id+'">'+text(label)+'</label><input id="'+id+'" autocomplete="off" spellcheck="false" maxlength="'+size+'" placeholder="'+text(hint)+'" value="'+text(v)+'">';
  const area=(id,label,hint,v='')=>'<label for="'+id+'">'+text(label)+'</label><textarea rows="3" id="'+id+'" autocomplete="off" spellcheck="false" maxlength="512" placeholder="'+text(hint)+'">'+text(v)+'</textarea>';
  const copyBlock=(id,label,v,rows=2,caption='复制')=>'<div class="copyhead"><span>'+text(label)+'</span>'+button('copy-'+id,caption,'copy')+'</div><textarea id="'+id+'" readonly spellcheck="false" aria-label="'+text(label)+'" rows="'+rows+'">'+text(v)+'</textarea>';
  const more=(title,body)=>'<details><summary>'+text(title)+'</summary>'+body+'</details>';
  const endpoint=(host,port)=>'<div class="row"><div>'+input('host','服务器 IP 或域名','例：ssh.example.org',host,253)+'</div><div class="port">'+input('port','SSH 端口','22',port||'22',5)+'</div></div>';
  const addressOf=a=>pair('服务器',a.address)+pair('SSH 端口',a.port);
  const hostIdentity=a=>box(addressOf(a),pair('Linux 用户',a.user),pair('主机指纹',a.serverFingerprint));
  const inviteLine=a=>'CINDY-INVITE '+a.address+' '+a.port;
  const copyHelp='如果自动复制受限，请选中文字，按 Ctrl+C。';
  let role='join',view={stage:'loading'},editor=false,preview=null,proof=null,admin={},adminStep=0;
  let waiting=false,timer,tipTimer;
  let folders=null,chosen=null;
  const market='sokouu87/cindy-ssh-files';
  const probe='只读取当前项目的 probe.txt，回复它的第一行，不要修改任何文件。';
  const edit='只把 probe.txt 第二行的 state=ready 改成 state=ok，保留其他内容。如果拒绝请立即停止。';
  function tip(msg){
    clearTimeout(tipTimer);$('toast').textContent=msg;$('toast').hidden=false;
    tipTimer=setTimeout(()=>{$('toast').hidden=true;},3000);
  }
  function warn(msg){
    $('alert').textContent=msg||'';$('alert').hidden=!msg;
    if(msg)$('alert').scrollIntoView({block:'nearest'});
  }
  async function copy(id){
    const field=$(id);if(!field?.readOnly)return;
    try{await navigator.clipboard.writeText(field.value);tip('已复制');return;}catch{}
    if(field.closest('details'))field.closest('details').open=true;
    field.focus();field.select();
    try{if(document.execCommand('copy')){tip('已复制');return;}}catch{}
    tip(copyHelp);
  }
  function progress(steps,index){
    $('steps').innerHTML=steps.map((label,i)=>'<li'+(i<index?' class="past"':i===index?' aria-current="step"':'')+'><span>'+(i<index?'✓':i+1)+'</span>'+text(label)+'</li>').join('');
  }
  function adminContent(){
    progress(['发送邀请','核对公钥','开通账号'],adminStep);
    if(adminStep===0){
      if(admin.invite)return heading('把邀请发给朋友','建议从自定义市场安装以接收更新。朋友点「使用 → 我来接入」，再粘贴邀请。')+
        copyBlock('inviteText','连接邀请',inviteLine(admin.invite),2,'复制邀请')+
        more('需要连操作说明一起发？',copyBlock('instructions','发给朋友的说明','在 Windows Cindy 的插件页点「＋ → 添加插件市场」，填入 '+market+'，安装「个人 SSH · 本机文件」。也可从文件导入 .cindy 手动更新。点「使用 → 我来接入」，粘贴整段说明或单独复制下一行。\n'+inviteLine(admin.invite)+'\n核对地址后创建个人密钥，只回发 ssh-ed25519 开头的公钥。密钥口令、私钥和 Claude 登录码都不要发给我。',5,'复制说明'))+
        actions(button('gotKey','已收到公钥，继续'),button('changeHost','修改地址','link'));
      return heading('邀请朋友使用服务器','填入你在 Netcatty 使用的 SSH 地址和端口。每位朋友都用独立的 Linux 用户和自己的 Claude 账号。')+
        endpoint(admin.address,admin.port)+
        note('只邀请你信任的人。开通后对方有普通 Linux 用户的 SSH 登录权限。',true)+
        actions(button('makeInvite','生成邀请'),button('gotKey','我已有朋友的公钥','link'));
    }
    if(adminStep===1){
      return heading('核对朋友的个人公钥','只粘贴朋友从向导复制的整行公钥。插件会计算指纹，并从本机自带的模板生成脚本。')+
        (admin.invite?box(addressOf(admin.invite)):'')+
        area('pub','朋友的公钥','ssh-ed25519 … cindy-xxxxxxxx',admin.key?.publicKey)+
        '<small>不用输入服务器密码、密钥口令或 Claude 登录码。</small>'+
        actions(button('makeScript','核对公钥并生成脚本'),button('adminStart','返回邀请','link'));
    }
    const k=admin.key;
    return heading('在 Netcatty 确认开户','核对目标服务器和朋友的公钥指纹。在自己的 root 终端粘贴脚本，确认终端显示相同指纹后再输入 YES。')+
      box(admin.invite?addressOf(admin.invite):'',pair('Linux 用户',k.user),pair('朋友的公钥指纹',k.keyFingerprint))+
      more('用普通用户登录了服务器？','<p>有管理权限时，先单独运行 <code>sudo -i</code>，确认已进入 root 终端再粘贴脚本。完成后用 <code>exit</code> 退出 root。</p>')+
      actions(button('copy-script','复制 Netcatty 脚本'),button('gotKey','换一把公钥','link'))+
      more('查看完整脚本','<textarea id="script" readonly rows="8" aria-label="服务器脚本" spellcheck="false">'+text(k.script)+'</textarea>')+
      note('执行成功后，把 CINDY-OK 开头的整行发给这位朋友，另核对服务器主机指纹。不要发送终端截图或登录信息。')+
      actions(button('another','邀请下一位',''),button('adminStart','回到邀请','link'));
  }
  function blocked(need){
    const detail={
      node:['需要 Node.js 24 或更高版本','安装官方 Windows x64 长期支持版，保留 npm。安装后回这里点「重新检测」。'],
      openssh:['需要 Windows OpenSSH 客户端','在 Windows 设置 → 可选功能中添加 OpenSSH 客户端，然后重新检测。无需启用 SSH 服务器。'],
      powershell:['未找到 Windows PowerShell','请检查 Windows PowerShell 5.1 是否可用。'],
      framework:['未找到 .NET Framework 编译器','请先修复 Windows 的 .NET Framework 4 组件，再重新检测。'],
      platform:['需要 Windows x64','请在要处理本机文件的 Windows x64 电脑上打开此插件。']
    }[need];
    return heading(...detail)+(need==='node'?copyBlock('download','Node.js 官方下载地址','https://nodejs.org/en/download',1):'')+
      actions(need==='node'&&view.winget?button('node-install','用 WinGet 安装 Node.js'):'',button('refresh','重新检测',''));
  }
  function accessView(){
    const rows=folders.items;
    if(chosen){
      return heading(chosen.ticket?'确认授权文件夹':'更改文件夹权限','仅授权当前 Windows 用户的「个人 SSH · 本机文件」任务。')+
        box(pair('完整路径',chosen.path))+
        '<fieldset class="choice"><legend>此目录允许什么操作</legend>'+
        '<label><input type="radio" name="permission" value="read" checked><span><strong>只读</strong><small>读取、搜索和统计文件夹大小</small></span></label>'+
        '<label><input type="radio" name="permission" value="review"><span><strong>审批后编辑</strong><small>每次编辑或新建都需本人单独批准</small></span></label></fieldset>'+
        note('授权对本机该插件的所有个人任务生效，直到撤销。目录路径、文件内容和搜索结果可能发往远端 Claude。只选允许分享的文件。',true)+
        actions(button('confirmFolder','确认授权'),button('cancelFolder','取消','link'));
    }
    const cards=rows.map((item,i)=>{
      const state=!item.available?'需重新选择':item.mode==='review'?'审批后编辑':'只读';
      return '<li class="grant"><div class="grant-head"><strong>'+text(item.path.split(/[\\/]/).at(-1))+'</strong>'+
        '<span class="level'+(!item.available?' unavailable':'')+'">'+state+'</span></div>'+
        '<code>'+text(item.path)+'</code><div class="grant-tools">'+
        (item.available?button('usage-'+i,'复制统计提问','link')+button('mode-'+i,'更改权限','link'):'')+
        button('revoke-'+i,'撤销授权','link danger')+'</div></li>';
    }).join('');
    return heading('文件夹授权','当前项目始终按项目规则处理。这里选择额外目录，不会开放终端。')+
      '<div class="grant-top"><strong>额外目录　'+rows.length+' / '+folders.limit+'</strong>'+
      (rows.length<folders.limit?button('pickFolder','＋ 添加文件夹'):'')+'</div>'+
      (cards?'<ul class="grants">'+cards+'</ul>':'<div class="empty">尚未授权其他目录。选择「下载」中的测试文件夹即可开始。</div>')+
      (folders.question?copyBlock('usageQuestion','粘贴到本机任务',folders.question,3,'复制提问'):'')+
      '<p class="scope">仅限本 Windows 用户的个人 SSH 任务。撤销后不能再通过该授权访问，已经发出的内容不会被收回。若它也是当前项目，项目本身的权限仍有效。</p>'+
      more('如何验证？','<p>新建任务，问「列出我已授权的文件夹」，再指定一个目录问「只统计这里的文件数量与总大小」。统计在本机完成，遇到受保护项目、链接或限额时会标明不完整。</p>')+
      actions(button('backReady','返回接入向导','link'));
  }
  async function changeFolder(act){
    if(act==='folders'){folders=await rpc('folderList');chosen=null;return true}
    if(!folders)return false;
    if(act==='backReady'){folders=null;chosen=null;return true}
    if(act==='pickFolder'){
      const res=await rpc('folderPick');
      if(!res.cancelled)chosen=res;
      return true;
    }
    if(act==='cancelFolder'){chosen=null;return true}
    if(act==='confirmFolder'&&chosen){
      const mode=out.querySelector('input[name="permission"]:checked')?.value||'read';
      folders=chosen.ticket?await rpc('folderConfirm',{ticket:chosen.ticket,mode}):
        await rpc('folderChange',{revision:folders.revision,id:chosen.id,mode});
      chosen=null;return true;
    }
    const match=/^(mode|revoke|usage)-(\d+)$/.exec(act);
    if(!match)return false;
    const item=folders.items[Number(match[2])];if(!item)throw Error('目录已变化，请重新检测。');
    if(match[1]==='mode')chosen=item;
    if(match[1]==='revoke')folders=await rpc('folderChange',{id:item.id,revision:folders.revision,mode:'remove'});
    if(match[1]==='usage'){
      folders.question='请用 glob 的 usage 功能，只统计文件夹 '+'「'+item.path+'」'+' 的总字节数、文件数和跳过项。若统计不完整请说明，不要读取正文或修改文件。';
    }
    return true;
  }
  function joinContent(){
    const v=view;
    let index={start:0,key:0,reply:1,login:2,ready:3}[v.stage]??0;
    if(proof||v.busy==='finish')index=2;
    progress(['确认地址','交换公钥','本人登录','开始使用'],index);
    if(v.busy){
      const ex=v.busy==='pair'?'请在 OpenSSH 窗口设置个人密钥口令。输入时不会显示字符。':v.busy==='node-install'?'请在系统窗口确认安装，完成后向导将重新检查。':'请回到弹出的本机窗口，按提示解锁密钥并完成官方 Claude Code 登录。看到 PASS 后这里会自动更新。';
      return '<h2 id="title" tabindex="-1"><span class="dot" aria-hidden="true"></span>等待本机窗口完成</h2><p>'+text(ex)+'</p>'+
        note('如需填写登录码，只粘贴到 Claude Code 的官方提示处。请先暂停屏幕共享。',true)+
        '<p>等待期间可以离开本页。重新打开「使用」会读取已保存的进度。</p>';
    }
    if(v.stage==='loading')return heading('正在读取本机进度…','只检查本机安装，不向模型发送消息。');
    if(v.stage==='blocked')return heading('请先核对原来的连接',v.reason)+actions(button('refresh','重新检测'));
    if(v.need&&!v.ready)return blocked(v.need);
    if(v.stage==='ready'){
      if(folders)return accessView();
      return heading(v.last?.ok && v.last.action==='finish'?'连接检查通过':v.last?.reason?'请检查连接':'本机文件桥已安装','新建任务，选择本机项目文件夹。在模型菜单选择「个人 SSH · 本机文件 → 默认模型」，保持「默认权限」。')+
        (v.last?.ok&&v.last.action==='finish'?note('已检查 SSH、本人订阅登录、远端中继和本机文件桥。没有发送模型请求。'):'')+
        '<div class="entry"><div><strong>文件夹授权</strong><small>添加只读目录、授权编辑或撤销访问</small></div>'+button('folders','管理文件夹')+'</div>'+
        (v.pendingRefresh?note('模型菜单尚未刷新，请关闭后再打开。',true):'')+
        (v.sample?copyBlock('practice','练习文件夹',v.sample,2,'复制路径')+copyBlock('probe','第一条测试消息',probe,2,'复制消息')+
          more('如何检查编辑审批？',copyBlock('edit','测试编辑',edit,3)+'<p>第一次拒绝，核对文件内容没有变。再发同一句，只批准这一次，然后重新打开文件检查。未出现审批就写入时请停用插件。</p>'):'')+
        more('查看连接与权限',hostIdentity(v)+'<p>在所选目录中可以读取和搜索，编辑或新建文件需逐次确认。模型没有终端工具。文件正文、路径和操作结果可能发送到远端。</p><p>一个 Windows 用户保留一条个人连接。发新邀请不会改变此连接。请勿手动替换主机指纹。</p>')+
        (v.need?blocked(v.need):actions(!v.sample?button('sample','创建练习文件夹'):'',button('beginCheck','检查连接与登录','')));
    }
    if(v.stage==='login'||proof){
      const mode=proof?'核对回执，准备登录':'继续上次的连接';
      return heading(mode,'请通过可信渠道与管理员核对服务器主机指纹。确认后，会打开本机窗口并检查 SSH 和登录状态。')+
        hostIdentity({...v,...proof})+
        note('请先暂停屏幕共享。用本人浏览器打开终端给出的官方登录链接。若网页给出登录码，只粘贴到 Claude Code 终端，完成后会自动继续安装。',true)+
        '<p>带口令的密钥可能需要你同意启用 Windows 密钥代理。已登录的账号会直接进入检查。首次安装若缺少 SDK，向导从 npm 官方源下载并校验。其余依赖来自插件，远端中继通过 SSH 部署。</p>'+
        actions(button('finish','确认并继续连接'),proof?button('changeReply','重新填回执','link'):'');
    }
    if(v.stage==='reply'){
      return heading('把这行公钥发给管理员','请另行核对指纹。管理员在 Netcatty 完成后，会发给你一行 CINDY-OK 回执。')+
        box(addressOf(v))+copyBlock('pubText','个人公钥',v.publicKey,3,'复制公钥')+
        box(pair('你的公钥指纹',v.keyFingerprint))+
        area('receipt','管理员回执','CINDY-OK '+v.user+' …')+
        '<small>这里只接收服务器回执。请勿粘贴 Claude 登录码。</small>'+
        actions(button('checkReceipt','核对回执'));
    }
    if(preview||v.stage==='key'){
      const a=preview||v;
      return heading('确认你的服务器','仅在你信任的服务器上登录。服务器管理员有权限访问主机上的文件和会话。')+
        box(addressOf(a),a.user?pair('Linux 用户',a.user):'')+
        note('下一步将打开 Windows OpenSSH 窗口。密钥只保存在本人的 Windows 账号内。请本人设置口令。')+
        actions(button('pair','创建个人密钥'),preview?button('changeInvite','修改地址','link'):'');
    }
    return heading('连接你的个人账号','从管理员收到邀请后，在这台电脑完成配对。你会使用自己的 Claude 账号，文件保留在本机项目里。')+
      (editor?endpoint():input('invitation','管理员发来的邀请','粘贴邀请说明，或 CINDY-INVITE 开头的一行'))+
      actions(button('preview','下一步，核对地址'),button('mode',editor?'使用邀请':'手动填写地址','link'))+
      more('接入后能做什么？','<p>在所选项目中读文件、查找和搜索。编辑与新建文件要先由你批准。模型不能运行本机终端。内容和工具结果会发送到服务器与模型服务，请先用练习目录。</p>');
  }
  function paint(){
    clearTimeout(tipTimer);$('toast').hidden=true;
    const adminMode=role==='invite';
    $('join').setAttribute('aria-pressed',String(!adminMode));$('invite').setAttribute('aria-pressed',String(adminMode));
    $('badge').textContent=adminMode?'管理员端':view.busy?'进行中':view.ready?'本机已配置':view.stage==='loading'?'检查中':'个人接入';
    $('badge').className=!adminMode&&view.ready?'ok':'';
    $('safety').textContent=adminMode?'仅通过你信任的渠道传递邀请、公钥和回执。':'密钥口令和 Claude 登录码只在本人电脑的官方窗口输入。';
    $('refresh').hidden=adminMode;
    out.innerHTML=adminMode?adminContent():joinContent();
    fitFields();
    warn(!adminMode && view.last?.reason?view.last.reason:'');
  }
  function fitFields(){
    for(const field of out.querySelectorAll('textarea[readonly]:not(#script)')){
      if(!field.clientWidth)continue;
      field.style.height='auto';
      field.style.height=Math.min(240,field.scrollHeight+3)+'px';
    }
  }
  document.addEventListener('toggle',fitFields,true);
  window.addEventListener('resize',fitFields);
  function publicValue(id,pattern,hint){
    const val=value(id);
    if(!pattern.test(val))throw Error(hint);
    return val;
  }
  function cardCode(){return 'CINDY-INVITE '+value('host')+' '+(value('port')||'22');}
  async function load(recheck=false){
    clearTimeout(timer);
    view=await rpc('view',{recheck});
    if(!view.ready||view.busy){folders=null;chosen=null}
    else if(folders&&recheck){folders=await rpc('folderList');chosen=null}
    if(view.stage!=='reply')proof=null;
    if(view.stage!=='start')preview=null;
    if(role==='join')paint();
    if(view.busy)timer=setTimeout(()=>run('poll'),1800);
  }
  async function run(act){
    if(act.startsWith('copy-')){
      const id=act.slice(5);
      if(id==='script'&&!navigator.clipboard)$('script').parentElement.open=true;
      await copy(id);return;
    }
    if(waiting){if(act==='poll')timer=setTimeout(()=>run('poll'),1800);return;}
    waiting=true;
    const focus=document.activeElement;
    try{
      warn();
      if(act==='join'){if(role==='join')return;role='join';paint();await load();return;}
      if(act==='invite'){if(role==='invite')return;role='invite';chosen=null;folders=null;paint();return;}
      if(act==='refresh'||act==='poll'){await load(act==='refresh');return;}
      if(role==='join'&&view.ready&&await changeFolder(act)){
        paint();
        if(act.startsWith('usage-')){await copy('usageQuestion');$('usageQuestion')?.scrollIntoView({block:'nearest'});}
        else{
          if(chosen?.mode==='review')out.querySelector('input[value=review]').checked=true;
          $('title')?.focus({preventScroll:true});
          $('sheet').scrollIntoView({block:'nearest'});
          if(act.startsWith('revoke-'))tip('已撤销额外目录授权');
          if(act==='confirmFolder')tip('已保存目录权限');
        }
        return;
      }
      if(act==='makeInvite'||act==='preview'){
        const raw=act==='makeInvite'||editor?cardCode():value('invitation');
        if(!/^CINDY-INVITE[ \t]+[a-zA-Z0-9.:-]+[ \t]+\d{1,5}$/.test(raw))throw Error('请粘贴一整行邀请，或手动填写服务器地址和端口。');
        const a=await rpc('inspectInvite',{invite:raw});
        if(act==='makeInvite')admin={address:a.address,port:a.port,invite:a};else preview=a;
      }else if(act==='changeHost'){admin.invite=null;}
      else if(act==='adminStart'){adminStep=0;}
      else if(act==='another'){admin.key=null;adminStep=0;}
      else if(act==='gotKey'){adminStep=1;}
      else if(act==='makeScript'){
        const publicKey=publicValue('pub',/^ssh-ed25519[ \t]+[A-Za-z0-9+/]{68}[ \t]+cindy-[a-f0-9]{8}$/,'请只粘贴 ssh-ed25519 开头的完整公钥。');
        admin.key=await rpc('provision',{publicKey});adminStep=2;
      }else if(act==='mode'){editor=!editor;}
      else if(act==='changeInvite'){preview=null;}
      else if(act==='checkReceipt'){
        const receipt=publicValue('receipt',/^CINDY-OK[ \t]+cindy-[a-f0-9]{8}[ \t]+[A-Za-z0-9+/]{68}$/,'请只粘贴 CINDY-OK 开头的回执。这里不接收 Claude 登录码。');
        proof={...await rpc('inspectReply',{receipt}),receipt};
      }else if(act==='changeReply'){proof=null;}
      else if(act==='beginCheck'||act==='finish'||act==='pair'||act==='node-install'){
        const method=act==='beginCheck'?'finish':act;
        const params=method==='pair'?{invite:inviteLine(preview||view)}:
          method==='finish'?{expected:proof?.serverFingerprint||view.serverFingerprint,...(proof?{receipt:proof.receipt}:{})}:{};
        const start=await rpc(method,params);
        proof=null;preview=null;
        view={...view,busy:start.busy,last:null};
        clearTimeout(timer);timer=setTimeout(()=>run('poll'),900);
      }else if(act==='sample'){view=await rpc('sample');}
      paint();
      $('title')?.focus({preventScroll:true});
      $('sheet').scrollIntoView({block:'nearest'});
    }catch(e){warn(e.message||'操作未完成，请重新检测。');focus?.focus({preventScroll:true});}
    finally{waiting=false;}
  }
  document.addEventListener('click',event=>{const act=event.target.closest('button')?.dataset.act;if(act)run(act);});
  document.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&event.target.tagName==='INPUT'&&!event.isComposing) {
      event.preventDefault();out.querySelector('.actions .primary')?.click();
    }
  });
  document.addEventListener('paste',event=>{
    const checks={pub:/^ssh-ed25519[ \t]+[A-Za-z0-9+/]{68}[ \t]+cindy-[a-f0-9]{8}$/,receipt:/^CINDY-OK[ \t]+cindy-[a-f0-9]{8}[ \t]+[A-Za-z0-9+/]{68}$/,invitation:/^CINDY-INVITE[ \t]+[a-zA-Z0-9.:-]+[ \t]+\d{1,5}$/};
    const match=checks[event.target.id];
    if(!match||!event.clipboardData)return;
    const raw=event.clipboardData.getData('text/plain').trim();
    if(event.target.id==='invitation'&&raw.length<=2048){
      const lines=raw.split(/\r?\n/).map(v=>v.trim()).filter(v=>match.test(v));
      if(lines.length===1){
        event.preventDefault();event.target.value=lines[0];warn();return;
      }
    }
    if(!match.test(raw)){
      event.preventDefault();warn('格式不符合这个输入框。请核对要复制的公钥、邀请或回执，不要粘贴登录码。');
    }
  });
  paint();
  fetch('/wake').catch(()=>{});
  run('refresh');
})();
