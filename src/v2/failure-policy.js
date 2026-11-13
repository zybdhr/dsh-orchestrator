/**
 * 失败分类与重试策略：纯决策模块，不做任何副作用。
 *
 * 引擎在调用失败时把错误交给 classifyFailure，得到失败类型和是否允许自动重试、
 * 重试几次、间隔多久、是否换新会话的决策；执行（重试、记录、状态流转）由引擎完成。
 * 分类保持保守：只有确认不会重复业务副作用、或重试明显安全的类型才允许自动重试。
 * 用户取消永不自动重试；结果格式错误走结果补正通道，不按执行失败重试。
 */

export const FAILURE_KINDS = Object.freeze({
  cancelled: 'cancelled',           // 用户取消/暂停
  authorization: 'authorization',   // 等待人工授权
  stalled: 'stalled',               // 调用无响应（卡死检测中止）
  timeout: 'timeout',               // 单次调用总超时
  connection: 'connection',         // 后端连接/启动失败
  sessionResume: 'session_resume',  // 原会话恢复失败
  cleanup: 'cleanup',               // 资源释放失败
  budget: 'budget',                 // 调用预算耗尽
  context: 'context',               // 上下文或输出超限
  business: 'business',             // 业务执行失败（Agent 明确阻塞、门禁拒绝）
  format: 'format',                 // 结果格式错误（结果补正通道处理）
  unknown: 'unknown',               // 未识别，保守不重试
});

export const FAILURE_LABELS = Object.freeze({
  cancelled: '用户取消',
  authorization: '授权等待',
  stalled: '调用无响应',
  timeout: '调用超时',
  connection: '连接失败',
  session_resume: '会话恢复失败',
  cleanup: '资源释放失败',
  budget: '调用预算耗尽',
  context: '上下文或输出超限',
  business: '业务执行失败',
  format: '结果格式错误',
  unknown: '未分类失败',
});

// 自动重试节奏：次数指同一失败类型在同一工作项上的额外调用次数。
const POLICIES = Object.freeze({
  stalled: {retryable: true, maxAutoRetries: 1, retryDelayMs: 0, newSession: false},
  connection: {retryable: true, maxAutoRetries: 1, retryDelayMs: 500, newSession: false},
  sessionResumeRead: {retryable: true, maxAutoRetries: 1, retryDelayMs: 0, newSession: true},
});

const EXPLAIN = Object.freeze({
  cancelled: '用户取消或暂停不会自动重试；继续必须由用户显式发起',
  authorization: '等待人工授权，不自动重试；请处理授权后显式恢复',
  stalled: '无响应多为偶发，自动重试一次；写入项重试前先核对现状',
  timeout: '调用超时不自动重试，避免重复长调用；授权等待超时有专门的恢复检查点',
  connection: '连接或后端启动失败，短暂等待后自动重试一次',
  sessionResumeRead: '原会话不可恢复，只读工作项改用新会话重试一次',
  sessionResumeWrite: '写入工作项不自动换新会话重试，避免丢失上下文造成重复修改；请核对已有修改后显式恢复',
  cleanup: '资源释放失败，为安全起见停止自动重试',
  budget: '调用预算已耗尽，不自动重试',
  context: '上下文或输出超限，需要压缩或人工处理，不自动重试',
  business: '业务执行失败由返工循环或人工决定，不自动重试',
  format: '结果格式错误走结果补正通道，不按执行失败重试',
  unknown: '未识别的失败类型，保守起见不自动重试',
});

// 会话恢复失败：原会话明确不可用时由执行层抛出的稳定文案。
const SESSION_RESUME_PATTERNS = [
  /会话身份或归属不匹配，拒绝恢复/,
  /恢复到了其他会话/,
];

// 连接失败：调用尚未真正开始工作时的环境/启动错误，重试不会重复业务副作用。
const CONNECTION_PATTERNS = [
  /提供方未注册/,
  /后端尚未启用/,
  /未提供原生 Agent 工厂/,
  /未提供子 Agent activation/,
  /CLI 后端未启用/,
];

const CANCELLED_PATTERNS = [/^已取消$/, /用户取消/, /用户暂停/, /宿主关闭/, /启动已取消/, /运行已取消/];

const decision = (kind, policy, explainKey) => Object.freeze({
  kind,
  label: FAILURE_LABELS[kind] ?? kind,
  retryable: policy?.retryable === true,
  maxAutoRetries: policy?.maxAutoRetries ?? 0,
  retryDelayMs: policy?.retryDelayMs ?? 0,
  newSession: policy?.newSession === true,
  explain: EXPLAIN[explainKey ?? kind] ?? EXPLAIN.unknown,
});

const matches = (patterns, message) => patterns.some(pattern => pattern.test(message));

/**
 * 把一个调用错误分类为失败类型，并给出重试决策。
 * @param error 调用抛出的错误（可能带 code）。
 * @param options.aborted 引擎信号是否已中止（用户取消/暂停优先于一切分类）。
 * @param options.access 工作项访问类型；会话恢复失败时只读项才允许换新会话重试。
 * @returns 冻结的决策对象 {kind,label,retryable,maxAutoRetries,retryDelayMs,newSession,explain}。
 */
export function classifyFailure(error, {aborted = false, access = 'read'} = {}) {
  const code = String(error?.code ?? '');
  const name = String(error?.name ?? '');
  const message = String(error?.message ?? '');
  if (aborted || code === 'ABORT_ERR' || name === 'AbortError' || matches(CANCELLED_PATTERNS, message)) {
    return decision(FAILURE_KINDS.cancelled, null, 'cancelled');
  }
  if (code === 'ORCHESTRATOR_APPROVAL_REQUIRED') return decision(FAILURE_KINDS.authorization);
  if (code === 'DSHO_STALLED') return decision(FAILURE_KINDS.stalled, POLICIES.stalled);
  if (message.startsWith('调用超时')) return decision(FAILURE_KINDS.timeout);
  if (code === 'ORCHESTRATOR_CLEANUP_FAILED' || code === 'ORCHESTRATOR_CATALOG_CLEANUP_FAILED') {
    return decision(FAILURE_KINDS.cleanup);
  }
  if (message.includes('调用次数达到上限')) return decision(FAILURE_KINDS.budget);
  if (code === 'ORCHESTRATOR_CONTEXT_LIMIT' || code === 'ORCHESTRATOR_OUTPUT_TOO_LARGE' || message.includes('contextWindowExceeded')) {
    return decision(FAILURE_KINDS.context);
  }
  if (matches(SESSION_RESUME_PATTERNS, message)) {
    return access === 'write'
      ? decision(FAILURE_KINDS.sessionResume, null, 'sessionResumeWrite')
      : decision(FAILURE_KINDS.sessionResume, POLICIES.sessionResumeRead, 'sessionResumeRead');
  }
  if (matches(CONNECTION_PATTERNS, message)) return decision(FAILURE_KINDS.connection, POLICIES.connection);
  return decision(FAILURE_KINDS.unknown);
}

/** 结果层面的失败分类：业务阻塞与格式错误不进自动重试通道，仅用于统一记录口径。 */
export function classifyOutcome(parsed) {
  return parsed?.status === 'blocked' ? FAILURE_KINDS.business : FAILURE_KINDS.format;
}
