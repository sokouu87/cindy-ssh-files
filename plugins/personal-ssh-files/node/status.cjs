// Cindy loads the declared entry with createRequire().
'use strict';
const lineReader = require('node:readline');
const {Notice}=require('./pairing.cjs');
const dispatch=require('./guide.cjs').createGuide();
lineReader.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line', async line => {
  let request;
  try { request=JSON.parse(line); } catch { return; }
  if(request?.id==null) return;
  let result;
  try {
    if(line.length>8192)throw new Notice('输入过长，请只粘贴指定的一行。');
    result=await dispatch(request.method,request.params);
  } catch (e) {
    result={notice:e instanceof Notice?e.message:'本机检查未完成。请核对本机环境和已保存的安装，不要转发个人信息。'};
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});
