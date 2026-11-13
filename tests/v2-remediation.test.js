import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileWorkflow, validateWorkflow} from '../src/v2/schema.js';
import {normalizeContract} from '../src/v2/quality.js';
import {RunEngine} from '../src/v2/runner.js';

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
  status: 'running', nodes: {}, edges: {}, calls: [], events: [], messages: [], executions: 0, blockedReason: '',
  config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 100, taskTimeoutMs: 10000, executionMode: 'protocol'},
  ...patch});
const ok = (data = {}, summary = '完成') => ({status: 'ok', summary, data, evidence: 'test'});
const text = value => typeof value === 'string' ? value : JSON.stringify(value);

function makeService(script) {
  const requests = [];
  let sessions = 0;
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      requests.push(request);
      const output = await script(request, requests.length);
      // 包装对象（带 text 键）允许脚本控制原始文本、工具记录与会话存在性。
      const wrapped = output && typeof output === 'object' && typeof output.text === 'string';
      const body = wrapped ? output.text : text(output);
      const toolCalls = wrapped ? output.toolCalls ?? [] : [];
      if (wrapped && output.noSession) return {text: body, toolCalls, usage: null};
      const id = `sess-${++sessions}`;
      request.onStart?.({sessionId: id});
      return {text: body, sessionId: id, session: {id, binding: request.binding}, toolCalls, usage: null};
    },
  };
  const service = {compile: compileWorkflow, saveRun() {},
    record(run, type, message, extra) {run.events.push({type, message, ...extra});},
    preflightTools() {}, hub,
    queueAgentReport(run, report) {(run.messages ??= []).push({kind: 'report', ...report});}};
  return {service, requests};
}

