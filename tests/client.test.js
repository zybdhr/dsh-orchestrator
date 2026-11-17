import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function harness(state, {sidebar = true, hitNode = '', runEffects = false, fetchImpl, configInitialForm, identityInitialForm,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout} = {}) {
  const hooks = new Map();
  const dispatched = [];
  const opened = [];
  const registered = [];
  const effects = [];
  let frame;
  const React = {Fragment: Symbol('fragment'), createElement: (type, props, ...children) => ({type, props: {...props, children}}),
    useState(initial) {
      const index = frame.index++, values = frame.values;
      if (!(index in values)) {
        const isConfig = frame.component === 'ConfigPage';
        const isIdentity = frame.component === 'IdentitiesPage';
        if (isIdentity && index === 1 && identityInitialForm !== undefined) values[index] = identityInitialForm;
        else if (isConfig && index === 0 && configInitialForm !== undefined) values[index] = configInitialForm;
        else values[index] = initial === null ? state : initial;
      }
      return [values[index], value => {values[index] = typeof value === 'function' ? value(values[index]) : value;}];
    }, useRef(initial) {const [ref] = React.useState({current: initial}); return ref;}, useEffect(effect) {if (runEffects) effects.push(effect);}};
  let descriptor;
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), {window: {__ModuleLoader__: {load: d => {descriptor = d;}}, dispatchEvent: event => dispatched.push(event), innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {}},
    document: {hidden: false, addEventListener() {}, removeEventListener() {}, elementFromPoint: () => hitNode ? {closest: () => ({dataset: {nodeId: hitNode}})} : null},
    CustomEvent: class {constructor(type, init) {this.type = type; this.detail = init.detail;}},
    fetch: fetchImpl ?? (() => Promise.reject(new Error('fetch not configured'))),
    AbortController: class {constructor() {this.signal = {}; } abort() {}},
    setTimeout: setTimeoutImpl, clearTimeout: clearTimeoutImpl, console});
  assert.equal(descriptor.id, 'dsh-local-orchestrator');
  const plugin = descriptor.factory(name => {assert.equal(name, 'react'); return React;});
  const slots = [];
  const ctx = {slots: {inject(_name, cb) {cb();}, register(options, component) {slots.push({options, component}); return () => {};}}};
  if (sidebar) {
    ctx.effect = fn => {const dispose = fn(); assert.equal(typeof dispose, 'function');};
    ctx.sidebarRightTabs = {register: options => {registered.push(options); return () => {};}};
    ctx.sidebarRight = {openTabIn: (sessionId, kind) => opened.push({sessionId, kind})};
  }
  plugin.apply(ctx);
  const expected = ['settings.section', ...(sidebar ? ['sidebar.right.pane.tab', 'sidebar.right.pane.tab', 'tool.call.toolview'] : []), 'conversation.input.dock'];
  assert.deepEqual(slots.map(s => s.options.name), expected);
  let tree;
  let focusedElement;
  function descendants(node, predicate, out = []) {
    if (node == null || typeof node !== 'object') return out;
    if (Array.isArray(node)) {node.forEach(child => descendants(child, predicate, out)); return out;}
    if (predicate(node)) out.push(node);
    if (node.props?.children !== undefined) descendants(node.props.children, predicate, out);
    return out;
  }
  function resolve(node, path = 'root') {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, index) => resolve(child, `${path}/${child?.props?.key ?? index}`));
    if (typeof node.type === 'function') {
      if (!hooks.has(path)) hooks.set(path, []);
      frame = {index: 0, values: hooks.get(path), path, component: node.type.name};
      return resolve(node.type(node.props), `${path}/${node.type.name || 'component'}`);
    }
    const resolved = {...node, props: {...node.props, children: resolve(node.props.children, `${path}/children`)}};
    if (resolved.props.ref && typeof resolved.props.ref === 'object') {
      resolved.props.ref.current = {
        clientHeight: 0,
        scrollTop: 0,
        style: {},
        focus() {focusedElement = resolved;},
        getBoundingClientRect() {return {width: 180, left: 12, right: 192, top: 24, bottom: 52};},
        showPopover() {},
        hidePopover() {},
        contains() {return false;},
        scrollIntoView() {},
        querySelectorAll(selector) {
          const buttons = descendants(resolved, child => child.type === 'button' && (!selector.includes('[aria-pressed="true"]') || child.props['aria-pressed'] === true));
          return buttons.map(button => ({
            offsetTop: 0,
            offsetHeight: 0,
            focus() {focusedElement = button;},
            click() {button.props.onClick?.();},
            scrollIntoView() {},
          }));
        },
        querySelector(selector) {
          return this.querySelectorAll(selector)[0] ?? null;
        },
      };
    }
    return resolved;
  }
  function render(node) {tree = resolve(node); return content(tree);}
  function content(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(content).join('\n');
    return node.type === 'style' ? '' : content(node.props.children);
  }
  function visibleContent(node = tree) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(visibleContent).join('\n');
    if (node.type === 'style') return '';
    if (node.type === 'details' && node.props.open !== true) {
      const children = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
      return visibleContent(children.find(child => child?.type === 'summary'));
    }
    return visibleContent(node.props.children);
  }
  function collect(predicate, node, out = []) {
    if (arguments.length === 1) node = tree;
    if (node == null || typeof node !== 'object') return out;
    if (Array.isArray(node)) {node.forEach(child => collect(predicate, child, out)); return out;}
    if (predicate(node)) out.push(node);
    if (node.props?.children !== undefined) collect(predicate, node.props.children, out);
    return out;
  }
  function click(predicate) {
    const button = collect(node => node.type === 'button' && predicate(node))[0];
    assert(button, '找不到目标按钮'); button.props.onClick();
  }
  async function clickAsync(predicate) {
    const button = collect(node => node.type === 'button' && predicate(node))[0];
    assert(button, '找不到目标按钮'); return button.props.onClick();
  }
  async function flushEffects() {
    const pending = effects.splice(0);
    for (const effect of pending) effect();
    for (let index = 0; index < 6; index++) await Promise.resolve();
  }
  return {React, slots, render, collect, click, clickAsync, flushEffects, content, visibleContent, dispatched, opened, registered,
    getFocusedElement: () => focusedElement};
}

function liveDetailFixture(calls, {runStatus = 'running'} = {}) {
  const run = {id: 'process-output-run', owner: 'owner', workflowId: 'flow', workflowName: '实时输出', status: runStatus,
    goal: '检查 Agent 实时输出', executions: calls.length,
    workflow: {nodes: [{id: 'work', type: 'stage', title: '调查阶段'}]},
    identities: [{id: 'worker', name: '调查 Agent', model: {backend: 'claude-code', model: 'deepseek-stale-model'}}],
    nodes: {work: {state: 'running', items: [{id: 'item-live', identityId: 'worker', duties: '调查项目情况', state: 'running'}]}},
    calls: calls.map((call, index) => ({id: call.id || `call-${index}`, nodeId: 'work', itemId: 'item-live', identityId: 'worker',
      backend: 'claude-code', model: 'DeepSeek stale model', status: 'running', output: '', ...call})), events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);
  selectRunStage(f, '调查阶段');
  f.render(page);
  return {f, page, run};
}

function agentProcessFixture({items, calls, runStatus = 'running'} = {}) {
  const identities = [...new Map(items.map(item => [item.identityId, item.identityId])).keys()]
    .map(id => ({id, name: id === 'agent-a' ? 'Agent 甲' : id === 'agent-b' ? 'Agent 乙' : id, model: {backend: 'dsh'}}));
  const run = {id: 'process-run', owner: 'owner', workflowId: 'flow', workflowName: '工具流程', status: runStatus,
    goal: '验证工具调用详情', executions: calls.length,
    workflow: {nodes: [{id: 'work', type: 'stage', title: '调查阶段'}]}, identities,
    nodes: {work: {state: 'running', items}},
    calls: calls.map(call => ({nodeId: 'work', backend: 'dsh', status: 'running', ...call})), events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);
  selectRunStage(f, '调查阶段');
  f.render(page);
  return {f, page, run};
}

function selectRunStage(f, title) {
  const button = f.collect(node => node.type === 'button' && node.props['aria-label'] === `查看阶段 ${title}`)[0];
  assert(button, `找不到阶段按钮：${title}`);
  button.props.onClick();
}

function findCombo(f, {label, value, within} = {}) {
  const predicate = node => node.type === 'button' && node.props.role === 'combobox' &&
    (!label || node.props['aria-label'] === label) && (value === undefined || String(node.props.value) === String(value));
  return (within ? f.collect(predicate, within) : f.collect(predicate))[0];
}

function findLabelField(f, text) {
  return f.collect(node => node.type === 'label' && node.props.children?.[0] === text)[0];
}

function openCombo(f, page, options = {}) {
  let control = findCombo(f, options);
  assert(control, `找不到下拉触发按钮：${options.label ?? options.within?.props?.['aria-label'] ?? '未命名下拉框'}`);
  if (control.props['aria-expanded'] !== true) {
    control.props.onClick();
    f.render(page);
    control = findCombo(f, options);
  }
  const menu = f.collect(node => node.props?.role === 'listbox' && node.props.id === control.props['aria-controls'])[0];
  assert(menu, '下拉触发按钮打开对应选项列表');
  return f.collect(node => node.type === 'button' && node.props.role === 'option', menu);
}

function chooseCombo(f, page, value, options = {}) {
  const option = openCombo(f, page, options).find(node => String(node.props['data-value']) === String(value));
  assert(option, `找不到下拉选项：${value}`);
  option.props.onClick();
  f.render(page);
  return findCombo(f, options);
}

test('设置收敛为三个主分页，不含可用的手动运行入口', () => {
  const workflow = {id: 'flow-1', name: '默认开发流程', nodes: [], edges: [], viewport: {x: 0, y: 0, scale: 1}, nodeCount: 0};
  const state = {identities: [], workflows: [workflow], runs: [], config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 60, taskTimeoutMs: 600000, executionMode: 'protocol'},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}, tools: {items: [], total: 0}, capabilities: [], legacy: {},
    id: workflow.id, name: workflow.name, nodes: [], edges: [], viewport: workflow.viewport};
  const f = harness(state, {sidebar: true});
  assert.deepEqual(f.registered.map(tab => tab.kind), ['dsho-workflow-preview', 'dsho-run-records']);
  assert.deepEqual(f.slots.filter(slot => slot.options.key === 'dsh-orchestrator').map(slot => slot.options.name), []);
  const tab = f.slots.find(slot => slot.options.name === 'settings.section');
  const page = f.React.createElement(tab.component);
  const text = f.render(page);
  for (const label of ['工作流', '身份库', '执行环境']) assert(text.includes(label), label);
  assert.deepEqual(f.collect(node => node.type === 'button' && node.props.role === 'tab').map(node => node.props['aria-selected']),
    [true, false, false]);
  // 手动运行页与会话选择已移除：不出现“所属会话”，也没有“进入运行”按钮
  assert(!text.includes('所属会话'), '不再展示会话选择');
  assert(!text.includes('进入运行'), '不再提供跳转运行入口');
  assert.deepEqual(f.collect(node => node.type === 'button' && f.content(node) === '运行'), [], '没有“运行”切换');
  assert.equal(f.collect(node => node.props?.className?.split(' ').includes('dsho-v2page')).length, 4);
});

test('运行策略不提供 CLI 执行方式选择', () => {
  const workflow = {id: 'flow-1', name: '默认开发流程', nodes: [], edges: [], viewport: {x: 0, y: 0, scale: 1}, nodeCount: 0};
  const config = {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 60, taskTimeoutMs: 600000, stallTimeoutMs: 300000,
    executionMode: 'protocol', sessionTools: 'monitor'};
  const state = {identities: [], workflows: [workflow], runs: [], config,
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}, tools: {items: [], total: 0}, capabilities: [], legacy: {},
    id: workflow.id, name: workflow.name, nodes: [], edges: [], viewport: workflow.viewport};
  const f = harness(state, {sidebar: true, configInitialForm: {...config}});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '执行环境');
  const environment = f.render(page);
  assert(environment.includes('刷新模型与能力'));
  assert(!environment.includes('统一模型列表'));
  f.click(node => node.type === 'button' && f.content(node) === '运行策略');
  const text = f.render(page);
  assert(text.includes('编排会话工具'), '其他运行策略仍然显示');
  assert(!text.includes('CLI 执行方式'));
  assert(!text.includes('可见终端'));
  assert(!text.includes('DSH 原生执行核验'));
});

