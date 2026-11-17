import assert from 'node:assert/strict';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {resolveCodexRuntime} from '../../src/codex-runtime.js';
import {parentPermissionContext, grantsFullWriteAccess} from '../../src/permission-context.js';

const FIXTURE_DIRECTORY = '.dsh-upgrade-codex-fixture';
const FIXTURE_MODEL = 'dsh-upgrade-codex-fixture-model';
const FIXTURE_ANSWER = 'DSH_UPGRADE_CODEX_OK';
const FIXTURE_CLI = realpathSync(fileURLToPath(new URL('./dsh-upgrade-codex-cli.mjs', import.meta.url)));

function getService(ctx, supplied) {
  if (supplied) return supplied;
  if (ctx?.orchestratorV2) return ctx.orchestratorV2;
  try {return ctx?.get?.('orchestratorV2');} catch {return undefined;}
}

function installedCodexVersion(ctx) {
  let profileDir;
  try {profileDir = ctx?.get?.('profileContext')?.dir;} catch {}
  const require = profileDir ? createRequire(join(profileDir, 'package.json')) : createRequire(import.meta.url);
  const packagePath = require.resolve('@deepseek-ai/dsh-subagent-codex/package.json');
  return JSON.parse(readFileSync(packagePath, 'utf8')).version;
}

function fixtureLogs(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name => /^codex-\d+\.jsonl$/.test(name)).map(name => {
    const records = readFileSync(join(directory, name), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    return {path: join(directory, name), records, start: records.find(row => row.kind === 'start')};
  });
}

function findInvocation(directory, marker) {
  const found = fixtureLogs(directory).filter(run => run.records.some(row => row.kind === 'request'
    && row.request?.method === 'turn/start'
    && JSON.stringify(row.request.params?.input ?? []).includes(marker)));
  assert.equal(found.length, 1, `expected one fixture CLI invocation for ${marker}`);
  const invocation = found[0];
  invocation.requests = invocation.records.filter(row => row.kind === 'request').map(row => row.request);
  invocation.open = invocation.requests.find(row => row.method === 'thread/start' || row.method === 'thread/resume');
  invocation.turn = invocation.requests.find(row => row.method === 'turn/start');
  assert(invocation.start && Number.isSafeInteger(invocation.start.pid), `fixture CLI did not record a process id for ${marker}`);
  assert(invocation.open, `fixture CLI did not receive thread creation or resume for ${marker}`);
  assert(invocation.turn, `fixture CLI did not receive a turn for ${marker}`);
  return invocation;
}

async function waitForInvocation(directory, marker, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {return findInvocation(directory, marker);} catch {}
    await delay(10, undefined, {signal});
  }
  throw new Error(`fixture CLI did not receive the expected task within ${timeoutMs} ms`);
}

function pidIsRunning(pid) {
  try {process.kill(pid, 0); return true;}
  catch (error) {if (error.code === 'ESRCH') return false; return true;}
}

async function assertProcessExited(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && pidIsRunning(pid)) await delay(20);
  assert.equal(pidIsRunning(pid), false, `managed Codex fixture process ${pid} remained alive after activation disposal`);
}

function threadId(invocation) {
  return invocation.open.method === 'thread/start'
    ? `thread-${invocation.start.pid}`
    : invocation.open.params.threadId;
}

/**
 * Exercise the installed Codex provider through DSH's activation manager and the
 * orchestrator BackendHub. The caller supplies a live parent whose permission
 * services report full access; the helper uses only the local JSONL fixture CLI.
 */
