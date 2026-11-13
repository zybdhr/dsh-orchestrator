import {createHash} from 'node:crypto';
import {assert, normalizeModel} from './schema.js';
import {EFFORTS, findModelByAlias, defaultModelEntry} from '../native-models.js';

export const CAPABILITIES = Object.freeze({
  dsh: {model: true, scopedTools: true, nativeTools: false, mcp: false, sessions: true, resume: true, cancel: true, terminal: false, structuredOutput: true,
    toolsLabel: 'DSH 注册表动态工具，可勾选与作用域限制'},
  codex: {model: true, scopedTools: false, nativeTools: true, mcp: true, sessions: true, resume: true, cancel: true, terminal: true, structuredOutput: true,
    toolsLabel: 'Codex CLI 原生工具与沙箱；不转接 DSH 工具'},
  'claude-code': {model: true, scopedTools: false, nativeTools: true, mcp: true, sessions: true, resume: true, cancel: true, terminal: true, structuredOutput: true,
    toolsLabel: 'Claude Code 原生工具；仅开放已核实的读写权限与测试授权'},
});

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * 执行方式解析：配置显式值 > 按后端默认。
 * CLI 后端默认走原生协议（结构化结果 + 工具证据），只有显式选择“可见终端”才走 PTY；
 * 显式“可见终端”但宿主未装配终端时直接失败，不静默降级。
 */
export const EXECUTION_MODES = Object.freeze(['protocol', 'terminal']);
export function resolveExecutionMode({node, item, config, target}) {
  const explicit = node?.executionMode || config?.executionMode || '';
  const mode = explicit || 'protocol';
  if (!EXECUTION_MODES.includes(mode)) throw new Error(`未知的执行方式：${mode}`);
  // 工作项自身锁定过执行方式时以工作项为准，避免续轮改变会话形态。
  const itemMode = item?.executionMode;
  if (itemMode && itemMode !== mode) throw new Error(`工作项执行方式 ${itemMode} 与当前配置 ${mode} 不一致，不能续用原会话`);
  return mode;
}
export function assertExecutionEnvironment({mode, backend, hasTerminals}) {
  if (mode === 'terminal') {
    if (backend === 'dsh') throw new Error('DSH 原生 Agent 不支持可见终端，请选择协议执行方式');
    if (!hasTerminals) throw new Error('当前宿主未装配可见子代理终端，请改用协议执行方式');
  }
}

