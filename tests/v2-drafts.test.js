import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OrchestratorV2} from '../src/v2/index.js';
import {V2Store} from '../src/v2/store.js';
import {legacyIdentities} from '../src/v2/schema.js';

test('删除流程仅移除目标定义，历史快照、其他流程和身份均保留', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-delete-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const service = Object.create(OrchestratorV2.prototype); service.store = new V2Store(root);
  service.store.saveIdentities(legacyIdentities({}));
  const workflow = service.saveWorkflow({name:'待删除流程',nodes:[{id:'end',type:'end',title:'结束'}],edges:[]});
  const retained = service.saveWorkflow({...workflow,id:undefined,name:'保留流程'});
  const run = {id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'completed',workflowId:workflow.id,workflow:structuredClone(workflow)};
  service.store.writeRun(run);
  const history = readFileSync(join(root,'runs-v2/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.json'),'utf8');
  const identities = readFileSync(join(root,'identities.json'),'utf8');
  service.deleteWorkflow(workflow.id);
  assert.deepEqual(service.workflows(),[retained]);
  assert.equal(readFileSync(join(root,'runs-v2/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.json'),'utf8'),history);
  assert.equal(readFileSync(join(root,'identities.json'),'utf8'),identities);
  assert.throws(()=>service.deleteWorkflow(workflow.id),/工作流不存在/);
});

test('草稿经持久化保留，修复后可校验，未完成结构不能启动真实调用', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-draft-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const service = Object.create(OrchestratorV2.prototype);
  service.store = new V2Store(root); service.active = null;
  const identities = legacyIdentities({}); service.store.saveIdentities(identities);
  let invoked = false; service.hub = {resolve() {invoked = true; throw Error('不应调用');}};
  const draft = service.saveWorkflow({name: '开发草稿', nodes: [{id: 'dev', type: 'stage', title: '开发', identities: []}], edges: []}, {draft: true});
  assert.equal(draft.status, 'draft'); assert.match(draft.validationErrors[0], /负责身份/);
  assert.deepEqual(service.findWorkflow(draft.id), draft);
  await assert.rejects(service.start({owner: 'owner', workflowId: draft.id, goal: '实现需求', cwd: root}), /负责身份/);
  assert.equal(invoked, false); assert.equal(service.store.runIds().length, 0);
  draft.nodes[0].identities = [{identityId: identities[0].id, access: 'read', duties: '实现'}];
  draft.nodes.push({id: 'end', type: 'end', title: '结束'});
  draft.edges.push({id: 'edge', from: 'dev', to: 'end'});
  const fixed = service.saveWorkflow(draft, {draft: true});
  assert.equal(fixed.id, draft.id); assert.equal(fixed.status, 'ready'); assert.deepEqual(fixed.validationErrors, []);
  assert.equal(service.workflows().length, 1); service.validateWorkflow(fixed);
});

test('全栈模板显式创建五个身份，重复载入保留用户修改，不覆盖已有工作流', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-fullstack-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const service = Object.create(OrchestratorV2.prototype); service.store = new V2Store(root);
  service.store.saveIdentities(legacyIdentities({}));
  const initial = service.identities().length;
  const flow = service.createTemplate('fullstack');
  assert.equal(flow.name, '全栈开发工作流'); assert.equal(service.identities().length, initial + 5);
  const changed = service.saveIdentity({...service.identities().find(item => item.id === 'fullstack_backend'), prompt: '用户自己的后端提示词'});
  service.createTemplate('fullstack');
  assert.equal(service.identities().length, initial + 5);
  assert.equal(service.identities().find(item => item.id === changed.id).prompt, changed.prompt);
  assert.equal(service.workflows().length, 0);
});

test('自然语言逻辑通过模型转换为结构化草稿，仅生成不保存、不执行业务', async t => {
  const root=mkdtempSync(join(tmpdir(),'dsho-logic-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const service=Object.create(OrchestratorV2.prototype);service.store=new V2Store(root);service.config={executionMode:'protocol'};
  const identities=legacyIdentities({});service.store.saveIdentities(identities);
  let request;
  const generated={name:'仅后端流程',nodes:[{id:'start',type:'start',title:'开始'},
    {id:'backend',type:'stage',title:'后端检查',requireConfirmation:true,identities:[{identityId:identities[2].id,access:'read',duties:'只检查后端'}]},
    {id:'end',type:'end',title:'结束'}],edges:[{id:'a',from:'start',to:'backend'},{id:'b',from:'backend',to:'end'}]};
  service.hub={resolve:async()=>({backend:'dsh'}),invoke:async value=>{request=value;return{text:JSON.stringify(generated)};}};
  const logic='开始后只检查后端，让我确认后结束，不需要前端。';
  const flow=await service.draft({goal:logic,backend:'dsh'});
  assert.equal(flow.logic,logic);assert.equal(flow.nodes[1].requireConfirmation,true);assert.equal(flow.nodes.length,3);
  assert.equal(request.access,'read');assert.deepEqual(request.tools,[]);assert.match(request.prompt,/禁止执行流程中的业务任务/);
  assert.equal(service.workflows().length,0);assert.equal(service.store.runIds().length,0);
  let attempts=0;
  service.hub.invoke=async value=>{
    attempts++;
    if(attempts===1)return{text:JSON.stringify({...generated,nodes:generated.nodes.map(node=>node.id==='backend'?{...node,contract:{kind:'review',objective:'检查接口',acceptance:['检查完成']}}:node)})};
    assert.match(value.prompt,/独立复审必须指定被审环节/);
    return{text:JSON.stringify(generated)};
  };
  const corrected=await service.draft({goal:logic,cwd:root});
  assert.equal(attempts,2);assert.equal(corrected.nodes.length,3);
  service.hub.invoke=async()=>({text:JSON.stringify({...generated,nodes:generated.nodes.map(node=>node.id==='backend'?{...node,identities:[{identityId:'unknown'}]}:node)})});
  await assert.rejects(service.draft({goal:logic,cwd:root}),/不存在的身份/);
  service.hub.invoke=async()=>({text:JSON.stringify({...generated,nodes:generated.nodes.map(node=>node.id==='backend'?{...node,identities:[]}:node)})});
  await assert.rejects(service.draft({goal:logic,cwd:root}),/缺少负责身份/);
  assert.equal(service.store.runIds().length,0);
});
