import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {NativeAgentDriver} from '../src/v2/native.js';
import {normalizeIdentity} from '../src/v2/schema.js';
import {mountRoutes} from '../src/http.js';

const DSH_TOOLS = {
  standard: [{name: 'read', description: '读文件'}, {name: 'write', description: '写文件'}, {name: 'bash', description: '执行命令'}],
  minimal: [{name: 'bash', description: '执行命令'}, {name: 'read_image', description: '看图'}],
};

function fixture(standardTools = DSH_TOOLS.standard) {
  const toolsByPreset = {...DSH_TOOLS, standard: standardTools};
  const log = [];
  let mounted = '';
  const presets = {
    async resolve(id) {
      if (id === undefined) return {id: 'minimal'};
      if (id === 'broken') return {id, broken: 'child plugin failed'};
      if (Object.hasOwn(toolsByPreset, id)) return {id};
      throw new Error(`Unknown agent preset: ${id}`);
    },
    defaultId: 'minimal',
    async list() {
      return [{id: 'standard', name: 'Standard'}, {id: 'minimal', name: 'Minimal'},
        {id: 'broken', name: 'Broken', description: '无法挂载', broken: 'child plugin failed'}];
    },
    async mount(_ctx, id) {
      mounted = id;
      log.push({kind: 'mount', id});
    },
  };
  const agentCtx = {
    tools: {
      schemas: () => toolsByPreset[mounted] ?? [{name: 'bash', description: '执行命令'}],
      restrict: value => log.push({kind: 'restrict', value}),
      guard: fn => log.push({kind: 'guard', fn}),
    },
    systemPrompt: {section: value => log.push({kind: 'section', value})},
  };
  const events = [{seq: 1, type: 'assistant/message', data: {message: {role: 'assistant', content: [{type: 'text', text: '完成'}]}}},
    {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}}];
  const agent = {
    session: {id: 'sess-preset', snapshotEvents: from => events.filter(event => event.seq >= from)},
    options: {provider: 'provider-a', model: 'model-a'},
    send() {},
    async whenIdle() {},
    cancel() {},
  };
  const ctx = {
    get: name => name === 'agentPresets' ? presets : name === 'tools' ? {schemas: () => []} : undefined,
    agents: {
      async create(options) {
        log.push({kind: 'create', options});
        if (options.setup) await options.setup(agentCtx, agent);
        return {agent, dispose: async () => log.push({kind: 'dispose'})};
      },
      async resume(options) {
        log.push({kind: 'resume', options});
        if (options.setup) await options.setup(agentCtx, agent);
        return {agent, dispose: async () => log.push({kind: 'dispose'})};
      },
    },
  };
  return {ctx, log, presets};
}

const parentOn = preset => ({ctx: {get: name => name === 'agentPresets' ? {composedPreset: () => preset} : undefined}});

test('编排会话的验收 Agent 使用标准预设，并按身份授权浏览器操作', async () => {
  const {ctx, log} = fixture([{name: 'dsh_browser_click'}, {name: 'dsh_browser_key'}, {name: 'write'}]);
  const driver = new NativeAgentDriver(ctx);
  await driver.call({prompt: '点击提交', identity: {}, target: {}, tools: ['dsh_browser_click'],
    access: 'read', cwd: '/tmp/project', parent: parentOn('orchestrator')});

  assert.equal(log.find(entry => entry.kind === 'mount')?.id, 'standard');
  assert.deepEqual(log.find(entry => entry.kind === 'restrict')?.value, {deny: ['dsh_browser_key', 'write']});
  const guard = log.find(entry => entry.kind === 'guard').fn;
  assert.equal(guard({name: 'dsh_browser_click'}), undefined);
  assert.match(guard({name: 'dsh_browser_key'}), /不在当前身份授权范围内/);
  assert.equal(await driver.presetFor('orchestrator'), 'standard');
  assert.equal(await driver.presetFor('workflow-executor'), 'standard');
});

test('身份保存 DSH 预设；留空表示继承父会话，更新时保留原值', () => {
  const base = {name: '实现', responsibility: '实现接口', prompt: '只改后端', model: {backend: 'dsh'}, tools: {dsh: ['bash']}};
  assert.equal(normalizeIdentity(base, undefined).preset, '');
  assert.equal(normalizeIdentity({...base, preset: 'standard'}, undefined).preset, 'standard');
  const previous = normalizeIdentity({...base, preset: 'standard'}, undefined);
  assert.equal(normalizeIdentity({...base, id: previous.id}, previous).preset, 'standard');
  assert.equal(normalizeIdentity({...base, id: previous.id, preset: '  minimal  '}, previous).preset, 'minimal');
  assert.throws(() => normalizeIdentity({...base, preset: 'has space'}, undefined), /预设无效/);
});

