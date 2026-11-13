import test from 'node:test';
import assert from 'node:assert/strict';
import {collaborationWorkflow, compileWorkflow, defaultWorkflow, dynamicWorkflow, legacyIdentities, normalizeModel, parseStructured,
  selectBranch, validateWorkflow} from '../src/v2/schema.js';

const stage = (id, title, binding = 'i1', patch = {}) => ({id, type: 'stage', title, x: 0, y: 0,
  identities: [{identityId: binding, duties: '完成工作', access: 'read'}], autoSplit: false,
  coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
  requirements: {input: '', output: '', completion: ''}, ...patch});
const end = (id = 'end') => ({id, type: 'end', title: '结束', x: 0, y: 0});
const validate = (nodes, edges, identities = [{id: 'i1'}, {id: 'i2'}]) => validateWorkflow({name: '流程', nodes, edges}, identities);

test('未完成草稿可保存结构，但运行校验拒绝缺失身份、结束节点或循环配置', () => {
  const raw = {name: '未完成流程', nodes: [stage('dev', '开发', 'i1', {identities: []})], edges: []};
  const draft = validateWorkflow(raw, [{id: 'i1'}], {draft: true});
  assert.equal(draft.nodes[0].identities.length, 0);
  assert.throws(() => validateWorkflow(draft, [{id: 'i1'}]), /缺少负责身份/);
  const blank = validateWorkflow({name: '空草稿', nodes: [], edges: []}, [], {draft: true});
  assert.equal(blank.nodes.length, 0); assert.throws(() => validateWorkflow(blank, []), /环节数量/);
  assert.throws(() => validateWorkflow({...raw, nodes: [stage('bad id', '开发')]}, [], {draft: true}), /节点 id/);
  assert.throws(() => validateWorkflow({...raw, edges: [{id: 'e', from: 'dev', to: 'missing'}]}, [], {draft: true}), /端点无效/);
});

test('规范化为长环节标题持久化短标题并保留完整标题', () => {
  const title = '检查接口实现与并发处理的正确性';
  const expectedShortTitle = `${Array.from(title).slice(0, 9).join('')}…`;
  const raw = {name: '简称保存', nodes: [stage('work', title), end()], edges: []};
  const saved = validateWorkflow(raw, [{id: 'i1'}], {draft: true});
  const work = saved.nodes.find(node => node.id === 'work');
  assert.equal(work.title, title);
  assert.equal(work.shortTitle, expectedShortTitle);
  const restored = validateWorkflow(saved, [{id: 'i1'}], {draft: true});
  assert.equal(restored.nodes.find(node => node.id === 'work').shortTitle, expectedShortTitle, '再次规范化后仍保留已保存简称');
});

test('动态模板复用真实自动分工机制，工作项数不固定在模板中', () => {
  const ids = legacyIdentities({}), flow = validateWorkflow(dynamicWorkflow(ids), ids);
  const work = flow.nodes.find(node => node.id === 'work');
  assert(work.autoSplit); assert.equal(work.identities.length, 0); assert.equal(work.maxConcurrency, 3);
  assert(ids.some(identity => identity.id === work.coordinatorIdentityId));
  assert(!flow.nodes.some(node => node.id === 'work_A' || node.id === 'work_B'));
  compileWorkflow(flow);
});

test('协作模板按环节拆分三路，再汇合进入身份 Agent 验收', () => {
  const ids = legacyIdentities({}), flow = validateWorkflow(collaborationWorkflow(ids), ids);
  assert.equal(flow.edges.filter(edge => edge.from === 'split').length, 3);
  assert.equal(flow.edges.filter(edge => edge.to === 'gather').length, 3);
  assert(flow.edges.some(edge => edge.from === 'gather' && edge.to === 'accept'));
  assert.equal(flow.nodes.find(node => node.id === 'gather').type, 'join');
  assert(flow.nodes.filter(node => node.type === 'stage').every(node => node.identities.length === 1));
  assert.equal(new Set(flow.nodes.filter(node => node.id.startsWith('work_')).map(node => node.identities[0].identityId)).size, 1);
  compileWorkflow(flow);
});