/** 统一执行入口：能力查询、目标模型解析、调用与资源释放；后端差异显式标记。 */
export class BackendHub {
  constructor({ctx, adapter, native, nativeCatalog, modelConfig}) {
    this.ctx = ctx;
    this.adapter = adapter;
    this.native = native;
    this.readNativeCatalog = nativeCatalog;
    this.readModelConfig = modelConfig ?? (() => []);
    this.cache = {at: 0, value: null};
  }
  capabilities() {
    const cli = new Set(this.adapter.providers());
    return Object.entries(CAPABILITIES).map(([backend, caps]) => ({backend,
      available: backend === 'dsh' ? this.native.available : cli.has(backend), ...caps}));
  }
  async dshCatalog(force = false) {
    if (!this.native.available) return {available: false, default: null, groups: [], failures: [], message: '当前宿主未提供原生 Agent 工厂'};
    if (!force && this.cache.value && Date.now() - this.cache.at < 30000) return this.cache.value;
    try {
      const catalog = await this.readNativeCatalog();
      assert(catalog && Array.isArray(catalog.groups) && catalog.default, 'DSH 模型服务返回的目录无效');
      const value = {available: true, default: catalog.default, failures: catalog.failures ?? [],
        groups: catalog.groups.map(group => ({id: group.id, name: group.name, models: group.models.map(model => ({
          id: model.id, name: model.name, description: model.description ?? '',
          efforts: (model.reasoning?.efforts ?? []).map(effort => ({id: effort.id, name: effort.name})),
          defaultEffort: model.reasoning?.defaultEffort ?? ''}))}))};
      this.cache = {at: Date.now(), value};
      return value;
    } catch (error) {
      return {available: false, default: null, groups: [], failures: [], message: error.message};
    }
  }
  async resolve(selector, identityModel, {stageOverride} = {}) {
    const base = selector?.backend ? selector : identityModel;
    const chosen = stageOverride && stageOverride.backend ? normalizeModel(stageOverride) : normalizeModel(base);
    if (chosen.backend === 'dsh') {
      const catalog = await this.dshCatalog();
      assert(catalog.available, `DSH 模型服务不可用：${catalog.message ?? '无可用目录'}`);
      const all = catalog.groups.flatMap(group => group.models.map(model => ({...model, provider: group.id})));
      let target;
      if (chosen.provider && chosen.model) target = all.find(item => item.provider === chosen.provider && item.id === chosen.model);
      else if (chosen.provider) target = all.find(item => item.provider === chosen.provider);
      else if (chosen.model) target = all.find(item => item.id === chosen.model);
      if (!chosen.provider && !chosen.model) target = all.find(item => item.provider === catalog.default.provider && item.id === catalog.default.model);
      assert(target, `DSH 模型不可用或未在模型服务中注册：${chosen.provider || '*'} / ${chosen.model || '*'}`);
      const effort = chosen.reasoningEffort || target.defaultEffort || catalog.default.reasoningEffort || '';
      if (effort) assert(target.efforts.some(item => item.id === effort), `模型 ${target.id} 不支持推理强度 ${effort}`);
      return {backend: 'dsh', provider: target.provider, model: target.id, reasoningEffort: effort,
        display: `${target.provider} / ${target.name}`};
    }
    const models = this.readModelConfig();
    let entry;
    if (chosen.model) {
      const named = chosen.alias ? findModelByAlias(models, chosen.alias) : undefined;
      entry = named?.provider === chosen.backend && named.model === chosen.model ? named
        : models.find(item => item.provider === chosen.backend && item.model === chosen.model);
    } else if (chosen.alias) {
      entry = findModelByAlias(models, chosen.alias);
      assert(entry, `CLI 模型别名不存在：${chosen.alias}`);
      assert(entry.provider === chosen.backend, `模型别名 ${chosen.alias} 属于 ${entry.provider}，与 ${chosen.backend} 不匹配`);
    } else {
      entry = defaultModelEntry(models, chosen.backend);
    }
    const model = chosen.model || entry?.model || '';
    const effort = chosen.reasoningEffort || entry?.reasoningEffort || '';
    if (effort) assert(EFFORTS[chosen.backend]?.includes(effort), `${chosen.backend} 不支持推理强度 ${effort}`);
    return {backend: chosen.backend, provider: chosen.backend, model, reasoningEffort: effort, alias: entry?.alias ?? '',
      display: `${chosen.backend}${entry?.alias ? ` / ${entry.alias}` : ''}${model ? ` / ${model}` : ' / 原生默认'}`};
  }
  binding({target, identity, tools, access, scope}) {
    return hash({backend: target.backend, provider: target.provider, model: target.model, effort: target.reasoningEffort,
      identity: identity.id, revision: identity.updatedAt, prompt: identity.prompt, responsibility: identity.responsibility,
      preset: identity.preset ?? '', tools, access, ...(scope ? {scope} : {})});
  }
  async invoke({target, identity, tools, access, scope, prompt, cwd, signal, binding, previousSession, parent, onStart, onEvent, terminalInfo, onAttention, onPermissionWait, executionMode}) {
    const mode = executionMode || 'protocol';
    assertExecutionEnvironment({mode, backend: target.backend, hasTerminals: Boolean(this.adapter.terminals)});
    if (target.backend === 'dsh') {
      const result = await this.native.call({prompt, identity, target, tools, access, cwd, parent, previousSession,
        binding, signal, onStart, onEvent});
      // 原生会话由 DSH 自身持久化，不进入 CLI 的 binding/continuity 恢复路径。
      return {...result, executionMode: mode, toolCalls: result.toolCalls ?? [], usage: result.usage ?? undefined};
    }
    let session;
    const toolCalls = [];
    const continuity = {binding, previous: previousSession?.binding === binding && previousSession?.executionMode === mode
      ? previousSession : undefined, operation: 'task',
      onSession: value => {session = value; onEvent?.({type: 'session', session: value});},
      onEvent: event => {if (event.type === 'tool' && event.tool && toolCalls.length < 100) toolCalls.push(event.tool); onEvent?.({type: 'native', event});}};
    const result = await this.adapter.execute({provider: target.backend, parent, cwd, prompt, signal,
      label: `${identity.name} · ${target.display}`, modelOptions: {model: target.model, reasoningEffort: target.reasoningEffort},
      access, scope: access === 'write' ? scope : undefined, verification: target.backend === 'claude-code' ? identity.tools.claude.verification : [],
      continuity, executionMode: mode, terminalInfo, onAttention, onPermissionWait,
      onTerminal: terminal => onEvent?.({type: 'terminal', terminal}),
      onStarted: id => onStart?.({sessionId: String(id)})});
    const recorded = session ? {...session, executionMode: mode} : undefined;
    if (signal.aborted) return {...result, session: recorded, interrupted: true, toolCalls: [], binding, executionMode: mode};
    return {...result, session: recorded, interrupted: false, toolCalls, binding, usage: undefined, executionMode: mode};
  }
}
