import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../src/tools.js';
import {SessionWorkflowEntry} from '../src/v2/session-entry.js';
import {V2Store} from '../src/v2/store.js';

function fixture(t, {bound = false} = {}) {
  const root=mkdtempSync(join(tmpdir(),'dsho-dispatch-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const agent={id:'main',status:'idle',ctx:{},session:{header:{cwd:root}}};
  const store=new V2Store(root), calls=[];
  let nextId=0;
  const service={root,store,config:{sessionTools:'monitor'},sessionEntry:null,
    start:async options=>{
      calls.push(options);
      const id=['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'][nextId++];
      const run={version:2,id,status:'completed',nodes:{},...options};
      delete run.parentAgent;delete run.signal;store.writeRun(run);return run;
    },
    wait:async id=>store.readRun(id),summary:run=>run,
    workflows:()=>[],identities:()=>[],findWorkflow:()=>null,list:()=>[],snapshot:()=>{},
    retrySessionNotification:()=>Promise.resolve()};
  service.sessionEntry=new SessionWorkflowEntry(service);
  if (bound) service.sessionEntry.write({owner:'main',workflowId:'flow',key:'selected-entry',error:''});
  const definitions=new Map(),guards=[];
  const ctx={orchestrator:{},orchestratorV2:service,
    tools:{schemas:()=>[],restrict(){},guard(fn){guards.push(fn);},register(tool){definitions.set(tool.name,tool);}},
    on(){},systemPrompt:{section(){}}};
  apply(ctx);
  return {agent,service,calls,definitions,guards};
}

const args=(goal='本轮目标')=>({workflow_id:'flow',goal,cwd:'/project'});

test('flow_start 与 flow_run 经 sessionEntry.start 绑定会话，多轮入口使用不同 reservation',async t=>{
  const f=fixture(t,{bound:true}),exec={agent:f.agent,signal:new AbortController().signal};
  const started=JSON.parse(await f.definitions.get('orchestrator_flow_start').execute(args('第一轮'),exec));
  const completed=JSON.parse(await f.definitions.get('orchestrator_flow_run').execute(args('第二轮'),exec));
  assert.equal(started.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(completed.id,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[0].owner,'main');
  assert.equal(f.calls[0].workflowId,'flow');
  assert.ok(f.calls[0].entryKey);
  assert.ok(f.calls[1].entryKey);
  assert.notEqual(f.calls[0].entryKey,f.calls[1].entryKey);
  assert.equal(f.service.sessionEntry.entry('main').runId,completed.id);
  assert.equal(f.service.store.readRun(started.id).status,'completed');
});

test('没有会话工作流绑定时，flow_start 直接调用 v2.start',async t=>{
  const f=fixture(t),exec={agent:f.agent,signal:new AbortController().signal};
  const result=JSON.parse(await f.definitions.get('orchestrator_flow_start').execute(args(),exec));
  assert.equal(result.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].owner,'main');
  assert.equal(f.calls[0].workflowId,'flow');
  assert.equal(f.calls[0].entryKey,undefined);
});
