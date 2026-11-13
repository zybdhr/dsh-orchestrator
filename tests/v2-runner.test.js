import test from 'node:test';
import assert from 'node:assert/strict';
import {compileWorkflow, validateWorkflow, fullstackWorkflow, fullstackIdentities} from '../src/v2/schema.js';
import {RunEngine} from '../src/v2/runner.js';
import {OrchestratorV2} from '../src/v2/index.js';
import {V2Store} from '../src/v2/store.js';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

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

function makeRun(workflow, patch = {}) {
  return {id: 'run-1', workflow, identities: identities(), goal: '交付测试目标', cwd: '/tmp',
    status: 'running', nodes: {}, edges: {}, calls: [], events: [], executions: 0, blockedReason: '',
    config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 100, taskTimeoutMs: 10000, executionMode: 'protocol'},
    ...patch};
}

function makeHub(script) {
  const stats = {active: 0, max: 0, calls: [], sessions: 0};
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity, access}) {return `${identity.id}:${access}`;},
    async invoke(request) {
      const title = /环节：([^\n（]+)/.exec(request.prompt)?.[1]?.trim() ?? '';
      const round = Number(/循环第 (\d+) 轮/.exec(request.prompt)?.[1] ?? 0);
      const call = {title, round, access: request.access, scope: request.scope};
      stats.calls.push(call);
      stats.active += 1;
      stats.max = Math.max(stats.max, stats.active);
      stats.sessions += 1;
      const id = `sess-${stats.sessions}`;
      request.onStart?.({sessionId: id});
      try {
        const output = await script({title, round, access: request.access, prompt: request.prompt, signal: request.signal, stats});
        return {text: typeof output === 'string' ? output : JSON.stringify(output),
          sessionId: id, session: {id, binding: request.binding}, toolCalls: [], usage: null};
      } finally {stats.active -= 1;}
    },
  };
  return {hub, stats};
}

const service = hub => ({compile: compileWorkflow, saveRun() {},
  record(run, type, message, extra) {run.events.push({type, message, ...extra});},
  preflightTools() {}, hub});

const execute = async (run, service, {signal = new AbortController().signal, confirmInterrupted = false} = {}) =>
  new RunEngine(service).execute(run, {signal, confirmInterrupted});

const ok = (data = {}, summary = '完成') => ({status: 'ok', summary, data, evidence: 'test'});

test('同一动态阶段按协调输出展开 2 或 8 项，独立会话并遵守并发上限', async () => {
  for (const count of [2, 8]) {
    const {hub, stats} = makeHub(async ({prompt}) => {
      if (prompt.includes('# 可用身份')) {
        assert(prompt.includes('"data":{"items"')); assert(prompt.includes('拆分清单证据'));
        return ok({items: Array.from({length: count}, (_, i) => ({identityId: 'i1', duties: `处理工作项 ${i}`, access: 'read'}))});
      }
      if (prompt.includes('环节：拆分')) return ok({checklist: '拆分清单证据'});
      await delay(5); return ok({verified: true});
    });
    const flow = workflow([stage('plan', '拆分', {id: 'i2'}), stage('work', '开发', null,
      {autoSplit: true, coordinatorIdentityId: 'i2', maxItems: 12, maxConcurrency: 3}), {id: 'end', type: 'end', title: '结束'}],
      [{id: 'e1', from: 'plan', to: 'work'}, {id: 'e2', from: 'work', to: 'end'}]);
    const run = makeRun(flow); run.config.maxConcurrency = 3; run.config.identityConcurrency = 3;
    assert.equal((await execute(run, service(hub))).status, 'completed'); assert.equal(run.nodes.work.items.length, count);
    assert(run.nodes.work.items.every(item => item.state === 'completed'));
    assert.equal(new Set(run.nodes.work.items.map(item => item.session.id)).size, count);
    assert(stats.max <= 3); assert(stats.max >= 2);
  }
});

