import {randomUUID} from 'node:crypto';
import {assert, bounded, clone, now, parseStructured, readPath, selectBranch, evaluateBranch} from './schema.js';
import {buildCoordinatorPrompt, buildRemediationPrompt, buildStagePrompt, buildSummaryPrompt} from './prompts.js';
import {resolveContract, normalizeContract, normalizeWorkspacePath, pathMatchesScope, isDefaultExcludedPath, evaluateCompletion, formatIssues, buildCoverageMatrix, stringList} from './quality.js';
import {classifyFailure, FAILURE_KINDS} from './failure-policy.js';
import {snapshotWorkspace, changedBetween, digest} from './artifacts.js';
import {isBrowserInteraction} from '../tool-evidence.js';
import {updateLiveState, finishLiveState} from './live-state.js';

const MAX_NODE_HISTORY = 5;
// 结果补正次数上限：原调用之外最多再整理两次，仍无法接收就按原结果收口。
const MAX_REMEDIATION_ATTEMPTS = 2;

const overlappingPaths = (left, right) =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);

/** 自动重试间隔：可被运行信号打断，打断时按中止抛出。 */
const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {reject(signal.reason ?? new Error('已取消')); return;}
  const onAbort = () => {clearTimeout(timer); reject(signal.reason ?? new Error('已取消'));};
  const timer = setTimeout(() => {signal?.removeEventListener('abort', onAbort); resolve();}, ms);
  signal?.addEventListener('abort', onAbort, {once: true});
});

const baseNodeRun = () => ({state: 'pending', iteration: 0, plan: null, items: [], output: '', parsed: null,
  error: '', startedAt: null, endedAt: null, rounds: []});

/** 拆分回复的格式级缺失：可通过补正修复的部分；结构性违规仍由 split() 直接拒绝。 */
const splitFormatIssues = (parsed, identities) => {
  if (!parsed.structured) return ['最终结果不是有效的 JSON 对象'];
  const items = parsed.data?.items;
  if (!Array.isArray(items) || !items.length) return ['缺少非空的 data.items 工作项数组'];
  const issues = [];
  items.forEach((item, index) => {
    if (!item || typeof item !== 'object') {issues.push(`第 ${index + 1} 个工作项不是 JSON 对象`); return;}
    if (typeof item.identityId !== 'string' || !identities.has(item.identityId)) {
      issues.push(`第 ${index + 1} 个工作项的 identityId 无效，必须来自可用身份列表`);
    }
    if (typeof item.duties !== 'string' || !item.duties.trim()) issues.push(`第 ${index + 1} 个工作项缺少 duties 工作要求`);
  });
  return issues;
};

/** 运行引擎：主图/循环体调度、条件、汇合、并发、写入互斥与检查点。 */
export class RunEngine {
  constructor(v2, {sleep = defaultSleep, cleanupTimeoutMs = 5000} = {}) {
    this.v2 = v2;
    this.sleep = sleep;
    this.cleanupTimeoutMs = cleanupTimeoutMs;
    this.pendingCleanup = new Set();
    this.signal = null;
    this.running = new Map();
    this.waiters = [];
    this.confirmInterrupted = false;
  }

