import test from 'node:test';
import assert from 'node:assert/strict';
import {OrchestratorV2} from '../src/v2/index.js';
import {RunEngine} from '../src/v2/runner.js';
import {compileWorkflow, validateWorkflow} from '../src/v2/schema.js';

function fixture(status = 'running') {
  const run = {
    id: 'run-1', owner: 'owner-1', status, revision: 0, blockedReason: '', messages: [],
    workflow: {nodes: [{id: 'node-1'}]},
    nodes: {'node-1': {state: 'running', items: [
      {id: 'item-1', key: 'one', role: 'work', state: 'pending', dependsOn: []},
      {id: 'item-2', key: 'two', role: 'work', state: 'pending', dependsOn: []},
    ]}},
    events: [], calls: [],
  };
  const service = Object.create(OrchestratorV2.prototype);
  service.findOwned = () => run;
  service.summary = value => ({id: value.id, status: value.status});
  service.record = () => {};
  service.saveRun = () => {};
  return {service, run};
}

function settledRun(run, status = 'completed') {
  Object.assign(run, {
    status, endedAt: `2026-11-09T12:00:00.000Z`, workflowName: '常规任务', goal: '交付功能',
    blockedReason: status === 'failed' ? '调用超时' : status === 'blocked' ? '等待确认' : '',
    workflow: {nodes: [{id: 'report', type: 'stage', title: '最终报告'}, {id: 'check', type: 'stage', title: '验证'}]},
    nodes: {
      report: {state: 'completed', parsed: {summary: '报告摘要', data: {report: '调查报告正文'}}},
      check: {state: status === 'completed' ? 'completed' : status === 'blocked' ? 'blocked' : 'failed'},
    },
    delivery: {ok: status === 'completed', blockers: status === 'completed' ? [] : ['交付检查未通过'],
      coverage: [{goal_item: '需求 A', status: status === 'completed' ? 'passed' : 'blocked'}]},
  });
  return run;
}

test('用户指示按 sourceId 幂等，普通全局消息按工作项分别送达', async () => {
  const {service, run} = fixture();
  run.nodes['node-1'].items[0].state = 'completed';
  const first = await service.postMessage({id: run.id, owner: run.owner, text: '统一要求', sourceId: 'source-1'});
  const duplicate = await service.postMessage({id: run.id, owner: run.owner, text: '不应重复', sourceId: 'source-1'});
  assert.equal(duplicate.duplicate, true);
  assert.equal(run.messages.length, 1);
  assert.equal(service.pendingMessages(run, {nodeId: 'node-1', itemId: 'item-1'}).length, 0);
  assert.equal(service.pendingMessages(run, {nodeId: 'node-1', itemId: 'item-2'}).length, 1);
  assert.equal(run.messages[0].status, 'queued');
  assert.equal(service.pendingMessages(run, {nodeId: 'node-1', itemId: 'item-2'}).length, 1);
  service.markMessagesDelivered(run, [first.message.id], {nodeId: 'node-1', itemId: 'item-2'});
  service.finalizeMessages(run);
  assert.equal(run.messages[0].status, 'delivered');
});

test('回复只能指向等待中的 Agent 问题，并恢复原工作项', async () => {
  const {service, run} = fixture('blocked');
  const item = run.nodes['node-1'].items[0];
  item.state = 'waiting_input';
  run.nodes['node-1'].state = 'waiting';
  const report = service.queueAgentReport(run, {nodeId: 'node-1', itemId: item.id, text: '请确认范围', needsUserInput: true});
  const result = await service.postMessage({id: run.id, owner: run.owner, text: '确认只改接口', replyTo: report.id, resume: false});
  assert.equal(result.message.nodeId, 'node-1');
  assert.equal(result.message.itemId, item.id);
  assert.equal(item.state, 'pending');
  assert.equal(run.nodes['node-1'].state, 'pending');
  assert.equal(run.messages.find(value => value.id === report.id).status, 'answered');
  await assert.rejects(() => service.postMessage({id: run.id, owner: run.owner, text: '改错目标', replyTo: report.id}), /回复目标不存在或已处理/);
});

