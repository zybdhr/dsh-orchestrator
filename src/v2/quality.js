/**
 * 部分范围与覆盖矩阵逻辑改编自 NanmiCoder/dsh-agent-teams（MIT）。
 * Copyright (c) 2026 程序员阿江(Relakkes). 完整许可见 THIRD_PARTY_NOTICES.md。
 * 上游版本 c059636e541f9af644bded8a5e46cca0420c7451，src/quality-gates.ts。
 */
export const QUALITY_KINDS = ['requirements', 'planning', 'implementation', 'repair', 'verification', 'review', 'integration'];
const fail = message => {throw new Error(message);};
const text = value => typeof value === 'string' && value.trim() && value.length <= 4000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value);
export function stringList(value = [], label = '列表') {
  if (!Array.isArray(value) || value.length > 80 || !value.every(text)) fail(`${label}必须为最多 80 项的非空文本列表`);
  return [...new Set(value.map(item => item.trim()))];
}

export function normalizeWorkspacePath(path) {
  if (typeof path !== 'string' || /[\x00-\x1f]/.test(path)) return undefined;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('~') || /^[A-Za-z]:/.test(trimmed)) return undefined;
  const posix = trimmed.replaceAll('\\', '/');
  if (posix.startsWith('/')) return undefined;
  const parts = [];
  for (const part of posix.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return undefined;
    parts.push(part);
  }
  return parts.join('/');
}
export function pathMatchesScope(path, pattern) {
  const normalized = normalizeWorkspacePath(path), raw = pattern.trim().replaceAll('\\', '/');
  const scope = normalizeWorkspacePath(raw);
  if (normalized === undefined || scope === undefined) return false;
  return raw.endsWith('/') || raw === '.' ? !scope || normalized === scope || normalized.startsWith(`${scope}/`) : normalized === scope;
}
export function isDefaultExcludedPath(path) {
  const normalized = normalizeWorkspacePath(path);
  if (normalized === undefined) return false;
  const segments = normalized.split('/'), base = segments.at(-1) ?? '';
  return ['.git', '.dsh', '.agent-teams'].includes(segments[0]) || base === '.env' || base.startsWith('.env.') || segments.includes('secrets') || base.startsWith('id_rsa');
}
export function classifyChangedPath(path, inScope = [], outOfScope = []) {
  if (normalizeWorkspacePath(path) === undefined) return 'illegal';
  if (isDefaultExcludedPath(path) || outOfScope.some(pattern => pathMatchesScope(path, pattern))) return 'out_of_scope';
  if (inScope.some(pattern => pathMatchesScope(path, pattern))) return 'in_scope';
  return 'undeclared';
}
export function normalizeContract(raw, {draft = false} = {}) {
  if (raw == null || raw.kind === 'work') return null;
  if (typeof raw !== 'object' || Array.isArray(raw) || !QUALITY_KINDS.includes(raw.kind)) fail('工作合同类型无效');
  const sourceId = raw.sourceId ?? '';
  if (typeof sourceId !== 'string' || sourceId && !/^[A-Za-z0-9_-]{1,64}$/.test(sourceId)) fail('合同来源环节无效');
  const objective = raw.objective ?? '';
  if (typeof objective !== 'string' || objective.length > 4000) fail('合同目标无效或过长');
  const result = {kind: raw.kind, sourceId, objective, browser: raw.browser === true};
  for (const key of ['inScope', 'outOfScope', 'acceptance', 'verify', 'deliverables', 'coverageOf', 'reviewSources']) result[key] = stringList(Array.isArray(raw[key]) ? raw[key].filter(item => typeof item !== 'string' || item.trim()) : raw[key], key);
  for (const path of [...result.inScope, ...result.outOfScope, ...result.deliverables]) {
    if (normalizeWorkspacePath(path) === undefined || /[*?\[\]{}]/.test(path)) fail(`合同路径必须为项目相对文件或目录前缀（目录以 / 结尾）：${path}`);
  }
  // inScope 与 deliverables 会转成 CLI 写工具的逗号分隔规则；保存时就拒绝会破坏规则语法的字符。
  for (const path of [...result.inScope, ...result.deliverables]) {
    if (/[,'"()]/.test(path)) fail(`合同路径包含无法授予 CLI 写工具的字符：${path}`);
  }
  if (result.inScope.some(path => isDefaultExcludedPath(path))) fail('合同范围不能包含凭据、Git 或 DSH 状态路径');
  if (result.reviewSources.some(id => !/^[A-Za-z0-9_-]{1,64}$/.test(id))) fail('复审来源环节无效');
  if (!draft && !sourceId) {
    if (!objective.trim() || !result.acceptance.length) fail('工作合同必须包含目标及验收条目');
    if (['implementation', 'repair'].includes(raw.kind) && (!result.inScope.length || !result.verify.length)) fail('实现合同必须声明修改范围与验证命令');
  }
  if (!draft && raw.kind === 'review' && !result.reviewSources.length) fail('独立复审必须指定被审环节');
  return result;
}
export function resolveContract(node, run) {
  if (run.contractOverrides?.[node.id]) return normalizeContract(run.contractOverrides[node.id]);
  const base = node.contract;
  if (!base) return null;
  if (!base.sourceId) return normalizeContract(base);
  const source = run.nodes[base.sourceId];
  if (source?.state !== 'completed') fail(`合同来源 ${base.sourceId} 尚未完成或尚未确认`);
  const contracts = source.parsed?.data?.workContracts;
  const assigned = contracts && Object.hasOwn(contracts, node.id) ? contracts[node.id] : null;
  if (!assigned || typeof assigned !== 'object' || Array.isArray(assigned)) fail(`已确认计划缺少「${node.title}」的工作合同`);
  // Agent 只能填充工作内容；不能改写流程定义的合同类型、来源、浏览器与独立审查规则。
  const merged = normalizeContract({...base, ...Object.fromEntries(['objective', 'inScope', 'outOfScope', 'acceptance', 'verify', 'deliverables', 'coverageOf']
    .filter(key => assigned[key] !== undefined).map(key => [key, assigned[key]])), sourceId: ''});
  return {...merged, sourceId: base.sourceId};
}
const evidence = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 16000;

function browserCheckIssue(checks, acceptance) {
  if (!Array.isArray(checks) || !checks.length) return 'data.browserChecks 必须包含至少一条浏览器验收记录';
  const seen = new Set();
  for (const [index, check] of checks.entries()) {
    const row = `data.browserChecks[${index}]`;
    if (!check || typeof check !== 'object' || Array.isArray(check)) return `${row} 必须是验收记录对象`;
    const criterion = check.criterion ?? (acceptance.length === 1 ? acceptance[0] : undefined);
    if (!acceptance.includes(criterion) || seen.has(criterion)) return `${row}.criterion 必须对应一条尚未记录的验收要求`;
    seen.add(criterion);
    if (check.status === 'not_executed') {
      if (!evidence(check.evidence)) return `${row}.evidence 缺少未执行原因`;
      continue;
    }
    const url = check.url ?? check.address;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim()) || !URL.canParse(url)) return `${row}.url 必须是有效的 HTTP 或 HTTPS 地址`;
    const steps = Array.isArray(check.steps) ? check.steps : [check.steps];
    if (!steps.length || !steps.every(evidence)) return `${row}.steps 缺少实际操作步骤`;
    if (!evidence(check.evidence)) return `${row}.evidence 缺少验收证据`;
    if (!['passed', 'failed'].includes(check.status)) return `${row}.status 必须为 passed、failed 或 not_executed`;
  }
  const missing = acceptance.find(criterion => !seen.has(criterion));
  if (missing) return `data.browserChecks 缺少必验条目：${missing}`;
  return '';
}

