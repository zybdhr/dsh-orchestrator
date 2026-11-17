import { defineTool } from '@deepseek-ai/dsh-tools';
import {mountSessionEntry} from './v2/session-entry.js';
import {normalizeSessionTools} from './v2/session-preset.js';

export const name = 'local-orchestrator-tools';
export const inject = ['orchestrator', 'orchestratorV2', 'tools', 'systemPrompt'];
export const COORDINATOR_TOOLS = Object.freeze(['orchestrator_providers', 'orchestrator_create', 'orchestrator_run', 'orchestrator_status', 'orchestrator_revise', 'orchestrator_control',
  'orchestrator_identities', 'orchestrator_workflows', 'orchestrator_flow_start', 'orchestrator_flow_run', 'orchestrator_flow_status', 'orchestrator_flow_control', 'orchestrator_flow_resume', 'orchestrator_flow_draft', 'ask_user_question']);
// 显式按操作放行，不能用 browser_* 前缀或第三方的 READ_ONLY_TOOLS 豁免集合。
// 截图/图片读取可产生监控证据及附件缓存，但不允许改业务文件或网页数据。
export const MONITOR_TOOLS = Object.freeze(['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'working_directory',
  'dsh_browser_open', 'dsh_browser_snapshot', 'dsh_browser_a11y', 'dsh_browser_content', 'dsh_browser_scrape',
  'dsh_browser_screenshot', 'dsh_browser_get_value', 'dsh_browser_wait', 'dsh_browser_challenge',
  'dsh_browser_list_tabs', 'dsh_browser_switch_tab', 'dsh_browser_session', 'dsh_browser_history', 'dsh_browser_visited',
  'dsh_browser_scroll', 'dsh_browser_back', 'dsh_browser_forward', 'dsh_browser_refresh']);
export const SESSION_WRITE_TOOLS = Object.freeze(['write', 'edit']);
export const SESSION_SHELL_TOOLS = Object.freeze(['bash']);
const MODE_DENIAL = Object.freeze({
  monitor: '此模式负责只读观察、监控和编排。文件修改、命令、网页业务交互及正式验收请委派给具备相应权限和工具的工作流。',
  write: '当前是“可写文件”档：允许 write/edit 改文件，但命令执行、网页业务交互及正式验收仍必须通过编排引擎委派；普通点击、填表、下载与页面脚本仍不允许。',
  full: '当前是“可写并可执行命令”档：允许 write/edit 与 bash，但网页业务交互和正式验收仍必须通过编排引擎委派；普通点击、填表、下载与页面脚本仍不允许。',
});

/** 当前档位在只读监控之外额外放行的工具。 */
export function sessionExtraTools(mode) {
  const tools = normalizeSessionTools(mode);
  if (tools === 'write') return [...SESSION_WRITE_TOOLS];
  if (tools === 'full') return [...SESSION_WRITE_TOOLS, ...SESSION_SHELL_TOOLS];
  return [];
}

