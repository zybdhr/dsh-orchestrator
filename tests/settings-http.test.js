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
