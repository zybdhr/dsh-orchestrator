/**
 * 故障模拟测试：单一固定种子驱动确定性随机，组合模拟重启、暂停恢复、取消、
 * 重复回复、消息重送、迟到事件/迟到结果、卡死与连接失败重试、结果补正和人工确认。
 *
 * 本测试防的失败方式：
 * - 已完成的工作项在重启/续轮后被重复执行；
 * - 重复回复或重送消息把同一事项启动两次；
 * - 取消/终态之后，迟到事件或迟到结果改写当前状态；
 * - 等待用户答复或确认的状态在重启后丢失、无法恢复；
 * - 写入互斥或并发上限在任何交错下被破坏；
 * - 自动重试/结果补正超出次数上限造成失控循环。
 *
 * 复现：任何失败都会带上种子、步数、操作序列和可直接粘贴的重放命令，例如
 *   DSHO_SIM_SEEDS=20260101 DSHO_SIM_STEPS=17 npm test -- tests/v2-fault-sim.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OrchestratorV2} from '../src/v2/index.js';
import {V2Store} from '../src/v2/store.js';
import {RunEngine} from '../src/v2/runner.js';
import {validateWorkflow} from '../src/v2/schema.js';

// —— 确定性随机（mulberry32）：同一种子必须产生完全相同的操作与故障序列 ——
function prng(seed) {
  let state = seed >>> 0;
  return n => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const MAX_CALLS_PER_ITEM_LIFE = 6; // 首次 + 卡死/连接/会话恢复各 1 次自动重试 + 2 次结果补正
const REMEDIATION_MARKER = '# 结果补正';

const identity = (id, name) => ({id, name, responsibility: `${name}职责`, prompt: '',
  model: {backend: 'dsh', provider: 'provider-a', model: 'model-a', alias: '', reasoningEffort: ''},
  tools: {dsh: [], claude: {access: 'write', verification: []}, codex: {}}});
const identities = () => [identity('i1', '开发'), identity('i2', '审核')];
const stageNode = (id, title, bindings, patch = {}) => ({id, type: 'stage', title, x: 0, y: 0,
  identities: bindings, autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '',
  maxItems: 6, maxConcurrency: 2, requirements: {input: '', output: '', completion: ''}, ...patch});

/** 固定拓扑：分析 → 混合读写开发（写互斥压力）→ 人工确认 → 复核 → 结束。 */
function simWorkflow() {
  return validateWorkflow({name: '故障模拟流程', description: '组合故障模拟', nodes: [
    stageNode('analyze', '分析', [{identityId: 'i1', duties: '分析目标', access: 'read'}]),
    stageNode('dev', '开发', [{identityId: 'i1', duties: '模块 A', access: 'read'}, {identityId: 'i2', duties: '模块 B', access: 'write'}]),
    stageNode('confirm', '确认', [{identityId: 'i1', duties: '整理成果', access: 'read'}], {requireConfirmation: true}),
    stageNode('review', '复核', [{identityId: 'i2', duties: '独立复核', access: 'read'}]),
    {id: 'end', type: 'end', title: '结束', x: 0, y: 0},
  ], edges: [
    {id: 'e1', from: 'analyze', to: 'dev'}, {id: 'e2', from: 'dev', to: 'confirm'},
    {id: 'e3', from: 'confirm', to: 'review'}, {id: 'e4', from: 'review', to: 'end'},
  ]}, identities());
}

const ok = (data = {}, summary = '完成') => JSON.stringify({status: 'ok', summary, data, evidence: '模拟证据'});