test('可选汇总身份保存独立调用记录且不因缺少 callIds 失败', async () => {
  const {hub} = makeHub(async () => ok({approved: true}));
  const flow = workflow([stage('work', '开发', {id: 'i1'}, {summaryIdentityId: 'i2'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e1', from: 'work', to: 'end'}]);
  const run = makeRun(flow); assert.equal((await execute(run, service(hub))).status, 'completed');
  assert(run.calls.some(call => call.role === 'summary'));
  assert(run.nodes.work.items.some(item => item.role === 'summary' && item.callIds.length === 1 && item.session));
});

test('汇合把各路成果传递给下游验收，而非只返回完成标记', async () => {
  let checked = false;
  const {hub} = makeHub(async ({title, prompt}) => {
    if (title === '验收') {
      assert(prompt.includes('A组真实证据')); assert(prompt.includes('B组真实证据'));
      checked = true; return ok({approved: true});
    }
    return ok({artifact: title === '执行 A' ? 'A组真实证据' : 'B组真实证据'});
  });
  const flow = workflow([stage('a', '执行 A', {id: 'i1'}), stage('b', '执行 B', {id: 'i1'}),
    {id: 'join', type: 'join', title: '汇合', x: 0, y: 0}, stage('accept', '验收', {id: 'i2'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0}], [
    {id: 'e1', from: 'a', to: 'join'}, {id: 'e2', from: 'b', to: 'join'},
    {id: 'e3', from: 'join', to: 'accept'}, {id: 'e4', from: 'accept', to: 'end'}]);
  const run = makeRun(flow);
  assert.equal((await execute(run, service(hub))).status, 'completed');
  assert(checked); assert.equal(run.nodes.join.parsed.data.inputs.length, 2);
});

test('条件分支跳过未选中路径，汇合等待实际选中路径后继续', async () => {
  const {hub, stats} = makeHub(() => ok({approved: true}, '审核通过'));
  const flow = workflow([
    stage('analyze', '需求分析', {id: 'i1'}),
    {id: 'check', type: 'condition', title: '审核结果', x: 0, y: 0, sourceId: 'analyze',
      branches: [
        {id: 'pass', label: '通过', path: 'data.approved', op: 'eq', value: true},
        {id: 'fail', label: '返工', path: 'data.approved', op: 'eq', value: false},
        {id: 'default', label: '默认', path: '', op: 'eq', value: ''},
      ], defaultBranchId: 'default'},
    stage('rework', '返工处理', {id: 'i1'}),
    {id: 'join', type: 'join', title: '汇合', x: 0, y: 0},
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'analyze', to: 'check'},
    {id: 'e2', from: 'check', to: 'join', branchId: 'pass'},
    {id: 'e3', from: 'check', to: 'rework', branchId: 'fail'},
    {id: 'e4', from: 'check', to: 'rework', branchId: 'default'},
    {id: 'e5', from: 'rework', to: 'join'},
    {id: 'e6', from: 'join', to: 'end'},
  ]);
  const run = makeRun(flow);
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'completed');
  assert.equal(run.nodes.rework.state, 'skipped');
  assert.equal(run.nodes.join.state, 'completed');
  assert.equal(run.nodes.end.state, 'completed');
  assert.equal(stats.calls.length, 1);
});

test('条件字段缺失时阻塞，不猜测通过', async () => {
  const {hub} = makeHub(() => '这不是 JSON');
  const flow = workflow([
    stage('analyze', '需求分析', {id: 'i1'}),
    {id: 'check', type: 'condition', title: '审核结果', x: 0, y: 0, sourceId: 'analyze',
      branches: [
        {id: 'pass', label: '通过', path: 'data.approved', op: 'eq', value: true},
        {id: 'default', label: '默认', path: '', op: 'eq', value: ''},
      ], defaultBranchId: 'default'},
    stage('done', '继续开发', {id: 'i1'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'analyze', to: 'check'},
    {id: 'e2', from: 'check', to: 'done', branchId: 'pass'},
    {id: 'e3', from: 'check', to: 'end', branchId: 'default'},
    {id: 'e4', from: 'done', to: 'end'},
  ]);
  const run = makeRun(flow);
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'blocked');
  assert.match(run.blockedReason, /条件字段不存在/);
  assert.equal(run.nodes.check.state, 'blocked');
  assert.equal(run.nodes.done.state, 'skipped');
});

test('循环返工在审核通过后退出，保留每轮快照', async () => {
  const rounds = new Map();
  const {hub, stats} = makeHub(({title, round}) => {
    if (title === '审核') {
      rounds.set(title, round);
      return ok({approved: round >= 2}, round >= 2 ? '审核通过' : '需要返工');
    }
    return ok({ready: true}, '开发完成');
  });
  const flow = workflow([
    {id: 'loop', type: 'loop', title: '返工循环', x: 0, y: 0,
      bodyEntryId: 'develop', exitSourceId: 'review', exitPath: 'data.approved', exitOp: 'eq',
      exitValue: true, maxIterations: 3},
    stage('develop', '开发实现', {id: 'i1'}),
    stage('review', '审核', {id: 'i2'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'loop', to: 'develop'},
    {id: 'e2', from: 'develop', to: 'review'},
    {id: 'e3', from: 'review', to: 'loop'},
    {id: 'e4', from: 'loop', to: 'end'},
  ]);
  const run = makeRun(flow);
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'completed');
  assert.equal(rounds.get('审核'), 2);
  assert.equal(run.nodes.loop.rounds.length, 2);
  assert.equal(stats.calls.filter(call => call.title === '开发实现').length, 2);
  assert.equal(run.nodes.end.state, 'completed');
});

test('循环次数耗尽进入阻塞状态', async () => {
  const {hub} = makeHub(({title}) => title === '审核' ? ok({approved: false}, '仍未通过') : ok({ready: true}));
  const flow = workflow([
    {id: 'loop', type: 'loop', title: '返工循环', x: 0, y: 0,
      bodyEntryId: 'develop', exitSourceId: 'review', exitPath: 'data.approved', exitOp: 'eq',
      exitValue: true, maxIterations: 2},
    stage('develop', '开发实现', {id: 'i1'}),
    stage('review', '审核', {id: 'i2'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'loop', to: 'develop'},
    {id: 'e2', from: 'develop', to: 'review'},
    {id: 'e3', from: 'review', to: 'loop'},
    {id: 'e4', from: 'loop', to: 'end'},
  ]);
  const run = makeRun(flow);
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'blocked');
  assert.match(run.blockedReason, /循环次数耗尽/);
  assert.equal(run.nodes.end.state, 'skipped');
});

test('读取工作项按并发上限并行且同身份会话独立', async () => {
  const {hub, stats} = makeHub(async () => {await delay(20); return ok({done: true});});
  const flow = workflow([
    stage('parallel', '并行实现', null, {maxConcurrency: 2,
      identities: [{identityId: 'i1', duties: '模块 A', access: 'read'}, {identityId: 'i2', duties: '模块 B', access: 'read'}]}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [{id: 'e1', from: 'parallel', to: 'end'}]);
  const run = makeRun(flow, {config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 100, taskTimeoutMs: 10000, executionMode: 'protocol'}});
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'completed');
  assert.equal(stats.max, 2);
  const items = run.nodes.parallel.items;
  assert.equal(items.length, 2);
  assert.notEqual(items[0].session.id, items[1].session.id);
  assert.equal(items.filter(item => item.state === 'completed').length, 2);
});

test('写入工作项独占项目，读写不并发', async () => {
  const {hub, stats} = makeHub(async ({access}) => {await delay(20); return ok({access});});
  const flow = workflow([
    stage('parallel', '并行修改', null, {maxConcurrency: 2,
      identities: [{identityId: 'i1', duties: '修改 A', access: 'write'}, {identityId: 'i2', duties: '修改 B', access: 'write'}]}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [{id: 'e1', from: 'parallel', to: 'end'}]);
  const run = makeRun(flow, {config: {maxConcurrency: 2, identityConcurrency: 2, maxExecutions: 100, taskTimeoutMs: 10000, executionMode: 'protocol'}});
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'completed');
  assert.equal(stats.max, 1);
  assert.equal(run.nodes.parallel.items.every(item => item.access === 'write'), true);
});

test('同身份并发上限限制同时运行的工作项', async () => {
  const {hub, stats} = makeHub(async () => {await delay(20); return ok({});});
  const flow = workflow([
    stage('a', '任务 A', {id: 'i1'}),
    stage('b', '任务 B', {id: 'i1'}),
    {id: 'join', type: 'join', title: '汇合', x: 0, y: 0},
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'a', to: 'join'},
    {id: 'e2', from: 'b', to: 'join'},
    {id: 'e3', from: 'join', to: 'end'},
  ]);
  const run = makeRun(flow);
  const verdict = await execute(run, service(hub));
  assert.equal(verdict.status, 'completed');
  assert.equal(stats.max, 1);
});

test('暂停后恢复不重跑已完成工作项，中断写入需显式确认', async () => {
  let slow = true;
  const {hub, stats} = makeHub(async ({title, signal}) => {
    if (title === '慢环节' && slow) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        signal.addEventListener('abort', () => {clearTimeout(timer); reject(Object.assign(new Error('已取消'), {name: 'AbortError'}));}, {once: true});
      });
    }
    return ok({done: true}, `${title}完成`);
  });
  const flow = workflow([
    stage('fast', '快环节', {id: 'i1'}),
    stage('slow', '慢环节', {id: 'i2', access: 'write'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'fast', to: 'slow'},
    {id: 'e2', from: 'slow', to: 'end'},
  ]);
  const run = makeRun(flow);
  const serviceLayer = service(hub);
  const controller = new AbortController();
  const first = execute(run, serviceLayer, {signal: controller.signal});
  while (!stats.calls.some(call => call.title === '慢环节')) await delay(5);
  controller.abort();
  const interrupted = await first;
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(run.nodes.fast.state, 'completed');
  assert.equal(run.nodes.slow.state, 'interrupted');
  const fastCalls = stats.calls.filter(call => call.title === '快环节').length;
  assert.equal(fastCalls, 1);

  await assert.rejects(() => execute(run, serviceLayer, {signal: new AbortController().signal}),
    error => error.code === 'DSHO_INTERRUPTED_WRITE');

  slow = false;
  const resumed = await execute(run, serviceLayer, {signal: new AbortController().signal, confirmInterrupted: true});
  assert.equal(resumed.status, 'completed');
  assert.equal(stats.calls.filter(call => call.title === '快环节').length, 1);
  assert.equal(run.nodes.fast.state, 'completed');
  assert.equal(run.nodes.slow.state, 'completed');
  assert.equal(run.nodes.end.state, 'completed');
});

test('需要用户确认的环节持久化等待状态，不激活下游，也不伪造完成', async () => {
  const flow = workflow([stage('plan', '需求分析', {id: 'i1'}, {requireConfirmation: true}), stage('dev', '开发', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'a', from: 'plan', to: 'dev'}, {id: 'b', from: 'dev', to: 'end'}]);
  const {hub, stats} = makeHub(async () => ok({scope: '建议范围'}));
  const run = makeRun(flow), result = await execute(run, service(hub));
  assert.equal(result.status, 'interrupted'); assert.match(result.reason, /确认/);
  assert.equal(run.nodes.plan.state, 'waiting'); assert.equal(run.nodes.plan.confirmation.status, 'pending');
  assert.equal(run.edges.a.status, 'pending'); assert.equal(run.nodes.dev.state, 'pending');
  assert.deepEqual(stats.calls.map(call => call.title), ['需求分析']);
  assert(run.nodes.plan.output.includes('建议范围'));
});

test('退回意见及原成果进入当前 Agent 的新提示词，修订后重新等待确认', async () => {
  const flow = workflow([stage('plan', '需求分析', {id: 'i1'}, {requireConfirmation: true}), {id: 'end', type: 'end', title: '结束'}], [{id: 'edge', from: 'plan', to: 'end'}]);
  const {hub} = makeHub(async ({prompt}) => {assert.match(prompt, /用户退回意见/); assert.match(prompt, /仅修改后端/); assert.match(prompt, /旧的分析结果/); return ok();});
  const run = makeRun(flow, {nodes: {plan: {state: 'pending', items: [], plan: null, output: '', parsed: null,
    confirmation: {status: 'revision', feedback: '仅修改后端', previousOutput: '旧的分析结果'}}}});
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'interrupted'); assert.equal(run.nodes.plan.confirmation.status, 'pending');
});