  async execute(run, {signal, parentAgent, confirmInterrupted = false}) {
    if (this.cleanupFailure) throw this.cleanupFailure;
    if (this.pendingCleanup.size) throw Object.assign(new Error('旧调用尚未退出，不能启动或恢复工作流'), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
    this.cleanupError = null;
    this.stopController = new AbortController();
    this.signal = AbortSignal.any([signal, this.stopController.signal]);
    this.parentAgent = parentAgent ?? null;
    this.confirmInterrupted = confirmInterrupted;
    this.run = run;
    run.config = {...run.config, executionMode: 'protocol'};
    this.running.clear();
    this.waiters = [];
    const compiled = this.v2.compile(run.workflow);
    this.compiled = compiled;
    this.prepare(run);
    await this.region(run, compiled.mainNodes, new Set(compiled.entries), null);
    await this.drain();
    return this.verdict(run);
  }

  /** 取消后等待后端完成清理；未退出的调用会阻止后续运行。 */
  async waitForCleanup(invocation) {
    const settled = invocation.then(() => null, error => error);
    this.pendingCleanup.add(settled);
    settled.then(error => {
      this.pendingCleanup.delete(settled);
      if (error?.code === 'ORCHESTRATOR_CLEANUP_FAILED') this.cleanupFailure = error;
    });
    let timer;
    try {
      const expired = Symbol('cleanup-timeout');
      const result = await Promise.race([settled, new Promise(resolve => {
        timer = setTimeout(() => resolve(expired), this.cleanupTimeoutMs);
      })]);
      if (result === expired || result?.code === 'ORCHESTRATOR_CLEANUP_FAILED') {
        const error = result === expired
          ? Object.assign(new Error('旧调用未在清理期限内退出，已停止调度；退出前不能继续运行'), {code: 'ORCHESTRATOR_CLEANUP_FAILED', cleanupTimedOut: true})
          : result;
        this.cleanupError = error;
        this.stopController.abort(error);
        throw error;
      }
    } finally {clearTimeout(timer);}
  }

  prepare(run) {
    run.nodes ??= {};
    run.edges ??= {};
    for (const node of run.workflow.nodes) run.nodes[node.id] ??= baseNodeRun();
    for (const edge of run.workflow.edges) run.edges[edge.id] ??= {status: 'pending'};
    for (const node of run.workflow.nodes) {
      const nr = run.nodes[node.id];
      if (nr.state === 'running' || nr.state === 'interrupted') {
        const writes = nr.items.filter(item => item.state === 'running' || item.state === 'interrupted');
        if (!this.confirmInterrupted && writes.some(item => item.access === 'write')) {
          throw Object.assign(new Error(`中断的写入工作项需要明确确认后才能恢复：${node.title}`), {code: 'DSHO_INTERRUPTED_WRITE'});
        }
        nr.state = 'pending';
        nr.error = '';
        for (const item of nr.items) if (item.state === 'running' || item.state === 'interrupted') this.resetForRerun(item);
      }
      if (nr.inRound) continue;
      for (const item of nr.items) if (item.state === 'running') this.resetForRerun(item);
    }
    for (const edge of Object.values(run.edges)) if (edge.status === 'running') edge.status = 'pending';
    this.v2.saveRun(run);
  }

  /** 重新排队前清掉上一轮的重试/补正状态；自动重试预算随显式恢复刷新。 */
  resetForRerun(item) {
    item.state = 'pending';
    delete item.autoRetries;
    delete item.failure;
    delete item.remediation;
  }

  async region(run, ids, entries, loop) {
    const edges = this.compiled.normalEdges.filter(edge => ids.has(edge.from) && ids.has(edge.to) && !(loop && edge.to === loop.id));
    const running = new Map();
    let blocked = false;
    while (!this.signal.aborted) {
      // 未选中分支的节点标记跳过，避免永远等待。
      let changed = true;
      while (changed) {
        changed = false;
        for (const id of ids) {
          const nr = run.nodes[id];
          if (nr.state !== 'pending') continue;
          const incoming = edges.filter(edge => edge.to === id);
          if (!incoming.length && !entries.has(id)) continue;
          if (!incoming.length) continue;
          if (incoming.every(edge => run.edges[edge.id].status !== 'pending') && !incoming.some(edge => run.edges[edge.id].status === 'active')) {
            nr.state = 'skipped';
            nr.endedAt = now();
            for (const edge of edges.filter(edge => edge.from === id)) run.edges[edge.id].status = 'skipped';
            this.v2.saveRun(run);
            changed = true;
          }
        }
      }
      if (!running.size && Object.values(run.nodes).some(node => node.state === 'waiting')) break;
      const ready = [];
      for (const id of ids) {
        const nr = run.nodes[id];
        if (nr.state !== 'pending') continue;
        const incoming = edges.filter(edge => edge.to === id);
        if (entries.has(id) && !incoming.length) {ready.push(id); continue;}
        if (incoming.length && incoming.every(edge => run.edges[edge.id].status !== 'pending')
          && incoming.some(edge => run.edges[edge.id].status === 'active')) ready.push(id);
      }
      // 汇合节点同样等待所有实际选中的前置路径；未选中边已在上方标记跳过。
      for (const id of ready) {
        const nr = run.nodes[id];
        nr.state = 'running';
        nr.startedAt ??= now();
        this.v2.saveRun(run);
        const task = this.node(run, this.compiled.nodes.get(id), edges, ids)
          .catch(error => this.nodeFailure(run, this.compiled.nodes.get(id), error))
          .finally(() => {running.delete(id); this.announceNode(run, id);});
        running.set(id, task);
      }
      const pendingNodes = [...ids].filter(id => run.nodes[id].state === 'pending');
      if (!running.size && !pendingNodes.length) break;
      if (!running.size && !ready.length) {
        if ([...ids].some(id => run.nodes[id].state === 'waiting')) break;
        // 存在 pending 但没有可启动节点：缺字段或未选中分支，标记阻塞而不是猜测通过。
        const stuck = pendingNodes[0];
        if (stuck) this.block(run, run.nodes[stuck], this.compiled.nodes.get(stuck), '存在无法满足的前置条件或缺失的分支结果');
        blocked = true;
        break;
      }
      if (running.size) await Promise.race([...running.values()]);
    }
    await Promise.allSettled([...running.values()]);
    return {blocked, aborted: this.signal.aborted};
  }

  async drain() {
    await Promise.allSettled([...this.running.values()]);
    this.waiters.splice(0).forEach(waiter => waiter.resolve());
  }

  async node(run, node, edges, ids) {
    const nr = run.nodes[node.id];
    if (node.type === 'start') {
      nr.state = 'completed'; nr.endedAt = now(); nr.output = run.goal;
      nr.parsed = {summary: '收到本次目标', data: {goal: run.goal}, status: 'ok'};
      this.activate(run, node); this.v2.saveRun(run); return;
    }
    if (node.type === 'condition') {
      const source = run.nodes[node.sourceId];
      if (!source || source.state !== 'completed' || !source.parsed) {
        this.block(run, nr, node, `条件来源 ${node.sourceId} 缺少有效结构化结果`);
        return;
      }
      const selected = selectBranch(node, source.parsed);
      if (!selected.ok) {
        this.block(run, nr, node, selected.reason);
        return;
      }
      nr.state = 'completed'; nr.endedAt = now(); nr.output = node.branches.find(b => b.id === selected.branchId)?.label ?? '';
      nr.parsed = {summary: `选择分支：${nr.output}`, data: {branchId: selected.branchId}, status: 'ok'};
      for (const edge of this.outgoing(node.id)) {
        run.edges[edge.id].status = edge.branchId === selected.branchId ? 'active' : 'skipped';
      }
      this.v2.record(run, 'branch', `「${node.title}」选择 ${nr.output}`, {nodeId: node.id});
      this.v2.saveRun(run);
      return;
    }
    if (node.type === 'join') {
      const inputs = this.upstream(run, node.id, null);
      nr.state = 'completed'; nr.endedAt = now();
      nr.parsed = {summary: `已汇合 ${inputs.length} 路结果`, data: {inputs}, status: 'ok'};
      nr.output = bounded(JSON.stringify(nr.parsed));
      this.activate(run, node);
      this.v2.saveRun(run);
      return;
    }
    if (node.type === 'end') {
      nr.state = 'completed'; nr.endedAt = now(); nr.output = '结束';
      nr.parsed = {summary: '结束', data: {}, status: 'ok'};
      this.activate(run, node);
      this.v2.saveRun(run);
      return;
    }
    if (node.type === 'stage') {
      await this.stage(run, node);
      if (nr.state === 'completed' && node.requireConfirmation && nr.confirmation?.status !== 'approved') {
        nr.state = 'waiting';
        nr.confirmation = {status: 'pending', requestedAt: now()};
        this.v2.record(run, 'confirmation', `「${node.title}」等待用户确认`, {nodeId: node.id});
      }
      if (nr.state === 'completed') this.activate(run, node);
      this.v2.saveRun(run);
      return;
    }
    if (node.type === 'loop') {
      await this.loop(run, node);
      if (nr.state === 'completed') this.activate(run, node);
      this.v2.saveRun(run);
    }
  }

  activate(run, node) {
    for (const edge of this.outgoing(node.id)) run.edges[edge.id].status = 'active';
  }

  /** 普通出边与循环返回边都算节点的出边；条件分支在选择前不能按节点整体激活。 */
  outgoing(nodeId) {
    const returns = [...this.compiled.returnEdges].map(id => this.run.workflow.edges.find(edge => edge.id === id))
      .filter(edge => edge?.from === nodeId);
    return this.compiled.normalEdges.filter(edge => edge.from === nodeId).concat(returns);
  }

  nodeFailure(run, node, error) {
    const nr = run.nodes[node.id];
    if (this.signal.aborted) {
      nr.state = 'interrupted'; nr.error = bounded(error.message, 2000); nr.endedAt = now();
      for (const item of nr.items) if (item.state === 'running') item.state = 'interrupted';
    } else {
      nr.state = 'failed'; nr.error = bounded(error.message, 4000); nr.endedAt = now();
      for (const edge of this.compiled.normalEdges.filter(edge => edge.from === node.id)) run.edges[edge.id].status = 'skipped';
    }
    this.v2.record(run, 'error', `「${node.title}」失败：${error.message}`, {nodeId: node.id});
    this.v2.saveRun(run);
  }

  /**
   * 环节结束时把进度上报给 DSH 主进程。
   *
   * 与运行结束事件互补：这里覆盖中间进展，让宿主无需轮询就知道每个环节的
   * 完成、失败或阻塞。只上报，不做任何策略判断。
   * @param run 当前运行记录。
   * @param nodeId 刚结束的节点 id。
   */
  announceNode(run, nodeId) {
    const ctx = this.v2?.ctx;
    if (!ctx?.emit) return;
    const node = this.compiled.nodes.get(nodeId);
    const nr = run.nodes?.[nodeId];
    if (!node || !nr || !['completed', 'failed', 'blocked', 'skipped', 'interrupted'].includes(nr.state)) return;
    const total = run.workflow?.nodes?.length ?? 0;
    const completed = Object.values(run.nodes ?? {}).filter(item => item.state === 'completed').length;
    try {
      ctx.emit('orchestrator/node-finished', {
        runId: run.id, sessionId: run.owner, workflowName: run.workflowName ?? '',
        nodeId, title: node.title ?? nodeId, type: node.type, state: nr.state,
        reason: nr.error || '', startedAt: nr.startedAt ?? null, endedAt: nr.endedAt ?? null,
        progress: {completed, total},
        // 只有失败/阻塞需要宿主注意；跳过与完成属于正常推进。
        needsAttention: ['failed', 'blocked'].includes(nr.state),
      });
    } catch {}
  }

  block(run, nr, node, reason) {
    nr.state = 'blocked'; nr.error = bounded(reason, 4000); nr.endedAt = now();
    this.closeEdges(run, node);
    run.blockedReason = `「${node.title}」${reason}`;
    this.v2.record(run, 'blocked', run.blockedReason, {nodeId: node.id});
    this.v2.saveRun(run);
  }

  /** 节点未能向下游产出结果时，把它的出边标为跳过，避免下游永久等待。 */
  closeEdges(run, node) {
    for (const edge of this.compiled.normalEdges.filter(edge => edge.from === node.id)) {
      if (run.edges[edge.id]?.status === 'pending') run.edges[edge.id].status = 'skipped';
    }
  }

  upstream(run, nodeId, loop) {
    const edges = this.compiled.normalEdges.filter(edge => edge.to === nodeId && run.edges[edge.id]?.status === 'active');
    const result = [];
    for (const edge of edges) {
      const source = this.compiled.nodes.get(edge.from), nr = run.nodes[edge.from];
      if (source && nr?.state === 'completed') result.push({title: source.title, result: nr.parsed ?? {summary: nr.output}, summary: nr.output});
    }
    if (loop) {
      const loopNr = run.nodes[loop.id];
      for (const edge of this.compiled.normalEdges.filter(edge => edge.to === loop.id && run.edges[edge.id]?.status === 'active')) {
        const source = this.compiled.nodes.get(edge.from), nr = run.nodes[edge.from];
        if (source && nr?.state === 'completed') result.unshift({title: source.title, result: nr.parsed ?? {summary: nr.output}});
      }
      if (loopNr?.rounds?.length) result.push({title: `${loop.title} 前序轮次`, result: loopNr.rounds.slice(-2).map(round => ({iteration: round.iteration, exit: round.exit, outputs: round.outputs}))});
      if (loopNr?.repairPlan) result.push({title: '本轮返工分配', result: loopNr.repairPlan});
      if (loopNr?.input) result.push({title: '循环输入', result: loopNr.input});
    }
    return result;
  }

  async stage(run, node) {
    const nr = run.nodes[node.id];
    const identities = new Map(run.identities.map(item => [item.id, item]));
    const upstream = this.upstream(run, node.id, this.compiled.loopOfNode.get(node.id) ? this.compiled.nodes.get(this.compiled.loopOfNode.get(node.id)) : null);
    try {
      nr.contract = resolveContract(node, run);
      if (!nr.plan) {
        nr.plan = node.autoSplit ? await this.split(run, node, identities, upstream) : node.identities.map(binding => ({...binding}));
        if (!nr.plan) return;
        this.v2.saveRun(run);
      }
      if (!nr.items.length) nr.items = nr.plan.map((plan, index) => ({id: randomUUID(), key: plan.key ?? `work_${index + 1}`, dependsOn: plan.dependsOn ?? [], contract: plan.contract ?? null, role: 'work', identityId: plan.identityId,
        duties: plan.duties, access: plan.access, state: 'pending', session: null, output: '', parsed: null,
        error: '', callIds: [], startedAt: null, endedAt: null}));
      for (const item of nr.items) if (item.state === 'running' || item.state === 'interrupted') this.resetForRerun(item);
      nr.items.forEach((item, index) => {item.key ??= `work_${index + 1}`; item.dependsOn ??= [];});
      const active = new Set();
      while (!this.signal.aborted) {
        const pending = nr.items.filter(item => item.state === 'pending');
        const ready = pending.filter(item => item.dependsOn.every(key => nr.items.some(source => source.key === key && source.state === 'completed')));
        for (const item of ready.slice(0, Math.max(0, node.maxConcurrency - active.size))) {
          item.state = 'running';
          const dependencies = nr.items.filter(source => item.dependsOn.includes(source.key)).map(source => ({title: source.duties, result: source.parsed}));
          const task = this.work(run, node, nr, identities.get(item.identityId), item, [...upstream, ...dependencies]).finally(() => active.delete(task));
          active.add(task);
        }
        if (!active.size) {
          // 等待用户答复时保留依赖工作项为 pending；否则会把可恢复的工作误记为 blocked。
          if (!nr.items.some(item => item.state === 'waiting_input')) {
            for (const item of pending) {item.state = 'blocked'; item.error = '工作项的依赖未通过，不会执行下游';}
          }
          break;
        }
        await Promise.race(active);
      }
      await Promise.allSettled(active);
      const targets = nr.items.filter(item => item.state === 'completed' &&
        (this.v2.pendingMessages?.(run, {nodeId: node.id, itemId: item.id}) ?? []).length);
      if (targets.length) {
        const checks = await Promise.all(targets.map(item => this.checkContinuation(run, node, item, identities.get(item.identityId))));
        const rejected = checks.find(result => !result.ok);
        if (rejected) {
          const item = targets[checks.indexOf(rejected)];
          item.state = 'blocked';
          item.error = rejected.reason;
          nr.state = 'blocked';
          nr.error = rejected.reason;
          nr.endedAt = now();
          run.blockedReason = `「${node.title}」${rejected.reason}`;
          this.v2.saveRun(run);
          return;
        }
        for (const item of targets) {item.state = 'pending'; item.output = ''; item.parsed = null; item.error = ''; item.waitingForUser = false;
          delete item.autoRetries; delete item.failure; delete item.remediation;}
        nr.state = 'running';
        return this.stage(run, node);
      }
      await this.finishStage(run, node, nr, identities);
    } catch (error) {
      if (this.signal.aborted) {nr.state = 'interrupted'; nr.error = bounded(error.message, 2000); return;}
      this.block(run, nr, node, error.message);
    }
  }

  async split(run, node, identities, upstream) {
    const coordinator = identities.get(node.coordinatorIdentityId);
    if (!coordinator) throw new Error('自动拆分缺少协调身份');
    const nr = run.nodes[node.id];
    const prompt = buildCoordinatorPrompt({identity: coordinator, stage: {...node, contract: nr.contract}, goal: run.goal, upstream, identities: [...identities.values()]});
    const meta = {id: randomUUID(), role: 'coordinator', identityId: coordinator.id, access: 'read', duties: '拆分本环节工作项',
      session: null, callIds: []};
    const result = await this.invoke(run, node, nr, coordinator, meta, prompt, 'read', this.currentRound(run, node.id));
    if (!result || result.interrupted) return null;
    let parsed = parseStructured(result.text);
    // 拆分结果无法解析或缺少工作项时先在原会话补正；数量超限、依赖成环等结构性问题仍直接失败。
    if (parsed.status !== 'blocked') {
      const recheck = candidate => splitFormatIssues(candidate, identities);
      const issues = recheck(parsed);
      if (issues.length) {
        const outcome = await this.remediate(run, node, nr, coordinator, meta, {text: result.text, parsed}, issues,
          {access: 'read', round: this.currentRound(run, node.id), recheck});
        if (outcome.interrupted) return null;
        if (outcome.blocked) throw new Error(outcome.parsed.summary || '协调 Agent 无法拆分本环节工作');
        if (outcome.result) parsed = outcome.result.parsed;
      }
    }
    if (parsed.status === 'blocked') throw new Error(parsed.summary || '协调 Agent 无法拆分本环节工作');
    if (!parsed.structured || !Array.isArray(parsed.data.items) || !parsed.data.items.length) {
      throw new Error('协调 Agent 未返回有效的工作项 JSON');
    }
    if (parsed.data.items.length > node.maxItems) throw new Error(`工作项数量超过上限 ${node.maxItems}`);
    const plan = parsed.data.items.map((item, index) => {
      if (!item || typeof item.identityId !== 'string' || !identities.has(item.identityId)) throw new Error(`第 ${index + 1} 个工作项的身份无效`);
      if (typeof item.duties !== 'string' || !item.duties.trim()) throw new Error(`第 ${index + 1} 个工作项缺少工作要求`);
      const key = item.id ?? `work_${index + 1}`;
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(key) || ['__proto__','constructor','prototype'].includes(key)) throw Error('工作项 ID 无效');
      let contract = null;
      if (item.contract) {
        if (typeof item.contract !== 'object' || Array.isArray(item.contract) || item.contract.outOfScope !== undefined && !Array.isArray(item.contract.outOfScope)) throw Error('分工合同格式无效');
        if (!nr.contract) throw Error('自动分工需先启用环节合同，才能细分工作合同');
        contract = normalizeContract({...nr.contract, ...item.contract, kind: nr.contract.kind, sourceId: '', reviewSources: nr.contract.reviewSources, browser: nr.contract.browser,
          outOfScope: [...nr.contract.outOfScope, ...(item.contract.outOfScope ?? [])]});
        if (contract.inScope.some(path => !nr.contract.inScope.some(parent => pathMatchesScope(path, parent) && (!path.endsWith('/') || parent.endsWith('/') || parent === '.')))) throw Error('分工合同不能扩大已确认的修改范围');
      }
      return {key, dependsOn: stringList(item.dependsOn, '工作项依赖'), contract, identityId: item.identityId, duties: item.duties.slice(0, 2000), access: item.access === 'write' ? 'write' : 'read'};
    });
    if (new Set(plan.map(item => item.key)).size !== plan.length) throw Error('工作项 ID 重复');
    const seen = new Set(), active = new Set();
    const visit = key => {
      if (active.has(key)) throw Error('工作项依赖不能成环');
      if (seen.has(key)) return;
      const item = plan.find(item => item.key === key); if (!item) throw Error(`依赖工作项不存在：${key}`);
      active.add(key); for (const dependency of item.dependsOn) visit(dependency); active.delete(key); seen.add(key);
    };
    for (const item of plan) visit(item.key);
    if (nr.contract && plan.some(item => item.contract)) for (const field of ['acceptance','verify']) {
      const covered = new Set(plan.flatMap(item => (item.contract ?? nr.contract)[field]));
      if (nr.contract[field].some(value => !covered.has(value))) throw Error(`工作项合同没有完整覆盖环节的 ${field}`);
    }
    return plan;
  }

