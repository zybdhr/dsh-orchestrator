import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyFailure, classifyOutcome, FAILURE_KINDS, FAILURE_LABELS} from '../src/v2/failure-policy.js';
import {compileWorkflow, validateWorkflow} from '../src/v2/schema.js';
import {RunEngine} from '../src/v2/runner.js';

const kind = (message, code) => classifyFailure(Object.assign(new Error(message), code ? {code} : {})).kind;

test('失败分类覆盖取消、授权、卡死、超时、连接、会话恢复、清理、预算与上下文', () => {
  // 用户取消/暂停：任何形态都不自动重试。
  assert.equal(classifyFailure(new Error('已取消'), {aborted: false, access: 'write'}).kind, FAILURE_KINDS.cancelled);
  assert.equal(kind('用户取消'), FAILURE_KINDS.cancelled);
  assert.equal(kind('用户暂停'), FAILURE_KINDS.cancelled);
  assert.equal(kind('宿主关闭'), FAILURE_KINDS.cancelled);
  assert.equal(classifyFailure(Object.assign(new Error('x'), {code: 'ABORT_ERR'})).kind, FAILURE_KINDS.cancelled);
  assert.equal(classifyFailure(Object.assign(new DOMException('aborted', 'AbortError'))).kind, FAILURE_KINDS.cancelled);
  assert.equal(classifyFailure(new Error('调用超时'), {aborted: true}).kind, FAILURE_KINDS.cancelled, '信号中止优先于其他分类');
  assert.equal(classifyFailure(new Error('已取消')).retryable, false);

  // 授权等待：交给人工，不自动重试。
  assert.equal(kind('等待 bash 工具执行授权', 'ORCHESTRATOR_APPROVAL_REQUIRED'), FAILURE_KINDS.authorization);
  assert.equal(classifyFailure(Object.assign(new Error('等待授权'), {code: 'ORCHESTRATOR_APPROVAL_REQUIRED'})).retryable, false);

  // 卡死：原会话自动重试一次。
  const stalled = classifyFailure(Object.assign(new Error('调用无响应（300 秒没有进展）'), {code: 'DSHO_STALLED'}));
  assert.equal(stalled.kind, FAILURE_KINDS.stalled);
  assert.equal(stalled.retryable, true);
  assert.equal(stalled.maxAutoRetries, 1);
  assert.equal(stalled.newSession, false, '卡死重试沿用原会话');

  // 超时：不自动重试（授权等待超时有专门恢复检查点）。
  assert.equal(kind('调用超时'), FAILURE_KINDS.timeout);
  assert.equal(kind('调用超时（600000ms）'), FAILURE_KINDS.timeout);
  assert.equal(classifyFailure(new Error('调用超时')).retryable, false);

  // 连接失败：短暂间隔后自动重试一次。
  for (const message of ['提供方未注册：codex', 'codex 后端尚未启用',
    '当前宿主未提供子 Agent activation，原生协议不可用',
    '当前 DSH 未提供原生 Agent 工厂', 'CLI 后端未启用']) {
    assert.equal(kind(message), FAILURE_KINDS.connection, message);
  }
  const connection = classifyFailure(new Error('提供方未注册：codex'));
  assert.equal(connection.retryable, true);
  assert.equal(connection.maxAutoRetries, 1);
  assert(connection.retryDelayMs > 0, '连接失败重试前应有间隔');

  // 会话恢复失败：只读项换新会话重试一次；写入项不自动重试。
  const resumeMessage = '会话身份或归属不匹配，拒绝恢复';
  assert.equal(kind(resumeMessage), FAILURE_KINDS.sessionResume);
  const readResume = classifyFailure(new Error(resumeMessage), {access: 'read'});
  assert.equal(readResume.retryable, true);
  assert.equal(readResume.newSession, true, '只读项允许换新会话');
  const writeResume = classifyFailure(new Error(resumeMessage), {access: 'write'});
  assert.equal(writeResume.retryable, false, '写入项不自动换新会话，避免丢失上下文重复修改');

  // 资源释放失败、预算耗尽、上下文超限、未知错误：全部保守不重试。
  assert.equal(kind('子 Agent 资源未能释放', 'ORCHESTRATOR_CLEANUP_FAILED'), FAILURE_KINDS.cleanup);
  assert.equal(kind('Agent 调用次数达到上限 40'), FAILURE_KINDS.budget);
  assert.equal(kind('contextWindowExceeded', 'ORCHESTRATOR_CONTEXT_LIMIT'), FAILURE_KINDS.context);
  assert.equal(kind('原生 Agent 结果超过 1 MiB', 'ORCHESTRATOR_OUTPUT_TOO_LARGE'), FAILURE_KINDS.context);
  assert.equal(kind('某种没见过的错误'), FAILURE_KINDS.unknown);
  assert.equal(classifyFailure(Object.assign(new Error('释放失败'), {code: 'ORCHESTRATOR_CLEANUP_FAILED'})).retryable, false);
  assert.equal(classifyFailure(new Error('Agent 调用次数达到上限 40')).retryable, false);
  assert.equal(classifyFailure(new Error('随便')).retryable, false);

  // 结果层面分类：业务阻塞与格式错误分开，都不进自动重试。
  assert.equal(classifyOutcome({status: 'blocked'}), FAILURE_KINDS.business);
  assert.equal(classifyOutcome({status: 'ok', structured: false}), FAILURE_KINDS.format);
  // 每个分类都有中文标签。
  for (const value of Object.values(FAILURE_KINDS)) assert(FAILURE_LABELS[value], value);
});