/**
 * 格式级缺失清单：工作已完成、但回复缺少输出契约要求的必填字段。
 * 只包含"整理已有结果就能修复"的问题，供结果补正触发；
 * 业务结论（验收 failed、命令失败、verdict=needs_revision 等）不是格式问题，不在这里出现。
 * @param contract 工作合同（可为空；无合同时只检查 JSON 有效性与 evidence）。
 * @param parsed parseStructured 的结果。
 * @returns 字符串数组；为空表示没有格式级缺失。
 */
export function formatIssues(contract, parsed) {
  if (!parsed?.structured) return ['最终结果不是有效的 JSON 对象'];
  // 无合同环节只要求可解析的 JSON；字段要求由合同声明，不在这里凭空加码。
  if (!contract) return [];
  const data = parsed.data ?? {};
  const issues = [];
  if (!evidence(parsed.evidence)) issues.push('缺少 evidence 证据字段');
  if (!Array.isArray(data.acceptanceResults)) issues.push('缺少 data.acceptanceResults 验收结果列表');
  else for (const criterion of contract.acceptance) {
    const row = data.acceptanceResults.find(entry => entry?.criterion === criterion);
    if (!row) issues.push(`data.acceptanceResults 缺少验收条目：${criterion}`);
    else if (!['passed', 'failed'].includes(row.status)) issues.push(`验收条目状态无效（须为 passed/failed）：${criterion}`);
    else if (!evidence(row.evidence)) issues.push(`验收条目缺少证据：${criterion}`);
  }
  if (contract.verify.length) {
    if (!Array.isArray(data.commandsRun)) issues.push('缺少 data.commandsRun 验证命令记录');
    else for (const command of contract.verify) {
      const row = data.commandsRun.find(entry => entry?.command === command);
      if (!row) issues.push(`data.commandsRun 缺少验证命令：${command}`);
      else if (!['passed', 'failed'].includes(row.status)) issues.push(`验证命令状态无效（须为 passed/failed）：${command}`);
      else if (!evidence(row.evidence)) issues.push(`验证命令缺少证据：${command}`);
    }
  }
  if (['implementation', 'repair'].includes(contract.kind)) {
    if (!Array.isArray(data.changedPaths)) issues.push('缺少 data.changedPaths 修改清单');
    if (!Array.isArray(data.coverageOf)) issues.push('缺少 data.coverageOf 需求覆盖');
  }
  if (['requirements', 'review'].includes(contract.kind)) {
    if (!['pass', 'needs_revision', 'reject'].includes(data.verdict)) issues.push('缺少有效的 data.verdict（pass/needs_revision/reject）');
    if (data.findings !== undefined && !Array.isArray(data.findings)) issues.push('data.findings 必须是问题列表');
    if (contract.kind === 'review' && ['pass', 'needs_revision', 'reject'].includes(data.verdict)
      && data.approved !== (data.verdict === 'pass')) issues.push('data.approved 必须是与 verdict 一致的布尔值');
  }
  if (contract.kind === 'planning') {
    if (!Array.isArray(data.goalItems)) issues.push('缺少 data.goalItems 需求条目');
    if (!data.workContracts || typeof data.workContracts !== 'object' || Array.isArray(data.workContracts)) {
      issues.push('缺少 data.workContracts 工作合同分配');
    }
    if (!Array.isArray(data.deliverables)) issues.push('缺少 data.deliverables PRD 交付文件列表');
  }
  if (contract.browser) {
    const issue = browserCheckIssue(data.browserChecks, contract.acceptance);
    if (issue) issues.push(issue);
  }
  return issues;
}