  /** 续轮必须复用原会话且 binding 不漂移，避免丢失上下文或重复执行。 */
  async checkContinuation(run, node, item, identity) {
    if (!identity) return {ok: false, reason: '续轮身份不存在，原结果保留，消息仍未送达'};
    let access;
    try {access = this.effectiveAccess(run, node, identity, item.access);}
    catch (error) {return {ok: false, reason: `续轮访问方式无效：${error.message}，原结果保留，消息仍未送达`};}
    if (!item.session?.id || !item.session?.binding) return {ok: false, reason: '续轮工作项缺少可复用的原 Agent 会话，原结果保留，消息仍未送达'};
    if (item.session.executionMode && item.session.executionMode !== 'protocol') return {ok: false, reason: '原会话不支持协议续轮，原结果保留，消息仍未送达'};
    try {
      const override = this.stageOverride(node);
      const target = run.targets?.[`${node.id}:${identity.id}`] ?? await this.v2.hub.resolve(identity.model, identity.model, {stageOverride: override});
      const tools = target.backend === 'dsh' ? identity.tools.dsh : [];
      const binding = this.v2.hub.binding({target, identity, tools, access});
      if (binding !== item.session.binding) return {ok: false, reason: '续轮工作项原会话 binding 已变化，不能安全续轮，原结果保留，消息仍未送达'};
    } catch (error) {
      return {ok: false, reason: `无法核验续轮工作项原会话：${error.message}，原结果保留，消息仍未送达`};
    }
    return {ok: true};
  }

  currentRound(run, nodeId) {
    const loopId = this.compiled.loopOfNode.get(nodeId);
    if (!loopId) return 0;
    return run.nodes[loopId]?.currentIteration ?? 0;
  }

