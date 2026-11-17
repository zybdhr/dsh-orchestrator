// 只保留已执行工具的名称与能力分类；不把密码、请求正文或完整命令复制到工作流记录。
export const DSH_WRITE_TOOLS = Object.freeze(['write', 'edit', 'apply_patch', 'patch']);
/** DSH 原生后端没有参数级授权面；只读工作项无论身份如何配置都剔除写文件工具，bash 仍由写锁与产物审计约束。 */
export function dshAllowedTools(tools, access) {
  const names = Array.isArray(tools) ? tools : [];
  if (access === 'write') return names;
  return names.filter(name => !DSH_WRITE_TOOLS.includes(String(name).toLowerCase()));
}
export function toolEvidence(name, input) {
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\x00-\x1f]/.test(name)) return null;
  const command = typeof input?.command === 'string' ? input.command : typeof input?.cmd === 'string' ? input.cmd : '';
  const browser = /browser|playwright|puppeteer|chrome|computer|cdp|cua|浏览器/i.test(name)
    || /(?:^|[;&|\n]\s*|\s)(?:npx\s+)?(?:agent-browser|playwright|browser-use)\b/.test(command)
    || /(?:from\s+playwright|require\(['"](?:playwright|puppeteer)['"]\)|import.*from\s*['"](?:playwright|puppeteer)['"])/.test(command);
  return {name, input: browser ? {category:'browser'} : {}, confirmed: true};
}
export function isBrowserTool(tool) {
  if (tool?.confirmed === true && tool.input?.category === 'browser') return true;
  // 未带脱敏确认标记的工具记录不能证明工具真的执行过（例如仅“提出调用”），不当作证据。
  if (tool?.confirmed !== true || typeof tool.name !== 'string' || tool.name.length > 200) return false;
  let input = tool.input ?? tool.arguments;
  if (typeof input === 'string') {try {input = JSON.parse(input);} catch {input = {};}}
  return toolEvidence(tool?.name, input)?.input.category === 'browser';
}

export function isBrowserInteraction(tool) {
  if (typeof tool?.name !== 'string' || !isBrowserTool(tool)) return false;
  const name = tool.name.toLowerCase().split(/__|[/.]/).at(-1);
  return /^(?:dsh_|playwright_)?browser_(?:click|click_sequence|type|fill|fill_form|set_value|check|select|select_option|clear|key|press_key|drag|hover)$/.test(name);
}
