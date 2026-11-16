/** 编排会话工具档位由插件配置选择，在 Agent 创建时同步限制工具范围和调度提示。 */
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