test('身份未指定预设时继承父会话当前预设，父会话不可用才回退宿主默认', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  await driver.call({prompt: '执行', identity: {preset: ''}, target: {}, tools: ['read'], cwd: '/tmp/project', parent: parentOn('standard')});
  let created = log.find(item => item.kind === 'create');
  assert.equal(created.options.meta.agentPreset, 'standard');
  assert(log.some(item => item.kind === 'mount' && item.id === 'standard'));

  log.length = 0;
  await driver.call({prompt: '执行', identity: {}, target: {}, tools: ['bash'], cwd: '/tmp/project'});
  created = log.find(item => item.kind === 'create');
  assert.equal(created.options.meta.agentPreset, 'minimal');
  assert(log.some(item => item.kind === 'mount' && item.id === 'minimal'));
});

test('身份显式预设优先于父会话，且未知预设明确失败而不是静默无工具', async () => {
  const {ctx, log} = fixture();
  const driver = new NativeAgentDriver(ctx);
  await driver.call({prompt: '执行', identity: {preset: 'minimal'}, target: {}, tools: ['bash'], cwd: '/tmp/project', parent: parentOn('standard')});
  assert.equal(log.find(item => item.kind === 'create').options.meta.agentPreset, 'minimal');

  await assert.rejects(driver.call({prompt: '执行', identity: {preset: 'nope'}, target: {}, tools: [], cwd: '/tmp/project'}),
    /预设不存在：nope/);
});

test('预设清单用于身份表单，工具候选按预设分别采样', async () => {
  const {ctx} = fixture();
  const driver = new NativeAgentDriver(ctx);
  assert.deepEqual((await driver.presetList()).map(item => item.id), ['standard', 'minimal', 'broken']);
  const listed = await driver.presetList();
  assert.equal(listed.find(item => item.id === 'minimal').isDefault, true);
  assert.equal(listed.find(item => item.id === 'standard').isDefault, false);
  assert.equal(listed.find(item => item.id === 'broken').broken, true);

  await driver.sample({preset: 'standard'});
  await driver.sample({preset: 'minimal'});
  assert.deepEqual(driver.schemas({preset: 'standard'}).map(item => item.name), ['bash', 'read', 'write']);
  assert.deepEqual(driver.schemas({preset: 'minimal'}).map(item => item.name), ['bash', 'read_image']);
  // 不传预设时保持旧行为：合并所有已采样预设
  assert.deepEqual(driver.schemas().map(item => item.name), ['bash', 'read', 'read_image', 'write']);
  assert.equal(driver.hasSample('standard'), true);
  assert.equal(driver.hasSample('ptc'), false);
});

test('设置页可读取预设清单，并按预设取工具候选', async () => {
  let handler;
  const calls = [];
  const v2 = {
    async presets() {return [{id: 'standard', name: 'Standard'}, {id: 'minimal', name: 'Minimal', isDefault: true}];},
    async tools(query, preset) {calls.push({query, preset}); return {items: [], total: 0, preset};},
  };
  mountRoutes({get: () => ({requestRejection() {}}), webServer: {register(spec) {handler = spec.handler;}}}, {}, v2);
  const request = async path => {
    const req = Readable.from([]);
    req.url = path; req.method = 'GET'; req.headers = {};
    const result = {};
    await handler(req, {writeHead(code) {result.code = code;}, end(body) {result.body = body ? JSON.parse(body) : undefined;}});
    return result;
  };
  const presets = await request('/dsh-orchestrator/api/v2/presets');
  assert.equal(presets.code, 200);
  assert.deepEqual(presets.body.presets.map(item => item.id), ['standard', 'minimal']);
  const tools = await request('/dsh-orchestrator/api/v2/tools?preset=standard&query=ba');
  assert.equal(tools.code, 200);
  assert.deepEqual(calls, [{query: 'ba', preset: 'standard'}]);
  assert.equal(tools.body.preset, 'standard');
});
test('继承预设时按父会话实际预设校验工具，避免启动通过、运行期才被拒', async () => {
  const {OrchestratorV2} = await import('../src/v2/index.js');
  const {ctx} = fixture();
  const driver = new NativeAgentDriver(ctx);
  const service = {native: driver, presets: () => driver.presetList()};
  const entries = [{identity: {name: '开发', preset: '', tools: {dsh: ['write']}}, access: 'write'}];
  await assert.rejects(OrchestratorV2.prototype.preflightTools.call(service, {}, entries, {backend: 'dsh'}, parentOn('minimal')),
    /工具不在 DSH 预设 minimal 中：write/);
  await OrchestratorV2.prototype.preflightTools.call(service, {}, entries, {backend: 'dsh'}, parentOn('standard'));
  await OrchestratorV2.prototype.preflightTools.call(service, {}, entries.map(entry => ({
    ...entry, identity: {...entry.identity, preset: 'workflow-executor'},
  })), {backend: 'dsh'}, parentOn('orchestrator'));

  const explicit = [{identity: {name: '开发', preset: 'broken', tools: {dsh: []}}, access: 'write'}];
  await assert.rejects(OrchestratorV2.prototype.preflightTools.call(service, {}, explicit, {backend: 'dsh'}, parentOn('standard')),
    /无法挂载/);
});
