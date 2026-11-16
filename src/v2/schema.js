import {EFFORTS, normalizeModelsConfig} from '../native-models.js';
import {normalizeContract} from './quality.js';

export const LIMITS = Object.freeze({name: 200, prompt: 24000, text: 8000, nodes: 64, edges: 128, branches: 8, bindings: 8, duties: 2000, output: 16000});
export const MODEL_BACKENDS = Object.freeze(['dsh', 'codex', 'claude-code']);
export const NODE_TYPES = Object.freeze(['start', 'stage', 'condition', 'join', 'loop', 'end']);
export const NODE_STATES = Object.freeze(['pending', 'running', 'waiting', 'completed', 'skipped', 'blocked', 'failed', 'interrupted', 'cancelled']);
export const RUN_STATES = Object.freeze(['pending', 'running', 'paused', 'blocked', 'completed', 'failed', 'cancelled']);
export const CONDITION_OPS = Object.freeze(['eq', 'ne', 'includes', 'not_includes', 'gt', 'gte', 'lt', 'lte', 'truthy', 'falsy', 'exists']);
export const ACCESS = Object.freeze(['read', 'write']);

export const assert = (ok, message) => {if (!ok) throw new Error(message);};
export const clone = value => structuredClone(value);
export const now = () => new Date().toISOString();
export const bounded = (value, limit = LIMITS.output) => String(value ?? '').slice(0, limit);
const plainText = (value, limit, label, {required = false} = {}) => {
  assert(typeof value === 'string' && value.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value), `${label}无效或过长`);
  if (required) assert(value.trim().length > 0, `${label}不能为空`);
  return value;
};
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value);
const position = value => Number.isFinite(value) && Math.abs(value) <= 100000;
const unique = values => new Set(values).size === values.length;

export function normalizeModel(input, label = '模型') {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const backend = source.backend ?? 'dsh';
  assert(MODEL_BACKENDS.includes(backend), `${label}后端无效`);
  const provider = typeof source.provider === 'string' && source.provider.length <= 200 && !/[\x00-\x1f]/.test(source.provider) ? source.provider : '';
  const model = typeof source.model === 'string' && source.model.length <= 200 && !/[\x00-\x1f]/.test(source.model) ? source.model : '';
  const alias = typeof source.alias === 'string' && source.alias.length <= 200 && /^[a-z0-9][a-z0-9._-]*$/i.test(source.alias) ? source.alias : '';
  const effort = typeof source.reasoningEffort === 'string' && source.reasoningEffort.length <= 50 && !/[\x00-\x1f]/.test(source.reasoningEffort) ? source.reasoningEffort : '';
  if (backend !== 'dsh' && effort && !EFFORTS[backend]?.includes(effort)) throw new Error(`${label}推理强度不受 ${backend} 支持`);
  return {backend, provider, model, alias, reasoningEffort: effort};
}

export function normalizeTools(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const dsh = Array.isArray(source.dsh) ? [...new Set(source.dsh.filter(name => typeof name === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(name)))] : [];
  assert(dsh.length <= 200, 'DSH 工具数量过多');
  const claude = source.claude && typeof source.claude === 'object' ? source.claude : {};
  const access = ACCESS.includes(claude.access) ? claude.access : 'read';
  const verification = Array.isArray(claude.verification) ? [...new Set(claude.verification.filter(v => ['pytest', 'typescript'].includes(v)))] : [];
  return {dsh, claude: {access, verification}, codex: {}};
}

/**
 * 身份使用的 DSH Agent 预设：空字符串表示继承父会话当前预设，
 * 其余为宿主的预设 id。预设决定 Agent 作用域内的工具与提示词段落。
 */
export function normalizePreset(value) {
  const preset = typeof value === 'string' ? value.trim() : '';
  assert(preset.length <= 120 && /^[A-Za-z0-9_.:-]*$/.test(preset), '身份 DSH 预设无效');
  return preset;
}

export function identityPrompt(identity) {
  const responsibility = String(identity?.responsibility ?? '').trim();
  const prompt = String(identity?.prompt ?? '').trim();
  if (!responsibility || prompt.includes(responsibility)) return prompt;
  if (!prompt || responsibility.includes(prompt)) return responsibility;
  return `${responsibility}\n\n${prompt}`;
}

export function normalizeIdentity(input, previous) {
  assert(input && typeof input === 'object' && !Array.isArray(input), '身份必须为对象');
  const id = input.id ?? previous?.id;
  assert(id === undefined || safeId(id), '身份 id 无效');
  const name = plainText(input.name ?? previous?.name ?? '', LIMITS.name, '身份名称', {required: true}).trim();
  const content = input.responsibility !== undefined
    ? identityPrompt({responsibility: plainText(input.responsibility, 4000, '身份提示词'),
      prompt: plainText(input.prompt ?? previous?.prompt ?? '', LIMITS.prompt, '身份提示词')})
    : input.prompt ?? identityPrompt(previous);
  const prompt = plainText(content, LIMITS.prompt, '身份提示词', {required: true}).trim();
  const model = normalizeModel(input.model ?? previous?.model, `身份 ${name} 模型`);
  const tools = normalizeTools(input.tools ?? previous?.tools);
  const preset = normalizePreset(input.preset ?? previous?.preset ?? '');
  const at = now();
  return {version: 2, id: id ?? cryptoRandomId(), name, prompt, model, preset, tools,
    createdAt: previous?.createdAt ?? at, updatedAt: at};
}

function cryptoRandomId() {return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;}

export function normalizeBinding(input, identityIds, label) {
  const source = input && typeof input === 'object' ? input : {};
  assert(safeId(source.identityId), `${label}缺少身份`);
  assert(identityIds.has(source.identityId), `${label}引用了不存在的身份`);
  return {identityId: source.identityId, duties: plainText(source.duties ?? '', LIMITS.duties, `${label}分工`),
    access: ACCESS.includes(source.access) ? source.access : 'read'};
}

