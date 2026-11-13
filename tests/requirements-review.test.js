import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateCompletion,normalizeContract} from '../src/v2/quality.js';
import {requirementsRecheckNode,recheckRequirements,canReviseStage} from '../src/v2/requirements-review.js';
import {buildStagePrompt} from '../src/v2/prompts.js';
import {OrchestratorV2} from '../src/v2/index.js';
import {reviseContract} from '../src/v2/contract-revision.js';
import {resolveContract} from '../src/v2/quality.js';

const contract=()=>normalizeContract({kind:'requirements',objective:'澄清事实和未知项',acceptance:['区分事实与未知项']});
const parsed=()=>({structured:true,status:'ok',summary:'已列出需求和待验证项',evidence:'文件与被拒绝命令的证据',data:{verdict:'needs_revision',
  acceptanceResults:[{criterion:'区分事实与未知项',status:'passed',evidence:'已标注事实和未知项'}],
  findings:[{id:'F1',severity:'medium',problem:'类型检查未运行',requiredFix:'在下游按核验授权执行'}],
  commandsRun:[{command:'npx tsc --noEmit',status:'failed',exitCode:null,evidence:'只读身份未授权此命令'}]}});

test('需求报告记录可核对的非必验命令失败，可提交确认但不声称测试通过',()=>{
  const report=parsed(),original=structuredClone(report),result=evaluateCompletion(contract(),report);
  assert(result.ok);assert.equal(result.verdict,'needs_revision');assert.match(result.warnings[0],/待验证/);
  assert.deepEqual(report,original);
  assert(!evaluateCompletion({...contract(),verify:['npx tsc --noEmit']},report).ok);
  assert(!evaluateCompletion({...contract(),kind:'implementation',inScope:['frontend/'],verify:['npx tsc --noEmit']},report).ok);
  assert(!evaluateCompletion(contract(),{...report,data:{...report.data,acceptanceResults:[]}}).ok);
  report.data.commandsRun[0].status='passed';assert(!evaluateCompletion(contract(),report).ok,'不能把非零或未知退出码伪报 passed');
});

test('仅重新检查已完成的需求报告，保留命令失败和调用证据，停在用户确认前',()=>{
  const report=parsed(),run={id:'run',owner:'owner',status:'blocked',executions:1,
    workflow:{nodes:[{id:'start',type:'start'},{id:'analyze',type:'stage',requireConfirmation:true},{id:'design',type:'stage'}]},
    nodes:{start:{state:'completed'},analyze:{state:'blocked',error:'交付门禁：存在验证失败的命令',contract:contract(),items:[{id:'item',role:'work',state:'blocked',parsed:report,output:'原模型输出',quality:{blockers:['存在验证失败的命令']}}]},design:{state:'skipped'}},
    calls:[{id:'call',status:'completed',output:'原模型输出'}],edges:{next:{status:'skipped'}},events:[]};
  assert.equal(requirementsRecheckNode(run),'analyze');
  const originalCalls=structuredClone(run.calls),originalData=structuredClone(report.data);
  const service={active:null,findOwned:(_id,owner)=>{assert.equal(owner,'owner');return run;},record:(_run,type,message)=>run.events.push({type,message}),snapshot:()=>run,
    launch(){throw Error('不得启动业务');}};
  recheckRequirements(service,{id:'run',owner:'owner',nodeId:'analyze'});
  assert.equal(run.status,'paused');assert.equal(run.nodes.analyze.state,'waiting');assert.equal(run.nodes.analyze.confirmation.status,'pending');
  assert.equal(run.nodes.design.state,'pending');assert.equal(run.edges.next.status,'pending');
  assert.equal(run.executions,1);assert.deepEqual(run.calls,originalCalls);assert.deepEqual(run.nodes.analyze.parsed.data,originalData);
  assert.equal(requirementsRecheckNode(run),'');
});

test('需求阶段提示明确不提前执行下游验收或要求扩大权限',()=>{
  const prompt=buildStagePrompt({identity:{name:'分析',responsibility:'调查'},stage:{title:'需求',requirements:{}},goal:'最终要通过测试',workItem:{access:'read'},contract:contract(),upstream:[]});
  assert.match(prompt,/未在本阶段 contract.verify 中明确要求/);assert.match(prompt,/不要求用户关闭审批或扩大权限/);
});