  async work(run, node, nr, identity, item, upstream) {
    if (!identity) {item.state = 'blocked'; item.error = '身份不存在'; return;}
    if (this.signal.aborted) return;
    let access;
    try {access = this.effectiveAccess(run, node, identity, item.access);}
    catch (error) {item.state = 'failed'; item.error = bounded(error.message, 4000); item.endedAt = now(); this.v2.saveRun(run); return;}
    item.access = access;
    if (item.sessionReuseRequired) {
      const continuation = await this.checkContinuation(run, node, item, identity);
      if (!continuation.ok) {
        item.state = 'blocked'; item.error = continuation.reason; item.endedAt = now();
        this.v2.saveRun(run);
        return;
      }
    }
    const contract = item.contract ?? nr.contract;
    // 写工作项把合同 inScope 与交付文件转成 CLI 写工具收窄范围；无合同保持原有整目录语义。
    const writeScope = access === 'write' && contract ? [...new Set([...contract.inScope, ...contract.deliverables])] : undefined;
    let releaseQuality = () => {};
    const concurrentScopes = new Set();
    const channelMessages = this.v2.pendingMessages?.(run, {nodeId: node.id, itemId: item.id}) ?? [];
    try {
      if (contract) releaseQuality = await this.acquire(identity.id, access, this.signal, {writeScope, concurrentScopes});
    let before, reviewed = [];
    try {
      if (contract) {
        reviewed = await this.reviewBindings(run, node, identity.id, contract);
        if (contract.inScope.length) before = await snapshotWorkspace(run.cwd, contract.inScope);
        if (before?.gaps.length) throw Error('执行前产物审计不完整，不能验证工作合同');
      }
    } catch (error) {item.state = 'blocked'; item.error = error.message; this.v2.saveRun(run); return;}
    const prompt = buildStagePrompt({identity, stage: node, goal: run.goal, upstream, contract, goalItems: run.goalItems, messages: channelMessages,
      planningTargets: run.workflow.nodes.filter(stage => stage.contract?.sourceId === node.id),
      contractRevision:run.contractRevisions?.filter(value=>value.nodeId===node.id).at(-1),
      revision: nr.confirmation?.status === 'revision' ? nr.confirmation : null,
      workItem: {duties: item.duties, access}, round: this.currentRound(run, node.id)});
    let result;
    try {
      result = await this.invoke(run, node, nr, identity, item, prompt, access, this.currentRound(run, node.id), Boolean(contract), writeScope);
    } catch (error) {
      if (this.signal.aborted) {item.state = 'interrupted'; return;}
      // 失败分类决定自动重试：取消/授权/超时/业务失败不重试；卡死与连接失败限次重试。
      const retry = await this.autoRetry(run, node, nr, identity, item, prompt, access, contract, writeScope, error);
      if (retry.interrupted || !retry.result) return;
      result = retry.result;
    }
    if (!result || result.interrupted) {item.state = 'interrupted'; return;}
    item.sessionReuseRequired = false;
    this.v2.markMessagesDelivered?.(run, channelMessages.map(message => message.id), {nodeId: node.id, itemId: item.id});
    // 结果补正：工作已完成但最终回复无法接收时，在原会话中限次整理已有结果，不重新执行业务。
    if (result.parsed.status !== 'blocked') {
      const exposeDirect = !node.summaryIdentityId && nr.items.filter(entry => entry.role !== 'summary').length === 1;
      const recheck = candidate => this.remediationIssues(node, nr, candidate, {contract, exposeDirect});
      const issues = recheck(result.parsed);
      if (issues.length) {
        const outcome = await this.remediate(run, node, nr, identity, item, result, issues,
          {access, round: this.currentRound(run, node.id), leased: Boolean(contract), scope: writeScope, recheck});
        if (outcome.interrupted) {item.state = 'interrupted'; return;}
        if (outcome.blocked) result = {...result, parsed: outcome.parsed};
        else if (outcome.result) result = outcome.result;
      }
    }
    item.state = result.parsed.status === 'blocked' ? 'blocked' : 'completed';
    item.output = bounded(result.text);
    item.parsed = result.parsed;
    item.endedAt = now();
    const requestedInput = result.parsed?.data?.needsUserInput === true || typeof result.parsed?.data?.userQuestion === 'string' && result.parsed.data.userQuestion.trim();
    if (item.state === 'blocked') item.error = result.parsed.summary || 'Agent 明确返回 blocked';
    if (requestedInput) {
      item.state = 'waiting_input'; item.waitingForUser = true;
      this.v2.queueAgentReport?.(run, {nodeId: node.id, itemId: item.id, text: result.parsed.data.userQuestion || result.parsed.summary, needsUserInput: true});
    } else {
      this.v2.queueAgentReport?.(run, {nodeId: node.id, itemId: item.id, text: result.parsed.data?.report || result.parsed.summary || result.text, needsUserInput: false});
    }
    if (contract && item.state === 'completed') {
      try {
        const after = before ? await snapshotWorkspace(run.cwd, contract.inScope) : null;
        if (after?.gaps.length) throw Error('执行后产物审计不完整，不能宣称完成');
        const currentReview = await this.reviewBindings(run, node, identity.id, contract);
        if (digest(reviewed) !== digest(currentReview)) throw Error('被审产物或执行版本在审查期间变化，需要重新审查');
        // 重试与补正会产生多个尝试；工具证据按工作项全部尝试聚合，避免补正轮丢失原执行的浏览器证据。
        const attemptIds = new Set(item.remediation?.attemptIds?.length ? item.remediation.attemptIds : [item.activeAttemptId]);
        const calls = run.calls.filter(call => attemptIds.has(call.attemptId));
        const browserInteractions = calls.flatMap(call => call.toolCalls ?? []).filter(isBrowserInteraction).length;
        // Git 变更包含整个工作区，排除同一时段由其他工作项负责的路径。
        const peerScopes = [...concurrentScopes];
        const changedPaths = after ? changedBetween(before, after).filter(path =>
          isDefaultExcludedPath(path) || !peerScopes.some(scope => pathMatchesScope(path, scope))) : [];
        const gate = evaluateCompletion(contract, result.parsed, {changedPaths, artifactFiles: after?.files, browserInteractions,
          planningTargets: run.workflow.nodes.filter(stage => stage.contract?.sourceId === node.id)});
        item.quality = {...gate, kind: contract.kind, reviewed, audit: after ? {mode: after.mode, fingerprint: after.fingerprint, files: after.files, changedPaths} : null};
        if (!gate.ok) throw Error(gate.blockers.join('；'));
        if (gate.verdict === 'reject') throw Error('独立审查明确拒绝，等待用户决定，不自动返工');
      } catch (error) {item.state = 'blocked'; item.error = `交付门禁：${error.message}`;}
    }
    this.v2.saveRun(run);
    } finally {releaseQuality();}
  }

  async reviewBindings(run, node, identityId, contract) {
    const bindings = [];
    for (const id of contract.reviewSources) {
      const source = run.nodes[id], definition = this.compiled.nodes.get(id);
      if (!source || source.state !== 'completed') throw Error(`被审环节 ${definition?.title || id} 尚未完成`);
      if (source.items.some(item => item.identityId === identityId && item.role === 'work')) throw Error('实现者不能批准自己的实现，请绑定独立验收身份');
      const scopes = source.contract?.inScope ?? [];
      const audit = scopes.length ? await snapshotWorkspace(run.cwd, scopes) : null;
      if (audit?.gaps.length) throw Error('被审产物读取不完整');
      if (audit && source.quality?.audit && source.quality.audit.fingerprint !== audit.fingerprint) throw Error(`「${definition.title}」产物在执行完成后发生变化，旧结果不能作为审核依据`);
      bindings.push({nodeId: id, revision: digest({output: source.output, attempts: source.items.map(item => item.activeAttemptId)}),
        fingerprint: audit?.fingerprint ?? null, scopes});
    }
    return bindings;
  }

  effectiveAccess(run, node, identity, requested) {
    if (requested !== 'write') return requested;
    const override = this.stageOverride(node);
    const backend = override?.backend ?? identity.model.backend;
    if (backend === 'claude-code' && identity.tools.claude.access !== 'write') {
      throw new Error(`身份「${identity.name}」的 Claude Code 工具配置只允许只读，不能执行写入工作项`);
    }
    return 'write';
  }