const compactNodeLabels = {'需求澄清 · 用户确认': '需求澄清', 'PRD 与任务拆解 · 用户确认': '方案设计',
    '实现与验收 · 最多三轮': '实现与验收', '分配前后端任务': '分配任务',
    '汇合前后端成果': '成果汇合', '真实浏览器验收': '浏览器验收', '验收通过 · 交付': '验收'};

export function workflowNodeShortTitle(node) {
  const title = String(node.title ?? '').trim();
  const suggested = (typeof node.shortTitle === 'string' && node.shortTitle.trim()) || (node.type === 'start' ? '开始' : Object.hasOwn(compactNodeLabels, title)
    ? compactNodeLabels[title] : title.split(/\s+·\s+/u)[0]);
  const characters = Array.from(suggested);
  return characters.length > 10 ? characters.slice(0, 9).join('') + '…' : suggested;
}

export function validateWorkflow(input, identities, {draft = false} = {}) {
  assert(input && typeof input === 'object' && !Array.isArray(input), '工作流必须为对象');
  const id = input.id;
  assert(id === undefined || safeId(id), '工作流 id 无效');
  const name = plainText(input.name ?? '', LIMITS.name, '工作流名称', {required: true}).trim();
  const description = plainText(input.description ?? '', 4000, '工作流说明');
  const identityIds = new Set(identities.map(item => item.id));
  assert(Array.isArray(input.nodes) && (draft || input.nodes.length > 0) && input.nodes.length <= LIMITS.nodes, `环节数量必须为 1–${LIMITS.nodes}`);
  const declaredIds = new Set();
  for (const raw of input.nodes) {
    assert(raw && safeId(raw.id) && !declaredIds.has(raw.id), '节点 id 只能使用字母、数字、下划线和横线且不可重复');
    declaredIds.add(raw.id);
  }
  const nodeIds = new Set();
  const nodes = input.nodes.map((raw, index) => {
    assert(raw && typeof raw === 'object', `第 ${index + 1} 个节点无效`);
    assert(safeId(raw.id) && !nodeIds.has(raw.id), '节点 id 只能使用字母、数字、下划线和横线且不可重复');
    nodeIds.add(raw.id);
    assert(NODE_TYPES.includes(raw.type), `${raw.id} 节点类型无效`);
    if (draft) for (const field of ['sourceId', 'coordinatorIdentityId', 'summaryIdentityId', 'bodyEntryId', 'exitSourceId', 'defaultBranchId']) {
      assert(raw[field] === undefined || raw[field] === '' || safeId(raw[field]), `${raw.id} ${field} 标识无效`);
    }
    const title = plainText(raw.title ?? '', LIMITS.name, `${raw.id} 标题`, {required: true}).trim();
    const x = Number.isFinite(raw.x) ? raw.x : 80, y = Number.isFinite(raw.y) ? raw.y : 80;
    assert(position(x) && position(y), `${raw.id} 坐标无效`);
    const shortTitle = workflowNodeShortTitle({type: raw.type, title,
      shortTitle: typeof raw.shortTitle === 'string' ? raw.shortTitle : undefined});
    const base = {id: raw.id, type: raw.type, title, shortTitle, x, y};
    if (raw.type === 'stage') {
      const bindings = raw.identities ?? [];
      assert(Array.isArray(bindings) && bindings.length <= LIMITS.bindings, `${title} 身份绑定过多`);
      const seen = new Set();
      const normalized = bindings.map((b, i) => {
        const item = draft ? {identityId: plainText(b.identityId ?? '', 64, `${title} 身份`),
          duties: plainText(b.duties ?? '', LIMITS.duties, `${title} 分工`), access: ACCESS.includes(b.access) ? b.access : 'read'}
          : normalizeBinding(b, identityIds, `${title} 第 ${i + 1} 个身份`);
        assert(!seen.has(item.identityId), `${title} 重复绑定同一身份`); seen.add(item.identityId);
        return item;
      });
      const autoSplit = raw.autoSplit === true;
      assert(draft || !(autoSplit && normalized.length), `${title} 不能同时使用显式身份与自动拆分`);
      assert(draft || autoSplit || normalized.length > 0, `${title} 缺少负责身份`);
      assert(draft || !autoSplit || safeId(raw.coordinatorIdentityId) && identityIds.has(raw.coordinatorIdentityId), `${title} 自动拆分缺少协调身份`);
      assert(draft || raw.summaryIdentityId === '' || raw.summaryIdentityId === undefined || safeId(raw.summaryIdentityId) && identityIds.has(raw.summaryIdentityId), `${title} 汇总身份无效`);
      const maxItems = Number.isInteger(raw.maxItems) ? raw.maxItems : 6;
      assert(maxItems >= 1 && maxItems <= 12, `${title} 工作项上限必须为 1–12`);
      const maxConcurrency = Number.isInteger(raw.maxConcurrency) ? raw.maxConcurrency : 1;
      assert(maxConcurrency >= 1 && maxConcurrency <= 4, `${title} 环节并发上限必须为 1–4`);
      const req = raw.requirements && typeof raw.requirements === 'object' ? raw.requirements : {};
      const modelOverride = raw.modelOverride && typeof raw.modelOverride === 'object' && raw.modelOverride.backend
        ? normalizeModel(raw.modelOverride, `${title} 模型覆盖`) : null;
      return {...base, identities: normalized, autoSplit, coordinatorIdentityId: autoSplit ? raw.coordinatorIdentityId : '',
        summaryIdentityId: raw.summaryIdentityId || '', maxItems, maxConcurrency, modelOverride, requireConfirmation: raw.requireConfirmation === true,
        contract: normalizeContract(raw.contract, {draft}),
        executionMode: 'protocol',
        requirements: {input: plainText(req.input ?? '', LIMITS.text, `${title} 输入要求`),
          output: plainText(req.output ?? '', LIMITS.text, `${title} 输出要求`),
          completion: plainText(req.completion ?? '', 4000, `${title} 完成条件`)}};
    }
    if (raw.type === 'condition') {
      assert(draft || safeId(raw.sourceId) && declaredIds.has(raw.sourceId) && raw.sourceId !== raw.id, `${title} 判断来源无效`);
      assert(Array.isArray(raw.branches) && raw.branches.length > 0 && raw.branches.length <= LIMITS.branches, `${title} 分支数量无效`);
      const branchIds = new Set();
      const branches = raw.branches.map((branch, i) => {
        assert(branch && safeId(branch.id) && !branchIds.has(branch.id), `${title} 分支 id 无效或重复`); branchIds.add(branch.id);
        return {id: branch.id, label: plainText(branch.label ?? `分支 ${i + 1}`, 120, `${title} 分支标签`, {required: true}).trim(),
          path: plainText(branch.path ?? '', 200, `${title} 分支字段`),
          op: CONDITION_OPS.includes(branch.op) ? branch.op : 'eq',
          value: branch.value === undefined ? '' : (typeof branch.value === 'string' || typeof branch.value === 'boolean' || typeof branch.value === 'number' ? branch.value : '')};
      });
      assert(draft || branchIds.has(raw.defaultBranchId), `${title} 必须指定明确的默认分支`);
      const defaultBranch = branches.find(branch => branch.id === raw.defaultBranchId);
      assert(draft || defaultBranch, `${title} 默认分支无效`);
      for (const branch of branches) if (!draft && branch.id !== raw.defaultBranchId) assert(branch.path.trim(), `${title} 条件分支 ${branch.label} 缺少字段路径`);
      return {...base, sourceId: raw.sourceId, branches, defaultBranchId: raw.defaultBranchId};
    }
    if (raw.type === 'loop') {
      assert(draft || safeId(raw.bodyEntryId), `${title} 缺少循环体入口`);
      assert(draft || safeId(raw.exitSourceId), `${title} 缺少退出判断来源`);
      assert(Number.isInteger(raw.maxIterations) && raw.maxIterations >= 1 && raw.maxIterations <= 5, `${title} 最大次数必须为 1–5`);
      const maxIterations = raw.maxIterations;
      assert(CONDITION_OPS.includes(raw.exitOp), `${title} 退出条件无效`);
      return {...base, bodyEntryId: raw.bodyEntryId, exitSourceId: raw.exitSourceId,
        exitPath: plainText(raw.exitPath ?? '', 200, `${title} 退出字段`, {required: true}),
        exitOp: raw.exitOp, exitValue: raw.exitValue === undefined ? true : raw.exitValue, maxIterations};
    }
    return base;
  });
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  for (const node of nodes) {
    if (!draft && node.type === 'stage' && node.contract) {
      for (const id of [node.contract.sourceId, ...node.contract.reviewSources].filter(Boolean)) {
        assert(id !== node.id && nodeMap.get(id)?.type === 'stage', `${node.title} 的合同或复审来源必须是其他工作环节`);
      }
      if (node.contract.kind === 'review' && !node.autoSplit) for (const id of node.contract.reviewSources) {
        const source = nodeMap.get(id);
        if (!source.autoSplit) assert(!node.identities.some(reviewer => source.identities.some(worker => worker.identityId === reviewer.identityId)), `${node.title} 必须使用独立身份，不能让实现者批准自己的成果`);
      }
    }
    if (!draft && node.type === 'loop') {
      assert(nodeMap.has(node.bodyEntryId) && nodeMap.get(node.bodyEntryId).type !== 'loop', `${node.title} 循环体入口无效`);
      assert(nodeMap.has(node.exitSourceId) && node.exitSourceId !== node.id, `${node.title} 退出判断来源无效`);
    }
  }
  assert(Array.isArray(input.edges) && input.edges.length <= LIMITS.edges, '连线格式无效');
  const edgeIds = new Set();
  const edges = input.edges.map(raw => {
    assert(raw && safeId(raw.id) && !edgeIds.has(raw.id), '连线 id 无效或重复'); edgeIds.add(raw.id);
    assert(safeId(raw.from) && safeId(raw.to) && nodeMap.has(raw.from) && nodeMap.has(raw.to), `连线 ${raw.id} 端点无效`);
    assert(raw.from !== raw.to, `连线 ${raw.id} 不能连接自身`);
    return {id: raw.id, from: raw.from, to: raw.to, ...(typeof raw.branchId === 'string' && raw.branchId ? {branchId: raw.branchId} : {})};
  });
  assert(new Set(edges.map(e => `${e.from}:${e.to}:${e.branchId ?? ''}`)).size === edges.length, '存在重复连线');
  for (const edge of edges) {
    const from = nodeMap.get(edge.from);
    if (!draft && from.type === 'condition') {
      assert(edge.branchId && from.branches.some(b => b.id === edge.branchId), `条件节点 ${from.title} 的连线缺少有效分支`);
    } else if (!draft) assert(!edge.branchId, `非条件节点 ${from.title} 的连线不能带分支`);
  }
  for (const node of nodes) {
    if (!draft && node.type === 'condition') {
      for (const branch of node.branches) assert(edges.some(edge => edge.from === node.id && edge.branchId === branch.id),
        `条件节点 ${node.title} 的分支 ${branch.label} 没有目标`);
    }
  }
  assert(draft || nodes.filter(node => node.type === 'end').length > 0, '工作流至少需要一个结束节点');
  if (!draft) {
    const graph = compileWorkflow({nodes, edges});
    assert(nodes.filter(node => node.type === 'start').length <= 1, '流程最多包含一个开始节点');
    for (const node of nodes) {
      if (node.type === 'start') assert(!edges.some(edge => edge.to === node.id), '开始节点不能有上游');
      for (const source of [node.contract?.sourceId, ...(node.contract?.reviewSources ?? [])].filter(Boolean)) {
        const visited = new Set(), pending = [source];
        const forward = edges.filter(edge => !graph.returnEdges.has(edge.id));
        while (pending.length) {const id = pending.pop(); if (visited.has(id)) continue; visited.add(id); pending.push(...forward.filter(edge => edge.from === id).map(edge => edge.to));}
        assert(visited.has(node.id), `${node.title} 的合同/审查来源必须位于其上游`);
      }
    }
  }
  const viewport = input.viewport && typeof input.viewport === 'object' ? input.viewport : {};
  return {version: 2, id: id ?? cryptoRandomId(), name, description, nodes, logic: plainText(input.logic ?? '', 8000, '流程逻辑'),
    edges, viewport: {x: Number.isFinite(viewport.x) ? viewport.x : 0, y: Number.isFinite(viewport.y) ? viewport.y : 0,
      scale: Number.isFinite(viewport.scale) && viewport.scale >= 0.25 && viewport.scale <= 2.5 ? viewport.scale : 1},
    createdAt: input.createdAt ?? now(), updatedAt: now()};
}

