import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {normalizeContract, normalizeWorkspacePath, classifyChangedPath, evaluateCompletion, buildCoverageMatrix} from '../src/v2/quality.js';
import {snapshotWorkspace, changedBetween} from '../src/v2/artifacts.js';
import {RunEngine} from '../src/v2/runner.js';
import {validateWorkflow, compileWorkflow} from '../src/v2/schema.js';

const contract = () => normalizeContract({kind:'implementation', objective:'修复接口', acceptance:['接口返回正确'], verify:['npm test'], inScope:['backend/']});
const report = (data = {}) => ({structured:true,status:'ok',summary:'完成',evidence:'本次调用的验证记录', data:{
  acceptanceResults:[{criterion:'接口返回正确',status:'passed',evidence:'接口测试输出'}], commandsRun:[{command:'npm test',status:'passed',exitCode:0,evidence:'测试通过'}], changedPaths:['backend/api.js'], ...data}});

test('范围分类拒绝路径逃逸、凭据及未声明文件，并尊重排除范围', () => {
  for (const path of ['../a','/tmp/a','C:\\a','~/.dsh/a','a\0b']) assert.equal(normalizeWorkspacePath(path),undefined);
  assert.equal(classifyChangedPath('backend/api.js',['backend/']), 'in_scope');
  assert.equal(classifyChangedPath('backend-old/api.js',['backend/']), 'undeclared');
  assert.equal(classifyChangedPath('backend/private/a.js',['backend/'],['backend/private/']), 'out_of_scope');
  for (const path of ['.git/config','.dsh/a','.env.local','backend/secrets/key','id_rsa.pub']) assert.equal(classifyChangedPath(path,['./']), 'out_of_scope');
});
test('验收与命令必须精确逐项覆盖，不能用同样条数的假报告放行', () => {
  assert(evaluateCompletion(contract(), report()).ok);
  assert(!evaluateCompletion(contract(), report({acceptanceResults:[{criterion:'另一个无关条件',status:'passed',evidence:'伪覆盖'}]})).ok);
  assert(!evaluateCompletion(contract(), report({commandsRun:[{command:'echo ok',status:'passed',evidence:'不是要求的命令'}]})).ok);
  assert(!evaluateCompletion(contract(), report({commandsRun:[{command:'npm test',status:'passed',exitCode:1,evidence:'失败'}]})).ok);
  assert(!evaluateCompletion(contract(), report({changedPaths:{}})).ok);
  assert(!evaluateCompletion(contract(), report(), {changedPaths:['frontend/unrelated.js']}).ok);
});
test('复审不能带未解决重大问题通过，合法修改意见可驱动返工，浏览器验收需工具与步骤证据', () => {
  const c=normalizeContract({kind:'review',objective:'独立验收',acceptance:['接口返回正确'],reviewSources:['impl'],browser:true});
  const browserChecks=[{url:'http://localhost:1234',steps:['点击提交'],status:'passed',evidence:'截图与状态'}];
  const pass=report({verdict:'pass',approved:true,findings:[],browserChecks});
  assert(!evaluateCompletion(c,pass).ok);
  assert(evaluateCompletion(c,pass,{browserTools:true}).ok);
  assert(!evaluateCompletion(c,report({...pass.data,findings:[{id:'F1',severity:'high',problem:'功能未完成',requiredFix:'修复功能'}]}),{browserTools:true}).ok);
  const revision=report({verdict:'needs_revision',approved:false, findings:[{id:'F1',severity:'high',problem:'提交失败',requiredFix:'修复接口',file:'backend/api.js'}],
    acceptanceResults:[{criterion:'接口返回正确',status:'failed',evidence:'点击提交出现 500'}],browserChecks:[{...browserChecks[0],status:'failed'}]});
  assert(evaluateCompletion(c,revision,{browserTools:true}).ok);
});
test('需求覆盖矩阵如实区分缺失、阻塞与完成', () => {
  assert.deepEqual(buildCoverageMatrix(['R1','R2','R3'],[{id:'a',status:'completed',coverageOf:['R1']},{id:'b',status:'blocked',coverageOf:['R2']}]).map(row=>row.status),['passed','blocked','missing']);
});