test('全栈模拟运行经两次确认后执行开发，验收失败返工，重载后保留等待状态且拒绝越权重复确认', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-confirmation-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const roles = fullstackIdentities(identities());
  let acceptance = 0;
  const {hub, stats} = makeHub(async ({title, prompt}) => {
    if (title.includes('PRD')) assert.match(prompt, /仅修复已有功能/);
    if (title === '后端实现' || title === '前端实现') assert.match(prompt, /确认后的 PRD/);
    if (title === '真实浏览器验收') return ok({approved: ++acceptance > 1, issues: acceptance === 1 ? ['修复登录提交'] : []});
    return ok({prd: '确认后的 PRD'}, title);
  });
  const makeService = () => {
    const s = Object.create(OrchestratorV2.prototype);
    s.store = new V2Store(root); s.hub = hub; s.active = null; s.preflight = async () => {};
    s.preflightTools = () => {}; s.engine = new RunEngine(s);
    return s;
  };
  let s = makeService();
  const flow = validateWorkflow(fullstackWorkflow(roles, {quality: false}), roles);
  const run = makeRun(flow, {version: 2, id: randomUUID(), owner: 'owner', identities: roles, workflowName: flow.name});
  await s.launch(run);
  assert.equal(s.findOwned(run.id, 'owner').status, 'paused');
  assert.deepEqual(stats.calls.map(call => call.title), ['需求澄清 · 用户确认']);
  // 模拟宿主重载，确认状态不能因内存消失而绕过。
  s = makeService();
  await assert.rejects(s.resume({id: run.id, owner: 'owner'}), /先确认/);
  await assert.rejects(s.confirmStage({id: run.id, owner: 'other', nodeId: 'analyze', decision: 'approve'}), /本会话/);
  await assert.rejects(s.confirmStage({id: run.id, owner: 'owner', nodeId: 'analyze', decision: 'revise'}), /填写/);
  let reply = await s.confirmStage({id: run.id, owner: 'owner', nodeId: 'analyze', decision: 'revise', feedback: '仅修复已有功能'});
  await reply.promise;
  let snapshot = s.findOwned(run.id, 'owner');
  assert.equal(snapshot.nodes.analyze.state, 'waiting');
  assert.equal(snapshot.nodes.analyze.confirmationHistory[0].decision, 'revise');
  assert.equal(stats.calls.length, 2, '只重做需求，不启动下游');
  reply = await s.confirmStage({id: run.id, owner: 'owner', nodeId: 'analyze', decision: 'approve', feedback: '仅修复已有功能'});
  await reply.promise;
  snapshot = s.findOwned(run.id, 'owner');
  assert.equal(snapshot.nodes.design.state, 'waiting');
  assert.equal(stats.calls.length, 3);
  await assert.rejects(s.confirmStage({id: run.id, owner: 'owner', nodeId: 'analyze', decision: 'approve'}), /不能重复/);
  reply = await s.confirmStage({id: run.id, owner: 'owner', nodeId: 'design', decision: 'approve'});
  await reply.promise;
  snapshot = s.findOwned(run.id, 'owner');
  assert.equal(snapshot.status, 'completed'); assert.equal(acceptance, 2);
  assert.equal(stats.calls.filter(call => call.title === '后端实现').length, 2);
  assert.equal(stats.calls.filter(call => call.title.includes('PRD')).length, 1);
  assert.equal(snapshot.nodes.rework.rounds.length, 2);
});