test('回复已入队但自动恢复失败时返回 resumeError，不要求用户重复回答', async () => {
  const {service, run} = fixture('blocked');
  const item = run.nodes['node-1'].items[0]; item.state = 'waiting_input'; run.nodes['node-1'].state = 'waiting';
  const report = service.queueAgentReport(run, {nodeId: 'node-1', itemId: item.id, text: '请确认', needsUserInput: true});
  service.resume = async () => {throw Object.assign(new Error('原会话不可用'), {code: 'SESSION_MISSING'});};
  const result = await service.postMessage({id: run.id, owner: run.owner, text: '确认', replyTo: report.id, resume: true});
  assert.equal(result.resumed, false);
  assert.equal(result.resumeError.code, 'SESSION_MISSING');
  assert.equal(run.status, 'paused');
  assert.match(run.blockedReason, /回复已入队，继续失败/);
  assert.equal(run.messages.find(value => value.id === report.id).status, 'answered');
});

test('成功自动恢复时直接返回运行摘要，不将摘要再次当成完整运行处理', async () => {
  const {service, run} = fixture('paused');
  service.summary = OrchestratorV2.prototype.summary;
  const item = run.nodes['node-1'].items[0]; item.state = 'waiting_input'; run.nodes['node-1'].state = 'waiting';
  const report = service.queueAgentReport(run, {nodeId:'node-1',itemId:item.id,text:'请确认',needsUserInput:true});
  service.resume = async () => {run.status='running';return {run:service.summary(run)};};
  const result = await service.postMessage({id:run.id,owner:run.owner,text:'继续',replyTo:report.id,resume:true});
  assert.equal(result.resumed,true);assert.equal(result.run.status,'running');assert.equal(result.run.progress.total,1);
});

test('已结束运行拒绝继续入队，避免消息永久 queued', async () => {
  const {service, run} = fixture('completed');
  await assert.rejects(() => service.postMessage({id: run.id, owner: run.owner, text: '继续做'}), /运行已结束/);
});

test('已完成且非活动工作项拒绝指示，避免消息无人消费', async () => {
  const {service, run} = fixture();
  run.nodes['node-1'].state = 'completed';
  run.nodes['node-1'].items[0].state = 'completed';
  await assert.rejects(() => service.postMessage({id: run.id, owner: run.owner, text: '再改一次', nodeId: 'node-1', itemId: 'item-1'}), /目标工作项已结束/);
});

test('活动环节中已完成工作项也拒绝定向消息，避免排除后永久 queued', async () => {
  const {service, run} = fixture();
  run.nodes['node-1'].items[0].state = 'completed';
  await assert.rejects(() => service.postMessage({id: run.id, owner: run.owner, text: '不要重复写入', nodeId: 'node-1', itemId: 'item-1'}), /目标工作项已结束/);
});

test('写工作项续轮校验原 session binding，漂移时保留结果并阻塞送达', async () => {
  const identity = {id: 'writer', model: {backend: 'dsh', provider: 'provider', model: 'model'}, tools: {dsh: []}};
  const v2 = {hub: {resolve: async () => ({backend: 'dsh'}), binding: () => 'new-binding'}};
  const engine = new RunEngine(v2);
  const result = await engine.checkContinuation({id: 'run-1', config: {executionMode: 'protocol'}}, {id: 'node-1'},
    {id: 'item-1', access: 'write', session: {id: 'session-1', binding: 'old-binding'}}, identity);
  assert.equal(result.ok, false);
  assert.match(result.reason, /binding 已变化/);
});

test('旧 terminal 配置下续轮 binding 不包含终端 scope', async () => {
  const identity = {id: 'writer', model: {backend: 'dsh', provider: 'provider', model: 'model'}, tools: {dsh: []}};
  const bindingArgs = [];
  const v2 = {hub: {resolve: async () => ({backend: 'dsh'}), binding: args => {bindingArgs.push(args); return 'stable-binding';}}};
  const engine = new RunEngine(v2);
  const result = await engine.checkContinuation({id: 'run-1', config: {executionMode: 'terminal'}}, {id: 'node-1'},
    {id: 'item-1', access: 'write', session: {id: 'session-1', binding: 'stable-binding'}}, identity);
  assert.equal(result.ok, true);
  assert.equal(bindingArgs.length, 1);
  assert.equal(bindingArgs[0].scope, undefined);
});

