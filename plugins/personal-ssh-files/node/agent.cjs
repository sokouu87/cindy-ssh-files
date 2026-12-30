// Cindy loads the declared entry with createRequire().
'use strict';
const {getRuntime}=require('./runtime.cjs');
const {localEngine}=require('./engine.cjs');
const {launch,taskRoot}=require('./adapter.cjs');
try {
  if(process.argv.slice(2).some(x=>/^--cindy-(remote-workspace|guest-workspace|host-tools-only|read-only)/.test(x)))
    throw Error('Unsupported workspace');
  const runtime=getRuntime();
  const cwd=taskRoot(process.cwd(),runtime.base);
  launch(localEngine(runtime),cwd);
} catch {
  process.stderr.write('只支持已配置的个人 Windows 本机项目。请检查项目目录，运行 node setup.mjs check。\n');
  process.exitCode=1;
}
