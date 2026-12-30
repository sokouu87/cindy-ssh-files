import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {folderStore} from '../plugins/personal-ssh-files/bridge/src/core/folder-access.mjs';
import {checkWorkspaceRequest,workspaceToolNames} from '../plugins/personal-ssh-files/bridge/src/core/file-guard.mjs';

test('no implicit grant, area checks, stale writes and revoke', {skip:process.platform!=='win32'}, async t=>{
  const folder=fs.mkdtempSync(path.join(import.meta.dirname,'cindy-test-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const state=path.join(folder,'.cindy-ssh-files','state');
  fs.mkdirSync(state,{recursive:true});
  const store=folderStore(state,folder);
  assert.equal(store.active().length,0);
  assert.deepEqual(workspaceToolNames,['read','glob','grep','edit','write']);
  for(const name of [folder,state,path.parse(folder).root])assert.throws(()=>store.inspect(name));
  const outside=path.join(folder,'unshared');
  const dir=path.join(folder,'資料 & files');
  fs.mkdirSync(outside);fs.mkdirSync(dir);
  if(dir.split(path.sep).some(part=>/^AppData$/i.test(part))){
    assert.throws(()=>store.inspect(dir));
    t.skip('run this test from a checkout outside AppData');return;
  }
  const selection=store.inspect(dir);
  const first=store.grant(null,selection,'read');
  assert.equal(store.active()[0].mode,'read');
  assert.throws(()=>store.grant(null,store.inspect(outside),'read'));
  assert.throws(()=>store.grant(first.revision,selection,'review'));
  assert.throws(()=>store.change(null,first.items[0].id,'review'));
  const next=store.change(first.revision,first.items[0].id,'review');
  assert.notEqual(next.items[0].id,first.items[0].id);
  assert.throws(()=>store.verify(first.items[0].id,selection.key,'read'));
  store.change(next.revision,next.items[0].id,'remove');
  assert.equal(store.active().length,0);
  assert.throws(()=>store.verify(next.items[0].id,selection.key,'review'));
  fs.writeFileSync(path.join(state,'folder-access-v1.json'),'broken');
  assert.deepEqual(store.active(),[]);
  assert.throws(()=>store.grant(null,selection,'read'));
});

test('reject outside writes, links, protected files, hidden config and shell',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'cindy-guard-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root,'simple.txt'),'example');
  await checkWorkspaceRequest(root,'read',{file_path:'simple.txt'});
  for(const p of [path.join(base,'other.txt'),'../sibling','.ssh/config','.env','private.pem'])
    await assert.rejects(checkWorkspaceRequest(root,'write',{path:p}));
  await assert.rejects(checkWorkspaceRequest(root,'bash',{}));
  fs.linkSync(path.join(root,'simple.txt'),path.join(base,'linked.txt'));
  await assert.rejects(checkWorkspaceRequest(root,'edit',{path:'simple.txt'}));
});