  async invoke(run, node, nr, identity, item, prompt, access, round, leased = false, scope, options = {}) {
    if (this.signal.aborted) return {interrupted: true};
    const attemptId = randomUUID();
    item.activeAttemptId = attemptId;
    if (run.executions >= run.config.maxExecutions) throw new Error(`Agent 调用次数达到上限 ${run.config.maxExecutions}`);
    run.executions += 1;
    const override = this.stageOverride(node);
    const target = run.targets?.[`${node.id}:${identity.id}`] ?? await this.v2.hub.resolve(identity.model, identity.model, {stageOverride: override});
    const toolPolicy = options.role === 'remediation' ? 'none' : undefined;
    if (!toolPolicy) await this.v2.preflightTools(run, [{identity, access}], target, this.parentAgent);
    const bindingTools = target.backend === 'dsh' ? identity.tools.dsh : [];
    const tools = toolPolicy === 'none' ? [] : bindingTools;
    const executionMode = 'protocol';
    const binding = this.v2.hub.binding({target, identity, tools: bindingTools, access});
    const previous = item.session?.binding === binding && (!item.session.executionMode || item.session.executionMode === executionMode) ? item.session : null;
    const call = {id: randomUUID(), nodeId: node.id, round, itemId: item.id, identityId: identity.id, role: options.role ?? item.role ?? 'work',
      backend: target.backend, model: target.display, preset: target.backend === 'dsh' ? (identity.preset ?? '') : '', sessionId: previous?.id ?? '', status: 'running',
      input: bounded(prompt), output: '', error: '', toolCalls: [], usage: null, startedAt: now(), endedAt: null,
      binding, attemptId};
    call.live = {phase: 'waiting', text: '', tools: [], lastActivityAt: call.startedAt};
    item.callIds.push(call.id);
    run.calls.push(call);
    this.v2.saveRun(run);
    let release = () => {}, timeoutController, timeoutTimer, stallTimer, liveTimer;
    let signal = this.signal;
    // 卡死检测：任何后端事件都会刷新心跳；超过 stallMs 毫无动静就中断，
    // 由上层决定是否重试，避免为了一个沉默的调用干等到总超时。
    const stallMs = run.config.stallTimeoutMs ?? 0;
    let lastActivity = Date.now();
    const isCurrent = () => item.activeAttemptId === attemptId && !signal.aborted && call.status === 'running';
    let lastLiveSave = 0;
    const saveLive = () => {
      clearTimeout(liveTimer); liveTimer = undefined;
      if (!isCurrent()) return;
      lastLiveSave = Date.now();
      try {this.v2.saveRun(run);} catch (error) {timeoutController?.abort(error);}
    };
    const scheduleLive = () => {
      if (Date.now() - lastLiveSave >= 250) saveLive();
      else liveTimer ??= setTimeout(saveLive, 250 - (Date.now() - lastLiveSave));
    };
    let result;
    try {
      release = leased ? () => {} : await this.acquire(identity.id, access, this.signal);
      timeoutController = new AbortController();
      const expire = () => timeoutController.abort(new Error('调用超时'));
      timeoutTimer = setTimeout(expire, run.config.taskTimeoutMs);
      // 卡死计时器：与总超时并存，先到者生效。
      const armStall = () => {
        if (!stallMs) return;
        clearTimeout(stallTimer);
        const checkStall = () => {
          const idle = Date.now() - lastActivity;
          if (!isCurrent()) return;
          if (idle < stallMs) {stallTimer = setTimeout(checkStall, Math.max(1, stallMs - idle)); return;}
          timeoutController.abort(Object.assign(new Error(`调用无响应（${Math.round(idle / 1000)} 秒没有进展）`), {code: 'DSHO_STALLED'}));
        };
        stallTimer = setTimeout(checkStall, stallMs);
      };
      armStall();
      signal = AbortSignal.any([this.signal, timeoutController.signal]);
      const invocation = Promise.resolve(this.v2.hub.invoke({target, identity, tools, access, scope, toolPolicy, prompt, cwd: run.cwd, signal, binding,
        previousSession: previous, parent: this.parentAgent, executionMode,
        callInfo: {owner: run.owner, runId: run.id, nodeId: node.id,
          itemId: item.id, callId: call.id, title: `${node.title} · ${identity.name}`, phase: item.role === 'summary' ? '汇总' : item.role === 'coordinator' ? '拆分' : '执行'},
        onStart: ({sessionId, preset}) => {
          if (!isCurrent()) return;
          call.sessionId = sessionId;
          if (target.backend === 'dsh' && typeof preset === 'string') call.preset = preset;
          if (target.backend === 'dsh') item.session = {id: sessionId, binding, provider: target.backend, executionMode};
          this.v2.saveRun(run);
        },
        onEvent: event => {
          if (!isCurrent()) return;
          lastActivity = Date.now();
          armStall();
          if (event.type === 'native' && updateLiveState(call, event.event)) scheduleLive();
          if (event.type === 'session') {
            item.session = event.session;
            call.sessionId = event.session?.id ?? call.sessionId;
            this.v2.saveRun(run);
          }
        }}));
      let aborted;
      const stop = new Promise((_, reject) => {aborted = () => reject(signal.reason ?? new Error('已取消')); signal.addEventListener('abort', aborted, {once: true}); if (signal.aborted) aborted();});
      try {
        result = await Promise.race([invocation, stop]);
      } catch (error) {
        if (signal.aborted) await this.waitForCleanup(invocation);
        throw error;
      } finally {signal.removeEventListener('abort', aborted);}
      if (!isCurrent()) return {interrupted: true};
    } catch (error) {
      if (error.code === 'ORCHESTRATOR_CLEANUP_FAILED') {
        this.cleanupError = error;
        if (!error.cleanupTimedOut) this.cleanupFailure = error;
        this.stopController.abort(error);
      }
      call.status = this.signal.aborted ? 'interrupted' : 'failed';
      const detail = timeoutController?.signal.aborted && !this.signal.aborted && error.message === '调用超时'
        ? `调用超时（${run.config.taskTimeoutMs}ms）` : error.message;
      call.error = bounded(detail, 4000);
      if (error.code) call.errorCode = String(error.code);
      call.endedAt = now();
      finishLiveState(call, call.endedAt);
      this.v2.saveRun(run);
      if (call.status === 'interrupted') return {interrupted: true};
      throw error;
    } finally {
      clearTimeout(timeoutTimer);
      clearTimeout(stallTimer);
      clearTimeout(liveTimer);
      release();
    }
    const text = result.text ?? '';
    if (result.interrupted) {
      call.status = 'interrupted'; call.output = bounded(text); call.endedAt = now();
      finishLiveState(call, call.endedAt);
      if (result.sessionId) call.sessionId = result.sessionId;
      if (result.session) item.session = result.session;
      this.v2.saveRun(run);
      return {interrupted: true};
    }
    if (result.session) item.session = result.session;
    else if (result.sessionId) item.session = {id: result.sessionId, binding, provider: target.backend, profileKey: binding};
    call.status = 'completed'; call.output = bounded(text); call.endedAt = now();
    finishLiveState(call, call.endedAt);
    call.sessionId = item.session?.id ?? call.sessionId;
    call.toolCalls = (result.toolCalls ?? []).slice(-100);
    call.usage = result.usage ?? null;
    this.v2.saveRun(run);
    return {text, parsed: parseStructured(text), interrupted: false};
  }

  /** 下游条件分支与循环退出实际读取本节点结果的字段路径；review 合同节点在收口时另行合成 verdict 等字段。 */
  requiredOutputPaths(node, nr) {
    const synthesized = nr?.contract?.kind === 'review' ? new Set(['data.verdict', 'data.approved', 'data.findings']) : new Set();
    const paths = new Set();
    for (const candidate of this.compiled.nodes.values()) {
      if (candidate.type === 'condition' && candidate.sourceId === node.id) {
        for (const branch of candidate.branches) {
          if (branch.id === candidate.defaultBranchId || !branch.path || branch.op === 'exists' || synthesized.has(branch.path)) continue;
          paths.add(branch.path);
        }
      }
      if (candidate.type === 'loop' && candidate.exitSourceId === node.id
        && candidate.exitPath && candidate.exitOp !== 'exists' && !synthesized.has(candidate.exitPath)) paths.add(candidate.exitPath);
    }
    return [...paths];
  }

  /** 结果格式问题清单：未结构化、缺少合同必填字段，或缺少下游条件/循环需要的字段。业务结论不在此列。 */
  remediationIssues(node, nr, parsed, {contract, exposeDirect}) {
    const issues = formatIssues(contract ?? null, parsed);
    if (issues.length || !parsed?.structured || !exposeDirect) return issues;
    for (const path of this.requiredOutputPaths(node, nr)) {
      if (!readPath(parsed, path).found) issues.push(`下游条件或循环退出需要字段 ${path}，结果中缺失`);
    }
    return issues;
  }

