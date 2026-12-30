// Personal SSH Files 1.0, 2026-12-30. LGPL-3.0-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { measureFolder } from '../plugins/personal-ssh-files/bridge/src/core/folder-usage.mjs';

async function withTempDir(fn) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-usage-test-'));
  try {
    return await fn(base);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
}

test('empty directory and nested regular files return exact structure without counting root', async () => {
  await withTempDir(async (tmp) => {
    const emptyRes = await measureFolder(tmp);
    assert.deepEqual(Object.keys(emptyRes).sort(), ['bytes', 'directories', 'files', 'partial', 'skipped']);
    assert.deepEqual(emptyRes, {
      bytes: 0,
      files: 0,
      directories: 0,
      skipped: 0,
      partial: false,
    });

    await fs.writeFile(path.join(tmp, 'a.bin'), Buffer.alloc(12));
    await fs.mkdir(path.join(tmp, 'sub1'));
    await fs.writeFile(path.join(tmp, 'sub1', 'b.txt'), 'hello');
    await fs.mkdir(path.join(tmp, 'sub1', 'sub2'));
    await fs.writeFile(path.join(tmp, 'sub1', 'sub2', 'c.txt'), 'world!');

    const res = await measureFolder(tmp);
    assert.deepEqual(res, {
      bytes: 12 + 5 + 6,
      files: 3,
      directories: 2,
      skipped: 0,
      partial: false,
    });
  });
});

test('rejects drive roots, UNC paths, relative paths, non-directories, and junction roots', async () => {
  await withTempDir(async (tmp) => {
    const driveRoot = path.parse(tmp).root;
    await assert.rejects(() => measureFolder(driveRoot));
    await assert.rejects(() => measureFolder('\\\\server\\share\\folder'));
    await assert.rejects(() => measureFolder('//server/share/folder'));
    await assert.rejects(() => measureFolder('C:relative'));
    await assert.rejects(() => measureFolder('relative/path'));
    await assert.rejects(() => measureFolder(path.join(tmp, 'missing')));

    const filePath = path.join(tmp, 'plain.txt');
    await fs.writeFile(filePath, 'x');
    await assert.rejects(() => measureFolder(filePath));

    const targetDir = path.join(tmp, 'target');
    const juncRoot = path.join(tmp, 'junc-root');
    await fs.mkdir(targetDir);
    await fs.symlink(targetDir, juncRoot, 'junction');
    await assert.rejects(() => measureFolder(juncRoot));
  });
});

test('skips directory junctions, symlinks, and hardlinks without following outside root', async () => {
  await withTempDir(async (tmp) => {
    const outside = path.join(tmp, 'outside');
    const root = path.join(tmp, 'root');
    await fs.mkdir(outside);
    await fs.mkdir(root);

    await fs.writeFile(path.join(outside, 'secret.txt'), 'should-not-be-counted-999');
    await fs.writeFile(path.join(root, 'normal.txt'), 'abcd');

    // Directory junction pointing outside root
    await fs.symlink(outside, path.join(root, 'junc-out'), 'junction');

    // Hardlink pair inside root (nlink === 2)
    const hl1 = path.join(root, 'hl1.txt');
    const hl2 = path.join(root, 'hl2.txt');
    await fs.writeFile(hl1, '123456');
    await fs.link(hl1, hl2);

    let expectedSkipped = 3; // junc-out + hl1.txt + hl2.txt
    try {
      await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'sym-out.txt'), 'file');
      expectedSkipped += 1;
    } catch (err) {
      if (err.code !== 'EPERM') throw err;
    }

    const res = await measureFolder(root);
    assert.deepEqual(res, {
      bytes: 4,
      files: 1,
      directories: 0,
      skipped: expectedSkipped,
      partial: true,
    });
  });
});

