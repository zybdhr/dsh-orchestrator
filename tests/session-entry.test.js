import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionWorkflowEntry, mountSessionEntry} from '../src/v2/session-entry.js';
import {V2Store} from '../src/v2/store.js';
import {OrchestratorV2} from '../src/v2/index.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsho-entry-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const agent = {id:'main',status:'idle',ctx:{},session:{header:{cwd:root}}};
  const flow = {id:'flow',name:'仅后端检查',nodes:[{id:'end',type:'end',title:'结束'}],edges:[]};
  const flow2 = {id:'flow-2',name:'第二个流程',nodes:[{id:'end',type:'end',title:'结束'}],edges:[]};
  const runId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const runIds=[runId,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
  let calls=0, request, sent=[], nextStatus='paused';
  const service = {root,store:new V2Store(root),identities:()=>[],workflows:()=>[flow,flow2],findWorkflow:id=>[flow,flow2].find(item=>item.id===id) ?? null,
    ctx:{get:name=>name==='sessionController'?{resolveAgent:async()=>({agent})}:{composedPreset:()=> 'orchestrator'}},
    start:async value=>{calls++;request=value;const run={version:2,id:runIds[calls-1] ?? `dddddddd-dddd-4ddd-8ddd-${String(calls).padStart(12,'0')}`,status:nextStatus,nodes:{},...value};nextStatus='paused';delete run.parentAgent;delete run.signal;service.store.writeRun(run);return run;},
    postMessage:async value=>{if (!sent.some(item=>value.sourceId && item.sourceId===value.sourceId)) sent.push(value);}};
  const entry = new SessionWorkflowEntry(service);service.sessionEntry=entry;
  const messages=[{id:'first',role:'user',source:{kind:'user'},content:[{type:'text',text:'只检查接口，报告后让我确认'}]}];
  return {agent,entry,service,messages,flow,flow2,runId,runIds,get calls(){return calls;},get request(){return request;},get sent(){return sent;},setStartStatus(status){nextStatus=status;}};
}

function startOptions(f, workflowId='flow', goal='继续检查') {
  return {owner:f.agent.id,workflowId,goal,cwd:f.agent.session.header.cwd,parentAgent:f.agent};
}

function sessionGuard(f) {
  let guard;
  mountSessionEntry({tools:{guard:fn=>{guard=fn;}},on(){},systemPrompt:{section(){}}},f.service);
  return name=>guard({agent:f.agent,name});
}

test('选择流程不执行，首条用户消息使用原会话和项目启动一次，补充消息与重启不重复',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');assert.equal(f.calls,0);
  await f.entry.accept({agent:f.agent,messages:f.messages,signal});
  assert.equal(f.calls,1);assert.equal(f.request.owner,'main');assert.equal(f.request.cwd,f.agent.session.header.cwd);
  assert.equal(f.request.parentAgent,f.agent);assert.equal(f.request.goal,'只检查接口，报告后让我确认');
  await f.entry.accept({agent:f.agent,messages:f.messages,signal});assert.equal(f.calls,1);
  const selected=f.entry.entry('main');f.entry.write({...selected,runId:undefined});
  const recovered=new SessionWorkflowEntry(f.service);
  assert.equal(recovered.state('main').runId,f.runId);
  await recovered.accept({agent:f.agent,messages:f.messages,signal});assert.equal(f.calls,1);
  assert.equal(f.sent.length,0,'启动目标不能再次作为指示发送');
  await assert.rejects(recovered.select('main','flow'),/已启动流程/);
});

test('会话后续指示进入通道，重复消息按来源去重，唯一问题回复到原工作项',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');await f.entry.accept({agent:f.agent,messages:f.messages,signal});
  const run=f.service.store.readRun(f.runId);
  run.messages=[{id:'question',status:'waiting_for_user',nodeId:'analysis',itemId:'worker'}];
  f.service.store.writeRun(run);
  const reply={id:'reply',role:'user',source:{kind:'user'},content:[{type:'text',text:'只调整看板'}]};
  await f.entry.accept({agent:f.agent,messages:[reply],signal,sessionTools:'full'});
  await f.entry.accept({agent:f.agent,messages:[reply],signal,sessionTools:'full'});
  assert.equal(f.sent.length,1);assert.deepEqual(f.sent[0],{id:f.runId,owner:'main',text:'只调整看板',sourceId:'reply',replyTo:'question',nodeId:'analysis',itemId:'worker',resume:true});
  run.messages.push({id:'question2',status:'waiting_for_user',nodeId:'other',itemId:'worker2'});f.service.store.writeRun(run);
  await f.entry.accept({agent:f.agent,messages:[{...reply,id:'new',content:[{type:'text',text:'先检查现状'}]}],signal,sessionTools:'full'});
  assert.equal(f.sent[1].replyTo,undefined,'多个问题不能猜测回复对象');
});