export function coordinatorDenial(exec, mode = 'monitor') {
  const tools = normalizeSessionTools(mode);
  if (COORDINATOR_TOOLS.includes(exec.name)) return;
  if (tools !== 'monitor' && sessionExtraTools(tools).includes(exec.name)) return;
  if (MONITOR_TOOLS.includes(exec.name)) {
    if (exec.name === 'working_directory' && exec.arguments?.cd !== undefined) return '监控协调者只能查询工作目录，不能直接切换目录。';
    if (exec.name === 'dsh_browser_open') {
      try {
        const url = new URL(exec.arguments?.url);
        if (!['http:', 'https:'].includes(url.protocol)) return '监控浏览器只允许打开 HTTP/HTTPS 页面，不能执行脚本或读取本地 URL。';
      } catch {return '监控浏览器需要有效的 HTTP/HTTPS 页面 URL。';}
    }
    return;
  }
  return MODE_DENIAL[tools];
}
export function enforceCoordinator(ctx, mode = 'monitor') {
  // 必须挂在预设的 Agent 作用域；禁止以全局守卫影响其他模式及原生执行后端。
  // restrict 只能命名当时已注册的全局工具；后注册或同作用域工具仍由 guard 兜底。
  const tools = normalizeSessionTools(mode);
  const allowed = [...COORDINATOR_TOOLS, ...MONITOR_TOOLS, ...sessionExtraTools(tools)];
  const deny = ctx.tools.schemas().map(t => t.name).filter(name => !allowed.includes(name));
  if (deny.length) ctx.tools.restrict({deny});
  ctx.tools.guard(exec => coordinatorDenial(exec, tools));
}
const str = (description, required = true) => ({type: 'string', description, ...(required ? {required: true} : {})});
const output = {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]};
const parse = text => { if (text.length > 600000) throw new Error('任务图过大'); return JSON.parse(text); };
// 主模型只接收摘要，完整记录仍保存在检查点和面板中。
function summary(s) {
  const {tasks, events, ...run} = s;
  return {...run, calls: (run.calls ?? []).map(({output, input, ...call}) => ({...call, ...(output ? {outputPreview: output.slice(0, 1200), outputTruncated: output.length > 1200 || call.outputTruncated} : {})})), tasks: tasks.map(({prompt, history, output, ...t}) => ({...t,
    ...(output ? {outputPreview: output.slice(0, 1200), outputTruncated: output.length > 1200} : {})})), events: events.slice(-12)};
}
export const GUIDANCE = `你是多 Agent 编排的协调者。你负责理解用户目标，结合任务规模、当前工具权限和运行状态，选择直接处理或派发工作流，并根据实际结果汇报。步骤明确的简单操作可使用已授权工具完成，需要多环节协作或独立审核的任务使用编排引擎。
已选工作流时，使用当前会话提供的 workflow_id、项目目录和任务目标，通过 orchestrator_flow_start 或 orchestrator_flow_run 派发。运行中使用 orchestrator_flow_status 查询，暂停后使用 orchestrator_flow_resume 恢复。需要派发且尚未选择流程时，请用户在输入区选择工作流。工作流按身份和环节配置决定实际后端、模型、推理强度和工具权限。主协调模型由 DSH 自带选择器控制。
你可以直接使用 read/read_image/glob/grep 查看项目、日志和证据，用 web_search/web_fetch 查询公开资料，并用已经安装的 dsh_browser_* 观察工具监控网页。浏览器可打开 HTTP/HTTPS 页面、滚动、前后导航、刷新、切换标签、读取页面与截图；链接可用 dsh_browser_scrape 的 a@href 提取后再 open。截图 savePath 仅用于监控证据，遵守浏览器下载目录及不覆盖规则；图片可用 read_image 查看。不要因“编排模式”声称浏览器或所有读取都被禁用。
直接操作使用当前会话开放的工具与权限，并核对实际执行结果。文件修改和命令执行按“编排会话工具”档位提供。网页业务交互和工作流的独立验收通过有对应能力的执行后端完成，浏览器观察用于收集页面事实与证据。
DSH 的浏览器属于 DSH 会话，不会自动传给 Codex/Claude CLI；后端只能用自己配置的浏览器/MCP/工具。不能没有工具调用证据就声称后端已操控浏览器。派发后的工作由编排引擎调度并保存执行证据。
收到任务后先核对当前项目目录、任务范围和可用工具。启动服务等目标明确的简单操作，在具备对应权限时直接执行，并检查进程、端口或 HTTP 响应。涉及多个模块、开发与验证环节或独立审核时，使用已选工作流，先调查项目现状再实施。用户明确要求使用工作流时按指定流程派发。
按运行记录核对依赖、执行结果和独立验收。审核阻塞时先确定缺少的权限、验证条件或证据。需要重跑中断的写入时，先核对已有改动并取得用户明确许可。验收标准由已确认的任务要求决定，汇报时引用实际记录。
对于已有旧任务图的会话，使用 orchestrator_status 查询原运行，按需用 orchestrator_run 恢复，或用 orchestrator_revise 修订未完成任务。retry_interrupted=true 可能重跑未完成任务并保留已有副作用。原生会话不可恢复时，经用户同意可通过 reset_session_ids_json 重置未完成任务的会话。
模型与调度配置位于“多 Agent 编排”设置。工作流的调用与结果保存在所属会话的“高级AI记录”。在原会话恢复历史运行，按保存的结果和验收证据汇报。`;

