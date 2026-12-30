import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import packageInfo from '../../package.json' with { type: 'json' };
import { createT3Adapter, nativeToolCall } from './adapter.mjs';
import { createNativeBashHook, createNativeReadHook } from '../core/bash-policy.mjs';
// Personal SSH Files — local project and explicitly selected folders only.
import { createMcpRouter, WORKSPACE_SERVER_NAME } from '../core/mcp.mjs';
import { migratePermissions, resolveProjectIdentity } from '../core/project.mjs';
import { buildSessionContext, joinPromptSections, mergeInitializePrompt } from '../core/context.mjs';
import { createHookBridge } from '../core/hooks.mjs';
import { createScopedWorkspace, folderHelp } from '../core/scoped-workspace.mjs';
import { bundledFastctxPath } from '../core/fastctx.mjs';
import { projectDefaults, workspaceToolNames } from '../core/file-guard.mjs';
import { createTranscriptMirror } from '../core/transcripts.mjs';
import { openSshSession, remotePath, runSshOneShot } from '../core/ssh.mjs';
import { loadBridgeConfig, resolveRemoteRelayPath } from '../core/config.mjs';
import { createWorkspaceTools } from '../core/workspace.mjs';
import { createFrameWriter, createHandshakeFrame, ErrorCode, readFrames, validateHandshake } from '../shared/wire.mjs';

const entryDirectory = path.dirname(fileURLToPath(import.meta.url));
const relayFlags = new Set(['--print', '-p', '--verbose', '--include-partial-messages', '--strict-mcp-config']);
const relayValueFlags = new Set(['--input-format', '--output-format', '--permission-prompt-tool', '--setting-sources']);
const nativeValueFlags = new Set([
  '--agent', '--agents', '--allowedTools', '--allowed-tools', '--betas', '--debug-file',
  '--disallowedTools', '--disallowed-tools', '--effort', '--fallback-model', '--json-schema',
  '--max-budget-usd', '--max-turns', '--model', '--resume-session-at',
  '--session-id', '--system-prompt',
]);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const manageShortcuts = new Set(['status', 'diagnose', 'configure', 'install', 'rollback', 'uninstall']);
const usageText = [
  'Personal SSH Files | Windows bridge for local Cindy projects',
  'Use the included setup.mjs to install or check your personal SSH connection.',
  '  auth status [--json]      Check remote Claude Code login state',
  '  --version [--live]        Show cached or live remote Claude Code version',
  '  --self-test               Run offline bridge self-test',
].join('\n');