test('同一批后续消息仅首条回复待答问题，后续指示不复用已回答的问题',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');await f.entry.accept({agent:f.agent,messages:f.messages,signal});
  const run=f.service.store.readRun(f.runId);
  run.messages=[{id:'question',status:'waiting_for_user',nodeId:'analysis',itemId:'worker'}];f.service.store.writeRun(run);
  const messages=['只调整看板','保持已有功能'].map((text,index)=>({id:`batch-${index}`,role:'user',source:{kind:'user'},content:[{type:'text',text}]}));
  await f.entry.accept({agent:f.agent,messages,signal,sessionTools:'write'});
  assert.equal(f.sent.length,2);assert.equal(f.sent[0].replyTo,'question');assert.equal(f.sent[1].replyTo,undefined);
});

test('编排器完成通知不作为用户指示回流到工作流',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');
  await f.entry.accept({agent:f.agent,messages:f.messages,signal});
  const notice={id:'completion-notice',role:'user',source:{kind:'orchestrator',form:'notice',runId:f.runId,status:'completed'},
    content:[{type:'text',text:'工作流已完成，请向用户报告结果。'}]};
  await f.entry.accept({agent:f.agent,messages:[notice],signal});
  assert.equal(f.sent.length,0,'内部完成通知不能变成工作流用户指示');

  const userMessage={id:'real-user-message',role:'user',source:{kind:'user'},content:[{type:'text',text:'补充检查日志'}]};
  await f.entry.accept({agent:f.agent,messages:[notice,userMessage],signal});
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].sourceId,userMessage.id);
  assert.equal(f.sent[0].text,'补充检查日志');
});

test('未选择流程、非编排模式、子代理和取消的请求不启动业务',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await assert.rejects(f.entry.accept({agent:f.agent,messages:f.messages,signal,sessionTools:'monitor'}),/先在输入框旁选择/);
  await f.entry.select('main','flow');
  f.agent.session.header.origin='subagent';
  await f.entry.accept({agent:f.agent,messages:f.messages,signal});assert.equal(f.calls,0);
  delete f.agent.session.header.origin;
  await assert.rejects(f.entry.accept({agent:f.agent,messages:f.messages,signal:AbortSignal.abort()}),/启动已取消/);
  f.service.ctx.get=name=>name==='sessionController'?{resolveAgent:async()=>({agent:f.agent})}:{composedPreset:()=> 'standard'};
  await assert.rejects(f.entry.select('main','flow'),/先选择/);assert.equal(f.calls,0);
});

test('write/full 无运行时简单任务不自动启动，流程选择只在需要流程时使用',async t=>{
  for (const sessionTools of ['write','full']) {
    const unselected=fixture(t),signal=new AbortController().signal;
    await unselected.entry.accept({agent:unselected.agent,messages:unselected.messages,signal,sessionTools});
    assert.equal(unselected.calls,0,`${sessionTools} 未选工作流时不启动`);

    const selected=fixture(t);
    await selected.entry.select('main','flow');
    await selected.entry.accept({agent:selected.agent,messages:selected.messages,signal,sessionTools});
    assert.equal(selected.calls,0,`${sessionTools} 已选工作流但没有活动运行时不启动`);
    const guidance=selected.entry.guidance(selected.agent,{sessionTools});
    assert.match(guidance,/简单/);
    assert.match(guidance,/orchestrator_flow_(start|run)/);
    assert.doesNotMatch(guidance,/没有选中流程时，请引导用户先选择/);
  }
});

