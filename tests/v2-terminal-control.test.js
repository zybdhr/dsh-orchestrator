import test from 'node:test';
import assert from 'node:assert/strict';
import {controlWorkflowTerminal,canRetryTerminalBootstrap} from '../src/v2/terminal-control.js';
import {OrchestratorV2} from '../src/v2/index.js';

function fixture(){
  const state={id:'run',owner:'owner',status:'paused',nodes:{node:{items:[{id:'item',state:'interrupted'}]}},calls:[{nodeId:'node',itemId:'item',terminalId:'terminal'}]};
  const entry={id:'terminal',meta:{version:2,runId:'run',nodeId:'node',itemId:'item'},sessionId:'native',provider:'codex',binding:'binding',profileKey:'profile',turns:1,started:false};
  let resumed=false,released=false,paused=false,reopened=false;
  const service={findOwned(id,owner){assert.equal(id,'run');if(owner!=='owner')throw Error('会话不匹配');return state;},active:null,record(){},
    control(){paused=true;},async resume(value){assert.equal(value.confirmInterrupted,true);resumed=true;}};
  const pool={snapshot(value){return {id:value.id,canReopen:value.started===true&&['closed','exited','failed'].includes(value.status)};},async takeover(){return{lease:'lease'};},async reopen(){reopened=true;return{id:'terminal',status:'waiting',control:'human',lease:'reopened-lease'};},async release(){released=true;return{id:'terminal'};},async input(){return{};}};
  return{service,pool,entry,state,get resumed(){return resumed;},get released(){return released;},get paused(){return paused;},get reopened(){return reopened;}};
}
test('工作流终端按会话校验归属，交还只恢复对应工作项的原生历史',async()=>{
  const f=fixture();await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'other',action:'input'}),/会话不匹配/);
  await controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'release',resume:true});
  assert(f.released&&f.resumed);assert.equal(f.state.nodes.node.items[0].session.id,'native');
});
test('接管暂停对应工作流；已结束流程不能交还并重跑；伪造工作项不能操作终端',async()=>{
  const f=fixture();f.service.active={id:'run'};
  await controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'takeover'});assert(f.paused);
  f.state.status='completed';
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'release',resume:true}),/已结束/);assert(!f.released);
  f.entry.meta.itemId='other';
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'input'}),/未关联/);
});

test('已退出但可恢复的工作流终端只重新打开并接管，不自动恢复运行',async()=>{
  const f=fixture(); f.entry.started=true; f.entry.status='exited';
  const result=await controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'reopen'});
  assert(f.reopened); assert.equal(result.lease,'reopened-lease'); assert(!f.resumed); assert(!f.paused);
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'other',action:'reopen'}),/会话不匹配/);
  f.entry.started=false;
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'reopen'}),/没有可恢复/);
  f.entry.started=true; f.state.status='completed';
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'reopen'}),/运行已结束/);
});

test('重新打开拒绝仍有活动编排，避免并行接管旧原生会话',async()=>{
  const f=fixture(); f.entry.started=true; f.entry.status='exited'; f.service.active={id:'another-run'};
  await assert.rejects(controlWorkflowTerminal(f.service,f.pool,f.entry,{owner:'owner',action:'reopen'}),/活动编排/);
  assert(!f.reopened);
});

test('归属缺失且 CLI 尚未启动时可以显式重试；已执行或被取消的运行不能重试',async()=>{
  const f=fixture(),run=f.state;
  run.status='failed';run.workflow={nodes:[{id:'node',type:'stage'}],edges:[]};run.executions=1;run.events=[];
  run.nodes.node.state='failed';run.calls=[{id:'old',status:'failed',error:'缺少终端任务归属信息',sessionId:'',output:''}];
  assert(canRetryTerminalBootstrap(run));
  for(const patch of [{terminalId:'t'},{sessionId:'native'},{output:'已执行'},{error:'其他错误'}])assert(!canRetryTerminalBootstrap({...run,calls:[{...run.calls[0],...patch}]}));
  assert(!canRetryTerminalBootstrap({...run,status:'cancelled'}));
  const service=Object.create(OrchestratorV2.prototype);let launched,selection;
  Object.assign(service,{active:null,findOwned:()=>run,ctx:{get:()=>({resolveAgent:async()=>({agent:{id:'owner'}})})},
    preflight:async()=>{},record(){},launch(value){launched=value;},
    sessionEntry:{entry:()=>({runId:'older-cancelled'}),write:value=>{selection=value;}}});
  await service.retryTerminalBootstrap({id:run.id,owner:run.owner});
  assert.equal(launched,run);assert.equal(run.status,'running');assert.equal(run.calls[0].id,'old');
  assert.equal(run.calls[0].error,'缺少终端任务归属信息');assert.deepEqual(run.nodes,{});
  assert.equal(selection.runId,run.id);
});
