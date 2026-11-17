import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeAgentDriver} from '../src/v2/native.js';
import {BackendHub} from '../src/v2/backends.js';
import {isBrowserInteraction, toolEvidence} from '../src/tool-evidence.js';

test('浏览器交互证据只接受已确认的实际操作', () => {
  assert(isBrowserInteraction(toolEvidence('dsh_browser_click')));
  assert(isBrowserInteraction(toolEvidence('playwright/browser_press_key')));
  assert(isBrowserInteraction(toolEvidence('mcp__playwright__browser_fill_form')));
  assert(!isBrowserInteraction({...toolEvidence('dsh_browser_click'), confirmed: false}));
  for (const name of ['dsh_browser_open', 'dsh_browser_screenshot', 'dsh_browser_snapshot']) {
    assert(!isBrowserInteraction(toolEvidence(name)));
  }
});

function fixture(text = '最终结果') {
  const log = [];
  const events = [{seq: 1, type: 'assistant/message', data: {message: {role: 'assistant', content: [{type: 'text', text}]}, usage: {inputTokens: 3}}},
    {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}}];
  let started = false;
  const agent = {
    session: {id: 'sess-1', snapshotEvents(from = 0) {return started ? events.filter(event => event.seq >= from) : [];}},
    options: {provider: 'provider-a', model: 'model-a'},
    send(message, mode, deliver) {started = true; log.push({kind: 'send', text: message.content[0].text, mode, deliver});},
    async whenIdle() {log.push({kind: 'idle'});},
    cancel(reason) {log.push({kind: 'cancel', reason});},
  };
  const handle = {agent, dispose: async () => log.push({kind: 'dispose'})};
  const ctx = {
    tools: {schemas: () => [{name: 'read'}, {name: 'write'}, {name: 'bash'}]},
    agents: {
      async create(options) {log.push({kind: 'create', options}); return handle;},
      async resume(options) {log.push({kind: 'resume', options}); return handle;},
    },
  };
  return {ctx, log, agent};
}

test('原生 Agent 适配在 setup 阶段固定提示词与工具作用域', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  assert.equal(driver.available, true);
  const result = await driver.call({prompt: '# 身份职责\n旧快照中的身份职责\n\n# 环节要求\n执行环节任务',
    identity: {responsibility: '旧快照中的身份职责'}, target: {provider: 'provider-a', model: 'model-a'},
    tools: ['read'], cwd: '/tmp/project'});
  const created = log.find(item => item.kind === 'create');
  assert(created.options.sessionId);
  assert.equal(created.options.meta.cwd, '/tmp/project');
  assert.equal(created.options.meta.origin, 'subagent');
  const sections = [], restrict = [], guards = [];
  created.options.setup({systemPrompt: {section: value => sections.push(value)},
    tools: {schemas: () => [{name: 'read'}, {name: 'write'}, {name: 'bash'}], restrict: value => restrict.push(value), guard: fn => guards.push(fn)}});
  assert.deepEqual(sections, [{name: 'dsho-identity', order: 60, text: '旧快照中的身份职责'}]);
  assert.deepEqual(restrict, [{deny: ['write', 'bash']}]);
  assert.equal(guards[0]({name: 'read'}), undefined);
  assert.match(guards[0]({name: 'write'}), /只读工作项不能使用该写文件工具/);
  assert.equal(result.text, '最终结果');
  assert.deepEqual(result.usage, {inputTokens: 3});
  assert.equal(result.stopReason, 'stop');
  assert.equal(result.sessionId, 'sess-1');
  assert.equal(result.provider ?? created.options.agentOptions.provider, 'provider-a');
  assert.equal(result.model ?? created.options.agentOptions.model, 'model-a');
  assert.equal(log.find(item => item.kind === 'send').text, '# 环节要求\n执行环节任务',
    '旧快照身份提示词进入 system prompt 后应从用户消息中移除');
  assert(log.some(item => item.kind === 'dispose'));
});

