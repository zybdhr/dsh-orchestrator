import {readFileSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

// 与原生会话后端统一的安全容量；超限事件必须显式失败，不能静默截断。
export const MAX_AGENT_OUTPUT_BYTES = 1024 * 1024;
// JSON envelope 还包含会话、输入历史等字段，不能复用 Agent 文本上限。
export const MAX_HOOK_ENVELOPE_BYTES = 8 * 1024 * 1024;
export const AGENT_OUTPUT_TOO_LARGE_ERROR = '原生 Agent 结果超过 1 MiB，拒绝静默截断';
export const HOOK_ENVELOPE_TOO_LARGE_ERROR = '原生 CLI hook 输入超过 8 MiB，已拒绝处理';

// 仅在子 CLI 的本次启动参数中注册，不修改用户的全局配置。
export function hookEvent(provider, payload, active, started, identity) {
  const sessionId = provider === 'codex' ? payload['thread-id'] : payload.session_id;
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(sessionId)) return;
  if (identity?.sessionId && sessionId !== identity.sessionId) return;
  const kind = provider === 'codex' ? payload.type : payload.hook_event_name;
  if (kind === 'SessionStart') return {type: 'ready', sessionId};
  if (kind === 'UserPromptSubmit') {
    if (active && String(payload.prompt).includes(active.marker)) return {type: 'started', sessionId, jobId: active.jobId};
    return {type: 'manual-started', sessionId};
  }
  // Notification 与 PermissionRequest 会并发到达；提示通知不代表授权桥接失败。
  // 只有携带完整参数的 PermissionRequest 在桥接失败后才触发人工接管。
  if (provider === 'claude-code' && kind === 'PermissionRequest') {
    if (kind === 'PermissionRequest' && ['dontAsk', 'bypassPermissions'].includes(payload.permission_mode)) return;
    if (!active || started?.jobId !== active.jobId || started.sessionId !== sessionId) return;
    // 只报告等待状态，不向 CLI 输出任何授权决定，也不保存命令中的敏感参数。
    return {type: 'permission-required', sessionId, jobId: active.jobId, toolName: String(payload.tool_name ?? '工具').slice(0, 100)};
  }
  if (!['agent-turn-complete', 'Stop', 'StopFailure', 'SessionEnd'].includes(kind)) return;
  if (kind === 'SessionEnd') return {type: 'exited', sessionId};
  const matches = active && (provider === 'codex'
    ? String(payload['input-messages']?.at(-1) ?? '').startsWith(`${active.marker}\n`)
    : started?.jobId === active.jobId && started.sessionId === sessionId);
  // 隐藏标题线程会继承 notify；嵌在它提示词里的 nonce 不能算本次用户调用。
  if (provider === 'codex' && active && !matches) return;
  const text = String(provider === 'codex' ? payload['last-assistant-message'] ?? '' : payload.last_assistant_message ?? '');
  const tooLarge = Buffer.byteLength(text, 'utf8') > MAX_AGENT_OUTPUT_BYTES;
  return {type: matches ? 'completed' : 'manual-completed', sessionId, ...(matches ? {jobId: active.jobId} : {}),
    failed: kind === 'StopFailure' || tooLarge,
    ...(tooLarge ? {text: '', error: AGENT_OUTPUT_TOO_LARGE_ERROR} : {text}),
    background: Array.isArray(payload.background_tasks) && payload.background_tasks.length > 0};
}

const PERMISSION_WAIT_MS = 5 * 60 * 1000;
const PERMISSION_MAX_BYTES = 64 * 1024;
const permissionPath = (directory, name, requestId = '') => join(directory, `permission-${name}${requestId ? `-${requestId}` : ''}.json`);
const writePrivate = (path, value) => {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), {mode: 0o600});
  renameSync(temporary, path);
};
const removeFile = path => {try {unlinkSync(path);} catch (error) {if (error.code !== 'ENOENT') throw error;}};
const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
export const writeFailureEvent = (directory, active, started, identity, error) => {
  const jobId = active?.jobId;
  const sessionId = started?.sessionId ?? identity?.sessionId;
  if (!safeId(jobId) || !safeId(sessionId)) return false;
  const body = {type: 'completed', sessionId, jobId, failed: true, text: '', error, eventId: randomUUID(), at: Date.now()};
  const path = join(directory, 'event.json'), temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(body), {mode: 0o600}); renameSync(temporary, path);
  return true;
};
export function permissionRequestHash(request) {
  return createHash('sha256').update(JSON.stringify({requestId: request.requestId, sessionId: request.sessionId, jobId: request.jobId,
    toolName: request.toolName, toolInput: request.toolInput})).digest('hex');
}

