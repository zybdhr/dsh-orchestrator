import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OrchestratorV2} from '../src/v2/index.js';

function fixture(t, {sessionId = 'original-session', started = true} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsho-recover-terminal-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const terminalId = '12345678-1234-4123-8123-123456789012';
  const directory = join(root, terminalId);
  mkdirSync(directory);
  writeFileSync(join(directory, 'identity.json'), JSON.stringify({sessionId: 'original-session'}));
  if (started) writeFileSync(join(directory, 'started.json'), JSON.stringify({type: 'started', jobId: 'native-job', sessionId}));
  const session = {id: 'original-session', provider: 'claude-code', binding: 'original-binding', profileKey: 'original-profile', turns: 0};
  const run = {id: 'run', status: 'paused', calls: [{id: 'call', itemId: 'item', sessionId: session.id, terminalId, status: 'interrupted'}],
    nodes: {analysis: {state: 'completed', items: []}, implement: {state: 'interrupted', items: [{id: 'item', state: 'interrupted', session}]}}};
  const records = [];
  const service = Object.assign(Object.create(OrchestratorV2.prototype), {
    adapter: {terminals: {root}}, store: {runIds: () => [run.id], readRun: () => run},
    record(state, type, message) {records.push({id: state.id, type, message});},
  });
  return {run, session, records, service};
}

test('宿主恢复用已核对的首轮提交记录保留原生会话，初始化轮次仍为零', t => {
  const f = fixture(t);
  f.service.recover();
  assert.equal(f.session.started, true);
  assert.equal(f.session.turns, 0);
  assert.equal(f.session.id, 'original-session');
  assert.equal(f.run.nodes.analysis.state, 'completed');
  assert.equal(f.run.status, 'paused');
  assert.equal(f.records.length, 1);
});

test('没有提交记录或记录属于其他会话时，不伪造可恢复历史', t => {
  for (const options of [{started: false}, {sessionId: 'another-session'}]) {
    const f = fixture(t, options);
    f.service.recover();
    assert.equal(f.session.started, undefined);
    assert.equal(f.records.length, 0);
  }
});