test('预检失败保留可重试选择，作用域提示词绑定已存在运行，拒绝的消息不启动',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');
  const start=f.service.start;f.service.start=async()=>{throw Error('模型不可用');};
  await assert.rejects(f.entry.accept({agent:f.agent,messages:f.messages,signal}),/模型不可用/);
  assert.equal(f.entry.state('main').locked,false);assert.equal(f.entry.state('main').error,'模型不可用');
  f.service.start=start;
  let hook,section,guard;mountSessionEntry({tools:{guard:fn=>{guard=fn;}},on:(_name,fn)=>{hook=fn;},systemPrompt:{section:value=>{section=value;}}},f.service);
  assert.deepEqual(await hook({agent:f.agent,messages:f.messages,signal},async()=>({kind:'reject'})),{kind:'reject'});
  assert.equal(f.calls,0);
  assert.match(guard({agent:f.agent,name:'orchestrator_create'}),/orchestrator_flow_start/);
  assert.match(guard({agent:f.agent,name:'orchestrator_run'}),/orchestrator_flow_start/);
  assert.equal(guard({agent:f.agent,name:'orchestrator_flow_start'}),undefined);
  assert.equal(guard({agent:f.agent,name:'orchestrator_flow_run'}),undefined);
  assert.equal(guard({agent:f.agent,name:'orchestrator_flow_status'}),undefined);
  await hook({agent:f.agent,messages:f.messages,signal},async()=>({kind:'enter',messages:f.messages}));
  assert.match(section.text({scope:f.agent}),new RegExp(f.runId));assert.match(section.text({scope:f.agent}),/orchestrator_flow_status/);
});

test('终态可显式启动下一轮，更新当前 runId，保留历史运行并使用独立 entryKey',async t=>{
  for (const status of ['completed','failed','cancelled']) {
    const f=fixture(t),signal=new AbortController().signal;
    await f.entry.select('main','flow');f.setStartStatus(status);
    const first=await f.entry.start({...startOptions(f,'flow',`${status} 轮`),signal});
    assert.equal(first.status,status);
    assert.equal(f.entry.state('main').runId,first.id);
    assert.equal(f.entry.state('main').locked,false);
    const firstRun=f.service.store.readRun(first.id);
    assert.ok(firstRun.entryKey);
    const guard=sessionGuard(f);
    assert.equal(guard('orchestrator_flow_start'),undefined);
    assert.equal(guard('orchestrator_flow_run'),undefined);
    await f.entry.select('main','flow-2');
    assert.equal(f.entry.state('main').workflowId,'flow-2');
    const second=await f.entry.start({...startOptions(f,'flow-2','下一轮'),signal});
    assert.equal(second.status,'paused');
    assert.equal(f.service.store.readRun(first.id).status,status);
    assert.notEqual(f.service.store.readRun(second.id).entryKey,firstRun.entryKey);
    assert.equal(f.entry.entry('main').runId,second.id);
    assert.deepEqual(f.service.store.runIds().sort(),[first.id,second.id].sort());
  }
});

test('running、paused、blocked 和 pending 状态锁定会话，阻止创建第二轮',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');
  for (const status of ['running','paused','blocked']) {
    f.setStartStatus(status);
    const run=await f.entry.start({...startOptions(f),signal});
    assert.equal(run.status,status);
    assert.equal(f.entry.state('main').locked,true);
    const guard=sessionGuard(f);
    assert.match(guard('orchestrator_flow_start'),/尚未结束/);
    assert.match(guard('orchestrator_flow_run'),/尚未结束/);
    await assert.rejects(f.entry.start({...startOptions(f,'flow','重复启动'),signal}),/运行|启动/);
    await assert.rejects(f.entry.select('main','flow-2'),/已启动流程/);
    const stored=f.service.store.readRun(run.id);
    stored.status='completed';f.service.store.writeRun(stored);
    assert.equal(guard('orchestrator_flow_start'),undefined);
    assert.equal(guard('orchestrator_flow_run'),undefined);
  }

  let release;
  const realStart=f.service.start;
  f.service.start=value=>new Promise(resolve=>{release=async()=>resolve(await realStart(value));});
  const pending=f.entry.start({...startOptions(f,'flow','等待中的启动'),signal});
  assert.equal(f.entry.state('main').locked,true);
  const guard=sessionGuard(f);
  assert.match(guard('orchestrator_flow_start'),/正在启动/);
  assert.match(guard('orchestrator_flow_run'),/正在启动/);
  await assert.rejects(f.entry.start({...startOptions(f,'flow','并发启动'),signal}),/启动|运行/);
  await release();
  await pending;
  assert.equal(f.entry.state('main').locked,true);
});