const execute = async (run, service) => new RunEngine(service, {sleep: async () => {}}).execute(run, {signal: new AbortController().signal});
const simpleFlow = () => workflow([stage('work', '执行', {id: 'i1'}), {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
const REMEDIATION_MARKER = '# 结果补正';

test('写入工作项补正禁用全部工具并保持原会话绑定', async () => {
  const {service, requests} = makeService((request, index) => index === 1 ? '已完成工作' : ok({done: true}));
  const flow = workflow([stage('work', '执行', {id: 'i1', access: 'write'}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  run.identities[0].tools.dsh = ['write', 'bash', 'browser_click'];
  assert.equal((await execute(run, service)).status, 'completed');
  assert.deepEqual(requests[0].tools, ['write', 'bash', 'browser_click']);
  assert.deepEqual(requests[1].tools, []);
  assert.equal(requests[1].toolPolicy, 'none');
  assert.equal(requests[1].binding, requests[0].binding);
  assert.equal(requests[1].previousSession.id, 'sess-1');
});

test('无法禁用工具的 CLI 会话保留原输出并跳过补正', async () => {
  const {service, requests} = makeService(() => '原始 CLI 成果');
  service.hub.resolve = async () => ({backend: 'codex', display: 'Codex'});
  const run = makeRun(simpleFlow());
  assert.equal((await execute(run, service)).status, 'completed');
  assert.equal(requests.length, 1);
  const item = run.nodes.work.items[0];
  assert.equal(item.output, '原始 CLI 成果');
  assert.equal(item.remediation.status, 'skipped');
  assert.match(item.remediation.reason, /禁用全部工具/);
});

test('非结构化结果在原会话中补正成功，原始输出保留且补正留痕', async () => {
  const {service, requests} = makeService((request, index) => {
    if (index === 1) return '我把接口修好了，但忘了输出 JSON。';
    assert(request.prompt.includes(REMEDIATION_MARKER), '补正必须走专用提示词');
    assert.match(request.prompt, /禁止重新执行/, '补正提示词必须禁止重新执行业务');
    assert.match(request.prompt, /我把接口修好了/, '补正提示词要带上原始输出');
    assert.match(request.prompt, /不是有效的 JSON/, '补正提示词要说明无法接收的原因');
    return ok({fixed: true}, '接口已修复');
  });
  const run = makeRun(simpleFlow());
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].previousSession?.id, 'sess-1', '补正必须复用原会话');
  const item = run.nodes.work.items[0];
  assert.equal(item.state, 'completed');
  assert.equal(item.parsed.structured, true);
  assert.equal(item.parsed.data.fixed, true);
  assert.equal(item.remediation.status, 'ok');
  assert.equal(item.remediation.attempts, 1);
  assert.match(item.remediation.originalOutput, /忘了输出 JSON/, '原始输出保留在补正记录中');
  assert(run.calls.some(call => call.role === 'remediation'), '补正调用单独留痕');
  assert(run.events.some(event => event.type === 'remediation'), '补正事件写入运行记录');
});

test('补正次数受限：仍无法接收时保留原结果并明确显示原因', async () => {
  const {service, requests} = makeService(() => '还是散文，不是 JSON');
  const run = makeRun(simpleFlow());
  const result = await execute(run, service);
  assert.equal(result.status, 'completed', '业务成果保留，不因补正失败改判');
  assert.equal(requests.length, 3, '首次 + 最多两次补正');
  const item = run.nodes.work.items[0];
  assert.equal(item.remediation.status, 'failed');
  assert.equal(item.remediation.attempts, 2);
  assert.match(item.remediation.reason, /仍无法接收/);
  assert.equal(item.parsed.structured, false);
  assert.match(item.output, /还是散文/, '工作项成果保留原始输出');
  assert.equal(requests.filter(request => request.prompt.includes(REMEDIATION_MARKER)).length, 2);
});

test('没有可恢复会话时跳过补正，保留成果并说明原因', async () => {
  const {service, requests} = makeService(() => ({noSession: true, text: '散文结果'}));
  const run = makeRun(simpleFlow());
  assert.equal((await execute(run, service)).status, 'completed');
  assert.equal(requests.length, 1, '无会话不发起补正');
  const remediation = run.nodes.work.items[0].remediation;
  assert.equal(remediation.status, 'skipped');
  assert.match(remediation.reason, /没有可恢复的原 Agent 会话/);
});

test('业务阻塞结果不进补正；补正时如实报告阻塞则按阻塞收口', async () => {
  // Agent 明确返回 blocked：这是业务结论，不是格式问题。
  const blocked = makeService(() => ({status: 'blocked', summary: '缺少数据库权限', data: {}, evidence: ''}));
  const blockedRun = makeRun(simpleFlow());
  assert.equal((await execute(blockedRun, blocked.service)).status, 'blocked');
  assert.equal(blocked.requests.length, 1, 'blocked 不触发补正');
  assert.equal(blockedRun.nodes.work.items[0].remediation, undefined);

  // 补正中 Agent 承认工作其实没完成：按阻塞收口，不伪造完成。
  const honest = makeService((request, index) => index === 1 ? '看起来做完了但其实没有'
    : {status: 'blocked', summary: '重新整理时发现工作未完成', data: {}, evidence: ''});
  const honestRun = makeRun(simpleFlow());
  assert.equal((await execute(honestRun, honest.service)).status, 'blocked');
  const item = honestRun.nodes.work.items[0];
  assert.equal(item.state, 'blocked');
  assert.match(item.error, /未完成/);
  assert.equal(item.remediation.status, 'failed');
  assert.match(item.remediation.reason, /补正时明确阻塞/);
});

test('补正调用耗尽预算时保留原结果，记录补正失败原因', async () => {
  const {service, requests} = makeService(() => '一直是散文');
  const base = makeRun(simpleFlow());
  const run = makeRun(simpleFlow(), {config: {...base.config, maxExecutions: 2}});
  assert.equal((await execute(run, service)).status, 'completed');
  assert.equal(requests.length, 2);
  const remediation = run.nodes.work.items[0].remediation;
  assert.equal(remediation.status, 'failed');
  assert.match(remediation.reason, /补正调用失败（调用预算耗尽）/);
});

test('补正结果要求用户补充信息时进入等待答复，而不是被当成普通完成', async () => {
  const {service} = makeService((request, index) => index === 1 ? '做了一半，需要确认'
    : ok({needsUserInput: true, userQuestion: '目标环境是哪一个？'}));
  const run = makeRun(simpleFlow());
  const result = await execute(run, service);
  assert.equal(result.status, 'interrupted');
  const item = run.nodes.work.items[0];
  assert.equal(item.state, 'waiting_input');
  assert.equal(item.remediation.status, 'ok');
  assert(run.messages.some(message => message.needsUserInput && message.text.includes('目标环境')), '问题进入用户通道');
});

test('下游条件需要的字段缺失会触发补正，补回后分支正常选择', async () => {
  const {service, requests} = makeService((request, index) => {
    if (index === 1) return ok({note: '审核完成但没给结论字段'});
    assert.match(request.prompt, /data\.approved/, '补正提示词要指明缺失的下游字段');
    return ok({approved: true}, '审核通过');
  });
  const flow = workflow([
    stage('analyze', '需求分析', {id: 'i1'}),
    {id: 'check', type: 'condition', title: '审核结果', x: 0, y: 0, sourceId: 'analyze',
      branches: [{id: 'pass', label: '通过', path: 'data.approved', op: 'eq', value: true},
        {id: 'default', label: '默认', path: '', op: 'eq', value: ''}], defaultBranchId: 'default'},
    stage('done', '继续开发', {id: 'i1'}),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], [
    {id: 'e1', from: 'analyze', to: 'check'},
    {id: 'e2', from: 'check', to: 'done', branchId: 'pass'},
    {id: 'e3', from: 'check', to: 'end', branchId: 'default'},
    {id: 'e4', from: 'done', to: 'end'},
  ]);
  const run = makeRun(flow);
  const result = await execute(run, service);
  assert.equal(result.status, 'completed', '补回字段后不再阻塞');
  assert.equal(run.nodes.done.state, 'completed');
  assert.equal(run.nodes.analyze.items[0].remediation.status, 'ok');
  assert.equal(requests.filter(request => request.prompt.includes(REMEDIATION_MARKER)).length, 1);
});

test('自动拆分回复无效时在原会话补正，拆分结果继续调度', async () => {
  const {service, requests} = makeService(request => {
    // 补正提示词不含原环节特征文本；按调用阶段（拆分/汇总/执行）路由。
    if (request.callInfo?.phase === '拆分') {
      if (!request.prompt.includes(REMEDIATION_MARKER)) return '拆分想法写成了散文';
      assert.match(request.prompt, /不是有效的 JSON/, '补正提示词说明无法接收的原因');
      return ok({items: [{id: 'a', identityId: 'i1', duties: '任务A', access: 'read'}]});
    }
    return ok({done: true});
  });
  const flow = workflow([stage('split', '动态开发', null, {autoSplit: true, coordinatorIdentityId: 'i2', maxItems: 6, maxConcurrency: 2}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'split', to: 'end'}]);
  const run = makeRun(flow);
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert(run.calls.some(call => call.role === 'remediation'), '拆分补正留痕');
  assert.equal(run.nodes.split.items.filter(item => item.role === 'work').length, 1);
});

test('汇总结果无法解析时在原会话补正，环节结论保持结构化', async () => {
  const {service, requests} = makeService(request => {
    if (request.callInfo?.phase === '汇总') {
      if (!request.prompt.includes(REMEDIATION_MARKER)) return '汇总结论是散文';
      return ok({approved: true}, '汇总结论');
    }
    return ok({part: 'done'});
  });
  const flow = workflow([stage('work', '执行', {id: 'i1'}, {summaryIdentityId: 'i2'}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'work', to: 'end'}]);
  const run = makeRun(flow);
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert.equal(run.nodes.work.parsed.structured, true);
  assert.equal(run.nodes.work.parsed.data.approved, true, '补正后的汇总结论生效');
  assert(run.calls.some(call => call.role === 'remediation'));
  assert(requests.some(request => request.prompt.includes(REMEDIATION_MARKER) && request.previousSession), '汇总补正复用原会话');
});

// —— 合同门禁与补正的协作 ——

const fixture = t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-remediation-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, 'backend'));
  writeFileSync(join(root, 'backend/api.js'), 'before');
  return root;
};
// 使用 integration 合同聚焦“补正与门禁”的协作；implementation 合同的独立复审要求由 v2-quality 测试覆盖。
const implContract = extra => normalizeContract({kind: 'integration', objective: '修复接口',
  acceptance: ['接口返回正确'], verify: ['npm test'], inScope: ['backend/'], ...extra});
const fullReport = data => ({status: 'ok', summary: '完成', evidence: '本次调用的验证记录', data: {
  acceptanceResults: [{criterion: '接口返回正确', status: 'passed', evidence: '接口测试输出'}],
  commandsRun: [{command: 'npm test', status: 'passed', exitCode: 0, evidence: '测试通过'}],
  changedPaths: ['backend/api.js'], coverageOf: [], ...data}});

test('合同必填字段缺失先补正，补正结果仍要过交付门禁', async t => {
  const root = fixture(t);
  const {service, requests} = makeService((request, index) => {
    if (index === 1) {
      writeFileSync(join(root, 'backend/api.js'), 'implemented');
      return ok({note: '做完了但没按合同字段汇报'});
    }
    assert(request.prompt.includes(REMEDIATION_MARKER));
    return fullReport();
  });
  const flow = workflow([stage('impl', '实现', {id: 'i1', access: 'write'}, {contract: implContract()}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'impl', to: 'end'}]);
  const run = makeRun(flow, {cwd: root});
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert.equal(requests.length, 2);
  const item = run.nodes.impl.items[0];
  assert.equal(item.remediation.status, 'ok');
  assert.equal(item.quality.ok, true, '补正后仍执行了成果门禁');
  assert.equal(item.quality.verdict, 'pass');
});

test('浏览器工具证据按工作项全部尝试聚合，补正轮不丢失原执行证据', async t => {
  const root = fixture(t);
  const browserTool = {name: 'browser_click', input: {}, confirmed: true};
  const {service, requests} = makeService((request, index) => {
    if (index === 1) {
      writeFileSync(join(root, 'backend/api.js'), 'implemented');
      return {noSession: false, toolCalls: [browserTool], text: text(fullReport({browserChecks: undefined, note: '漏了浏览器记录'}))};
    }
    // 补正轮没有任何工具调用；门禁必须回看原尝试的浏览器证据。
    return fullReport({browserChecks: [{url: 'http://localhost:1234', steps: ['点击提交'], status: 'passed', evidence: '截图'}]});
  });
  const flow = workflow([stage('impl', '实现', {id: 'i1', access: 'write'}, {contract: implContract({browser: true})}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'impl', to: 'end'}]);
  const run = makeRun(flow, {cwd: root});
  const result = await execute(run, service);
  assert.equal(result.status, 'completed');
  assert.equal(requests.length, 2);
  const item = run.nodes.impl.items[0];
  assert.equal(item.remediation.status, 'ok');
  assert.equal(item.quality.ok, true, '原尝试的浏览器证据参与门禁');
});

test('补正无法凭空救活缺失的交付：门禁在补正后仍然拦截', async t => {
  const root = fixture(t);
  const {service} = makeService((request, index) => {
    if (index === 1) return ok({note: '什么都没做'});
    // 补正轮“口头补齐”全部字段，但没有真实修改与证据文件：门禁必须拦截。
    return fullReport();
  });
  const contract = implContract({deliverables: ['backend/report.md']});
  const flow = workflow([stage('impl', '实现', {id: 'i1', access: 'write'}, {contract}),
    {id: 'end', type: 'end', title: '结束'}], [{id: 'e', from: 'impl', to: 'end'}]);
  const run = makeRun(flow, {cwd: root});
  const result = await execute(run, service);
  assert.equal(result.status, 'blocked', '补正不能替代真实交付');
  const item = run.nodes.impl.items[0];
  assert.equal(item.remediation.status, 'ok');
  assert.equal(item.state, 'blocked');
  assert.match(item.error, /交付门禁/);
});
