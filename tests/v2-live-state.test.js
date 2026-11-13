import test from 'node:test';
import assert from 'node:assert/strict';
import {RunEngine} from '../src/v2/runner.js';
import {BackendHub} from '../src/v2/backends.js';
import {updateLiveState} from '../src/v2/live-state.js';
import {compileWorkflow, validateWorkflow} from '../src/v2/schema.js';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise, resolve};
};

const waitFor = async predicate => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for test condition');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const identity = (id, name) => ({id, name, responsibility: `${name} work`, prompt: '',
  model: {backend: 'dsh', provider: 'provider-a', model: 'model-a', alias: '', reasoningEffort: ''},
  tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}});
const identities = [identity('i1', 'Worker A'), identity('i2', 'Worker B')];
const stage = (id, title, bindings, patch = {}) => ({id, type: 'stage', title, x: 0, y: 0,
  identities: bindings, autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 2,
  requirements: {input: '', output: '', completion: ''}, ...patch});
const workflow = nodes => validateWorkflow({name: 'Live state test', description: '', nodes,
  edges: [{id: 'to-end', from: 'work', to: 'end'}]}, identities);
const runFor = flow => ({id: 'live-state-run', workflow: flow, identities, goal: 'Complete both tasks', cwd: '/tmp',
  status: 'running', nodes: {}, edges: {}, calls: [], events: [], executions: 0, blockedReason: '',
  config: {maxConcurrency: 2, identityConcurrency: 2, maxExecutions: 20, taskTimeoutMs: 5000, executionMode: 'protocol'}});
const resultText = (data = {}) => JSON.stringify({status: 'ok', summary: 'Completed', data, evidence: 'Verified result'});
const makeWorkflow = (bindings, patch) => workflow([
  stage('work', 'Work', bindings, patch), {id: 'end', type: 'end', title: 'End', x: 0, y: 0},
]);

function service(hub, snapshots = []) {
  return {compile: compileWorkflow, hub, preflightTools() {}, record() {},
    saveRun(run) {snapshots.push(structuredClone(run));}};
}

test('RunEngine persists parallel live events before resolution and keeps stream, evidence, and final result separate', async () => {
  const gate = deferred();
  const started = deferred();
  const requests = [];
  const snapshots = [];
  const evidence = {name: 'read_file', input: {path: 'a.txt'}, confirmed: true};
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'provider-a / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      requests.push(request);
      const index = requests.length;
      request.onStart?.({sessionId: `session-${index}`});
      request.onEvent?.({type: 'native', event: {type: 'activity', phase: 'thinking'}});
      request.onEvent?.({type: 'native', event: {type: 'model', model: 'live-model'}});
      request.onEvent?.({type: 'native', event: {type: 'text', text: `stream-${index}`}});
      request.onEvent?.({type: 'native', event: {type: 'tool-start', id: `tool-${index}`, name: 'read_file'}});
      request.onEvent?.({type: 'native', event: {type: 'tool-finish', id: `tool-${index}`, name: 'read_file', success: true}});
      const tools = request.identity.id === 'i1' ? [evidence] : [];
      if (tools.length) request.onEvent?.({type: 'native', event: {type: 'tool', tool: evidence}});
      if (requests.length === 2) started.resolve();
      await gate.promise;
      return {text: resultText({worker: request.identity.id}), session: {id: `session-${index}`, binding: request.binding}, toolCalls: tools};
    },
  };
  const run = runFor(makeWorkflow([
    {identityId: 'i1', duties: 'Task A', access: 'read'},
    {identityId: 'i2', duties: 'Task B', access: 'read'},
  ]));
  const pending = new RunEngine(service(hub, snapshots)).execute(run, {signal: new AbortController().signal});
  await started.promise;
  await waitFor(() => snapshots.some(snapshot => snapshot.calls.length === 2 &&
    snapshot.calls.every(call => call.live?.text.startsWith('stream-'))));

  assert.equal(run.calls.length, 2);
  assert(run.calls.every(call => call.status === 'running'));
  assert(run.calls.every(call => call.live.text.startsWith('stream-')));
  assert(snapshots.some(snapshot => snapshot.calls.every(call => call.status === 'running' && call.live?.text)));
  assert(run.calls.some(call => call.toolCalls.length === 1), 'confirmed tool evidence is visible while invocation is running');

  gate.resolve();
  const verdict = await pending;
  assert.equal(verdict.status, 'completed');
  assert.equal(run.calls.length, 2);
  for (const call of run.calls) {
    assert.equal(call.status, 'completed');
    assert.equal(call.live.phase, 'completed');
    assert.equal(call.live.model, 'live-model');
    assert.match(call.live.text, /^stream-/);
    assert.equal(call.live.tools.length, 1);
    assert.equal(call.live.tools[0].status, 'completed');
    assert.equal(call.output, resultText({worker: call.identityId}));
    assert(!call.output.includes('stream-'), 'final structured output does not absorb streamed display text');
  }
  assert.deepEqual(run.calls.find(call => call.identityId === 'i1').toolCalls, [evidence]);
  assert.deepEqual(run.calls.find(call => call.identityId === 'i2').toolCalls, []);
});