// —— 故障注入 hub：所有故障决定都来自种子化随机数；faultless 用于元测试 ——
function makeSimHub(random, world, {faultless = false} = {}) {
  const stats = {calls: 0, perItem: new Map(), active: [], violations: []};
  const faultState = {asked: new Set(), connectionUsed: new Set(), blockedUsed: new Set(), garbageUsed: new Map()};
  const enter = request => {
    const itemId = request.callInfo?.itemId ?? 'unknown';
    stats.calls += 1;
    stats.perItem.set(itemId, (stats.perItem.get(itemId) ?? 0) + 1);
    stats.active.push({itemId, access: request.access, identityId: request.identity?.id});
    // 写入互斥与并发上限：任何时刻写调用独占；总量与身份并发不超限。
    const writes = stats.active.filter(entry => entry.access === 'write').length;
    if (writes > 0 && stats.active.length !== 1) stats.violations.push(`写调用期间存在 ${stats.active.length} 个并发调用`);
    if (stats.active.length > world.config.maxConcurrency) stats.violations.push(`并发 ${stats.active.length} 超过上限 ${world.config.maxConcurrency}`);
    const perIdentity = new Map();
    for (const entry of stats.active) perIdentity.set(entry.identityId, (perIdentity.get(entry.identityId) ?? 0) + 1);
    for (const [id, count] of perIdentity) if (count > world.config.identityConcurrency) {
      stats.violations.push(`身份 ${id} 并发 ${count} 超过上限 ${world.config.identityConcurrency}`);
    }
  };
  const respond = (request, body) => {
    const id = `sim-sess-${stats.calls}-${randomUUID().slice(0, 8)}`;
    request.onStart?.({sessionId: id});
    return {text: body, sessionId: id, session: {id, binding: request.binding, provider: 'dsh'}, toolCalls: [], usage: null};
  };
  const api = {
    async resolve() {return {backend: 'dsh', provider: 'provider-a', model: 'model-a', display: 'dsh / model-a'};},
    binding({identity: actor, access}) {return `${actor.id}:${access}`;},
    async invoke(request) {
      enter(request);
      const itemId = request.callInfo?.itemId ?? 'unknown';
      try {
        if (faultless) {
          await delay(1);
          return respond(request, ok({sim: true}, '模拟完成'));
        }
        const isRemediation = request.prompt.includes(REMEDIATION_MARKER);
        if (isRemediation) {
          await delay(random(3));
          return respond(request, random(100) < 70 ? ok({remedied: true}, '补正后的结构化结果') : '补正后仍是散文');
        }
        const roll = random(100);
        if (roll < 6 && !faultState.connectionUsed.has(itemId)) {
          faultState.connectionUsed.add(itemId);
          throw new Error('提供方未注册：codex');
        }
        if (roll < 12) {
          // 卡死：挂起直到卡死计时器中止；30ms 后“迟到的结果”自行返回，必须被忽略。
          const late = new Promise(resolve => setTimeout(() => resolve(respond(request, ok({late: true}, '迟到结果'))), 30));
          late.catch(() => {});
          await new Promise((resolve, reject) => request.signal.addEventListener('abort',
            () => reject(request.signal.reason ?? new Error('已取消')), {once: true}));
          return await late;
        }
        if (roll < 20 && !faultState.asked.has(itemId) && request.access === 'read') {
          faultState.asked.add(itemId);
          await delay(random(3));
          return respond(request, JSON.stringify({status: 'ok', summary: '需要用户确认口径', evidence: '模拟证据',
            data: {needsUserInput: true, userQuestion: `工作项 ${itemId.slice(0, 8)} 需要确认：口径 A 还是 B？`}}));
        }
        if (roll < 26 && (faultState.garbageUsed.get(itemId) ?? 0) < 2) {
          faultState.garbageUsed.set(itemId, (faultState.garbageUsed.get(itemId) ?? 0) + 1);
          await delay(random(3));
          return respond(request, '工作做完了，但这份回复不是 JSON');
        }
        if (roll < 29 && !faultState.blockedUsed.has(itemId)) {
          faultState.blockedUsed.add(itemId);
          await delay(random(3));
          return respond(request, JSON.stringify({status: 'blocked', summary: '模拟业务阻塞：缺少必要输入', data: {}, evidence: ''}));
        }
        await delay(1 + random(6));
        if (random(100) < 40) world.stalePool.push({request, atStep: world.step}); // 登记进“迟到事件”池
        return respond(request, ok({sim: true, itemId: itemId.slice(0, 8)}, '模拟完成'));
      } finally {
        const index = stats.active.findIndex(entry => entry.itemId === itemId);
        if (index >= 0) stats.active.splice(index, 1);
      }
    },
  };
  return {api, stats};
}