test('身份库为左侧矮长条堆叠、右侧常驻详情，点击长条切换而不整页跳转', () => {
  const state = {id: 'flow', name: '身份布局', nodes: [], edges: [], workflows: [], runs: [], config: {}, tools: {items: []}, capabilities: [],
    identities: [
      {id: 'id-a', name: '需求分析', responsibility: '澄清目标', prompt: '先问清楚再动手', model: {backend: 'codex', model: 'gpt-6.1-sol', alias: '', reasoningEffort: 'medium'}, tools: {}},
      {id: 'id-b', name: '后端实现', responsibility: '实现接口', prompt: '只改后端', model: {backend: 'claude-code', model: 'fable', alias: '', reasoningEffort: ''}, tools: {claude: {access: 'write'}}},
    ],
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}};
  const f = harness(state, {sidebar: true, identityInitialForm: null});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '身份库');
  const text = f.render(page);
  // 左右两栏并存，列表与详情同屏
  assert(f.collect(node => node.props?.className === 'dsho-identity-body').length === 1);
  assert(f.collect(node => node.props?.className === 'dsho-identity-rail').length === 1);
  assert(f.collect(node => node.props?.className === 'dsho-identity-detail').length === 1);
  // 每个身份是一条矮长条
  const chips = f.collect(node => node.type === 'button' && node.props?.className?.includes('dsho-identity-chip'));
  assert.equal(chips.length, 2);
  assert.deepEqual(chips.map(node => node.props['data-identity-id']), ['id-a', 'id-b']);
  // 默认展示第一条的详情；编辑表单此时只以 display:none 隐藏，不构成可见页面
  assert(text.includes('先问清楚再动手'));
  const pages = f.collect(node => node.props?.className?.split(' ').includes('dsho-v2page-identities'));
  assert.equal(pages.length, 1);
  assert.equal(pages[0].props.style.display, 'flex');
  // 编辑器同样挂在页面里，只有在编辑态才切到 display:flex
  const editor = f.collect(node => node.props?.className === 'dsho-identity-editor')[0];
  assert(editor);
  assert.equal(editor.props.style?.display, undefined, '浏览态不应展开整页编辑器');
  // 点第二条长条即切换右侧详情：f.collect / f.content 读取最近一次 render 的树。
  f.click(node => node.props?.['data-identity-id'] === 'id-b');
  const switched = f.render(page);
  assert(switched.includes('只改后端'), '切换后详情展示第二条身份');
  const active = f.collect(node => node.type === 'button' && node.props?.className?.includes('is-active'));
  assert(active.length >= 1, '有长条处于选中态');
  assert.equal(active.at(-1)?.props['data-identity-id'], 'id-b');
  assert(switched.includes('身份库'));
  // 详情区提供编辑入口（点击后进入完整表单）；入口由详情组件渲染，带 onEdit 回调。
  const hosts = f.collect(node => node.type === 'div' && node.props?.className === 'dsho-identity-detail');
  assert(hosts.length >= 1, '右侧详情容器存在');
  assert(f.collect(node => node.props?.className === 'dsho-identity-overview').every(node => typeof node === 'object'));
});

function readOnlyFixture() {
  const nodes = [
    {id: 'work', type: 'stage', title: '后端检查', x: 20, y: 30, identities: [{identityId: 'backend', duties: '核对接口'}],
      requirements: {input: '接口清单', output: '检查报告', completion: '报告可核对'}},
    {id: 'end', type: 'end', title: '结束', x: 20, y: 240}];
  const edges = [{id: 'edge-1', from: 'work', to: 'end'}];
  const state = {id: 'flow', name: '只读预览', nodes, edges,
    workflows: [{id: 'flow', name: '只读预览', nodes, edges, nodeCount: 2, status: 'ready', viewport: {x: 0, y: 0, scale: 1}}],
    identities: [{id: 'backend', name: '后端 Agent', responsibility: '核对接口', prompt: '', model: {backend: 'dsh'}, tools: {}}],
    runs: [], config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 40, taskTimeoutMs: 600000, executionMode: 'protocol', routes: {}},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}, tools: {items: [], total: 0}, capabilities: []};
  const f = harness(state, {sidebar: true});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  // 状态按渲染路径缓存，必须先渲染一次让组件拿到 draft，再按固定顺序查询。
  f.render(page);
  // 每次查询前先渲染，保证 tree 反映当前状态；collect 默认读取最近一次 render 的树。
  const fresh = () => f.render(page);
  const find = predicate => {fresh(); return f.collect(predicate);};
  const node = () => find(n => n.props?.['data-node-id'] === 'work').at(-1);
  const canvas = () => find(n => n.props?.className === 'dsho-canvas').at(-1);
  const viewport = () => find(n => n.props?.['data-flow-viewport']).at(-1);
  return {...f, node, canvas, viewport};
}

test('只读流程图没有端口、连线编辑、结构编辑和节点拖动，Delete 不改变结构',()=>{
  const f=readOnlyFixture(),before=f.node().props.transform;
  assert.equal(f.node().props.onPointerMove,undefined);
  f.node().props.onPointerDown({stopPropagation(){}});
  f.node().props.onKeyDown({key:'Delete'});f.render();
  assert.equal(f.node().props.transform,before);
  assert.equal(f.collect(n=>n.props?.['data-port']).length,0);
  for(const edge of f.collect(n=>n.props?.['data-edge-id'])){
    assert.equal(edge.props.onClick,undefined);assert.equal(edge.props.onKeyDown,undefined);
  }
  // 结构不变的关键断言：没有端口、连线无编辑回调、没有结构编辑入口。
  for(const label of ['断开连接','添加下游环节','撤销','重做','自动布局']) assert(!f.render().includes(label));
});

test('平移和缩放只改变视口，不移动节点、不改变连线、不产生待保存修改',()=>{
  const f=readOnlyFixture(),before=f.node().props.transform;
  const edge=()=>f.collect(n=>n.type==='path'&&n.props.markerEnd)[0].props.d;
  const beforeEdge=edge(),canvas=f.canvas();
  canvas.props.onPointerDown({button:0,clientX:0,clientY:0,target:{closest:()=>null},currentTarget:{setPointerCapture(){}},pointerId:1});
  canvas.props.onPointerMove({clientX:100,clientY:60});f.render();f.canvas().props.onPointerUp();f.render();
  assert.equal(f.viewport().props.transform,'translate(100 60) scale(1)');
  f.click(n=>n.props['aria-label']==='放大画布');f.render();
  assert.equal(f.node().props.transform,before);assert.equal(edge(),beforeEdge);
  assert(f.viewport().props.transform.endsWith('scale(1.2)'));
  assert.equal(f.collect(n=>n.type==='button'&&f.content(n)==='已保存')[0].props.disabled,true);
});

test('点击节点只查看身份、职责和产物要求，信息面板没有可编辑字段',()=>{
  const f=readOnlyFixture();
  f.node().props.onClick({stopPropagation(){}});   // 点击设置选中节点
  f.node();                                        // 触发最新渲染（组件状态按路径缓存）
  const panel=f.collect(n=>n.type==='aside'&&n.props['aria-label']==='环节信息（只读）')[0];
  assert(panel);assert(f.content(panel).includes('后端 Agent'));assert(f.content(panel).includes('检查报告'));
  assert(f.content(panel).includes('完成后 → 结束'), '流程说明仍保留在侧栏');
  const svg=f.collect(n=>n.type==='svg'&&n.props?.['aria-label']==='SVG 工作流程')[0];
  const canvasText=f.collect(n=>n.type==='text',svg).map(f.content).join('\n');
  assert(canvasText.includes('后端 Agent'), '画布节点显示身份名称');
  assert(canvasText.includes('只读'), '画布节点保留权限标记');
  assert(!canvasText.includes('负责 Agent'));
  assert(!canvasText.includes('分工 Agent'));
  assert(!canvasText.includes('完成后 → 结束'), '画布节点不显示流程说明');
  assert.equal(f.collect(n=>['input','textarea','select'].includes(n.type),panel).length,0);
  assert(!f.content(panel).includes('删除节点'));
});