test('动态工作项按真实依赖调度，前置失败或依赖成环不会执行下游', async () => {
  for(const mode of ['success','failure','cycle']) {
    const {hub,stats}=makeHub(async ({prompt})=>{
      if(prompt.includes('# 可用身份'))return ok({items:[{id:'a',identityId:'i1',duties:'任务A',access:'read',dependsOn:mode==='cycle'?['b']:[]},
        {id:'b',identityId:'i2',duties:'任务B',access:'read',dependsOn:['a']}]});
      if(prompt.includes('任务A')) {
        if(prompt.includes('# 分配工作\n任务B')) {assert.match(prompt,/A的完成证据/);return ok();}
        return mode==='failure'?{status:'blocked',summary:'A失败',data:{}}:ok({},'A的完成证据');
      }
      throw Error('工作项调度顺序错误');
    });
    const flow=workflow([stage('split','动态开发',null,{autoSplit:true,coordinatorIdentityId:'i1',maxConcurrency:2}),{id:'end',type:'end',title:'结束'}],[{id:'e',from:'split',to:'end'}]);
    const run=makeRun(flow), result=await execute(run,service(hub));
    if(mode==='success'){assert.equal(result.status,'completed');assert.equal(stats.calls.length,3);}
    else {assert.equal(result.status,'blocked');assert.equal(stats.calls.length,mode==='cycle'?1:2);}
  }
});