export function apply(ctx, config = {}) {
  // 档位来自插件设置（执行环境 → 运行策略 → 编排会话工具），预设只负责把工具挂全。
  const configured = (() => {
    try { return ctx.orchestratorV2?.config?.sessionTools; } catch { return undefined; }
  })();
  const sessionTools = normalizeSessionTools(configured ?? config?.sessionTools);
  enforceCoordinator(ctx, sessionTools);
  const engine = ctx.orchestrator;
  const v2 = ctx.orchestratorV2;
  mountSessionEntry(ctx, v2, {sessionTools});
  ctx.systemPrompt.section({name: 'local-orchestrator-guidance', order: 85, text: GUIDANCE});
  // 档位影响可直接使用的工具；提示词必须同步，否则模型仍按“只读”行事。
  const toolModeText = sessionTools === 'monitor' ? '\n\n当前是只读监控档，可直接读取文件、日志与页面。需要修改文件或执行命令的任务通过工作流委派。'
    : sessionTools === 'write'
      ? '\n\n当前是可写文件档，可以直接使用 write/edit 完成范围明确的局部修改并核对结果。需要命令执行、多环节协作或独立审核时派发工作流。'
      : '\n\n当前是可写并可执行命令档，可以直接使用 write/edit 和 bash。空闲时先判断任务是否简单明确，启动服务、查看进程、读取日志、检查端口或 HTTP 响应等操作可以自行完成并验证结果。需要多个开发环节、独立审核或用户明确要求流程时派发工作流。已有工作流接收的指示按当前运行协调，避免重复执行。';
  if (toolModeText) ctx.systemPrompt.section({name: 'local-orchestrator-session-tools', order: 87, text: toolModeText});
  const owner = exec => { if (!exec.agent) throw new Error('需要所属会话的活动 Agent'); return String(exec.agent.id); };
  function register(name, description, parameters, execute, safe = false) {
    ctx.tools.register(defineTool({name, description, parameters, output, isConcurrencySafe: () => safe,
      ...(name === 'orchestrator_run' || name === 'orchestrator_flow_run' ? {timeoutMs: 3600000} : {}),
      async execute(args, exec) { return JSON.stringify(await execute(args, exec)); }}));
  }
  register('orchestrator_providers', '列出可用于调度的后端、模型别名、默认别名及资源上限。', {}, async () => ({providers: engine.providers(), models: engine.modelAliases(), defaultAliases: engine.defaultAliases(), config: engine.config}), true);
  register('orchestrator_create', '校验并持久化任务 DAG，创建后尚未执行。', {
    goal: str('总目标'), cwd: str('会话提供的项目绝对路径，项目内容由执行后端核对'), tasks_json: str('任务数组的 JSON 字符串，含明确验收条件和依赖'),
    max_concurrency: {type: 'integer', description: '可选并发，默认 2，不能超过配置上限'},
  }, async (a, e) => summary(engine.create({owner: owner(e), goal: a.goal, cwd: a.cwd, tasks: parse(a.tasks_json), maxConcurrency: a.max_concurrency, coordinator: e.agent?.options})));
  register('orchestrator_run', '执行或恢复任务图，等待完成/阻塞/暂停；外部取消会停止子执行并保存状态。中断重跑需要用户明确许可。', {
    run_id: str('运行 id'), retry_interrupted: {type: 'boolean', description: '仅当用户明确同意重新执行中断任务时设 true'},
  }, async (a, e) => summary(await engine.run(a.run_id, owner(e), e.agent, {signal: e.signal, retryInterrupted: a.retry_interrupted ?? false})));
  register('orchestrator_status', '读取本会话运行摘要。指定 task_id 获取某一任务的完整结果和审核证据。', {run_id: str('省略则列出本会话运行摘要', false), task_id: str('可选任务 id，需要同时指定 run_id', false)}, async (a, e) => {
    if (!a.run_id) return engine.list(owner(e)).map(summary);
    const s = engine.snapshot(a.run_id, owner(e));
    if (!a.task_id) return summary(s);
    const task = s.tasks.find(t => t.id === a.task_id); if (!task) throw new Error('任务不存在'); return task;
  }, true);
  register('orchestrator_revise', '暂停后动态修改任务图：追加任务、修订失败任务或取消节点。已完成节点不可变；取消上游不会自动取消下游。', {
    run_id: str('运行 id'), tasks_json: str('完整的新任务数组 JSON；保留已有节点，省略则只取消指定项', false), cancel_ids_json: str('要取消的任务 id 数组 JSON', false),
    reset_session_ids_json: str('可选任务 id 数组；原生历史丢失或无法恢复且用户同意换新会话时使用。保留待审核执行结果，不删除原生历史', false),
  }, async (a, e) => summary(engine.revise(a.run_id, owner(e), {tasks: a.tasks_json ? parse(a.tasks_json) : undefined, cancelIds: a.cancel_ids_json ? parse(a.cancel_ids_json) : [], resetSessionIds: a.reset_session_ids_json ? parse(a.reset_session_ids_json) : []})));
  register('orchestrator_control', '按用户要求暂停或取消运行，停止活动子 Agent 并保留执行证据。', {
    run_id: str('运行 id'), action: {type: 'string', required: true, enum: ['pause', 'cancel'], description: '控制动作'},
  }, async (a, e) => summary(engine.control(a.run_id, owner(e), a.action)));
  // ---- v2：身份、开发流程画布与统一运行 ----
  register('orchestrator_identities', '管理可复用身份：list/get/save/copy/delete。身份可被 DSH 原生 Agent、Codex、Claude Code 使用；被流程引用时禁止直接删除，需提供替换身份。', {
    action: {type: 'string', required: true, enum: ['list', 'get', 'save', 'copy', 'delete'], description: '操作'},
    id: str('身份 id；save 省略表示新建', false),
    identity_json: str('save 时的身份 JSON（name、prompt、model、tools）', false),
    replace_with: str('delete 时用于替换引用的身份 id', false),
  }, async a => {
    if (a.action === 'list') return {identities: v2.identities()};
    if (a.action === 'get') return v2.identities().find(item => item.id === a.id) ?? (() => {throw new Error('身份不存在');})();
    if (a.action === 'save') {
      const input = a.identity_json ? parse(a.identity_json) : {};
      return {identity: v2.saveIdentity({...input, ...(a.id ? {id: a.id} : {})})};
    }
    if (a.action === 'copy') return {identity: v2.copyIdentity(a.id)};
    if (a.action === 'delete') return v2.deleteIdentity(a.id, {replaceWith: a.replace_with ?? ''});
    throw new Error('身份操作无效');
  });
  register('orchestrator_workflows', '管理开发流程：list/get/save/validate/delete。节点类型 stage/condition/join/loop/end；普通依赖连线禁止成环。', {
    action: {type: 'string', required: true, enum: ['list', 'get', 'save', 'validate', 'delete'], description: '操作'},
    id: str('工作流 id', false), workflow_json: str('save/validate 时的工作流 JSON', false),
  }, async a => {
    if (a.action === 'list') return {workflows: v2.workflows()};
    if (a.action === 'get') return v2.findWorkflow(a.id ?? '') ?? (() => {throw new Error('工作流不存在');})();
    if (a.action === 'validate') return {workflow: v2.validateWorkflow(parse(a.workflow_json ?? ''))};
    if (a.action === 'save') return {workflow: v2.saveWorkflow(parse(a.workflow_json ?? ''))};
    if (a.action === 'delete') return v2.deleteWorkflow(a.id ?? '');
    throw new Error('工作流操作无效');
  });
  register('orchestrator_flow_start', '按工作流启动一次运行；目标在启动时输入，流程结构与配置快照随即固定。返回运行摘要，不等待完成。', {
    workflow_id: str('工作流 id'), goal: str('本次业务目标'), cwd: str('项目绝对路径'),
    max_concurrency: {type: 'integer', description: '本次全局并发，不能超过配置上限'},
  }, async (a, e) => v2.sessionEntry.start({owner: owner(e), workflowId: a.workflow_id, goal: a.goal, cwd: a.cwd,
    maxConcurrency: a.max_concurrency, parentAgent: e.agent, signal: e.signal}));
  register('orchestrator_flow_run', '启动工作流并等待完成/阻塞/暂停；外部取消会停止活动调用并保存检查点。', {
    workflow_id: str('工作流 id'), goal: str('本次业务目标'), cwd: str('项目绝对路径'),
    max_concurrency: {type: 'integer', description: '本次全局并发，不能超过配置上限'},
  }, async (a, e) => {
    const started = await v2.sessionEntry.start({owner: owner(e), workflowId: a.workflow_id, goal: a.goal, cwd: a.cwd,
      maxConcurrency: a.max_concurrency, parentAgent: e.agent, signal: e.signal});
    return v2.summary(await v2.wait(started.id, owner(e)));
  });
  register('orchestrator_flow_status', '读取本会话的流程运行摘要；指定 run_id 时返回环节、循环轮次、工作项与调用记录。', {
    run_id: str('省略则列出本会话运行摘要', false),
  }, async (a, e) => {
    if (!a.run_id) return {runs: v2.list(owner(e))};
    const run = v2.snapshot(a.run_id, owner(e));
    return {...v2.summary(run), nodes: Object.fromEntries(Object.entries(run.nodes ?? {}).map(([id, nr]) => [id,
      {...nr, items: (nr.items ?? []).map(({output, ...item}) => ({...item, ...(output ? {output: output.slice(0, 1600)} : {})})),
        rounds: (nr.rounds ?? []).map(round => ({...round, outputs: undefined}))}])),
    calls: (run.calls ?? []).slice(-40).map(({input, output, ...call}) => ({...call, ...(output ? {output: output.slice(0, 1600)} : {})})),
    events: (run.events ?? []).slice(-20), messages: (run.messages ?? []).slice(-100)};
  }, true);
  register('orchestrator_flow_control', '暂停或取消流程运行；暂停会停止继续调度并取消活动调用。', {
    run_id: str('运行 id'), action: {type: 'string', required: true, enum: ['pause', 'cancel'], description: '控制动作'},
  }, async (a, e) => v2.control(a.run_id, owner(e), a.action));
  register('orchestrator_flow_resume', '从检查点恢复暂停的流程；已完成工作项不会重跑。存在中断写入时需用户明确确认。', {
    run_id: str('运行 id'), confirm_interrupted_write: {type: 'boolean', description: '仅当用户确认重试中断写入时设 true'},
  }, async (a, e) => (await v2.resume({id: a.run_id, owner: owner(e), confirmInterrupted: a.confirm_interrupted_write === true, parentAgent: e.agent})).run);
  register('orchestrator_flow_draft', '让 AI 生成流程画布草稿；返回尚未保存的草稿，可校验后保存。', {
    goal: str('流程要解决的目标'), cwd: str('项目绝对路径'),
    backend: {type: 'string', enum: ['dsh', 'codex', 'claude-code'], description: '生成草稿使用的后端'},
    provider: str('可选提供方', false), model: str('可选模型', false), alias: str('可选模型别名', false),
    reasoning_effort: str('可选推理强度', false),
  }, async (a, e) => ({workflow: await v2.draft({owner: owner(e), goal: a.goal, cwd: a.cwd, backend: a.backend,
    provider: a.provider, model: a.model, alias: a.alias, reasoningEffort: a.reasoning_effort})}));
}