/** 区分主图、循环体与返回边，验证无普通环及跨界连线。 */
export function compileWorkflow(workflow) {
  const nodes = new Map(workflow.nodes.map(node => [node.id, node]));
  const loops = workflow.nodes.filter(node => node.type === 'loop');
  const bodySets = new Map(), bodyEntries = new Map(), returnEdges = new Set(), loopOfNode = new Map(), loopEntryEdge = new Map();
  for (const loop of loops) {
    const region = new Set(), stack = [loop.bodyEntryId];
    while (stack.length) {
      const id = stack.pop();
      if (region.has(id) || id === loop.id) continue;
      region.add(id);
      for (const edge of workflow.edges) {
        if (edge.from !== id || edge.to === loop.id) continue;
        if (nodes.get(edge.to).type === 'loop') throw new Error(`循环 ${loop.title} 内不支持嵌套循环`);
        stack.push(edge.to);
      }
    }
    assert(region.size > 0, `循环 ${loop.title} 的循环体为空`);
    for (const id of region) {
      if (loopOfNode.has(id)) throw new Error(`节点 ${nodes.get(id).title} 属于多个循环体`);
      loopOfNode.set(id, loop.id);
    }
    bodySets.set(loop.id, region);
    bodyEntries.set(loop.id, loop.bodyEntryId);
  }
  const mainNodes = new Set([...nodes.keys()].filter(id => !loopOfNode.has(id)));
  const normalEdges = [];
  for (const edge of workflow.edges) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    const fromBody = loopOfNode.has(edge.from), toBody = loopOfNode.has(edge.to);
    if (from.type === 'loop' && toBody) {
      const region = bodySets.get(from.id);
      assert(edge.to === from.bodyEntryId && region?.has(edge.to), `循环 ${from.title} 只能连接到自身循环体入口`);
      assert(!loopEntryEdge.has(from.id), `循环 ${from.title} 重复的循环体入口连线`);
      loopEntryEdge.set(from.id, edge); continue;
    }
    if (to.type === 'loop' && fromBody) {
      assert(loopOfNode.get(edge.from) === to.id, `连线 ${edge.id} 连接了其他循环体`);
      returnEdges.add(edge.id); continue;
    }
    if (fromBody !== toBody) throw new Error(`连线 ${edge.id} 跨越了循环体边界`);
    if (fromBody && loopOfNode.get(edge.from) !== loopOfNode.get(edge.to)) throw new Error(`连线 ${edge.id} 跨越了循环体边界`);
    normalEdges.push(edge);
  }
  for (const loop of loops) {
    assert(loopEntryEdge.has(loop.id), `循环 ${loop.title} 缺少循环体入口连线`);
    assert([...returnEdges].some(id => workflow.edges.find(e => e.id === id).to === loop.id), `循环 ${loop.title} 缺少返回入口`);
  }
  const incoming = new Map(), outgoing = new Map();
  for (const id of nodes.keys()) {incoming.set(id, []); outgoing.set(id, []);}
  for (const edge of normalEdges) {outgoing.get(edge.from).push(edge); incoming.get(edge.to).push(edge);}
  const entries = [...mainNodes].filter(id => incoming.get(id).length === 0);
  assert(entries.length > 0, '工作流没有入口节点');
  // 主图与各循环体分别检测普通环。
  const detect = (ids, label) => {
    const visiting = new Set(), visited = new Set();
    const visit = id => {
      assert(!visiting.has(id), `${label}存在环：${nodes.get(id).title}`);
      if (visited.has(id)) return;
      visiting.add(id);
      for (const edge of outgoing.get(id)) if (ids.has(edge.to)) visit(edge.to);
      visiting.delete(id); visited.add(id);
    };
    for (const id of ids) visit(id);
  };
  detect(mainNodes, '工作流');
  for (const [loopId, region] of bodySets) detect(region, `循环 ${nodes.get(loopId).title} 的循环体`);
  // 所有节点都必须可达，避免保存后出现永远不执行的孤立环节。
  const reach = new Set();
  const queue = [...entries];
  while (queue.length) {
    const id = queue.shift();
    if (reach.has(id)) continue;
    reach.add(id);
    for (const edge of outgoing.get(id)) queue.push(edge.to);
  }
  for (const id of mainNodes) assert(reach.has(id), `节点 ${nodes.get(id).title} 不可达`);
  for (const [loopId, region] of bodySets) {
    const seen = new Set([loopId]), pending = [nodes.get(loopId).bodyEntryId];
    while (pending.length) {
      const id = pending.shift();
      if (seen.has(id) || !region.has(id)) continue;
      seen.add(id);
      for (const edge of outgoing.get(id)) pending.push(edge.to);
    }
    for (const id of region) assert(seen.has(id), `循环 ${nodes.get(loopId).title} 内节点 ${nodes.get(id).title} 不可达`);
  }
  return {nodes, mainNodes, bodySets, loopOfNode, bodyEntries, returnEdges, normalEdges, incoming, outgoing, entries};
}

