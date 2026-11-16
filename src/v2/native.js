import {randomUUID} from 'node:crypto';
import {assert, bounded, identityPrompt} from './schema.js';
import {DSH_WRITE_TOOLS, dshAllowedTools, toolEvidence} from '../tool-evidence.js';

/**
 * 去掉提示词开头的身份提示词段。
 * 原生后端的身份提示词已作为独立 system prompt 段挂载，用户消息里再带一次就是重复注入；
 * 这里只保留流程内容（环节、目标、分工、上游数据）。
 * @param prompt 编排器组装好的完整提示词。
 * @returns 不含身份段的提示词；没有该段时原样返回。
 */
export function stripIdentitySection(prompt) {
  const text = String(prompt ?? '');
  const start = text.search(/^# 身份(?:提示词|职责)\s*$/m);
  if (start < 0) return text;
  const stage = text.indexOf('\n# 环节要求', start + 1);
  const next = stage >= 0 ? stage : text.indexOf('\n# ', start + 1);
  return next < 0 ? '' : text.slice(next + 1).replace(/^\n+/, '');
}

/**
 * DSH 原生 Agent 适配：直接复用 Agent 工厂的创建、作用域配置、模型调用、
 * 会话持久化与恢复。工具范围在 setup 阶段用 restrict + guard 固定。
 */
function service(ctx, name) {
  try {
    const value = ctx?.get?.(name);
    if (value) return value;
  } catch { /* 服务未装配或当前作用域未注入。 */ }
  try {
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

export class NativeAgentDriver {
  constructor(ctx) {
    this.ctx = ctx;
    // 按预设 id 分别缓存采样到的工具；空字符串键表示“宿主默认预设”。
    this.learned = new Map();
    this.sampledAt = new Map();
    this.sampling = new Map();
  }
  get available() {
    const agents = service(this.ctx, 'agents');
    return Boolean(agents && typeof agents.create === 'function');
  }
  presets() {
    const value = service(this.ctx, 'agentPresets');
    return value && typeof value.resolve === 'function' ? value : undefined;
  }
  /** 宿主声明的预设清单；用于身份表单的下拉和启动前校验。 */
  async presetList() {
    const presets = this.presets();
    if (!presets || typeof presets.list !== 'function') return [];
    try {
      const rows = await presets.list();
      // list() 只给出声明，默认预设由当前选择的 defaultId 决定。
      const defaultId = typeof presets.defaultId === 'string' ? presets.defaultId : '';
      return (Array.isArray(rows) ? rows : []).filter(row => typeof row?.id === 'string' && row.id)
        .map(row => ({id: row.id, name: bounded(row.name ?? row.id, 200), description: bounded(row.description ?? '', 400),
          broken: row.broken !== undefined && row.broken !== null, isDefault: row.id === defaultId}));
    } catch {
      return [];
    }
  }
  /** 父会话当前预设：与 DSH 自带子代理一致，默认让子 Agent 沿用父会话作用域。 */
  composed(parent) {
    try {
      const ctx = parent?.ctx;
      const id = ctx?.get?.('agentPresets')?.composedPreset?.(ctx);
      return typeof id === 'string' ? id : '';
    } catch {
      return '';
    }
  }
  /**
   * 解析身份应挂载的预设。
   * 显式填写预设时按 id 解析，不存在或无法挂载就明确报错，不静默退化成“只有全局工具”；
   * 留空表示继承父会话当前预设，父会话不可用（如设计期采样）时回退宿主默认预设。
   */
  async presetFor(requested, parent) {
    const presets = this.presets();
    if (!presets) return '';
    const wanted = typeof requested === 'string' ? requested.trim() : '';
    if (wanted) {
      let resolved;
      try {
        resolved = await presets.resolve(wanted);
      } catch {
        throw new Error(`DSH 预设不存在：${wanted}`);
      }
      if (resolved?.broken !== undefined && resolved?.broken !== null) throw new Error(`DSH 预设 ${wanted} 无法挂载：${bounded(resolved.broken, 200)}`);
      return typeof resolved?.id === 'string' ? resolved.id : wanted;
    }
    const inherited = this.composed(parent);
    if (inherited) return inherited;
    try {
      const resolved = await presets.resolve(undefined);
      return typeof resolved?.id === 'string' ? resolved.id : '';
    } catch {
      return '';
    }
  }
  remember(preset, items) {
    const key = String(preset ?? '');
    const target = this.learned.get(key) ?? new Map();
    for (const item of items ?? []) {
      if (typeof item?.name !== 'string') continue;
      target.set(item.name, bounded(item.description ?? '', 1000));
    }
    this.learned.set(key, target);
    this.sampledAt.set(key, Date.now());
  }
  hasSample(preset = '') {
    return (this.learned.get(String(preset ?? ''))?.size ?? 0) > 0;
  }
  /** 全局注册表 + 指定预设的采样工具；不传 preset 时合并全部已采样预设。 */
  schemas({preset} = {}) {
    const merged = new Map();
    try {
      const tools = service(this.ctx, 'tools');
      for (const item of tools?.schemas?.() ?? []) if (item?.name) merged.set(item.name, bounded(item.description ?? '', 1000));
    } catch { /* 注册表未装配时保留已有候选。 */ }
    const keys = preset === undefined ? [...this.learned.keys()] : [String(preset ?? '')];
    for (const key of keys) for (const [name, description] of this.learned.get(key) ?? []) merged.set(name, description);
    return [...merged].map(([name, description]) => ({name, description})).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * 用一次不发送消息的 Agent 采样指定预设作用域内的工具。
   * 新工具只进入候选清单，已有身份的授权不会被自动扩展。
   */
  async sample({preset = '', force = false} = {}) {
    if (!this.available) return;
    const key = String(preset ?? '');
    // 成功或失败都记时间：失败时同样等一个窗口再试，避免每次调用都创建临时 Agent。
    if (!force && Date.now() - (this.sampledAt.get(key) ?? 0) < 60000) return;
    const running = this.sampling.get(key);
    if (running) return running;
    const task = (async () => {
      const agents = service(this.ctx, 'agents');
      const presets = this.presets();
      const presetId = await this.presetFor(key, undefined);
      let handle;
      try {
        handle = await agents.create({sessionId: randomUUID(), agentOptions: {},
          meta: {cwd: process.cwd(), origin: 'subagent', delegationDepth: 1, ...(presetId ? {agentPreset: presetId} : {})},
          setup: async (agentCtx, agent) => {
            if (presetId && presets?.mount) await presets.mount(agentCtx, presetId);
            this.remember(key, agentCtx.tools?.schemas?.(agent) ?? agentCtx.tools?.schemas?.() ?? []);
          }});
      } finally {
        if (handle) try { await handle.dispose(); } catch { /* 已释放不影响候选清单。 */ }
      }
    })();
    this.sampling.set(key, task);
    try { await task; } catch { this.sampledAt.set(key, Date.now()); /* 采样失败时保留已有候选并等待重试窗口。 */ }
    finally { this.sampling.delete(key); }
  }
  async call({prompt, identity, target, tools, toolPolicy, access = 'read', cwd, parent, previousSession, binding, signal, onStart, onEvent}) {
    assert(this.available, '当前 DSH 未提供原生 Agent 工厂');
    assert(cwd && cwd.startsWith('/'), '原生 Agent 需要绝对项目路径');
    const agentOptions = {};
    if (target.provider) agentOptions.provider = target.provider;
    if (target.model) agentOptions.model = target.model;
    if (target.reasoningEffort) agentOptions.reasoningEffort = target.reasoningEffort;
    // 只读工作项强制剔除写文件工具；身份挂了 write/edit 也不能绕过。
    const allowed = new Set(toolPolicy === 'none' ? [] : dshAllowedTools(tools, access));
    const presets = this.presets();
    // 身份未指定预设时沿用父会话当前预设，避免主会话有 read/write 而子 Agent 只有宿主默认预设的工具。
    const presetId = await this.presetFor(identity?.preset, parent);
    let observing = true, streamedText = false;
    const pendingTools = new Map();
    const publish = event => {if (observing && !signal?.aborted) onEvent?.({type: 'native', event});};
    const setup = async (agentCtx, agent) => {
      if (onEvent && typeof agentCtx.on === 'function') {
        agentCtx.on('agent/assistant-stream', payload => {
          if (payload.agent !== agent) return;
          const frame = payload.frame;
          if (frame?.type === 'start') streamedText = false;
          const chunk = frame?.chunk;
          if (chunk?.type === 'text-delta') {streamedText = true; publish({type: 'text', text: chunk.text});}
          else if (chunk?.type === 'reasoning-delta') publish({type: 'activity', phase: 'thinking'});
          else if (chunk?.type === 'tool-call-delta') publish({type: 'activity', phase: 'tool-input'});
        });
        agentCtx.on('session/event', (session, event) => {
          if (session !== agent.session) return;
          const data = event.data ?? {};
          if (event.type === 'tool/call') {
            const tool = toolEvidence(data.name, data.arguments);
            if (tool) {pendingTools.set(data.callId, tool); publish({type: 'tool-start', id: data.callId, name: tool.name});}
          } else if (event.type === 'tool/result') {
            const id = data.message?.toolCallId, tool = pendingTools.get(id);
            if (tool) {
              pendingTools.delete(id);
              publish({type: 'tool-finish', id, name: tool.name, success: !data.message.isError});
              if (!data.message.isError) publish({type: 'tool', tool});
            }
          } else if (event.type === 'assistant/message' && !streamedText) {
            const text = (data.message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
            if (text) publish({type: 'text', text});
          }
        });
      }
      // 预设决定 Agent 能看到的工具与提示词段落；不挂载时只有全局工具。
      if (presetId && presets?.mount) await presets.mount(agentCtx, presetId);
      const visible = agentCtx.tools?.schemas?.(agent) ?? agentCtx.tools?.schemas?.() ?? [];
      this.remember(visible);
      // 身份提示词作为独立 system prompt 段挂载；因此下面的用户消息只保留流程内容，
      // 不再重复身份设定（见 stripIdentitySection）。
      if (identityPrompt(identity)) agentCtx.systemPrompt.section({name: 'dsho-identity', order: 60, text: identityPrompt(identity)});
      const deny = visible.map(item => item.name).filter(name => !allowed.has(name));
      if (deny.length) agentCtx.tools.restrict({deny});
      agentCtx.tools.guard(({name}) => allowed.has(name) ? undefined
        : access !== 'write' && DSH_WRITE_TOOLS.includes(String(name).toLowerCase())
          ? `只读工作项不能使用该写文件工具：${name}`
          : `工具 ${name} 不在当前身份授权范围内`);
    };
    const agents = service(this.ctx, 'agents');
    const base = {parentAgent: parent, agentOptions, setup, ...(signal ? {signal} : {})};
    let handle;
    if (previousSession?.id) {
      handle = await agents.resume({...base, resumeSessionId: previousSession.id});
    } else {
      const sessionId = randomUUID();
      handle = await agents.create({...base, sessionId,
        meta: {cwd, origin: 'subagent', delegationDepth: 1, ...(presetId ? {agentPreset: presetId} : {})}});
    }
    const agent = handle.agent;
    const sessionId = agent.session.id;
    onStart?.({sessionId, provider: agentOptions.provider ?? agent.options.provider, model: agentOptions.model ?? agent.options.model, preset: presetId});
    const before = agent.session.snapshotEvents();
    const startSeq = before.length ? before[before.length - 1].seq + 1 : 0;
    let interrupted = false;
    const cancel = () => {
      interrupted = true;
      try {agent.cancel({kind: 'user'}, {keepInbox: false});} catch { /* 已结束时无需取消。 */ }
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, {once: true});
    let result;
    try {
      try {
        assert(!signal?.aborted, '运行已取消');
        // 身份提示词已挂在 system prompt 段上，用户消息只发流程内容。
        const flowPrompt = identityPrompt(identity) ? stripIdentitySection(prompt) : prompt;
        agent.send({id: randomUUID(), role: 'user', content: [{type: 'text', text: flowPrompt}], source: {kind: 'user'}}, 'next-turn', true);
        await agent.whenIdle();
      } catch (error) {
        if (!interrupted) throw error;
      }
      result = readAssistant(agent.session.snapshotEvents(startSeq));
    } finally {
      observing = false;
      signal?.removeEventListener('abort', cancel);
      try {await handle.dispose();}
      catch (cause) {throw Object.assign(new Error('原生 Agent 资源未能释放，已停止继续调度', {cause}), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});}
    }
    return {text: result.text, sessionId, binding, interrupted: interrupted || signal?.aborted === true,
      toolCalls: result.toolCalls, usage: result.usage, stopReason: result.stopReason};
  }
}

function readAssistant(events) {
  let text = '', toolCalls = [], usage, stopReason = 'stop';
  for (const event of events) {
    const data = event?.data ?? {};
    const message = data.message ?? event?.message;
    if (message?.role === 'assistant' && Array.isArray(message.content)) {
      const assistant = message.content.filter(block => block?.type === 'text').map(block => block.text).join('\n').trim();
      if (assistant) text = assistant;
      for (const block of message.content) if (block?.type === 'tool-call') {
        // 原生事件里的 tool-call 表示 Agent 已发起调用；补上统一证据标记参与浏览器验收。
        const evidence = toolEvidence(block.name, block.arguments);
        if (evidence) toolCalls.push({...evidence, confirmed: true});
      }
      if (data.usage) usage = data.usage;
    }
    if (data.interrupted === true) stopReason = 'interrupted';
    if (event?.type === 'turn/end') {
      const reason = data.reason;
      if (reason?.kind === 'aborted') stopReason = 'interrupted';
      else if (reason?.kind === 'error') stopReason = 'error';
      else if (reason?.kind === 'blocked') stopReason = 'blocked';
      else if (reason?.kind === 'completed') stopReason = 'stop';
    }
  }
  return {text, toolCalls: toolCalls.slice(-100), usage, stopReason};
}

/** 最小链路探针：创建、发一轮、读取输出、释放；用于真实 DSH 能力核验。 */
export async function probeNative(ctx, {provider = '', model = '', cwd = '/'} = {}) {
  const driver = new NativeAgentDriver(ctx);
  assert(driver.available, '当前 DSH 未提供原生 Agent 工厂');
  const started = Date.now();
  const result = await driver.call({
    prompt: '请只回复两个字母：OK', identity: {prompt: 'You are a capability probe.'},
    target: {provider, model}, tools: [], cwd: cwd || '/', signal: undefined,
  });
  return {ok: result.text.trim().length > 0, text: bounded(result.text, 200), sessionId: result.sessionId,
    durationMs: Date.now() - started, tools: driver.schemas().length};
}