// —— 引擎级自动重试行为 ——

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const identity = (id, name) => ({id, name, responsibility: `${name}职责`, prompt: '',
  model: {backend: 'dsh', provider: 'provider-a', model: 'model-a', alias: '', reasoningEffort: ''},
  tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}});
const identities = () => [identity('i1', '开发'), identity('i2', '审核')];
const stage = (id, title, binding, patch = {}) => ({id, type: 'stage', title, x: 0, y: 0,
  identities: binding ? [{identityId: binding.id, duties: binding.duties ?? '完成本环节工作', access: binding.access ?? 'read'}] : [],
  autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
  requirements: {input: '', output: '', completion: ''}, ...patch});
const workflow = (nodes, edges) => validateWorkflow({name: '测试流程', description: '测试', nodes, edges}, identities());
const makeRun = (flow, patch = {}) => ({id: 'run-1', workflow: flow, identities: identities(), goal: '交付测试目标', cwd: '/tmp',
  status: 'running', nodes: {}, edges: {}, calls: [], events: [], executions: 0, blockedReason: '',
  config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 100, taskTimeoutMs: 10000, executionMode: 'protocol'},
  ...patch});
const ok = (data = {}, summary = '完成') => ({status: 'ok', summary, data, evidence: 'test'});

function makeService(script) {
  const requests = [];
  let sessions = 0;
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      requests.push(request);
      const id = `sess-${++sessions}`;
      request.onStart?.({sessionId: id});
      const output = await script(request, requests.length);
      return {text: typeof output === 'string' ? output : JSON.stringify(output),
        sessionId: id, session: {id, binding: request.binding}, toolCalls: [], usage: null};
    },
  };
  const service = {compile: compileWorkflow, saveRun() {},
    record(run, type, message, extra) {run.events.push({type, message, ...extra});},
    preflightTools() {}, hub};
  return {service, requests};
}

const execute = async (run, service) => new RunEngine(service, {sleep: async () => {}}).execute(run, {signal: new AbortController().signal});

test('连接失败自动重试一次，成功后留痕并标记失败分类', async () => {
  const {service, requests} = makeService((request, index) => {
    if (index === 1) throw new Error('提供方未注册：codex');
    return ok({done: true});
  });
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert.equal(requests.length, 2);
  const item = run.nodes.work.items[0];
  assert.equal(item.failure.kind, 'connection');
  assert.equal(item.failure.autoRetried, true);
  assert.deepEqual(item.autoRetries, {connection: 1});
  assert(run.events.some(event => event.type === 'auto-retry' && event.kind === 'connection'), '自动重试要留痕');
  assert.match(requests[1].prompt, /上一次尝试被中断/, '重试提示要说明前一次被中止');
});

test('连接失败持续时按重试上限收口为失败，不无限重试', async () => {
  const {service, requests} = makeService(() => {throw new Error('提供方未注册：codex');});
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  const result = await execute(run, service);
  assert.equal(result.status, 'failed');
  assert.equal(requests.length, 2, '首次 + 一次自动重试');
  const item = run.nodes.work.items[0];
  assert.equal(item.state, 'failed');
  assert.match(item.error, /重试后仍失败/);
  assert.equal(item.failure.kind, 'connection');
  assert.equal(item.failure.autoRetried, true);
});

test('未分类失败与超时不自动重试，工作项直接失败并记录分类', async () => {
  for (const error of [new Error('某种没见过的错误'), new Error('调用超时（600000ms）')]) {
    const {service, requests} = makeService(() => {throw error;});
    const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
    const run = makeRun(flow);
    const result = await execute(run, service);
    assert.equal(result.status, 'failed');
    assert.equal(requests.length, 1, '不允许自动重试');
    const item = run.nodes.work.items[0];
    assert.equal(item.failure.kind, error.message.startsWith('调用超时') ? 'timeout' : 'unknown');
    assert.equal(item.failure.autoRetried, false);
    assert.match(item.error, /^\[(调用超时|未分类失败)\]/, '失败原因带分类标签');
  }
});