test('新工作流记录按阶段和实例展开真实调用，隔离其他会话且不挂载配置编辑器', () => {
  const run = {id: 'r1', owner: 'owner', workflowId: 'flow', workflowName: '登录开发', status: 'completed', goal: '交付登录功能', executions: 1,
    workflow: {nodes: [{id: 'dev', title: '开发阶段', type: 'stage', maxConcurrency: 2}]},
    identities: [{id: 'developer', name: '开发者', prompt: '只完成分配职责', model: {backend: 'dsh'}}],
    nodes: {dev: {state: 'completed', items: [{id: 'item1', identityId: 'developer', duties: '登录接口', state: 'completed', output: '最终交付'}]}},
    calls: [{id: 'call1', nodeId: 'dev', itemId: 'item1', identityId: 'developer', backend: 'dsh', model: '真实模型', status: 'completed',
      input: '真实发送要求', output: '真实交付结果', toolCalls: [{name: 'read', input: {path: '/project/main.js'}}]}], events: []};
  const state = {...run, runs: [run, {id: 'other', owner: 'someone-else', workflowId: 'secret', workflowName: '其他会话私有流程'}]};
  const f = harness(state), tab = f.slots.find(s => s.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  const text = f.render(page);
  assert(text.includes('第 1 次工作流')); assert(text.includes('开发阶段'));
  assert(!text.includes('其他会话私有流程')); assert(text.includes('真实交付结果'));
  assert.equal(f.collect(n => n.props?.className === 'dsho-monitor-workspace').length, 1);
  assert.equal(f.collect(n => n.props?.className === 'dsho-agent-table').length, 0);
  selectRunStage(f, '开发阶段');
  const details = f.render(page);
  for (const evidence of ['真实交付结果', '真实模型', 'read']) assert(details.includes(evidence), evidence);
  assert(!details.includes('真实发送要求'), '不展示调用提示正文');
  assert(!details.includes('登录接口'), '不展示工作项职责');
  assert(!details.includes('只完成分配职责'), '不展示身份提示词');
  assert(!details.includes('其他会话私有流程'));
  const toolbar = f.collect(n => n.props?.className === 'dsho-agent-toolbar')[0];
  assert(toolbar);
  assert.equal(f.collect(n => n.props?.className?.includes('dsho-agent-field'), toolbar).length, 4);
});

test('运行中的实例详情直接显示实时输出，并采用本次实际模型', () => {
  const run = {id: 'live-run', owner: 'owner', workflowId: 'flow', workflowName: '实时执行', status: 'running', goal: '检查实时状态', executions: 1,
    workflow: {nodes: [{id: 'work', type: 'stage', title: '执行阶段'}]},
    identities: [{id: 'worker', name: '执行 Agent', model: {backend: 'claude-code', model: 'deepseek-v4.1-flash-1017'}}],
    nodes: {work: {state: 'running', items: [{id: 'item-live', identityId: 'worker', duties: '完成当前工作', state: 'running'}]}},
    calls: [{id: 'call-live', nodeId: 'work', itemId: 'item-live', identityId: 'worker', backend: 'claude-code',
      model: 'DeepSeek-V4.1-Flash', status: 'running', output: '', live: {phase: 'responding', model: 'actual-live-model',
        text: 'Partial stream before final result', tools: [{id: 'tool-live', name: 'browser_click', status: 'running'}],
        lastActivityAt: '2026-11-01T12:00:00.000Z'}}], events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);
  selectRunStage(f, '执行阶段');
  const details = f.render(page);
  const detail = f.collect(node => node.props?.['aria-label'] === 'Agent 实例详情')[0];
  assert(detail, '运行详情仍包含 Agent 实例详情');
  assert(details.includes('实时输出'));
  assert(details.includes('browser_click'));
  assert(details.includes('actual-live-model'));
  assert(!details.includes('DeepSeek-V4.1-Flash'));
  const panel = f.collect(node => node.props?.['aria-label'] === 'Agent 实时活动')[0];
  assert(panel);
  assert.equal(f.content(f.collect(node => node.type === 'h4', panel)[0]), '实时输出');
  assert(f.visibleContent(panel).includes('Partial stream before final result'), '运行中的正文默认可见');
  assert.equal(f.collect(node => node.type === 'summary' && f.content(node) === '过程输出', panel).length, 0,
    '运行中的正文不放在折叠的过程输出面板中');
  assert.equal(f.collect(node => node.type === 'dialog' && node.props?.['aria-label'] === '子代理终端').length, 0,
    '运行详情不包含子代理终端弹窗');
  assert.deepEqual(f.collect(node => node.type === 'button' && /终端|接管|重试启动/.test(f.content(node))), [],
    '运行详情不提供终端、接管或重试启动按钮');
});

test('已完成调用的重复实时文本只保留默认折叠的成果卡片', () => {
  const output = '最终成果：唯一交付文本';
  const {f} = liveDetailFixture([{id: 'call-complete', status: 'completed', output,
    live: {phase: 'completed', text: output, tools: []}}], {runStatus: 'completed'});
  const detail = f.collect(node => node.props?.['aria-label'] === 'Agent 实例详情')[0];
  const result = f.collect(node => node.props?.['aria-label'] === '环节成果', detail)[0];

  assert(result, '已保存成果仍然显示');
  assert.equal(result.type, 'details');
  assert.notEqual(result.props.open, true, '成果卡片默认折叠');
  assert(f.visibleContent(result).includes('阶段成果'));
  assert(f.visibleContent(result).includes(output), '折叠摘要显示成果预览');
  assert(f.content(result).includes(output), '展开内容保留完整成果');
  assert.equal(f.collect(node => node.props?.['aria-label'] === 'Agent 实时活动', detail).length, 0,
    '与最终成果重复的实时文本不再生成过程面板');
});

test('已完成调用的成果前缀与结果混合时过程区只保留进展', () => {
  const progress = '已检查依赖并完成实现。';
  const output = '最终成果：测试通过';
  const {f} = liveDetailFixture([{id: 'call-complete', status: 'completed', output,
    live: {phase: 'completed', text: `${progress}\n\n${output}`, tools: []}}], {runStatus: 'completed'});
  const detail = f.collect(node => node.props?.['aria-label'] === 'Agent 实例详情')[0];
  const panel = f.collect(node => node.props?.['aria-label'] === 'Agent 实时活动', detail)[0];
  const result = f.collect(node => node.props?.['aria-label'] === '环节成果', detail)[0];

  assert(panel);
  assert.equal(f.content(f.collect(node => node.type === 'h4', panel)[0]), '执行过程');
  assert.equal(f.collect(node => node.type === 'summary' && f.content(node) === '过程输出', panel).length, 1);
  const processRaw = f.collect(node => node.type === 'pre', panel)[0];
  assert(processRaw);
  assert.equal(f.content(processRaw), progress, '过程记录移除与阶段成果重复的部分');
  assert(!f.content(panel).includes(output), '结果文本只保留在阶段成果中');
  assert(result);
  assert.notEqual(result.props.open, true, '成果卡片默认折叠');
  assert(f.visibleContent(result).includes(output), '成果预览在折叠状态下可见');
  assert(f.content(result).includes(output), '完整成果可在卡片中展开');
});

test('空阶段成果不生成成果卡片', () => {
  const {f} = liveDetailFixture([{id: 'call-empty', status: 'completed', output: '', live: {phase: 'completed', text: '', tools: []}}],
    {runStatus: 'completed'});
  const detail = f.collect(node => node.props?.['aria-label'] === 'Agent 实例详情')[0];
  assert.equal(f.collect(node => node.props?.['aria-label'] === '环节成果', detail).length, 0);
});

test('只读画布展示简称与连线，并支持键盘导航和 Agent 详情', () => {
  const longStageTitle = '长标题'.repeat(40);
  const nodes = [
    {id: 'start', type: 'start', title: '开始'},
    {id: 'analysis', type: 'stage', title: '准备阶段'},
    {id: 'route', type: 'condition', title: '选择分支', sourceId: 'join', defaultBranchId: 'yes',
      branches: [{id: 'yes', label: '通过', path: 'data.ready', op: 'truthy'}, {id: 'no', label: '补充', path: 'data.ready', op: 'falsy'}]},
    {id: 'parallel-a', type: 'stage', title: '并行阶段甲', shortTitle: '并行甲'},
    {id: 'parallel-b', type: 'stage', title: '并行阶段乙'},
    {id: 'join', type: 'join', title: '汇合阶段'},
    {id: 'loop', type: 'loop', title: '返工循环', bodyEntryId: 'body', exitSourceId: 'body-review', exitPath: 'data.ready', exitOp: 'truthy', maxIterations: 2},
    {id: 'body', type: 'stage', title: '循环体'},
    {id: 'body-review', type: 'stage', title: '循环审核'},
    {id: 'end', type: 'end', title: longStageTitle},
  ];
  const edges = [
    {id: 'edge-start-analysis', from: 'start', to: 'analysis'},
    {id: 'edge-analysis-a', from: 'analysis', to: 'parallel-a'},
    {id: 'edge-analysis-b', from: 'analysis', to: 'parallel-b'},
    {id: 'edge-a-join', from: 'parallel-a', to: 'join'},
    {id: 'edge-b-join', from: 'parallel-b', to: 'join'},
    {id: 'edge-join-route', from: 'join', to: 'route'},
    {id: 'edge-route-loop', from: 'route', to: 'loop', branchId: 'yes'},
    {id: 'edge-route-end', from: 'route', to: 'end', branchId: 'no'},
    {id: 'edge-loop-body', from: 'loop', to: 'body'},
    {id: 'edge-body-review', from: 'body', to: 'body-review'},
    {id: 'edge-body-loop', from: 'body-review', to: 'loop'},
    {id: 'edge-loop-end', from: 'loop', to: 'end'},
  ];
  const duties = 'DUTY_SECRET_' + '详细职责与内部任务说明 '.repeat(20);
  const run = {id: 'stage-tree-run', owner: 'owner', workflowId: 'flow', workflowName: '阶段树验收', status: 'running',
    goal: '验证阶段导航', executions: 2, workflow: {nodes, edges},
    identities: [
      {id: 'agent-a', name: 'Agent 甲', prompt: 'IDENTITY_PROMPT_SECRET', model: {backend: 'claude-code', model: 'configured-model'}},
      {id: 'agent-b', name: 'Agent 乙', prompt: 'SECOND_PROMPT_SECRET', model: {backend: 'codex', model: 'configured-model-b'}},
    ],
    nodes: {
      start: {state: 'completed', items: []}, analysis: {state: 'completed', items: []}, route: {state: 'pending', items: []},
      'parallel-a': {state: 'running', items: [
        {id: 'item-a', access: 'read', identityId: 'agent-a', duties, state: 'running'},
        {id: 'item-b', access: 'write', identityId: 'agent-b', duties, state: 'running'},
        {id: 'item-c', identityId: 'agent-a', duties, state: 'running'},
      ]},
      'parallel-b': {state: 'pending', items: []}, join: {state: 'pending', items: []},
      loop: {state: 'pending', items: []}, body: {state: 'pending', items: []}, 'body-review': {state: 'pending', items: []}, end: {state: 'pending', items: []},
    },
    calls: [
      {id: 'call-a', nodeId: 'parallel-a', itemId: 'item-a', identityId: 'agent-a', backend: 'claude-code', model: 'stale-a', status: 'running',
        live: {phase: 'responding', model: 'actual-model-a', text: '甲的初始实时文本', tools: []}},
      {id: 'call-b', nodeId: 'parallel-a', itemId: 'item-b', identityId: 'agent-b', backend: 'codex', model: 'stale-b', status: 'running',
        live: {phase: 'responding', model: 'actual-model-b', text: '乙的初始实时文本', tools: []}},
    ], events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);

  const tree = f.collect(node => node.type === 'nav' && node.props?.className?.split(' ').includes('dsho-stage-tree'))[0];
  assert(tree);
  const links = f.collect(node => node.type === 'g' && node.props?.['data-edge-id'], tree);
  assert.deepEqual(links.map(link => link.props['data-edge-id']).sort(), edges.map(edge => edge.id).sort());
  const returnLink = links.find(link => link.props['data-edge-id'] === 'edge-body-loop');
  assert.equal(returnLink.props['data-direction'], 'return');
  assert.equal(returnLink.props['data-route'], 'return');
  assert.equal(links.find(link => link.props['data-edge-id'] === 'edge-loop-end').props['data-route'], 'exit');
  assert.equal(links.find(link => link.props['data-edge-id'] === 'edge-route-end').props['data-route'], 'branch');

  let stageButtons = f.collect(node => node.type === 'button' && node.props?.['data-stage-id'], tree);
  assert.equal(stageButtons.length, nodes.length);
  const stageButton = id => stageButtons.find(button => button.props['data-stage-id'] === id);
  const percent = (id, axis) => {
    const value = stageButton(id).props.style[axis];
    assert.match(value, /^\d+(?:\.\d+)?%$/, `${id} ${axis} 使用百分比坐标`);
    return Number.parseFloat(value);
  };
  const [, viewTop, , viewHeight] = f.collect(node => node.type === 'svg', tree)[0].props.viewBox.split(' ').map(Number);
  const exitPath = f.collect(node => node.type === 'path', links.find(link => link.props['data-route'] === 'exit'))[0].props.d;
  const exitStartY = Number(exitPath.split(' ')[1]);
  const loopBottom = viewTop + viewHeight * (percent('loop', 'top') + percent('loop', 'height')) / 100;
  assert(Math.abs(exitStartY - loopBottom) < 0.001, '退出线与设置画布一致，从循环节点分出');
  const returnPath = f.collect(node => node.type === 'path', returnLink)[0].props.d;
  const returnEndY = Number(returnPath.split(' ').at(-1));
  assert(Math.abs(returnEndY - (viewTop + viewHeight * percent('loop', 'top') / 100)) < 0.001, '返工线接回循环节点');
  for (const button of stageButtons) {
    assert.match(button.props.style.left, /^\d+(?:\.\d+)?%$/);
    assert.match(button.props.style.top, /^\d+(?:\.\d+)?%$/);
  }
  assert.equal(percent('parallel-a', 'top'), percent('parallel-b', 'top'), '并行节点位于同一行');
  assert.notEqual(percent('parallel-a', 'left'), percent('parallel-b', 'left'), '并行节点使用不同的横向位置');
  const autoShortTitle = `${Array.from(longStageTitle).slice(0, 9).join('')}…`;
  assert.equal(Array.from(autoShortTitle).length, 10);
  assert.equal(f.content(stageButton('parallel-a')).trim(), '并行甲', '优先显示保存的简称');
  assert.equal(f.content(stageButton('end')).trim(), autoShortTitle, '长标题自动截为十个字符并保留省略号');
  assert(!f.content(stageButton('end')).includes(longStageTitle));
  assert.equal(stageButton('end').props['aria-label'], `查看阶段 ${longStageTitle}`);
  for (const button of stageButtons) {
    assert.equal(button.props.type, 'button');
    assert.equal(button.props['aria-label'], `查看阶段 ${nodes.find(node => node.id === button.props['data-stage-id']).title}`);
    assert.equal(typeof button.props.onKeyDown, 'function');
    assert.equal(typeof button.props.onClick, 'function');
  }
  const selectedStage = stageButtons.find(button => button.props['aria-pressed'] === true);
  assert.equal(selectedStage.props['data-stage-id'], 'parallel-a');

  const workspace = () => f.collect(node => node.props?.className === 'dsho-monitor-workspace')[0];
  assert(workspace());
  assert(f.content(workspace()).includes('并行阶段甲'));
  assert.equal(f.collect(node => node.props?.className === 'dsho-agent-table').length, 0);
  const toolbar = f.collect(node => node.props?.className === 'dsho-agent-toolbar', workspace())[0];
  assert(toolbar);
  assert.equal(f.collect(node => node.props?.className?.includes('dsho-agent-field'), toolbar).length, 4);
  const picker = findCombo(f, {label: '选择 Agent 实例', within: toolbar});
  assert(picker);
  assert.equal(picker.props.value, 'item-a', '默认选择当前正在运行的 Agent');
  assert.equal(f.collect(node => node.props?.['data-access'] === 'read', toolbar).length, 1);
  const options = openCombo(f, page, {label: '选择 Agent 实例'});
  assert.deepEqual(options.map(option => option.props['data-value']), ['item-a', 'item-b', 'item-c']);
  assert.deepEqual(options.map(option => option.props['aria-selected']), [true, false, false]);
  assert.equal(f.collect(node => node.type === 'select').length, 0, '下拉框不生成原生 select DOM');
  const accessField = () => f.collect(node => node.props?.className === 'dsho-agent-field dsho-agent-access', workspace())[0];
  assert.equal(f.collect(node => node.props?.['data-access'] === 'read', accessField()).length, 1, '只读权限有对应标记');
  assert(!f.content(workspace()).includes('DUTY_SECRET_'));
  assert(!f.content(workspace()).includes('IDENTITY_PROMPT_SECRET'));
  assert(!f.content(workspace()).includes('SECOND_PROMPT_SECRET'));
  assert(f.content(workspace()).includes('actual-model-a'));

  chooseCombo(f, page, 'item-b', {label: '选择 Agent 实例'});
  let nextPicker = findCombo(f, {label: '选择 Agent 实例'});
  assert.equal(nextPicker.props.value, 'item-b');
  assert.equal(f.collect(node => node.props?.['data-access'] === 'write', workspace()).length, 1);
  assert.equal(f.collect(node => node.props?.['data-access'] === 'write', accessField()).length, 1, '读写权限有对应标记');
  assert(f.content(workspace()).includes('乙的初始实时文本'));
  run.calls[1].live.text = '乙的轮询后实时文本';
  f.render(page);
  nextPicker = findCombo(f, {label: '选择 Agent 实例'});
  assert.equal(nextPicker.props.value, 'item-b', '轮询重渲染保留所选 Agent');
  assert(f.content(workspace()).includes('乙的轮询后实时文本'));

  chooseCombo(f, page, 'item-c', {label: '选择 Agent 实例'});
  assert.equal(f.collect(node => node.props?.['data-access'], accessField()).length, 0, '未记录权限时不显示读写权限标记');
  assert(f.content(accessField()).includes('未记录'), '未记录权限显示明确状态');

  stageButtons = f.collect(node => node.type === 'button' && node.props?.['data-stage-id']);
  const currentIndex = stageButtons.findIndex(button => button.props['aria-pressed'] === true);
  let prevented = false, focusedIndex = -1;
  stageButtons[currentIndex].props.onKeyDown({key: 'ArrowDown', preventDefault: () => {prevented = true;},
    currentTarget: {parentElement: {querySelectorAll: () => stageButtons.map((_button, index) => ({focus: () => {focusedIndex = index;}}))}}});
  f.render(page);
  assert(prevented, '方向键导航拦截页面滚动并移动选择');
  assert.equal(focusedIndex, Math.min(stageButtons.length - 1, currentIndex + 1), '方向键将焦点移动到相邻阶段');
  assert.equal(f.collect(node => node.type === 'button' && node.props['data-stage-id'] && node.props['aria-pressed'] === true)[0].props['data-stage-id'],
    stageButtons[Math.min(stageButtons.length - 1, currentIndex + 1)].props['data-stage-id']);
});

test('循环轮次选择显示对应历史输出', () => {
  const rounds = [
    {iteration: 0, outputs: {work: {summary: '第一轮实现成果', data: {change: '实现历史内容'}}, review: {summary: '第一轮审核成果'}}},
    {iteration: 1, outputs: {work: {summary: '第二轮实现成果', data: {change: '实现当前内容'}}, review: {summary: '第二轮审核成果'}}},
  ];
  const run = {id: 'loop-history-run', owner: 'owner', workflowId: 'flow', workflowName: '轮次历史', status: 'completed',
    workflow: {nodes: [
      {id: 'loop', type: 'loop', title: '返工循环', bodyEntryId: 'work', exitSourceId: 'review', exitPath: 'data.ready', exitOp: 'truthy', maxIterations: 3},
      {id: 'work', type: 'stage', title: '实现'},
      {id: 'review', type: 'stage', title: '审核'},
      {id: 'end', type: 'end', title: '结束'},
    ], edges: [
      {id: 'loop-work', from: 'loop', to: 'work'}, {id: 'work-review', from: 'work', to: 'review'},
      {id: 'review-loop', from: 'review', to: 'loop'}, {id: 'loop-end', from: 'loop', to: 'end'},
    ]},
    identities: [{id: 'worker', name: '实现 Agent', model: {backend: 'dsh'}}],
    nodes: {
      loop: {state: 'completed', output: '循环最新输出', items: [], rounds},
      work: {state: 'completed', output: '实现最新阶段输出', items: [{id: 'work-item-2', identityId: 'worker', state: 'completed', output: '实现第二轮实例成果'}],
        rounds: [
          {iteration: 0, state: 'completed', output: '实现第一轮阶段输出', parsed: {summary: '实现第一轮解析成果', data: {}},
            items: [{id: 'work-item-1', identityId: 'worker', state: 'completed', output: '实现第一轮实例成果'}]},
          {iteration: 1, state: 'completed', output: '实现第二轮阶段输出', parsed: {summary: '实现第二轮解析成果', data: {}},
            items: [{id: 'work-item-2', identityId: 'worker', state: 'completed', output: '实现第二轮实例成果'}]},
        ]},
      review: {state: 'completed', output: '审核最新输出', items: []}, end: {state: 'completed', items: []},
    },
    calls: [
      {id: 'work-call-1', nodeId: 'work', itemId: 'work-item-1', identityId: 'worker', backend: 'dsh', status: 'completed', output: '第一轮调用历史输出'},
      {id: 'work-call-2', nodeId: 'work', itemId: 'work-item-2', identityId: 'worker', backend: 'dsh', status: 'completed', output: '第二轮调用历史输出'},
    ], events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);
  selectRunStage(f, '返工循环');
  let text = f.render(page);
  let roundPicker = findCombo(f, {label: '选择执行轮次'});
  assert(roundPicker);
  assert.equal(roundPicker.props.value, '', '默认显示最新的循环记录');
  assert.deepEqual(openCombo(f, page, {label: '选择执行轮次'}).map(option => f.content(option.props.children[0])), ['最新记录', '第 1 轮', '第 2 轮']);
  assert(text.includes('循环最新输出'));

  chooseCombo(f, page, '0', {label: '选择执行轮次'});
  text = f.render(page);
  let roundOutput = f.collect(node => node.props?.['aria-label'] === '本轮成果')[0];
  assert(roundOutput);
  assert(f.content(roundOutput).includes('第一轮实现成果'));
  assert(f.content(roundOutput).includes('第一轮审核成果'));
  assert(!f.content(roundOutput).includes('第二轮实现成果'));

  roundPicker = findCombo(f, {label: '选择执行轮次'});
  chooseCombo(f, page, '1', {label: '选择执行轮次'});
  f.render(page);
  roundOutput = f.collect(node => node.props?.['aria-label'] === '本轮成果')[0];
  assert(f.content(roundOutput).includes('第二轮实现成果'));
  assert(f.content(roundOutput).includes('第二轮审核成果'));
  assert(!f.content(roundOutput).includes('第一轮实现成果'));

  selectRunStage(f, '实现');
  f.render(page);
  roundPicker = findCombo(f, {label: '选择执行轮次'});
  assert.equal(roundPicker.props.value, '', '切换阶段后恢复最新轮次');
  chooseCombo(f, page, '0', {label: '选择执行轮次'});
  text = f.render(page);
  assert(text.includes('第一轮调用历史输出'));
  assert(!text.includes('第二轮调用历史输出'));
});

test('只有一个 Agent 实例时禁用实例下拉框', () => {
  const items = [{id: 'item-only', identityId: 'agent-a', state: 'completed'}];
  const calls = [{id: 'call-only', nodeId: 'work', itemId: 'item-only', identityId: 'agent-a', status: 'completed', output: '单个实例成果'}];
  const {f, page} = agentProcessFixture({items, calls});
  const trigger = findCombo(f, {label: '选择 Agent 实例'});
  assert(trigger);
  assert.equal(trigger.props.disabled, true);
  assert.equal(trigger.props['aria-expanded'], false);
  trigger.props.onClick();
  f.render(page);
  assert.equal(findCombo(f, {label: '选择 Agent 实例'}).props['aria-expanded'], false, '禁用的下拉框不能打开');
  findCombo(f, {label: '选择 Agent 实例'}).props.onKeyDown({key: 'ArrowDown', preventDefault() {}});
  f.render(page);
  assert.equal(f.collect(node => node.props?.role === 'listbox').length, 0, '禁用的下拉框不显示选项列表');
  assert.equal(f.collect(node => node.type === 'select').length, 0, '禁用状态由按钮表达');
});

test('结构化实时 JSON 显示摘要、Markdown 报告和工作记录，原始内容保持折叠', () => {
  const report = '## 调查\n- 项目一\n\n运行 `npm test` 后确认。\n\n<script>alert(1)</script>';
  const raw = JSON.stringify({status: 'ok', summary: '摘要', data: {report,
    findings: [{id: 'F1', title: '修复权限', priority: '高', files: ['backend/auth.py'], acceptance: '测试通过'}], approved: true}, evidence: '测试记录'});
  const {f} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', model: 'actual-live-model', text: raw, tools: []}}]);
  const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  assert(output);
  const visible = f.visibleContent(output);
  for (const text of ['摘要', '进展报告', '调查', '项目一', '工作记录', 'F1', '修复权限', '高', 'backend/auth.py', '测试通过', '证据', '测试记录']) {
    assert(visible.includes(text), text);
  }
  assert(visible.includes('审核意见（Agent 报告）'));
  assert(visible.includes('是'));
  assert(!visible.includes('已验收通过'));
  assert(f.collect(node => node.type === 'h5' && f.content(node) === '调查', output).length > 0);
  assert(f.collect(node => node.type === 'ul' && f.content(node).includes('项目一'), output).length > 0);
  assert(f.collect(node => node.type === 'code' && f.content(node) === 'npm test', output).length > 0);
  assert(visible.includes('<script>alert(1)</script>'));
  assert.equal(f.collect(node => node.type === 'script', output).length, 0);

  const rawDetails = f.collect(node => node.type === 'details' && node.props?.className === 'dsho-process-raw', output)[0];
  assert(rawDetails);
  assert.notEqual(rawDetails.props.open, true);
  assert.equal(f.content(f.collect(node => node.type === 'summary' && f.content(node) === '原始内容', rawDetails)[0]), '原始内容');
  assert.equal(f.collect(node => node.type === 'pre' && f.content(node) === raw, rawDetails).length, 1);
  assert(!visible.includes(raw));
});

test('切换调用和轮询更新时原始内容仍保持折叠', () => {
  const firstRaw = JSON.stringify({status: 'ok', summary: '上一轮摘要', data: {report: '上一轮报告'}});
  const currentRaw = JSON.stringify({status: 'ok', summary: '当前摘要', data: {report: '当前报告'}});
  const {f, page, run} = liveDetailFixture([
    {id: 'call-before', status: 'running', live: {phase: 'responding', text: firstRaw, tools: []}},
    {id: 'call-live', live: {phase: 'responding', text: currentRaw, tools: []}},
  ]);
  const rawDetails = () => f.collect(node => node.type === 'details' && node.props?.className === 'dsho-process-raw')[0];
  assert.notEqual(rawDetails().props.open, true);
  assert(f.visibleContent(f.collect(node => node.props?.className === 'dsho-process-output')[0]).includes('当前摘要'));

  chooseCombo(f, page, 'call-before', {label: '选择实例调用'});
  assert.notEqual(rawDetails().props.open, true);
  assert(f.visibleContent(f.collect(node => node.props?.className === 'dsho-process-output')[0]).includes('上一轮摘要'));

  chooseCombo(f, page, 'call-live', {label: '选择实例调用'});
  run.calls[1].live.text = `${currentRaw} `;
  run.calls[1].live.lastActivityAt = '2026-11-09T00:01:00.000Z';
  f.render(page);
  const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  assert(output);
  assert.notEqual(rawDetails().props.open, true);
  assert(f.visibleContent(output).includes('当前摘要'));
  assert.equal(f.collect(node => node.type === 'pre' && f.content(node) === `${currentRaw} `, rawDetails()).length, 1);
});

test('未完成 JSON 显示已读取字段和结构化接收状态，原始语法只在折叠内容中出现', () => {
  const raw = '{"status":"ok","summary":"正在核对","data":{"report":"已检查\\n- 第一项';
  const {f} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: raw, tools: []}}]);
  const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  const visible = f.visibleContent(output);
  assert(visible.includes('正在核对'));
  assert(visible.includes('已检查'));
  assert(visible.includes('第一项'));
  assert(visible.includes('正在接收结构化内容…'));
  assert(!visible.includes('{"status"'));
  const rawDetails = f.collect(node => node.type === 'details' && node.props?.className === 'dsho-process-raw', output)[0];
  assert(rawDetails);
  assert.notEqual(rawDetails.props.open, true);
  assert.equal(f.collect(node => node.type === 'pre' && f.content(node) === raw, rawDetails).length, 1);
});

