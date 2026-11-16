import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {conversationDesign, mountDesignTool} from '../src/v2/conversation-design.js';
import {OrchestratorV2} from '../src/v2/index.js';
import {V2Store} from '../src/v2/store.js';

test('会话草稿隔离，支持多轮保存、撤销和发布，并检查并发修改', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-conversation-design-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const service = Object.create(OrchestratorV2.prototype);
  service.store = new V2Store(root);
  const design = (action, args) => conversationDesign(service, 'first', action, args);
  const initial = design('save', {revision: null, workflow: {name: '第一轮', nodes: [{id: 'end', type: 'end', title: '结束'}], edges: []}});
  assert.equal(conversationDesign(service, 'second', 'read'), null);
  const updated = design('save', {revision: initial.revision, workflow: {...initial.workflow, name: '第二轮'}});
  assert.throws(() => design('undo', {revision: initial.revision}), /草稿已更新/);
  const restored = design('undo', {revision: updated.revision});
  assert.equal(restored.workflow.name, '第一轮');
  assert.deepEqual(service.workflows(), []);
  const published = design('publish', {revision: restored.revision});
  assert.equal(published.published, true);
  const opened = design('open', {revision: published.revision, workflowId: published.workflow.id});
  service.saveWorkflow({...published.workflow, name: '其他修改'});
  assert.throws(() => design('publish', {revision: opened.revision}), /工作流已更新/);
  assert.equal(service.findWorkflow(published.workflow.id).name, '其他修改');
});

test('会话设计工具可管理身份并发布引用新身份的工作流', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-design-tool-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const service = Object.create(OrchestratorV2.prototype);
  service.store = new V2Store(root);
  let tool;
  mountDesignTool({tools: {register(value) {tool = value;}}}, service);
  const invoke = async args => JSON.parse(await tool.execute(args, {agent: {id: 'session'}}));
  const input = {action: 'create_identity', identity_json: JSON.stringify({name: '测试员', prompt: '根据验收条件检查实现并记录证据'})};
  const {identity} = await invoke(input);
  assert.equal((await invoke(input)).identity.id, identity.id);
  assert.equal(identity.prompt, '根据验收条件检查实现并记录证据');
  assert.equal(Object.hasOwn(identity, 'responsibility'), false);
  const copy = await invoke({action: 'copy_identity', identity_id: identity.id});
  const updated = await invoke({action: 'update_identity', identity_id: identity.id,
    identity_json: '{"name":"验证员","prompt":"核对验收条件，复现失败并记录证据"}'});
  assert.equal(updated.identity.name, '验证员');
  assert.equal(updated.identity.prompt, '核对验收条件，复现失败并记录证据');
  assert.equal(Object.hasOwn(updated.identity, 'responsibility'), false);
  const catalogIdentity = (await invoke({action: 'catalog'})).identities[0];
  assert.equal(catalogIdentity.name, '验证员');
  assert.equal(catalogIdentity.prompt, updated.identity.prompt);
  assert.equal(Object.hasOwn(catalogIdentity, 'responsibility'), false);
  const draft = await invoke({action: 'new', workflow_json: JSON.stringify({
    name: '测试流程',
    nodes: [{id: 'check', type: 'stage', title: '验证', identities: [{identityId: identity.id, access: 'read'}]},
      {id: 'end', type: 'end', title: '结束'}],
    edges: [{id: 'next', from: 'check', to: 'end'}],
  })});
  assert.deepEqual(await invoke({action: 'preview'}), {openWorkflowPreview: true});
  const published = await invoke({action: 'publish', revision: draft.revision});
  assert.equal(published.published, true);
  assert.equal((await invoke({action: 'get_identity', identity_id: identity.id})).references.length, 1);
  await assert.rejects(invoke({action: 'delete_identity', identity_id: identity.id}), /引用/);
  await invoke({action: 'delete_identity', identity_id: identity.id, replace_with: copy.identity.id});
  assert.equal(service.workflowRefs(copy.identity.id).length, 1);
  await invoke({action: 'delete_workflow', workflow_id: published.workflow.id});
  assert.equal(service.workflows().length, 0);
});