test('会话恢复失败：只读项换新会话重试，写入项不自动重试', async () => {
  // 只读项：第一次调用建立会话后抛出恢复失败；重试必须放弃原会话（previousSession 为空）。
  const read = makeService((request, index) => {
    if (index === 1) {
      request.onEvent?.({type: 'session', session: {id: 'sess-a', binding: request.binding, provider: 'codex'}});
      throw new Error('会话身份或归属不匹配，拒绝恢复');
    }
    return ok({done: true});
  });
  const readFlow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const readRun = makeRun(readFlow);
  assert.equal((await execute(readRun, read.service)).status, 'completed');
  assert.equal(read.requests.length, 2);
  assert.equal(read.requests[1].previousSession, null, '只读重试使用新会话');
  assert.equal(readRun.nodes.work.items[0].failure.kind, 'session_resume');

  // 写入项：恢复失败不自动重试，避免新会话丢失上下文重复业务操作。
  const write = makeService((request, index) => {
    if (index === 1) {
      request.onEvent?.({type: 'session', session: {id: 'sess-b', binding: request.binding, provider: 'codex'}});
      throw new Error('会话身份或归属不匹配，拒绝恢复');
    }
    return ok({done: true});
  });
  const writeFlow = workflow([stage('work', '写入执行', {id: 'i1', access: 'write'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const writeRun = makeRun(writeFlow);
  assert.equal((await execute(writeRun, write.service)).status, 'failed');
  assert.equal(write.requests.length, 1, '写入项不自动重试');
  const item = writeRun.nodes.work.items[0];
  assert.equal(item.failure.kind, 'session_resume');
  assert.match(item.failure.reason, /显式恢复/);
});

test('连接失败重试沿用原会话；写入项已有工具痕迹时重试提示要求先核对现状', async () => {
  const {service, requests} = makeService((request, index) => {
    if (index === 1) {
      request.onEvent?.({type: 'session', session: {id: 'sess-keep', binding: request.binding, provider: 'codex'}});
      request.onEvent?.({type: 'native', event: {type: 'tool', tool: {name: 'write_file', input: {}, confirmed: true}}});
      throw new Error('提供方未注册：codex');
    }
    return ok({done: true});
  });
  const flow = workflow([stage('work', '写入执行', {id: 'i1', access: 'write'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  assert.equal((await execute(run, service)).status, 'completed');
  assert.equal(requests[1].previousSession?.id, 'sess-keep', '连接失败重试沿用原会话');
  assert.match(requests[1].prompt, /核对当前文件状态/, '写入重试必须先核对已有修改');
  assert.match(requests[1].prompt, /不要重复已完成的修改/);
});

test('用户取消后不再发起任何自动重试', async () => {
  const controller = new AbortController();
  let invokes = 0;
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      invokes += 1;
      // 第一次调用期间用户取消：无论抛出什么错误，都不得触发自动重试。
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        request.signal.addEventListener('abort', () => {clearTimeout(timer); reject(request.signal.reason ?? new Error('已取消'));}, {once: true});
      });
      controller.abort(new Error('用户取消'));
      throw Object.assign(new Error('调用无响应'), {code: 'DSHO_STALLED'});
    },
  };
  const service = {compile: compileWorkflow, saveRun() {}, record() {}, preflightTools() {}, hub};
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  const pending = new RunEngine(service, {sleep: async () => {}}).execute(run, {signal: controller.signal});
  await delay(10);
  controller.abort(new Error('用户取消'));
  const result = await pending;
  assert.equal(result.status, 'interrupted');
  assert.equal(invokes, 1, '取消后不得重试');
  assert.equal(run.nodes.work.items[0].state, 'interrupted');
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {resolve = res; reject = rej;});
  return {promise, resolve, reject};
}

async function waitUntil(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('等待异步条件超时');
    await delay(2);
  }
}

function oneWriteStageRun() {
  const flow = workflow([stage('work', '写入执行', {id: 'i1', access: 'write'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  run.config.stallTimeoutMs = 15;
  return run;
}

test('卡死中止后等待旧写调用结束再重试，写调用不会重叠', async () => {
  const requests = [];
  const lifecycle = [];
  let activeWrites = 0, maxActiveWrites = 0;
  let releaseOldCall;
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    invoke(request) {
      requests.push(request);
      activeWrites += 1;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      request.onStart?.({sessionId: requests.length === 1 ? 'sess-old' : 'sess-new'});
      if (requests.length === 1) {
        const pending = new Promise(resolve => {releaseOldCall = resolve;});
        return pending.finally(() => {activeWrites -= 1; lifecycle.push('old-call-cleanup-complete');});
      }
      activeWrites -= 1;
      lifecycle.push('retry-started');
      return Promise.resolve({text: JSON.stringify(ok({done: true})), sessionId: 'sess-new',
        session: {id: 'sess-new', binding: request.binding, executionMode: 'protocol'}, toolCalls: []});
    },
  };
  const service = {compile: compileWorkflow, saveRun() {}, record() {}, preflightTools() {}, hub};
  const run = oneWriteStageRun();
  const engine = new RunEngine(service, {sleep: async () => {}, cleanupTimeoutMs: 200});
  const execution = engine.execute(run, {signal: new AbortController().signal});
  await waitUntil(() => requests[0]?.signal?.aborted);
  await delay(10);
  assert.equal(requests.length, 1, '旧调用尚未结束时不得启动重试');
  assert.equal(activeWrites, 1, '旧写调用仍处于活动状态');

  releaseOldCall({text: JSON.stringify(ok({late: true})), sessionId: 'sess-old',
    session: {id: 'sess-old', binding: requests[0].binding, executionMode: 'protocol'}, toolCalls: []});
  const result = await execution;
  assert.equal(result.status, 'completed');
  assert.equal(requests.length, 2, '旧调用结束后执行一次重试');
  assert.equal(requests[1].previousSession?.id, 'sess-old', '首轮 onStart 会话 ID 用于同 binding 下的重试');
  assert.equal(maxActiveWrites, 1, '两次写调用没有并行运行');
  assert.deepEqual(lifecycle, ['old-call-cleanup-complete', 'retry-started'], '重试在旧调用清理完成后启动');
});

test('卡死调用的清理失败保留错误码且不自动重试', async () => {
  const cleanup = deferred();
  const requests = [];
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      requests.push(request);
      request.onStart?.({sessionId: 'sess-cleanup'});
      try {
        await cleanup.promise;
        throw Object.assign(new Error('子 Agent 资源未能释放'), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
      } finally {
        requests[0].cleanupComplete = true;
      }
    },
  };
  const service = {compile: compileWorkflow, saveRun() {}, record() {}, preflightTools() {}, hub};
  const run = oneWriteStageRun();
  const engine = new RunEngine(service, {sleep: async () => {}, cleanupTimeoutMs: 200});
  const execution = engine.execute(run, {signal: new AbortController().signal});
  await waitUntil(() => requests[0]?.signal?.aborted);
  await delay(10);
  cleanup.resolve();

  const result = await execution;
  assert.equal(result.status, 'failed');
  assert.equal(requests.length, 1, '清理失败的原调用不得重试');
  assert.equal(requests[0].cleanupComplete, true);
  assert.equal(run.calls[0].errorCode, 'ORCHESTRATOR_CLEANUP_FAILED');
  assert.equal(run.executions, 1, '调度器没有创建重试调用');
  await assert.rejects(engine.execute(run, {signal: new AbortController().signal}),
    error => error?.code === 'ORCHESTRATOR_CLEANUP_FAILED', '原调用清理失败后该引擎禁止再次执行');
});

test('清理超时结束调度并在旧调用结束前拒绝再次 execute', async () => {
  const cleanup = deferred();
  const requests = [];
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      requests.push(request);
      request.onStart?.({sessionId: 'sess-hung'});
      if (requests.length > 1) {
        return {text: JSON.stringify(ok({done: true})), sessionId: 'sess-recovered',
          session: {id: 'sess-recovered', binding: request.binding, executionMode: 'protocol'}, toolCalls: []};
      }
      await cleanup.promise;
      return {text: JSON.stringify(ok({late: true})), sessionId: 'sess-hung',
        session: {id: 'sess-hung', binding: request.binding, executionMode: 'protocol'}, toolCalls: []};
    },
  };
  const service = {compile: compileWorkflow, saveRun() {}, record() {}, preflightTools() {}, hub};
  const run = oneWriteStageRun();
  const engine = new RunEngine(service, {sleep: async () => {}, cleanupTimeoutMs: 20});
  const signal = new AbortController().signal;
  const result = await engine.execute(run, {signal});
  assert.notEqual(result.status, 'completed', '永久未完成的清理必须在配置的超时后结束调度');
  assert.equal(requests.length, 1, '清理超时后不再自动重试');
  assert.equal(requests[0].signal.aborted, true);
  await assert.rejects(engine.execute(run, {signal}), error => error?.code === 'ORCHESTRATOR_CLEANUP_FAILED',
    '旧调用仍未结束时拒绝恢复工作流');

  cleanup.resolve();
  await waitUntil(() => engine.pendingCleanup.size === 0);
  const resumed = await engine.execute(run, {signal: new AbortController().signal, confirmInterrupted: true});
  assert.equal(resumed.status, 'completed', '旧调用结束后允许明确恢复工作流');
  assert.equal(requests.length, 2, '恢复时只启动新的工作流调用');
});
