import {evaluateCompletion} from './quality.js';
import {bounded,now,assert} from './schema.js';

/** 仅重检首个需求报告的旧门禁误阻塞，不重跑模型，不执行命令，也不替用户确认。 */
export function requirementsRecheckNode(run) {
  if(run.status!=='blocked')return '';
  for(const node of run.workflow.nodes){
    const nr=run.nodes[node.id],contract=nr?.contract;
    if(!node.requireConfirmation||contract?.kind!=='requirements'||contract.verify.length||contract.inScope.length||contract.deliverables.length||contract.browser)continue;
    if(nr.state!=='blocked'||nr.error!=='交付门禁：存在验证失败的命令'||nr.items.length!==1)continue;
    const item=nr.items[0];
    if(item.role&&item.role!=='work'||item.parsed?.status!=='ok'||item.state!=='blocked')continue;
    if(run.workflow.nodes.some(other=>other.id!==node.id&&other.type!=='start'&&run.nodes[other.id]?.state==='completed'))continue;
    if(!run.calls.length||run.calls.some(call=>call.status!=='completed'))continue;
    if(evaluateCompletion(contract,item.parsed).ok)return node.id;
  }
  return '';
}

export function recheckRequirements(service,{id,owner,nodeId}) {
  assert(!service.active&&!service.starting,'请先等待当前执行结束');
  const run=service.findOwned(id,owner);
  assert(requirementsRecheckNode(run)===nodeId&&nodeId,'该报告不符合仅重新检查门禁的条件');
  const nr=run.nodes[nodeId],item=nr.items[0],gate=evaluateCompletion(nr.contract,item.parsed);
  item.state='completed';item.error='';item.quality={...item.quality,...gate};
  nr.parsed=item.parsed;nr.output=bounded(JSON.stringify({summary:item.parsed.summary,data:item.parsed.data}));
  nr.quality={kind:'requirements',verdict:gate.verdict,findings:gate.findings,warnings:gate.warnings,reviewed:[]};
  nr.state='waiting';nr.error='';nr.confirmation={status:'pending',requestedAt:now()};
  for(const value of Object.values(run.nodes))if(value.state==='skipped'){value.state='pending';value.endedAt=null;}
  for(const value of Object.values(run.edges))if(value.status==='skipped')value.status='pending';
  run.status='paused';run.pauseRequested=true;run.blockedReason='需求澄清报告等待用户确认；待验证事项未被标记为通过';
  service.record(run,'requirements-rechecked','仅重新检查既有需求报告；保留失败命令与待验证事项，等待用户确认',{nodeId});
  return service.snapshot(id,owner);
}
/** 已结束且有完整结果的确认环节可退回修订，失败门禁不能直接批准。 */
export function canReviseStage(run, nodeId) {
  const stage=run.workflow?.nodes?.find(node=>node.id===nodeId),nr=run.nodes?.[nodeId];
  return Boolean(run.status==='blocked'&&stage?.requireConfirmation&&nr?.state==='blocked'&&nr.error?.startsWith('交付门禁：')
    &&nr.items?.length&&nr.items.every(item=>item.parsed&&['blocked','completed'].includes(item.state))
    &&run.calls?.filter(call=>call.nodeId===nodeId).length
    &&run.calls.filter(call=>call.nodeId===nodeId).every(call=>call.status==='completed'));
}