test('读工作项续轮同样拒绝缺失原 session，避免冒充恢复上下文', async () => {
  const identity = {id: 'reader', model: {backend: 'dsh', provider: 'provider', model: 'model'}, tools: {dsh: []}};
  const engine = new RunEngine({hub: {resolve: async () => ({backend: 'dsh'}), binding: () => 'reader:read'}});
  const result = await engine.checkContinuation({id: 'run-1', config: {executionMode: 'protocol'}}, {id: 'node-1'},
    {id: 'item-1', access: 'read', session: null}, identity);
  assert.equal(result.ok, false);
  assert.match(result.reason, /缺少可复用的原 Agent 会话/);
});

test('真实调度链路：首轮提问，回复后复用同一工作项会话继续完成', async () => {
  const identity = {id: 'agent-1', name: '执行者', responsibility: '执行测试', prompt: '',
    model: {backend: 'dsh', provider: 'provider', model: 'model', alias: '', reasoningEffort: ''},
    tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}};
  const workflow = validateWorkflow({name: '通道测试', description: '', nodes: [
    {id: 'work', type: 'stage', title: '执行', x: 0, y: 0, identities: [{identityId: identity.id, duties: '完成工作', access: 'write'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 1, maxConcurrency: 1,
      requirements: {input: '', output: '', completion: ''}},
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], edges: [{id: 'edge', from: 'work', to: 'end'}]}, [identity]);
  const run = {id: 'integration-run', owner: 'owner-1', workflow, identities: [identity], goal: '完成工作', cwd: '/tmp',
    status: 'running', nodes: {}, edges: {}, calls: [], events: [], messages: [], executions: 0, revision: 0, blockedReason: '',
    config: {maxConcurrency: 1, identityConcurrency: 1, maxExecutions: 10, taskTimeoutMs: 5000, executionMode: 'protocol'}};
  let calls = 0; let secondPrevious = null;
  const v2 = Object.create(OrchestratorV2.prototype);
  v2.active = null; v2.compile = compileWorkflow; v2.saveRun = () => {}; v2.record = () => {};
  v2.preflight = async () => {}; v2.preflightTools = () => {};
  v2.resolveParent = async () => undefined; v2.findOwned = () => run; v2.summary = value => ({id: value.id, status: value.status});
  v2.hub = {resolve: async () => ({backend: 'dsh', provider: 'provider', model: 'model', display: 'dsh/model'}),
    binding: ({access}) => `agent-1:${access}`,
    invoke: async request => {
      calls++;
      if (calls === 2) secondPrevious = request.previousSession;
      request.onStart?.({sessionId: `session-${calls}`});
      return {text: calls === 1
        ? JSON.stringify({status: 'ok', summary: '需要确认', data: {needsUserInput: true, userQuestion: '请确认范围'}, evidence: 'test'})
        : JSON.stringify({status: 'ok', summary: '已完成', data: {report: '完成报告'}, evidence: 'test'}),
        sessionId: `session-${calls}`, session: {id: `session-${calls}`, binding: 'agent-1:write'}, toolCalls: [], usage: null};
    }};
  v2.engine = new RunEngine(v2);
  const first = v2.launch(run);
  await first;
  assert.equal(run.status, 'paused');
  const question = run.messages.find(message => message.kind === 'report' && message.status === 'waiting_for_user');
  assert(question);
  const reply = await v2.postMessage({id: run.id, owner: run.owner, text: '范围确认', replyTo: question.id, resume: true});
  assert.equal(reply.resumed, true);
  await v2.active.promise;
  assert.equal(run.status, 'completed');
  assert.equal(calls, 2);
  assert.equal(secondPrevious?.id, 'session-1');
  assert.equal(run.nodes.work.items[0].state, 'completed');
});

test('运行中最后一个调用期间到达的主动指示会触发同一工作项续轮', async () => {
  const identity = {id: 'agent-1', name: '执行者', responsibility: '执行测试', prompt: '', model: {backend: 'dsh', provider: 'provider', model: 'model', alias: '', reasoningEffort: ''}, tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}};
  const workflow = validateWorkflow({name: '运行中通道测试', description: '', nodes: [
    {id: 'work', type: 'stage', title: '执行', x: 0, y: 0, identities: [{identityId: identity.id, duties: '完成工作', access: 'read'}], autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 1, maxConcurrency: 1, requirements: {input: '', output: '', completion: ''}},
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0}], edges: [{id: 'edge', from: 'work', to: 'end'}]}, [identity]);
  const run = {id: 'active-message-run', owner: 'owner-1', workflow, identities: [identity], goal: '完成工作', cwd: '/tmp', status: 'running',
    nodes: {work: {state: 'pending', plan: [{key: 'new', identityId: identity.id, duties: '完成工作', access: 'read'}], items: [
      {id: 'old-item', key: 'old', role: 'work', identityId: identity.id, state: 'completed', dependsOn: [], duties: '历史工作', access: 'read', output: '历史完成', parsed: {status: 'ok', summary: '历史完成', data: {}}, error: '', callIds: [], session: null},
      {id: 'new-item', key: 'new', role: 'work', identityId: identity.id, state: 'pending', dependsOn: [], duties: '完成工作', access: 'read', output: '', parsed: null, error: '', callIds: [], session: null},
    ], output: '', parsed: null, error: '', rounds: []}},
    edges: [], calls: [], events: [], messages: [], executions: 0, revision: 0, blockedReason: '', config: {maxConcurrency: 1, identityConcurrency: 1, maxExecutions: 10, taskTimeoutMs: 5000, executionMode: 'protocol'}};
  let release; let started; const startedPromise = new Promise(resolve => {started = resolve;}); let calls = 0; let secondPrompt = '';
  const v2 = Object.create(OrchestratorV2.prototype); v2.active = null; v2.compile = compileWorkflow; v2.saveRun = () => {}; v2.record = () => {}; v2.preflightTools = () => {}; v2.findOwned = () => run; v2.summary = value => ({id: value.id, status: value.status});
  v2.hub = {resolve: async () => ({backend: 'dsh', provider: 'provider', model: 'model', display: 'dsh/model'}), binding: () => 'agent-1:read', invoke: async request => {
    calls++; request.onStart?.({sessionId: `session-${calls}`}); if (calls === 1) {started(); await new Promise(resolve => {release = resolve;});} else secondPrompt = request.prompt;
    return {text: JSON.stringify({status: 'ok', summary: '完成', data: {report: '已处理指示'}, evidence: 'test'}), sessionId: `session-${calls}`, session: {id: `session-${calls}`, binding: 'agent-1:read'}, toolCalls: [], usage: null};
  }};
  v2.engine = new RunEngine(v2); const running = v2.launch(run); await startedPromise;
  const queued = await v2.postMessage({id: run.id, owner: run.owner, text: '最后一步请补充检查', sourceId: 'late-1'});
  assert.equal(queued.message.status, 'queued'); release(); await running;
  assert.equal(run.status, 'completed'); assert.equal(calls, 2); assert.match(secondPrompt, /最后一步请补充检查/); assert.equal(run.messages.find(message => message.sourceId === 'late-1').status, 'delivered');
  assert.deepEqual(run.messages.find(message => message.sourceId === 'late-1').excludedTargets, [{nodeId: 'work', itemId: 'old-item'}]);
});

