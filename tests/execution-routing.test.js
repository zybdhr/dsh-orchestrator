import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BackendHub, resolveExecutionMode} from '../src/v2/backends.js';
import {OrchestratorV2} from '../src/v2/index.js';
import {DshAdapter} from '../src/adapter.js';
import {isBrowserTool} from '../src/tool-evidence.js';

const identity = {id: 'i', name: 'A', prompt: '', responsibility: 'x', model: {backend: 'codex'},
  tools: {claude: {access: 'read', verification: []}, dsh: []}};

function hubWith({native, adapter = {}} = {}) {
  return new BackendHub({ctx: {}, adapter: {providers: () => ['codex', 'claude-code'], execute: async args => adapter.execute?.(args) ?? {stopReason: 'completed', text: 'ok', native: args.executionMode}, ...adapter},
    native: native ?? {call: async () => ({text: 'native', toolCalls: [{name: 'bash', confirmed: true}]})}, nativeCatalog: () => ({}), modelConfig: () => []});
}

test('旧 terminal 配置及节点设置统一解析为 protocol', () => {
  assert.equal(resolveExecutionMode({config: {}, target: {backend: 'codex'}}), 'protocol');
  assert.equal(resolveExecutionMode({config: {executionMode: 'terminal'}, target: {backend: 'codex'}}), 'protocol');
  assert.equal(resolveExecutionMode({node: {executionMode: 'terminal'}, config: {executionMode: 'terminal'}, target: {backend: 'codex'}}), 'protocol');
  assert.equal(resolveExecutionMode({config: {executionMode: 'weird'}, target: {backend: 'codex'}}), 'protocol');
});

test('旧 v2 terminal 配置迁移后可保存界面配置并在重建时保留 protocol', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-v2-config-migration-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const configPath = join(root, 'config-v2.json');
  writeFileSync(configPath, JSON.stringify({executionMode: 'terminal'}));
  const v1 = {config: {routes: {}, models: [], maxConcurrency: 2, maxExecutions: 40, taskTimeoutMs: 600000, executionMode: 'terminal'}};
  const adapter = {providers: () => ['codex', 'claude-code']};
  const createService = () => new OrchestratorV2({root, ctx: {}, adapter, v1});
  const service = createService();

  assert.equal(service.config.executionMode, 'protocol');
  const uiConfig = {maxConcurrency: 4, identityConcurrency: 3, maxExecutions: 90, taskTimeoutMs: 120000,
    stallTimeoutMs: 45000, sessionTools: 'write'};
  assert.equal(Object.hasOwn(uiConfig, 'executionMode'), false);
  const saved = service.updateConfig(uiConfig);
  assert.equal(saved.executionMode, 'protocol');
  for (const [key, value] of Object.entries(uiConfig)) assert.equal(saved[key], value, `${key} 保存正确`);

  const persisted = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(persisted.executionMode, 'protocol');
  for (const [key, value] of Object.entries(uiConfig)) assert.equal(persisted[key], value, `${key} 持久化正确`);

  const restarted = createService();
  assert.equal(restarted.config.executionMode, 'protocol');
  for (const [key, value] of Object.entries(uiConfig)) assert.equal(restarted.config[key], value, `${key} 重建后保留`);
});

test('协议调用记录实际执行方式，并在续轮时校验会话形态', async () => {
  let seen;
  const continuity = [];
  const hub = hubWith({adapter: {execute: async args => {
    seen = args; continuity.push(args.continuity);
    args.continuity.onSession({id: 's2', binding: args.continuity.binding, provider: 'codex', profileKey: 'p'});
    return {stopReason: 'completed', text: 'ok'};
  }}});
  const target = {backend: 'codex', provider: 'codex', model: 'm', reasoningEffort: '', display: 'codex / m'};
  const previous = {id: 's1', binding: 'b', provider: 'codex', profileKey: 'p', executionMode: 'protocol'};
  const result = await hub.invoke({target, identity, tools: [], access: 'read', prompt: 'p', cwd: '/', signal: new AbortController().signal,
    binding: 'b', previousSession: previous, onEvent: () => {}, onStart: () => {}});
  assert.equal(seen.executionMode, 'protocol');
  assert.equal(result.session.executionMode, 'protocol');
  // 会话形态一致才复用原生历史。
  assert.equal(continuity[0].previous, previous);
});

test('协议调用不复用旧 terminal 会话', async () => {
  let seen;
  const continuity = [];
  const hub = hubWith({adapter: {execute: async args => {seen = args; continuity.push(args.continuity); return {stopReason: 'completed', text: 'ok'};}}});
  const target = {backend: 'codex', provider: 'codex', model: 'm', reasoningEffort: '', display: 'codex / m'};
  const terminalSession = {id: 's1', binding: 'b', provider: 'codex', profileKey: 'p', executionMode: 'terminal'};
  await hub.invoke({target, identity, tools: [], access: 'read', prompt: 'p', cwd: '/', signal: new AbortController().signal,
    binding: 'b', previousSession: terminalSession});
  assert.equal(continuity[0].previous, undefined, '旧 terminal 会话不能作为 protocol 历史恢复');
  assert.equal(seen.executionMode, 'protocol');
});

test('BackendHub.invoke 拒绝 terminal 执行请求', async () => {
  let calls = 0;
  const hub = hubWith({adapter: {execute: async () => {calls++; return {stopReason: 'completed', text: 'unexpected'};}}});
  await assert.rejects(hub.invoke({target: {backend: 'codex', provider: 'codex', model: 'm'}, identity, tools: [], access: 'read',
    prompt: 'p', cwd: '/', signal: new AbortController().signal, binding: 'b', executionMode: 'terminal'}), /protocol|协议/i);
  assert.equal(calls, 0, '无效执行方式在调用 adapter 前被拒绝');
});

test('DSH 原生调用复用 hub 入口并带回工具证据', async () => {
  const hub = hubWith({});
  const result = await hub.invoke({target: {backend: 'dsh', provider: 'p', model: 'm'}, identity, tools: ['bash'], access: 'read',
    prompt: 'p', cwd: '/', signal: new AbortController().signal, binding: 'b'});
  assert.equal(result.text, 'native');
  assert.equal(result.executionMode, 'protocol');
  assert.deepEqual(result.toolCalls, [{name: 'bash', confirmed: true}]);
});

test('原生工具证据缺少确认标记时不冒充浏览器证据', () => {
  assert.equal(isBrowserTool({name: 'dsh_browser_open'}), false, '仅提出调用不能算证据');
  assert.equal(isBrowserTool(undefined), false);
  assert.equal(isBrowserTool({name: 'shell', confirmed: true, input: {category: 'browser'}}), true);
});

test('缺少 activation 时报告原生协议不可用且不调用旧终端回退', async () => {
  const calls = [];
  const adapter = new DshAdapter({}, {terminals: {execute: async args => {calls.push(args); return {stopReason: 'completed', text: 'tty', terminalId: 't1'};}}});
  await assert.rejects(adapter.execute({provider: 'codex', parent: {}, cwd: '/', prompt: 'p', signal: new AbortController().signal,
    label: 'l', access: 'read', continuity: {binding: 'b'}}), /原生协议不可用/);
  assert.equal(calls.length, 0, '旧终端配置不会接收执行请求');
});