  /**
   * 结果补正：工作已完成但最终回复无法接收时，在原会话中请 Agent 重新整理已有结果。
   * 只处理格式问题；补正调用禁用全部工具，补正后的结果仍要经过既有成果、
   * 证据与独立复审核验。原始输出全程保留；次数用尽或会话不可恢复时按原结果收口并记录原因。
   * @returns {{interrupted?: true, blocked?: true, parsed?: object, result?: object}}
   *   interrupted=补正被中止；blocked=Agent 补正时如实报告阻塞；result=补正成功的新结果；
   *   空对象=补正失败或被跳过，调用方沿用原结果。
   */
  async remediate(run, node, nr, identity, item, result, issues, {access, round, leased = false, scope, recheck}) {
    const state = {status: 'pending', attempts: 0, issues, reason: '',
      originalOutput: bounded(result.text), attemptIds: [item.activeAttemptId].filter(Boolean), at: now()};
    item.remediation = state;
    const target = run.targets?.[`${node.id}:${identity.id}`] ?? await this.v2.hub.resolve(identity.model, identity.model, {stageOverride: this.stageOverride(node)});
    if (target.backend !== 'dsh') {
      state.status = 'skipped';
      state.reason = '当前 CLI 后端不支持在原会话中禁用全部工具，已保留原始输出';
      this.v2.record(run, 'remediation', `「${node.title}」${state.reason}`, {nodeId: node.id, itemId: item.id});
      this.v2.saveRun(run);
      return {};
    }
    if (!item.session?.id) {
      state.status = 'skipped';
      state.reason = '没有可恢复的原 Agent 会话，无法补正；已保留原始输出';
      this.v2.record(run, 'remediation', `「${node.title}」${state.reason}`, {nodeId: node.id, itemId: item.id});
      this.v2.saveRun(run);
      return {};
    }
    let currentIssues = issues;
    while (state.attempts < MAX_REMEDIATION_ATTEMPTS && currentIssues.length && !this.signal.aborted) {
      state.attempts += 1;
      const prompt = buildRemediationPrompt({issues: currentIssues, previousOutput: result.text});
      this.v2.record(run, 'remediation', `「${node.title}」结果补正（第 ${state.attempts} 次）：${currentIssues.join('；')}`,
        {nodeId: node.id, itemId: item.id});
      let next;
      try {
        next = await this.invoke(run, node, nr, identity, item, prompt, access, round, leased, scope, {role: 'remediation'});
      } catch (error) {
        if (this.signal.aborted) {
          state.status = 'interrupted'; state.reason = '补正被中断';
          this.v2.saveRun(run);
          return {interrupted: true};
        }
        const policy = classifyFailure(error, {access});
        state.status = 'failed';
        state.reason = `补正调用失败（${policy.label}）：${error.message}`;
        break;
      }
      if (item.activeAttemptId && !state.attemptIds.includes(item.activeAttemptId)) state.attemptIds.push(item.activeAttemptId);
      if (!next || next.interrupted) {
        if (this.signal.aborted) {
          state.status = 'interrupted'; state.reason = '补正被中断';
          this.v2.saveRun(run);
          return {interrupted: true};
        }
        state.status = 'failed';
        state.reason = '补正调用被中断，保留原始输出';
        break;
      }
      if (next.parsed.status === 'blocked') {
        state.status = 'failed';
        state.reason = `Agent 在补正时明确阻塞：${next.parsed.summary || '未说明原因'}`;
        this.v2.record(run, 'remediation', `「${node.title}」${state.reason}`, {nodeId: node.id, itemId: item.id});
        this.v2.saveRun(run);
        return {blocked: true, parsed: next.parsed};
      }
      const nextIssues = recheck(next.parsed);
      if (!nextIssues.length) {
        state.status = 'ok';
        state.issues = [];
        state.reason = '';
        this.v2.record(run, 'remediation', `「${node.title}」结果补正成功；补正结果仍需通过既有成果核验`, {nodeId: node.id, itemId: item.id});
        this.v2.saveRun(run);
        return {result: next};
      }
      currentIssues = nextIssues;
      state.issues = nextIssues;
    }
    if (state.status === 'pending') {
      if (this.signal.aborted) {
        state.status = 'interrupted'; state.reason = '补正被中断';
        this.v2.saveRun(run);
        return {interrupted: true};
      }
      state.status = 'failed';
      state.reason = `补正 ${state.attempts} 次后仍无法接收：${currentIssues.join('；')}`;
    }
    this.v2.record(run, 'remediation', `「${node.title}」${state.reason}；已保留原始输出`, {nodeId: node.id, itemId: item.id});
    this.v2.saveRun(run);
    return {};
  }

  /**
   * 失败分类后的自动重试：按失败类型决定是否重试、使用哪个会话、重试次数与间隔。
   * 用户取消与需要人工处理的失败永不自动重试；写入工作项重试时，
   * 重试提示词要求先核对当前状态，只补做未完成部分，避免重复修改。
   * @returns {{result?: object, interrupted?: true, failed?: true}} 状态均已写入 item。
   */
  async autoRetry(run, node, nr, identity, item, prompt, access, contract, writeScope, error) {
    const policy = classifyFailure(error, {access});
    const used = item.autoRetries?.[policy.kind] ?? 0;
    item.failure = {kind: policy.kind, label: policy.label, error: bounded(error.message, 4000),
      reason: policy.explain, autoRetried: false, at: now()};
    if (!policy.retryable || used >= policy.maxAutoRetries) {
      item.state = 'failed';
      item.error = bounded(`[${policy.label}] ${error.message}`, 4000);
      item.endedAt = now();
      this.v2.record(run, 'failure', `「${node.title}」${policy.label}：${error.message}（${policy.explain}）`,
        {nodeId: node.id, itemId: item.id, kind: policy.kind});
      this.v2.saveRun(run);
      return {failed: true};
    }
    item.autoRetries = {...(item.autoRetries ?? {}), [policy.kind]: used + 1};
    // 会话恢复失败且允许重试时只针对只读项：写入项换新会话会丢失上下文，可能重复业务操作。
    if (policy.newSession) {item.session = null; item.sessionReuseRequired = false;}
    const retryPrompt = access === 'write'
      ? `${prompt}\n\n# 上一次尝试被中断\n上一次调用因「${policy.label}」被中止，可能已产生部分改动。先核对当前文件状态与已有修改，只补做尚未完成的部分，不要重复已完成的修改。`
      : `${prompt}\n\n# 上一次尝试被中断\n上一次调用因「${policy.label}」被中止，重试本次工作。`;
    this.v2.record(run, policy.kind === FAILURE_KINDS.stalled ? 'stall-retry' : 'auto-retry',
      `「${node.title}」${policy.label}，自动重试（第 ${used + 1}/${policy.maxAutoRetries} 次）`,
      {nodeId: node.id, itemId: item.id, kind: policy.kind});
    if (policy.retryDelayMs > 0) {
      try {await this.sleep(policy.retryDelayMs, this.signal);}
      catch {item.state = 'interrupted'; this.v2.saveRun(run); return {interrupted: true};}
    }
    if (this.signal.aborted) {item.state = 'interrupted'; this.v2.saveRun(run); return {interrupted: true};}
    try {
      const result = await this.invoke(run, node, nr, identity, item, retryPrompt, access, this.currentRound(run, node.id), Boolean(contract), writeScope);
      item.failure = {...item.failure, autoRetried: true};
      if (!result || result.interrupted) {item.state = 'interrupted'; this.v2.saveRun(run); return {interrupted: true};}
      return {result};
    } catch (retryError) {
      if (this.signal.aborted) {item.state = 'interrupted'; return {interrupted: true};}
      const retryPolicy = classifyFailure(retryError, {access});
      item.failure = {kind: retryPolicy.kind, label: retryPolicy.label, error: bounded(retryError.message, 4000),
        reason: retryPolicy.explain, autoRetried: true, at: now()};
      item.state = 'failed';
      item.error = bounded(`重试后仍失败：${retryError.message}`, 4000);
      item.endedAt = now();
      this.v2.record(run, 'failure', `「${node.title}」重试后仍失败（${retryPolicy.label}）：${retryError.message}`,
        {nodeId: node.id, itemId: item.id, kind: retryPolicy.kind});
      this.v2.saveRun(run);
      return {failed: true};
    }
  }

  stageOverride(node) {
    return node.type === 'stage' && node.modelOverride?.backend ? node.modelOverride : null;
  }