test('RunEngine ignores late live callbacks after abort', async () => {
  const gate = deferred();
  const started = deferred();
  const snapshots = [];
  let request;
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'provider-a / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(value) {
      request = value;
      value.onEvent?.({type: 'native', event: {type: 'text', text: 'before abort'}});
      started.resolve();
      await gate.promise;
      return {text: resultText(), sessionId: 'late-session', toolCalls: []};
    },
  };
  const run = runFor(makeWorkflow([{identityId: 'i1', duties: 'Task A', access: 'read'}], {maxConcurrency: 1}));
  const controller = new AbortController();
  const pending = new RunEngine(service(hub, snapshots)).execute(run, {signal: controller.signal});
  await started.promise;
  controller.abort(new Error('cancelled'));
  const liveDuringCleanup = structuredClone(run.calls[0].live);
  request.onEvent?.({type: 'native', event: {type: 'text', text: 'text during cleanup'}});
  assert.deepEqual(run.calls[0].live, liveDuringCleanup);
  gate.resolve();
  const verdict = await pending;
  assert.equal(verdict.status, 'interrupted');
  assert.equal(run.calls[0].status, 'interrupted');
  const savedCount = snapshots.length;
  const liveAtAbort = structuredClone(run.calls[0].live);

  request.onEvent?.({type: 'native', event: {type: 'text', text: 'late text'}});
  request.onEvent?.({type: 'native', event: {type: 'tool', tool: {name: 'write_file', confirmed: true}}});
  assert.deepEqual(run.calls[0].live, liveAtAbort);
  assert.deepEqual(run.calls[0].toolCalls, []);
  assert.equal(snapshots.length, savedCount);
});

test('live state bounds text to 16k characters and tool history to 100 entries', () => {
  const call = {};
  updateLiveState(call, {type: 'text', text: 'x'.repeat(16100)}, '2026-11-06T00:00:00.000Z');
  for (let index = 0; index < 105; index++) {
    updateLiveState(call, {type: 'tool-start', id: `tool-${index}`, name: 'read_file'}, '2026-11-06T00:00:01.000Z');
  }
  assert.equal(call.live.text.length, 16000);
  assert.equal(call.live.truncated, true);
  assert.equal(call.live.tools.length, 100);
  assert.equal(call.live.tools[0].id, 'tool-5');
  assert.equal(call.live.tools.at(-1).id, 'tool-104');
});

test('live state retains its first 8k preview across deltas while keeping a 16k tail and final output separate', () => {
  const call = {output: 'final structured result'};
  const first = 'a'.repeat(9000), second = 'b'.repeat(8000), third = 'c'.repeat(3000);
  updateLiveState(call, {type: 'text', text: first}, '2026-11-06T00:00:00.000Z');
  assert.equal(call.live.previewText, undefined);
  updateLiveState(call, {type: 'text', text: second}, '2026-11-06T00:00:01.000Z');
  const preview = `${first}${second}`.slice(0, 8000);
  assert.equal(call.live.previewText, preview);
  assert.equal(call.live.text, `${first}${second}`.slice(-16000));
  assert.equal(call.live.truncated, true);

  updateLiveState(call, {type: 'text', text: third}, '2026-11-06T00:00:02.000Z');
  assert.equal(call.live.previewText, preview);
  assert.equal(call.live.previewText.length, 8000);
  assert.equal(call.live.text.length, 16000);
  assert.equal(call.live.text, `${first}${second}${third}`.slice(-16000));
  assert.equal(call.output, 'final structured result');
});

test('failed calls record failed live tools without adding confirmed tool evidence', async () => {
  const hub = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'provider-a / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      request.onEvent?.({type: 'native', event: {type: 'tool-start', id: 'failed-tool', name: 'write_file'}});
      request.onEvent?.({type: 'native', event: {type: 'tool-finish', id: 'failed-tool', name: 'write_file', success: false}});
      throw new Error('provider failed');
    },
  };
  const run = runFor(makeWorkflow([{identityId: 'i1', duties: 'Task A', access: 'read'}], {maxConcurrency: 1}));
  const verdict = await new RunEngine(service(hub)).execute(run, {signal: new AbortController().signal});
  assert.equal(verdict.status, 'failed');
  assert.equal(run.calls[0].status, 'failed');
  assert.deepEqual(run.calls[0].toolCalls, []);
  assert.equal(run.calls[0].live.tools[0].status, 'failed');
});

test('BackendHub resolves explicit models without inheriting the default model alias or effort', async () => {
  const models = [{provider: 'claude-code', model: 'deepseek-v4.1-flash', alias: 'claude-deepseek-default',
    reasoningEffort: 'high', default: true}];
  const hub = new BackendHub({ctx: {}, native: {}, adapter: {providers: () => ['claude-code']}, modelConfig: () => models});
  const identityModel = {backend: 'claude-code', provider: 'claude-code', model: 'deepseek-v4.1-flash',
    alias: 'claude-deepseek-default', reasoningEffort: 'high'};

  const explicit = await hub.resolve({backend: 'claude-code', provider: '', model: 'opus', alias: 'claude-deepseek-default', reasoningEffort: ''}, identityModel);
  assert.equal(explicit.model, 'opus');
  assert.equal(explicit.alias, '');
  assert.equal(explicit.reasoningEffort, '');

  const deletedAlias = await hub.resolve({backend: 'claude-code', provider: '', model: 'opus', alias: 'deleted-default', reasoningEffort: ''}, identityModel);
  assert.equal(deletedAlias.model, 'opus');
  assert.equal(deletedAlias.alias, '');
  assert.equal(deletedAlias.reasoningEffort, '');

  const defaultTarget = await hub.resolve({backend: 'claude-code'}, identityModel);
  assert.equal(defaultTarget.model, 'deepseek-v4.1-flash');
  assert.equal(defaultTarget.alias, 'claude-deepseek-default');
  assert.equal(defaultTarget.reasoningEffort, 'high');

  const aliasTarget = await hub.resolve({backend: 'claude-code', alias: 'claude-deepseek-default'}, identityModel);
  assert.equal(aliasTarget.model, 'deepseek-v4.1-flash');
  assert.equal(aliasTarget.reasoningEffort, 'high');
  await assert.rejects(() => hub.resolve({backend: 'claude-code', alias: 'missing-alias'}, identityModel), /模型别名不存在/);
});