export function readPath(root, path) {
  if (!path) return {found: false};
  let value = root;
  for (const part of String(path).split('.').filter(Boolean)) {
    if (value === null || value === undefined) return {found: false};
    if (Array.isArray(value) && /^\d+$/.test(part)) value = value[Number(part)];
    else if (typeof value === 'object' && Object.hasOwn(value, part)) value = value[part];
    else return {found: false};
  }
  return {found: true, value};
}

export function evaluateBranch(result, branch) {
  if (branch.op === 'exists') {
    const {found, value} = readPath(result, branch.path);
    return {ok: true, matched: found && value !== null && value !== undefined && value !== ''};
  }
  const {found, value} = readPath(result, branch.path);
  if (!found) return {ok: false, reason: `条件字段不存在：${branch.path}`};
  const expected = branch.value;
  switch (branch.op) {
    case 'eq': return {ok: true, matched: compare(value) === compare(expected)};
    case 'ne': return {ok: true, matched: compare(value) !== compare(expected)};
    case 'includes': return {ok: true, matched: String(value).includes(String(expected))};
    case 'not_includes': return {ok: true, matched: !String(value).includes(String(expected))};
    case 'truthy': return {ok: true, matched: Boolean(value)};
    case 'falsy': return {ok: true, matched: !value};
    case 'gt': case 'gte': case 'lt': case 'lte': {
      const left = Number(value), right = Number(expected);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return {ok: false, reason: `条件字段 ${branch.path} 不是可比较的数值`};
      const matched = branch.op === 'gt' ? left > right : branch.op === 'gte' ? left >= right : branch.op === 'lt' ? left < right : left <= right;
      return {ok: true, matched};
    }
    default: return {ok: false, reason: `不支持的条件操作：${branch.op}`};
  }
}
const compare = value => typeof value === 'boolean' || typeof value === 'number' ? String(value) : String(value ?? '');