test('只读工作项无论身份工具如何配置都剔除写文件工具', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  await driver.call({prompt: 'x', identity: {}, target: {}, tools: ['read', 'write', 'edit', 'bash'], access: 'read', cwd: '/tmp/project'});
  const created = log.find(item => item.kind === 'create');
  const restrict = [], guards = [];
  created.options.setup({systemPrompt: {section() {}},
    tools: {schemas: () => [{name: 'read'}, {name: 'write'}, {name: 'edit'}, {name: 'bash'}], restrict: value => restrict.push(value), guard: fn => guards.push(fn)}});
  assert.deepEqual(restrict, [{deny: ['write', 'edit']}]);
  assert.equal(guards[0]({name: 'read'}), undefined);
  assert.equal(guards[0]({name: 'bash'}), undefined);
  assert.match(guards[0]({name: 'write'}), /只读工作项不能使用该写文件工具/);
  assert.match(guards[0]({name: 'edit'}), /只读工作项不能使用该写文件工具/);
});

test('写工作项保持身份声明的写工具授权', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  await driver.call({prompt: 'x', identity: {}, target: {}, tools: ['read', 'write', 'edit'], access: 'write', cwd: '/tmp/project'});
  const created = log.find(item => item.kind === 'create');
  const restrict = [], guards = [];
  created.options.setup({systemPrompt: {section() {}},
    tools: {schemas: () => [{name: 'read'}, {name: 'write'}, {name: 'edit'}], restrict: value => restrict.push(value), guard: fn => guards.push(fn)}});
  assert.equal(restrict.length, 0);
  assert.equal(guards[0]({name: 'write'}), undefined);
});

test('原生 Agent 适配拒绝相对项目路径并支持恢复会话', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  await assert.rejects(driver.call({prompt: 'x', identity: {}, target: {}, tools: [], cwd: 'relative'}), /绝对项目路径/);
  await driver.call({prompt: '继续', identity: {}, target: {}, tools: ['read'], cwd: '/tmp/project', previousSession: {id: 'sess-old'}});
  const resumed = log.find(item => item.kind === 'resume');
  assert.equal(resumed.options.resumeSessionId, 'sess-old');
});

test('CLI 工作流保留已完成工具的脱敏证据，不从最终答案伪造工具记录', async () => {
  const {BackendHub}=await import('../src/v2/backends.js');
  const {toolEvidence,isBrowserTool}=await import('../src/tool-evidence.js');
  const trace=toolEvidence('shell',{command:'npx playwright test --password=do-not-log'});
  assert(isBrowserTool(trace));assert(!JSON.stringify(trace).includes('do-not-log'));
  assert(!isBrowserTool(toolEvidence('shell',{command:'echo completed'})));
  const hub=new BackendHub({ctx:{},native:{},adapter:{providers:()=>['codex'],execute:async ({continuity})=>{
    continuity.onEvent({type:'tool',tool:trace});return{text:'{"data":{"browserChecks":[]}}'};
  }}});
  const result=await hub.invoke({target:{backend:'codex'},identity:{name:'验收',tools:{claude:{verification:[]}}},tools:[],access:'read',prompt:'verify',cwd:'/',signal:new AbortController().signal,binding:'binding'});
  assert.deepEqual(result.toolCalls,[trace]);
});

