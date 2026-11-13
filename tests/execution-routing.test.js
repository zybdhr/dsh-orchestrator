import test from 'node:test';
import assert from 'node:assert/strict';
import {BackendHub, assertExecutionEnvironment, resolveExecutionMode} from '../src/v2/backends.js';
import {DshAdapter} from '../src/adapter.js';
import {isBrowserTool} from '../src/tool-evidence.js';

const identity = {id: 'i', name: 'A', prompt: '', responsibility: 'x', model: {backend: 'codex'},
  tools: {claude: {access: 'read', verification: []}, dsh: []}};

function hubWith({terminals, native, adapter = {}} = {}) {
  return new BackendHub({ctx: {}, adapter: {terminals, providers: () => ['codex', 'claude-code'], execute: async args => adapter.execute?.(args) ?? {stopReason: 'completed', text: 'ok', native: args.executionMode}, ...adapter},
    native: native ?? {call: async () => ({text: 'native', toolCalls: [{name: 'bash', confirmed: true}]})}, nativeCatalog: () => ({}), modelConfig: () => []});
}

test('执行方式留空按协议解析，显式值优先', () => {
  assert.equal(resolveExecutionMode({config: {}, target: {backend: 'codex'}}), 'protocol');
  assert.equal(resolveExecutionMode({config: {executionMode: 'terminal'}, target: {backend: 'codex'}}), 'terminal');
  assert.equal(resolveExecutionMode({node: {executionMode: 'protocol'}, config: {executionMode: 'terminal'}}), 'protocol');
  assert.throws(() => resolveExecutionMode({config: {executionMode: 'weird'}}), /未知的执行方式/);
});

test('可见终端缺少终端池或用于 DSH 原生时明确拒绝', () => {
  assert.throws(() => assertExecutionEnvironment({mode: 'terminal', backend: 'codex', hasTerminals: false}), /未装配可见子代理终端/);
  assert.throws(() => assertExecutionEnvironment({mode: 'terminal', backend: 'dsh', hasTerminals: true}), /原生 Agent 不支持可见终端/);
  assert.doesNotThrow(() => assertExecutionEnvironment({mode: 'protocol', backend: 'codex', hasTerminals: false}));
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

test('终端会话不能被协议调用复用续轮', async () => {
  const continuity = [];
  const hub = hubWith({adapter: {execute: async args => {continuity.push(args.continuity); return {stopReason: 'completed', text: 'ok'};}}});
  const target = {backend: 'codex', provider: 'codex', model: 'm', reasoningEffort: '', display: 'codex / m'};
  const terminalSession = {id: 's1', binding: 'b', provider: 'codex', profileKey: 'p', executionMode: 'terminal'};
  await hub.invoke({target, identity, tools: [], access: 'read', prompt: 'p', cwd: '/', signal: new AbortController().signal,
    binding: 'b', previousSession: terminalSession});
  assert.equal(continuity[0].previous, undefined, '执行方式不同的原生历史不能混用');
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

test('宿主未提供 activation 时协议调用降级到可见终端而非静默失败', async () => {
  const calls = [];
  const adapter = new DshAdapter({}, {terminals: {execute: async args => {calls.push(args); return {stopReason: 'completed', text: 'tty', terminalId: 't1'};}}});
  const result = await adapter.execute({provider: 'codex', parent: {}, cwd: '/', prompt: 'p', signal: new AbortController().signal,
    label: 'l', access: 'read', continuity: {binding: 'b'}, executionMode: 'protocol', terminalInfo: {}});
  assert.equal(result.text, 'tty');
  assert.equal(calls.length, 1);
  const refusing = new DshAdapter({}, {});
  await assert.rejects(refusing.execute({provider: 'codex', parent: {}, cwd: '/', prompt: 'p',
    signal: new AbortController().signal, label: 'l', executionMode: 'protocol'}), /既未提供子 Agent activation/);
});