test('长篇上游报告不能截掉用户确认意见、需求条目或任务合同',()=>{
  const data={facts:'调查证据'.repeat(4000),userConfirmation:{approved:true,feedback:'仅验证现有功能，不新增对话改 UI'},goalItems:['保留用户布局隔离'],workContracts:{frontend:{objective:'只做最小修正'}}};
  const prompt=buildStagePrompt({identity:{name:'规划',responsibility:'拆解'},stage:{title:'PRD',requirements:{}},goal:'完成开发',workItem:{access:'write'},upstream:[{title:'需求',result:{data}}]});
  assert.match(prompt,/仅验证现有功能，不新增对话改 UI/);
  assert.match(prompt,/保留用户布局隔离/);assert.match(prompt,/只做最小修正/);
  assert(prompt.indexOf('仅验证现有功能')<prompt.indexOf('调查证据'));
});

test('规划提示列出门禁所要求的真实节点 id 和合同',()=>{
  const prompt=buildStagePrompt({identity:{name:'规划',responsibility:'拆解'},stage:{title:'PRD',requirements:{}},goal:'完成开发',workItem:{access:'write'},contract:{kind:'planning'},planningTargets:[{id:'frontend',title:'前端实现',contract:{kind:'implementation',sourceId:'design'}},{id:'accept',title:'验收',contract:{kind:'review',reviewSources:['frontend']}}]});
  assert.match(prompt,/"id":"frontend"/);assert.match(prompt,/"id":"accept"/);
  assert.match(prompt,/"reviewSources":\["frontend"\]/);assert.match(prompt,/不得自创 BE、FE/);
});

test('合同失败的确认环节只能带意见重做，保留失败调用并恢复下游调度',async()=>{
  const run={id:'r',owner:'o',revision:1,status:'blocked',workflow:{nodes:[{id:'design',requireConfirmation:true},{id:'dev'}],edges:[{id:'e',from:'design',to:'dev'}]},nodes:{design:{state:'blocked',error:'交付门禁：缺少合同',items:[{state:'blocked',parsed:{status:'ok',summary:'原报告'},error:'缺少合同'}]},dev:{state:'skipped'}},edges:{e:{status:'skipped'}},calls:[{nodeId:'design',status:'completed',output:'原始记录'}]};
  const service=Object.create(OrchestratorV2.prototype);
  Object.assign(service,{active:null,findOwned:()=>run,preflight:async()=>{},record(){},saveRun(){},summary:()=>run,launch(){assert.equal(run.nodes.design.state,'pending');return Promise.resolve();}});
  const originalCalls=structuredClone(run.calls);
  assert(canReviseStage(run,'design'));
  await assert.rejects(service.confirmStage({id:'r',owner:'o',nodeId:'design',decision:'approve'}),/不能重复/);
  await assert.rejects(service.confirmStage({id:'r',owner:'o',nodeId:'design',decision:'revise'}),/填写/);
  await service.confirmStage({id:'r',owner:'o',nodeId:'design',decision:'revise',feedback:'按真实节点分配合同'});
  assert.equal(run.status,'running');assert.equal(run.nodes.dev.state,'pending');assert.equal(run.edges.e.status,'pending');
  assert.deepEqual(run.calls,originalCalls);assert.equal(run.nodes.design.confirmationHistory[0].items[0].error,'缺少合同');
  assert.equal(run.nodes.design.confirmation.feedback,'按真实节点分配合同');
  run.status='blocked';run.nodes.design.state='blocked';run.nodes.design.error='交付门禁：缺少合同';run.nodes.design.items=[{state:'blocked',parsed:{}}];run.calls[0].status='running';
  assert(!canReviseStage(run,'design'),'活动调用不能重做');
});

test('网页确认与恢复使用所属会话的原生 Agent，不能丢失授权接收者',async()=>{
  const service=Object.create(OrchestratorV2.prototype),parent={id:'parent'};let resolved='';
  service.ctx={get:name=>{assert.equal(name,'sessionController');return {resolveAgent:async owner=>{resolved=owner;return {agent:parent};}};}};
  assert.equal(await service.resolveParent('session',undefined),parent);assert.equal(resolved,'session');
  const existing={id:'existing'};assert.equal(await service.resolveParent('session',existing),existing);
  service.ctx={get:()=>({resolveAgent:async()=>({})})};
  await assert.rejects(service.resolveParent('session'),/所属会话不可用/);
});