test('toolPolicy none 对 DSH 清空工具并保留原 binding 与恢复会话', async () => {
  const previousSession = {id: 'sess-existing', binding: 'binding-existing', executionMode: 'protocol'};
  let nativeRequest;
  const hub = new BackendHub({ctx: {}, adapter: {providers: () => []}, native: {async call(request) {
    nativeRequest = request;
    return {text: '完成', sessionId: previousSession.id, binding: request.binding};
  }}});
  const result = await hub.invoke({target: {backend: 'dsh', provider: 'provider-a', model: 'model-a'},
    identity: {id: 'identity-a', name: 'Agent', tools: {claude: {verification: []}}},
    tools: ['read', 'write', 'bash'], access: 'write', toolPolicy: 'none', prompt: '继续整理结果', cwd: '/tmp/project',
    signal: new AbortController().signal, binding: 'binding-existing', previousSession, executionMode: 'protocol'});

  assert.deepEqual(nativeRequest.tools, [], 'DSH 收到空工具列表');
  assert.equal(nativeRequest.toolPolicy, 'none');
  assert.equal(nativeRequest.binding, 'binding-existing');
  assert.strictEqual(nativeRequest.previousSession, previousSession, '沿用原 binding 对应的会话');
  assert.equal(result.binding, 'binding-existing');
  assert.equal(result.sessionId, 'sess-existing');
});

test('CLI 后端收到 toolPolicy none 时在调用 adapter 前拒绝', async () => {
  let adapterCalls = 0;
  const hub = new BackendHub({ctx: {}, native: {}, adapter: {providers: () => ['codex', 'claude-code'],
    async execute() {adapterCalls += 1; return {text: '不应执行'};}}});
  for (const backend of ['codex', 'claude-code']) {
    await assert.rejects(hub.invoke({target: {backend, provider: backend, model: 'model-a', display: backend},
      identity: {id: 'identity-a', name: 'Agent', tools: {claude: {verification: []}}}, tools: [], access: 'read',
      toolPolicy: 'none', prompt: '整理已有结果', cwd: '/tmp/project', signal: new AbortController().signal,
      binding: 'binding-a'}), /不支持在原会话中禁用全部工具/, `${backend} 应在 adapter 前拒绝`);
  }
  assert.equal(adapterCalls, 0, 'CLI adapter 未被调用');
});

test('原生 Agent 恢复会话时在发送前强制 setup，并由 toolPolicy none 拒绝全部工具', async () => {
  const {ctx, log, agent} = fixture('已整理的结果');
  const restrictions = [], guards = [];
  const setupContext = {systemPrompt: {section() {}}, tools: {
    schemas: () => [{name: 'read'}, {name: 'write'}, {name: 'bash'}],
    restrict(value) {restrictions.push(value);}, guard(fn) {guards.push(fn);},
  }};
  const handle = {agent, async dispose() {log.push({kind: 'dispose'});}};
  ctx.agents.resume = async options => {
    log.push({kind: 'resume', options});
    assert.equal(typeof options.setup, 'function', '恢复调用必须传入 setup');
    await options.setup(setupContext, agent);
    log.push({kind: 'setup-complete'});
    return handle;
  };
  const previousSession = {id: 'sess-old'};
  const result = await new NativeAgentDriver(ctx).call({prompt: '继续整理', identity: {}, target: {provider: 'provider-a', model: 'model-a'},
    tools: ['read', 'write', 'bash'], toolPolicy: 'none', cwd: '/tmp/project', previousSession, binding: 'binding-a'});

  assert.equal(log.find(entry => entry.kind === 'resume').options.resumeSessionId, previousSession.id);
  assert.deepEqual(restrictions, [{deny: ['read', 'write', 'bash']}], 'resume 的 setup 必须限制全部已有工具');
  for (const name of ['read', 'write', 'bash']) assert.match(guards[0]({name}), /只读工作项不能使用该写文件工具|不在当前身份授权范围内/);
  assert(log.findIndex(entry => entry.kind === 'setup-complete') < log.findIndex(entry => entry.kind === 'send'),
    '恢复会话的工具范围在发送任务前生效');
  assert.equal(result.binding, 'binding-a');
});

