import test from 'node:test';
import assert from 'node:assert/strict';
import {buildStagePrompt, buildSummaryPrompt} from '../src/v2/prompts.js';

const identity = {name: '验收', responsibility: '把关交付'};
const stage = {title: '验收', requirements: {}};
const workItem = {duties: '验收上游成果', access: 'read'};

test('长篇上游证据不能挤掉成果文件指针，下游可直接读取文件核对', () => {
  const upstream = [{title: '开发', result: {status: 'ok', summary: '完成', evidence: '执行日志'.repeat(4000),
    data: {deliverables: ['reports/prd.md'], changedPaths: ['backend/api.ts'], coverageOf: ['接口可用'], 报告: '细节'.repeat(4000)}}}];
  const prompt = buildStagePrompt({identity, stage, goal: '交付接口', workItem, upstream});
  assert.match(prompt, /成果指针（完整保留）/);
  assert(prompt.includes('reports/prd.md') && prompt.includes('backend/api.ts'));
  assert(prompt.includes('用只读工具直接读取文件'));
  assert(prompt.indexOf('reports/prd.md') < prompt.indexOf('执行日志'), '指针必须在证据之前整段保留');
});

test('并行汇合结果按分支展平，各路成果指针单独保留不被同一预算截尾', () => {
  const join = {title: '汇合', result: {status: 'ok', summary: '', data: {inputs: [
    {title: '前端', result: {status: 'ok', data: {deliverables: ['web/a.ts'], 报告: 'x'.repeat(9000)}}},
    {title: '后端', result: {status: 'ok', data: {deliverables: ['api/b.ts'], 报告: 'y'.repeat(9000)}}}]}}};
  const prompt = buildStagePrompt({identity, stage, goal: '交付', workItem, upstream: [join]});
  assert.match(prompt, /并行汇合，共 2 路/);
  assert(prompt.includes('web/a.ts') && prompt.includes('api/b.ts'), '两路指针都必须在截断后存活');
});

test('汇总提示为每个工作项保留成果指针', () => {
  const items = [{identityName: '开发', access: 'write', parsed: {status: 'ok', summary: '完成',
    data: {deliverables: ['a.md'], 证据: 'z'.repeat(9000)}}}];
  const prompt = buildSummaryPrompt({identity, stage, goal: '交付', upstream: [], items});
  assert(prompt.includes('a.md') && prompt.includes('成果指针'));
});

test('无指针的普通上游保持原有报告结构', () => {
  const prompt = buildStagePrompt({identity, stage, goal: '交付', workItem,
    upstream: [{title: '分析', result: {status: 'ok', summary: '结论', data: {facts: '依据'}}}]});
  assert(prompt.includes('## 上游结果 1：分析') && prompt.includes('"facts":"依据"'));
  assert(!prompt.includes('成果指针'));
});