test('默认模板包含独立审核与最多两轮返工并可编译', () => {
  const identities = legacyIdentities({});
  assert.equal(identities.length, 5);
  const flow = defaultWorkflow(identities);
  const saved = validateWorkflow(flow, identities);
  const compiled = compileWorkflow(saved);
  assert.equal(saved.nodes.find(node => node.id === 'review').title, '代码审核');
  const loop = saved.nodes.find(node => node.id === 'rework');
  assert.equal(loop.maxIterations, 3);
  assert.equal(loop.exitSourceId, 'review');
  assert.equal(compiled.bodySets.get('rework').has('review'), true);
  assert.equal(compiled.returnEdges.size, 1);
});

test('旧配置转换为可编辑身份并按别名映射模型', () => {
  const identities = legacyIdentities({models: [{provider: 'codex', model: 'gpt-test', alias: 'plan-model', reasoningEffort: 'high'}],
    routes: {plan: 'plan-model', implement: 'plan-model', test: 'plan-model', review: 'plan-model'}});
  for (const item of identities) {
    assert.equal(item.model.backend, 'codex');
    assert.equal(item.model.alias, 'plan-model');
    assert.equal(item.model.reasoningEffort, 'high');
  }
  assert.equal(identities.find(item => item.name === '开发实现').tools.claude.access, 'write');
  assert.equal(identities.find(item => item.name === '代码审核').tools.claude.access, 'read');
});

test('普通连线不能成环', () => {
  assert.throws(() => validate([stage('start', '开始'), stage('a', 'A'), stage('b', 'B'), end('c')],
    [{id: 'e0', from: 'start', to: 'a'}, {id: 'e1', from: 'a', to: 'b'}, {id: 'e2', from: 'b', to: 'a'},
      {id: 'e3', from: 'b', to: 'c'}]), /存在环/);
});

test('循环体不能跨越边界连线或嵌套循环', () => {
  assert.throws(() => validate([
    {id: 'loop', type: 'loop', title: '循环', x: 0, y: 0, bodyEntryId: 'body', exitSourceId: 'body',
      exitPath: 'data.ok', exitOp: 'eq', exitValue: true, maxIterations: 2},
    stage('body', '循环体'),
    stage('outside', '外部'),
    end(),
  ], [
    {id: 'e1', from: 'loop', to: 'body'}, {id: 'e2', from: 'body', to: 'loop'},
    {id: 'e3', from: 'body', to: 'outside'}, {id: 'e4', from: 'loop', to: 'outside'}, {id: 'e5', from: 'outside', to: 'end'},
  ]), /循环体入口|跨越了循环体边界/);
  assert.throws(() => validate([
    {id: 'outer', type: 'loop', title: '外层', x: 0, y: 0, bodyEntryId: 'inner',
      exitSourceId: 'inner', exitPath: 'data.ok', exitOp: 'eq', exitValue: true, maxIterations: 2},
    {id: 'inner', type: 'loop', title: '内层', x: 0, y: 0, bodyEntryId: 'body',
      exitSourceId: 'body', exitPath: 'data.ok', exitOp: 'eq', exitValue: true, maxIterations: 2},
    stage('body', '循环体'), end(),
  ], [
    {id: 'e1', from: 'outer', to: 'inner'}, {id: 'e2', from: 'inner', to: 'body'},
    {id: 'e3', from: 'body', to: 'inner'}, {id: 'e4', from: 'inner', to: 'outer'}, {id: 'e5', from: 'outer', to: 'end'},
  ]), /循环体入口无效|不支持嵌套循环/);
});

test('条件分支必须指定默认分支，非默认分支必须有字段路径', () => {
  const branch = (id, path) => ({id, label: id, path, op: 'eq', value: true});
  assert.throws(() => validate([stage('a', 'A'),
    {id: 'c', type: 'condition', title: '判断', x: 0, y: 0, sourceId: 'a',
      branches: [branch('pass', 'data.approved'), {id: 'default', label: '默认', path: '', op: 'eq', value: ''}],
      defaultBranchId: 'missing'},
    stage('b', 'B'), end()], [{id: 'e1', from: 'a', to: 'c'}, {id: 'e2', from: 'c', to: 'b', branchId: 'pass'},
    {id: 'e3', from: 'c', to: 'end', branchId: 'default'}, {id: 'e4', from: 'b', to: 'end'}]),
  /必须指定明确的默认分支/);
  assert.throws(() => validate([stage('a', 'A'),
    {id: 'c', type: 'condition', title: '判断', x: 0, y: 0, sourceId: 'a',
      branches: [{id: 'pass', label: '通过', path: '', op: 'eq', value: true},
        {id: 'default', label: '默认', path: '', op: 'eq', value: ''}],
      defaultBranchId: 'default'},
    stage('b', 'B'), end()], [{id: 'e1', from: 'a', to: 'c'}, {id: 'e2', from: 'c', to: 'b', branchId: 'pass'},
    {id: 'e3', from: 'c', to: 'end', branchId: 'default'}, {id: 'e4', from: 'b', to: 'end'}]),
  /缺少字段路径/);
});

