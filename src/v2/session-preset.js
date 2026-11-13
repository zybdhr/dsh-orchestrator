/**
 * 编排会话（会话里那个中转/监控 Agent）的工具档位。
 *
 * 档位由组合层的三条 Agent 预设声明（cordis.patch.yml）：
 *   orchestrator       只读监控（默认）
 *   orchestrator-write 额外放行 write/edit
 *   orchestrator-full  再额外放行 bash
 * 预设把 sessionTools 传给 dsh-local-orchestrator/tools，守卫与提示词据此放行。
 */
export const SESSION_TOOL_MODES = Object.freeze(['monitor', 'write', 'full']);
export const SESSION_TOOL_LABELS = Object.freeze({
  monitor: '只读监控',
  write: '可写文件',
  full: '可写并可执行命令',
});
export const ORCHESTRATOR_PRESET_IDS = Object.freeze({
  monitor: 'orchestrator',
  write: 'orchestrator-write',
  full: 'orchestrator-full',
});

export function normalizeSessionTools(value) {
  return SESSION_TOOL_MODES.includes(value) ? value : 'monitor';
}

/** 会话预设 id 是否属于编排模式的任一档位。 */
export function isOrchestratorPreset(id) {
  return typeof id === 'string' && id.startsWith('orchestrator');
}