test('已中断调用的迟到事件和结果不能覆盖当前状态', async () => {
  let release, request, started;
  const begun=new Promise(resolve=>{started=resolve;});
  const {hub}=makeHub(async()=>ok());
  hub.invoke=async value=>{request=value;started();return new Promise(resolve=>{release=resolve;});};
  const flow=workflow([stage('work','执行',{id:'i1'}),{id:'end',type:'end',title:'结束'}],[{id:'e',from:'work',to:'end'}]);
  const run=makeRun(flow), signal=new AbortController();
  const pending=execute(run,service(hub),{signal:signal.signal});await begun;signal.abort(new Error('暂停'));
  await pending;
  assert.equal(run.calls[0].status,'interrupted');
  request.onStart?.({sessionId:'late-session'});request.onEvent?.({type:'session',session:{id:'late-event'}});
  release({text:JSON.stringify(ok()),sessionId:'late-result'});await delay(0);
  assert.equal(run.calls[0].status,'interrupted');assert.equal(run.calls[0].sessionId,'');assert.equal(run.nodes.end.state,'pending');
});

test('授权等待超过预算仍可完成，嵌套等待只在最外层恢复计时', async () => {
  const {hub} = makeHub(async () => ok());
  hub.invoke = async request => {
    request.onPermissionWait?.(true);
    await delay(35);
    request.onPermissionWait?.(true);
    await delay(35);
    request.onPermissionWait?.(false);
    await delay(15);
    request.onPermissionWait?.(false);
    return {text: JSON.stringify(ok({done: true})), sessionId: 'wait-session', session: {id: 'wait-session', binding: request.binding}, toolCalls: [], usage: null};
  };
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 20}});
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'completed');
  assert.equal(run.calls[0].waitingForApproval, undefined);
});

