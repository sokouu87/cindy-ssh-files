// Personal SSH Files 1.0, 2026-12-30. LGPL-3.0-only.
import path from 'node:path';
import fs from 'node:fs/promises';
import { resolveLocalPath } from './fastctx.mjs';

export const workspaceToolNames = Object.freeze(['read', 'glob', 'grep', 'edit', 'write']);
const changes = new Set(['edit', 'write']);
const sensitive = /^(?:\.git|\.ssh|\.aws|\.gnupg|\.claude|\.codex|\.cindy-ssh-files|\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pfx|p12|key|pem))$/i;
export const protectedName = name => sensitive.test(name);
const invalid = () => { throw new Error('此操作超出本机项目文件范围，或目标为受保护的文件、链接或特殊路径。'); };

export function projectDefaults() {
  const rawPermissions = { allow: [], ask: ['Edit', 'Write'], deny: ['Bash'] };
  return { skills: [], agents: [], commands: [], rules: [], notices: [],
    rawPermissions, defaultMode: 'default', forwardedSettings: { permissions: rawPermissions } };
}

function contained(root, target) {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

async function checkPath(root, raw, name) {
  const search = name === 'glob' || name === 'grep';
  if (typeof raw !== 'string' || !raw.trim() || raw !== raw.trim() || /[\u0000-\u001f]/.test(raw)
      || /^[~]|^[\\/]{2}|^[a-z]:(?![\\/])/i.test(raw)
      || /[:*?"<>|]/.test(raw.replace(/^[A-Za-z]:[\\/]/, ''))) invalid();
  if (raw.split(/[\\/]/).some(s => s === '..' || (s !== '.' && /[. ]$/.test(s)))) invalid();
  const target = resolveLocalPath(root, raw);
  if (!contained(root, target)) invalid();
  const rel = path.relative(root, target);
  if (!rel) { if (!search) invalid(); return; }
  let base = root;
  const components = rel.split(path.sep);
  for (let i = 0; i < components.length; i++) {
    const part = components[i];
    if (sensitive.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) invalid();
    base = path.join(base, part);
    const last = i === components.length - 1;
    let stat;
    try { stat = await fs.lstat(base); }
    catch (e) {
      if (e.code === 'ENOENT' && last && name === 'write') return;
      throw e;
    }
    if (stat.isSymbolicLink() || (!last && !stat.isDirectory())) invalid();
    const real = await fs.realpath(base);
    if (!contained(root, real) || sensitive.test(path.basename(real))) invalid();
    if (last && !(stat.isFile() && stat.nlink === 1) && !(search && stat.isDirectory())) invalid();
  }
}

export async function checkWorkspaceRequest(root, name, args) {
  if (!workspaceToolNames.includes(name) || !args || typeof args !== 'object' || Array.isArray(args)) invalid();
  const realRoot = await fs.realpath(root);
  if (path.relative(root, realRoot) || path.dirname(realRoot) === realRoot) invalid();
  if (name === 'read') {
    if (args.files !== undefined) {
      if (args.file_path !== undefined || args.path !== undefined || !Array.isArray(args.files)
          || args.files.length < 1 || args.files.length > 32) invalid();
      for (const file of args.files) await checkPath(realRoot, file?.path, name);
      return;
    }
    if (args.file_path !== undefined && args.path !== undefined) invalid();
    return checkPath(realRoot, args.file_path ?? args.path, name);
  }
  if (changes.has(name)) return checkPath(realRoot, args.path, name);
  if (args.filter_mode && args.filter_mode !== 'project') invalid();
  const pattern = name === 'glob' ? args.pattern : args.glob;
  if (pattern !== undefined && (typeof pattern !== 'string' || /^[\\/~]|:/.test(pattern)
      || pattern.split(/[\\/]/).includes('..'))) invalid();
  await checkPath(realRoot, args.path === undefined ? '.' : args.path, name);
}

export function filePolicy(root) {
  return async function decide(server, tool, input, mode = 'default') {
    if (server !== 'windows-workspace' && server !== 'windows_workspace') {
      return { kind: 'deny', reason: '文件模式未开放终端或其他工具服务。' };
    }
    try { await checkWorkspaceRequest(root, tool, input); }
    catch { return { kind: 'deny', reason: '只允许在所选本机项目内操作普通文件，请核对路径。' }; }
    if (!changes.has(tool)) return { kind: 'allow' };
    if (mode !== 'default') return { kind: 'deny', reason: '编辑时请使用默认权限并逐次确认。' };
    return { kind: 'ask', reason: '请检查本机文件路径和修改内容，仅批准本次修改。' };
  };
}