export function parseBridgeArgs(argv) {
  const [command, subcommand] = argv;
  if (command === 'help' || command === '--help' || command === '-h') return { mode: 'help' };
  if (command === 'manage') return { mode: 'manage', args: argv.slice(1) };
  if (manageShortcuts.has(command)) return { mode: 'manage', args: argv.slice() };
  if (command === 'chat' || command === 'interactive') return { mode: 'chat', args: argv.slice(1) };
  if (command === 'auth') {
    if (subcommand !== 'status' || argv.slice(2).some(flag => !['--json', '--text'].includes(flag))) {
      throw new Error('Usage: auth status [--json|--text]');
    }
    return { mode: 'auth', args: argv.slice() };
  }
  const options = {
    mode: 'session', cliArgs: [], mcpConfigs: [], appendPrompts: [], settings: [],
    addDirs: [], requestedTools: undefined, resumeSessionId: undefined, sessionId: undefined,
    configPath: undefined, live: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const value = () => {
      if (equals >= 0) return arg.slice(equals + 1);
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${flag}`);
      return argv[++i];
    };
    if (flag === '--self-test') { options.mode = 'self-test'; continue; }
    if (flag === '--version' || flag === '-v' || flag === '-V') { options.mode = 'version'; continue; }
    if (flag === '--live') { options.live = true; continue; }
    if (flag === '--pure' || relayFlags.has(flag)) continue;
    if (relayValueFlags.has(flag)) { value(); continue; }
    switch (flag) {
      case '--config': options.configPath = value(); break;
      case '--mcp-config': options.mcpConfigs.push(value()); break;
      case '--settings': options.settings.push(value()); break;
      case '--append-system-prompt': options.appendPrompts.push({ text: value() }); break;
      case '--append-system-prompt-file': options.appendPrompts.push({ file: value() }); break;
      case '--tools': options.requestedTools = value().trim(); break;
      case '--add-dir': options.addDirs.push(value()); break;
      case '--resume':
      case '-r':
        if (equals >= 0 || argv[i + 1] && !argv[i + 1].startsWith('-')) {
          options.resumeSessionId = value();
          options.cliArgs.push(flag, options.resumeSessionId);
        } else options.cliArgs.push(flag);
        break;
      case '--session-id':
        options.sessionId = value();
        options.cliArgs.push(flag, options.sessionId);
        break;
      case '--permission-mode':
        options.permissionMode = value();
        options.cliArgs.push(...(equals < 0 ? [flag, options.permissionMode] : [arg]));
        break;
      default:
        options.cliArgs.push(arg);
        if (equals < 0 && nativeValueFlags.has(flag)) options.cliArgs.push(value());
    }
  }
  return options;
}

async function readJson(file) {
  return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

export { loadBridgeConfig };

function contextKey(config) {
  return createHash('sha256').update(JSON.stringify([config.sshRoutes ?? config.sshHost, config.remoteClaude])).digest('hex');
}

const versionText = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?(?:\s+[^\r\n]+)?$/.test(value);

async function cacheVersion(config, value) {
  if (!versionText(value)) return;
  const file = path.join(config.stateDir, 'claude-version.json');
  const temporary = path.join(config.stateDir, `.claude-version-${randomUUID()}.tmp`);
  try {
    await fs.mkdir(config.stateDir, { recursive: true });
    await fs.writeFile(temporary, JSON.stringify({ key: contextKey(config), value }), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

async function readCachedVersion(config) {
  if (versionText(config.cachedClaudeVersion ?? config.cliVersion)) return config.cachedClaudeVersion ?? config.cliVersion;
  try {
    const cached = await readJson(path.join(config.stateDir, 'claude-version.json'));
    if (cached.key === contextKey(config) && versionText(cached.value)) return cached.value;
  } catch { /* A missing or unreadable cache can be refreshed by a probe. */ }
}

function loadSessionInputs(options) {
  // Do not inherit project commands, personal MCP configuration, or a directory of hooks.
  return {
    externalServers: {}, sdkServers: {}, rawPermissions: { allow: [], ask: [], deny: [] },
    prompts: options.appendPrompts.map(item => item.text).filter(text => typeof text === 'string'),
  };
}

function relayCommand(config) {
  const relay = resolveRemoteRelayPath(config);
  const command = [remotePath(config.remoteNode), remotePath(relay), '--claude-bin', remotePath(config.remoteClaude)];
  if (config.remoteWorkspaceRoot) command.push('--workspace-root', remotePath(config.remoteWorkspaceRoot));
  return 'exec ' + command.join(' ');
}

function readRelayHandshake(session, timeout, attempts) {
  return new Promise((resolve, reject) => {
    const state = { frames: [], deliver: undefined, handshake: undefined, error: undefined, ended: false };
    attempts.set(session, state);
    const timer = setTimeout(() => fail(new Error('Timed out waiting for the VPS relay handshake')), timeout);
    function fail(error) {
      clearTimeout(timer);
      state.error = error;
      if (state.deliver) state.deliver({ type: 'transport_error', error });
      else reject(error);
    }
    readFrames(session.stdout, frame => {
      if (state.error) return;
      if (!state.handshake) {
        try {
          const handshake = validateHandshake(frame);
          if (handshake.role !== 'remote') throw new Error('Unexpected relay handshake role');
          state.handshake = handshake;
          clearTimeout(timer);
          resolve(true);
        } catch (error) { fail(error); }
      } else if (state.deliver) state.deliver(frame);
      else if (state.frames.length < 8) state.frames.push(frame);
      else fail(new Error('Unexpected output before the VPS relay session started'));
    }, {
      onError: fail,
      onEnd: () => {
        state.ended = true;
        if (state.deliver) state.deliver({ type: 'transport_end' });
      },
    });
    void session.closed.then(() => {
      if (!state.handshake && !state.error) fail(new Error('SSH closed before the VPS relay handshake'));
    });
  });
}

async function stopSsh(session, writer) {
  try { writer.send({ type: 'stop' }); } catch { /* The relay may have already closed. */ }
  writer.end();
  const timer = setTimeout(() => session.kill(), 2500);
  try { return await session.closed; }
  finally { clearTimeout(timer); }
}


async function runSession(options, config, io, sshOptions = {}) {
  const { stdin, stdout, stderr, cwd } = io;
  const startup = new AbortController();
  const attempts = new WeakMap();
  const pendingRelay = new Map();
  const signals = { SIGINT: 130, SIGTERM: 143 };
  const handlers = new Map();
  let requestStop;
  let startInput;
  const stopping = new Promise(resolve => { requestStop = resolve; });
  const inputReady = new Promise(resolve => { startInput = resolve; });
  let stopReason, relayExit, session, writer, output, outputDone, adapter, router, input, versionCache;
  let inputQueue = Promise.resolve();
  const stop = (reason, code, error) => {
    if (stopReason) return;
    stopReason = { reason, code, error };
    if (!session) startup.abort();
    adapter?.close();
    requestStop();
  };
  for (const [signal, code] of Object.entries(signals)) {
    const handler = () => stop(signal, code);
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  try {
    const onError = error => stop('transport error', 1, error);
    input = createInterface({ input: stdin, crlfDelay: Infinity });
    let pendingLines = 0;
    input.on('line', line => {
      if (stopReason) return;
      input.pause();
      pendingLines++;
      inputQueue = inputQueue.then(async () => {
        await inputReady;
        if (!stopReason) await adapter.handleHostLine(line);
        if (--pendingLines === 0 && !stopReason) input.resume();
      }).catch(onError);
    });
    input.on('close', () => {
      if (!session) stop('host EOF', 0);
      else void inputQueue.then(() => stop('host EOF', 0));
    });
    input.on('error', onError);
    const project = await resolveProjectIdentity(cwd, { stateDir: config.stateDir });
    const snapshot = projectDefaults();
    const inputs = loadSessionInputs(options);
    const probeOnly = options.requestedTools === '';
    if (!probeOnly && options.resumeSessionId && process.env.CLAUDE_VPS_ACP === '1' && process.env.CLAUDE_VPS_ACP_MIRROR_DIR) {
      const { uploadForkIfNeeded } = await import('../../acp/session-mirror.mjs');
      await uploadForkIfNeeded(config, project, options.resumeSessionId);
    }
    if (stopReason) return stopReason.code;
    const requestRelay = (frame, timeout, description) => new Promise((resolve, reject) => {
      if (stopReason) { reject(Object.assign(new Error('Session is closing'), { code: ErrorCode.CANCELLED })); return; }
      const id = randomUUID();
      const timer = setTimeout(() => {
        pendingRelay.delete(id);
        reject(Object.assign(new Error(`Timed out ${description}`), { code: ErrorCode.TIMEOUT }));
      }, timeout);
      pendingRelay.set(id, (error, reply) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(reply);
      });
      try { writer.send({ ...frame, id }); }
      catch (error) {
        pendingRelay.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
    const relay = relayCommand(config);
    session = await openSshSession(config, relay, {
      sshPath: config.sshPath, ...sshOptions, remoteForwards: [], signal: startup.signal,
      muxRemoteCommand: relay,
      readyCheck: handle => readRelayHandshake(handle, config.startupTimeoutMs ?? 15000, attempts),
    });
    const ready = attempts.get(session);
    if (ready.error) throw ready.error;
    const workspace = createScopedWorkspace({
      project, writerRoot: config.stateDir,
      fastctxPath: config.fastctxPath ?? (process.env.CLAUDE_VPS_CONFIG
        ? bundledFastctxPath(path.join(path.dirname(process.env.CLAUDE_VPS_CONFIG), 'deps')) : undefined),
    });
    // Report an unusable file engine at startup rather than on the first read.
    if (!probeOnly) {
      workspace.ready().catch(error => {
        if (!stopReason) stderr.write(`claude-vps: File tools are unavailable. ${error.message}\n`);
      });
    }
    router = createMcpRouter({
      workspace, externalServers: probeOnly ? {} : inputs.externalServers,
      allowedWorkspaceTools: workspaceToolNames,
      disabledWorkspaceTools: config.disabledWorkspaceTools,
    });
    writer = createFrameWriter(session.stdin, { onError });
    output = createFrameWriter(stdout, { onError });
    outputDone = finished(stdout, { readable: false, cleanup: true }).catch(onError);
    const hooks = [];
    // Relays that predate transcript_read would treat the frame as fatal, so ask only when offered.
    const transcripts = ready.handshake.capabilities?.includes?.('transcript_read') ? createTranscriptMirror({
      dir: path.join(config.stateDir, 'transcripts', contextKey(config), project.projectId),
      readChunk: (remotePath, offset, fileId) => requestRelay(
        { type: 'transcript_read', path: remotePath, offset, fileId }, config.transcriptTimeoutMs ?? 30000, 'reading the VPS transcript',
      ),
    }) : undefined;
    const projectRules = Object.fromEntries(Object.keys(inputs.rawPermissions).map(key =>
      [key, [...snapshot.rawPermissions[key], ...inputs.rawPermissions[key]]]));
    const bashPolicy = probeOnly ? undefined : createNativeBashHook({
      projectRules,
      allowedShells: [],
      allowVpsBash: config.allowVpsBash === true,
      terminalEnabled: false,
    });
    const hookBridge = createHookBridge({
      hooks, cwd: project.cwd, pwshExecutable: config.pwshExecutable, toNative: nativeToolCall,
      localizeTranscript: transcripts?.localize,
      bashPolicy,
      readPolicy: probeOnly ? undefined : createNativeReadHook({ allowVpsBash: config.allowVpsBash === true }),
      ruleContext: undefined,
    });
    const context = probeOnly ? undefined : buildSessionContext({
      project, snapshot,
      preferredFileMcp: config.preferredFileMcp,
      workspaceTools: router.listWorkspaceToolNames(),
      terminal: { shells: [] },
      allowVpsBash: config.allowVpsBash === true,
    });
    const additions = context ? [folderHelp, ...inputs.prompts, context.appendSystemPrompt] : [];
    adapter = createT3Adapter({
      hookBridge,
      // The initialize append value takes precedence over the CLI append file.
      ...(context && { mergeAppendPrompt: text => mergeInitializePrompt([context.bridgePrompt, ...additions], text) }),
      localPermissions: workspace.policy,
      initialPermissionMode: options.permissionMode ?? snapshot.defaultMode,
      mcpRouter: router, snapshot, probeOnly,
      baseExternalServers: inputs.externalServers, baseSdkServers: inputs.sdkServers,
      initialSessionId: options.resumeSessionId ?? options.sessionId,
      sendToRelay: frame => {
        if (stopReason) return false;
        try { writer.send(frame); }
        catch (error) { onError(error); return false; }
      },
      writeToHost: line => output.send(JSON.parse(line)),
      onInterrupt: () => router.cancelInFlight(),
    });
    ready.deliver = frame => {
      if (frame?.type === 'claude_out') {
        void adapter.handleRelayFrame(frame).catch(onError);
      } else if (frame?.type === 'claude_err') {
        stderr.write(frame.text);
      } else if (frame?.type === 'transcript_chunk' || frame?.type === 'error' && frame.id !== undefined) {
        const finish = pendingRelay.get(frame.id);
        pendingRelay.delete(frame.id);
        finish?.(frame.type === 'error' ? Object.assign(new Error(frame.message), { code: frame.code }) : null, frame);
      } else if (frame?.type === 'exit') {
        relayExit = Number.isInteger(frame.code) ? frame.code : 1;
        stop('relay exit', relayExit);
      } else if (frame?.type === 'transport_end') {
        stop('relay output closed', relayExit ?? 1);
      } else if (frame?.type === 'transport_error') {
        onError(frame.error);
      } else if (frame?.type === 'error') {
        onError(new Error(`VPS relay: ${frame.code ?? ErrorCode.INTERNAL_ERROR}`));
      }
    };
    for (const frame of ready.frames.splice(0)) ready.deliver(frame);
    if (ready.ended) ready.deliver({ type: 'transport_end' });
    void session.closed.then(result => stop('SSH closed', result.code ?? 1));
    if (!stopReason) {
      versionCache = cacheVersion(config, ready.handshake.cliVersion).catch(() => {});
      if (context) additions.push(await hookBridge.sessionStart(
        options.resumeSessionId ? 'resume' : 'startup', options.resumeSessionId ?? options.sessionId,
      ));
      // Path-scoped file rules are checked per call by the adapter, which can ask in the T3 / ACP client.
      const { permissions } = migratePermissions(projectRules, { localFileRules: true });
      const localMcpServerNames = [...new Set([
        ...router.listOwnedServerNames().filter(name => name !== WORKSPACE_SERVER_NAME), ...Object.keys(inputs.sdkServers),
      ])];
      const mcpAlwaysLoad = Object.fromEntries(localMcpServerNames.flatMap(name => {
        const value = (inputs.externalServers[name] ?? inputs.sdkServers[name])?.alwaysLoad;
        return typeof value === 'boolean' ? [[name, value]] : [];
      }));
      writer.send(createHandshakeFrame({ role: 'windows' }));
      writer.send({
        type: 'start', machineId: project.machineId, projectId: project.projectId, localCwd: project.cwd,
        cliArgs: options.permissionMode || !snapshot.defaultMode ? options.cliArgs
          : [...options.cliArgs, '--permission-mode', snapshot.defaultMode],
        probeOnly,
        localMcpServerNames, mcpAlwaysLoad,
        permissions,
        allowVpsBash: config.allowVpsBash === true,
        // CLI-only clients keep the baseline rules in the append file. SDK initialize replaces
        // that append text and receives current rules through the session hooks instead.
        ...(context && { bridgePrompt: context.bridgePrompt, appendSystemPrompt: joinPromptSections([...additions, context.standaloneRules]) }),
      });
      startInput();
      await stopping;
    }
  } catch (error) {
    if (!stopReason) stop('bridge error', 1, error);
  } finally {
    input?.close();
    if (input) stdin.pause();
    startInput();
    adapter?.close();
    const error = Object.assign(new Error('Session is closing'), { code: ErrorCode.CANCELLED });
    for (const finish of pendingRelay.values()) finish(error);
    pendingRelay.clear();
    const [sshClosed, cancelled] = await Promise.allSettled([
      session && (writer ? stopSsh(session, writer) : (session.kill(), session.closed)),
      router?.cancelAll('Bridge session closed'),
      inputQueue, versionCache,
    ]);
    const [adapterClosed] = await Promise.allSettled([adapter?.close()]);
    const [mcpClosed] = await Promise.allSettled([router?.closeAll()]);
    output?.end();
    await outputDone;
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    const failure = stopReason?.error ?? [sshClosed, cancelled, mcpClosed, adapterClosed].find(result => result.status === 'rejected')?.reason;
    if (failure) stderr.write(`claude-vps: ${failure.message}\n`);
    const code = stopReason?.code ?? relayExit ?? sshClosed.value?.code ?? 1;
    return failure && code === 0 ? 1 : code;
  }
}

export async function runOfflineSelfTest() {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'claude-vps-self-test-'));
  let router;
  try {
    const cwd = path.join(base, 'project');
    const stateDir = path.join(base, 'state');
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, 'sample.txt'), 'workspace self-test\n');
    const stream = new PassThrough();
    const frames = [];
    const read = new Promise((resolve, reject) => readFrames(stream, frame => frames.push(frame), { onEnd: resolve, onError: reject }));
    const writer = createFrameWriter(stream);
    writer.send(createHandshakeFrame({ role: 'remote' }));
    writer.end();
    await read;
    assert.equal(validateHandshake(frames[0]).role, 'remote');
    const project = await resolveProjectIdentity(cwd, { stateDir });
    assert.equal((await resolveProjectIdentity(cwd, { stateDir })).projectId, project.projectId);
    assert.deepEqual(migratePermissions({ allow: ['Read'] }).permissions.allow, ['mcp__windows-workspace__read']);
    const workspace = createWorkspaceTools({
      project,
      fastctxClient: {
        async callTool(name, args) {
          assert.equal(name, 'read');
          const content = await fs.readFile(args.file_path, 'utf8');
          return { content: [{ type: 'text', text: content.trimEnd() }] };
        },
        async close() {},
      },
    });
    router = createMcpRouter({ workspace });
    const inbound = [];
    const { promise: reply, resolve: acknowledge } = Promise.withResolvers();
    const adapter = createT3Adapter({
      mcpRouter: router, sendToRelay: frame => acknowledge(JSON.parse(frame.line)),
      writeToHost: line => inbound.push(JSON.parse(line)),
    });
    const relay = frame => adapter.handleRelayFrame({ type: 'claude_out', line: JSON.stringify(frame) });
    const id = 'tool-self-test';
    await relay({ type: 'assistant', message: { content: [
      { type: 'tool_use', id, name: 'mcp__windows-workspace__read', input: { file_path: 'sample.txt' } },
    ] } });
    const timer = setTimeout(acknowledge, 1500);
    try {
      await relay({ type: 'control_request', request_id: 'mcp-self-test', request: {
        subtype: 'mcp_message', server_name: 'windows-workspace',
        message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'read', arguments: { file_path: 'sample.txt' }, _meta: { 'claudecode/toolUseId': id },
        } },
      } });
      const acknowledged = await reply;
      assert.match(acknowledged?.response?.response?.mcp_response?.result?.content?.[0]?.text ?? '', /workspace self-test/);
    } finally { clearTimeout(timer); }
    await relay({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
    await adapter.close();
    assert.equal(inbound[0].message.content[0].name, 'Read');
    assert.match(inbound[1].tool_use_result.file.content, /workspace self-test/);
    return { ok: true, version: packageInfo.version, checks: ['wire', 'project', 'workspace', 'mcp', 'adapter'] };
  } finally {
    try { await router?.closeAll(); }
    finally { await fs.rm(base, { recursive: true, force: true }); }
  }
}

export async function runBridge(argv = process.argv.slice(2), {
  stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(),
  env = process.env, homeDir = env.USERPROFILE || homedir(), sshOptions,
} = {}) {
  const options = parseBridgeArgs(argv);
  if (options.mode === 'help') {
    stdout.write(usageText);
    return 0;
  }
  if (options.mode === 'self-test') {
    stdout.write(JSON.stringify(await runOfflineSelfTest()) + '\n');
    return 0;
  }
  if (options.mode === 'manage' || options.mode === 'chat') {
    throw new Error('This distribution only accepts Cindy file sessions.');
  }
  const config = await loadBridgeConfig({ configPath: options.configPath, env, homeDir });
  Object.assign(config, { enableTerminal: false, allowVpsBash: false, allowUnsafeChatTerminal: false, forwards: [] });
  if (options.mode === 'session') return runSession(options, config, { stdin, stdout, stderr, cwd }, sshOptions);
  const versionProbe = options.mode === 'version';
  if (versionProbe && !options.live && env.CLAUDE_VPS_LIVE_VERSION !== '1') {
    const cached = await readCachedVersion(config);
    if (cached) { stdout.write(cached + '\n'); return 0; }
  }
  const command = [remotePath(config.remoteClaude), ...(versionProbe ? ['--version'] : options.args)].join(' ');
  const result = await runSshOneShot(config, 'exec ' + command, { sshPath: config.sshPath, ...sshOptions });
  if (!versionProbe || result.code !== 0) {
    if (result.stdout) stdout.write(result.stdout);
    if (result.stderr) stderr.write(result.stderr);
    return result.code ?? 1;
  }
  const live = result.stdout.trim();
  if (!versionText(live)) throw new Error('VPS returned an invalid Claude version');
  await cacheVersion(config, live).catch(() => {});
  stdout.write(live + '\n');
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return pathToFileURL(process.argv[1]).href === import.meta.url; }
}

if (isMainModule()) {
  runBridge().then(code => { process.exit(code); }, error => {
    process.stderr.write(`claude-vps: ${error.message}\n`);
    process.exit(1);
  });
}