test('授权恢复后只使用暂停前剩余预算，超时会结束调用', async () => {
  const {hub} = makeHub(async () => ok());
  hub.invoke = async request => {
    request.onPermissionWait?.(true);
    await delay(30);
    request.onPermissionWait?.(false);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 80);
      request.signal.addEventListener('abort', () => {clearTimeout(timer); reject(request.signal.reason);}, {once: true});
    });
    return {text: JSON.stringify(ok()), sessionId: 'late-session', session: {id: 'late-session', binding: request.binding}, toolCalls: [], usage: null};
  };
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 20}});
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'failed');
  assert.match(run.calls[0].error, /调用超时/);
});

test('授权等待期间用户取消会及时中断调用', async () => {
  const {hub} = makeHub(async () => ok());
  hub.invoke = async request => {
    request.onPermissionWait?.(true);
    await new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true}));
  };
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 1000}});
  const controller = new AbortController();
  const pending = execute(run, service(hub), {signal: controller.signal});
  while (!run.calls.length || !run.calls[0].waitingForApproval) await delay(1);
  controller.abort(new Error('用户取消'));
  const result = await pending;
  assert.equal(result.status, 'interrupted');
  assert.equal(run.calls[0].status, 'interrupted');
});

test('运行中的模型选择使用启动快照，不随插件别名修改漂移', async () => {
  const {hub}=makeHub(async()=>ok());
  hub.resolve=async()=>{throw Error('不应重新解析已冻结的别名');};
  const invoke=hub.invoke;hub.invoke=async request=>{assert.equal(request.target.model,'frozen-model');return invoke(request);};
  const flow=workflow([stage('work','执行',{id:'i1'}),{id:'end',type:'end',title:'结束'}],[{id:'e',from:'work',to:'end'}]);
  const run=makeRun(flow,{targets:{'work:i1':{backend:'dsh',provider:'provider-a',model:'frozen-model',display:'快照模型'}}});
  assert.equal((await execute(run,service(hub))).status,'completed');
});

test('写工作项把合同 inScope 与交付文件作为写范围传给执行层，只读项不带范围', async () => {
  const contract = {kind: 'implementation', objective: '修复接口', acceptance: ['接口返回正确'], verify: ['npm test'],
    inScope: ['backend/'], deliverables: ['backend/report.md']};
  const {hub, stats} = makeHub(async () => ok());
  const flow = workflow([stage('review', '审核', {id: 'i2'}), stage('dev', '开发', {id: 'i1', access: 'write'}, {contract}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0}],
    [{id: 'e1', from: 'review', to: 'dev'}, {id: 'e2', from: 'dev', to: 'end'}]);
  await execute(makeRun(flow), service(hub));
  assert.equal(stats.calls.find(call => call.title === '审核').scope, undefined);
  assert.deepEqual(stats.calls.find(call => call.title === '开发').scope, ['backend/', 'backend/report.md']);
});

