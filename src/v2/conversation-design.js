import {createHash, randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {defineTool} from '@deepseek-ai/dsh-tools';
import {normalizeIdentity, validateWorkflow} from './schema.js';

const fingerprint = workflow => workflow ? createHash('sha256').update(JSON.stringify(workflow)).digest('hex') : null;

export function conversationDesign(service, owner, action, args = {}) {
  if (typeof owner !== 'string' || !owner || owner.length > 256) throw new Error('需要有效的会话');
  const key = createHash('sha256').update(owner).digest('hex');
  const path = join(service.store.runsDir, 'design-' + key + '.draft');
  const current = service.store.readJson(path, null);
  if (action === 'read') return current;
  if (args.revision !== (current?.revision ?? null)) throw new Error('草稿已更新，请重新读取');
  if (action === 'publish') {
    if (!current || current.published) throw new Error('没有待发布的草稿');
    const existing = service.findWorkflow(current.workflow.id);
    if (fingerprint(existing) !== current.baseVersion) throw new Error('工作流已更新，请重新打开最新版本');
    const workflow = service.saveWorkflow(current.workflow);
    const result = {...current, workflow, previous: null, revision: randomUUID(), published: true,
      publication: existing ? 'updated' : 'created'};
    service.store.atomic(path, result);
    return result;
  }
  if (action === 'undo') {
    if (!current?.previous || current.published) throw new Error('没有可撤销的修改');
    let validationError = '';
    try {service.validateWorkflow(current.previous);} catch (error) {validationError = error.message;}
    const result = {...current, workflow: current.previous, validationError, previous: null, revision: randomUUID()};
    service.store.atomic(path, result);
    return result;
  }
  if (!['save', 'open', 'new'].includes(action)) throw new Error('未知草稿操作');
  const source = action === 'open' ? service.findWorkflow(args.workflowId) : args.workflow;
  if (!source) throw new Error('缺少工作流');
  const editing = action === 'save' && current && !current.published;
  const id = action === 'open' ? source.id : editing ? current.workflow.id : randomUUID();
  const workflow = validateWorkflow({...source, id}, service.identities(), {draft: true});
  let validationError = '';
  try {service.validateWorkflow(workflow);} catch (error) {validationError = error.message;}
  const result = {workflow, validationError, previous: editing ? current.workflow : null, revision: randomUUID(),
    baseVersion: action === 'open' ? fingerprint(source) : editing ? current.baseVersion : null, published: false};
  service.store.atomic(path, result);
  return result;
}

export function mountDesignTool(ctx, service) {
  ctx.tools.register(defineTool({
    name: 'orchestrator_workflow_design',
    description: '在当前会话中管理工作流草稿、模板、已发布流程和身份库。使用 workflow-design 技能了解各操作。',
    parameters: {
      action: {type: 'string', required: true, enum: ['read', 'catalog', 'open', 'new', 'save', 'validate', 'undo', 'publish', 'preview',
        'load_template', 'delete_workflow', 'get_identity', 'create_identity', 'update_identity', 'copy_identity', 'delete_identity'],
      description: '操作名称'},
      revision: {type: 'string', description: '读取到的草稿版本。首次创建时省略'},
      workflow_id: {type: 'string', description: 'open 或 delete_workflow 使用的工作流 ID'},
      workflow_json: {type: 'string', description: 'new 或 save 使用的完整工作流 JSON'},
      identity_json: {type: 'string', description: '身份 JSON，包含 name、responsibility、prompt、model、preset、tools。更新时可只传需要修改的字段'},
      identity_id: {type: 'string', description: '读取、更新、复制或删除的身份 ID'},
      replace_with: {type: 'string', description: '删除被引用的身份时，用于替换引用的身份 ID'},
      template_kind: {type: 'string', enum: ['default', 'dynamic', 'collaboration', 'fullstack'], description: '载入的模板'},
    },
    output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
    execute(args, exec) {
      if (!exec.agent?.id) throw new Error('需要所属会话的活动 Agent');
      const owner = String(exec.agent.id);
      if (args.action === 'preview') {
        if (!conversationDesign(service, owner, 'read')) throw new Error('没有可预览的工作流');
        return JSON.stringify({openWorkflowPreview: true});
      }
      if (args.action === 'delete_workflow') return JSON.stringify(service.deleteWorkflow(args.workflow_id));
      if (args.action === 'copy_identity') return JSON.stringify({identity: service.copyIdentity(args.identity_id)});
      if (args.action === 'delete_identity') {
        return JSON.stringify(service.deleteIdentity(args.identity_id, {replaceWith: args.replace_with ?? ''}));
      }
      if (args.action === 'get_identity' || args.action === 'update_identity') {
        const identity = service.identities().find(item => item.id === args.identity_id);
        if (!identity) throw new Error('身份不存在');
        if (args.action === 'get_identity') return JSON.stringify({identity, references: service.workflowRefs(identity.id)});
        if (!args.identity_json || args.identity_json.length > 60000) throw new Error('缺少身份 JSON 或内容过大');
        const changes = JSON.parse(args.identity_json);
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('身份必须为对象');
        const updated = service.saveIdentity({...changes, id: identity.id});
        const changedFields = ['name', 'responsibility', 'prompt', 'model', 'preset', 'tools']
          .filter(field => JSON.stringify(identity[field]) !== JSON.stringify(updated[field]));
        return JSON.stringify({identity: updated, changedFields});
      }
      if (args.action === 'create_identity') {
        if (!args.identity_json || args.identity_json.length > 60000) throw new Error('缺少身份 JSON 或内容过大');
        const input = JSON.parse(args.identity_json);
        if (input?.id !== undefined) throw new Error('创建身份时请省略 ID');
        const candidate = normalizeIdentity(input);
        const configuration = ({name, responsibility, prompt, model, preset, tools}) =>
          JSON.stringify([name, responsibility, prompt, model, preset, tools]);
        const expected = configuration(candidate);
        const existing = service.identities().find(identity => configuration(identity) === expected);
        return JSON.stringify({identity: existing ?? service.saveIdentity(candidate), created: !existing});
      }
      if (args.action === 'catalog') return JSON.stringify({
        identities: service.identities().map(({id, name, responsibility}) => ({id, name, responsibility})),
        workflows: service.workflows().map(({id, name}) => ({id, name})),
        templates: ['default', 'dynamic', 'collaboration', 'fullstack'],
      });
      if (args.action === 'load_template') {
        const revision = args.revision ?? null;
        const current = conversationDesign(service, owner, 'read');
        if (revision !== (current?.revision ?? null)) throw new Error('草稿已更新，请重新读取');
        const kind = args.template_kind ?? 'default';
        const workflow = kind === 'fullstack' ? service.createTemplate(kind) : service.template(kind);
        return JSON.stringify(conversationDesign(service, owner, 'new', {revision, workflow}));
      }
      if (args.action === 'validate') {
        const draft = conversationDesign(service, owner, 'read');
        if (!draft) throw new Error('没有草稿');
        service.validateWorkflow(draft.workflow);
        return '流程校验通过';
      }
      if (!['read', 'open', 'new', 'save', 'undo', 'publish'].includes(args.action)) throw new Error('未知草稿操作');
      if (args.workflow_json?.length > 600000) throw new Error('工作流过大');
      return JSON.stringify(conversationDesign(service, owner, args.action, {
        revision: args.revision ?? null, workflowId: args.workflow_id,
        workflow: ['save', 'new'].includes(args.action) ? JSON.parse(args.workflow_json) : undefined,
      }));
    },
  }));
}

export const workflowDesignSkill = {
  name: 'workflow-design',
  description: '在普通会话中创建、检查或多轮修改工作流，并在画布中预览和发布。',
  source: 'bundled',
  content: `先调用 orchestrator_workflow_design 的 read 查看本会话草稿，再用 catalog 获取可用身份、已有流程和模板。用户指定已有工作流时用 open 导入，指定模板时用 load_template 创建新草稿。从空白开始时用 new 提交新的工作流定义。
用户要求新增身份时，用 create_identity 将名称、职责和所需配置保存到身份库，再把返回的 identity.id 填入对应节点。名称和职责分别使用 name 和 responsibility。按用户要求配置模型、预设和工具权限，未指定时使用默认配置。
使用 get_identity 查看身份配置及引用，使用 update_identity 或 copy_identity 修改或复制。按用户要求使用 delete_identity 或 delete_workflow 删除指定对象。删除被引用的身份时，可按用户指定的替代身份传入 replace_with。
用 save 保存完整工作流 JSON，并附上 read 返回的 revision。只改动用户要求的部分，保留其余节点、连线、配置及 ID。遇到版本冲突时重新读取并检查用户本轮意图与新版本是否冲突。用户要求撤销上一轮时用 undo。
保存后调用 validate。说明本轮改动及需要补充的配置。创建或修改草稿后，以及用户要求预览时，调用 preview 自动打开当前会话右侧的只读工作流画布。按用户明确要求调用 publish，并传入当前 revision。
发布成功后，在会话里列出从准备草稿到本次发布实际完成的变更。根据 publication 写明新增或更新了哪个工作流，根据身份工具结果写明新增、复制或修改了哪些身份。对修改的身份，用 changedFields 指出改了什么。改了提示词时，简述职责或指令的变化。使用工具返回的名称，已有同配置身份被复用时按复用报告。草稿、失败操作和未修改的字段不计为已完成变更。`,
};