test('暂停且未请求恢复时，消息明确标记未送达并给出提示，不静默排队', async () => {
  const {service, run} = fixture('paused');
  const result = await service.postMessage({id: run.id, owner: run.owner, text: '继续推进吧'});
  assert.equal(result.resumed, false);
  assert.equal(result.message.status, 'undelivered', '不再停留在 queued');
  assert.match(result.notice, /不会送达/);
  // 明确标记后，调度器不会把它当作待投递消息
  assert.equal(service.pendingMessages(run, {nodeId: 'node-1', itemId: 'item-1'}).length, 0);
});

test('暂停时请求恢复会唤醒运行，消息进入待投递队列', async () => {
  const {service, run} = fixture('paused');
  let resumed = 0;
  service.resume = async () => {resumed++; return {run: {id: run.id, status: 'running'}};};
  const result = await service.postMessage({id: run.id, owner: run.owner, text: '继续推进吧', resume: true});
  assert.equal(resumed, 1, '触发了一次恢复');
  assert.equal(result.resumed, true);
  assert.equal(result.message.status, 'queued', '恢复后消息等待投递');
  assert.equal(service.pendingMessages(run, {nodeId: 'node-1', itemId: 'item-1'}).length, 1);
});

test('结束态消息给出明确的不送达说明，包含结束原因', async () => {
  for (const [status, label] of [['completed', '已完成'], ['failed', '已失败'], ['cancelled', '已取消']]) {
    const {service, run} = fixture(status);
    await assert.rejects(() => service.postMessage({id: run.id, owner: run.owner, text: '继续做'}), new RegExp(`运行已结束（${label}）`));
    assert.equal(run.messages.length, 0, '不留下排队消息');
  }
});

