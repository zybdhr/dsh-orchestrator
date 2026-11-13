import test from 'node:test';
import assert from 'node:assert/strict';
import {compileWorkflow, validateWorkflow} from '../src/v2/schema.js';
import {RunEngine} from '../src/v2/runner.js';
import {canRecoverAuthorizationTimeout, recoverAuthorizationTimeout} from '../src/v2/permission-timeout-recovery.js';

const identities = [
  {id: 'developer', name: '开发', responsibility: '', prompt: '', model: {backend: 'dsh', provider: 'p', model: 'm', alias: '', reasoningEffort: ''}, tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}},
  {id: 'reviewer', name: '审核', responsibility: '', prompt: '', model: {backend: 'dsh', provider: 'p', model: 'm', alias: '', reasoningEffort: ''}, tools: {dsh: [], claude: {access: 'read', verification: []}, codex: {}}},
];

const stage = (id, title, identityId, access = 'read') => ({id, type: 'stage', title, x: 0, y: 0,
  identities: [{identityId, duties: title, access}], autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '',
  maxItems: 6, maxConcurrency: 1, requirements: {input: '', output: '', completion: ''}});

function makeWorkflow() {
  return validateWorkflow({name: '授权超时恢复测试', description: '', nodes: [
    {id: 'start', type: 'start', title: '开始', x: 0, y: 0},
    stage('analyze', '目标梳理', 'reviewer'),
    stage('plan', '计划', 'reviewer'),
    {id: 'rework', type: 'loop', title: '实现与审核', x: 0, y: 0, bodyEntryId: 'develop', exitSourceId: 'review', exitPath: 'data.approved', exitOp: 'eq', exitValue: true, maxIterations: 3},
    stage('develop', '实现', 'developer', 'write'),
    stage('verify', '验证', 'developer', 'write'),
    stage('review', '审核', 'reviewer'),
    stage('report', '报告', 'reviewer'),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], edges: [
    {id: 'e0', from: 'start', to: 'analyze'}, {id: 'e1', from: 'analyze', to: 'plan'}, {id: 'e2', from: 'plan', to: 'rework'},
    {id: 'e3', from: 'rework', to: 'develop'}, {id: 'e4', from: 'develop', to: 'verify'}, {id: 'e5', from: 'verify', to: 'review'},
    {id: 'e6', from: 'review', to: 'rework'}, {id: 'e7', from: 'rework', to: 'report'}, {id: 'e8', from: 'report', to: 'end'},
  ]}, identities);
}

function node(state, patch = {}) {
  return {state, iteration: 0, plan: null, items: [], output: '', parsed: null, error: '', startedAt: null, endedAt: null, rounds: [], ...patch};
}

function failedRun(patch = {}) {
  const workflow = makeWorkflow();
  const session = {id: 'native-session', provider: 'dsh', binding: 'developer:write', profileKey: 'profile', turns: 0, started: true, resumable: true};
  const item = {id: 'develop-item', key: 'work_1', dependsOn: [], role: 'work', identityId: 'developer', duties: '实现', access: 'write', state: 'failed',
    session, output: '', parsed: null, error: '调用超时（600000ms）', callIds: ['old-call', 'timeout-call'], activeAttemptId: 'timeout-attempt', startedAt: null, endedAt: '2026-10-29T09:07:09.016Z'};
  const nodes = {
    start: node('completed', {output: '目标', parsed: {status: 'ok', data: {}}}),
    analyze: node('completed', {output: '分析', parsed: {status: 'ok', data: {}}}),
    plan: node('completed', {output: '计划', parsed: {status: 'ok', data: {}}}),
    rework: node('failed', {currentIteration: 0, inRound: false, error: '调用超时（600000ms）'}),
    develop: node('failed', {plan: [{identityId: 'developer', duties: '实现', access: 'write'}], items: [item], error: item.error}),
    verify: node('skipped'), review: node('skipped'), report: node('skipped'), end: node('skipped'),
  };
  const edges = {e0: {status: 'active'}, e1: {status: 'active'}, e2: {status: 'active'}, e3: {status: 'pending'}, e4: {status: 'skipped'}, e5: {status: 'skipped'}, e6: {status: 'pending'}, e7: {status: 'skipped'}, e8: {status: 'skipped'}};
  const run = {id: 'run', owner: 'owner', workflow, identities, goal: '交付目标', cwd: '/tmp', status: 'failed', nodes, edges,
    calls: [
      {id: 'old-call', nodeId: 'develop', itemId: 'develop-item', status: 'interrupted', error: '用户暂停', sessionId: 'native-session', terminalId: 'old-terminal', binding: 'developer:write', attemptId: 'old-attempt'},
      {id: 'timeout-call', nodeId: 'develop', itemId: 'develop-item', status: 'failed', error: '调用超时（600000ms）', waitingForApproval: true, sessionId: 'native-session', terminalId: 'terminal', binding: 'developer:write', attemptId: 'timeout-attempt'},
    ], events: [{type: 'failed', message: '历史失败'}], executions: 2,
    config: {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 100, taskTimeoutMs: 600000, executionMode: 'protocol'},
    blockedReason: '调用超时（600000ms）', pauseRequested: false, cancelRequested: false, ...patch};
  return run;
}

