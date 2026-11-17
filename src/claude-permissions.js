import {grantsFullWriteAccess} from './permission-context.js';

export function claudePermissionMode({writeAccess = false, permissionContext} = {}) {
  if (!writeAccess) return 'dontAsk';
  return grantsFullWriteAccess(permissionContext) ? 'bypassPermissions' : 'acceptEdits';
}

/** 文件读取与状态检查不需要写权限；测试工具按任务声明追加。 */
export const CLAUDE_READ_TOOLS = Object.freeze([
  'Read', 'Glob', 'Grep', 'Bash(git status:*)', 'Bash(git diff:*)',
  'Bash(docker ps:*)', 'Bash(docker compose ps:*)', 'Bash(docker-compose ps:*)',
]);
export const CLAUDE_WRITE_TOOLS = Object.freeze([
  ...CLAUDE_READ_TOOLS, 'Edit', 'Write',
  'Bash(uv run pytest:*)', 'Bash(uv run python:*)', 'Bash(uv --version)',
  'Bash(npx tsc:*)', 'Bash(npx oxlint:*)',
]);
export const VERIFICATION_TOOLS = Object.freeze({
  pytest: ['Bash(uv run pytest:*)'],
  typescript: ['Bash(npx tsc:*)'],
});
/** 把合同 inScope/交付路径转成 Claude 的 Edit(path)/Write(path) 规则；无法安全转换时宁可失败，不静默扩大写权限。 */
export function scopedClaudeWriteRules(scope) {
  if (!Array.isArray(scope) || !scope.length) return null;
  const rules = new Set();
  for (const raw of scope) {
    const path = String(raw ?? '').trim().replaceAll('\\', '/');
    if (path === '.' || path === './') return null; // 全项目范围无法收窄，维持整目录授权语义
    if (!path || path.startsWith('/') || path.includes('..') || /^[A-Za-z]:/.test(path)
      || /[\x00-\x1f,"'()*?[\]{}]/.test(path)) {
      throw new Error(`合同修改范围无法安全转换为 Claude 工具规则：${raw}`);
    }
    const base = path.replace(/\/+$/, '');
    rules.add(path.endsWith('/') ? `${base}/**` : base);
  }
  return rules.size ? [...rules] : null;
}
export function withClaudeTools(spec, {writeAccess = false, verification = [], scope, permissionMode} = {}) {
  const index = spec.argv?.indexOf('--permission-mode') ?? -1;
  const mode = index >= 0 ? spec.argv[index + 1] : undefined;
  const expected = permissionMode ?? (writeAccess ? 'acceptEdits' : undefined);
  if (index < 0 || (expected && mode !== expected)) throw new Error('Claude Code 参数接口发生变化，拒绝忽略权限设置');
  if (spec.argv.includes('--allowedTools') || spec.argv.includes('--allowed-tools')) throw new Error('Claude Code 已设置工具许可，需要核对原生接口后合并');
  if (!Array.isArray(verification) || verification.some(v => !Object.hasOwn(VERIFICATION_TOOLS, v))) throw new Error('未知验证工具');
  const writeRules = scopedClaudeWriteRules(scope);
  if (writeAccess && mode === 'bypassPermissions') {
    const argv = spec.argv.includes('--dangerously-skip-permissions')
      ? [...spec.argv]
      : [...spec.argv, '--dangerously-skip-permissions'];
    return {...spec, argv};
  }
  // 收窄只替换 Edit/Write 本体；测试命令类 Bash 授权与未收窄写任务保持一致。
  const base = writeAccess
    ? (writeRules
      ? [...CLAUDE_READ_TOOLS, ...writeRules.flatMap(rule => [`Edit(${rule})`, `Write(${rule})`]), ...CLAUDE_WRITE_TOOLS.filter(tool => !CLAUDE_READ_TOOLS.includes(tool) && tool !== 'Edit' && tool !== 'Write')]
      : CLAUDE_WRITE_TOOLS)
    : CLAUDE_READ_TOOLS;
  const tools = [...new Set([...base, ...verification.flatMap(v => VERIFICATION_TOOLS[v])])];
  return {...spec, argv: [...spec.argv, '--allowedTools', tools.join(',')]};
}
export const withClaudeWriteTools = spec => withClaudeTools(spec, {writeAccess:true});