test('运行收口时向 DSH 主进程发出工作流结束事件，异常结束标记需要介入', async () => {
  const {service, run} = fixture();
  const emitted = [];
  service.ctx = {emit: (name, ...args) => emitted.push({name, args})};
  service.record = () => {};
  service.finalizeMessages = () => {};
  service.saveRun = () => {};

  // 完成：workflow/end 与 orchestrator/run-settled 各一条
  service.announceRun({...run, status: 'completed', workflowName: '常规任务', workflowId: 'wf-1', goal: '交付功能',
    workflow: {nodes: [{id: 'a'}, {id: 'b'}]}, nodes: {'node-1': {state: 'completed'}}, executions: 3, endedAt: '2026-11-06T00:00:00.000Z'});
  const end = emitted.find(e => e.name === 'workflow/end');
  assert(end, '必须发出 DSH 官方的 workflow/end 事件');
  assert.equal(end.args[0].runId, run.id);
  assert.equal(end.args[0].sessionId, run.owner);
  assert.equal(end.args[1].stopReason, 'completed');

  const settled = emitted.find(e => e.name === 'orchestrator/run-settled');
  assert(settled, '必须发出补充事件');
  assert.equal(settled.args[0].status, 'completed');
  assert.equal(settled.args[0].needsAttention, false, '正常完成不需要宿主介入');
  assert.deepEqual(settled.args[0].progress, {completed: 1, total: 2});

  // 失败：标记需要介入，并带上原因
  emitted.length = 0;
  service.announceRun({...run, status: 'failed', workflowName: '常规任务', blockedReason: '调用超时',
    workflow: {nodes: [{id: 'a'}]}, nodes: {'node-1': {state: 'failed'}}});
  assert.equal(emitted.find(e => e.name === 'workflow/end').args[1].stopReason, 'error');
  const failed = emitted.find(e => e.name === 'orchestrator/run-settled').args[0];
  assert.equal(failed.needsAttention, true, '失败必须标记需要介入');
  assert.equal(failed.reason, '调用超时');
});

test('宿主监听器抛错不影响运行收口', () => {
  const {service, run} = fixture();
  service.ctx = {emit: () => {throw new Error('宿主监听器炸了');}};
  // 不抛出，说明单条监听器异常被隔离
  assert.doesNotThrow(() => service.announceRun({...run, status: 'failed', blockedReason: 'x'}));
  // 没有 ctx 时同样安全
  service.ctx = undefined;
  assert.doesNotThrow(() => service.announceRun({...run, status: 'completed'}));
});