export function selectBranch(condition, result) {
  for (const branch of condition.branches) {
    if (branch.id === condition.defaultBranchId) continue;
    const evaluation = evaluateBranch(result, branch);
    if (!evaluation.ok) return {ok: false, reason: evaluation.reason};
    if (evaluation.matched) return {ok: true, branchId: branch.id};
  }
  return {ok: true, branchId: condition.defaultBranchId};
}

/**
 * 修复模型输出的轻微 JSON 瑕疵，避免整条流程因解析失败阻塞。
 *
 * 实测常见形态：一个完整对象后面多出碎片，例如
 *   {"status":"ok","data":{"approved":true},"evidence":"..."}  ← 提前闭合后又续写
 * 或数组多闭合一层。只做结构层面的修补（取最长合法前缀、删除多余闭合、补全结尾），
 * 不猜测任何字段值；能解析出的对象原样返回，解析器的天真行为保持不变。
 * @param text 候选 JSON 文本。
 * @returns {{value: object, strategy: string}|undefined} 修复结果与所用策略。
 */
function repairObjectJson(text) {
  const asObject = value => {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
    } catch { return undefined; }
  };
  const direct = asObject(text);
  if (direct) return {value: direct, strategy: 'direct', consumed: text.length};

  // 扫描字符串外的括号，得到候选闭合位置（每个顶层对象真正结束的地方）。
  const closings = [];
  const stack = [];
  let inString = false, escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {inString = true; continue;}
    if (char === '{' || char === '[') stack.push(char);
    else if (char === '}' || char === ']') {
      stack.pop();
      if (stack.length === 0) closings.push(index);
    }
  }
  // 策略一：取最长的合法前缀（尾部碎片直接丢弃）。
  for (const index of closings.slice().reverse()) {
    const parsed = asObject(text.slice(0, index + 1));
    if (parsed) return {value: parsed, strategy: 'prefix', consumed: index + 1};
  }
  // 策略二：删掉多余的闭合符号，再整体重试。
  for (let index = text.length - 1; index > 0; index--) {
    const char = text[index];
    if (char !== '}' && char !== ']') continue;
    const parsed = asObject(text.slice(0, index) + text.slice(index + 1));
    if (parsed) return {value: parsed, strategy: 'drop-bracket', consumed: text.length - 1};
  }
  // 策略三：输出被截断，补全未闭合的括号。
  if (stack.length) {
    const tail = stack.slice().reverse().map(char => char === '{' ? '}' : ']').join('');
    const parsed = asObject(inString ? `${text}"${tail}` : text + tail);
    if (parsed) return {value: parsed, strategy: 'close-open', consumed: text.length};
  }
  return undefined;
}

