import {join} from 'node:path';
import {assert, validateWorkflow} from './schema.js';

/** 会话只绑定一个流程；第一条文字消息启动一次，后续消息用于协调与确认。 */
export class SessionWorkflowEntry {
  constructor(service) {
    this.service = service;
    this.path = join(service.root, 'session-workflows.json');
    this.pending = new Set();
    this.forwardedWithoutId = new WeakSet();
  }
  entries() {return this.service.store.readJson(this.path, {items: []}).items;}
  entry(owner) {return this.entries().find(item => item.owner === owner);}
  hasExistingRun(owner) {
    return Boolean(this.service.v1?.list().some(run => run.owner === owner) || this.service.list?.(owner).length);
  }
  write(entry) {
    const items = this.entries().filter(item => item.owner !== entry.owner);
    items.push(entry);
    this.service.store.atomic(this.path, {version: 1, items});
  }
  async agent(owner) {
    assert(typeof owner === 'string' && owner.length > 0 && owner.length <= 200, '缺少所属会话');
    const controller = this.service.ctx.get('sessionController');
    assert(controller?.resolveAgent, 'DSH 会话服务尚未就绪');
    const result = await controller.resolveAgent(owner);
    assert(result.agent && result.agent.session.header.origin !== 'subagent', '请选择普通任务会话');
    const registry = this.service.ctx.get('agentPresets');
    assert(registry?.composedPreset(result.agent.ctx) === 'orchestrator', '请先选择“多 Agent 编排”模式');
    return result.agent;
  }
  runFor(entry) {
    if (!entry) return null;
    if (entry.runId) return this.service.store.readRun(entry.runId);
    // 运行已经落盘、绑定指针尚未写入时，重启后仍能找回，避免重复启动。
    return this.service.store.runIds().map(id => this.service.store.readRun(id))
      .find(run => run.entryKey === entry.key && run.owner === entry.owner) ?? null;
  }
  state(owner) {
    const entry = this.entry(owner), run = this.runFor(entry);
    return {workflowId: entry?.workflowId || '', runId: run?.id || '', status: run?.status || '',
      error: entry?.error || '', notification: run?.sessionNotification?.state || '', locked: Boolean(run) || this.pending.has(owner),
      workflows: this.service.workflows().map(flow => ({id: flow.id, name: flow.name, status: flow.status}))};
  }
  async select(owner, workflowId) {
    const agent = await this.agent(owner);
    assert(!this.pending.has(owner) && !this.runFor(this.entry(owner)), '本会话已启动流程，请新建会话选择其他流程');
    assert(agent.status !== 'running', '请等待当前会话停止后再选择流程');
    const workflow = this.service.findWorkflow(workflowId);
    assert(workflow, '工作流不存在，请刷新后重新选择');
    validateWorkflow(workflow, this.service.identities());
    this.write({owner, workflowId, key: `${owner}:${workflowId}`, error: ''});
    return this.state(owner);
  }
  async accept({agent, messages, signal}) {
    if (agent.session.header.origin === 'subagent' || !messages.length) return;
    const userMessages = messages.filter(message => message.role === 'user' && message.source?.kind === 'user');
    if (!userMessages.length) return;
    const owner = String(agent.id), entry = this.entry(owner), run = this.runFor(entry);
    if (run) {
      if (!['running', 'paused', 'blocked'].includes(run.status)) return;
      const questions = (run.messages ?? []).filter(item => item.status === 'waiting_for_user');
      let question = questions.length === 1 ? questions[0] : null;
      for (const message of userMessages) {
        if (message.id && (entry.initialMessageIds ?? []).includes(String(message.id))) continue;
        if (!message.id && this.forwardedWithoutId.has(message)) continue;
        const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
        if (!text) continue;
        await this.service.postMessage({id: run.id, owner, text, sourceId: message.id ? String(message.id) : '',
          ...(question ? {replyTo: question.id, nodeId: question.nodeId, itemId: question.itemId, resume: true} : {})});
        if (!message.id) this.forwardedWithoutId.add(message);
        question = null;
      }
      return;
    }
    // 更新前已经有任务的会话继续用于查询、接管和恢复，不把后续消息当新任务。
    if (!entry && this.hasExistingRun(owner)) return;
    assert(entry, '请先在输入框旁选择一个已有工作流，再发送任务目标');
    assert(!this.pending.has(owner), '本会话的流程正在启动');
    const goal = userMessages
      .flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n').trim();
    assert(goal, '请输入本次任务的文字目标');
    assert(!signal.aborted, '启动已取消');
    this.pending.add(owner);
    try {
      const run = await this.service.start({owner, workflowId: entry.workflowId, goal,
        cwd: agent.session.header.cwd, parentAgent: agent, entryKey: entry.key, signal});
      this.write({...entry, runId: run.id, initialMessageIds: userMessages.map(message => message.id).filter(Boolean).map(String), error: ''});
      for (const message of userMessages) if (!message.id) this.forwardedWithoutId.add(message);
    } catch (error) {this.write({...entry, error: error.message}); throw error;}
    finally {this.pending.delete(owner);}
  }
  guidance(agent) {
    const entry = this.entry(String(agent.id)), run = this.runFor(entry);
    return run ? `本会话已由第一条消息自动启动预设工作流，运行 ID：${run.id}。只监控这一运行，使用 orchestrator_flow_status 查询。禁止重新创建任务图、重复启动或绕过既定流程。运行等待用户确认时展示实际成果，并引导用户在会话下方确认。用户后续消息会作为指示进入工作流通道；若只有一个 Agent 正在等待用户答复，该消息作为答复。消息在调用轮次交接时送达，排队不代表 Agent 已收到；如有多个待答问题，请引导用户在运行详情中选择对应问题。` :
      !entry && this.hasExistingRun(String(agent.id)) ? '本会话已有历史编排运行。后续消息用于查询、人工接管或显式恢复原有任务，不自动启动新流程；新任务请新建会话并选择工作流。' :
      '当前模式使用用户在会话输入区选择的已有工作流。没有选中流程时，请引导用户先选择，不要自行建立任务图或另选流程。';
  }
}

export function mountSessionEntry(ctx, service) {
  ctx.on('agent/created', ({agent}) => {
    // Session restoration must not await a notification resolving the same Agent.
    service.retrySessionNotification?.(agent)?.catch(() => {});
  });
  ctx.tools.guard(exec => {
    if (exec.agent && service.sessionEntry.entry(String(exec.agent.id)) &&
        ['orchestrator_create', 'orchestrator_run', 'orchestrator_flow_start'].includes(exec.name)) {
      return '本会话使用已选工作流，首条消息由引擎自动启动。请查询当前流程状态，不要重复启动或另建任务图。';
    }
  });
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind === 'enter' && !payload.signal.aborted) await service.sessionEntry.accept({...payload, messages: decision.messages});
    return decision;
  });
  ctx.systemPrompt.section({name: 'workflow-session-entry', order: 86,
    text: ({scope}) => scope?.session ? service.sessionEntry.guidance(scope) : ''});
}
