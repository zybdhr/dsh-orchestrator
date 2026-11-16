import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {assert, validateWorkflow} from './schema.js';
import {normalizeSessionTools} from './session-preset.js';

const settled = run => Boolean(run && ['completed', 'failed', 'cancelled'].includes(run.status));

/** 会话保存已选流程与当前运行，支持完成后的后续派发。 */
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
    const found = this.service.store.runIds().map(id => this.service.store.readRun(id))
      .find(run => run.entryKey === entry.key && run.owner === entry.owner);
    return found ?? (entry.previousRunId ? this.service.store.readRun(entry.previousRunId) : null);
  }
  state(owner) {
    const entry = this.entry(owner), run = this.runFor(entry);
    return {workflowId: entry?.workflowId || '', runId: run?.id || '', status: run?.status || '',
      error: entry?.error || '', notification: run?.sessionNotification?.state || '', locked: Boolean(run && !settled(run)) || this.pending.has(owner),
      workflows: this.service.workflows().map(flow => ({id: flow.id, name: flow.name, status: flow.status}))};
  }
  async select(owner, workflowId) {
    const agent = await this.agent(owner);
    const previous = this.entry(owner), run = this.runFor(previous);
    assert(!this.pending.has(owner) && (!run || settled(run)), '本会话已启动流程，请先完成或取消当前运行');
    assert(agent.status !== 'running', '请等待当前会话停止后再选择流程');
    const workflow = this.service.findWorkflow(workflowId);
    assert(workflow, '工作流不存在，请刷新后重新选择');
    validateWorkflow(workflow, this.service.identities());
    this.write({owner, workflowId, key: `${owner}:${randomUUID()}`, initialMessageIds: previous?.initialMessageIds ?? [], error: ''});
    return this.state(owner);
  }
  async start({messageIds = [], ...options}) {
    const {owner, workflowId, signal} = options;
    const entry = this.entry(owner);
    if (!entry) return this.service.start(options);
    assert(!this.pending.has(owner), '本会话的流程正在启动');
    const previous = this.runFor(entry);
    assert(!previous || settled(previous), '当前工作流尚未结束，请查询、继续或取消当前运行');
    assert(workflowId === entry.workflowId, '请使用会话已选工作流，或先在输入区重新选择');
    assert(!signal?.aborted, '启动已取消');
    const selection = {...entry, key: `${owner}:${randomUUID()}`, runId: undefined,
      previousRunId: previous?.id,
      initialMessageIds: [...new Set([...(entry.initialMessageIds ?? []), ...messageIds])], error: ''};
    this.pending.add(owner);
    try {
      this.write(selection);
      const run = await this.service.start({...options, entryKey: selection.key});
      this.write({...selection, runId: run.id});
      return run;
    } catch (error) {
      const created = this.service.store.runIds().some(id => {
        const run = this.service.store.readRun(id);
        return run.entryKey === selection.key && run.owner === owner;
      });
      this.write({...(created ? selection : entry), error: error.message});
      throw error;
    } finally {this.pending.delete(owner);}
  }
  async accept({agent, messages, signal, sessionTools = 'monitor'}) {
    if (agent.session.header.origin === 'subagent' || !messages.length) return;
    const owner = String(agent.id), entry = this.entry(owner), run = this.runFor(entry);
    const userMessages = messages.filter(message => message.role === 'user' && message.source?.kind === 'user'
      && !(message.id && (entry?.initialMessageIds ?? []).includes(String(message.id)))
      && !(!message.id && this.forwardedWithoutId.has(message)));
    if (!userMessages.length) return;
    if (run) {
      if (!['running', 'paused', 'blocked'].includes(run.status)) return;
      const questions = (run.messages ?? []).filter(item => item.status === 'waiting_for_user');
      let question = questions.length === 1 ? questions[0] : null;
      for (const message of userMessages) {
        const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
        if (!text) continue;
        await this.service.postMessage({id: run.id, owner, text, sourceId: message.id ? String(message.id) : '',
          ...(question ? {replyTo: question.id, nodeId: question.nodeId, itemId: question.itemId, resume: true} : {})});
        if (!message.id) this.forwardedWithoutId.add(message);
        question = null;
      }
      return;
    }
    if (normalizeSessionTools(sessionTools) !== 'monitor') return;
    // 更新前已经有任务的会话继续用于查询和恢复，不把后续消息当新任务。
    if (!entry && this.hasExistingRun(owner)) return;
    assert(entry, '请先在输入框旁选择一个已有工作流，再发送任务目标');
    assert(!this.pending.has(owner), '本会话的流程正在启动');
    const goal = userMessages
      .flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n').trim();
    assert(goal, '请输入本次任务的文字目标');
    assert(!signal.aborted, '启动已取消');
    await this.start({owner, workflowId: entry.workflowId, goal,
      cwd: agent.session.header.cwd, parentAgent: agent, signal,
      messageIds: userMessages.map(message => message.id).filter(Boolean).map(String)});
    for (const message of userMessages) if (!message.id) this.forwardedWithoutId.add(message);
  }
  guidance(agent, {sessionTools = 'monitor'} = {}) {
    const entry = this.entry(String(agent.id)), run = this.runFor(entry);
    const mode = normalizeSessionTools(sessionTools);
    const dispatch = mode === 'monitor' ? '' : `当前会话允许${mode === 'full' ? '文件修改和命令执行' : '文件修改'}。先判断任务规模和实际可用工具。步骤清楚、范围明确的简单任务可直接处理并检查结果${mode === 'full' ? '，例如启动服务、查看进程、读取日志和检查 HTTP 响应' : '，例如读取文件或进行局部文字修改'}。需要跨多个环节协作、独立审核或用户明确要求流程时，调用 orchestrator_flow_start 或 orchestrator_flow_run 派发工作流。`;
    if (dispatch && (!run || settled(run))) return `${dispatch}${entry ? `已选工作流 ID 为 ${entry.workflowId}，需要派发时使用该流程。` : '需要派发时先请用户在输入区选择工作流。'}${run ? `上一次运行 ${run.id} 已结束，状态为 ${run.status}。查询历史结果使用 orchestrator_flow_status。` : ''}自动结果通知用于汇报对应运行。`;
    if (settled(run)) return `当前工作流运行 ${run.id} 已结束，状态为 ${run.status}。会话已选工作流 ID 为 ${entry.workflowId}。用户提出新任务或确认执行先前建议时，根据对话整理本轮完整目标，调用 orchestrator_flow_start 或 orchestrator_flow_run，使用已选 workflow_id、当前项目目录和本轮目标启动新的运行。同一会话可以连续执行多轮，先前结果保存在历史记录中。用户查询结果时使用 orchestrator_flow_status。自动结果通知只需汇报对应运行。`;
    return run ? `当前工作流运行 ID 为 ${run.id}，状态为 ${run.status}。使用 orchestrator_flow_status 查询。运行期间的后续消息用于补充指示和确认。运行等待用户确认时展示实际成果，并引导用户在会话下方确认。若只有一个 Agent 正在等待用户答复，该消息作为答复。消息在调用轮次交接时送达。如有多个待答问题，请引导用户在运行详情中选择对应问题。` :
      !entry && this.hasExistingRun(String(agent.id)) ? '本会话已有历史编排运行。后续消息用于查询或显式恢复原有任务，不自动启动新流程；新任务请新建会话并选择工作流。' :
      '当前模式使用用户在会话输入区选择的已有工作流。没有选中流程时，请引导用户先选择，不要自行建立任务图或另选流程。';
  }
}