test('人工修订未完成环节保留原合同与调用，不自动恢复或扩大文件权限',()=>{
  const old=normalizeContract({kind:'review',objective:'独立审核',acceptance:['真实浏览器验收'],reviewSources:['frontend'],browser:true});
  const run={id:'r',owner:'o',revision:3,status:'paused',workflow:{nodes:[{id:'accept',type:'stage',contract:old}],edges:[]},nodes:{accept:{state:'pending',items:[]}},calls:[{id:'old',nodeId:'frontend',status:'completed'}],edges:{}};
  const service={active:null,findOwned:(_id,owner)=>{assert.equal(owner,'o');return run;},record(){run.revision++;},snapshot:()=>run};
  const request={id:'r',owner:'o',nodeId:'accept',revision:3,reason:'用户确认按测试和只读审核完成',acceptance:['复核测试并独立审核'],verify:[],browser:false};
  const calls=structuredClone(run.calls);
  assert.throws(()=>reviseContract(service,{...request,inScope:['backend/']}),/不能扩大权限/);
  reviseContract(service,request);
  assert.equal(run.status,'paused');assert.equal(run.contractRevisions[0].previous.browser,true);assert.equal(resolveContract(run.workflow.nodes[0],run).browser,false);
  assert.deepEqual(resolveContract(run.workflow.nodes[0],run).reviewSources,['frontend']);assert.deepEqual(run.calls,calls);
  assert.equal(run.workflow.nodes[0].contract.browser,true,'模板快照不可被覆盖');
  assert.throws(()=>reviseContract(service,request),/状态已变化/);
  run.nodes.accept.state='completed';assert.throws(()=>reviseContract(service,{...request,revision:4}),/尚未完成/);
  run.nodes.accept.state='pending';service.adapter={terminals:{entries:new Map([['t',{pty:{},meta:{runId:'r',nodeId:'accept'}}]])}};
  assert.throws(()=>reviseContract(service,{...request,revision:4}),/先交还/);
});

test('修订循环中的失败环节重新汇合与复审，保留另一实现的完成状态',()=>{
  const contract=normalizeContract({kind:'implementation',objective:'验证后端',inScope:['backend/'],acceptance:['测试通过'],verify:['pytest']});
  const edges=[{id:'be-g',from:'backend',to:'gather'},{id:'fe-g',from:'frontend',to:'gather'},{id:'g-a',from:'gather',to:'accept'},{id:'loop-end',from:'loop',to:'end'}];
  const run={id:'r',revision:1,status:'blocked',workflow:{nodes:[{id:'backend',type:'stage',contract}],edges},nodes:{backend:{state:'blocked',items:[{state:'blocked',parsed:{summary:'原报告'}}]},frontend:{state:'completed',output:'前端完成',items:[]},gather:{state:'completed',output:'旧汇合',items:[]},accept:{state:'blocked',error:'后端未完成',items:[]},loop:{state:'blocked',inRound:false,currentIteration:0,items:[]},end:{state:'skipped',items:[]}},edges:Object.fromEntries(edges.map(edge=>[edge.id,{status:'skipped'}])),calls:[{nodeId:'backend',status:'completed',output:'原始输出'}]};
  const service={active:null,findOwned:()=>run,record(){},snapshot:()=>run,compile:()=>({normalEdges:edges,loopOfNode:new Map([['backend','loop']])})};
  const frontend=structuredClone(run.nodes.frontend),calls=structuredClone(run.calls);
  reviseContract(service,{id:'r',owner:'o',nodeId:'backend',revision:1,reason:'修正报告格式，保留原测试结果',acceptance:['测试通过且有真实证据'],verify:['pytest'],browser:false});
  assert.equal(run.status,'paused');assert.equal(run.nodes.loop.state,'pending');assert.equal(run.nodes.loop.inRound,true);
  assert.equal(run.nodes.gather.state,'pending');assert.equal(run.nodes.accept.state,'pending');assert.equal(run.nodes.end.state,'pending');
  assert.deepEqual(run.nodes.frontend,frontend);assert.deepEqual(run.calls,calls);
  assert.equal(run.contractRevisions[0].dependents.gather.output,'旧汇合');
});
