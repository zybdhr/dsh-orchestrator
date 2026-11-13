import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {mountRoutes} from '../src/http.js';

test('设置页不再提供会话选择入口，未登录请求一律被拒绝', async () => {
  let handler;
  const connection = {requestRejection: req => req.headers.cookie === 'login' ? undefined : 401};
  mountRoutes({get: name => name === 'connection' ? connection : {}, webServer: {register(spec) {handler = spec.handler;}}}, {});
  async function request(cookie) {
    const req = Readable.from([]); req.url = '/dsh-orchestrator/api/v2/sessions'; req.method = 'GET'; req.headers = {cookie};
    const result = {};
    await handler(req, {writeHead(code) {result.code = code;}, end(body) {result.body = body ? JSON.parse(body) : undefined;}});
    return result;
  }
  assert.equal((await request('')).code, 401);
  // 已删除的入口不再回落到 503 或返回会话清单
  assert.notEqual((await request('login')).code, 200);
});

test('设置页只保留配置入口，启动运行改由会话输入区发起', async () => {
  let handler;
  const sent = [];
  const v2 = {start() {sent.push('start'); return {id: 'x'};}};
  mountRoutes({get: () => ({requestRejection() {}}), webServer: {register(spec) {handler = spec.handler;}}}, {}, v2);
  const req = Readable.from([JSON.stringify({owner: 'o', workflowId: 'w', goal: 'g', cwd: '/p'})]);
  req.url = '/dsh-orchestrator/api/v2/run/start'; req.method = 'POST';
  req.headers = {'content-type': 'application/json'};
  const result = {};
  await handler(req, {writeHead(code) {result.code = code;}, end() {}});
  assert.notEqual(result.code, 200, 'run/start 路由已移除');
  assert.deepEqual(sent, [], '不通过设置页直接启动运行');
});

test('记录清单绑定当前会话，不读取模型目录，保存草稿显式传递模式', async () => {
  let handler, draftMode;
  const v2 = {list(owner) {assert.equal(owner, 'owner-a'); return [{id: 'run-a', owner}];},
    saveWorkflow(workflow, options) {draftMode = options.draft; return workflow;}};
  mountRoutes({get: () => ({requestRejection() {}}), webServer: {register(spec) {handler = spec.handler;}}}, {}, v2);
  const request = async (path, body) => {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.url = `/dsh-orchestrator/api/v2/${path}`; req.method = body ? 'POST' : 'GET';
    req.headers = {host: 'localhost', 'x-dsh-orchestrator': '1', 'content-type': 'application/json'};
    const result = {};
    await handler(req, {writeHead(code) {result.code = code;}, end(data) {result.body = JSON.parse(data);}});
    return result;
  };
  assert.deepEqual((await request('runs?owner=owner-a')).body.runs, [{id: 'run-a', owner: 'owner-a'}]);
  assert.deepEqual((await request('runs')).body.runs, []);
  assert.equal((await request('workflow/save', {workflow: {name: '草稿'}, draft: true})).code, 200);
  assert.equal(draftMode, true);
});

test('已移除的终端与重试启动路由拒绝请求，运行读取和暂停取消路由保留', async () => {
  let handler;
  const backendCalls = [];
  const snapshots = [];
  const controls = [];
  const forbidden = name => (...args) => {backendCalls.push({name, args}); return {ok: true};};
  const connection = {requestRejection: req => req.headers.cookie === 'login' ? undefined : 401};
  const engine = {
    listTerminals: forbidden('engine.listTerminals'),
    getTerminals: forbidden('engine.getTerminals'),
    controlTerminal: forbidden('engine.controlTerminal'),
    terminalControl: forbidden('engine.terminalControl'),
    terminals: {list: forbidden('engine.terminals.list'), control: forbidden('engine.terminals.control'),
      execute: forbidden('engine.terminals.execute')},
    snapshot: forbidden('engine.snapshot'),
    adapter: {terminals: {list: forbidden('engine.adapter.terminals.list'), owned: forbidden('engine.adapter.terminals.owned'),
      snapshot: forbidden('engine.adapter.terminals.snapshot'), takeover: forbidden('engine.adapter.terminals.takeover'),
      reopen: forbidden('engine.adapter.terminals.reopen'), input: forbidden('engine.adapter.terminals.input'),
      release: forbidden('engine.adapter.terminals.release')}},
  };
  const v2 = {
    snapshot(id, owner) {snapshots.push({id, owner}); return {id, owner, status: 'running'};},
    control(id, owner, action) {controls.push({id, owner, action}); return {id, owner, status: action === 'pause' ? 'paused' : 'cancelled'};},
    listTerminals: forbidden('v2.listTerminals'),
    getTerminals: forbidden('v2.getTerminals'),
    controlTerminal: forbidden('v2.controlTerminal'),
    terminalControl: forbidden('v2.terminalControl'),
    retryBootstrap: forbidden('v2.retryBootstrap'),
    retryTerminalBootstrap: forbidden('v2.retryTerminalBootstrap'),
  };
  mountRoutes({get: name => name === 'connection' ? connection : {}, webServer: {register(spec) {handler = spec.handler;}}}, engine, v2);

  async function request(method, path, body, cookie = 'login') {
    const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    req.url = path; req.method = method;
    req.headers = {cookie, host: 'localhost', 'content-type': 'application/json', 'x-dsh-orchestrator': '1'};
    const result = {};
    await handler(req, {writeHead(code) {result.code = code;}, end(data) {result.body = data ? JSON.parse(data) : undefined;}});
    return result;
  }

  const removedRoutes = [
    {method: 'GET', path: '/dsh-orchestrator/api/terminals?owner=owner-a'},
    {method: 'POST', path: '/dsh-orchestrator/api/terminal/control', body: {id: 'terminal-a', owner: 'owner-a', action: 'takeover'}},
    {method: 'POST', path: '/dsh-orchestrator/api/v2/run/retry-bootstrap', body: {id: 'run-a', owner: 'owner-a'}},
  ];
  for (const route of removedRoutes) {
    assert.equal((await request(route.method, route.path, route.body, '')).code, 401, `${route.method} ${route.path} still requires login`);
  }
  for (const route of removedRoutes) {
    const response = await request(route.method, route.path, route.body);
    assert(![200, 201, 202, 204].includes(response.code), `${route.method} ${route.path} must not succeed`);
  }
  assert.deepEqual(backendCalls, [], 'removed routes must not call terminal or retry backends');

  const run = await request('GET', '/dsh-orchestrator/api/v2/run?id=run-a&owner=owner-a');
  assert.equal(run.code, 200);
  assert.deepEqual(run.body, {id: 'run-a', owner: 'owner-a', status: 'running'});
  assert.deepEqual(snapshots, [{id: 'run-a', owner: 'owner-a'}]);
  for (const action of ['pause', 'cancel']) {
    const controlled = await request('POST', '/dsh-orchestrator/api/v2/run/control', {id: 'run-a', owner: 'owner-a', action});
    assert.equal(controlled.code, 200);
    assert.equal(controlled.body.run.status, action === 'pause' ? 'paused' : 'cancelled');
  }
  assert.deepEqual(controls, [{id: 'run-a', owner: 'owner-a', action: 'pause'}, {id: 'run-a', owner: 'owner-a', action: 'cancel'}]);
});