test('环节结束向 DSH 主进程发出进度事件，异常环节标记需要介入', () => {
  const emitted = [];
  const run = {id: 'run-x', owner: 'owner-x', workflowName: '常规任务', workflow: {nodes: [{id: 'a'}, {id: 'b'}, {id: 'c'}]},
    nodes: {a: {state: 'completed', startedAt: 'T1', endedAt: 'T2'}, b: {state: 'failed', error: '调用超时'}}};
  // compiled 在 execute 阶段才赋值，这里按引擎持有的结构直接挂上。
  const engine = new RunEngine({ctx: {emit: (name, payload) => emitted.push({name, payload})}});
  engine.compiled = {nodes: new Map([['a', {title: '目标梳理', type: 'stage'}], ['b', {title: '实现修复', type: 'stage'}]])};

  engine.announceNode(run, 'a');
  const done = emitted.find(e => e.payload?.nodeId === 'a')?.payload;
  assert(done, '完成环节必须上报');
  assert.equal(done.title, '目标梳理');
  assert.equal(done.state, 'completed');
  assert.equal(done.needsAttention, false);

  engine.announceNode(run, 'b');
  const failed = emitted.find(e => e.payload?.nodeId === 'b')?.payload;
  assert.equal(failed.state, 'failed');
  assert.equal(failed.reason, '调用超时');
  assert.equal(failed.needsAttention, true, '失败环节必须标记需要介入');

  // 未结束或未开始的节点不产生噪声事件
  emitted.length = 0;
  engine.announceNode(run, 'c');
  assert.equal(emitted.length, 0, '未落定的节点不上报');
});

test('完成、失败和阻塞运行通知所属会话，暂停与取消不会发送通知', async () => {
  const {service, run} = fixture();
  const sent = [], records = [];
  const agent = {id: run.owner, followup: message => sent.push(message)};
  service.ctx = {get: name => name === 'agents' ? {get: id => id === run.owner ? agent : undefined} : undefined};
  service.record = (r, type, _m, meta) => records.push({type, meta});

  let expectedSent = 0;
  for (const status of ['completed', 'failed', 'blocked']) {
    const next = settledRun({...run, events: [], messages: []}, status);
    await service.wakeSession(next);
    assert.equal(sent.length, ++expectedSent, `${status} 结束应各排入一条通知`);
    const message = sent.at(-1);
    const text = message.content[0].text;
    assert.equal(message.role, 'user');
    assert.equal(message.source.kind, 'orchestrator');
    assert.equal(message.source.form, 'notice');
    assert.equal(message.source.runId, next.id);
    assert.equal(message.source.owner, next.owner);
    assert.match(text, /报告摘要/);
    assert.match(text, /调查报告正文/);
    assert.match(text, /需求覆盖：[01]\/1 项通过/);
    assert.match(text, status === 'completed' ? /交付核验：通过/ : /交付核验：未通过/);
    if (status === 'failed') assert.match(text, /调用超时/);
    if (status === 'blocked') assert.match(text, /等待确认/);
    assert.equal(next.sessionNotification.state, 'queued');
    assert.equal(next.sessionNotification.messageId, message.id);
  }

  for (const status of ['paused', 'cancelled']) {
    const next = settledRun({...run, events: [], messages: []}, status);
    const count = sent.length;
    await service.wakeSession(next);
    assert.equal(sent.length, count, `${status} 不发送通知`);
  }
});

test('完成通知并发去重，排入会话期间不阻塞运行收口', async () => {
  const {service, run} = fixture();
  settledRun(run, 'completed');
  let release, entered;
  const enteredPromise = new Promise(resolve => {entered = resolve;});
  const sent = [];
  const agent = {id: run.owner, followup: message => {
    sent.push(message); entered();
    return new Promise(resolve => {release = resolve;});
  }};
  service.ctx = {get: name => name === 'agents' ? {get: id => id === run.owner ? agent : undefined} : undefined};
  service.finalizeMessages = () => {};
  service.announceRun = () => {};
  service.active = {id: run.id};

  service.finish(run, {status: 'completed'}, null);
  await enteredPromise;
  assert.equal(run.status, 'completed');
  assert.equal(service.active, null, '会话通知等待时运行已完成收口');
  const duplicate = service.wakeSession(run);
  assert.equal(sent.length, 1, '并发重复调用不重复发送');
  release();
  await duplicate;
  await service.wakeSession(run);
  assert.equal(sent.length, 1, '同一结束状态和时间不重复通知');
  assert.equal(run.sessionNotification.state, 'queued');
});