export async function runDshUpgradeCodex({ctx, service, parentAgent, cwd, fullWriteParentAgent = parentAgent, timeoutMs = 8000}) {
  assert(ctx, 'ctx is required');
  assert(parentAgent, 'a live DSH parent Agent is required');
  const orchestrator = getService(ctx, service);
  assert(orchestrator?.hub && typeof orchestrator.hub.invoke === 'function', 'orchestratorV2 BackendHub is unavailable');
  const provider = ctx.subagents?.getProvider?.('codex');
  assert.equal(provider?.name, 'codex', 'the official Codex provider must be registered');
  assert.equal(typeof provider?.start, 'function', 'the registered Codex descriptor must expose start()');
  assert(provider?.config && typeof provider.config === 'object', 'the installed Codex descriptor is not the expected provider implementation');
  const version = installedCodexVersion(ctx);
  assert.equal(typeof version, 'string', 'the installed Codex provider package version must be available');

  const providerPath = provider.config.env?.PATH ?? process.env.PATH ?? '';
  const runtime = resolveCodexRuntime({pathEnv: providerPath});
  assert.equal(realpathSync(runtime.path), FIXTURE_CLI, 'PATH must resolve to the local test Codex CLI fixture');
  assert.equal(typeof orchestrator.adapter?.configureProvider, 'function', 'the orchestrator adapter configuration hook is unavailable');
  assert.equal(typeof orchestrator.adapter?.discoverModels, 'function', 'the orchestrator adapter model discovery hook is unavailable');

  const configurationProbes = [];
  for (const providerName of ['codex', 'claude-code']) {
    const configured = await orchestrator.adapter.configureProvider(ctx, providerName, {model: FIXTURE_MODEL});
    assert(configured?.name, `the official ${providerName} provider did not register a temporary instance`);
    try {
      assert.equal(ctx.subagents.getProvider(configured.name)?.name, configured.name,
        `the temporary ${providerName} provider was not visible in the DSH registry`);
    } finally {
      configured.dispose();
    }
    assert.equal(ctx.subagents.getProvider(configured.name), undefined,
      `the temporary ${providerName} provider remained registered after disposal`);
    configurationProbes.push({provider: providerName, registered: true, disposed: true});
  }

  const absoluteCwd = resolve(cwd);
  const logDirectory = join(absoluteCwd, FIXTURE_DIRECTORY);
  mkdirSync(logDirectory, {recursive: true, mode: 0o700});
  let profileDir;
  try {profileDir = ctx.get?.('profileContext')?.dir;} catch {}
  const profileCwd = resolve(profileDir ?? process.cwd());
  const discoveryLogDirectory = join(profileCwd, FIXTURE_DIRECTORY);
  const discoveryDirectoryExisted = existsSync(discoveryLogDirectory);
  const previousDiscoveryLogs = new Set(fixtureLogs(discoveryLogDirectory).map(run => run.path));
  let discoveryPid;
  try {
    const discoveredModels = await orchestrator.adapter.discoverModels(ctx, 'codex');
    assert(Array.isArray(discoveredModels), 'Codex model discovery must return a model list');
    assert(discoveredModels.some(row => row?.id === FIXTURE_MODEL), 'Codex model discovery must return the synthetic fixture model');
    const createdRuns = fixtureLogs(discoveryLogDirectory).filter(run => !previousDiscoveryLogs.has(run.path));
    const discoveryRuns = createdRuns.filter(run =>
      run.records.some(row => row.kind === 'request' && row.request?.method === 'model/list'));
    assert.equal(discoveryRuns.length, 1, 'Codex model discovery must use exactly one fixture app-server process');
    const discoveryRequests = discoveryRuns[0].records.filter(row => row.kind === 'request').map(row => row.request);
    assert(discoveryRequests.some(row => row.method === 'model/list'), 'Codex model discovery must request model/list');
    assert(!discoveryRequests.some(row => row.method === 'thread/start' || row.method === 'thread/resume'),
      'Codex model discovery must not create or resume a thread');
    discoveryPid = discoveryRuns[0].start.pid;
    await assertProcessExited(discoveryPid, timeoutMs);
  } finally {
    for (const run of fixtureLogs(discoveryLogDirectory).filter(item => !previousDiscoveryLogs.has(item.path))) unlinkSync(run.path);
    if (!discoveryDirectoryExisted && existsSync(discoveryLogDirectory) && readdirSync(discoveryLogDirectory).length === 0) {
      rmdirSync(discoveryLogDirectory);
    }
  }

  const fullParentContext = parentPermissionContext(parentAgent, ctx);
  assert(grantsFullWriteAccess(fullParentContext), 'read-mode case requires a live parent with known full access');
  const writeParentContext = parentPermissionContext(fullWriteParentAgent, ctx);
  assert(grantsFullWriteAccess(writeParentContext), 'write-mode case requires an explicitly supplied parent with known full access');

  const identity = {
    id: 'dsh-upgrade-codex-fixture',
    name: 'DSH upgrade Codex fixture',
    updatedAt: 'fixture-v1',
    prompt: 'Run the local Codex app-server fixture and return its fixed response.',
    responsibility: 'Exercise the installed DSH Codex provider without network access.',
    preset: '',
    tools: {claude: {verification: []}},
  };
  const target = {backend: 'codex', provider: 'codex', model: FIXTURE_MODEL, reasoningEffort: '', alias: 'codex-fixture', display: 'codex fixture'};
  const invoke = ({parent = parentAgent, access = 'read', prompt, signal = new AbortController().signal, previousSession}) => {
    const tools = [];
    const binding = orchestrator.hub.binding({target, identity, tools, access});
    return orchestrator.hub.invoke({target, identity, tools, access, prompt, cwd: absoluteCwd, signal,
      binding, previousSession, parent, executionMode: 'protocol'});
  };

  const markerFor = label => `DSHO_CODEX_FIXTURE_${label}_${randomUUID().replaceAll('-', '')}`;
  const readMarker = markerFor('READ');
  const readResult = await invoke({access: 'read', prompt: `${readMarker}\nReturn only ${FIXTURE_ANSWER}.`});
  assert.equal(readResult.text, FIXTURE_ANSWER, 'the read-mode DSH activation must complete with the fixture answer');
  const readInvocation = findInvocation(logDirectory, readMarker);
  assert.equal(readInvocation.open.method, 'thread/start');
  assert.equal(readInvocation.open.params.model, FIXTURE_MODEL);
  assert.equal(readInvocation.open.params.sandbox, 'read-only', 'read access under a full-access parent must explicitly use the native read-only sandbox');
  assert.equal(readInvocation.open.params.approvalPolicy, 'never', 'read-mode fixture should use the configured unattended policy');
  await assertProcessExited(readInvocation.start.pid, timeoutMs);

  const resumeMarker = markerFor('RESUME');
  const resumedResult = await invoke({access: 'read', prompt: `${resumeMarker}\nReturn only ${FIXTURE_ANSWER}.`, previousSession: readResult.session});
  assert.equal(resumedResult.text, FIXTURE_ANSWER, 'the resumed DSH activation must complete with the fixture answer');
  const resumedInvocation = findInvocation(logDirectory, resumeMarker);
  assert.equal(resumedInvocation.open.method, 'thread/resume', 'the second activation must resume the first native session');
  assert.equal(resumedInvocation.open.params.threadId, readResult.session?.id, 'resume must use the checkpointed native session id');
  await assertProcessExited(resumedInvocation.start.pid, timeoutMs);

  const writeMarker = markerFor('WRITE');
  const writeResult = await invoke({parent: fullWriteParentAgent, access: 'write', prompt: `${writeMarker}\nReturn only ${FIXTURE_ANSWER}.`});
  assert.equal(writeResult.text, FIXTURE_ANSWER, 'the explicit full-write DSH activation must complete with the fixture answer');
  const writeInvocation = findInvocation(logDirectory, writeMarker);
  assert.equal(writeInvocation.open.method, 'thread/start');
  assert.equal(writeInvocation.open.params.approvalPolicy, 'never');
  assert.equal(writeInvocation.open.params.sandbox, 'danger-full-access', 'explicit write access under a full-access parent must request the native full-access sandbox');
  await assertProcessExited(writeInvocation.start.pid, timeoutMs);

  const cancelMarker = markerFor('CANCEL');
  const controller = new AbortController();
  const pending = invoke({access: 'read', prompt: `${cancelMarker}\nHold this fixture turn until cancellation.`, signal: controller.signal});
  const observedPending = pending.then(value => ({value}), error => ({error}));
  const startupWatch = new AbortController();
  const startup = await Promise.race([
    waitForInvocation(logDirectory, cancelMarker, timeoutMs, startupWatch.signal)
      .then(invocation => ({invocation}), error => ({watchError: error})),
    observedPending.then(outcome => ({outcome})),
  ]);
  if (startup.watchError) {
    controller.abort(new Error('fixture startup did not complete'));
    await observedPending;
    throw startup.watchError;
  }
  if (startup.outcome) {
    startupWatch.abort();
    if (startup.outcome.error) throw new Error('Codex cancellation invocation rejected before the fixture received its turn', {cause: startup.outcome.error});
    throw new Error('Codex cancellation invocation completed before the fixture received its held turn');
  }
  startupWatch.abort();
  const cancelInvocation = startup.invocation;
  controller.abort(new Error('cancel local DSH Codex fixture'));
  const cancelled = await observedPending;
  assert(cancelled.error, 'cancelling an active fixture activation must reject its pending hub invocation');
  assert(controller.signal.aborted, 'the cancellation signal must remain set after teardown');
  await assertProcessExited(cancelInvocation.start.pid, timeoutMs);

  return {
    providerVersion: version,
    model: FIXTURE_MODEL,
    configurationProbes,
    discovery: {model: FIXTURE_MODEL, requests: ['initialize', 'model/list'], createdThread: false, pid: discoveryPid},
    readOnly: {pid: readInvocation.start.pid, threadId: threadId(readInvocation), sandbox: readInvocation.open.params.sandbox ?? null},
    resumed: {pid: resumedInvocation.start.pid, threadId: threadId(resumedInvocation), sameSession: resumedInvocation.open.params.threadId === readResult.session?.id},
    fullWrite: {pid: writeInvocation.start.pid, threadId: threadId(writeInvocation), sandbox: writeInvocation.open.params.sandbox},
    cancellation: {pid: cancelInvocation.start.pid, threadId: threadId(cancelInvocation), aborted: controller.signal.aborted},
  };
}