test('已截断的旧版 JSON 尾部显示片段提示，不生成结构化完成结果', () => {
  const raw = '... {"data":{"report":"末尾片段","evidence":"记录"';
  const {f} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: raw, truncated: true, tools: []}}]);
  const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  assert(output);
  const notice = f.collect(node => node.props?.className === 'dsho-process-notice', output)[0];
  assert(notice);
  assert.equal(f.content(notice), '过程内容已截断，原始片段可展开查看。');
  assert.equal(f.collect(node => node.type === 'section' && node.props?.className === 'dsho-process-section', output).length, 0);
  assert.equal(f.collect(node => node.type === 'h5' && f.content(node) === '摘要', output).length, 0);
  const rawDetails = f.collect(node => node.type === 'details' && node.props?.className === 'dsho-process-raw', output)[0];
  assert(rawDetails);
  assert.notEqual(rawDetails.props.open, true);
  assert.equal(f.collect(node => node.type === 'pre' && f.content(node) === raw, rawDetails).length, 1);
});

test('格式错误与未完成转义的 JSON 显示安全状态，不把原始语法放入阅读区', () => {
  const samples = [
    {raw: '{"status":"ok","summary":"Malformed","data":{"report":"line one\nline two"}}'},
    {raw: '{"status":"ok","summary":"Unicode 中\\u4e', known: 'Unicode 中'},
    {raw: '{"status":"ok","summary":"路径' + '\\', known: '路径'},
  ];
  for (const {raw, known = ''} of samples) {
    const {f} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: raw, tools: []}}]);
    const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
    assert(output);
    const reader = f.collect(node => node.props?.className === 'dsho-process-reader', output)[0];
    const reading = f.content(reader);
    assert(reading.includes('正在接收结构化内容…'));
    assert(!reading.includes('{"status"'));
    if (known) assert(reading.includes(known));
    const rawDetails = f.collect(node => node.type === 'details' && node.props?.className === 'dsho-process-raw', output)[0];
    assert(rawDetails);
    assert.notEqual(rawDetails.props.open, true);
    assert.equal(f.collect(node => node.type === 'pre' && f.content(node) === raw, rawDetails).length, 1);
  }
});