export function parseStructured(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return {structured: false, summary: '', data: {}, status: 'ok', raw};
  // 输出契约要求裸 JSON，但 Agent 常把结果包进散文或代码围栏；按信号从强到弱尝试，全部失败仍按未结构化处理，不猜测内容。
  const candidates = [raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()];
  const fenced = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const first = raw.indexOf('{'), last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  const finish = (value, repaired) => {
    const data = value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : {};
    return {structured: true, summary: typeof value.summary === 'string' ? bounded(value.summary) : '',
      data, status: value.status === 'blocked' ? 'blocked' : 'ok', raw, ...(repaired ? {repaired: true} : {}),
      evidence: typeof value.evidence === 'string' ? bounded(value.evidence, 8000) : ''};
  };
  for (const candidate of candidates) {
    let value;
    try {value = JSON.parse(candidate);} catch {value = undefined;}
    if (value && typeof value === 'object' && !Array.isArray(value)) return finish(value, false);
  }
  // 括号失配是模型输出的常见瑕疵，单独修复一次，避免整条流程因此阻塞。
  // 只修复“整段就是一个对象”的情形：散文里夹多段 JSON 时无法确定边界，仍按未结构化处理，不猜。
  for (const candidate of candidates) {
    if (!candidate.startsWith('{')) continue;
    // 修复结果必须覆盖候选文本的绝大部分：散文里夹多段 JSON 时，最长前缀修复只能吃到
    // 第一段，这种情况仍按未结构化处理，避免把截断的片段当成完整契约。
    const repaired = repairObjectJson(candidate);
    if (!repaired) continue;
    const covered = repaired.strategy === 'prefix' || repaired.strategy === 'direct';
    const ratio = repaired.consumed / candidate.length;
    if (covered && ratio < 0.6) continue;
    return {...finish(repaired.value, true), repairStrategy: repaired.strategy};
  }
  return {structured: false, summary: bounded(raw), data: {}, status: 'ok', raw};
}

