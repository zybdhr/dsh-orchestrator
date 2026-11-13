import {compileWorkflow} from './schema.js';

const RECOVERY_REASON = '授权等待超时，已保留原生会话；恢复后从当前工作项继续';

function timeoutError(run) {
  const timeout = Number(run?.config?.taskTimeoutMs);
  return Number.isInteger(timeout) && timeout > 0 ? `调用超时（${timeout}ms）` : '';
}

function downstream(edges, start, allowed) {
  const seen = new Set();
  const pending = [start];
  while (pending.length) {
    const id = pending.shift();
    for (const edge of edges) {
      if (edge.from !== id || !allowed.has(edge.to) || seen.has(edge.to)) continue;
      seen.add(edge.to);
      pending.push(edge.to);
    }
  }
  return seen;
}

function check(run) {
  if (!run || run.status !== 'failed') return {ok: false, reason: '运行不是失败状态'};
  if (!run.workflow?.nodes?.length || !Array.isArray(run.workflow.edges)) return {ok: false, reason: '运行缺少有效流程快照'};
  if (!Array.isArray(run.calls)) return {ok: false, reason: '运行缺少调用记录'};

  let compiled;
  try {compiled = compileWorkflow(run.workflow);} catch {return {ok: false, reason: '流程快照无效'};}

  const candidates = run.calls.filter(call => call?.nodeId && call?.itemId);
  const latestByItem = new Map();
  for (const call of candidates) latestByItem.set(`${call.nodeId}:${call.itemId}`, call);
  const call = [...latestByItem.values()].find(value => value.status === 'failed' && value.waitingForApproval === true);
  if (!call) return {ok: false, reason: '没有带授权等待证据的失败调用'};
  if (call.error !== timeoutError(run)) return {ok: false, reason: '失败原因不是当前任务超时'};
  if (!call.terminalId || !call.sessionId || !call.binding) return {ok: false, reason: '授权超时调用缺少终端、会话或 binding 证据'};
  if (run.calls.some(value => value !== call && value.status === 'running')) return {ok: false, reason: '仍有活动调用'};
  if (run.calls.some(value => value !== call && value.status === 'failed')) return {ok: false, reason: '存在其他失败调用'};

  const node = run.nodes?.[call.nodeId];
  const item = node?.items?.find(value => value.id === call.itemId);
  if (!node || !item || node.state !== 'failed' || item.state !== 'failed') return {ok: false, reason: '调用与失败工作项状态不一致'};
  if (item.activeAttemptId && call.attemptId && item.activeAttemptId !== call.attemptId) return {ok: false, reason: '调用不是当前工作项的最后一次尝试'};
  const session = item.session;
  if (!session || session.id !== call.sessionId || session.binding !== call.binding || session.started !== true || session.resumable !== true) {
    return {ok: false, reason: '原生会话无法证明可安全续接'};
  }

  const loopEntry = [...compiled.bodySets.entries()].find(([, body]) => body.has(call.nodeId));
  if (!loopEntry) return {ok: false, reason: '失败工作项不在可恢复循环内'};
  const [loopId, body] = loopEntry;
  const loop = run.nodes?.[loopId];
  if (!loop || loop.state !== 'failed' || loop.inRound === true) return {ok: false, reason: '循环状态不是授权超时检查点'};
  if (body.has(call.nodeId) && [...body].some(id => id !== call.nodeId && run.nodes?.[id]?.state === 'completed')) {
    return {ok: false, reason: '循环体已有下游完成结果'};
  }

  const bodyDownstream = downstream(compiled.normalEdges, call.nodeId, body);
  const mainDownstream = downstream(compiled.normalEdges, loopId, compiled.mainNodes);
  if ([...mainDownstream].some(id => run.nodes?.[id]?.state === 'completed')) return {ok: false, reason: '循环下游已有完成结果'};
  if (Object.values(run.nodes ?? {}).some(value => value.state === 'waiting')) return {ok: false, reason: '运行仍有待确认节点'};
  const allowedFailed = new Set([loopId, call.nodeId]);
  for (const [id, value] of Object.entries(run.nodes ?? {})) {
    if (['failed', 'blocked'].includes(value.state) && !allowedFailed.has(id)) return {ok: false, reason: '存在其他失败或阻塞节点'};
  }
  return {ok: true, call, node, item, loopId, loop, body, bodyDownstream, mainDownstream};
}

export function canRecoverAuthorizationTimeout(run) {
  return check(run).ok;
}

/** 将唯一可证明为授权等待超时的失败检查点转换为可显式恢复的暂停状态。 */
export function recoverAuthorizationTimeout(run, {at = new Date().toISOString()} = {}) {
  const result = check(run);
  if (!result.ok) return {recovered: false, reason: result.reason};
  const {call, node, item, loopId, loop, bodyDownstream, mainDownstream} = result;

  run.recovery = {...(run.recovery ?? {}), authorizationTimeout: {
    at, callId: call.id, nodeId: call.nodeId, itemId: call.itemId, loopId,
    sessionId: call.sessionId, terminalId: call.terminalId, binding: call.binding,
    error: call.error, reason: RECOVERY_REASON,
  }};
  run.status = 'paused';
  run.pauseRequested = false;
  run.cancelRequested = false;
  run.endedAt = null;
  run.blockedReason = RECOVERY_REASON;

  loop.state = 'interrupted';
  loop.inRound = true;
  loop.endedAt = null;
  node.state = 'interrupted';
  node.endedAt = null;
  item.state = 'interrupted';
  item.endedAt = null;
  item.sessionReuseRequired = true;

  for (const id of bodyDownstream) {
    const value = run.nodes[id];
    if (value?.state === 'skipped') {value.state = 'pending'; value.endedAt = null; value.error = '';}
  }
  for (const id of mainDownstream) {
    const value = run.nodes[id];
    if (value?.state === 'skipped') {value.state = 'pending'; value.endedAt = null; value.error = '';}
  }
  const bodyIds = new Set([call.nodeId, ...bodyDownstream]);
  for (const edge of run.workflow.edges) {
    const internal = bodyIds.has(edge.from) && bodyIds.has(edge.to);
    const returnsToLoop = bodyIds.has(edge.from) && edge.to === loopId;
    const afterLoop = mainDownstream.has(edge.from) || (edge.from === loopId && mainDownstream.has(edge.to));
    if ((internal || returnsToLoop || afterLoop) && run.edges?.[edge.id]?.status === 'skipped') run.edges[edge.id].status = 'pending';
  }
  return {recovered: true, reason: RECOVERY_REASON, callId: call.id, nodeId: call.nodeId, itemId: call.itemId, loopId};
}