test('授权等待超时只迁移为暂停检查点，保留会话、失败调用和已完成前置节点', () => {
  const run = failedRun();
  const result = recoverAuthorizationTimeout(run, {at: '2026-10-29T10:00:00.000Z'});
  assert.equal(result.recovered, true);
  assert.equal(run.status, 'paused');
  assert.equal(run.nodes.start.state, 'completed');
  assert.equal(run.nodes.analyze.state, 'completed');
  assert.equal(run.nodes.plan.state, 'completed');
  assert.equal(run.nodes.rework.state, 'interrupted');
  assert.equal(run.nodes.rework.inRound, true);
  assert.equal(run.nodes.develop.state, 'interrupted');
  assert.equal(run.nodes.develop.items[0].state, 'interrupted');
  assert.equal(run.nodes.develop.items[0].session.id, 'native-session');
  assert.equal(run.nodes.develop.items[0].sessionReuseRequired, true);
  assert.equal(run.calls[1].status, 'failed');
  assert.equal(run.calls[1].waitingForApproval, true);
  assert.equal(run.nodes.verify.state, 'pending');
  assert.equal(run.nodes.review.state, 'pending');
  assert.equal(run.nodes.report.state, 'pending');
  assert.equal(run.nodes.end.state, 'pending');
  assert.equal(run.edges.e4.status, 'pending');
  assert.equal(run.edges.e5.status, 'pending');
  assert.equal(run.edges.e7.status, 'pending');
  assert.equal(run.edges.e8.status, 'pending');
});

test('恢复后的检查点通过 RunEngine 续用同一 session 并继续验证、审核和报告', async () => {
  const run = failedRun();
  assert.equal(recoverAuthorizationTimeout(run).recovered, true);
  let continued = false;
  const service = {
    compile: compileWorkflow,
    saveRun() {},
    record(value, type, message, extra) {value.events.push({type, message, ...extra});},
    preflightTools() {},
    hub: {
      async resolve() {return {backend: 'dsh', provider: 'p', model: 'm', display: 'dsh / m'};},
      binding({identity, access}) {return `${identity.id}:${access}`;},
      async invoke(request) {
        if (request.prompt.includes('环节：实现')) {
          continued = request.previousSession?.id === 'native-session';
          assert.equal(request.previousSession?.binding, 'developer:write');
          return {text: JSON.stringify({status: 'ok', summary: '实现完成', data: {changed: true}}), session: {id: 'native-session', binding: request.binding}, sessionId: 'native-session', toolCalls: [], usage: null};
        }
        if (request.prompt.includes('环节：审核')) return {text: JSON.stringify({status: 'ok', summary: '通过', data: {approved: true}}), sessionId: 'review-session', session: {id: 'review-session', binding: request.binding}, toolCalls: [], usage: null};
        return {text: JSON.stringify({status: 'ok', summary: '完成', data: {passed: true}}), sessionId: `session-${request.binding}`, session: {id: `session-${request.binding}`, binding: request.binding}, toolCalls: [], usage: null};
      },
    },
  };
  const verdict = await new RunEngine(service).execute(run, {signal: new AbortController().signal, confirmInterrupted: true});
  assert.equal(continued, true);
  assert.equal(verdict.status, 'completed');
  assert.equal(run.nodes.rework.state, 'completed');
  assert.equal(run.nodes.verify.state, 'completed');
  assert.equal(run.nodes.review.state, 'completed');
  assert.equal(run.nodes.report.state, 'completed');
  assert.equal(run.nodes.end.state, 'completed');
});

test('非授权超时、已完成下游和不同 session 均拒绝恢复，运行不变', () => {
  for (const mutate of [
    run => {run.calls[1].waitingForApproval = false;},
    run => {run.nodes.verify.state = 'completed';},
    run => {run.calls[1].sessionId = 'other-session';},
  ]) {
    const run = failedRun();
    mutate(run);
    const before = JSON.stringify(run);
    assert.equal(canRecoverAuthorizationTimeout(run), false);
    assert.equal(recoverAuthorizationTimeout(run).recovered, false);
    assert.equal(JSON.stringify(run), before);
  }
});