test('快照已有待处理完成通知时恢复队列状态，不重复投递', async () => {
  const {service, run} = fixture();
  settledRun(run, 'completed');
  const messageId = 'existing-completion-notice';
  run.sessionNotification = {key: `completed:${run.endedAt}`, messageId, state: 'pending'};
  let followups = 0;
  const agent = {id: run.owner, session: {snapshotEvents: () => [{type: 'user/message', data: {
    id: messageId, role: 'user', source: {kind: 'orchestrator', form: 'notice', runId: run.id},
  }}]}, followup: () => {followups++;}};
  service.ctx = {get: name => name === 'agents' ? {get: id => id === run.owner ? agent : undefined} : undefined};

  await service.wakeSession(run);

  assert.equal(followups, 0, '快照中已有同 ID 消息时不得再投递');
  assert.equal(run.sessionNotification.messageId, messageId);
  assert.equal(run.sessionNotification.state, 'queued');
});

test('会话通知失败留下失败回执并记录事件，同一结束状态可重试一次', async () => {
  const {service, run} = fixture();
  settledRun(run, 'failed');
  const records = [], saved = [];
  let calls = 0;
  const agent = {id: run.owner, followup: async () => {if (++calls === 1) throw new Error('会话已关闭');}};
  service.ctx = {get: name => name === 'agents' ? {get: id => id === run.owner ? agent : undefined} : undefined};
  service.record = (r, type, message, meta) => records.push({type, message, meta});
  service.saveRun = value => saved.push(value.sessionNotification?.state);

  await assert.doesNotReject(() => service.wakeSession(run));
  assert.equal(run.status, 'failed', '通知失败不改变运行结果');
  assert.equal(run.sessionNotification.state, 'failed');
  assert.match(run.sessionNotification.error, /会话已关闭/);
  assert(records.some(value => /wake-failed/i.test(value.type)), '通知失败要记录事件');

  await service.wakeSession(run);
  assert.equal(calls, 2, '失败后允许再次尝试');
  assert.equal(run.sessionNotification.state, 'queued');
  await service.wakeSession(run);
  assert.equal(calls, 2, '成功后重复调用不再发送');
  assert(saved.includes('failed') && saved.includes('queued'), '失败与成功回执均写入运行记录');
});

test('优先使用所属会话注册表，关闭会话时回退解析并拒绝身份不匹配', async () => {
  const {service, run} = fixture();
  settledRun(run, 'completed');
  let resolverCalls = 0, sent = 0;
  const agent = {id: run.owner, session: {id: run.owner}, followup: () => {sent++;}};
  service.ctx = {get: name => name === 'agents' ? {get: id => id === run.owner ? agent : undefined}
    : name === 'sessionController' ? {resolveAgent: async () => {resolverCalls++; return {agent};}} : undefined};
  await service.wakeSession(run);
  assert.equal(resolverCalls, 0, '运行时优先使用所属会话注册表');
  assert.equal(sent, 1);

  const closedRun = settledRun({...run, id: 'closed-run', sessionNotification: undefined}, 'completed');
  service.ctx = {get: name => name === 'agents' ? {get: () => undefined}
    : name === 'sessionController' ? {resolveAgent: async owner => {resolverCalls++; return {agent: {...agent, id: owner}};}} : undefined};
  await service.wakeSession(closedRun);
  assert.equal(resolverCalls, 1);
  assert.equal(sent, 2, '注册表无会话时可通过会话控制器恢复');

  const mismatchedRun = settledRun({...run, id: 'mismatched-run', sessionNotification: undefined}, 'completed');
  service.ctx = {get: name => name === 'agents' ? {get: () => undefined}
    : name === 'sessionController' ? {resolveAgent: async () => ({agent: {...agent, id: run.owner, session: {id: 'another-owner'}}})} : undefined};
  await service.wakeSession(mismatchedRun);
  assert.equal(sent, 2, '身份不匹配时不发送通知');
  assert.equal(mismatchedRun.sessionNotification.state, 'failed');

  const wrongAgentRun = settledRun({...run, id: 'wrong-agent-run', sessionNotification: undefined}, 'completed');
  service.ctx = {get: name => name === 'agents' ? {get: () => undefined}
    : name === 'sessionController' ? {resolveAgent: async () => ({agent: {...agent, id: 'another-owner', session: {id: run.owner}}})} : undefined};
  await service.wakeSession(wrongAgentRun);
  assert.equal(sent, 2, 'Agent ID 不匹配时不发送通知');
  assert.equal(wrongAgentRun.sessionNotification.state, 'failed');
});
