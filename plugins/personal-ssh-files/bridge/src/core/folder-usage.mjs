// Personal SSH Files 1.3, 2026-12-30. LGPL-3.0-only.
import fs from 'node:fs/promises';
import path from 'node:path';

const invalidRoot = () => new Error('无效的根目录：只允许已验证的非盘符根、非 UNC 本地真实目录。');

function isContained(root, target) {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

function validateLimit(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} 必须为非负有限数字。`);
  }
}

async function validateRoot(root) {
  if (
    typeof root !== 'string'
    || !root.length
    || root !== root.trim()
    || root.includes('\0')
    || /^[\\/]{2}/.test(root)
    || /^[a-zA-Z]:(?![\\/])/.test(root)
    || !path.isAbsolute(root)
    || root.split(/[\\/]/).includes('..')
  ) {
    throw invalidRoot();
  }

  const resolved = path.resolve(root);
  if (path.dirname(resolved) === resolved) {
    throw invalidRoot();
  }

  const st = await fs.lstat(resolved);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw invalidRoot();
  }

  const realRoot = await fs.realpath(resolved);
  if (path.dirname(realRoot) === realRoot || path.relative(resolved, realRoot) !== '') {
    throw invalidRoot();
  }
  return realRoot;
}

/**
 * Measure folder usage (logical file bytes, file/directory counts) in read-only mode.
 * Never reads file contents, never outputs paths, and never follows symlinks, junctions, or hardlinks.
 */
export async function measureFolder(
  root,
  { signal, check, ignore, visitFile, maxEntries = 50000, maxMs = 15000, maxDepth = 64 } = {},
) {
  if (check !== undefined && typeof check !== 'function') {
    throw new TypeError('check 必须为函数。');
  }
  if (ignore !== undefined && typeof ignore !== 'function') {
    throw new TypeError('ignore 必须为函数。');
  }
  validateLimit(maxEntries, 'maxEntries');
  validateLimit(maxMs, 'maxMs');
  validateLimit(maxDepth, 'maxDepth');

  signal?.throwIfAborted();
  if (check) await check();
  signal?.throwIfAborted();

  const realRoot = await validateRoot(root);

  let bytes = 0;
  let files = 0;
  let directories = 0;
  let skipped = 0;
  let partial = false;
  let entries = 0;
  let stopped = false;
  const startMs = performance.now();

  if (maxDepth <= 0) {
    partial = true;
  } else {
    const queue = [{ dirPath: realRoot, depth: 0 }];
    let head = 0;

    while (head < queue.length && !stopped) {
      signal?.throwIfAborted();
      if (performance.now() - startMs >= maxMs) {
        partial = true;
        stopped = true;
        break;
      }

      const { dirPath, depth } = queue[head++];
      let dir;
      try {
        const current=await fs.lstat(dirPath);
        if(!current.isDirectory() || current.isSymbolicLink() ||
           path.relative(await fs.realpath(dirPath),dirPath)!=='')throw invalidRoot();
        dir = await fs.opendir(dirPath);
      } catch {
        signal?.throwIfAborted();
        skipped++;
        partial = true;
        continue;
      }

      if (depth > 0) {
        directories++;
      }

      try {
        while (true) {
          signal?.throwIfAborted();
          if (performance.now() - startMs >= maxMs) {
            partial = true;
            stopped = true;
            break;
          }

          let dirent;
          try {
            dirent = await dir.read();
          } catch {
            signal?.throwIfAborted();
            skipped++;
            partial = true;
            break;
          }
          if (!dirent) break;

          if (entries >= maxEntries) {
            partial = true;
            stopped = true;
            break;
          }
          entries++;

          if (entries % 64 === 0 && check) {
            await check();
            signal?.throwIfAborted();
          }

          const name = dirent.name;
          if (
            !name
            || name === '.'
            || name === '..'
            || name.includes('/')
            || name.includes('\\')
            || name.includes('\0')
          ) {
            skipped++;
            partial = true;
            continue;
          }

          if (ignore && ignore(name)) {
            skipped++;
            partial = true;
            continue;
          }

          if (dirent.isSymbolicLink()) {
            skipped++;
            partial = true;
            continue;
          }

          const entryPath = path.join(dirPath, name);
          let st;
          try {
            st = await fs.lstat(entryPath);
          } catch {
            signal?.throwIfAborted();
            skipped++;
            partial = true;
            continue;
          }

          if (st.isSymbolicLink()) {
            skipped++;
            partial = true;
            continue;
          }

          if (st.isFile()) {
            if (st.nlink !== 1) {
              skipped++;
              partial = true;
              continue;
            }
            if(!Number.isSafeInteger(st.size+bytes)){skipped++;partial=true;continue}
            files++;
            bytes += st.size;
            if(visitFile && await visitFile(entryPath,st)===false){partial=true;stopped=true;break}
          } else if (st.isDirectory()) {
            let realSub;
            try {
              realSub = await fs.realpath(entryPath);
            } catch {
              signal?.throwIfAborted();
              skipped++;
              partial = true;
              continue;
            }
            if (!isContained(realRoot, realSub) || path.relative(entryPath, realSub) !== '') {
              skipped++;
              partial = true;
              continue;
            }
            if (depth + 1 >= maxDepth) {
              directories++;
              partial = true;
              continue;
            }
            queue.push({ dirPath: realSub, depth: depth + 1 });
          } else {
            skipped++;
            partial = true;
          }
        }
      } finally {
        await dir.close().catch(() => {});
      }
    }
  }

  signal?.throwIfAborted();
  if (check) await check();
  signal?.throwIfAborted();

  return { bytes, files, directories, skipped, partial };
}
