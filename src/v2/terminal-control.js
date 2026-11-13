/** 仅允许重试旧版本在 CLI 真正启动前漏传归属而失败的运行。 */
export function canRetryTerminalBootstrap(run) {
  return run.status==='failed' && run.calls?.length>0 && run.calls.every(call=>
    call.status==='failed' && call.error==='缺少终端任务归属信息' && !call.terminalId && !call.sessionId && !call.output) &&
    run.workflow.nodes.every(node=>node.type==='start' || run.nodes[node.id]?.state!=='completed');
}

/** 复用原生终端池；运行、环节和工作项都必须属于请求会话。 */
export async function controlWorkflowTerminal(service, pool, entry, body) {
  const state = service.findOwned(entry.meta.runId, body.owner);
  const itemId = entry.meta.itemId;
  const call = state.calls.findLast(call => call.terminalId === entry.id && call.itemId === itemId && call.nodeId === entry.meta.nodeId);
  if (!call) throw new Error('终端未关联此工作流实例');
  if (body.action === 'reopen') {
    const terminal = pool.snapshot?.(entry, false);
    if (terminal?.canReopen !== true) throw new Error('终端已结束，当前没有可恢复的原生会话');
    if (['completed', 'cancelled'].includes(state.status)) throw new Error('运行已结束，不能重新打开终端');
    if (service.active) throw new Error('仍有活动编排或其他调用，请先暂停并等待调用停止');
    if (!['paused', 'blocked', 'failed'].includes(state.status)) throw new Error('当前运行未暂停，不能重新打开终端');
    if (typeof pool.reopen !== 'function') throw new Error('当前终端后端不支持重新打开原生会话');
    return pool.reopen(entry.id, body.owner);
  }
  if (body.action === 'takeover') {
    try {return await pool.takeover(entry.id, body.owner);}
    finally {if (service.active?.id === state.id) service.control(state.id, body.owner, 'pause');}
  }
  if (body.action === 'input') {await pool.input(entry.id, body.owner, body.data, body.lease); return {ok:true};}
  if (body.action === 'close') {
    if (entry.job) throw new Error('请先接管暂停正在执行的终端');
    if (entry.control === 'human' && entry.lease !== body.lease) throw new Error('请先接管此终端的控制权');
    await pool.stop(entry); return {ok:true};
  }
  if (body.action !== 'release') throw new Error('无效终端操作');
  if (body.resume === true && ['completed','cancelled'].includes(state.status)) throw new Error('运行已结束，请交还并保持暂停');
  const snapshot = await pool.release(entry.id, body.owner, body.lease);
  const until = Date.now()+5000;
  while(service.active?.id===state.id && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,25));
  if(service.active?.id===state.id) throw new Error('工作流仍在停止，请稍后显式恢复');
  const latest=service.findOwned(state.id,body.owner),current=latest.nodes[entry.meta.nodeId]?.items.find(value=>value.id===itemId);
  if(current && entry.sessionId && (!current.session || current.session.binding===entry.binding)){
    current.session={id:entry.sessionId,provider:entry.provider,binding:entry.binding,profileKey:entry.profileKey,turns:entry.turns,
      started:entry.started===true,resumable:Boolean(entry.started===true&&entry.sessionId)};
    service.record(latest,'terminal-returned','人工终端已交还，原生会话历史保留',{nodeId:entry.meta.nodeId});
  }
  if(body.resume===true) await service.resume({id:state.id,owner:body.owner,parentAgent:entry.parent,confirmInterrupted:true});
  return snapshot;
}