const fixture = t => {
  const root=mkdtempSync(join(tmpdir(),'dsho-quality-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'backend'));writeFileSync(join(root,'backend/api.js'),'before');
  return root;
};
test('Git 审计保留已有脏文件基线，并识别其后修改与范围外新文件', async t => {
  const root=fixture(t);
  execFileSync('git',['init','-q',root]);
  const before=await snapshotWorkspace(root,['backend/']);
  writeFileSync(join(root,'backend/api.js'),'after');writeFileSync(join(root,'other.js'),'unexpected');
  const after=await snapshotWorkspace(root,['backend/']);
  assert.equal(after.mode,'git-and-content');assert.equal(after.gaps.length,0);
  assert.deepEqual(changedBetween(before,after).sort(),['backend/api.js','other.js']);
});
test('产物审计拒绝通过中间符号链接读取项目外文件', async t => {
  const root=fixture(t), outside=mkdtempSync(join(tmpdir(),'dsho-outside-'));
  t.after(()=>rmSync(outside,{recursive:true,force:true}));writeFileSync(join(outside,'secret.txt'),'not-readable-by-audit');
  symlinkSync(outside,join(root,'link'));
  const snapshot=await snapshotWorkspace(root,['link/']);
  assert(snapshot.gaps.length);assert.equal(Object.keys(snapshot.files).length,0);
});

const people=[{id:'dev',name:'开发',model:{backend:'dsh'},tools:{dsh:[]}}, {id:'qa',name:'验收',model:{backend:'dsh'},tools:{dsh:[]}}];
const stage=(id,identity,quality)=>({id,type:'stage',title:id,identities:[{identityId:identity,duties:'执行',access:id==='impl'?'write':'read'}],requirements:{},contract:quality});
const reviewContract=()=>normalizeContract({kind:'review',objective:'复审实现',acceptance:['接口返回正确'],reviewSources:['impl']});
async function execute(t,{review=true,self=false,mutateReview=false,qualityResponse=true,goalItems=[],reviewKind='review'}={}) {
  const root=fixture(t), calls=[];
  const nodes=[stage('impl','dev',contract()),...(review?[stage('review',self?'dev':'qa',{...reviewContract(),kind:reviewKind})]:[]),{id:'end',type:'end',title:'结束'}];
  const flow=validateWorkflow({name:'质量验证',nodes,edges:review?[{id:'e1',from:'impl',to:'review'},{id:'e2',from:'review',to:'end'}]:[{id:'e1',from:'impl',to:'end'}]},people);
  const run={id:'test',workflow:flow,identities:people,goal:'修复',cwd:root,nodes:{},edges:{},calls:[],events:[],executions:0,goalItems,
    config:{maxConcurrency:2,identityConcurrency:1,maxExecutions:20,taskTimeoutMs:1000}};
  const service={compile:compileWorkflow,saveRun(){},record(run,type,message){run.events.push({type,message});},preflightTools(){},hub:{
    async resolve(){return{backend:'dsh',display:'test'};},binding(){return'test';},async invoke(request){
      const id=request.prompt.includes('环节：review')?'review':'impl';calls.push(id);
      if(id==='impl')writeFileSync(join(root,'backend/api.js'),'implemented');
      if(id==='review'&&mutateReview)writeFileSync(join(root,'backend/api.js'),'changed-during-review');
      const value=report(id==='review'?{verdict:'pass',approved:true,findings:[]}:{coverageOf:['R1']});
      if(!qualityResponse)value.data.acceptanceResults=[];
      return{text:JSON.stringify(value),toolCalls:[],sessionId:'session'};
    }}};
  const result=await new RunEngine(service).execute(run,{signal:new AbortController().signal});
  return{run,result,calls,root};
}
test('执行器真正阻止口头通过，强合同的未完成成果不解锁下游',async t=>{
  const {run,result,calls}=await execute(t,{qualityResponse:false});
  assert.equal(result.status,'blocked');
  // 验收清单为空属于必填字段缺失：先在原会话限次补正（首次 + 2 次补正），仍缺失则由门禁阻塞，不伪造通过。
  assert.deepEqual(calls,['impl','impl','impl']);
  assert.equal(run.nodes.impl.state,'blocked');
  assert.equal(run.nodes.impl.items[0].remediation.status,'failed');
  assert.equal(run.nodes.review.state,'skipped','补正失败不解锁下游复审');
});
test('实现必须经独立身份复审，且完整需求覆盖后才能交付',async t=>{
  const good=await execute(t,{goalItems:['R1']});assert.equal(good.result.status,'completed');assert(good.run.delivery.ok);
  const missing=await execute(t,{goalItems:['R1','R2']});assert.equal(missing.result.status,'blocked');assert.equal(missing.run.delivery.coverage[1].status,'missing');
  await assert.rejects(execute(t,{self:true}),/独立身份/);
  const impersonated=await execute(t,{reviewKind:'verification'});assert.equal(impersonated.result.status,'blocked');assert.match(impersonated.result.reason,/独立复审/);
  const absent=await execute(t,{review:false});assert.equal(absent.result.status,'blocked');assert.match(absent.result.reason,/独立复审/);
});
test('审查期间代码变化不能复用通过结论',async t=>{
  const {result,run}=await execute(t,{mutateReview:true});assert.equal(result.status,'blocked');assert.match(run.nodes.review.error,/产物.*变化/);
});

test('全栈强门禁绑定 PRD 合同，失败只返工受影响实现，并对最终版本重新验收', async t=>{
  const {fullstackWorkflow,fullstackIdentities}=await import('../src/v2/schema.js');
  const root=fixture(t);mkdirSync(join(root,'frontend'));mkdirSync(join(root,'docs'));
  writeFileSync(join(root,'frontend/page.js'),'before');
  const roles=fullstackIdentities(people), raw=fullstackWorkflow(roles);
  for(const node of raw.nodes)if(node.type==='stage')node.requireConfirmation=false;
  const flow=validateWorkflow(raw,roles), calls=[];let rounds=0;
  const contracts={backend:{objective:'修复接口',inScope:['backend/'],acceptance:['接口返回正确'],verify:['npm test'],coverageOf:['接口可用']},
    frontend:{objective:'修复页面',inScope:['frontend/'],acceptance:['页面可操作'],verify:['npm test'],coverageOf:['页面可用']}};
  const run={id:'full',workflow:flow,identities:roles,goal:'修复平台',cwd:root,nodes:{},edges:{},calls:[],events:[],executions:0,
    config:{maxConcurrency:2,identityConcurrency:1,maxExecutions:30,taskTimeoutMs:1000}};
  const service={compile:compileWorkflow,saveRun(){},record(run,type,message){run.events.push({type,message});},preflightTools(){},hub:{
    resolve:async()=>({backend:'dsh',display:'test'}),binding:()=> 'test',invoke:async request=>{
      const title=/环节：([^\n（]+)/.exec(request.prompt)[1].trim();calls.push(title);
      const node=flow.nodes.find(node=>node.title===title), c=node.contract;
      let data={};
      if(node.id==='analyze')data={verdict:'pass',findings:[]};
      if(node.id==='design') {writeFileSync(join(root,'docs/PRD.md'),'已确认的需求与接口');data={goalItems:['接口可用','页面可用'],workContracts:contracts,deliverables:['docs/PRD.md']};}
      if(['backend','frontend'].includes(node.id)) {const child=contracts[node.id];writeFileSync(join(root,node.id,node.id==='backend'?'api.js':'page.js'),`version-${calls.length}`);
        data={acceptanceResults:child.acceptance.map(criterion=>({criterion,status:'passed',evidence:'测试输出'})),commandsRun:[{command:'npm test',status:'passed',exitCode:0,evidence:'测试通过'}],
          changedPaths:[`${node.id}/${node.id==='backend'?'api.js':'page.js'}`],coverageOf:child.coverageOf};}
      if(node.id==='accept') {rounds++;data={verdict:rounds===1?'needs_revision':'pass',approved:rounds>1,
        findings:rounds===1?[{id:'F1',severity:'high',file:'frontend/page.js',problem:'按钮无响应',requiredFix:'修复 frontend/page.js 的提交按钮'}]:[],
        browserChecks:[{url:'http://localhost:1234',steps:['点击提交并检查结果'],status:rounds===1?'failed':'passed',evidence:'浏览器截图'}]};}
      data.acceptanceResults??=c.acceptance.map(criterion=>({criterion,status:node.id==='accept'&&rounds===1?'failed':'passed',evidence:'逐项核对证据'}));
      return{text:JSON.stringify({status:'ok',summary:title,data,evidence:'实际执行证据'}),toolCalls:node.id==='accept'?[{name:'browser_click',input:{selector:'submit'},confirmed:true}]:[]};
    }}};
  const result=await new RunEngine(service).execute(run,{signal:new AbortController().signal});
  assert.equal(result.status,'completed',run.blockedReason);
  assert.equal(calls.filter(title=>title==='后端实现').length,1);
  assert.equal(calls.filter(title=>title==='前端实现').length,2);
  assert.equal(calls.filter(title=>title==='真实浏览器验收').length,2);
  assert(run.nodes.rework.repairPlan.reuse.includes('backend'));
  assert(run.delivery.ok);assert(run.delivery.coverage.every(row=>row.status==='passed'));
});

test('合同路径含会破坏 CLI 写工具规则的字符时在保存阶段拒绝', () => {
  const base = {kind: 'implementation', objective: '修复接口', acceptance: ['接口返回正确'], verify: ['npm test']};
  assert.throws(() => normalizeContract({...base, inScope: ['a,b']}), /无法授予 CLI 写工具/);
  assert.throws(() => normalizeContract({...base, inScope: ['a"b'], deliverables: []}), /无法授予 CLI 写工具/);
  assert.throws(() => normalizeContract({...base, inScope: ['src/'], deliverables: ['(x).md']}), /无法授予 CLI 写工具/);
  assert(normalizeContract({...base, inScope: ['src app/']}).inScope.includes('src app/'));
});

test('全栈模板使用现实岗位命名，且沿用已有身份时按岗位关键词继承模型', async () => {
  const {fullstackIdentities} = await import('../src/v2/schema.js');
  const roles = fullstackIdentities([]);
  assert.deepEqual(roles.map(item => item.name), ['产品经理', '架构师', '后端工程师', '前端工程师', '测试工程师']);
  // 不得再出现“Agent”这类不直观的临时叫法
  assert(roles.every(item => !item.name.includes('Agent')), '身份名不包含 Agent 后缀');
  // 关键词仍能命中既有身份：按岗位继承模型与工具
  const existing = [
    {name: '前端工程师 · 旧', model: {backend: 'claude-code', model: 'fable'}, tools: {claude: {access: 'read'}}},
    {name: '产品经理 · 旧', model: {backend: 'codex', model: 'gpt-6.1-sol'}, tools: {}},
  ];
  const inherited = fullstackIdentities(existing);
  const byName = Object.fromEntries(inherited.map(item => [item.name, item]));
  assert.equal(byName['前端工程师'].model.model, 'fable');
  assert.equal(byName['产品经理'].model.model, 'gpt-6.1-sol');
  // 写权限仍按岗位区分
  assert.equal(byName['产品经理'].tools.claude.access, 'read');
  assert.equal(byName['后端工程师'].tools.claude.access, 'write');
});