test('结构化结果无效或字段缺失时条件判定失败而不是猜测通过', () => {
  const condition = {branches: [
    {id: 'pass', label: '通过', path: 'data.approved', op: 'eq', value: true},
    {id: 'default', label: '默认', path: '', op: 'eq', value: ''}], defaultBranchId: 'default'};
  assert.deepEqual(selectBranch(condition, parseStructured('not json')), {ok: false, reason: '条件字段不存在：data.approved'});
  assert.deepEqual(selectBranch(condition, parseStructured('{"data":{"approved":true}}')), {ok: true, branchId: 'pass'});
  assert.deepEqual(selectBranch(condition, parseStructured('{"data":{"approved":false}}')), {ok: true, branchId: 'default'});
  assert.deepEqual(selectBranch(condition, parseStructured('{"data":{"approved":"true"}}')),
    {ok: true, branchId: 'pass'});
  assert.equal(parseStructured('[1,2]').structured, false);
});

test('散文或代码围栏包裹的契约 JSON 也能被解析，解析不了仍按未结构化处理', () => {
  const body = '{"status":"ok","summary":"调查完成","data":{"approved":true},"evidence":"src/a.ts:10 核对"}';
  const wrapped = parseStructured(`调查完成。以下为需求澄清结果：\n\`\`\`json\n${body}\n\`\`\`\n以上，未修改任何文件。`);
  assert.equal(wrapped.structured, true);
  assert.equal(wrapped.summary, '调查完成');
  assert.equal(wrapped.data.approved, true);
  assert.equal(wrapped.evidence, 'src/a.ts:10 核对');
  const inline = parseStructured(`结论如下 ${body} 供参考`);
  assert.equal(inline.structured, true);
  assert.equal(inline.data.approved, true);
  // 两段无关 JSON 夹在散文中时不猜边界，保持未结构化。
  assert.equal(parseStructured('示例 {"a":1} 与 {"b":2}').structured, false);
  assert.equal(parseStructured('```json\n{"broken":\n```').structured, false);
});

test('模型覆盖校验后端与推理强度', () => {
  assert.deepEqual(normalizeModel({backend: 'dsh', provider: 'provider-a', model: 'model-a'}),
    {backend: 'dsh', provider: 'provider-a', model: 'model-a', alias: '', reasoningEffort: ''});
  assert.throws(() => normalizeModel({backend: 'unknown'}), /后端无效/);
  assert.throws(() => normalizeModel({backend: 'codex', reasoningEffort: '不行'}), /推理强度不受 codex 支持/);
});

test('全栈预设包含两道人类确认关口、独立身份、前后端分支和浏览器验收返工', async () => {
  const {fullstackWorkflow, fullstackIdentities} = await import('../src/v2/schema.js');
  const base = legacyIdentities({}), roles = fullstackIdentities(base), all = [...base, ...roles];
  const flow = validateWorkflow(fullstackWorkflow(all), all), compiled = compileWorkflow(flow);
  assert.deepEqual(flow.nodes.filter(node => node.requireConfirmation).map(node => node.id), ['analyze', 'design']);
  assert.notEqual(flow.nodes.find(node => node.id === 'frontend').identities[0].identityId, flow.nodes.find(node => node.id === 'backend').identities[0].identityId);
  assert.deepEqual(flow.edges.filter(edge => edge.from === 'dispatch').map(edge => edge.to).sort(), ['backend', 'frontend']);
  assert(compiled.bodySets.get('rework').has('accept'));
  assert.match(flow.nodes.find(node => node.id === 'accept').identities[0].duties, /真实浏览器/);
  assert.equal(flow.nodes.find(node => node.id === 'rework').exitPath, 'data.approved');
  assert(roles.every(role => role.tools.dsh.length === 0), '不擅自给预设添加新工具授权');
});