// —— 模拟世界：真实 V2Store 持久化 + OrchestratorV2 原型服务 ——
function makeWorld(seed, {faultless = false} = {}) {
  const random = prng(seed);
  const root = mkdtempSync(join(tmpdir(), `dsho-sim-${seed}-`));
  const config = {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 60,
    taskTimeoutMs: 1500, stallTimeoutMs: 20, executionMode: 'protocol'};
  const world = {seed, random, root, config, step: 0, opLog: [], stalePool: [],
    terminalSnapshot: null, itemStates: new Map(), itemLives: new Map(), completedBaseline: new Map(),
    sourceIds: 0, service: null, runId: null, hub: null, promise: null};
  const hub = makeSimHub(random, world, {faultless});
  world.hub = hub;
  world.makeService = () => {
    const s = Object.create(OrchestratorV2.prototype);
    s.store = new V2Store(root);
    s.hub = hub.api;
    s.active = null;
    s.ctx = undefined;
    s.preflight = async () => {};
    s.preflightTools = () => {};
    s.wakeSession = () => Promise.resolve(); // 模拟环境不投递会话通知
    s.engine = new RunEngine(s, {sleep: async () => {}});
    s.recover();
    return s;
  };
  world.read = () => world.service.store.readRun(world.runId);
  world.start = () => {
    world.service = world.makeService();
    const run = {version: 2, id: randomUUID(), owner: 'sim-owner', workflowId: 'sim-flow',
      workflow: simWorkflow(), workflowName: '故障模拟流程', identities: identities(),
      goal: '在故障组合下保持调度不变量', cwd: root, status: 'running', revision: 0,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), startedAt: new Date().toISOString(),
      endedAt: null, executions: 0, blockedReason: '', nodes: {}, edges: {}, calls: [], events: [], messages: [],
      pauseRequested: false, cancelRequested: false, config: {...config}};
    world.runId = run.id;
    world.service.store.writeRun(run);
    world.promise = world.service.launch(run, {}, false);
    return run;
  };
  world.log = op => {world.opLog.push(`${world.step}:${op}`);};
  world.fail = message => {
    throw new Error(`种子 ${seed} 第 ${world.step} 步失败：${message}\n重放：DSHO_SIM_SEEDS=${seed} DSHO_SIM_STEPS=${world.step + 1} npm test -- tests/v2-fault-sim.test.js\n最近操作：${world.opLog.slice(-15).join(' → ')}`);
  };
  /** 操作与引擎收口之间的合法竞态：服务层按设计拒绝，模拟按空操作处理。 */
  world.tolerate = (error, patterns) => {
    const message = String(error?.message ?? error);
    if (patterns.some(pattern => pattern.test(message))) return true;
    world.fail(`操作被意外拒绝：${message}`);
    return false;
  };
  world.cleanup = () => rmSync(root, {recursive: true, force: true});
  return world;
}