test('JSON 中的 __proto__ 字段不污染全局原型并保持结构化阅读', () => {
  const raw = '{"status":"ok","summary":"原型安全","data":{"__proto__":{"polluted":"yes"},"report":"正常报告"}}';
  assert.equal(Object.prototype.polluted, undefined);
  const {f} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: raw, tools: []}}]);
  const output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  const reader = f.collect(node => node.props?.className === 'dsho-process-reader', output)[0];
  const reading = f.content(reader);
  assert(reading.includes('原型安全'));
  assert(reading.includes('正常报告'));
  assert(reading.includes('__proto__'));
  assert.equal(Object.prototype.polluted, undefined);
});

test('方括号开头的普通文本保留为 Markdown，跨 delta 数字保持暂定状态', () => {
  const plain = '[备注]说明\n[1] 后续说明';
  const plainRun = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: plain, tools: []}}]);
  const plainOutput = plainRun.f.collect(node => node.props?.className === 'dsho-process-output')[0];
  const plainVisible = plainRun.f.visibleContent(plainOutput);
  assert(plainVisible.includes('[备注]说明'));
  assert(plainVisible.includes('[1] 后续说明'));
  assert(!plainVisible.includes('正在接收结构化内容…'));
  assert.equal(plainRun.f.collect(node => node.type === 'section' && node.props?.className === 'dsho-process-section', plainOutput).length, 0);

  const numericPrefix = '{"status":"ok","summary":"数字摘要","data":{"count":-';
  const {f, page, run} = liveDetailFixture([{id: 'call-live', live: {phase: 'responding', text: numericPrefix, tools: []}}]);
  let output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  let visible = f.visibleContent(output);
  assert(visible.includes('数字摘要'));
  assert(visible.includes('正在接收结构化内容…'));
  run.calls[0].live.text = `${numericPrefix}1e+2}}`;
  f.render(page);
  output = f.collect(node => node.props?.className === 'dsho-process-output')[0];
  visible = f.visibleContent(output);
  assert(visible.includes('数字摘要'));
  assert(visible.includes('-100'));
  assert(!visible.includes('正在接收结构化内容…'));
});

test('仅授权等待超时恢复检查点的原中断尝试随恢复操作确认写入', async () => {
  for (const [activeAttemptId, expected] of [['old-attempt', true], ['new-attempt', undefined]]) {
    const requests = [];
    const run = {id: 'recovery-run', owner: 'owner', workflowId: 'flow', workflowName: '测试恢复', status: 'paused',
      workflow: {nodes: [{id: 'work', title: '实现', type: 'stage'}]},
      nodes: {work: {state: 'interrupted', items: [{id: 'item', state: 'interrupted', activeAttemptId}]}},
      calls: [{id: 'old-call', attemptId: 'old-attempt', nodeId: 'work', itemId: 'item', status: 'failed'}],
      recovery: {authorizationTimeout: {nodeId: 'work', itemId: 'item', callId: 'old-call'}}, events: []};
    const f = harness({...run, runs: [run]}, {fetchImpl: async (url, options) => {
      requests.push({url, body: JSON.parse(options.body)});
      return {ok: true, json: async () => ({ok: true})};
    }});
    const tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
    const page = f.React.createElement(tab.component, tab.options.inject('owner'));
    f.render(page);
    await f.clickAsync(node => f.content(node) === '恢复');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.confirmInterrupted, expected);
  }
});

test('身份模型按原生显示名保留重复入口，强度随所选模型变化，不把旧 ID 混入目录', () => {
  const state = {id: 'flow', name: '测试身份', responsibility: '', prompt: '', nodes: [], edges: [], viewport: {x: 0, y: 0, scale: 1},
    model: {backend: 'claude-code', model: 'family-a', alias: '', reasoningEffort: 'max'},
    identities: [], workflows: [], runs: [], config: {}, tools: {items: [], claude: {}}, capabilities: [],
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {'claude-code': {authoritative: true, models: [
      {id: 'family-a', label: '重复名称', resolvedModel: 'wire-a', efforts: ['low', 'max'], effortSupported: true},
      {id: 'future-family', label: 'auto', efforts: ['high'], effortSupported: true},
      {id: 'family-b', label: '重复名称', resolvedModel: 'wire-b', efforts: [], effortSupported: false},
    ]}}}}};
  const f = harness(state), page = f.React.createElement(f.slots[0].component);
  f.render(page);
  const picker = () => findCombo(f, {within: findLabelField(f, '模型')});
  assert.equal(picker().props.value, 'family-a');
  const modelOptions = openCombo(f, page, {within: findLabelField(f, '模型')});
  assert.deepEqual(modelOptions.map(option => f.content(option.props.children[0])), ['沿用默认模型', '重复名称', '重复名称', 'auto']);
  assert.deepEqual(modelOptions.map(option => option.props['data-value']), ['', 'family-a', 'family-b', 'future-family']);
  assert.equal(modelOptions.find(option => option.props['data-value'] === 'family-a').props.title, 'family-a → wire-a');
  const effortField = () => findLabelField(f, '推理强度');
  assert.deepEqual(openCombo(f, page, {within: effortField()}).map(option => option.props['data-value']), ['', 'low', 'max']);
  chooseCombo(f, page, 'future-family', {within: findLabelField(f, '模型')});
  assert.equal(findCombo(f, {within: effortField()}).props.value, '');
  assert.deepEqual(openCombo(f, page, {within: effortField()}).map(option => option.props['data-value']), ['', 'high']);
  chooseCombo(f, page, 'family-b', {within: findLabelField(f, '模型')});
  const unsupportedEffort = findCombo(f, {within: effortField()});
  assert(unsupportedEffort, '不支持强度的模型仍说明默认强度状态');
  const unsupportedOptions = openCombo(f, page, {within: effortField()});
  assert.deepEqual(unsupportedOptions.map(option => option.props['data-value']), ['']);
  assert(f.content(unsupportedOptions[0]).includes('未报告可选强度'));
});

test('用户确认窗口展示真实成果与补充意见，等待时没有普通恢复入口', () => {
  const run = {id: 'confirm-run', owner: 'owner', workflowId: 'flow', workflowName: '全栈开发工作流', status: 'paused', goal: '改进平台', executions: 1,
    workflow: {nodes: [{id: 'analyze', title: '需求澄清', type: 'stage', requireConfirmation: true}]},
    nodes: {analyze: {state: 'waiting', output: '待确认的范围：只修复已有接口', items: [], confirmation: {status: 'pending'}}},
    identities: [], calls: [], events: []};
  const state = {...run, runs: [run]}, f = harness(state), tab = f.slots.find(s => s.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  assert(f.render(page).includes('等待你确认：需求澄清'));
  assert.equal(f.collect(n => n.type === 'button' && f.content(n) === '恢复').length, 0);
  f.click(n => f.content(n) === '查看成果并确认');
  assert(f.render(page).includes('待确认的范围：只修复已有接口'));
  assert.equal(f.collect(n => n.props.role === 'dialog' && n.props['aria-label'] === '确认环节成果').length, 1);
  assert.equal(f.collect(n => n.type === 'button' && f.content(n) === '退回补充')[0].props.disabled, true);
  f.collect(n => n.type === 'textarea' && n.props.maxLength === 8000 && n.props['aria-label'] !== '发送给 Agent 的指示')[0].props.onChange({target: {value: '不要增加新功能'}});
  f.render(page);
  assert.equal(f.collect(n => n.type === 'button' && f.content(n) === '退回补充')[0].props.disabled, false);
});

test('Agent 等待答复时侧栏显示问题和等待状态', () => {
  const run = {id:'question-run',owner:'owner',workflowId:'flow',workflowName:'协作流程',status:'paused',goal:'实现功能',executions:1,
    workflow:{nodes:[{id:'analysis',title:'分析',type:'stage',requireConfirmation:true}]},
    nodes:{analysis:{state:'waiting',items:[{id:'worker',identityId:'analyst',duties:'澄清需求',state:'waiting_input'}]}},
    identities:[{id:'analyst',name:'分析'}],calls:[],events:[],messages:[{id:'q',author:'agent',kind:'report',status:'waiting_for_user',nodeId:'analysis',itemId:'worker',text:'是否只调整看板？',createdAt:'2026-10-29T00:00:00Z'}]};
  const f=harness({...run,runs:[run]}),tab=f.slots.find(s=>s.options.key==='dsho-run-records');
  const page=f.React.createElement(tab.component,tab.options.inject('owner'));
  const text=f.render(page);
  assert(text.includes('是否只调整看板？'));assert(text.includes('待我回复'));assert(!text.includes('等待你确认：分析'));
  assert(!text.includes('回复这条'));
  assert(!text.includes('提交指示'));
});

test('侧栏协作消息将对象和 JSON 字符串呈现为字段，并保留 Markdown 列表', () => {
  const run = {id: 'message-records', owner: 'owner', workflowId: 'flow', workflowName: '协作流程',
    status: 'completed', workflow: {nodes: []}, messages: [
      {id: 'object', author: 'agent', content: {summary: '对象摘要', files: ['src/client.js']}},
      {id: 'json', author: 'agent', text: '```json\n{"summary":"JSON 摘要","status":"已完成"}\n```'},
      {id: 'markdown', author: 'user', text: '- **待办**\n- `npm test`'},
      {id: 'plain', author: 'user', text: '[备注] 原样显示'},
    ]};
  const f = harness({...run, runs: [run]});
  const tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const text = f.render(f.React.createElement(tab.component, tab.options.inject('owner')));
  assert(!f.slots.some(slot => slot.options.name === 'conversation.view'));
  assert(!text.includes('[object Object]'));
  for (const expected of ['对象摘要', 'src/client.js', 'JSON 摘要', '已完成', '[备注] 原样显示']) assert(text.includes(expected));
  const messages = f.collect(node => node.props?.className === 'dsho-collaboration-text');
  assert.equal(messages.length, 4);
  assert(messages.some(node => f.collect(child => child.type === 'dl', node).length));
  assert(messages.some(node => f.collect(child => child.type === 'ul', node).length));
});

test('只读流程图保留节点标题、权限和分支循环参数，并精简辅助说明', () => {
  const state={id:'flow',name:'标准流程图',nodes:[{id:'start',type:'start',title:'开始',x:0,y:0},
    {id:'check',type:'condition',title:'是否通过',x:0,y:150,sourceId:'work',branches:[{id:'yes',label:'通过'},{id:'no',label:'未通过'}]},
    {id:'work',type:'stage',title:'执行阶段',x:0,y:300,identities:[{identityId:'writer',access:'write'}]},
    {id:'dynamic',type:'stage',title:'动态执行',x:0,y:450,autoSplit:true,coordinatorIdentityId:'coordinator',maxConcurrency:3},
    {id:'loop',type:'loop',title:'返工循环',x:0,y:600,maxIterations:4},
    {id:'join',type:'join',title:'汇合',x:0,y:750},{id:'end',type:'end',title:'结束',x:0,y:900}],edges:[],workflows:[],
    identities:[{id:'writer',name:'实现身份'},{id:'coordinator',name:'拆分身份'}],runs:[],config:{},tools:{items:[]},capabilities:[],
    models:{dsh:{available:false,groups:[]},cli:{aliases:[],catalog:{}}}};
  const f=harness(state),page=f.React.createElement(f.slots[0].component);f.render(page);
  assert.equal(f.collect(n=>n.type==='polygon'&&n.props['data-shape']==='decision').length,2,
    '条件和循环都保留判断菱形');
  // 汇合节点改为整张卡片（data-shape join），并带一圈内缩细边体现汇合语义。
  const joinCard=f.collect(n=>n.type==='rect'&&n.props['data-shape']==='join')[0];
  assert(joinCard,'汇合节点应渲染为卡片');
  assert.equal(joinCard.props.height,110);
  assert.equal(f.collect(n=>n.props?.className==='dsho-join-inner').length,1);
  assert.equal(f.collect(n=>n.type==='rect'&&n.props['data-shape']==='terminator').length,2);
  assert.equal(f.collect(n=>n.props['aria-label']==='连接到开始').length,0);
  assert.equal(f.collect(n=>n.props['aria-label']==='从结束连线').length,0);
  assert.equal(f.collect(n=>n.type==='button'&&f.content(n)==='编辑基本信息').length,0);
  assert.equal(f.collect(n=>n.type==='textarea'&&n.props.maxLength===8000).length,0);

  const node = id => f.collect(n=>n.type==='g'&&n.props?.['data-node-id']===id)[0];
  const labels = id => f.collect(n=>n.type==='text',node(id)).map(f.content).join(' ');
  assert.equal(labels('start'), '开始');
  assert.equal(labels('end'), '结束');
  assert(labels('work').includes('执行阶段'));
  assert(labels('work').includes('实现身份'), '普通环节直接显示身份名称');
  assert(labels('work').includes('读写'), '普通环节保留权限标记');
  assert(labels('dynamic').includes('动态执行'));
  assert(labels('dynamic').includes('拆分身份'), '自动分工环节直接显示协调身份名称');
  assert(labels('check').includes('2 个分支'), '条件分支数量仍显示');
  assert(labels('check').includes('是否通过'));
  assert(labels('loop').includes('最多 4 轮'), '循环次数仍显示');
  assert(labels('loop').includes('返工循环'));
  for (const id of ['work','dynamic']) {
    assert(!labels(id).includes('负责 Agent'));
    assert(!labels(id).includes('分工 Agent'));
  }
  for (const id of ['start','end','work','dynamic','check','loop','join']) {
    assert(!labels(id).includes('接收本次目标'));
    assert(!labels(id).includes('流程在此结束'));
    assert(!labels(id).includes('完成后'));
  }
});

test('连线遇到中间节点时绕行，不与节点矩形重叠', () => {
  // 两个节点在同一中轴线上还夹着第三个节点：直线必然穿过它，必须绕行。
  const nodes = [
    {id: 'a', type: 'stage', title: '起点', x: 360, y: 40},
    {id: 'mid', type: 'stage', title: '中间节点', x: 360, y: 240},
    {id: 'b', type: 'stage', title: '终点', x: 360, y: 440},
  ];
  const edges = [{id: 'e1', from: 'a', to: 'b'}];
  const state = {id: 'flow', name: '避让', nodes, edges,
    workflows: [{id: 'flow', name: '避让', nodes, edges, nodeCount: 3, status: 'ready', viewport: {x: 0, y: 0, scale: 1}}],
    identities: [{id: 'backend', name: '后端 Agent', responsibility: '', prompt: '', model: {backend: 'dsh'}, tools: {}}],
    runs: [], config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 40, taskTimeoutMs: 600000, executionMode: 'protocol', routes: {}},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}, tools: {items: [], total: 0}, capabilities: []};
  const f = harness(state, {sidebar: true});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  // 连线在 data-edge-id 分组里，避开标签页图标等其它 path。
  const edgeGroup = f.collect(n => n.props?.['data-edge-id'] === 'e1')[0];
  assert(edgeGroup, '应渲染连线分组');
  const path = f.collect(n => n.type === 'path' && typeof n.props?.d === 'string', edgeGroup)[0];
  assert(path, '应渲染连线路径');
  // 绕行路径是直角折线（含多个 L 指令），而不是直接穿过的单条贝塞尔曲线。
  assert((path.props.d.match(/L/g) ?? []).length >= 4, `应走折线绕行，实际：${path.props.d}`);
  // 绕行车道必须落在中间节点左右两侧之外（节点 360..640）。
  // 路径形如 M x1 y1 L x1 top L lane top L lane bottom ...，第三段起点的 x 就是车道。
  const points = path.props.d.match(/-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?/g).map(pair => pair.trim().split(/\s+/).map(Number));
  const lane = points[2][0];
  assert(Number.isFinite(lane), `应解析出绕行车道，实际路径：${path.props.d}`);
  assert(lane < 360 || lane > 640, `绕行车道应在中间节点（360..640）外侧，实际 x=${lane}`);
});