test('单个环节失败不吞掉已完成的成果，运行按部分失败收口并记录进度', async () => {
  // a、b 正常完成，c 失败：运行仍判 failed，但必须标明已完成的数量。
  const {hub} = makeHub(async ({prompt}) => {
    if (prompt.includes('环节：c')) throw new Error('调用超时（模拟）');
    return ok({approved: true}, '完成');
  });
  const flow = workflow([
    stage('a', 'a', {id: 'i1'}),
    stage('b', 'b', {id: 'i1'}),
    stage('c', 'c', {id: 'i1'}),
    {id: 'end', type: 'end', title: '结束'},
  ], [{id: 'e1', from: 'a', to: 'b'}, {id: 'e2', from: 'b', to: 'c'}, {id: 'e3', from: 'c', to: 'end'}]);
  const run = makeRun(flow);
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'failed', '失败仍需如实上报');
  assert.equal(run.nodes.a.state, 'completed', '已完成的环节保持完成');
  assert.equal(run.nodes.b.state, 'completed');
  assert.equal(run.nodes.c.state, 'failed');
  assert.equal(run.partial?.completed, 2, '记录已完成的环节数');
  assert.equal(run.partial?.total, 4);
  // 引擎直接返回 verdict；blockedReason 由编排服务收口时才写入，这里断言返回值。
  assert.match(result.reason, /已完成 2\/4 个环节/, '原因里给出进度');
});

test('调用长时间无进展会中断并自动重试一次，重试成功后按完成收口', async () => {
  let attempts = 0;
  const {hub} = makeHub(async request => {
    attempts += 1;
    if (attempts === 1) {
      // 第一次：一直沉默，直到被卡死计时器中止。
      await new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true});
      });
    }
    return ok({approved: true}, '重试成功');
  });
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 60000, stallTimeoutMs: 25}});
  const result = await execute(run, service(hub));
  assert.equal(attempts, 2, '应自动重试一次');
  assert.equal(result.status, 'completed', '重试成功后运行完成');
  assert(run.nodes.work.state === 'completed');
  assert(run.events.some(e => e.type === 'stall-retry'), '重试要留痕');
  const retryCall = run.calls.at(-1);
  assert.match(retryCall.input, /上一次尝试被中断/, '重试提示要说明前一次已中断');
});

test('卡死计时器提前回调时按剩余时长重新检查', async t => {
  t.mock.timers.enable({apis: ['setTimeout'], now: 0});
  let wallClock = 1000;
  t.mock.method(Date, 'now', () => wallClock);
  let attempts = 0;
  const firstStarted = Promise.withResolvers(), secondStarted = Promise.withResolvers();
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      attempts += 1;
      if (attempts === 1) {
        firstStarted.resolve();
        await new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true}));
      }
      secondStarted.resolve();
      return ok({approved: true}, '重试成功');
    },
  };
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 60000, stallTimeoutMs: 25}});
  const controller = new AbortController();
  const pending = execute(run, service(hub), {signal: controller.signal});

  await firstStarted.promise;
  wallClock = 1024;
  t.mock.timers.tick(25);
  assert.equal(attempts, 1, '24 ms 的空闲时长尚未触发中断');
  assert.equal(run.calls[0].status, 'running');

  wallClock = 1025;
  t.mock.timers.tick(1);
  for (let index = 0; index < 10 && attempts < 2; index++) await new Promise(resolve => setImmediate(resolve));
  if (attempts < 2) controller.abort(new Error('清理未完成的测试运行'));
  const result = await pending;
  await secondStarted.promise.catch(() => {});
  assert.equal(attempts, 2, '阈值到达后应触发中断并重试');
  assert.equal(result.status, 'completed');
  assert(run.events.some(event => event.type === 'stall-retry'));
});

test('卡死重试仍失败时按失败收口，并标明是重试后失败', async () => {
  const {hub} = makeHub(async request => {
    await new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true});
    });
  });
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 60000, stallTimeoutMs: 25}});
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'failed');
  assert.equal(run.calls.length, 2, '只重试一次，不无限重试');
  assert.match(run.nodes.work.items[0].error, /重试后仍失败/);
});

test('卡死判定为 0 时关闭检测，不会误伤慢调用', async () => {
  const {hub} = makeHub(async () => {await delay(60); return ok({}, '慢但正常');});
  const flow = workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}],
    [{id: 'e', from: 'work', to: 'end'}]);
  const base = makeRun(flow);
  const run = makeRun(flow, {config: {...base.config, taskTimeoutMs: 60000, stallTimeoutMs: 0}});
  const result = await execute(run, service(hub));
  assert.equal(result.status, 'completed');
  assert.equal(run.calls.length, 1, '关闭时不应重试');
});