// —— 不变量：每一步之后全部检查 ——
function checkInvariants(world, label) {
  const run = world.read();
  const {stats} = world.hub;
  if (stats.violations.length) world.fail(`写入互斥/并发被破坏（${label}）：${stats.violations.join('；')}`);
  if (run.executions > run.config.maxExecutions) world.fail(`调用预算被突破（${label}）：${run.executions}`);
  // 已完成工作项不得被再次执行：
  // - completed 期间 callIds 不得增长（任何再执行都会追加调用记录）；
  // - 离开 completed 状态只能由待送达的用户消息（续轮）授权；
  // - hub 实际调用数不得超过持久化调用记录（不允许无记录的执行）；
  // - 每个工作项每轮生命的调用数受“重试 + 补正”上限约束。
  for (const [nodeId, nr] of Object.entries(run.nodes ?? {})) {
    for (const item of nr.items ?? []) {
      const hubCount = stats.perItem.get(item.id) ?? 0;
      const recorded = (item.callIds ?? []).length;
      if (hubCount > recorded) {
        world.fail(`发现无调用记录的执行（${label}）：node=${nodeId} item=${item.id} hub=${hubCount} 持久化=${recorded}`);
      }
      // 中断后经显式恢复重新排队 = 新的一轮生命（自动重试预算随之刷新，属产品设计）；
      // interrupted → 任何其他状态的迁移只可能由显式恢复触发，采样不会漏（恢复只能发生在操作步）。
      const previousState = world.itemStates.get(item.id);
      if (previousState === 'interrupted' && item.state !== 'interrupted') {
        world.itemLives.set(item.id, (world.itemLives.get(item.id) ?? 0) + 1);
      }
      world.itemStates.set(item.id, item.state);
      // 续轮授权来自持久化数据：已投递到本工作项的消息数（每条投递对应一轮续跑）。
      const delivered = (run.messages ?? []).filter(message =>
        (message.deliveredTo ?? []).some(target => target.itemId === item.id)).length;
      const lives = 1 + (world.itemLives.get(item.id) ?? 0) + delivered;
      if (hubCount > MAX_CALLS_PER_ITEM_LIFE * lives) {
        world.fail(`工作项调用次数失控（${label}）：item=${item.id} hub=${hubCount} 上限=${MAX_CALLS_PER_ITEM_LIFE * lives}`);
      }
      // 与引擎 pendingMessages 相同的判定：是否存在尚未送达本工作项的用户指示。
      const pendingForItem = (run.messages ?? []).some(message => message.kind === 'instruction'
        && ['queued', 'partially_delivered'].includes(message.status)
        && (!message.nodeId || message.nodeId === nodeId)
        && (!message.itemId || message.itemId === item.id)
        && !(message.deliveredTo ?? []).some(target => target.nodeId === nodeId && target.itemId === item.id)
        && !(message.excludedTargets ?? []).some(target => target.nodeId === nodeId && target.itemId === item.id));
      if (world.completedBaseline.has(item.id)) {
        const base = world.completedBaseline.get(item.id);
        if (item.state === 'completed') {
          if (!base.departed && recorded !== base.recorded) {
            world.fail(`已完成工作项被重复执行（${label}）：node=${nodeId} item=${item.id} 完成时=${base.recorded} 现在=${recorded}`);
          }
          if (base.departed) world.completedBaseline.set(item.id, {recorded, lives, departed: false});
        } else if (!base.departed) {
          if (!pendingForItem && lives <= base.lives) {
            world.fail(`已完成工作项未经授权就离开完成状态（${label}）：item=${item.id} state=${item.state}`);
          }
          base.departed = true;
        }
      } else if (item.state === 'completed') {
        world.completedBaseline.set(item.id, {recorded, lives, departed: false});
      }
    }
  }
  // 消息重送去重：同一 sourceId 的用户消息只能有一条。
  const seen = new Set();
  for (const message of run.messages ?? []) {
    if (message.author !== 'user' || !message.sourceId) continue;
    if (seen.has(message.sourceId)) world.fail(`重送消息产生了重复记录（${label}）：sourceId=${message.sourceId}`);
    seen.add(message.sourceId);
  }
  // 终态不可变：进入终态后节点、状态与调用记录必须冻结。
  if (['completed', 'cancelled', 'failed'].includes(run.status)) {
    const frozen = JSON.stringify({status: run.status, nodes: run.nodes,
      calls: (run.calls ?? []).map(call => [call.id, call.status, call.sessionId])});
    if (!world.terminalSnapshot) world.terminalSnapshot = frozen;
    else if (world.terminalSnapshot !== frozen) world.fail(`终态 ${run.status} 被改写（${label}）`);
  }
}