export function defaultWorkflow(identities) {
  const pick = keyword => identities.find(item => item.name.includes(keyword))?.id ?? identities[0]?.id;
  const analyze = pick('需求'), design = pick('方案'), dev = pick('开发'), test = pick('测试'), review = pick('审核');
  const nodes = [
    {id: 'analyze', type: 'stage', title: '需求分析', x: 120, y: 60, identities: [{identityId: analyze, duties: '澄清目标、约束与验收条件', access: 'read'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
      requirements: {input: '业务目标与项目位置', output: '结构化需求与验收清单', completion: '列出可验证的验收条件'}},
    {id: 'design', type: 'stage', title: '方案设计', x: 120, y: 220, identities: [{identityId: design, duties: '给出实现方案、风险与验证计划', access: 'read'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
      requirements: {input: '需求分析结果', output: '技术方案与验证计划', completion: '方案覆盖全部验收条件'}},
    {id: 'rework', type: 'loop', title: '开发与审核', x: 120, y: 390, bodyEntryId: 'develop', exitSourceId: 'review',
      exitPath: 'data.approved', exitOp: 'eq', exitValue: true, maxIterations: 3},
    {id: 'develop', type: 'stage', title: '开发实现', x: 40, y: 540, identities: [{identityId: dev, duties: '实现方案设计中的修改', access: 'write'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
      requirements: {input: '方案设计结果', output: '代码修改与自测结果', completion: '实现完成且相关检查通过'}},
    {id: 'verify', type: 'stage', title: '测试验证', x: 300, y: 540, identities: [{identityId: test, duties: '运行相关测试并记录证据', access: 'write'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
      requirements: {input: '开发实现结果', output: '测试命令与结果', completion: '关键测试通过或缺陷明确'}},
    {id: 'review', type: 'stage', title: '代码审核', x: 560, y: 540, identities: [{identityId: review, duties: '审核实现与测试证据', access: 'read'}],
      autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
      requirements: {input: '开发与测试结果', output: '{"status":"ok","summary":"...","data":{"approved":true},"evidence":"..."}', completion: '明确 approved 布尔值'}},
    {id: 'end', type: 'end', title: '结束', x: 300, y: 720},
  ];
  const edges = [
    {id: 'e1', from: 'analyze', to: 'design'},
    {id: 'e2', from: 'design', to: 'rework'},
    {id: 'e3', from: 'rework', to: 'develop'},
    {id: 'e4', from: 'develop', to: 'verify'},
    {id: 'e5', from: 'verify', to: 'review'},
    {id: 'e6', from: 'review', to: 'rework'},
    {id: 'e7', from: 'rework', to: 'end'},
  ];
  return {version: 2, id: cryptoRandomId(), name: '默认开发流程',
    description: '需求分析 → 方案设计 → 开发、测试与审核（最多两轮返工）', nodes, edges,
    viewport: {x: 0, y: 0, scale: 1}, createdAt: now(), updatedAt: now()};
}

/** 可编辑的协作范例：环节定义职责，业务目标留到运行时传入。 */
export function collaborationWorkflow(identities) {
  const source = defaultWorkflow(identities);
  const stage = (baseId, id, title, x, y, duties, requirements) => {
    const node = clone(source.nodes.find(item => item.id === baseId));
    return {...node, id, title, x, y, identities: node.identities.map(binding => ({...binding, duties})), requirements};
  };
  const nodes = [
    stage('analyze', 'analyze', '需求分析', 340, 40, '明确本次目标、约束与验收要求',
      {input: '用户本次目标与项目现状', output: '需求与验收清单', completion: '目标和验收条件明确'}),
    stage('design', 'split', '任务拆分', 340, 220, '将需求拆成 A、B、C 三组独立职责，写明边界、输入输出及共享接口；不能独立的部分先在此确定约定',
      {input: '需求分析结果', output: 'A、B、C 三组分工及接口约定', completion: '三路分工覆盖目标，避免重复修改和相互等待'}),
    ...['A', 'B', 'C'].map((group, index) => stage('develop', `work_${group}`, `执行 ${group}`, 60 + index * 280, 400,
      `仅完成任务拆分中 ${group} 组的职责，遵循公共接口约定；返回修改、验证证据和未解决问题`,
      {input: '拆分结果中对应组的分工和接口', output: `${group} 组的成果与验证证据`, completion: '完成分配职责并说明验证结果'})),
    {id: 'gather', type: 'join', title: '汇合执行结果', x: 340, y: 580},
    stage('review', 'accept', '验收', 340, 760, '核对三路成果是否共同满足原始验收清单，检查接口衔接，列出未满足项，不能只采信执行报告',
      {input: '汇合后的三路成果与原始需求', output: '验收结论、证据与待处理项', completion: '逐项核验原始要求，明确通过或待处理，不掩盖缺陷'}),
    {id: 'end', type: 'end', title: '结束', x: 340, y: 940},
  ];
  const connections = [['analyze', 'split'], ...['A', 'B', 'C'].map(group => ['split', `work_${group}`]),
    ...['A', 'B', 'C'].map(group => [`work_${group}`, 'gather']), ['gather', 'accept'], ['accept', 'end']];
  return {version: 2, id: cryptoRandomId(), name: '并行协作流程',
    description: '需求分析 → 任务拆分 → A/B/C 三路执行 → 汇合 → 验收 → 结束；各环节可替换身份与分工',
    nodes, edges: connections.map(([from, to], index) => ({id: `e${index + 1}`, from, to})),
    viewport: {x: 0, y: 0, scale: 1}, createdAt: now(), updatedAt: now()};
}

/** 动态分工复用已有阶段执行器；实例数量由本次运行的工作清单决定。 */
export function dynamicWorkflow(identities) {
  const flow = collaborationWorkflow(identities);
  const split = flow.nodes.find(node => node.id === 'split');
  split.identities[0].duties = '根据需求生成工作项清单，逐项说明职责、输入输出、验收条件和依赖，不预设固定任务数';
  split.requirements.output = '本次运行的工作项清单与依赖约定';
  split.requirements.completion = '工作项覆盖目标且边界明确';
  const work = flow.nodes.find(node => node.id === 'work_A');
  Object.assign(work, {id: 'work', title: '开发执行', x: 340, identities: [], autoSplit: true,
    coordinatorIdentityId: split.identities[0].identityId, maxItems: 12, maxConcurrency: 3,
    requirements: {input: '上游工作项清单、接口约定和原始验收标准',
      output: '每项成果、变更摘要和验证证据', completion: '实际参与的工作项均完成并提供验证结果'}});
  flow.nodes = flow.nodes.filter(node => !['work_B', 'work_C'].includes(node.id));
  flow.edges = flow.edges.filter(edge => !['work_B', 'work_C'].includes(edge.from) && !['work_B', 'work_C'].includes(edge.to))
    .map(edge => ({...edge, from: edge.from === 'work_A' ? 'work' : edge.from, to: edge.to === 'work_A' ? 'work' : edge.to}));
  const review = flow.nodes.find(node => node.id === 'accept');
  review.identities[0].duties = '独立核对本次全部工作项的成果、接口与验证证据，明确通过或待处理，不将缺少证据当作通过';
  review.requirements.input = '汇合后的全部工作项成果与原始验收标准';
  flow.name = '按清单动态协作';
  flow.description = '需求分析 → 任务拆分 → 动态展开开发实例 → 成果汇合 → 独立验收 → 结束';
  return flow;
}

/** 全栈预设的身份与模型/工具配置分离；继承现有能力，不额外授权工具。 */
export function fullstackIdentities(existing = []) {
  const roles = [
    // [内部角色, 岗位名, 继承关键词, 提示词, 是否写权限]
    // 关键词用于从已有身份继承模型/工具，直接取岗位名本身，避免按旧叫法错配。
    ['analyst', '产品经理', '产品经理', '分析项目现状，丰富用户的模糊目标。区分事实、推测和待确认项，提出范围及验收标准；禁止擅自扩大范围或删除接口。', false],
    ['architect', '架构师', '架构师', '根据用户确认的需求编写 PRD，明确接口契约、数据结构、前后端任务边界及逐项验收标准，不替用户批准需求。', true],
    ['backend', '后端工程师', '后端工程师', '只实施 PRD 中分配的后端任务，遵守接口契约，提供接口测试、修改清单和未解决问题。', true],
    ['frontend', '前端工程师', '前端工程师', '只实施 PRD 中分配的前端任务，遵守接口契约，覆盖交互、错误和空状态，提供修改及自测证据。', true],
    ['acceptance', '测试工程师', '测试工程师', '独立验收，不采信开发者自报通过。使用真实浏览器逐项点击、输入、提交和检查结果，记录复现步骤及实际证据。缺少浏览器能力或无法访问应用时明确阻塞，绝不能把代码检查当成浏览器验收。', false],
  ];
  return roles.map(([role, name, keyword, prompt, write]) => {
    const base = existing.find(item => item.name.includes(keyword)) ?? existing[0];
    const tools = normalizeTools(base?.tools);
    tools.claude.access = write ? 'write' : 'read';
    return normalizeIdentity({id: `fullstack_${role}`, name, prompt,
      model: base?.model ?? {backend: 'dsh'}, tools});
  });
}

/** 初始目标逐步澄清，两个用户确认关口，按接口约定分工并以验收结果驱动返工。 */
export function fullstackWorkflow(identities, {quality = true} = {}) {
  const role = (id, keyword) => identities.find(item => item.id === `fullstack_${id}`)?.id
    ?? identities.find(item => item.name.includes(keyword))?.id ?? identities[0]?.id;
  const stage = (id, title, who, duties, access, x, y, output, requireConfirmation = false) => ({
    id, type: 'stage', title, x, y, autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '', maxItems: 6, maxConcurrency: 1,
    identities: [{identityId: who, duties, access}], requireConfirmation,
    requirements: {input: '本次用户目标、已确认成果、上游结果及当前轮次验收问题', output,
      completion: '提供可核对的成果与证据；无法完成时明确 blocked，不得猜测通过'},
  });
  const nodes = [
    {id: 'start', type: 'start', title: '开始 · 接收目标', x: 360, y: -150},
    stage('analyze', '需求澄清 · 用户确认', role('analyst', '需求'),
      '调查现有平台，提出改进方向、风险、待确认项与验收清单。把推测作为建议提交用户确认，未获确认不得推进实施。', 'read', 360, 40,
      '结构化的现状、建议范围、待确认问题及验收清单', true),
    stage('design', 'PRD 与任务拆解 · 用户确认', role('architect', '方案'),
      '依据用户已确认需求及补充意见，编写并保存 PRD，明确前后端分工、文件边界、接口与数据契约、启动方式和浏览器验收用例。提交用户确认后才可开发。', 'write', 360, 240,
      'PRD 文档位置、需求到任务的对应关系、接口契约、前后端任务及浏览器验收用例', true),
    {id: 'rework', type: 'loop', title: '实现与验收 · 最多三轮', x: 360, y: 440, bodyEntryId: 'dispatch',
      exitSourceId: 'accept', exitPath: 'data.approved', exitOp: 'eq', exitValue: true, maxIterations: 3},
    {id: 'dispatch', type: 'join', title: '分配前后端任务', x: 360, y: 640},
    stage('backend', '后端实现', role('backend', '开发'), '仅执行已确认 PRD 中的后端任务；后续轮次优先处理验收报告分配给后端的缺陷。遵守文件边界及接口契约，不擅自改动前端或扩大范围。', 'write', 160, 840,
      '后端修改、接口测试证据、启动方式及剩余问题'),
    stage('frontend', '前端实现', role('frontend', '开发'), '仅执行已确认 PRD 中的前端任务；后续轮次优先处理验收报告分配给前端的缺陷。遵守文件边界及接口契约，不擅自改动后端或扩大范围。', 'write', 560, 840,
      '前端修改、交互自测证据、可访问地址及剩余问题'),
    {id: 'gather', type: 'join', title: '汇合前后端成果', x: 360, y: 1040},
    stage('accept', '真实浏览器验收', role('acceptance', '测试'),
      '读取已确认 PRD 与两路成果，操作真实浏览器，按用例实际点击、输入、提交并检查状态、错误和关键路径。每项记录操作及证据；失败项说明复现步骤、预期/实际结果、前端或后端归属。无法使用浏览器时阻塞。仅全部要求有证据通过时 approved=true。', 'read', 360, 1240,
      '{"status":"ok|blocked","summary":"验收结论","data":{"approved":false,"cases":[],"issues":[]},"evidence":"实际浏览器操作与测试证据"}'),
    {id: 'end', type: 'end', title: '验收通过 · 交付', x: 360, y: 1440},
  ];
  if (quality) {
    nodes.find(node => node.id === 'analyze').contract = {kind: 'requirements', objective: '澄清用户目标并提交确认', acceptance: ['区分事实、建议与待确认问题']};
    nodes.find(node => node.id === 'design').contract = {kind: 'planning', objective: '形成 PRD 和可验证的工作合同',
      inScope: ['docs/', '.AAAdooc/'], acceptance: ['PRD涵盖需求、接口、任务分工及验收标准']};
    for (const id of ['backend', 'frontend']) nodes.find(node => node.id === id).contract = {kind: 'implementation', sourceId: 'design'};
    nodes.find(node => node.id === 'accept').contract = {kind: 'review', objective: '独立核验实际产物与真实浏览器行为',
      acceptance: ['逐项核验用户已确认的需求与实际浏览器行为'], reviewSources: ['backend', 'frontend'], browser: true};
  }
  const paths = [['start','analyze'],['analyze','design'],['design','rework'],['rework','dispatch'],['dispatch','backend'],['dispatch','frontend'],
    ['backend','gather'],['frontend','gather'],['gather','accept'],['accept','rework'],['rework','end']];
  return {version: 2, id: cryptoRandomId(), name: '全栈开发工作流', createdAt: now(), updatedAt: now(), viewport: {x: 0, y: 0, scale: 1},
    description: '需求澄清与用户确认 → PRD 与用户确认 → 前后端分工 → 真实浏览器验收 → 缺陷返工或交付；所有环节和身份均可修改',
    nodes, edges: paths.map(([from,to], index) => ({id: `fs_${index}`, from, to}))};
}

export function legacyIdentities(config = {}) {
  const route = role => config.routes?.[role] ?? '';
  const model = alias => {
    const entry = (config.models ?? []).find(item => item.alias === alias);
    return entry ? normalizeModel({backend: entry.provider, alias: entry.alias, provider: entry.provider, model: entry.model, reasoningEffort: entry.reasoningEffort}) : normalizeModel({backend: 'dsh'});
  };
  const rows = [
    ['需求分析', '需求分析身份', '澄清业务目标、约束和可验证的验收条件。', route('plan')],
    ['方案设计', '方案设计身份', '把需求转化为可执行的实现方案、风险和验证计划。', route('plan')],
    ['开发实现', '开发实现身份', '按方案修改代码，完成必要的自测并记录结果。', route('implement')],
    ['测试验证', '测试验证身份', '运行与任务相关的测试，记录命令、结果和失败原因。', route('test')],
    ['代码审核', '代码审核身份', '独立审核实现与测试证据，最终回复必须是 JSON：{"status":"ok|blocked","summary":"...","data":{"approved":true|false,"issues":[]},"evidence":"..."}。', route('review')],
  ];
  return rows.map(([name, responsibility, prompt, alias]) => normalizeIdentity({name, responsibility, prompt,
    model: model(alias), tools: {dsh: [], claude: {access: ['开发实现', '测试验证'].includes(name) ? 'write' : 'read', verification: []}, codex: {}}}));
}

/** 兼容旧模型配置，只读用于迁移，不写回旧 settings。 */
export function legacyModelCatalog(config = {}) {
  return normalizeModelsConfig(config.models ?? {});
}