test('身份模型直接选模型，不再叠加模型别名选择器', () => {
  const state = {id: 'flow', name: '身份', nodes: [], edges: [], workflows: [], runs: [], config: {}, tools: {items: [], total: 0}, capabilities: [],
    identities: [{id: 'dev', name: '后端工程师', responsibility: '实现接口', prompt: '', model: {backend: 'claude-code', model: 'deepseek-v4.1-flash-1017', alias: '', reasoningEffort: 'high'}, tools: {}}],
    models: {dsh: {available: false, groups: []}, cli: {aliases: [{alias: 'claude-fable', provider: 'claude-code', model: 'fable', default: true}], catalog: {}}}};
  const f = harness(state, {sidebar: true});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '身份库');
  f.node?.();
  const overview = f.collect(n => n.props?.className === 'dsho-identity-overview')[0];
  f.collect(n => n.type === 'button' && f.content(n) === '编辑', overview ?? undefined)[0]?.props.onClick?.();
  const text = f.render(page);
  assert(text.includes('默认模型'), '编辑器应展示模型配置');
  assert(!text.includes('模型别名'), '身份编辑器不再提供别名选择器');
  assert(!text.includes('跟随执行环境默认'), '不再有可跟随别名的空选项');
});

test('身份选择新 CLI 模型时清除旧别名并重置推理强度，保存新的模型 ID', async () => {
  const identity = {id: 'saved-identity', name: '后端工程师', responsibility: '实现服务端接口', prompt: '',
    model: {backend: 'claude-code', provider: '', alias: 'old-default', model: 'opus', reasoningEffort: 'high'},
    tools: {claude: {access: 'read', verification: []}}};
  const state = {id: 'flow', name: '身份保存', nodes: [], edges: [], workflows: [], runs: [], config: {}, tools: {items: []}, capabilities: [],
    identities: [identity],
    models: {dsh: {available: false, groups: []}, cli: {aliases: [{alias: 'old-default', provider: 'claude-code', model: 'opus', default: true}],
      catalog: {'claude-code': {authoritative: true, models: [
        {id: 'opus', label: 'Claude Opus', efforts: ['high'], effortSupported: true},
        {id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'high'], effortSupported: true},
      ]}}}}};
  const requests = [];
  const f = harness(state, {sidebar: true, identityInitialForm: null, fetchImpl: async (url, options = {}) => {
    if (url.endsWith('/v2/identity/save')) {
      const body = JSON.parse(options.body); requests.push({url, body});
      return {ok: true, json: async () => ({identity: body})};
    }
    return {ok: true, json: async () => ({})};
  }});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '身份库');
  f.render(page);
  f.click(node => node.props?.['data-identity-id'] === 'saved-identity');
  f.render(page);
  f.click(node => node.type === 'button' && f.content(node) === '编辑');
  f.render(page);

  const modelPicker = () => findCombo(f, {within: findLabelField(f, '模型')});
  const picker = modelPicker();
  assert.equal(picker.props.value, 'opus');
  const modelOptions = openCombo(f, page, {within: findLabelField(f, '模型')});
  assert(modelOptions.some(option => option.props['data-value'] === '' && f.content(option.props.children[0]) === '沿用默认模型'));
  chooseCombo(f, page, 'sonnet', {within: findLabelField(f, '模型')});
  const effortField = findLabelField(f, '推理强度');
  const effortPicker = findCombo(f, {within: effortField});
  assert(effortPicker);
  assert.equal(effortPicker.props.value, '');
  assert.equal(modelPicker().props.value, 'sonnet');

  await f.clickAsync(node => f.content(node) === '保存身份');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.id, 'saved-identity');
  assert.equal(requests[0].body.model.model, 'sonnet');
  assert.equal(requests[0].body.model.alias, '');
  assert.equal(requests[0].body.model.reasoningEffort, '');
});

test('CLI 身份保留目录中没有的已保存模型值，直到用户选择新模型', () => {
  const identity = {id: 'history-identity', name: '历史模型身份', responsibility: '保留既有选择', prompt: '',
    model: {backend: 'claude-code', model: 'legacy-model-id', alias: '', reasoningEffort: ''}, tools: {claude: {access: 'read', verification: []}}};
  const state = {id: 'flow', name: '历史模型', nodes: [], edges: [], workflows: [], runs: [], config: {}, capabilities: [],
    identities: [identity], tools: {items: []},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {'claude-code': {authoritative: true, models: [
      {id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'high'], effortSupported: true},
    ]}}}}};
  const f = harness(state, {sidebar: true, identityInitialForm: JSON.parse(JSON.stringify(identity))});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '身份库');
  f.render(page);

  const modelField = () => findLabelField(f, '模型');
  const picker = findCombo(f, {within: modelField()});
  assert(picker);
  assert.equal(picker.props.value, 'legacy-model-id');
  assert(f.content(picker).includes('legacy-model-id（已保存，非原生入口）'));
  const options = openCombo(f, page, {within: modelField()});
  const saved = options.find(option => option.props['data-value'] === 'legacy-model-id');
  assert(saved);
  assert.equal(saved.props['aria-selected'], true);
  assert.deepEqual(options.map(option => option.props['data-value']), ['', 'legacy-model-id', 'sonnet']);
  chooseCombo(f, page, 'sonnet', {within: modelField()});
  assert.equal(findCombo(f, {within: modelField()}).props.value, 'sonnet');
});

test('回流线的绕行车道避开中间节点，不压住其它环节', () => {
  // 回流线（目标在上方）以前用固定车道，会从中间节点身上穿过去。
  const nodes = [
    {id: 'top', type: 'stage', title: '返工入口', x: 360, y: 40},
    {id: 'side', type: 'end', title: '交付', x: 360, y: 240},
    {id: 'bottom', type: 'stage', title: '验收', x: 360, y: 640},
  ];
  const edges = [{id: 'back', from: 'bottom', to: 'top'}];
  const state = {id: 'flow', name: '回流', nodes, edges,
    workflows: [{id: 'flow', name: '回流', nodes, edges, nodeCount: 3, status: 'ready', viewport: {x: 0, y: 0, scale: 1}}],
    identities: [{id: 'backend', name: '后端 Agent', responsibility: '', prompt: '', model: {backend: 'dsh'}, tools: {}}],
    runs: [], config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 40, taskTimeoutMs: 600000, executionMode: 'protocol', routes: {}},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}, tools: {items: [], total: 0}, capabilities: []};
  const f = harness(state, {sidebar: true});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  const group = f.collect(n => n.props?.['data-edge-id'] === 'back')[0];
  assert(group, '应渲染回流线');
  const path = f.collect(n => n.type === 'path' && typeof n.props?.d === 'string', group)[0];
  const d = path.props.d;
  // 车道 x 取自 M 之后的曲线端点；必须落在节点（360..640）之外。
  const xs = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => Number(m[0]));
  const laneCandidates = xs.filter(x => x > 640 || x < 360);
  assert(laneCandidates.length, `回流车道应避开节点 360..640，实际路径：${d}`);
});

test('Agent 执行流程合并实时工具与记录，详情在对应步骤内展开', () => {
  const {f, page} = liveDetailFixture([{
    id: 'call-live', status: 'running', output: '最终成果内容',
    live: {phase: 'tool', tools: [
      {id: 'tool-read', name: 'read_file', status: 'completed', input: {path: '/workspace/app.js'}, output: '文件读取结果'},
      {id: 'tool-test', name: 'run_tests', status: 'running', input: {command: 'npm test'}},
    ]},
    toolCalls: [
      {id: 'tool-read', name: 'read_file', status: 'completed', input: {path: '/old/app.js'}, output: '旧记录结果'},
      {id: 'tool-saved', name: 'lookup_docs', input: {query: 'API'}, output: '已保存的查询结果'},
    ],
  }]);
  let text = f.render(page);
  const flow = f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(flow, '中栏提供可访问的 Agent 执行流程');
  assert(f.content(flow).includes('3 次工具调用'), '相同 ID 的实时项与记录合并，其余项单独保留');
  for (const label of ['查看工具调用 1 read_file', '查看工具调用 2 run_tests', '查看工具调用 3 lookup_docs']) {
    assert(f.collect(node => node.type === 'button' && node.props['aria-label'] === label).length === 1, label);
  }

  f.click(node => node.props['aria-label'] === '查看工具调用 2 run_tests');
  text = f.render(page);
  const detail = f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0];
  const expandedRow = f.collect(node => node.type === 'li' &&
    node.props.children[0]?.props?.['aria-label'] === '查看工具调用 2 run_tests')[0];
  assert.equal(expandedRow.props.children[0].props['aria-expanded'], true);
  assert(f.content(expandedRow).includes('npm test'));
  assert(text.includes('最终成果内容'));
  assert(f.content(detail).includes('调用参数'));
  assert(f.content(detail).includes('npm test'));
  assert(f.content(detail).includes('执行结果'));
  assert(f.content(detail).includes('工具正在执行。'));
  assert(!f.content(detail).includes('已完成'), '实时执行中的工具不能显示为已完成');

  f.click(node => node.props['aria-label'] === '查看工具调用 2 run_tests');
  text = f.render(page);
  assert.equal(f.collect(node => node.props?.['aria-label'] === '工具调用详情').length, 0);
  assert(text.includes('最终成果内容'));
});