/** Wait for one matching DSH decision; null deliberately preserves Claude's native prompt. */
export async function waitForPermissionDecision(directory, payload, active, started, identity, {timeoutMs = PERMISSION_WAIT_MS} = {}) {
  const event = hookEvent('claude-code', payload, active, started, identity);
  if (event?.type !== 'permission-required') return null;
  if (typeof payload.tool_name !== 'string' || !payload.tool_name || payload.tool_name.length > 100 || !payload.tool_input || typeof payload.tool_input !== 'object' || Array.isArray(payload.tool_input)) return null;
  const requestId = randomUUID();
  const request = {type: 'permission-required', requestId, sessionId: event.sessionId, jobId: event.jobId,
    toolName: String(payload.tool_name ?? '工具').slice(0, 100),
    toolInput: payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {},
    permissionSuggestions: Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : [], at: Date.now()};
  request.requestHash = permissionRequestHash(request);
  if (Buffer.byteLength(JSON.stringify(request)) > PERMISSION_MAX_BYTES) return null;
  const requestFile = permissionPath(directory, 'request', requestId), responseFile = permissionPath(directory, 'response', requestId);
  writePrivate(requestFile, request);
  const until = Date.now() + Math.max(0, Math.min(timeoutMs, PERMISSION_WAIT_MS));
  try {
    while (Date.now() < until) {
      let response;
      try {response = JSON.parse(readFileSync(responseFile, 'utf8'));} catch {}
      if (response?.requestId === requestId && response.behavior === 'fallback') return null;
      if (response?.requestId === requestId && response.requestHash === request.requestHash && (response.behavior === 'allow' || response.behavior === 'deny')) {
        return {requestId, behavior: response.behavior,
          ...(response.behavior === 'deny' && typeof response.message === 'string' ? {message: response.message.slice(0, 2000)} : {}),
          ...(response.behavior === 'deny' && response.interrupt === true ? {interrupt: true} : {})};
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  } finally {removeFile(requestFile); removeFile(responseFile);}
}

export function permissionDecisionOutput(decision) {
  if (!decision || !['allow', 'deny'].includes(decision.behavior)) return null;
  return {hookSpecificOutput: {hookEventName: 'PermissionRequest', decision: {behavior: decision.behavior,
    ...(decision.behavior === 'deny' && decision.message ? {message: decision.message} : {}),
    ...(decision.behavior === 'deny' && decision.interrupt ? {interrupt: true} : {})}}};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [directory, provider, argument] = process.argv.slice(2);
  const read = name => {try {return JSON.parse(readFileSync(join(directory, name), 'utf8'));} catch {return null;}};
  try {
    const active = read('active.json'), started = read('started.json'), identity = read('identity.json');
    let input = argument ?? '';
    let envelopeTooLarge = false;
    if (provider !== 'codex') {
      for await (const chunk of process.stdin) {
        if (!envelopeTooLarge) {
          input += chunk;
          envelopeTooLarge = Buffer.byteLength(input, 'utf8') > MAX_HOOK_ENVELOPE_BYTES;
        }
      }
    }
    if (envelopeTooLarge) {
      process.exitCode = writeFailureEvent(directory, active, started, identity, HOOK_ENVELOPE_TOO_LARGE_ERROR) ? 0 : 1;
    } else {
      const payload = JSON.parse(input);
      const event = hookEvent(provider, payload, active, started, identity);
      if (event) {
        if (event.type === 'permission-required' && provider === 'claude-code' && payload.hook_event_name === 'PermissionRequest') {
          const decision = await waitForPermissionDecision(directory, payload, active, started, identity);
          const output = permissionDecisionOutput(decision);
          if (output) process.stdout.write(JSON.stringify(output));
          else writePrivate(join(directory, 'attention.json'), {...event, eventId: randomUUID(), at: Date.now()});
        } else {
          const body = {...event, eventId: randomUUID(), at: Date.now()};
          const name = event.type === 'started' ? 'started.json' : event.type === 'permission-required' ? 'attention.json' : 'event.json';
          const temporary = join(directory, `${name}.${process.pid}.tmp`);
          writeFileSync(temporary, JSON.stringify(body), {mode: 0o600}); renameSync(temporary, join(directory, name));
        }
      }
    }
  } catch {process.exitCode = 1;}
}