/** 迟到事件注入：对已结束的调用重放 onStart/onEvent，状态必须纹丝不动。 */
function injectStaleEvents(world) {
  const snapshot = () => {
    const run = world.read();
    return JSON.stringify({status: run.status, nodes: run.nodes,
      calls: (run.calls ?? []).map(call => [call.id, call.status, call.sessionId])});
  };
  const before = snapshot();
  for (const entry of world.stalePool.splice(0)) {
    entry.request.onStart?.({sessionId: 'stale-late-session'});
    entry.request.onEvent?.({type: 'session', session: {id: 'stale-late-session', binding: 'stale'}});
    entry.request.onEvent?.({type: 'native', event: {type: 'text', text: '迟到的过程文本'}});
  }
  if (before !== snapshot()) world.fail('迟到事件改写了当前状态');
}

const findQuestion = run => (run.messages ?? []).find(message => message.status === 'waiting_for_user');
const findWaitingConfirmation = run => Object.entries(run.nodes ?? {})
  .find(([, nr]) => nr.state === 'waiting' && nr.confirmation?.status === 'pending');
const needsWriteConfirm = run => Object.values(run.nodes ?? {}).some(nr => (nr.items ?? [])
  .some(item => ['interrupted', 'running'].includes(item.state) && item.access === 'write'));

async function settle(world, timeoutMs = 6000) {
  const until = Date.now() + timeoutMs;
  while (world.service.active && Date.now() < until) await delay(5);
  if (world.service.active) world.fail('引擎在超时时间内没有安静下来');
  await world.promise?.catch(() => {});
}

/** 收敛：任何故障序列之后系统都必须能走到结局，不允许搁浅。 */
async function converge(world) {
  let blockedRetried = false;
  for (let round = 0; round < 24; round++) {
    const run = world.read();
    if (['completed', 'cancelled', 'failed'].includes(run.status)) return;
    world.log(`converge-${round}`);
    const question = findQuestion(run);
    const waitingConfirm = findWaitingConfirmation(run);
    if (world.service.active) {
      await settle(world);
    } else if (question) {
      const itemId = question.itemId;
      try {
        await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '口径 A', replyTo: question.id, resume: true});
      } catch (error) {
        if (!world.tolerate(error, [/不存在或已处理/, /运行已结束/])) throw error;
      }
      if (world.service.active) world.promise = world.service.active.promise;
      await settle(world);
    } else if (waitingConfirm) {
      try {
        const result = await world.service.confirmStage({id: world.runId, owner: 'sim-owner', nodeId: waitingConfirm[0], decision: 'approve', feedback: '', parentAgent: {}});
        if (result.promise) world.promise = result.promise;
      } catch (error) {
        if (!world.tolerate(error, [/不能重复提交/, /请等待当前调用结束/, /运行状态已变化/])) throw error;
      }
      await settle(world);
    } else if (run.status === 'blocked') {
      if (blockedRetried) return; // 业务阻塞是合法结局：显式恢复过一次仍阻塞就接受。
      blockedRetried = true;
      try {
        const result = await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '请继续', resume: true});
      } catch (error) {
        if (!world.tolerate(error, [/运行已结束/])) throw error;
      }
      if (world.service.active) world.promise = world.service.active.promise;
      await settle(world);
      if (world.read().status === 'blocked') return;
    } else if (run.status === 'paused') {
      try {
        const resumed = await world.service.resume({id: world.runId, owner: 'sim-owner', parentAgent: {}, confirmInterrupted: needsWriteConfirm(run)});
        world.promise = resumed.promise;
      } catch (error) {
        if (!world.tolerate(error, [/只有暂停/, /已有运行中/, /请先确认待审核/])) throw error;
      }
      await settle(world);
    } else {
      await delay(5);
    }
    checkInvariants(world, `converge-${round}`);
  }
  const status = world.read().status;
  if (!['completed', 'cancelled', 'failed', 'blocked'].includes(status)) world.fail(`故障停止后仍没结局：status=${status}`);
}