function covered(required, rows, key) {
  return Array.isArray(rows) && rows.length <= 160 && rows.every(row => row && typeof row[key] === 'string' && row.status === 'passed' && evidence(row.evidence))
    && required.every(value => rows.filter(row => row[key] === value && row.status === 'passed').length === 1);
}
export function evaluateCompletion(contract, parsed, {changedPaths, browserInteractions = 0, planningTargets = [], artifactFiles = {}} = {}) {
  if (!contract) return {ok: true};
  const blockers = [], warnings = [], data = parsed?.data ?? {};
  if (!parsed?.structured) blockers.push('必须返回结构化结果');
  if (!evidence(parsed?.evidence)) blockers.push('缺少可核对的执行证据');
  if (!covered(contract.acceptance, data.acceptanceResults, 'criterion')) blockers.push('每条验收条件必须有对应的 passed 结果和证据，不能按条数冒充覆盖');
  if (contract.verify.length && !covered(contract.verify, data.commandsRun, 'command')) blockers.push('验证命令未逐项通过或缺少证据');
  const failedCommands = Array.isArray(data.commandsRun) ? data.commandsRun.filter(row => row?.status === 'failed' || row?.exitCode !== undefined && row.exitCode !== 0) : [];
  // 需求调查可交付“哪些尚未验证”；没有约定必验命令时，记录失败不等于宣称验收通过。
  const discovery = contract.kind === 'requirements' && !contract.verify.length && failedCommands.every(row =>
    typeof row.command === 'string' && row.command.trim() && row.status === 'failed' && evidence(row.evidence));
  if (failedCommands.length) {
    if (discovery) warnings.push(...failedCommands.map(row => `待验证：${row.command}；${row.evidence}`.slice(0,2000)));
    else blockers.push('存在验证失败的命令');
  }
  if (['implementation', 'repair'].includes(contract.kind)) {
    if (!Array.isArray(data.changedPaths) || !data.changedPaths.every(path => typeof path === 'string')) blockers.push('缺少 changedPaths 修改清单');
    for (const path of new Set([...(Array.isArray(data.changedPaths) ? data.changedPaths : []).filter(path => typeof path === 'string'), ...(changedPaths ?? [])])) {
      if (classifyChangedPath(path, contract.inScope, contract.outOfScope) !== 'in_scope') blockers.push(`修改超出已确认范围：${path}`);
    }
  }
  if (!['implementation', 'repair'].includes(contract.kind) && contract.inScope.length) {
    for (const path of changedPaths ?? []) if (classifyChangedPath(path, contract.inScope, contract.outOfScope) !== 'in_scope') blockers.push(`修改超出已确认范围：${path}`);
  }
  for (const path of contract.deliverables) {
    const key = normalizeWorkspacePath(path);
    if (!artifactFiles[key] || artifactFiles[key] === 'absent') blockers.push(`交付文件不存在或未能读取：${path}`);
  }
  if (contract.kind === 'planning' && planningTargets.length) {
    try {if (!stringList(data.goalItems, '需求条目').length) blockers.push('计划缺少需求条目 goalItems');} catch {blockers.push('计划的需求条目无效');}
    for (const node of planningTargets) {
      try {if (!data.workContracts?.[node.id]) fail('缺少合同'); normalizeContract({...node.contract, ...data.workContracts[node.id], kind: node.contract.kind, sourceId: ''});}
      catch (error) {blockers.push(`${node.title}：${error.message}`);}
    }
    if (!Array.isArray(data.deliverables) || !data.deliverables.length) blockers.push('计划缺少实际 PRD 交付文件');
    else for (const path of data.deliverables) {
      const key = normalizeWorkspacePath(path);
      if (key === undefined || !artifactFiles[key] || artifactFiles[key] === 'absent') blockers.push('PRD 交付文件不存在或不在可读取的合同范围内');
    }
  }
  let findings = [];
  if (['requirements', 'review'].includes(contract.kind)) {
    if (!['pass', 'needs_revision', 'reject'].includes(data.verdict)) blockers.push('必须明确 verdict=pass、needs_revision 或 reject');
    findings = Array.isArray(data.findings) ? data.findings : [];
    if (data.findings !== undefined && !Array.isArray(data.findings)) blockers.push('findings 必须为问题列表');
    const ids = new Set();
    for (const finding of findings) {
      if (!finding || !text(finding.id) || ids.has(finding.id) || !['low', 'medium', 'high', 'blocker'].includes(finding.severity) || !text(finding.problem) || !text(finding.requiredFix)) {
        blockers.push('审查问题必须有唯一 id、严重程度、问题和修复要求'); break;
      }
      ids.add(finding.id);
    }
    if (data.verdict === 'pass' && findings.some(f => ['high', 'blocker'].includes(f?.severity) && f?.resolved !== true)) blockers.push('仍有未解决的 high/blocker 问题，不能通过');
    if (['needs_revision', 'reject'].includes(data.verdict) && !findings.length) blockers.push('未通过时必须给出具体审查问题');
    if (contract.kind === 'review' && data.approved !== (data.verdict === 'pass')) blockers.push('approved 与审查结论不一致');
  }
  // 合法的未通过审查用于驱动返工；验收条目允许 failed，但必须逐条给出证据。
  const revision = ['needs_revision', 'reject'].includes(data.verdict) && contract.kind === 'review';
  if (revision && Array.isArray(data.acceptanceResults) && contract.acceptance.every(value => data.acceptanceResults.some(row => row?.criterion === value && ['passed', 'failed'].includes(row.status) && evidence(row.evidence)))) {
    const index = blockers.findIndex(message => message.startsWith('每条验收条件')); if (index >= 0) blockers.splice(index, 1);
  }
  if (revision && Array.isArray(data.commandsRun) && contract.verify.every(value => data.commandsRun.some(row => row?.command === value && ['passed', 'failed'].includes(row.status) && evidence(row.evidence)))) {
    for (let i = blockers.length - 1; i >= 0; i--) if (blockers[i].startsWith('验证命令') || blockers[i] === '存在验证失败的命令') blockers.splice(i, 1);
  }
  if (contract.browser) {
    const issue = browserCheckIssue(data.browserChecks, contract.acceptance);
    if (issue) blockers.push(issue);
    else {
      const unexecuted = data.browserChecks.some(check => check.status === 'not_executed');
      if (unexecuted) blockers.push('存在未执行的必验浏览器用例');
      else {
        if (browserInteractions < data.browserChecks.length) blockers.push('成功执行的浏览器交互次数少于必验用例数');
        if ((data.verdict ?? 'pass') === 'pass' && data.browserChecks.some(check => check.status === 'failed')) blockers.push('浏览器用例未全部通过');
      }
    }
  }
  return {ok: !blockers.length, blockers, warnings, verdict: data.verdict ?? 'pass', findings};
}

/** 来源：上游 buildCoverageMatrix；按本项目状态名和当前有效环节投影。 */
export function buildCoverageMatrix(goalItems, tasks) {
  return goalItems.map(goalItem => {
    const covering = tasks.filter(item => item.coverageOf?.includes(goalItem)), taskIds = covering.map(item => item.id);
    if (!covering.length) return {goal_item: goalItem, task_ids: taskIds, status: 'missing'};
    if (covering.some(item => ['failed', 'cancelled', 'blocked'].includes(item.status))) return {goal_item: goalItem, task_ids: taskIds, status: 'blocked'};
    return {goal_item: goalItem, task_ids: taskIds, status: covering.every(item => item.status === 'completed') ? 'passed' : 'in_progress'};
  });
}