test('skips user-ignored names and unreadable directories with skipped and partial', async () => {
  await withTempDir(async (tmp) => {
    const root = path.join(tmp, 'root');
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'keep.txt'), '12345');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
    await fs.mkdir(path.join(root, '.git'));
    await fs.writeFile(path.join(root, '.git', 'config'), 'ignored-inside');

    const locked = path.join(root, 'locked');
    await fs.mkdir(locked);
    await fs.writeFile(path.join(locked, 'hidden.txt'), '999999');

    const user = process.env.USERNAME;
    assert.ok(user, 'USERNAME environment variable must be set on Windows');
    execFileSync('icacls', [locked, '/deny', `${user}:(RX)`], { stdio: 'ignore' });

    try {
      const protectedNames = new Set(['.env', '.git']);
      const res = await measureFolder(root, {
        ignore: (name) => protectedNames.has(name),
      });
      assert.deepEqual(res, {
        bytes: 5,
        files: 1,
        directories: 0,
        skipped: 3, // .env + .git + locked
        partial: true,
      });
    } finally {
      try {
        execFileSync('icacls', [locked, '/remove:d', user], { stdio: 'ignore' });
      } catch {
        // best effort cleanup
      }
    }
  });
});

test('enforces maxDepth, maxEntries, and maxMs limits with partial=true', async () => {
  await withTempDir(async (tmp) => {
    await fs.writeFile(path.join(tmp, 'd1.txt'), '123');
    await fs.mkdir(path.join(tmp, 'sub'));
    await fs.writeFile(path.join(tmp, 'sub', 'd2.txt'), '123456');
    await fs.mkdir(path.join(tmp, 'sub', 'deep'));
    await fs.writeFile(path.join(tmp, 'sub', 'deep', 'd3.txt'), '123456789');

    const depth0 = await measureFolder(tmp, { maxDepth: 0 });
    assert.deepEqual(depth0, { bytes: 0, files: 0, directories: 0, skipped: 0, partial: true });

    const depth1 = await measureFolder(tmp, { maxDepth: 1 });
    assert.deepEqual(depth1, { bytes: 3, files: 1, directories: 1, skipped: 0, partial: true });

    // Exact maxEntries match (5 entries total: d1.txt, sub, d2.txt, deep, d3.txt)
    const exact = await measureFolder(tmp, { maxEntries: 5 });
    assert.equal(exact.partial, false);
    assert.equal(exact.files, 3);
    assert.equal(exact.directories, 2);

    // Truncated by maxEntries
    const capped = await measureFolder(tmp, { maxEntries: 2 });
    assert.equal(capped.partial, true);
    assert.ok(capped.files + capped.directories <= 2);

    // Time limit maxMs: 0
    const timedOut = await measureFolder(tmp, { maxMs: 0 });
    assert.equal(timedOut.partial, true);
  });
});

test('invokes check at start, every 64 items, and before return, and propagates revocation or signal abort', async () => {
  await withTempDir(async (tmp) => {
    // Create 130 files to trigger start + item 64 + item 128 + end = 4 calls
    await Promise.all(
      Array.from({ length: 130 }, (_, i) => fs.writeFile(path.join(tmp, `f${i}.txt`), 'a')),
    );

    let checks = 0;
    const res = await measureFolder(tmp, {
      check: async () => {
        checks++;
      },
    });
    assert.equal(res.files, 130);
    assert.equal(res.bytes, 130);
    assert.equal(res.partial, false);
    assert.equal(checks, 4);

    // Revoke on start
    await assert.rejects(
      () => measureFolder(tmp, {
        check: async () => { throw new Error('revoked-start'); },
      }),
      /revoked-start/,
    );

    // Revoke mid-traversal (on 64th item)
    let countMid = 0;
    await assert.rejects(
      () => measureFolder(tmp, {
        check: async () => {
          countMid++;
          if (countMid === 2) throw new Error('revoked-mid');
        },
      }),
      /revoked-mid/,
    );

    // Revoke before return (on 4th call)
    let countEnd = 0;
    await assert.rejects(
      () => measureFolder(tmp, {
        check: async () => {
          countEnd++;
          if (countEnd === 4) throw new Error('revoked-end');
        },
      }),
      /revoked-end/,
    );

    // Pre-aborted signal
    const ac1 = new AbortController();
    ac1.abort(new Error('already-aborted'));
    await assert.rejects(
      () => measureFolder(tmp, { signal: ac1.signal }),
      /already-aborted/,
    );

    // Mid-traversal abort via signal
    const ac2 = new AbortController();
    let seen = 0;
    await assert.rejects(
      () => measureFolder(tmp, {
        signal: ac2.signal,
        ignore: () => {
          seen++;
          if (seen === 10) ac2.abort(new Error('mid-aborted'));
          return false;
        },
      }),
      /mid-aborted/,
    );
  });
});