test('运行记录可切换两栏并默认折叠工具调用', () => {
  const {f, page} = liveDetailFixture([{
    id: 'call-live', live: {tools: [{id: 'tool-read', name: 'read_file', status: 'completed', output: '读取结果'}]},
  }]);
  const panel = () => f.collect(node => node.props?.className?.startsWith('dsho-monitor-main'))[0];
  const panelSwitch = () => f.collect(node => node.props?.['aria-label'] === '运行记录分栏')[0];
  const switchButtons = () => f.collect(node => node.type === 'button', panelSwitch());
  assert.equal(panel().props['data-panel'], 'detail');
  assert.deepEqual(switchButtons().map(button => f.content(button)), ['运行流程', '详情']);
  assert.deepEqual(switchButtons().map(button => button.props['aria-pressed']), [false, true]);

  f.click(node => f.content(node) === '运行流程');
  f.render(page);
  assert.equal(panel().props['data-panel'], 'stages');
  assert.deepEqual(switchButtons().map(button => button.props['aria-pressed']), [true, false]);

  f.click(node => f.content(node) === '详情');
  f.render(page);
  assert.equal(panel().props['data-panel'], 'detail');
  assert.deepEqual(switchButtons().map(button => button.props['aria-pressed']), [false, true]);

  const disclosure = f.collect(node => node.type === 'details' && node.props?.className === 'dsho-tool-disclosure')[0];
  assert(disclosure);
  assert.notEqual(disclosure.props.open, true, '工具调用详情默认折叠');
  assert(f.visibleContent(disclosure).includes('工具调用（1）'), '折叠标题显示工具数量');
  assert(!f.visibleContent(disclosure).includes('read_file'), '折叠时工具名称不可见');
  assert(f.content(disclosure).includes('read_file'), '折叠面板保留工具调用详情');

  f.click(node => f.content(node) === '运行流程');
  f.render(page);
  assert.equal(panel().props['data-panel'], 'stages');
  assert.deepEqual(switchButtons().map(button => button.props['aria-pressed']), [true, false]);
});

test('工具流程支持键盘选择，并在没有工具时说明等待状态', () => {
  const {f, page} = liveDetailFixture([{
    id: 'call-live', live: {tools: [
      {id: 'first', name: 'read_file', status: 'completed'},
      {id: 'second', name: 'run_tests', status: 'running'},
    ]},
  }]);
  const first = f.collect(node => node.type === 'button' && node.props['aria-label'] === '查看工具调用 1 read_file')[0];
  assert(first);
  let prevented = false;
  first.props.onKeyDown({key: 'ArrowDown', preventDefault: () => {prevented = true;}});
  f.render(page);
  assert(prevented, '方向键处理时阻止页面滚动');
  assert.equal(f.getFocusedElement()?.props['data-tool-key'], 'live:second', '方向键将焦点移动到下一个工具');
  assert.equal(f.collect(node => node.type === 'button' && node.props['data-tool-key'] === 'live:second')[0].props['aria-expanded'], true,
    '键盘移动同时选择目标工具');

  const empty = liveDetailFixture([{id: 'call-empty', status: 'running', live: {tools: []}}]);
  const emptyFlow = empty.f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(emptyFlow);
  assert(empty.f.content(emptyFlow).includes('等待 Agent 调用工具，执行记录将在这里实时显示。'));
  assert.equal(empty.f.collect(node => node.type === 'button' && node.props?.['data-tool-key']).length, 0);
});

test('Agent 与调用切换隔离工具详情，轮询更新保留当前工具选择', () => {
  const items = [
    {id: 'item-a', identityId: 'agent-a', state: 'running'},
    {id: 'item-b', identityId: 'agent-b', state: 'running'},
  ];
  const calls = [
    {id: 'call-a1', itemId: 'item-a', status: 'completed', output: '成果 A1', live: {tools: [{id: 'tool-a1', name: 'read_a1', status: 'completed', output: '结果 A1'}]}},
    {id: 'call-a2', itemId: 'item-a', status: 'running', output: '成果 A2', live: {tools: [{id: 'tool-a2', name: 'read_a2', status: 'completed', output: '结果 A2'}]}},
    {id: 'call-b1', itemId: 'item-b', status: 'completed', output: '成果 B1', live: {tools: [{id: 'tool-b1', name: 'read_b1', status: 'completed', output: '结果 B1'}]}},
    {id: 'call-b2', itemId: 'item-b', status: 'running', output: '成果 B2', live: {tools: [{id: 'tool-b2', name: 'read_b2', status: 'completed', output: '结果 B2'}]}},
  ];
  const {f, page, run} = agentProcessFixture({items, calls});
  f.click(node => node.props['aria-label'] === '查看工具调用 1 read_a2');
  f.render(page);
  assert(f.content(f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('结果 A2'));

  chooseCombo(f, page, 'call-a1', {label: '选择实例调用'});
  let text = f.render(page);
  assert.equal(f.collect(node => node.props?.['aria-label'] === '工具调用详情').length, 0, '切换调用后不沿用上一调用的工具详情');
  assert(text.includes('成果 A1'));
  assert.equal(f.collect(node => node.type === 'button' && node.props['data-tool-key'] === 'live:tool-a1')[0].props['aria-expanded'], false);
  f.click(node => node.props['aria-label'] === '查看工具调用 1 read_a1');
  f.render(page);

  chooseCombo(f, page, 'item-b', {label: '选择 Agent 实例'});
  text = f.render(page);
  assert.equal(f.collect(node => node.props?.['aria-label'] === '工具调用详情').length, 0, '切换 Agent 后不沿用其他 Agent 的工具详情');
  assert(text.includes('成果 B2'));
  f.click(node => node.props['aria-label'] === '查看工具调用 1 read_b2');
  f.render(page);
  chooseCombo(f, page, 'call-b1', {label: '选择实例调用'});
  text = f.render(page);
  assert.equal(f.collect(node => node.props?.['aria-label'] === '工具调用详情').length, 0, '同一 Agent 切换调用后也清除不匹配的详情');
  assert(text.includes('成果 B1'));

  f.click(node => node.props['aria-label'] === '查看工具调用 1 read_b1');
  f.render(page);
  run.calls.find(call => call.id === 'call-b1').live.tools[0].output = '轮询更新后的结果 B1';
  f.render(page);
  const detail = f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0];
  assert(detail);
  assert(f.content(detail).includes('轮询更新后的结果 B1'));
  assert.equal(f.collect(node => node.type === 'button' && node.props['data-tool-key'] === 'live:tool-b1')[0].props['aria-expanded'], true,
    '轮询更新后仍选中当前工具');
});