// —— 单个种子的完整模拟 ——
async function simulate(seed, stepsBudget) {
  const world = makeWorld(seed);
  try {
    world.start();
    let cancelled = false;
    for (world.step = 1; world.step <= stepsBudget; world.step++) {
      await delay(2 + world.random(6));
      const run = world.read();
      if (['completed', 'cancelled', 'failed'].includes(run.status)) {
        // 终态后再注入一轮迟到事件并验证不可变，然后收敛结束。
        await settle(world);
        injectStaleEvents(world);
        checkInvariants(world, '终态后迟到事件');
        break;
      }
      // 加权操作池：tick/消息/迟到事件是常态，取消是低概率事件，保证运行先充分推进。
      const ops = ['tick', 'tick', 'tick', 'tick', 'message', 'duplicate-message', 'stale', 'stale'];
      if (run.status === 'running' && world.service.active) ops.push('pause');
      if (run.status === 'paused' && !world.service.active) ops.push('resume', 'resume', 'restart');
      if (findQuestion(run) && run.status === 'paused' && !world.service.active) ops.push('reply', 'reply', 'duplicate-reply');
      if (findWaitingConfirmation(run) && run.status === 'paused' && !world.service.active) ops.push('confirm', 'confirm', 'revise');
      if (!cancelled && world.step >= 8 && world.random(100) < 6) ops.push('cancel');
      const op = ops[world.random(ops.length)];
      world.log(op);
      switch (op) {
        case 'tick': break;
        case 'message': {
          const result = await world.service.postMessage({id: world.runId, owner: 'sim-owner',
            text: `补充指示 ${world.step}`, sourceId: `sim-msg-${++world.sourceIds}`})
            .catch(error => {world.tolerate(error, [/运行已结束/, /消息队列已满/]); return null;});
          if (result && ['paused', 'blocked'].includes(run.status) && !result.resumed && !result.notice && !result.resumeError) {
            world.fail('暂停状态下入队消息必须给出未送达提示或触发恢复');
          }
          break;
        }
        case 'duplicate-message': {
          const sourceId = `sim-msg-${++world.sourceIds}`;
          try {
            const first = await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '重送的消息', sourceId});
            const second = await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '重送的消息', sourceId});
            if (first.message.id !== second.message.id || second.duplicate !== true) {
              world.fail('同一 sourceId 的重送消息没有被去重');
            }
          } catch (error) {
            if (!world.tolerate(error, [/运行已结束/, /消息队列已满/])) throw error;
          }
          break;
        }
        case 'stale': injectStaleEvents(world); break;
        case 'pause':
          try {world.service.control(world.runId, 'sim-owner', 'pause');}
          catch (error) {if (!world.tolerate(error, [/只能暂停/])) throw error;}
          await settle(world);
          break;
        case 'cancel': {
          try {world.service.control(world.runId, 'sim-owner', 'cancel');}
          catch (error) {if (!world.tolerate(error, [/当前状态不能取消/])) throw error;}
          await settle(world);
          if (world.read().status === 'cancelled') {
            cancelled = true;
            injectStaleEvents(world);
            await assert.rejects(() => world.service.resume({id: world.runId, owner: 'sim-owner', parentAgent: {}}),
              /只有暂停的运行可以恢复/, '取消后不允许恢复');
            await assert.rejects(() => world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '迟到消息'}),
              /运行已结束/, '取消后消息不再送达');
          }
          break;
        }
        case 'resume': {
          const needConfirm = needsWriteConfirm(run);
          if (needConfirm) {
            // 中断的写入工作项必须先被明确拒绝，再显式确认恢复。
            await assert.rejects(() => world.service.resume({id: world.runId, owner: 'sim-owner', parentAgent: {}}),
              error => error.code === 'DSHO_INTERRUPTED_WRITE_CONFIRM', '中断写入未确认不得恢复');
          }
          try {
            const resumed = await world.service.resume({id: world.runId, owner: 'sim-owner', parentAgent: {}, confirmInterrupted: needConfirm});
            world.promise = resumed.promise;
          } catch (error) {
            if (!world.tolerate(error, [/只有暂停/, /已有运行中/, /请先确认待审核/])) throw error;
          }
          break;
        }
        case 'restart': {
          // 崩溃重启：以持久化快照为准放弃内存进程，新宿主 recover 后必须能继续。
          const snapshot = JSON.parse(JSON.stringify(world.read()));
          if (world.service.active) {
            world.service.active.controller.abort(new Error('宿主关闭'));
            await settle(world);
          }
          world.service.store.writeRun(snapshot);
          world.service = world.makeService();
          const recovered = world.read();
          if (recovered.status === 'running') world.fail('重启恢复后运行状态仍是 running');
          for (const call of recovered.calls ?? []) if (call.status === 'running') world.fail('重启恢复后仍有 running 调用');
          break;
        }
        case 'reply': {
          const question = findQuestion(world.read());
          if (!question) break;
          const itemId = question.itemId;
          try {
            const result = await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '口径 A',
              replyTo: question.id, resume: true, sourceId: `sim-reply-${++world.sourceIds}`});
            // 合法拒绝：存在中断写入项时，回复已持久化，但自动恢复必须等待显式确认（收敛阶段处理）。
            if (result.resumeError && !/只有暂停的运行可以恢复|中断的写入工作项需要明确确认后才能恢复/.test(result.resumeError.message)) {
              world.fail(`回复后恢复失败：${result.resumeError.message}`);
            }
          } catch (error) {
            if (!world.tolerate(error, [/不存在或已处理/, /运行已结束/])) throw error;
          }
          break;
        }
        case 'duplicate-reply': {
          const question = findQuestion(world.read());
          if (!question) break;
          try {
            // 首次回复会触发续轮，必须计入该工作项的调用预算账目。
            await world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '口径 B',
              replyTo: question.id, resume: true, sourceId: `sim-reply-${++world.sourceIds}`});
            // 同一问题重复回复必须被拒绝，不能再次启动工作项。
            await assert.rejects(() => world.service.postMessage({id: world.runId, owner: 'sim-owner', text: '口径 B 再来一次',
              replyTo: question.id, sourceId: `sim-reply-${++world.sourceIds}`}), /不存在或已处理/, '重复回复必须被拒绝');
          } catch (error) {
            if (!world.tolerate(error, [/不存在或已处理/, /运行已结束/])) throw error;
          }
          break;
        }
        case 'confirm':
        case 'revise': {
          const waiting = findWaitingConfirmation(world.read());
          if (!waiting) break;
          try {
            const result = await world.service.confirmStage({id: world.runId, owner: 'sim-owner', nodeId: waiting[0],
              decision: op === 'confirm' ? 'approve' : 'revise',
              feedback: op === 'confirm' ? '' : '请补充边界情况说明', parentAgent: {}});
            if (result.promise) world.promise = result.promise;
          } catch (error) {
            if (!world.tolerate(error, [/不能重复提交/, /请等待当前调用结束/, /运行状态已变化/])) throw error;
          }
          break;
        }
        default: break;
      }
      if (world.service.active) world.promise = world.service.active.promise;
      checkInvariants(world, op);
    }
    await converge(world);
    await settle(world);
    const finalRun = world.read();
    if (!['completed', 'cancelled', 'failed', 'blocked'].includes(finalRun.status)) {
      world.fail(`故障停止后仍没结局：status=${finalRun.status}`);
    }
    if (cancelled && finalRun.status !== 'cancelled') world.fail(`取消后运行被改写为 ${finalRun.status}`);
    // 安静性验证：收敛后再无新调用产生。
    const callsBefore = world.hub.stats.calls;
    await delay(60);
    if (world.hub.stats.calls !== callsBefore) world.fail('收敛后仍有新的 Agent 调用，调度没有真正停止');
    injectStaleEvents(world);
    checkInvariants(world, 'final');
    if (process.env.DSHO_SIM_DEBUG) {
      const counts = {};
      for (const entry of world.opLog) counts[entry.split(':')[1]] = (counts[entry.split(':')[1]] ?? 0) + 1;
      console.log(`[sim ${seed}] status=${finalRun.status} calls=${world.hub.stats.calls} steps=${world.opLog.length} ops=${JSON.stringify(counts)}`);
    }
    return {status: finalRun.status, calls: world.hub.stats.calls, ops: world.opLog.length};
  } finally {
    if (world.service?.active) {
      world.service.active.controller.abort(new Error('测试清理'));
    }
    await world.promise?.catch(() => {});
    world.cleanup();
  }
}