  acquire(identityId, access, signal, {writeScope, concurrentScopes} = {}) {
    const paths = writeScope?.map(normalizeWorkspacePath);
    const token = {identityId, access, writeScope, concurrentScopes, paths: paths?.length && paths.every(Boolean) ? paths : []};
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (signal.aborted) {reject(Object.assign(new Error('已取消'), {code: 'ABORT_ERR'})); return;}
        if (this.canStart(token)) {
          if (token.paths.length) {
            for (const peer of this.running.values()) {
              for (const scope of peer.writeScope) concurrentScopes.add(scope);
              for (const scope of writeScope) peer.concurrentScopes.add(scope);
            }
          }
          this.running.set(token, token);
          resolve(() => {
            if (!this.running.delete(token)) return;
            const waiters = this.waiters.splice(0);
            for (const waiter of waiters) waiter.attempt();
          });
          return;
        }
        const waiter = {attempt, resolve: () => attempt(), reject};
        this.waiters.push(waiter);
        signal.addEventListener('abort', () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(Object.assign(new Error('已取消'), {code: 'ABORT_ERR'}));
        }, {once: true});
      };
      attempt();
    });
  }

  canStart({identityId, access, paths}) {
    const values = [...this.running.values()];
    if (values.length >= this.run.config.maxConcurrency) return false;
    if (values.filter(item => item.identityId === identityId).length >= this.run.config.identityConcurrency) return false;
    if (access === 'read') return values.every(item => item.access === 'read');
    return values.every(item => item.access === 'write' && paths.length && item.paths.length &&
      !paths.some(path => item.paths.some(active => overlappingPaths(path, active))));
  }

  async finishStage(run, node, nr, identities) {
    if (this.signal.aborted) {nr.state = 'interrupted'; return;}
    const failed = nr.items.find(item => item.state === 'failed');
    const interrupted = nr.items.find(item => item.state === 'interrupted');
    const waitingInput = nr.items.find(item => item.state === 'waiting_input');
    const blocked = nr.items.find(item => item.state === 'blocked');
    if (failed) {nr.state = 'failed'; nr.error = failed.error; nr.endedAt = now(); this.closeEdges(run, node); return;}
    if (interrupted) {nr.state = 'interrupted'; nr.endedAt = now(); return;}
    if (waitingInput) {nr.state = 'waiting'; nr.error = '等待用户补充信息后继续'; nr.endedAt = now(); run.blockedReason = `「${node.title}」等待用户补充信息`; return;}
    if (blocked) {nr.state = 'blocked'; nr.error = blocked.error; nr.endedAt = now();
      run.blockedReason = `「${node.title}」${blocked.error}`; this.closeEdges(run, node); return;}
    if (!nr.items.length) {nr.state = 'blocked'; nr.error = '没有可执行的工作项'; nr.endedAt = now();
      run.blockedReason = `「${node.title}」没有可执行的工作项`; this.closeEdges(run, node); return;}
    const items = nr.items.map(item => ({...item, identityName: identities.get(item.identityId)?.name ?? item.identityId}));
    let parsed;
    if (node.summaryIdentityId) {
      const summaryIdentity = identities.get(node.summaryIdentityId);
      if (!summaryIdentity) throw new Error('汇总身份不存在');
      const prompt = buildSummaryPrompt({identity: summaryIdentity, stage: node, goal: run.goal,
        upstream: this.upstream(run, node.id, null), items});
      const summaryItem = {id: randomUUID(), role: 'summary', duties: '汇总环节结果', access: 'read', callIds: [], session: null};
      let result = await this.invoke(run, node, nr, summaryIdentity, summaryItem, prompt, 'read', this.currentRound(run, node.id));
      if (!result || result.interrupted) {nr.state = 'interrupted'; return;}
      // 汇总结果直接暴露给下游条件与循环退出；无法解析或缺字段时先在原会话补正。
      if (result.parsed.status !== 'blocked') {
        const recheck = candidate => this.remediationIssues(node, nr, candidate, {contract: null, exposeDirect: true});
        const issues = recheck(result.parsed);
        if (issues.length) {
          const outcome = await this.remediate(run, node, nr, summaryIdentity, summaryItem, result, issues,
            {access: 'read', round: this.currentRound(run, node.id), recheck});
          if (outcome.interrupted) {nr.state = 'interrupted'; return;}
          if (outcome.blocked) result = {...result, parsed: outcome.parsed};
          else if (outcome.result) result = outcome.result;
        }
      }
      if (result.parsed.status === 'blocked') {nr.state = 'blocked'; nr.error = result.parsed.summary;
        run.blockedReason = `「${node.title}」${result.parsed.summary || '汇总结果明确阻塞'}`; return;}
      parsed = result.parsed;
      nr.items.push({...summaryItem, identityId: summaryIdentity.id, state: 'completed',
        output: bounded(result.text), parsed, error: '', startedAt: null, endedAt: now()});
    } else if (items.length === 1) {
      parsed = {...items[0].parsed, data: {...(items[0].parsed?.data ?? {}), items: items.map(item => ({
        itemId: item.id, identityId: item.identityId, access: item.access, summary: item.parsed?.summary ?? item.output,
        data: item.parsed?.data ?? {}}))}};
    } else {
      parsed = {structured: true, status: 'ok',
        summary: items.map(item => `${item.identityName}：${item.parsed?.summary ?? item.output}`).join('\n'),
        data: {items: items.map(item => ({itemId: item.id, identityId: item.identityId, access: item.access,
          summary: item.parsed?.summary ?? item.output, data: item.parsed?.data ?? {}}))}};
    }
    nr.parsed = parsed;
    if (nr.contract) {
      const work = nr.items.filter(item => item.role === 'work');
      const verdict = work.some(item => item.quality?.verdict === 'needs_revision') ? 'needs_revision' : 'pass';
      nr.quality = {kind: nr.contract.kind, verdict, reviewed: work.flatMap(item => item.quality?.reviewed ?? []),
        findings: work.flatMap(item => item.quality?.findings ?? []), warnings: work.flatMap(item => item.quality?.warnings ?? [])};
      if (nr.contract.inScope.length) {
        nr.quality.audit = await snapshotWorkspace(run.cwd, nr.contract.inScope);
        if (nr.quality.audit.gaps.length) {this.block(run, nr, node, '环节产物快照不完整'); return;}
      }
      if (nr.contract.kind === 'review') nr.parsed = {...parsed, data: {...parsed.data, verdict, approved: verdict === 'pass', findings: nr.quality.findings}};
      if (nr.contract.kind === 'planning' && !node.requireConfirmation && Array.isArray(parsed.data.goalItems)) run.goalItems = stringList(parsed.data.goalItems, '需求条目');
    }
    nr.output = bounded(JSON.stringify({summary: nr.parsed.summary, data: nr.parsed.data}));
    nr.state = 'completed'; nr.endedAt = now();
    this.v2.record(run, 'stage', `「${node.title}」完成 ${nr.items.length} 个工作项`, {nodeId: node.id});
  }

  async loop(run, node) {
    const nr = run.nodes[node.id];
    const body = this.compiled.bodySets.get(node.id);
    nr.rounds ??= [];
    let iteration = nr.currentIteration ?? 0;
    while (iteration < node.maxIterations && !this.signal.aborted) {
      if (!nr.inRound) {
        const reusable = new Set();
        const findings = run.nodes[node.exitSourceId]?.quality?.findings?.filter(finding => finding.resolved !== true) ?? [];
        if (iteration > 0 && findings.length) {
          const implementations = [...body].filter(id => ['implementation', 'repair'].includes(run.nodes[id]?.contract?.kind));
          const targets = new Set();
          for (const finding of findings) {
            const paths = [finding.file, ...(finding.requiredFix?.match(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g) ?? [])].filter(path => normalizeWorkspacePath(path) !== undefined);
            const affected = implementations.filter(id => finding.nodeId === id || paths.some(path => run.nodes[id].contract.inScope.some(pattern => pathMatchesScope(path.replace(/:\d+$/, ''), pattern))));
            for (const id of affected.length ? affected : implementations) targets.add(id);
          }
          // 有真实上下游依赖时，依赖被修改成果的实现也必须重跑。
          let changed = true;
          while (changed) {changed = false; for (const edge of this.compiled.normalEdges.filter(edge => body.has(edge.from) && body.has(edge.to))) {
            if (targets.has(edge.from) && !targets.has(edge.to)) {targets.add(edge.to); changed = true;}
          }}
          for (const id of implementations.filter(id => !targets.has(id))) {
            const source = run.nodes[id];
            const audit = await snapshotWorkspace(run.cwd, source.contract.inScope);
            if (source.state === 'completed' && source.quality?.verdict === 'pass' && !audit.gaps.length && source.quality.audit?.fingerprint === audit.fingerprint) reusable.add(id);
          }
          nr.repairPlan = {iteration, redo: implementations.filter(id => !reusable.has(id)), reuse: [...reusable], findings};
          this.v2.record(run, 'repair', `本轮重做 ${nr.repairPlan.redo.length} 个实现环节，复用 ${reusable.size} 个未变化成果`, {nodeId: node.id});
        }
        nr.inRound = true; nr.currentIteration = iteration;
        for (const id of body) {
          if (reusable.has(id)) continue;
          const bodyNode = run.nodes[id];
          bodyNode.state = 'pending'; bodyNode.output = ''; bodyNode.parsed = null; bodyNode.error = '';
          bodyNode.items = []; bodyNode.plan = null; bodyNode.startedAt = null; bodyNode.endedAt = null;
          bodyNode.confirmation = null;
        }
        for (const edge of this.compiled.normalEdges.filter(edge => body.has(edge.from) && body.has(edge.to))) run.edges[edge.id].status = reusable.has(edge.from) ? 'active' : 'pending';
        for (const id of this.compiled.returnEdges) {
          const edge = run.workflow.edges.find(item => item.id === id);
          if (edge && body.has(edge.from)) run.edges[id].status = 'pending';
        }
        this.v2.record(run, 'loop', `「${node.title}」第 ${iteration + 1} 轮开始`, {nodeId: node.id});
        this.v2.saveRun(run);
      }
      await this.region(run, body, new Set([node.bodyEntryId]), node);
      if (this.signal.aborted) {nr.state = 'interrupted'; return;}
      if ([...body].some(id => run.nodes[id].state === 'waiting')) {nr.state = 'interrupted'; return;}
      const bodyFailed = [...body].find(id => ['failed', 'blocked'].includes(run.nodes[id].state));
      if (bodyFailed) {
        nr.state = run.nodes[bodyFailed].state; nr.error = run.nodes[bodyFailed].error;
        nr.endedAt = now(); nr.inRound = false; this.closeEdges(run, node); return;
      }
      const activeReturn = [...this.compiled.returnEdges].map(id => run.workflow.edges.find(edge => edge.id === id))
        .find(edge => edge && body.has(edge.from) && run.edges[edge.id]?.status === 'active');
      if (!activeReturn) {
        nr.state = 'blocked'; nr.error = '循环体没有到达返回连线'; nr.endedAt = now(); nr.inRound = false;
        run.blockedReason = `「${node.title}」${nr.error}`;
        this.closeEdges(run, node);
        this.v2.record(run, 'blocked', `「${node.title}」循环体没有到达返回连线`, {nodeId: node.id});
        return;
      }
      const source = run.nodes[node.exitSourceId];
      const field = readPath(source?.parsed, node.exitPath);
      if (!source || source.state !== 'completed' || !field.found) {
        // 区分“环节没跑完”和“跑完了但输出不合契约”，后者需要提示 Agent 输出格式而不是重跑。
        const unparsed = source?.state === 'completed' && source.parsed && source.parsed.structured === false;
        const reason = !source ? '退出条件来源环节不存在'
          : source.state !== 'completed' ? `退出条件来源「${source.title ?? node.exitSourceId}」未完成（${source.state}）`
            : unparsed ? `退出条件来源「${source.title ?? node.exitSourceId}」返回的不是结构化结果，缺少 ${node.exitPath}`
              : `循环退出字段不存在：${node.exitPath}`;
        nr.state = 'blocked'; nr.error = reason; nr.endedAt = now(); nr.inRound = false;
        run.blockedReason = `「${node.title}」${nr.error}`;
        this.closeEdges(run, node);
        this.v2.record(run, 'blocked', `「${node.title}」${nr.error}`, {nodeId: node.id});
        return;
      }
      const matched = evaluateBranch(source.parsed, {path: node.exitPath, op: node.exitOp, value: node.exitValue});
      if (!matched.ok) {
        nr.state = 'blocked'; nr.error = matched.reason; nr.endedAt = now(); nr.inRound = false;
        run.blockedReason = `「${node.title}」${nr.error}`;
        this.closeEdges(run, node);
        this.v2.record(run, 'blocked', `「${node.title}」${nr.error}`, {nodeId: node.id});
        return;
      }
      const round = {iteration, exit: {matched: matched.matched, path: node.exitPath, value: field.value},
        outputs: Object.fromEntries([...body].map(id => [id, {summary: run.nodes[id].parsed?.summary ?? run.nodes[id].output,
          data: run.nodes[id].parsed?.data ?? {}, state: run.nodes[id].state}]))};
      nr.rounds.push(round);
      if (nr.rounds.length > MAX_NODE_HISTORY) nr.rounds.shift();
      for (const id of body) {
        const bodyNode = run.nodes[id];
        bodyNode.rounds ??= [];
        bodyNode.rounds.push({iteration, state: bodyNode.state, output: bodyNode.output, parsed: bodyNode.parsed,
          items: bodyNode.items, error: bodyNode.error});
        if (bodyNode.rounds.length > MAX_NODE_HISTORY) bodyNode.rounds.shift();
      }
      nr.inRound = false;
      this.v2.saveRun(run);
      if (matched.matched) {
        nr.state = 'completed'; nr.endedAt = now();
        nr.parsed = {summary: `第 ${iteration + 1} 轮退出`, data: {iteration, outputs: round.outputs}, status: 'ok'};
        nr.output = bounded(JSON.stringify(nr.parsed));
        this.v2.record(run, 'loop', `「${node.title}」第 ${iteration + 1} 轮退出`, {nodeId: node.id});
        return;
      }
      iteration += 1;
      nr.currentIteration = iteration;
      if (iteration >= node.maxIterations) {
        nr.state = 'blocked'; nr.error = `循环次数耗尽（上限 ${node.maxIterations}）`; nr.endedAt = now();
        run.blockedReason = `「${node.title}」${nr.error}`;
        run.escalated = {nodeId: node.id, reason: nr.error, findings: source.quality?.findings ?? [], at: now()};
        this.closeEdges(run, node);
        this.v2.record(run, 'blocked', `「${node.title}」循环次数耗尽`, {nodeId: node.id});
        return;
      }
    }
    if (this.signal.aborted) nr.state = 'interrupted';
    else {nr.state = 'blocked'; nr.error = `循环次数耗尽（上限 ${node.maxIterations}）`;
      run.blockedReason = `「${node.title}」${nr.error}`;}
    nr.endedAt = now(); nr.inRound = false; this.closeEdges(run, node);
  }

  async verdict(run) {
    if (this.cleanupError) return {status: 'failed', reason: this.cleanupError.message};
    if (this.signal.aborted) return {status: 'interrupted'};
    const states = Object.values(run.nodes).map(nr => nr.state);
    if (states.includes('failed')) {
      const failedEntry = Object.entries(run.nodes).find(([, nr]) => nr.state === 'failed');
      const failedTitle = this.compiled.nodes.get(failedEntry?.[0])?.title ?? failedEntry?.[0] ?? '';
      const completed = Object.values(run.nodes).filter(nr => nr.state === 'completed').length;
      const total = run.workflow.nodes.length;
      // 失败不再直接吞掉整条运行：若还有环节按计划完成，就按“部分失败”收口，
      // 让宿主看见冲突原因和已完成的部分，而不是把已跑通的工作一并判定作废。
      if (completed > 0) {
        // 直接挂在运行记录上：run 由引擎持有，界面与事件都读它。
        run.partial = {completed, total};
        return {status: 'failed', partial: true, completed, total,
          reason: `「${failedTitle}」失败：${failedEntry?.[1]?.error ?? '未知原因'}（已完成 ${completed}/${total} 个环节）`};
      }
      return {status: 'failed', reason: failedEntry?.[1]?.error};
    }
    if (states.includes('blocked')) return {status: 'blocked', reason: run.blockedReason};
    if (states.includes('waiting')) return {status: 'interrupted', reason: '等待用户确认环节成果'};
    if (states.includes('interrupted')) return {status: 'interrupted'};
    const qualityNodes = run.workflow.nodes.filter(node => node.contract && run.nodes[node.id]?.state === 'completed');
    if (qualityNodes.length) {
      const blockers = [], tasks = [];
      for (const node of qualityNodes) {
        const nr = run.nodes[node.id];
        if (nr.quality?.verdict !== 'pass') blockers.push(`「${node.title}」尚未通过交付门禁`);
        if (['implementation', 'repair'].includes(nr.contract?.kind)) {
          const reviewed = qualityNodes.some(review => run.nodes[review.id].contract?.kind === 'review' && run.nodes[review.id].quality?.verdict === 'pass' && run.nodes[review.id].quality?.reviewed?.some(binding => binding.nodeId === node.id));
          if (!reviewed) blockers.push(`「${node.title}」缺少对当前成果的独立复审`);
        }
        for (const binding of nr.quality?.reviewed ?? []) {
          const source = run.nodes[binding.nodeId];
          if (binding.revision !== digest({output: source?.output, attempts: source?.items?.map(item => item.activeAttemptId)})) blockers.push(`「${node.title}」审查的是旧的执行版本`);
          if (binding.scopes.length) {
            const current = await snapshotWorkspace(run.cwd, binding.scopes);
            if (current.gaps.length || current.fingerprint !== binding.fingerprint) blockers.push(`「${node.title}」通过后的产物发生变化，需要重新验收`);
          }
        }
        if (!['requirements', 'planning', 'review'].includes(nr.contract?.kind)) for (const item of nr.items.filter(item => item.role === 'work')) {
          tasks.push({id: `${node.id}:${item.id}`, status: item.state, coverageOf: [...(nr.contract.coverageOf ?? []), ...stringList(item.parsed?.data?.coverageOf, '需求覆盖')]});
        }
      }
      const coverage = buildCoverageMatrix(run.goalItems ?? [], tasks);
      for (const row of coverage) if (row.status !== 'passed') blockers.push(`需求未完成覆盖：${row.goal_item}`);
      run.delivery = {ok: !blockers.length, blockers: [...new Set(blockers)], coverage, checkedAt: now()};
      this.v2.saveRun(run);
      if (blockers.length) return {status: 'blocked', reason: run.delivery.blockers.join('；')};
    }
    return {status: 'completed'};
  }
}