test('重复工具名按不同 ID 保留，旧版无 ID 记录按顺序匹配且纯记录显示已记录', () => {
  const identified = liveDetailFixture([{
    id: 'call-identified', live: {tools: [
      {id: 'read-1', name: 'read_file', status: 'completed', output: '第一个 ID 的结果'},
      {id: 'read-2', name: 'read_file', status: 'completed', output: '第二个 ID 的结果'},
    ]},
    toolCalls: [
      {id: 'read-2', name: 'read_file', output: '第二个历史结果'},
      {id: 'read-1', name: 'read_file', output: '第一个历史结果'},
    ],
  }]);
  let flow = identified.f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(identified.f.content(flow).includes('2 次工具调用'), '相同名称、不同 ID 的工具保留为两次调用');
  assert.deepEqual(identified.f.collect(node => node.type === 'button' && node.props['data-tool-key']).map(node => node.props['data-tool-key']),
    ['live:read-1', 'live:read-2']);
  identified.f.click(node => node.props['aria-label'] === '查看工具调用 1 read_file');
  identified.f.render(identified.page);
  assert(identified.f.content(identified.f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('第一个 ID 的结果'));
  identified.f.click(node => node.props['aria-label'] === '查看工具调用 2 read_file');
  identified.f.render(identified.page);
  assert(identified.f.content(identified.f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('第二个 ID 的结果'));

  const legacy = liveDetailFixture([{
    id: 'call-legacy', live: {tools: [
      {name: 'search', status: 'completed', output: '第一项实时结果'},
      {name: 'search', status: 'completed', output: '第二项实时结果'},
    ]},
    toolCalls: [
      {name: 'search', output: '第一项旧记录'},
      {name: 'search', output: '第二项旧记录'},
    ],
  }]);
  flow = legacy.f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(legacy.f.content(flow).includes('2 次工具调用'), '无 ID 的旧记录逐项匹配相同名称的已完成实时项');
  assert.deepEqual(legacy.f.collect(node => node.type === 'button' && node.props['data-tool-key']).map(node => node.props['data-tool-key']),
    ['live:0', 'live:1']);
  legacy.f.click(node => node.props['aria-label'] === '查看工具调用 2 search');
  legacy.f.render(legacy.page);
  assert(legacy.f.content(legacy.f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('第二项实时结果'));

  const recorded = liveDetailFixture([{
    id: 'call-recorded', toolCalls: [
      {name: 'unverified_write', confirmed: true, input: {category: 'file_write'}, arguments: {path: '/tmp/output'}},
      {name: 'empty_evidence', confirmed: true, input: {}},
    ],
  }]);
  flow = recorded.f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(recorded.f.content(flow).includes('2 次工具调用'));
  recorded.f.click(node => node.props['aria-label'] === '查看工具调用 1 unverified_write');
  recorded.f.render(recorded.page);
  const detail = recorded.f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0];
  assert(detail);
  assert(recorded.f.content(detail).includes('/tmp/output'), '保留真实参数字段');
  assert(!recorded.f.content(detail).includes('file_write'), '不把脱敏分类当作调用参数');
  assert(!recorded.f.content(detail).includes('已完成'), '缺少实时状态的证据不推断工具成功');
  recorded.f.click(node => node.props['aria-label'] === '查看工具调用 2 empty_evidence');
  recorded.f.render(recorded.page);
  const emptyDetail = recorded.f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0];
  assert(emptyDetail);
  assert(recorded.f.content(emptyDetail).includes('此记录未保存调用参数。'), '空对象证据不展示为实际参数');
});

test('实时工具与证据按开始时间稳定排序，排序后按钮仍打开对应记录', () => {
  const {f, page} = liveDetailFixture([{
    id: 'call-sorted', live: {tools: [
      {id: 'live-no-time', name: 'untimed_live', status: 'completed', output: '无时间实时结果'},
      {id: 'live-late', name: 'late_live', status: 'completed', startedAt: '2026-11-09T10:00:00.000Z', output: '较晚实时结果'},
      {id: 'live-tie-b', name: 'tie_b', status: 'completed', startedAt: '2026-11-09T09:00:00.000Z', output: '同一时间先出现的结果'},
      {id: 'live-tie-a', name: 'tie_a', status: 'completed', startedAt: '2026-11-09T09:00:00.000Z', output: '同一时间后出现的结果'},
      {id: 'live-early', name: 'early_live', status: 'completed', output: '实时优先的最早结果'},
    ]},
    toolCalls: [
      {id: 'live-late', name: 'late_live', startedAt: '2026-11-09T06:00:00.000Z', output: '较晚历史结果'},
      {id: 'evidence-no-time', name: 'untimed_evidence', output: '无时间证据结果'},
      {id: 'evidence-middle', name: 'middle_evidence', startedAt: '2026-11-09T08:00:00.000Z', output: '中间时间证据结果'},
      {id: 'live-early', name: 'early_live', startedAt: '2026-11-09T07:00:00.000Z', output: '最早历史结果'},
    ],
  }]);
  const orderedButtons = () => f.collect(node => node.type === 'button' && node.props['aria-label']?.startsWith('查看工具调用 '));
  assert.deepEqual(orderedButtons().map(button => button.props['aria-label']), [
    '查看工具调用 1 early_live',
    '查看工具调用 2 middle_evidence',
    '查看工具调用 3 tie_b',
    '查看工具调用 4 tie_a',
    '查看工具调用 5 late_live',
    '查看工具调用 6 untimed_live',
    '查看工具调用 7 untimed_evidence',
  ], '有时间的记录按时间排列，同一时间及无时间记录保持原有相对顺序');

  f.click(node => node.props['aria-label'] === '查看工具调用 1 early_live');
  f.render(page);
  assert(f.content(f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('实时优先的最早结果'));
  f.click(node => node.props['aria-label'] === '查看工具调用 2 middle_evidence');
  f.render(page);
  assert(f.content(f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('中间时间证据结果'));
  f.click(node => node.props['aria-label'] === '查看工具调用 5 late_live');
  f.render(page);
  assert(f.content(f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('较晚实时结果'),
    '合并的实时记录按实时开始时间排序，按钮仍对应同一工具');
  f.click(node => node.props['aria-label'] === '查看工具调用 7 untimed_evidence');
  f.render(page);
  assert(f.content(f.collect(node => node.props?.['aria-label'] === '工具调用详情')[0]).includes('无时间证据结果'));
});

test('已完成工作项没有调用记录时仍显示身份模型和无工具提示', () => {
  const run = {id: 'completed-without-call', owner: 'owner', workflowId: 'flow', workflowName: '已完成流程', status: 'completed',
    goal: '查看已完成阶段', executions: 0,
    workflow: {nodes: [{id: 'work', type: 'stage', title: '已完成阶段'}]},
    identities: [{id: 'worker', name: '完成 Agent', model: {backend: 'claude-code', model: 'claude-sonnet-4.5'}}],
    nodes: {work: {state: 'completed', items: [{id: 'item-completed', identityId: 'worker', state: 'completed', output: '已保存的阶段成果'}]}},
    calls: [], events: []};
  const f = harness({...run, runs: [run]}), tab = f.slots.find(slot => slot.options.key === 'dsho-run-records');
  const page = f.React.createElement(tab.component, tab.options.inject('owner'));
  f.render(page);
  selectRunStage(f, '已完成阶段');
  const text = f.render(page);

  const environment = f.collect(node => node.props?.className?.split(' ').includes('dsho-agent-environment'))[0];
  assert(environment, '阶段详情正常显示执行环境');
  assert.equal(f.collect(node => node.type === 'strong' && node.props.title === 'Claude Code / claude-sonnet-4.5', environment).length, 1,
    '无调用记录时从身份配置显示模型');
  assert(text.includes('已完成阶段'));
  assert(text.includes('已保存的阶段成果'));
  const process = f.collect(node => node.props?.['aria-label'] === 'Agent 执行流程')[0];
  assert(process);
  assert(f.content(process).includes('本阶段暂无 Agent 工具调用记录。'));
  assert.equal(f.collect(node => node.type === 'button' && node.props?.['data-tool-key']).length, 0);
});

test('DSH 身份表单可选择 Agent 预设，并说明工具候选来自该预设', () => {
  const identity = {id: 'id-dsh', name: '实现', responsibility: '改代码', prompt: '', preset: '',
    model: {backend: 'dsh', provider: '', model: '', alias: '', reasoningEffort: ''},
    tools: {dsh: [], claude: {access: 'read', verification: []}, codex: {}}};
  const state = {id: 'flow', name: '预设', nodes: [], edges: [], workflows: [], runs: [], config: {}, capabilities: [],
    identities: [identity],
    presets: [{id: 'standard', name: 'Standard'}, {id: 'minimal', name: 'Minimal', isDefault: true}],
    tools: {items: [{name: 'bash', description: '执行命令'}]},
    models: {dsh: {available: false, groups: []}, cli: {aliases: [], catalog: {}}}};
  const f = harness(state, {sidebar: true, identityInitialForm: JSON.parse(JSON.stringify(identity))});
  const page = f.React.createElement(f.slots.find(slot => slot.options.name === 'settings.section').component);
  f.render(page);
  f.click(node => node.type === 'button' && node.props.role === 'tab' && node.props.children?.[1] === '身份库');
  const text = f.render(page);
  const select = findCombo(f, {label: '身份 DSH Agent 预设'});
  assert(select, 'DSH 身份提供预设下拉');
  assert.equal(select.props.value, '');
  assert.equal(select.props['aria-expanded'], false);
  assert.equal(select.props['aria-haspopup'], 'listbox');
  assert.equal(f.collect(node => node.type === 'select').length, 0, '下拉控件没有原生 select DOM');
  const options = openCombo(f, page, {label: '身份 DSH Agent 预设'});
  assert.deepEqual(options.map(node => node.props['data-value']), ['', 'standard', 'minimal']);
  assert.deepEqual(options.map(node => node.props['aria-selected']), [true, false, false]);
  assert(f.content(options[0]).includes('继承当前会话'));
  assert(f.content(options[2]).includes('宿主默认'));
  assert(text.includes('候选工具来自宿主默认预设'));

  const styleText = f.collect(node => node.type === 'style').map(node => node.props.children).flat(Infinity)
    .filter(value => typeof value === 'string').join('\n');
  assert(styleText.includes('.dsho-select-trigger{'), '下拉触发按钮有统一样式');
  assert(styleText.includes('var(--mac-field'), '触发按钮使用主题字段背景色');
  assert(styleText.includes('.dsho-select-menu button[role=option]:hover'), '选项悬停样式跟随主题');

  findCombo(f, {label: '身份 DSH Agent 预设'}).props.onClick();
  f.render(page);
  let prevented = false;
  const arrowDown = findCombo(f, {label: '身份 DSH Agent 预设'});
  arrowDown.props.onKeyDown({key: 'ArrowDown', preventDefault: () => {prevented = true;}});
  f.render(page);
  assert(prevented, '方向键阻止页面滚动');
  let menu = f.collect(node => node.props?.role === 'listbox')[0];
  assert(menu, '方向键打开选项列表');
  assert.deepEqual(f.collect(node => node.props?.role === 'option', menu).map(node => node.props.tabIndex), [0, -1, -1]);

  menu.props.onKeyDown({key: 'ArrowDown', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  assert.deepEqual(f.collect(node => node.props?.role === 'option', menu).map(node => node.props.tabIndex), [-1, 0, -1]);
  menu.props.onKeyDown({key: 'ArrowUp', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  assert.deepEqual(f.collect(node => node.props?.role === 'option', menu).map(node => node.props.tabIndex), [0, -1, -1]);
  menu.props.onKeyDown({key: 'Home', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  assert.deepEqual(f.collect(node => node.props?.role === 'option', menu).map(node => node.props.tabIndex), [0, -1, -1]);
  menu.props.onKeyDown({key: 'End', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  assert.deepEqual(f.collect(node => node.props?.role === 'option', menu).map(node => node.props.tabIndex), [-1, -1, 0]);

  let stopped = false;
  menu.props.onKeyDown({key: 'Escape', preventDefault() {}, stopPropagation() {stopped = true;}});
  f.render(page);
  assert(stopped, 'Escape 不会继续关闭外层设置界面');
  assert.equal(findCombo(f, {label: '身份 DSH Agent 预设'}).props['aria-expanded'], false);
  assert.equal(f.getFocusedElement()?.props.role, 'combobox', 'Escape 将焦点还给触发按钮');
  assert.equal(findCombo(f, {label: '身份 DSH Agent 预设'}).props.value, '', '关闭菜单时不触发值变更');

  findCombo(f, {label: '身份 DSH Agent 预设'}).props.onKeyDown({key: 'Enter', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  menu.props.onKeyDown({key: 'End', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  menu.props.onKeyDown({key: 'Enter', preventDefault() {}});
  f.render(page);
  assert.equal(findCombo(f, {label: '身份 DSH Agent 预设'}).props.value, 'minimal', 'Enter 选择当前活动选项');
  assert(f.render(page).includes('候选工具来自预设 minimal'));
  findCombo(f, {label: '身份 DSH Agent 预设'}).props.onKeyDown({key: 'Enter', preventDefault() {}});
  f.render(page);
  menu = f.collect(node => node.props?.role === 'listbox')[0];
  menu.props.onKeyDown({key: 'Enter', preventDefault() {}});
  f.render(page);
  assert.equal(findCombo(f, {label: '身份 DSH Agent 预设'}).props.value, 'minimal', '再次确认当前选项不改变值');

  chooseCombo(f, page, 'standard', {label: '身份 DSH Agent 预设'});
  const after = f.render(page);
  const changed = findCombo(f, {label: '身份 DSH Agent 预设'});
  assert.equal(changed.props.value, 'standard');
  assert(after.includes('候选工具来自预设 standard'));
});

test('预览工具结果自动打开当前会话右侧栏，每次调用只打开一次', async () => {
  const f = harness(null, {sidebar: true, runEffects: true});
  const view = f.slots.find(slot => slot.options.name === 'tool.call.toolview');
  const page = f.React.createElement(view.component, {
    ...view.options.inject('preview-session'), phase: 'result', callId: 'preview-call',
    block: {time: Date.now(), content: [{type: 'text', text: '{"openWorkflowPreview":true}'}]},
  });
  f.render(page);
  await f.flushEffects();
  f.render(page);
  await f.flushEffects();
  assert.deepEqual(f.opened, [{sessionId: 'preview-session', kind: 'dsho-workflow-preview'}]);
  f.click(node => f.content(node) === '预览工作流');
  assert.deepEqual(f.opened[1], {sessionId: 'preview-session', kind: 'dsho-workflow-preview'});
});

test('同一工作流运行只自动打开一次记录侧栏，用户可手动重开', () => {
  const f = harness(null, {sidebar: true});
  const entry = f.slots.find(slot => slot.options.id === 'workflow-session-entry');
  const {wakeRecords, openRecords} = entry.options.inject('run-session');
  wakeRecords('first-run');
  wakeRecords('first-run');
  assert.equal(f.opened.length, 1);
  openRecords('first-run');
  wakeRecords('second-run');
  assert.deepEqual(f.opened, Array.from({length: 3}, () => ({sessionId: 'run-session', kind: 'dsho-run-records'})));
});

async function workflowEntryFixture(entryState) {
  const sessionId = 'workflow-entry-session';
  const workflows = [
    {id: 'workflow-current', name: '当前工作流', status: 'ready'},
    {id: 'workflow-next', name: '另一个工作流', status: 'ready'},
    {id: 'workflow-draft', name: '待完善工作流', status: 'draft'},
  ];
  let responseState = {...entryState, workflows};
  const requests = [];
  const f = harness(null, {sidebar: true, runEffects: true,
    setTimeoutImpl: () => 0, clearTimeoutImpl: () => {},
    fetchImpl: async (url, options = {}) => {
      requests.push({url, method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : undefined});
      if (options.method === 'POST') responseState = {...responseState, workflowId: options.body && JSON.parse(options.body).workflowId,
        runId: '', status: '', locked: false};
      return {ok: true, json: async () => ({...responseState})};
    }});
  const slot = f.slots.find(item => item.options.id === 'workflow-session-entry');
  const injected = slot.options.inject(sessionId);
  const page = f.React.createElement(slot.component, {key: sessionId, sessionId, ...injected,
    useSessions: selector => selector({byId: {[sessionId]: {projectionValues: {agentPreset: 'orchestrator'}}}})});
  f.render(page);
  await f.flushEffects();
  f.render(page);
  return {f, page, requests};
}

test('会话输入区在终态运行后同时提供历史记录与工作流重新选择', async () => {
  for (const status of ['completed', 'failed', 'cancelled']) {
    const {f, page, requests} = await workflowEntryFixture({workflowId: 'workflow-current', runId: `run-${status}`, status, locked: false});
    f.render(page);
    assert(f.collect(node => node.type === 'button' && f.content(node) === '打开高级 AI 记录').length === 1,
      `${status} 运行保留历史记录入口`);
    const trigger = f.collect(node => node.type === 'button' && node.props['aria-label'] === '本会话工作流')[0];
    assert(trigger, `${status} 运行仍显示工作流选择器`);
    assert.equal(trigger.props.disabled, false, `${status} 运行允许重新选择工作流`);

    trigger.props.onClick();
    f.render(page);
    assert(f.collect(node => node.props?.['aria-label'] === '可选工作流').length === 1,
      `${status} 运行可打开工作流列表`);
    await f.clickAsync(node => node.type === 'button' && f.content(node) === '当前工作流');
    const selection = requests.find(request => request.method === 'POST' && request.url.endsWith('/v2/session-entry/select'));
    assert.deepEqual(selection?.body, {owner: 'workflow-entry-session', workflowId: 'workflow-current'},
      `${status} 运行再次选择当前工作流时也请求重新选择`);
    f.render(page);
    assert.equal(f.collect(node => node.type === 'button' && f.content(node) === '打开高级 AI 记录').length, 0,
      '重新选择成功后清除当前运行入口');
    assert(f.collect(node => node.type === 'button' && node.props['aria-label'] === '本会话工作流').length === 1);
  }
});

test('活动运行时会话输入区只显示历史记录入口，不能选择其他工作流', async () => {
  const {f, page} = await workflowEntryFixture({workflowId: 'workflow-current', runId: 'run-active', status: 'running', locked: true});
  f.render(page);
  assert.equal(f.collect(node => node.type === 'button' && f.content(node) === '打开高级 AI 记录').length, 1);
  assert.equal(f.collect(node => node.type === 'button' && node.props['aria-label'] === '本会话工作流').length, 0,
    '活动运行锁定时不显示工作流选择器');
  assert.equal(f.collect(node => node.type === 'button' && f.content(node) === '另一个工作流').length, 0,
    '活动运行锁定时不能选择其他工作流');
});

test('补正提示按成果检查状态准确显示', () => {
  function renderRemediation({quality, state = 'completed'}) {
    const item = {id: 'item-remediation', identityId: 'agent-a', state, remediation: {status: 'ok', attempts: 2}};
    if (quality !== undefined) item.quality = quality;
    const {f, page} = agentProcessFixture({items: [item], calls: [
      {id: 'call-remediation', itemId: item.id, identityId: item.identityId, status: 'completed'},
    ], runStatus: state === 'blocked' ? 'blocked' : 'completed'});
    return f.render(page);
  }

  const blocked = renderRemediation({quality: {ok: false, verdict: 'revise', findings: []}, state: 'blocked'});
  assert(blocked.includes('结果格式补正成功（第 2 次）'), '显示格式补正成功记录');
  assert(blocked.includes('成果检查未通过'), 'quality.ok 为 false 时准确显示成果检查未通过');
  assert(!blocked.includes('已通过既有核验'), '成果检查未通过时不能显示已通过核验');

  const passed = renderRemediation({quality: {ok: true, verdict: 'pass', findings: []}});
  assert(passed.includes('成果检查已通过'), 'quality.ok 为 true 时显示检查通过');
  assert(!passed.includes('成果检查结果尚未记录'));

  const unrecorded = renderRemediation({});
  assert(unrecorded.includes('成果检查结果尚未记录'), '缺少 quality 时明确显示检查结果尚未记录');
  assert(!unrecorded.includes('成果检查已通过'));
});