// 默认种子集合覆盖完成、取消、阻塞三种结局，以及重启、暂停恢复、回复、复审修订、
// 消息重送与迟到事件的组合；用 DSHO_SIM_SEEDS 可追加或替换。
const SEEDS = (process.env.DSHO_SIM_SEEDS ?? '20260101,20260202,20260303,20260404,20260505,20260606,701,704,706,710')
  .split(',').map(value => Number.parseInt(value.trim(), 10)).filter(Number.isFinite);
const STEPS = Number.parseInt(process.env.DSHO_SIM_STEPS ?? '60', 10);

for (const seed of SEEDS) {
  test(`故障模拟：种子 ${seed} 的随机故障组合保持全部调度不变量`, async () => {
    const outcome = await simulate(seed, STEPS);
    assert(['completed', 'cancelled', 'failed', 'blocked'].includes(outcome.status));
  });
}

test('故障模拟的不变量检查确实能抓到被篡改的状态（元测试）', async () => {
  // 元测试：故意破坏“已完成工作项不重跑”的账目，检查器必须报警，证明不变量不是空转。
  const world = makeWorld(9999, {faultless: true});
  try {
    world.start();
    // 无故障 hub：只需处理人工确认即可确定性走到完成。
    for (let round = 0; round < 12; round++) {
      const run = world.read();
      if (['completed', 'cancelled', 'failed'].includes(run.status)) break;
      const waiting = findWaitingConfirmation(run);
      if (world.service.active) await settle(world);
      else if (waiting) {
        const result = await world.service.confirmStage({id: world.runId, owner: 'sim-owner', nodeId: waiting[0], decision: 'approve', feedback: '', parentAgent: {}});
        if (result.promise) world.promise = result.promise;
        await settle(world);
      } else await delay(5);
    }
    await settle(world);
    assert.equal(world.read().status, 'completed', '无故障基线应当完成');
    checkInvariants(world, '元测试基线');
    // 篡改：给一个已完成工作项追加一条调用记录，模拟“完成后又被执行了一次”。
    const run = world.read();
    let sabotaged = false;
    for (const nr of Object.values(run.nodes ?? {})) {
      for (const item of nr.items ?? []) {
        if (item.state === 'completed' && (item.callIds ?? []).length > 0 && !sabotaged) {
          item.callIds = [...item.callIds, 'sabotaged-call'];
          sabotaged = true;
        }
      }
    }
    assert(sabotaged, '元测试前提：存在带调用记录的已完成工作项');
    world.service.store.writeRun(run);
    assert.throws(() => checkInvariants(world, '元测试篡改'), /重复执行|失控|无调用记录/, '被篡改的账目必须被不变量抓到');
  } finally {
    if (world.service?.active) world.service.active.controller.abort(new Error('测试清理'));
    await world.promise?.catch(() => {});
    world.cleanup();
  }
});