test('终态后的查询消息不自动创建下一轮，提示新任务使用显式工作流入口',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');f.setStartStatus('completed');
  await f.entry.start({...startOptions(f,'flow','首轮目标'),signal});
  const message={id:'after-terminal',role:'user',source:{kind:'user'},content:[{type:'text',text:'请查询首轮结果'}]};
  await f.entry.accept({agent:f.agent,messages:[message],signal});
  assert.equal(f.calls,1);
  assert.equal(f.sent.length,0);
  const guidance=f.entry.guidance(f.agent);
  assert.match(guidance,/orchestrator_flow_(start|run)/);
  assert.match(guidance,/orchestrator_flow_status/);
});

test('full 模式下已完成运行后的简单任务不自动启动新运行',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');f.setStartStatus('completed');
  const completed=await f.entry.start({...startOptions(f,'flow','先前任务'),signal});
  assert.equal(completed.status,'completed');
  await f.entry.accept({agent:f.agent,messages:[{id:'after-completed',role:'user',source:{kind:'user'},
    content:[{type:'text',text:'启动服务'}]}],signal,sessionTools:'full'});
  assert.equal(f.calls,1);
  assert.equal(f.sent.length,0);
  assert.match(f.entry.guidance(f.agent,{sessionTools:'full'}),/简单/);
});

test('运行已落盘但 runId 尚未提交时，重启后按 reservation 恢复且不重复启动',async t=>{
  const f=fixture(t),signal=new AbortController().signal;
  await f.entry.select('main','flow');
  const write=f.entry.write.bind(f.entry);
  f.entry.write=entry=>{if (entry.runId) throw Error('simulated crash after run persistence');return write(entry);};
  await assert.rejects(f.entry.start({...startOptions(f),signal,messageIds:f.messages.map(message=>message.id)}),/simulated crash/);
  assert.equal(f.calls,1);
  const persisted=f.service.store.readRun(f.runIds[0]);
  assert.ok(persisted.entryKey);
  const recovered=new SessionWorkflowEntry(f.service);
  assert.equal(recovered.state('main').runId,f.runIds[0]);
  await assert.rejects(recovered.start({...startOptions(f,'flow','重复恢复启动'),signal}),/运行|启动/);
  await recovered.accept({agent:f.agent,messages:f.messages,signal});
  assert.equal(f.calls,1);
  assert.equal(f.sent.length,0);
});

test('两个会话同时启动时只允许一个进入启动预检',async()=>{
  const service=Object.create(OrchestratorV2.prototype);service.active=null;
  let release;
  service.startPrepared=async()=>new Promise(resolve=>{release=resolve;});
  const first=service.start({});
  await assert.rejects(service.start({}),/已有运行/);
  release('started');assert.equal(await first,'started');assert.equal(service.starting,false);
});

test('更新前已有任务的会话仍可查询和恢复，不要求重选流程或自动启动',async t=>{
  const f=fixture(t);f.service.v1={list:()=>[{owner:'main',status:'paused'}]};
  await f.entry.accept({agent:f.agent,messages:f.messages,signal:new AbortController().signal});
  assert.equal(f.calls,0);assert.match(f.entry.guidance(f.agent),/已有历史编排运行/);
});

test('启动预检期间被取消，不写入或执行运行',async t=>{
  const f=fixture(t),controller=new AbortController(),service=Object.create(OrchestratorV2.prototype);
  let written=false,launched=false;
  Object.assign(service,{active:null,config:{maxConcurrency:1},findWorkflow:()=>f.flow,identities:()=>[],
    capabilities:()=>[],native:{schemas:()=>[]},store:{writeRun:()=>{written=true;}},
    preflight:async()=>{controller.abort();},launch:()=>{launched=true;}});
  await assert.rejects(service.start({owner:'main',workflowId:'flow',goal:'入口验收',cwd:f.agent.session.header.cwd,signal:controller.signal}),/启动已取消/);
  assert.equal(written,false);assert.equal(launched,false);
});
