import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply, enforceCoordinator, COORDINATOR_TOOLS, MONITOR_TOOLS, GUIDANCE} from '../src/tools.js';
import {DshAdapter} from '../src/adapter.js';
import {SessionWorkflowEntry} from '../src/v2/session-entry.js';
import {V2Store} from '../src/v2/store.js';

test('监控协调者允许明确的读取和浏览导航，拒绝业务操作及通用执行入口', () => {
  let guard, filter;
  enforceCoordinator({tools: {guard: fn => {guard = fn;}, restrict: value => {filter = value;}, schemas: () => ['dsh_browser_snapshot', 'dsh_browser_click', 'bash'].map(name => ({name}))}});
  assert(!filter.deny.includes('dsh_browser_snapshot')); assert(filter.deny.includes('dsh_browser_click')); assert(filter.deny.includes('bash'));
  for (const name of COORDINATOR_TOOLS) assert.equal(guard({name}), undefined);
  for (const name of MONITOR_TOOLS) assert.equal(guard({name, arguments: {url: 'https://example.com'}}), undefined);
  for (const name of ['bash', 'pwsh', 'write', 'edit', 'run_code', 'agent', 'workflow', 'spawn_agent', 'send_message', 'mcp__shell', 'orchestrator_shell',
    'dsh_browser_execute', 'dsh_browser_click', 'dsh_browser_type', 'dsh_browser_key', 'dsh_browser_fill', 'dsh_browser_set_value',
    'dsh_browser_check', 'dsh_browser_select', 'dsh_browser_clear', 'dsh_browser_download', 'dsh_browser_auth', 'dsh_browser_replay',
    'dsh_browser_restrict', 'dsh_browser_reset', 'dsh_browser_reset_session', 'dsh_browser_close_tab', 'dsh_browser_unknown']) assert.match(guard({name}), /只读观察、监控和编排/);
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,test', 'not-a-url', undefined]) assert.match(guard({name: 'dsh_browser_open', arguments: {url}}), /HTTP\/HTTPS/);
  assert.equal(guard({name: 'working_directory', arguments: {}}), undefined);
  assert.match(guard({name: 'working_directory', arguments: {cd: '/another-project'}}), /不能直接切换目录/);
  assert.match(guard({name: 'dsh_browser_click'}), /委派给具备相应权限和工具的工作流/);
  assert.doesNotMatch(guard({name: 'dsh_browser_click'}), /orchestrator_(create|run)\b/);
  assert.match(GUIDANCE, /已选工作流时[^\n]*orchestrator_flow_start 或 orchestrator_flow_run/);
  assert.match(GUIDANCE, /已有旧任务图的会话[^\n]*orchestrator_status[^\n]*orchestrator_run/);
  assert(GUIDANCE.includes('不会自动传给 Codex/Claude CLI'));
});

test('tools.apply 将启动时的完整档位传入会话入口并保持冻结', async t => {
  for (const mode of ['write', 'full']) {
    const root = mkdtempSync(join(tmpdir(), 'dsho-policy-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const agent = {id: 'main', status: 'idle', ctx: {}, session: {header: {cwd: root}}};
    const config = {sessionTools: mode};
    let starts = 0, hook;
    const guards = [], registered = [];
    const service = {root, config, store: new V2Store(root), identities: () => [], workflows: () => [],
      findWorkflow: () => null, list: () => [], start: async () => {starts++;}};
    service.sessionEntry = new SessionWorkflowEntry(service);
    const ctx = {orchestrator: {providers: () => [], modelAliases: () => [], defaultAliases: () => [], config: {}},
      orchestratorV2: service,
      tools: {schemas: () => ['write', 'edit', 'bash', 'dsh_browser_click'].map(name => ({name})),
        guard: fn => guards.push(fn), restrict() {}, register: tool => registered.push(tool)},
      on: (name, fn) => {if (name === 'agent/pre-step') hook = fn;}, systemPrompt: {section() {}}};
    apply(ctx);

    // 设置变化发生在 apply 之后。会话入口和工具守卫应继续使用 apply 时取得的档位。
    config.sessionTools = 'monitor';
    const message = {id: `simple-${mode}`, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text: '启动服务'}]};
    const signal = new AbortController().signal;
    await hook({agent, messages: [message], signal}, async () => ({kind: 'enter', messages: [message]}));
    assert.equal(starts, 0, `${mode} 档位下未选择工作流的简单任务不自动启动`);
    assert(registered.length > 0);
    const denial = name => guards.map(guard => guard({agent, name})).find(value => value !== undefined);
    assert.equal(denial('write'), undefined);
    assert.equal(denial('edit'), undefined);
    assert.equal(denial('bash') === undefined, mode !== 'write');
    assert.match(denial('dsh_browser_click'), /网页业务交互/);
  }
});

test('没有全局写入口时不提交宿主不接受的空过滤器', () => {
  let restricted = false, guarded = false;
  enforceCoordinator({tools: {schemas: () => [{name: 'read'}], restrict: () => {restricted = true;}, guard: () => {guarded = true;}}});
  assert.equal(restricted, false); assert.equal(guarded, true);
});

test('正式适配器只展示并允许 Codex 和 Claude Code，不允许其他后端绕行', async () => {
  const providers = new Map([
    ['codex', {name: 'codex', inheritsParentContext: false}],
    ['fork', {name: 'fork', inheritsParentContext: false}],
    ['other', {name: 'other', inheritsParentContext: false}],
  ]);
  const adapter = new DshAdapter({subagents: {getProvider: name => providers.get(name)}});
  assert.deepEqual(adapter.providers(), ['codex']);
  providers.set('claude-code', {name: 'claude-code', inheritsParentContext: false});
  assert.deepEqual(adapter.providers(), ['codex', 'claude-code']);
  await assert.rejects(adapter.execute({provider: 'other'}), /只允许/);
});