export function mountSessionEntry(ctx, service, {sessionTools = 'monitor'} = {}) {
  const mode = normalizeSessionTools(sessionTools);
  ctx.on('agent/created', ({agent}) => {
    // Session restoration must not await a notification resolving the same Agent.
    service.retrySessionNotification?.(agent)?.catch(() => {});
  });
  ctx.tools.guard(exec => {
    if (!exec.agent) return;
    const owner = String(exec.agent.id), entry = service.sessionEntry.entry(owner);
    if (!entry) return;
    if (['orchestrator_create', 'orchestrator_run'].includes(exec.name)) return '本会话使用已选工作流。后续任务请调用 orchestrator_flow_start 或 orchestrator_flow_run，传入已选 workflow_id 与本轮完整目标。';
    if (['orchestrator_flow_start', 'orchestrator_flow_run'].includes(exec.name)) {
      const run = service.sessionEntry.runFor(entry);
      if (service.sessionEntry.pending.has(owner) || run && !settled(run)) return '当前工作流正在启动或尚未结束，请查询当前流程状态，不要重复启动。';
    }
  });
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind === 'enter' && !payload.signal.aborted) await service.sessionEntry.accept({...payload, messages: decision.messages, sessionTools: mode});
    return decision;
  });
  ctx.systemPrompt.section({name: 'workflow-session-entry', order: 86,
    text: ({scope}) => scope?.session ? service.sessionEntry.guidance(scope, {sessionTools: mode}) : ''});
}