test('流程提示词只描述流程，身份设定单独成段且不写进工作流节点', () => {
  const persona = {name: '后端工程师', responsibility: '实现后端接口', prompt: '你是资深后端工程师，偏好简洁实现。'};
  const stageWithFlowOnly = {title: '后端实现', requirements: {input: 'PRD 与任务拆解', output: '修改清单与测试证据', completion: '接口测试通过'}};
  const prompt = buildStagePrompt({identity: persona, stage: stageWithFlowOnly, goal: '实现登录接口', workItem});

  // 身份设定集中在“身份提示词”段，且只出现一次
  const identityHeader = prompt.match(/# 身份提示词/g) ?? [];
  assert.equal(identityHeader.length, 1, '身份段只出现一次');
  const identitySection = prompt.slice(prompt.indexOf('# 身份提示词'), prompt.indexOf('# 环节要求'));
  assert(identitySection.includes('你是资深后端工程师'), '身份提示词在身份段');
  // 环节段（工作流提供的内容）不得包含身份设定
  const stageSection = prompt.slice(prompt.indexOf('# 环节要求'), prompt.indexOf('# 本次目标'));
  assert(!stageSection.includes('你是'), '环节要求不注入人格描述');
  assert(!stageSection.includes('偏好简洁实现'), '环节要求不注入身份提示词');
  assert(stageSection.includes('PRD 与任务拆解'), '环节要求仍保留流程输入');
  assert(stageSection.includes('接口测试通过'), '环节要求仍保留完成条件');
});

test('旧身份只有职责时仍输出完整提示词，不产生空的“你是”描述', () => {
  const bare = {name: '架构师', responsibility: '设计系统结构'};
  const prompt = buildStagePrompt({identity: bare, stage, goal: '设计结构', workItem});
  const section = prompt.slice(prompt.indexOf('# 身份提示词'), prompt.indexOf('# 环节要求'));
  assert(section.includes('架构师'));
  assert(section.includes('设计系统结构'));
  assert(!section.includes('你是'), '不凭空生成人格描述');
  assert(!section.includes('undefined'));
});

test('汇总与解析提示词同样走单一身份段，不重复注入', () => {
  const persona = {name: '代码审查员', responsibility: '独立审查', prompt: '你只读审查，不为自己的成果背书。'};
  const items = [{identityName: '软件工程师', access: 'write', output: '{"status":"ok","summary":"完成","data":{}}'}];
  const summary = buildSummaryPrompt({identity: persona, stage, goal: '交付', upstream: [], items});
  assert.equal((summary.match(/# 身份提示词/g) ?? []).length, 1);
  assert(summary.includes('你只读审查'), '身份提示词仍随身份传入');
});

test('旧字段中的重复身份文本在身份段中只出现一次', () => {
  const repeated = '独立核对输出证据的唯一职责片段';
  const prompt = buildStagePrompt({identity: {name: '审查员', responsibility: repeated,
    prompt: `${repeated}\n另需检查失败路径`}, stage, goal: '检查交付', workItem});
  assert.equal((prompt.match(new RegExp(repeated, 'g')) ?? []).length, 1);
  assert.equal((prompt.match(/# 身份提示词/g) ?? []).length, 1);
});

test('原生后端把身份段从用户消息中剥离，避免与 system prompt 的身份段重复', async () => {
  const {stripIdentitySection} = await import('../src/v2/native.js');
  const persona = {name: '前端工程师', responsibility: '实现页面', prompt: '你是前端工程师，优先复用现有组件。'};
  const full = buildStagePrompt({identity: persona, stage: {title: '前端实现', requirements: {}}, goal: '做登录页', workItem});
  const flowOnly = stripIdentitySection(full);
  assert(!flowOnly.includes('你是前端工程师'), '用户消息不再重复身份提示词');
  assert(!flowOnly.includes('# 身份提示词'), '用户消息不含身份段标题');
  // 流程内容完整保留
  assert(flowOnly.startsWith('# 环节要求'), '从环节要求开始');
  assert(flowOnly.includes('做登录页'), '保留本次目标');
  assert(flowOnly.includes('验收上游成果'), '保留分配工作');
  // 幂等：重复剥离结果不变
  assert.equal(stripIdentitySection(flowOnly), flowOnly);
  // 没有身份段时原样返回
  assert.equal(stripIdentitySection('# 环节要求\n纯流程'), '# 环节要求\n纯流程');
});

test('模型输出 JSON 尾部带碎片时仍能解析，不让循环退出判断误判为缺字段', async () => {
  const {parseStructured} = await import('../src/v2/schema.js');
  const {readFileSync} = await import('node:fs');
  // 真实运行 e9bfef19 的原始输出片段：data 提前闭合后又续写，整体 JSON.parse 失败。
  const broken = readFileSync(new URL('./fixtures/malformed-review-output.txt', import.meta.url), 'utf8');
  assert.throws(() => JSON.parse(broken), /Unexpected|Extra data/, '夹具必须是真实失配形态');
  const parsed = parseStructured(broken);
  assert.equal(parsed.structured, true, '带尾部碎片的输出必须被修复');
  assert.equal(parsed.data.approved, true, '循环退出字段必须可读');
  assert.equal(parsed.data.verdict, 'pass');
  assert(parsed.repaired);
});

test('括号失配的 JSON 能按最长前缀修复，并保留关键字段', async () => {
  const {parseStructured} = await import('../src/v2/schema.js');
  // 提前闭合后又有碎片：取最长合法前缀
  const text = '{"status":"ok","data":{"approved":true}},"evidence":"x"}';
  const parsed = parseStructured(text);
  assert.equal(parsed.structured, true, '应被修复而不是判为未结构化');
  assert.equal(parsed.data.approved, true);
  assert.equal(parsed.repaired, true);
  assert.equal(parsed.repairStrategy, 'prefix');
});

test('输出被截断时补全括号后解析，不静默丢弃内容', async () => {
  const {parseStructured} = await import('../src/v2/schema.js');
  const truncated = '{"status":"ok","summary":"进行中","data":{"approved":false,"verdict":"needs_revision"';
  const parsed = parseStructured(truncated);
  assert.equal(parsed.structured, true);
  assert.equal(parsed.data.approved, false);
  assert.equal(parsed.repairStrategy, 'close-open');
});

test('无法修复的纯文本仍标记为未结构化，不猜测字段', async () => {
  const {parseStructured} = await import('../src/v2/schema.js');
  const parsed = parseStructured('这次审核我认为可以通过，但没有按契约输出 JSON。');
  assert.equal(parsed.structured, false);
  assert.deepEqual(parsed.data, {});
  assert(parsed.summary.includes('可以通过'));
});
