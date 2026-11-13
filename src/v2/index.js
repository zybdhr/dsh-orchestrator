import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {join, isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {V2Store, STORE_VERSION, LIMITS} from './store.js';
import {assert, bounded, clone, collaborationWorkflow, compileWorkflow, defaultWorkflow, dynamicWorkflow, fullstackWorkflow, fullstackIdentities, legacyIdentities, now, normalizeIdentity,
  normalizeModel, normalizeTools, parseStructured, validateWorkflow, workflowNodeShortTitle} from './schema.js';
import {NativeAgentDriver, probeNative} from './native.js';
import {BackendHub, assertExecutionEnvironment, resolveExecutionMode} from './backends.js';
import {RunEngine} from './runner.js';
import {buildDraftPrompt} from './prompts.js';
import {stringList} from './quality.js';
import {SessionWorkflowEntry} from './session-entry.js';
import {canRetryTerminalBootstrap} from './terminal-control.js';
import {requirementsRecheckNode, canReviseStage} from './requirements-review.js';
import {recoverAuthorizationTimeout} from './permission-timeout-recovery.js';
import {queueSessionNotification} from './session-notifications.js';
import {normalizeSessionTools} from './session-preset.js';

const RUN_LIMIT = 40;
const CALL_LIMIT = 2000;
const EVENT_LIMIT = 500;
const MESSAGE_LIMIT = 200;
const MESSAGE_TEXT_LIMIT = 16000;

/** 统一编排服务：身份、工作流、模型/工具能力、版本化运行和旧配置兼容。 */
export class OrchestratorV2 {
  constructor({root, ctx, adapter, v1}) {
    this.ctx = ctx;
    this.adapter = adapter;
    this.v1 = v1;
    this.root = root;
    this.store = new V2Store(root);
    this.sessionEntry = new SessionWorkflowEntry(this);
    this.native = new NativeAgentDriver(ctx);
    this.hub = new BackendHub({ctx, adapter, native: this.native,
      nativeCatalog: () => this.nativeCatalog(), modelConfig: () => this.v1.config.models});
    this.active = null;
    this.configPath = join(root, 'config-v2.json');
    this.metaPath = join(root, 'v2-meta.json');
    this.config = this.loadConfig();
    this.engine = new RunEngine(this, {resolveExecutionMode: args => resolveExecutionMode({...args, hasTerminals: Boolean(adapter.terminals)})});
    this.seed();
    const templates = this.store.workflowsDoc();
    let addedShortTitles = false;
    for (const workflow of templates.items) {
      for (const node of workflow.nodes ?? []) {
        if (node.shortTitle) continue;
        node.shortTitle = workflowNodeShortTitle(node);
        addedShortTitles = true;
      }
    }
    if (addedShortTitles) this.store.atomic(this.store.workflowsPath, templates);
    this.recover();
  }

  loadConfig() {
    const stored = existsSync(this.configPath) ? JSON.parse(readFileSync(this.configPath, 'utf8')) : {};
    // executionMode 留空表示按后端默认：CLI 走原生协议，避免共享构建默认进入 PTY 依赖环境。
    const config = {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 60, taskTimeoutMs: 600000,
      // 卡死判定：调用持续这么久没有任何进展就中断并重试一次（0 表示关闭）。
      stallTimeoutMs: 300000, executionMode: '', ...stored};
    if (!existsSync(this.configPath)) {config.maxConcurrency = Math.min(2, this.v1.config.maxConcurrency);
      config.maxExecutions = Math.max(2, this.v1.config.maxExecutions); config.taskTimeoutMs = this.v1.config.taskTimeoutMs;
      config.executionMode = this.v1.config.executionMode;}
    return this.validateConfig(config);
  }

  validateConfig(config) {
    const maxConcurrency = Number(config.maxConcurrency), identityConcurrency = Number(config.identityConcurrency);
    const maxExecutions = Number(config.maxExecutions), taskTimeoutMs = Number(config.taskTimeoutMs);
    assert(Number.isInteger(maxConcurrency) && maxConcurrency >= 1 && maxConcurrency <= 8, '全局并发必须为 1–8');
    assert(Number.isInteger(identityConcurrency) && identityConcurrency >= 1 && identityConcurrency <= 4, '身份并发必须为 1–4');
    assert(Number.isInteger(maxExecutions) && maxExecutions >= 2 && maxExecutions <= 200, '执行次数上限必须为 2–200');
    assert(Number.isInteger(taskTimeoutMs) && taskTimeoutMs >= 1000 && taskTimeoutMs <= 3600000, '单次超时必须为 1 秒–1 小时');
    assert(['terminal', 'protocol', ''].includes(config.executionMode ?? ''), '执行方式必须是 terminal、protocol 或留空按后端默认');
    const stallTimeoutMs = config.stallTimeoutMs === undefined || config.stallTimeoutMs === null || config.stallTimeoutMs === ''
      ? 300000 : Number(config.stallTimeoutMs);
    assert(Number.isInteger(stallTimeoutMs) && stallTimeoutMs >= 0 && stallTimeoutMs <= 3600000, '卡死判定必须为 0（关闭）或 1 秒–1 小时');
    const sessionTools = normalizeSessionTools(config.sessionTools);
    return {maxConcurrency, identityConcurrency, maxExecutions, taskTimeoutMs, stallTimeoutMs,
      executionMode: config.executionMode ?? '', sessionTools};
  }

  updateConfig(patch) {
    assert(patch && typeof patch === 'object' && Object.keys(patch).every(key =>
      ['maxConcurrency', 'identityConcurrency', 'maxExecutions', 'taskTimeoutMs', 'executionMode', 'sessionTools'].includes(key)), '配置包含未知字段');
    const next = this.validateConfig({...this.config, ...patch});
    this.store.atomic(this.configPath, next);
    this.config = next;
    return clone(next);
  }

  /** 首次启用 v2 时把旧角色路由转换为身份和默认模板；只写新文件，不覆盖已有数据。 */
  seed() {
    if (existsSync(this.metaPath)) return;
    const identities = this.store.identitiesDoc().items;
    if (!identities.length) {
      const converted = legacyIdentities(this.v1.config);
      this.store.saveIdentities(converted);
    }
    if (!this.store.workflowsDoc().items.length) {
      this.store.saveWorkflows([defaultWorkflow(this.store.identitiesDoc().items)]);
    }
    this.store.atomic(this.metaPath, {version: STORE_VERSION, seededAt: now()});
  }

  recover() {
    for (const id of this.store.runIds()) {
      let run;
      try {run = this.store.readRun(id);} catch {continue;}
      let changed = false;
      const authorizationRecovery = recoverAuthorizationTimeout(run);
      if (authorizationRecovery.recovered) {
        changed = true;
        this.record(run, 'authorization-timeout-recovered', authorizationRecovery.reason, {
          nodeId: authorizationRecovery.nodeId, itemId: authorizationRecovery.itemId,
          callId: authorizationRecovery.callId, loopId: authorizationRecovery.loopId,
        });
      }
      if (run.status === 'running') {run.status = 'paused'; changed = true;}
      for (const call of run.calls ?? []) if (call.status === 'running') {call.status = 'interrupted'; call.error = '宿主重启，调用已中断'; call.endedAt = now(); changed = true;}
      for (const nodeRun of Object.values(run.nodes ?? {})) {
        if (nodeRun.state === 'running') {nodeRun.state = 'interrupted'; changed = true;}
        for (const item of nodeRun.items ?? []) if (item.state === 'running') {item.state = 'interrupted'; changed = true;}
        for (const item of nodeRun.items ?? []) {
          if (item.state !== 'interrupted' || !item.session?.id || item.session.started === true) continue;
          const call = run.calls?.findLast(value => value.itemId === item.id && value.sessionId === item.session.id && value.terminalId);
          const terminalRoot = this.adapter?.terminals?.root;
          if (!terminalRoot || !/^[a-f0-9-]{36}$/.test(call?.terminalId ?? '')) continue;
          try {
            const directory = join(terminalRoot, call.terminalId);
            const identity = JSON.parse(readFileSync(join(directory, 'identity.json'), 'utf8'));
            const started = JSON.parse(readFileSync(join(directory, 'started.json'), 'utf8'));
            if (identity.sessionId !== item.session.id || started.sessionId !== item.session.id || started.type !== 'started' || !started.jobId) continue;
            item.session.started = true;
            changed = true;
          } catch {}
        }
        if (nodeRun.inRound) {changed = true;}
      }
      if (changed) {run.status = run.status === 'running' ? 'paused' : run.status; this.record(run, 'recovered', '宿主重启；中断工作项需要显式确认后恢复');}
    }
  }

  identities() {return this.store.identitiesDoc().items;}
  workflows() {return this.store.workflowsDoc().items;}
  findWorkflow(id) {return this.workflows().find(item => item.id === id);}

  saveIdentity(input, {replaceRefs = false} = {}) {
    const items = this.identities();
    const previous = input?.id ? items.find(item => item.id === input.id) : undefined;
    const identity = normalizeIdentity(input, previous);
    const index = items.findIndex(item => item.id === identity.id);
    if (index >= 0) items[index] = identity;
    else {
      assert(items.length < LIMITS.identities, '身份数量已达上限');
      items.push(identity);
    }
    this.store.saveIdentities(items);
    if (replaceRefs) {
      // 更新身份时流程引用的是 id，无需重写；保留参数用于显式兼容旧调用。
      this.store.saveWorkflows(this.workflows());
    }
    return identity;
  }

  copyIdentity(id) {
    const source = this.identities().find(item => item.id === id);
    assert(source, '身份不存在');
    const copy = normalizeIdentity({...clone(source), id: undefined, name: `${source.name} 副本`}, undefined);
    return this.saveIdentity(copy);
  }

  deleteIdentity(id, {replaceWith = ''} = {}) {
    const items = this.identities();
    const target = items.find(item => item.id === id);
    assert(target, '身份不存在');
    if (replaceWith) {
      const replacement = items.find(item => item.id === replaceWith);
      assert(replacement && replacement.id !== id, '替换身份无效');
      const workflows = this.workflows().map(workflow => replaceIdentityRefs(workflow, id, replaceWith));
      this.store.saveWorkflows(workflows);
    } else {
      const refs = this.workflowRefs(id);
      if (refs.length) {
        throw Object.assign(new Error(`身份被 ${refs.length} 个流程引用，请先替换引用或取消操作`), {code: 'DSHO_IDENTITY_REFERENCED', references: refs});
      }
    }
    this.store.saveIdentities(items.filter(item => item.id !== id));
    return {deleted: id, replacedWith: replaceWith || null};
  }

  workflowRefs(id, workflows = this.workflows()) {
    const refs = [];
    for (const workflow of workflows) {
      for (const node of workflow.nodes) {
        if (node.type === 'stage') {
          if (node.identities.some(binding => binding.identityId === id)) refs.push({workflowId: workflow.id, workflowName: workflow.name, nodeId: node.id, nodeTitle: node.title});
          if (node.coordinatorIdentityId === id) refs.push({workflowId: workflow.id, workflowName: workflow.name, nodeId: node.id, nodeTitle: node.title, role: '协调'});
          if (node.summaryIdentityId === id) refs.push({workflowId: workflow.id, workflowName: workflow.name, nodeId: node.id, nodeTitle: node.title, role: '汇总'});
        }
      }
    }
    return refs;
  }

  validateWorkflow(input) {return validateWorkflow(input, this.identities());}

  saveWorkflow(input, {draft = false} = {}) {
    const items = this.workflows();
    const existing = input?.id ? items.find(item => item.id === input.id) : undefined;
    const previousTitles = new Map(existing?.nodes.map(node => [node.id, node.title]));
    const nodes = Array.isArray(input?.nodes) ? input.nodes.map(node =>
      previousTitles.has(node?.id) && previousTitles.get(node.id) !== node.title ? {...node, shortTitle: undefined} : node) : input?.nodes;
    const workflow = validateWorkflow({...input, nodes, createdAt: existing?.createdAt}, this.identities(), {draft});
    if (draft) {
      try {validateWorkflow(workflow, this.identities()); workflow.status = 'ready'; workflow.validationErrors = [];}
      catch (error) {workflow.status = 'draft'; workflow.validationErrors = [error.message];}
    }
    const index = items.findIndex(item => item.id === workflow.id);
    if (index >= 0) items[index] = workflow;
    else {
      assert(items.length < LIMITS.workflows, '工作流数量已达上限');
      items.push(workflow);
    }
    this.store.saveWorkflows(items);
    return workflow;
  }

  deleteWorkflow(id) {
    const items = this.workflows();
    assert(items.some(item => item.id === id), '工作流不存在');
    this.store.saveWorkflows(items.filter(item => item.id !== id));
    return {deleted: id};
  }

  async nativeCatalog() {
    let service;
    try {service = this.ctx.get?.('sessionController');} catch { service = undefined; }
    assert(service?.modelCatalog, '当前 DSH 未装配模型服务');
    const catalog = await service.modelCatalog();
    return catalog;
  }

  async models(force = false) {
    const [dsh, cli] = await Promise.all([this.hub.dshCatalog(force), Promise.resolve(force
      ? this.v1.refreshModels?.() ?? this.v1.modelCatalog?.() ?? {}
      : this.v1.ensureModelCatalog?.() ?? this.v1.modelCatalog?.() ?? {})]);
    return {dsh, cli: {aliases: this.v1.modelAliases?.() ?? [], catalog: cli}, defaultAliases: this.v1.defaultAliases?.() ?? {}};
  }

  /** 宿主可选的 DSH Agent 预设：身份表单下拉与启动前校验共用。 */
  async presets() {return this.native.presetList();}

  /** 工具候选：全局注册表与指定预设作用域采样合并；新工具不会自动授予已有身份。 */
  async tools(query = '', preset = '') {
    const key = typeof preset === 'string' ? preset : '';
    try { await this.native.sample({preset: key}); } catch { /* 采样失败时按已有候选返回。 */ }
    const all = this.native.schemas({preset: key});
    const keyword = String(query).toLowerCase().slice(0, 100);
    const items = all.filter(item => !keyword || item.name.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword));
    return {items, total: all.length, preset: key};
  }

  capabilities() {return this.hub.capabilities();}

  /** 默认开发流程模板：独立审核与最多两轮返工；只返回草稿，不覆盖已有工作流。 */
  template(kind = 'default') {
    assert(['default', 'collaboration', 'dynamic', 'fullstack'].includes(kind), '未知流程模板');
    const identities = this.identities();
    return validateWorkflow(({collaboration: collaborationWorkflow, dynamic: dynamicWorkflow, fullstack: fullstackWorkflow}[kind] ?? defaultWorkflow)(identities), identities);
  }

  createTemplate(kind) {
    assert(kind === 'fullstack', '未知流程预设');
    const existing = this.identities();
    const missing = fullstackIdentities(existing).filter(identity => !existing.some(item => item.id === identity.id));
    if (missing.length) this.store.saveIdentities([...existing, ...missing]);
    return this.template(kind);
  }

  /** 真实 DSH 能力核验：创建、发送、读取、释放；结果明确标记是否实际跑通。 */
  async probe({provider = '', model = '', cwd = '/'} = {}) {
    // 未指定模型时沿模型服务的默认值显式传入，原生 Agent 需要具体模型才能组装提示词。
    const target = await this.hub.resolve({backend: 'dsh', provider, model}, {backend: 'dsh'});
    const result = await probeNative(this.ctx, {provider: target.provider, model: target.model, cwd});
    return {...result, target: {provider: target.provider, model: target.model,
      reasoningEffort: target.reasoningEffort, display: target.display}};
  }

  async preflightTools(run, entries, target, parentAgent) {
    if (target.backend === 'dsh') {
      const available = await this.presets();
      for (const {identity} of entries) {
        const explicit = typeof identity.preset === 'string' ? identity.preset : '';
        if (explicit && available.length) {
          const row = available.find(item => item.id === explicit);
          if (!row) throw new Error(`身份「${identity.name}」引用的 DSH 预设不存在：${explicit}`);
          if (row.broken) throw new Error(`身份「${identity.name}」的 DSH 预设 ${explicit} 无法挂载，请先在 DSH 设置中修复`);
        }
        // 留空表示继承父会话预设；能拿到父 Agent 时按实际继承到的预设校验，避免启动通过、运行期才被拒绝。
        const preset = explicit || (parentAgent ? this.native.composed(parentAgent) : '');
        if (preset && !this.native.hasSample(preset)) {
          try { await this.native.sample({preset}); } catch { /* 采样失败时退回全局候选。 */ }
        }
        const scope = preset && this.native.hasSample(preset) ? this.native.schemas({preset}) : this.native.schemas();
        const names = new Set(scope.map(item => item.name));
        const unknown = identity.tools.dsh.filter(name => !names.has(name));
        if (unknown.length) {
          throw new Error(preset
            ? `身份「${identity.name}」的工具不在 DSH 预设 ${preset} 中：${unknown.join('、')}`
            : `身份「${identity.name}」引用的 DSH 工具未注册：${unknown.join('、')}`);
        }
      }
    }
    if (target.backend === 'claude-code') {
      for (const {identity, access} of entries) {
        if (access === 'write' && identity.tools.claude.access !== 'write') {
          throw new Error(`身份「${identity.name}」的 Claude Code 工具配置只允许只读，与写入工作项不兼容`);
        }
      }
    }
  }

  async preflight(run, parentAgent) {
    await this.native.sample();
    run.targets ??= {};
    const identities = new Map(run.identities.map(item => [item.id, item]));
    const problems = [];
    for (const node of run.workflow.nodes) {
      if (node.type !== 'stage') continue;
      const targets = [];
      if (node.autoSplit) {
        const coordinator = identities.get(node.coordinatorIdentityId);
        if (coordinator) targets.push({identity: coordinator, access: 'read'});
        for (const identity of run.identities) targets.push({identity, access: 'read'});
      } else {
        for (const binding of node.identities) {
          const identity = identities.get(binding.identityId);
          if (identity) targets.push({identity, access: binding.access});
        }
      }
      if (node.summaryIdentityId) {
        const summary = identities.get(node.summaryIdentityId);
        if (summary) targets.push({identity: summary, access: 'read'});
      }
      for (const entry of targets) {
        try {
          const key = `${node.id}:${entry.identity.id}`;
          const target = run.targets[key] ?? await this.hub.resolve(entry.identity.model, entry.identity.model, {stageOverride: node.modelOverride});
          if (run.targets[key] && target.backend === 'dsh') await this.hub.resolve({backend:'dsh', provider:target.provider, model:target.model, reasoningEffort:target.reasoningEffort}, entry.identity.model);
          if (run.targets[key] && target.backend !== 'dsh') assert(this.adapter.providers().includes(target.backend), `${target.backend} 后端尚未启用`);
          await this.preflightTools(run, [entry], target, parentAgent);
          const mode = resolveExecutionMode({node, config: run.config, target});
          if (target.backend !== 'dsh') assertExecutionEnvironment({mode, backend: target.backend, hasTerminals: Boolean(this.adapter.terminals)});
          if ((run.contractOverrides?.[node.id]??node.contract)?.browser && target.backend !== 'dsh') assert(mode === 'protocol', `${node.title} 需要工具执行证据，请将该环节的运行方式设为原生协议`);
          run.targets[key] = clone(target);
        } catch (error) {problems.push(`${node.title} · ${entry.identity.name}：${error.message}`);}
      }
    }
    if (problems.length) throw new Error(`后端能力或工具配置不兼容，已阻止启动：\n${problems.slice(0, 8).join('\n')}`);
  }

  async start(options) {
    assert(!this.starting && !this.active, '已有运行中的工作流，请先暂停或取消');
    this.starting = true;
    try {return await this.startPrepared(options);} finally {this.starting = false;}
  }

  async startPrepared({owner, workflowId, goal, cwd, maxConcurrency, parentAgent, entryKey, signal}) {
    assert(!this.active, '已有运行中的工作流，请先暂停或取消');
    assert(typeof owner === 'string' && owner.length > 0 && owner.length <= 200, '缺少所属会话');
    assert(typeof goal === 'string' && goal.trim() && goal.length <= 8000, '目标不能为空或过长');
    assert(typeof cwd === 'string' && isAbsolute(cwd), '项目位置必须为绝对路径');
    let real;
    try {real = realpathSync(cwd);} catch {throw new Error('项目位置不存在或不可访问');}
    assert(statSync(real).isDirectory(), '项目位置必须是目录');
    const found = this.findWorkflow(workflowId);
    assert(found, '工作流不存在');
    const identities = clone(this.identities());
    const workflow = validateWorkflow(clone(found), identities);
    const limit = maxConcurrency === undefined ? this.config.maxConcurrency : maxConcurrency;
    assert(Number.isInteger(limit) && limit >= 1 && limit <= this.config.maxConcurrency, `本次并发必须为 1–${this.config.maxConcurrency}`);
    const run = {
      version: STORE_VERSION, id: randomUUID(), owner, workflowId: workflow.id, workflow,
      workflowName: workflow.name, identities, goal, cwd: real, status: 'running', revision: 0,
      createdAt: now(), updatedAt: now(), startedAt: now(), endedAt: null, executions: 0,
      blockedReason: '', nodes: {}, edges: {}, calls: [], events: [], messages: [], pauseRequested: false, cancelRequested: false,
      ...(entryKey ? {entryKey} : {}),
      config: {...clone(this.config), maxConcurrency: limit, capabilities: this.capabilities(),
        toolRegistry: this.native.schemas().map(item => item.name),
        snapshot: {workflowId: workflow.id, workflowName: workflow.name, identityCount: identities.length}},
    };
    parentAgent=await this.resolveParent(owner,parentAgent);
    await this.preflight(run, parentAgent);
    assert(!signal?.aborted, '启动已取消');
    this.store.writeRun(run);
    this.record(run, 'created', '流程配置快照已固定，开始运行');
    const snapshot = this.summary(run);
    this.launch(run, parentAgent, false);
    return snapshot;
  }

  launch(run, parentAgent, confirmInterrupted) {
    const controller = new AbortController();
    const active = {id: run.id, run, controller, promise: null, startedAt: Date.now()};
    this.active = active;
    active.promise = this.engine.execute(run, {signal: controller.signal, parentAgent, confirmInterrupted})
      .then(verdict => this.finish(run, verdict, null))
      .catch(error => this.finish(run, {status: 'failed', reason: error.message}, error));
    return active.promise;
  }

  async resolveParent(owner, parentAgent) {
    if(parentAgent)return parentAgent;
    const sessions=this.ctx?.get?.('sessionController');
    if(!sessions?.resolveAgent)return undefined;
    const result=await sessions.resolveAgent(owner);
    assert(result?.agent,'所属会话不可用，请先打开原会话');
    return result.agent;
  }

  finish(run, verdict, error) {
    const paused = run.pauseRequested, cancelled = run.cancelRequested;
    run.endedAt = now();
    if (cancelled) run.status = 'cancelled';
    else if (paused) run.status = 'paused';
    else if (error) {
      if (error.code === 'DSHO_INTERRUPTED_WRITE') {run.status = 'paused'; run.blockedReason = error.message;}
      else {run.status = 'failed'; run.blockedReason = error.message;}
    } else if (verdict.status === 'completed') run.status = 'completed';
    else if (verdict.status === 'blocked') run.status = 'blocked';
    else if (verdict.status === 'failed') run.status = 'failed';
    else if (verdict.status === 'interrupted') {run.status = 'paused'; run.blockedReason ||= verdict.reason ?? '';}
    else run.status = 'failed';
    if (run.status === 'blocked' || run.status === 'failed') run.blockedReason ||= verdict.reason ?? '';
    // 部分失败：仍有环节完成时记下进度，界面和宿主事件据此区分“全崩”与“只挂了一段”。
    if (verdict.partial) run.partial = {completed: verdict.completed, total: verdict.total};
    if (run.status === 'paused' && !run.blockedReason) run.blockedReason = '已暂停，恢复将从检查点继续';
    if (['completed', 'cancelled', 'failed'].includes(run.status)) this.finalizeMessages(run);
    this.record(run, run.status, run.status === 'completed' ? '工作流运行完成' : `工作流${statusLabel(run.status)}${run.blockedReason ? `：${run.blockedReason}` : ''}`);
    this.announceRun(run);
    this.active = null;
    this.wakeSession(run).catch(() => {});
  }

  /**
   * 把工作流的结束状态通知给 DSH 主进程，由宿主决定如何处理。
   *
   * 发出两条事件：
   * - `workflow/end`：DSH 官方的运行结束事件，主进程的监听器（日志、遥测、
   *   自动应答等）可直接消费，字段与 @deepseek-ai/dsh-workflow 的约定对齐。
   * - `orchestrator/run-settled`：本插件自己的补充事件，带上宿主官方事件里
   *   刻意不包含的信息（目标、环节进度、阻塞原因），供更细的宿主策略判断。
   *
   * 监听器异常不影响运行收口：Cordis 的 emit 会隔离异常。
   * @param run 已落定的运行记录。
   */
  announceRun(run) {
    const ctx = this.ctx;
    if (!ctx?.emit) return;
    const nodes = Object.values(run.nodes ?? {});
    const completed = nodes.filter(node => node.state === 'completed').length;
    const total = run.workflow?.nodes?.length ?? nodes.length;
    const stopReason = {completed: 'completed', failed: 'error', cancelled: 'aborted', paused: 'aborted', blocked: 'blocked'}[run.status] ?? 'error';
    const info = {runId: run.id, sessionId: run.owner, meta: {name: run.workflowName ?? '', description: ''}};
    try {
      ctx.emit('workflow/end', info, {stopReason, error: run.blockedReason || undefined, agents: run.calls?.length ?? 0});
    } catch {}
    try {
      ctx.emit('orchestrator/run-settled', {
        runId: run.id, sessionId: run.owner, workflowId: run.workflowId, workflowName: run.workflowName ?? '',
        status: run.status, reason: run.blockedReason || '', goal: run.goal ?? '',
        progress: {completed, total}, executions: run.executions ?? 0, endedAt: run.endedAt,
        // 部分失败：仍有环节完成，宿主可据此提示“已完成的部分可用”。
        partial: run.partial ?? null,
        // 宿主可据此判断是否需要介入：只有异常结束才需要。
        needsAttention: ['blocked', 'failed'].includes(run.status),
      });
    } catch {}
  }

  /** Submit one automatic result notice to the owning conversation. */
  wakeSession(run, agent) {
    return queueSessionNotification(this, run, agent);
  }

  async retrySessionNotification(agent) {
    if (!agent?.id || agent.session?.header?.origin === 'subagent') return;
    const owner = String(agent.id);
    const entry = this.sessionEntry?.entry(owner);
    const run = this.sessionEntry?.runFor(entry);
    if (run?.owner === owner && ['completed', 'failed', 'blocked'].includes(run.status)) return this.wakeSession(run, agent);
  }

  findOwned(id, owner) {
    const run = this.active?.id === id && this.active.run ? this.active.run : this.store.readRun(id);
    assert(run.owner === owner, '只能操作本会话创建的运行');
    return run;
  }

  control(id, owner, action) {
    assert(['pause', 'cancel'].includes(action), '运行操作无效');
    const run = this.findOwned(id, owner);
    if (action === 'pause') {
      assert(['running'].includes(run.status), '只能暂停运行中的工作流');
      run.pauseRequested = true;
      if (this.active?.id === run.id) this.active.controller.abort(new Error('用户暂停'));
      else {run.status = 'paused'; run.endedAt = now();}
      this.record(run, 'pause', '已暂停调度，正在取消活动调用');
    } else {
      assert(['running', 'paused', 'blocked', 'failed'].includes(run.status), '当前状态不能取消');
      run.cancelRequested = true;
      if (this.active?.id === run.id) this.active.controller.abort(new Error('用户取消'));
      else {run.status = 'cancelled'; run.endedAt = now();}
      this.record(run, 'cancel', '已取消运行，不再继续调度');
    }
    return this.snapshot(id, owner);
  }

  async resume({id, owner, parentAgent, confirmInterrupted = false}) {
    assert(!this.active, '已有运行中的工作流，请先等待结束');
    const run = this.findOwned(id, owner);
    assert(run.status === 'paused', '只有暂停的运行可以恢复');
    assert(!Object.values(run.nodes ?? {}).some(node => node.state === 'waiting'), '请先确认待审核的环节成果');
    const write = interruptedWrite(run);
    if (write && !confirmInterrupted) {
      throw Object.assign(new Error(`中断的写入工作项需要明确确认后才能恢复：${write}`), {code: 'DSHO_INTERRUPTED_WRITE_CONFIRM'});
    }
    parentAgent=await this.resolveParent(owner,parentAgent);
    run.status = 'running'; run.pauseRequested = false; run.cancelRequested = false; run.blockedReason = ''; run.endedAt = null;
    await this.preflight(run, parentAgent);
    this.record(run, 'resume', confirmInterrupted ? '已确认中断写入，从检查点恢复' : '从检查点恢复运行');
    const promise = this.launch(run, parentAgent, confirmInterrupted);
    return {run: this.summary(run), promise};
  }

  async retryTerminalBootstrap({id,owner}) {
    assert(!this.active&&!this.starting,'已有运行中的工作流，请先等待结束');
    const run=this.findOwned(id,owner);
    assert(canRetryTerminalBootstrap(run),'此运行不是尚未启动 CLI 的归属错误，不能直接重试启动');
    this.starting=true;
    try {
      const result=await this.ctx.get('sessionController').resolveAgent(owner);
      assert(result.agent,'所属会话不可用，请先打开原会话');
      await this.preflight(run, result.agent);
      const starts=new Set(run.workflow.nodes.filter(node=>node.type==='start'&&run.nodes[node.id]?.state==='completed').map(node=>node.id));
      run.nodes=Object.fromEntries(Object.entries(run.nodes).filter(([nodeId])=>starts.has(nodeId)));
      run.edges=Object.fromEntries(run.workflow.edges.map(edge=>[edge.id,{status:starts.has(edge.from)?'active':'pending'}]));
      run.status='running';run.pauseRequested=false;run.cancelRequested=false;run.blockedReason='';run.endedAt=null;
      this.record(run,'bootstrap-retry','用户重试尚未执行 CLI 的启动故障，保留原失败调用与流程快照');
      const selection=this.sessionEntry?.entry(owner);
      if(selection)this.sessionEntry.write({...selection,workflowId:run.workflowId,runId:run.id,error:''});
      this.launch(run,result.agent,false);
      return this.summary(run);
    } finally {this.starting=false;}
  }

  async confirmStage({id, owner, nodeId, decision, feedback = '', parentAgent}) {
    assert(!this.active, '请等待当前调用结束');
    const run = this.findOwned(id, owner), nr = run.nodes?.[nodeId];
    const stage = run.workflow.nodes.find(node => node.id === nodeId);
    const failedRevision=decision==='revise'&&canReviseStage(run,nodeId);
    assert(failedRevision || (run.status === 'paused' && stage?.requireConfirmation && nr?.state === 'waiting' && nr.confirmation?.status === 'pending'), '该环节当前不在等待确认，不能重复提交');
    assert(['approve', 'revise'].includes(decision), '确认操作无效');
    assert(typeof feedback === 'string' && feedback.length <= 8000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(feedback), '确认意见无效或过长');
    assert(decision !== 'revise' || feedback.trim(), '请填写需要补充或修改的内容');
    parentAgent=await this.resolveParent(owner,parentAgent);
    await this.preflight(run, parentAgent);
    assert(!this.active && this.findOwned(id, owner).revision === run.revision && this.findOwned(id, owner).status === run.status, '运行状态已变化，请刷新后重新确认');
    if(failedRevision) {
      nr.output ||= bounded(JSON.stringify(nr.items.map(item=>({error:item.error,result:item.parsed}))));
      const affected=new Set([nodeId]);
      for(let previous=-1;previous!==affected.size;) {
        previous=affected.size;
        for(const edge of run.workflow.edges) if(affected.has(edge.from))affected.add(edge.to);
      }
      for(const id of affected) if(run.nodes[id]?.state==='skipped')run.nodes[id].state='pending';
      for(const edge of run.workflow.edges) if(affected.has(edge.from)&&run.edges[edge.id]?.status==='skipped')run.edges[edge.id].status='pending';
    }
    nr.confirmationHistory ??= [];
    nr.confirmationHistory.push({decision, feedback, output: bounded(nr.output), ...(failedRevision?{items:clone(nr.items)}:{}), at: now()});
    nr.confirmationHistory = nr.confirmationHistory.slice(-5);
    if (decision === 'approve') {
      if (nr.contract?.kind === 'planning' && Array.isArray(nr.parsed?.data?.goalItems)) run.goalItems = stringList(nr.parsed.data.goalItems, '需求条目');
      nr.confirmation = {status: 'approved', feedback, at: now()};
      nr.state = 'completed'; nr.endedAt = now();
      if (nr.parsed) nr.parsed = {...nr.parsed, data: {...nr.parsed.data, userConfirmation: {approved: true, feedback}}};
      for (const edge of run.workflow.edges.filter(edge => edge.from === nodeId)) run.edges[edge.id].status = 'active';
    } else {
      nr.confirmation = {status: 'revision', feedback, previousOutput: bounded(nr.output)};
      nr.state = 'pending'; nr.items = []; nr.plan = null; nr.output = ''; nr.parsed = null; nr.endedAt = null; nr.error=''; nr.quality=null;
    }
    this.record(run, 'confirmation', decision === 'approve' ? `用户已确认「${stage.title}」` : `用户退回「${stage.title}」补充`, {nodeId});
    if (Object.values(run.nodes).some(node => node.state === 'waiting')) return {run: this.summary(run)};
    run.status = 'running'; run.pauseRequested = false; run.cancelRequested = false; run.blockedReason = ''; run.endedAt = null;
    this.saveRun(run);
    const promise = this.launch(run, parentAgent, false);
    return {run: this.summary(run), promise};
  }

  /** 双向 Agent 通道：用户指示入队，调用轮次注入后才标记送达。 */
  async postMessage({id, owner, text, nodeId = '', itemId = '', replyTo = '', resume = false, sourceId = ''}) {
    assert(typeof text === 'string' && text.trim() && text.length <= MESSAGE_TEXT_LIMIT && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text), '消息内容无效或过长');
    const run = this.findOwned(id, owner);
    if (['completed', 'cancelled', 'failed'].includes(run.status)) {
      const label = {completed: '已完成', cancelled: '已取消', failed: '已失败'}[run.status];
      throw new Error(`运行已结束（${label}），该运行的消息不会送达；如需继续，请在会话中重新发起。`);
    }
    assert(!nodeId || run.workflow.nodes.some(node => node.id === nodeId), '消息目标环节不存在');
    const targetNode = nodeId ? run.nodes?.[nodeId] : null;
    const targetItem = itemId && targetNode ? targetNode.items?.find(item => item.id === itemId) : null;
    assert(!itemId || targetItem, '消息目标工作项不存在');
    assert(!nodeId || itemId || !['completed', 'failed', 'blocked'].includes(targetNode?.state) || replyTo,
      '目标环节已结束，请改投当前活动环节或通过等待中的问题回复继续');
    assert(!targetItem || !['completed', 'failed', 'blocked'].includes(targetItem.state) || replyTo,
      '目标工作项已结束，请改投当前活动工作项或通过等待中的问题回复继续');
    if (sourceId) {
      const existing = (run.messages ?? []).find(message => message.sourceId === sourceId && message.author === 'user');
      if (existing) return {message: clone(existing), run: this.summary(run), resumed: false, duplicate: true};
    }
    let reply;
    if (replyTo) {
      reply = (run.messages ?? []).find(value => value.id === replyTo && value.author === 'agent' && value.status === 'waiting_for_user');
      assert(reply, '回复目标不存在或已处理');
      assert(!nodeId || nodeId === reply.nodeId, '回复不能更改目标环节');
      assert(!itemId || itemId === reply.itemId, '回复不能更改目标工作项');
      nodeId = reply.nodeId; itemId = reply.itemId;
    }
    const excludedTargets = Object.entries(run.nodes ?? {}).flatMap(([targetNodeId, nodeRun]) =>
      (nodeRun.items ?? []).filter(item => item.role === 'work' && item.state === 'completed')
        .map(item => ({nodeId: targetNodeId, itemId: item.id}))
        .filter(target => (!nodeId || target.nodeId === nodeId) && (!itemId || target.itemId === itemId)));
    const message = {id: randomUUID(), kind: 'instruction', status: 'queued', text: text.trim(),
      nodeId, itemId, replyTo: typeof replyTo === 'string' ? replyTo : '', sourceId: typeof sourceId === 'string' ? sourceId : '',
      deliveredTo: [], excludedTargets, author: 'user', createdAt: now()};
    run.messages ??= [];
    if (run.messages.length >= MESSAGE_LIMIT && run.messages.some(value => ['queued', 'waiting_for_user', 'partially_delivered'].includes(value.status))) throw new Error('消息队列已满，存在未送达消息，请先处理');
    run.messages.push(message);
    if (replyTo) {
      const waiting = reply;
      const waitingNode = waiting && run.nodes?.[waiting.nodeId];
      const waitingItem = waitingNode?.items?.find(item => item.id === waiting.itemId);
      if (waitingItem?.state === 'waiting_input') {
        waitingItem.state = 'pending'; waitingItem.waitingForUser = false; waitingItem.error = '';
        waitingItem.sessionReuseRequired = true;
        if (waitingNode.state === 'waiting') waitingNode.state = 'pending';
        // 早期版本可能已经把尚未满足依赖的工作项误记为 blocked；回复该问题时按原工作项依赖恢复。
        const waitingKey = waitingItem.key;
        for (const candidate of waitingNode?.items ?? []) {
          if (candidate.state === 'blocked' && waitingKey && (candidate.dependsOn ?? []).includes(waitingKey)) {
            candidate.state = 'pending'; candidate.error = '';
          }
        }
        waiting.status = 'answered'; waiting.answeredAt = now();
        run.blockedReason = '';
      }
    }
    this.record(run, 'user-instruction', '用户指示已入队', {messageId: message.id, nodeId, itemId});
    let resumed;
    let resumeError = null;
    const parked = ['paused', 'blocked'].includes(run.status);
    const hasWaitingNode = Object.values(run.nodes ?? {}).some(node => node.state === 'waiting');
    if (parked && !resume) {
      // 调度器已经停下；不恢复的话这条消息永远不会被取走，必须明确告知。
      message.status = 'undelivered';
      message.unresolvedTargets = [];
      this.record(run, 'message-queued-without-resume', '运行处于暂停状态且未请求恢复，消息未送达', {messageId: message.id});
      return {message: clone(message), run: this.summary(run), resumed: false,
        notice: '运行处于暂停/阻塞状态且消息没有触发恢复，这条消息不会送达；请在运行详情中选择继续或重新发起。'};
    }
    if (parked && hasWaitingNode) {
      // 前置环节在等待用户确认，调度确实不会继续；避免静默入队。
      message.status = 'undelivered';
      this.record(run, 'message-undelivered-waiting-confirmation', '前置环节等待用户确认，消息未送达', {messageId: message.id});
      return {message: clone(message), run: this.summary(run), resumed: false,
        notice: '已有环节在等待你的确认，这条消息不会送达该项；请先处理待确认的成果，再在恢复后发送。'};
    }
    if (resume && parked && !hasWaitingNode) {
      if (run.status === 'blocked') run.status = 'paused';
      try {resumed = await this.resume({id, owner});}
      catch (error) {
        // 回复已经持久化且原问题已回答；预检/会话恢复失败时保持可恢复的 paused 检查点，避免状态悬挂为 running。
        run.status = 'paused';
        run.blockedReason = `回复已入队，继续失败：${error.message}`;
        this.record(run, 'resume-failed', run.blockedReason, {messageId: message.id, code: error.code ?? ''});
        resumeError = {message: error.message, ...(error.code ? {code: error.code} : {})};
      }
    }
    return {message: clone(message), run: resumed?.run ?? this.summary(run), resumed: Boolean(resumed), ...(resumeError ? {resumeError} : {})};
  }

  pendingMessages(run, {nodeId = '', itemId = ''} = {}) {
    return (run.messages ?? []).filter(message => message.kind === 'instruction' && ['queued', 'partially_delivered'].includes(message.status) &&
      (!message.nodeId || message.nodeId === nodeId) && (!message.itemId || message.itemId === itemId) &&
      (!itemId || (!(message.deliveredTo ?? []).some(target => target.nodeId === nodeId && target.itemId === itemId) &&
        !(message.excludedTargets ?? []).some(target => target.nodeId === nodeId && target.itemId === itemId)))).map(clone);
  }

  markMessagesDelivered(run, ids, {nodeId = '', itemId = ''} = {}) {
    const wanted = new Set(ids ?? []);
    const at = now();
    for (const message of run.messages ?? []) if (wanted.has(message.id) && ['queued', 'partially_delivered'].includes(message.status)) {
      message.deliveredTo ??= [];
      if (itemId && !message.deliveredTo.some(target => target.nodeId === nodeId && target.itemId === itemId)) {
        message.deliveredTo.push({nodeId, itemId, at});
      }
      // 定向消息只有一个收件人；无目标消息面向每个工作项各投递一次，不能首个收件人即全局完成。
      if (message.itemId) {message.status = 'delivered'; message.deliveredAt = at;}
      else if (itemId || message.deliveredTo.length) {message.status = 'partially_delivered';}
    }
    this.saveRun(run);
  }

  /** 终态收口：已投递给全部实际工作项的全局/节点消息才标记 delivered，否则明确标为未送达。 */
  finalizeMessages(run) {
    const workItems = Object.entries(run.nodes ?? {}).flatMap(([nodeId, node]) =>
      (node.items ?? []).filter(item => item.role === 'work' && item.id).map(item => ({nodeId, itemId: item.id})));
    for (const message of run.messages ?? []) {
      if (!['queued', 'partially_delivered'].includes(message.status)) continue;
      const excluded = new Set((message.excludedTargets ?? []).map(target => `${target.nodeId}:${target.itemId}`));
      const targets = workItems.filter(target => (!message.nodeId || message.nodeId === target.nodeId) && (!message.itemId || message.itemId === target.itemId) && !excluded.has(`${target.nodeId}:${target.itemId}`));
      const delivered = new Set((message.deliveredTo ?? []).map(target => `${target.nodeId}:${target.itemId}`));
      if (targets.length && targets.every(target => delivered.has(`${target.nodeId}:${target.itemId}`))) {
        message.status = 'delivered'; message.deliveredAt = now();
      } else {
        message.status = 'undelivered'; message.unresolvedTargets = targets.filter(target => !delivered.has(`${target.nodeId}:${target.itemId}`));
      }
    }
  }

  queueAgentReport(run, {nodeId, itemId, text, needsUserInput = false}) {
    const rawText = String(text ?? '');
    const reportText = rawText.length > MESSAGE_TEXT_LIMIT
      ? `${rawText.slice(0, MESSAGE_TEXT_LIMIT - 40)}\n[报告超出长度上限，已截断；请从工作项结果查看完整内容]`
      : rawText;
    const message = {id: randomUUID(), kind: 'report', status: needsUserInput ? 'waiting_for_user' : 'reported', text: reportText,
      nodeId, itemId, replyTo: '', author: 'agent', createdAt: now()};
    run.messages ??= [];
    if (run.messages.length >= MESSAGE_LIMIT && run.messages.some(value => ['queued', 'waiting_for_user', 'partially_delivered'].includes(value.status))) {
      throw new Error('消息队列已满，存在未送达消息，请先处理');
    }
    run.messages.push(message);
    this.record(run, 'agent-report', needsUserInput ? 'Agent 请求用户补充信息' : 'Agent 上报了一条消息', {messageId: message.id, nodeId, itemId});
    return message;
  }

  summary(run) {
    const nodes = Object.entries(run.nodes ?? {});
    return {id: run.id, owner: run.owner, workflowId: run.workflowId, workflowName: run.workflowName,
      goal: run.goal, cwd: run.cwd, status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt,
      executions: run.executions, revision: run.revision, error: run.blockedReason || '',
      progress: {completed: nodes.filter(([, nr]) => nr.state === 'completed').length,
        total: run.workflow.nodes.length,
        blocked: nodes.filter(([, nr]) => ['blocked', 'failed'].includes(nr.state)).length},
      nodeStates: Object.fromEntries(nodes.map(([id, nr]) => [id, nr.state]))};
  }

  list(owner) {
    const items = [];
    for (const id of this.store.runIds().slice(0, RUN_LIMIT)) {
      try {
        const run = this.store.readRun(id);
        if (run.owner === owner) items.push(this.summary(run));
      } catch { /* 损坏记录不阻塞其余运行。 */ }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  snapshot(id, owner) {
    const run = this.findOwned(id, owner);
    const value = clone(run);
    value.canRetryBootstrap = canRetryTerminalBootstrap(run);
    value.requirementsRecheckNode = requirementsRecheckNode(run);
    value.revisionNode = run.workflow.nodes.find(node=>canReviseStage(run,node.id))?.id ?? '';
    value.calls = value.calls.slice(-CALL_LIMIT);
    value.events = value.events.slice(-EVENT_LIMIT);
    value.messages ??= [];
    return value;
  }

  async panel(owner) {
    const models = await this.models();
    return {
      version: STORE_VERSION,
      identities: this.identities(),
      workflows: this.workflows().map(workflow => ({...workflow, nodeCount: workflow.nodes.length})),
      runs: typeof owner === 'string' && owner ? this.list(owner) : [],
      active: this.active?.id ?? '',
      config: clone(this.config),
      models, tools: await this.tools(), presets: await this.presets(),
      capabilities: this.capabilities(),
      legacy: (this.v1.list(owner) ?? []).slice(0, 12).map(run => ({id: run.id, goal: run.goal, status: run.status,
        createdAt: run.createdAt, updatedAt: run.updatedAt, tasks: Array.isArray(run.tasks) ? run.tasks.length : 0})),
    };
  }

  saveRun(run) {
    run.updatedAt = now();
    run.calls = run.calls.slice(-CALL_LIMIT);
    run.events = run.events.slice(-EVENT_LIMIT);
    const messages = run.messages ?? [];
    if (messages.length > MESSAGE_LIMIT) {
      const overflow = messages.length - MESSAGE_LIMIT;
      const removable = messages.filter(message => ['delivered', 'reported', 'answered'].includes(message.status));
      if (removable.length < overflow) throw new Error('消息队列已满，存在未送达消息，请先处理');
      let remove = overflow;
      run.messages = messages.filter(message => {
        if (remove && ['delivered', 'reported', 'answered'].includes(message.status)) {remove--; return false;}
        return true;
      });
    }
    this.store.writeRun(run);
  }

  record(run, type, message, extra = {}) {
    run.updatedAt = now();
    run.revision = (run.revision ?? 0) + 1;
    run.events.push({at: run.updatedAt, type, message: bounded(message, 2000), ...extra});
    run.events = run.events.slice(-EVENT_LIMIT);
    this.saveRun(run);
  }

  compile(workflow) {return compileWorkflow(workflow);}

  async draft({owner, goal, backend, provider, model, alias, reasoningEffort, cwd, workflow}) {
    assert(typeof goal === 'string' && goal.trim().length > 0 && goal.length <= 8000, '请先填写业务目标');
    const identities = this.identities();
    assert(identities.length, '请先创建至少一个身份');
    assert(cwd === undefined || cwd === '' || typeof cwd === 'string' && isAbsolute(cwd), '项目位置必须为绝对路径');
    const real = realpathSync(cwd || process.cwd());
    const selector = normalizeModel({backend: backend || 'dsh', provider, model, alias, reasoningEffort});
    const driver = {id: 'draft-identity', name: '流程设计', responsibility: '把业务目标拆解为可复用的开发流程画布',
      prompt: '', model: selector, tools: normalizeTools({}), updatedAt: now()};
    const target = await this.hub.resolve(selector, selector);
    const current = workflow ? validateWorkflow(workflow, identities, {draft: true}) : null;
    const prompt = buildDraftPrompt({goal, identities, current});
    const binding = `draft-${randomUUID()}`;
    const signal = AbortSignal.timeout(180000);
    let nextPrompt = prompt;
    for (let attempt = 0; attempt < 2; attempt++) {
      let result;
      try {
        result = await this.hub.invoke({target, identity: driver, tools: [],
          access: 'read', prompt: nextPrompt, cwd: real, signal, binding: `${binding}-${attempt}`,
          previousSession: null, parent: null, executionMode: resolveExecutionMode({config: this.config, target})});
      } catch (error) {throw new Error(`AI 生成流程失败：${error.message}`);}
      try {
        const parsed = parseStructured(result.text);
        if (!parsed.structured) throw new Error('AI 未返回有效的工作流 JSON，请重试或调整目标');
        const value = parseGeneratedWorkflow(parsed.raw);
        return validateWorkflow({...value, id: undefined, logic: goal, name: value.name || `AI 流程 · ${goal.slice(0, 40)}`}, identities);
      } catch (error) {
        if (attempt === 1 || signal.aborted) throw error;
        // 将真实校验错误交给模型修正，仍通过同一个严格校验器，不猜测或替换用户逻辑。
        nextPrompt = `${prompt}\n\n# 上次生成未通过结构校验\n错误：${error.message}\n请修正下列 JSON，仅返回完整且有效的工作流 JSON。保持用户要求，不添加业务任务。\n${String(result.text).slice(0, 50000)}`;
      }
    }
  }

  wait(id, owner) {
    if (this.active?.id !== id) return Promise.resolve(this.snapshot(id, owner));
    return this.active.promise.then(() => this.snapshot(id, owner));
  }

  async close() {
    if (!this.active) return;
    const run = this.store.readRun(this.active.id);
    run.pauseRequested = true;
    this.active.controller.abort(new Error('宿主关闭'));
    try {await Promise.race([this.active.promise, new Promise(resolve => setTimeout(resolve, 5000))]);} catch {}
  }
}

function statusLabel(status) {return ({paused: '已暂停', cancelled: '已取消', blocked: '阻塞', failed: '失败', completed: '完成'})[status] ?? status;}
function interruptedWrite(run) {
  for (const [id, nr] of Object.entries(run.nodes ?? {})) {
    for (const item of nr.items ?? []) {
      if (['interrupted', 'running'].includes(item.state) && item.access === 'write') return nr.error || id;
    }
  }
  return '';
}

/** LLM 只生成结构；不猜测身份、不截断流程、不修补缺失分支。布局由界面统一生成。 */
function parseGeneratedWorkflow(text) {
  const raw = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) throw new Error('AI 草稿缺少 nodes/edges');
  if (!raw.nodes.length || raw.nodes.length > LIMITS.nodes || raw.edges.length > LIMITS.edges) throw new Error('AI 草稿的节点或连接数量无效，未截断或执行任何内容');
  return {...raw, nodes: raw.nodes.map((node, index) => ({...node, x: 380, y: 36 + index * 190}))};
}

function replaceIdentityRefs(workflow, from, to) {
  return {...clone(workflow), nodes: workflow.nodes.map(node => {
    if (node.type !== 'stage') return node;
    return {...node, identities: node.identities.map(binding => binding.identityId === from ? {...binding, identityId: to} : binding),
      coordinatorIdentityId: node.coordinatorIdentityId === from ? to : node.coordinatorIdentityId,
      summaryIdentityId: node.summaryIdentityId === from ? to : node.summaryIdentityId};
  }), updatedAt: now()};
}
