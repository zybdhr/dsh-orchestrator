import {assert, clone, now, compileWorkflow} from './schema.js';
import {normalizeContract, resolveContract, pathMatchesScope} from './quality.js';

/** 人工修订仅影响本次尚未完成的环节；保留旧合同、工作项和所有调用记录。 */
export function reviseContract(service,{id,owner,nodeId,revision,reason,acceptance,verify,browser,inScope,deliverables}) {
  assert(!service.active&&!service.starting,'请先暂停并等待活动调用停止');
  const run=service.findOwned(id,owner),node=run.workflow.nodes.find(value=>value.id===nodeId),nr=run.nodes[nodeId];
  assert(['paused','blocked'].includes(run.status)&&run.revision===revision,'运行状态已变化，请刷新后重新修订');
  assert(node?.type==='stage'&&node.contract&&!['completed','waiting','running'].includes(nr?.state),'只能修订尚未完成且不在执行或确认中的环节');
  assert(!run.calls.some(call=>call.nodeId===nodeId&&['running','starting'].includes(call.status)),'请先停止该环节调用');
  assert(![...(service.adapter?.terminals?.entries?.values()??[])].some(entry=>entry.pty&&entry.meta.runId===id&&entry.meta.nodeId===nodeId),'请先交还并关闭该环节终端，避免旧合同继续执行');
  assert(typeof reason==='string'&&reason.trim()&&reason.length<=4000,'请说明本次验收要求的调整原因');
  assert(typeof browser==='boolean','浏览器验收要求无效');
  const previous=resolveContract(node,run);
  assert(previous,'该环节没有可修订的工作合同');
  const next=normalizeContract({...previous,sourceId:'',acceptance,verify,browser,
    ...(inScope===undefined?{}:{inScope}),...(deliverables===undefined?{}:{deliverables})});
  assert(next.inScope.every(path=>previous.inScope.some(scope=>pathMatchesScope(path,scope))),'本次修订只能缩小已有文件范围，不能扩大权限');
  assert(next.deliverables.every(path=>next.inScope.some(scope=>pathMatchesScope(path,scope))),'交付文件必须位于修订后的范围内');
  const history=run.contractRevisions??=[],dependents={};
  history.push({nodeId,reason,at:now(),previous:clone(previous),next:clone(next),items:clone(nr?.items??[]),dependents});
  run.contractOverrides??={};run.contractOverrides[nodeId]=next;
  if(nr)Object.assign(nr,{state:'pending',items:[],plan:null,contract:null,parsed:null,output:'',error:'',quality:null,endedAt:null});
  const affected=new Set([nodeId]);
  const compiled=service.compile?service.compile(run.workflow):compileWorkflow(run.workflow);
  for(let count=-1;count!==affected.size;) {
    count=affected.size;
    for(const edge of compiled.normalEdges)if(affected.has(edge.from))affected.add(edge.to);
  }
  for(const key of affected) {
    if(key===nodeId||!run.nodes[key])continue;
    dependents[key]=clone(run.nodes[key]);
    Object.assign(run.nodes[key],{state:'pending',items:[],plan:null,parsed:null,output:'',error:'',quality:null,endedAt:null});
  }
  const loopId=compiled.loopOfNode.get(nodeId),loop=run.nodes[loopId];
  if(loop&&['blocked','failed','interrupted'].includes(loop.state)) {
    dependents[loopId]=clone(loop);
    Object.assign(loop,{state:'pending',inRound:true,error:'',endedAt:null});
    affected.add(loopId);
    for(const edge of compiled.normalEdges.filter(edge=>edge.from===loopId))if(run.nodes[edge.to]?.state==='skipped')run.nodes[edge.to].state='pending';
  }
  for(const edge of compiled.normalEdges)if(affected.has(edge.from)&&run.edges[edge.id])run.edges[edge.id].status='pending';
  run.status='paused';run.pauseRequested=true;
  run.blockedReason='本次验收要求已修订，等待显式恢复';
  service.record(run,'contract-revision',`已修订「${node.title}」本次验收要求：${reason}`,{nodeId});
  return service.snapshot(id,owner);
}