test('原生 Agent 释放失败抛 cleanup 错误，whenIdle 失败仍只释放一次', async () => {
  const cleanupFailure = fixture();
  cleanupFailure.ctx.agents.create = async () => ({agent: cleanupFailure.agent, async dispose() {
    cleanupFailure.log.push({kind: 'dispose'});
    throw new Error('dispose failed');
  }});
  await assert.rejects(new NativeAgentDriver(cleanupFailure.ctx).call({prompt: '执行', identity: {}, target: {}, tools: [], cwd: '/tmp/project'}),
    error => error?.code === 'ORCHESTRATOR_CLEANUP_FAILED' && /资源未能释放/.test(error.message));
  assert.equal(cleanupFailure.log.filter(entry => entry.kind === 'dispose').length, 1);

  const idleFailure = fixture();
  idleFailure.agent.whenIdle = async () => {idleFailure.log.push({kind: 'idle-failure'}); throw new Error('idle failed');};
  await assert.rejects(new NativeAgentDriver(idleFailure.ctx).call({prompt: '执行', identity: {}, target: {}, tools: [], cwd: '/tmp/project'}),
    /idle failed/);
  assert.equal(idleFailure.log.filter(entry => entry.kind === 'dispose').length, 1,
    'whenIdle 失败后仍执行且只执行一次 dispose');
});

test('原生 Agent 只发布当前 Agent 与会话的流事件，工具结果脱敏且释放后停止发布', async () => {
  const idleStarted = Promise.withResolvers(), releaseIdle = Promise.withResolvers();
  const callbacks = new Map(), observed = [], log = [];
  let started = false, disposed = false;
  const session = {id: 'session-live', snapshotEvents() {return started ? [
    {seq: 1, type: 'assistant/message', data: {message: {role: 'assistant', content: [{type: 'text', text: 'Complete answer'}]}}},
    {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}},
  ] : [];}};
  const agent = {
    session, options: {provider: 'provider-a', model: 'model-a'},
    send() {started = true; log.push('sent');},
    async whenIdle() {idleStarted.resolve(); await releaseIdle.promise;},
    cancel() {},
  };
  const agentCtx = {
    on(name, callback) {const list = callbacks.get(name) ?? []; list.push(callback); callbacks.set(name, list);},
    systemPrompt: {section() {}},
    tools: {schemas: () => [{name: 'read'}], restrict() {}, guard() {}},
  };
  const handle = {agent, async dispose() {disposed = true; log.push('disposed');}};
  const ctx = {tools: {schemas: () => [{name: 'read'}]}, agents: {async create(options) {
    log.push('created'); await options.setup(agentCtx, agent); return handle;
  }}};
  const driver = new NativeAgentDriver(ctx);
  const call = driver.call({prompt: '执行工作项', identity: {}, target: {provider: 'provider-a'}, tools: ['read'], cwd: '/tmp/project',
    onEvent: event => observed.push(event)});
  await idleStarted.promise;
  assert(callbacks.has('agent/assistant-stream'));
  assert(callbacks.has('session/event'));

  const emit = (name, ...args) => {for (const callback of callbacks.get(name) ?? []) callback(...args);};
  const otherAgent = {session: {id: 'other-session'}};
  emit('agent/assistant-stream', {agent: otherAgent, frame: {type: 'delta', chunk: {type: 'text-delta', text: 'other-agent-text'}}});
  emit('agent/assistant-stream', {agent, frame: {type: 'start'}});
  emit('agent/assistant-stream', {agent, frame: {type: 'delta', chunk: {type: 'text-delta', text: 'streamed answer'}}});
  emit('session/event', {id: 'other-session'}, {type: 'tool/call', data: {callId: 'other-call', name: 'browser_click', arguments: {password: 'other-session-secret'}}});
  emit('session/event', session, {type: 'assistant/message', data: {message: {role: 'assistant', content: [{type: 'text', text: 'Complete answer'}]}}});
  emit('session/event', session, {type: 'tool/call', data: {callId: 'call-ok', name: 'browser_click', arguments: {password: 'private-tool-argument'}}});
  emit('session/event', session, {type: 'tool/result', data: {message: {toolCallId: 'call-ok', isError: false}}});
  emit('session/event', session, {type: 'tool/call', data: {callId: 'call-failed', name: 'browser_fill', arguments: {value: 'private-failed-argument'}}});
  emit('session/event', session, {type: 'tool/result', data: {message: {toolCallId: 'call-failed', isError: true}}});

  releaseIdle.resolve();
  const result = await call;
  assert.equal(result.text, 'Complete answer');
  assert.equal(result.sessionId, 'session-live');
  assert(disposed);
  assert.deepEqual(observed.map(event => event.event), [
    {type: 'text', text: 'streamed answer'},
    {type: 'tool-start', id: 'call-ok', name: 'browser_click'},
    {type: 'tool-finish', id: 'call-ok', name: 'browser_click', success: true},
    {type: 'tool', tool: {name: 'browser_click', input: {category: 'browser'}, confirmed: true}},
    {type: 'tool-start', id: 'call-failed', name: 'browser_fill'},
    {type: 'tool-finish', id: 'call-failed', name: 'browser_fill', success: false},
  ]);
  assert(!JSON.stringify(observed).includes('other-agent-text'));
  assert(!JSON.stringify(observed).includes('other-session-secret'));
  assert(!JSON.stringify(observed).includes('private-tool-argument'));
  assert(!JSON.stringify(observed).includes('private-failed-argument'));
  const eventCount = observed.length;
  emit('agent/assistant-stream', {agent, frame: {type: 'delta', chunk: {type: 'text-delta', text: 'after-return'}}});
  emit('session/event', session, {type: 'tool/call', data: {callId: 'late-call', name: 'browser_click', arguments: {password: 'late-secret'}}});
  emit('session/event', session, {type: 'tool/result', data: {message: {toolCallId: 'late-call', isError: false}}});
  assert.equal(observed.length, eventCount);
});

test('原生 Agent 只从快照收集匹配且成功的工具调用结果', async () => {
  const events = [
    {seq: 1, type: 'assistant/message', data: {message: {role: 'assistant', content: [{type: 'text', text: 'Complete answer'}]}}},
    {seq: 2, type: 'tool/call', data: {callId: 'call-ok', name: 'dsh_browser_click', arguments: {selector: '#save'}}},
    {seq: 3, type: 'tool/result', data: {message: {toolCallId: 'call-ok', isError: false}}},
    {seq: 4, type: 'tool/call', data: {callId: 'call-failed', name: 'dsh_browser_click', arguments: {selector: '#cancel'}}},
    {seq: 5, type: 'tool/result', data: {message: {toolCallId: 'call-failed', isError: true}}},
    {seq: 6, type: 'tool/call', data: {callId: 'call-unfinished', name: 'dsh_browser_click', arguments: {selector: '#open'}}},
    {seq: 7, type: 'tool/call', data: {callId: 'call-mismatched', name: 'dsh_browser_click', arguments: {selector: '#other'}}},
    {seq: 8, type: 'tool/result', data: {message: {toolCallId: 'different-id', isError: false}}},
    {seq: 9, type: 'turn/end', data: {reason: {kind: 'completed'}}},
  ];
  let started = false;
  const agent = {
    session: {id: 'snapshot-session', snapshotEvents(from = 0) {return started ? events.filter(event => event.seq >= from) : []; }},
    options: {provider: 'provider-a', model: 'model-a'},
    send() {started = true;},
    async whenIdle() {},
    cancel() {},
  };
  const handle = {agent, async dispose() {}};
  const ctx = {tools: {schemas: () => [{name: 'dsh_browser_click'}]}, agents: {async create(options) {
    await options.setup({systemPrompt: {section() {}}, tools: {schemas: () => [{name: 'dsh_browser_click'}], restrict() {}, guard() {}}}, agent);
    return handle;
  }}};
  const result = await new NativeAgentDriver(ctx).call({prompt: '验收', identity: {}, target: {}, tools: ['dsh_browser_click'], cwd: '/tmp/project'});
  assert.deepEqual(result.toolCalls, [{name: 'dsh_browser_click', input: {category: 'browser'}, confirmed: true}]);
});
