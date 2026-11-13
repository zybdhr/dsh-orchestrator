import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {VisibleTerminals} from '../src/visible-terminals.js';
import {hookEvent, writeFailureEvent, MAX_AGENT_OUTPUT_BYTES, MAX_HOOK_ENVELOPE_BYTES, AGENT_OUTPUT_TOO_LARGE_ERROR, HOOK_ENVELOPE_TOO_LARGE_ERROR, permissionRequestHash} from '../src/terminal-hook.mjs';
import {BackendHub} from '../src/v2/backends.js';
import {DshAdapter} from '../src/adapter.js';
import {RunEngine} from '../src/v2/runner.js';
import {compileWorkflow,validateWorkflow} from '../src/v2/schema.js';

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsho-terminal-'));
  const handles = [], sessions = []; let pool;
  const ctx = {subagents: {getProvider: () => ({config: {env: {}}})}, subprocess: {
    async spawnTerminal(spec) {
      const done = Promise.withResolvers(), output = new PassThrough();
      const handle = {output, done: done.promise, writes: [], spec,
        async write(text) {
          this.writes.push(text);
          if (text === '\r' && options.complete !== false) {
            const entry = [...pool.entries.values()].find(entry => entry.pty === handle);
            const active = JSON.parse(readFileSync(join(entry.directory, 'active.json')));
            writeFileSync(join(entry.directory, 'event.json'), JSON.stringify({eventId: active.jobId, type: 'completed', jobId: active.jobId,
              sessionId: options.wrongSession && entry.sessionId ? 'wrong-session' : 'native-session', text: 'answer',
              ...(options.eventFailed ? {failed: true} : {}), ...(options.eventError ? {error: options.eventError} : {})}));
          }
        },
        async terminate() {if (options.cleanupFailure) throw new Error('still alive'); done.resolve({exitCode: 0});},
      };
      handles.push(handle); return handle;
    },
  }};
  pool = new VisibleTerminals(ctx, {root, maxLive: options.maxLive ?? 2, resolveRuntime: () => ({argv: ['mock-codex']}), screenFactory: () => ({
    buffer: {active: {length: 1, getLine: () => ({translateToString: () => 'Ask Codex'})}}, write(_text, done) {done();}, dispose() {},
  })});
  const args = {provider: 'codex', cwd: process.cwd(), parent: {}, access: 'read', verification: [], modelOptions: {}, prompt: 'task',
    signal: new AbortController().signal, terminalInfo: {owner: 'owner', runId: 'run', taskId: 'task', phase: '执行'},
    continuity: {binding: 'binding', onSession: session => sessions.push(session)}};
  t.after(async () => {options.cleanupFailure = false; await pool.close(); rmSync(root, {recursive: true, force: true});});
  return {pool, args, handles, sessions};
}

test('真实调用链：工作流执行器经过 BackendHub 和适配器向终端池传递归属，保留终端和原生会话',async t=>{
  const f=fixture(t),identity={id:'worker',name:'终端 Agent',prompt:'',responsibility:'检查',model:{backend:'codex'},tools:{claude:{access:'read',verification:[]},dsh:[]}};
  const target={backend:'codex',model:'',display:'Codex'};
  const hub=new BackendHub({ctx:{},native:{},adapter:new DshAdapter({}, {terminals:f.pool}),nativeCatalog:()=>({}),modelConfig:()=>[]});
  hub.resolve=async()=>target;
  const workflow=validateWorkflow({name:'终端调用',nodes:[{id:'work',type:'stage',title:'检查',identities:[{identityId:identity.id,access:'read'}]},{id:'end',type:'end',title:'结束'}],edges:[{id:'a',from:'work',to:'end'}]},[identity]);
  const run={id:'run-v2',owner:'owner',workflow,identities:[identity],goal:'检查',cwd:process.cwd(),nodes:{},edges:{},calls:[],events:[],executions:0,
    config:{maxConcurrency:1,identityConcurrency:1,maxExecutions:4,taskTimeoutMs:10000,executionMode:'terminal'}};
  const service={hub,compile:compileWorkflow,saveRun(){},preflightTools(){},record(){}};
  const result=await new RunEngine(service).execute(run,{signal:new AbortController().signal});
  assert.equal(result.status,'completed');assert.equal(run.calls[0].status,'completed');
  assert(run.calls[0].terminalId);assert.equal(run.calls[0].sessionId,'native-session');
  const entry=[...f.pool.entries.values()][0];
  assert.equal(entry.meta.version,2);assert.equal(entry.meta.owner,run.owner);assert.equal(entry.meta.runId,run.id);
  assert.equal(entry.meta.nodeId,'work');assert.equal(entry.meta.itemId,run.calls[0].itemId);assert.equal(entry.meta.callId,run.calls[0].id);
  const base={target,identity,tools:[],access:'read'};
  assert.notEqual(hub.binding({...base,scope:'run-a:item-a'}),hub.binding({...base,scope:'run-a:item-b'}));
});

test('明确宿主全权限时可见 Codex 终端传递 full sandbox 与 never approval', async t => {
  const f = fixture(t);
  const result = await f.pool.execute({...f.args, access: 'write', permissionContext: {fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'}});
  assert.equal(result.text, 'answer');
  const argv = f.handles[0].spec.argv;
  assert(argv.includes('danger-full-access'));
  assert(argv.includes('approval_policy="never"'));
});

for (const [from, to] of [['restricted', 'full'], ['full', 'restricted']]) test(`可见终端权限${from}切换到${to}保留原生会话且不复用旧进程`, async t => {
  const f = fixture(t), restricted = {fullAccess: false, sandboxMode: 'workspace-write', approvalPolicy: 'ask'}, full = {fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'};
  const first = await f.pool.execute({...f.args, access: 'write', permissionContext: from === 'full' ? full : restricted});
  const firstSession = f.sessions.at(-1).id;
  await f.pool.execute({...f.args, access: 'write', permissionContext: to === 'full' ? full : restricted, continuity: {...f.args.continuity, previous: f.sessions.at(-1)}});
  assert.equal(f.sessions.at(-1).id, firstSession);
  assert.equal(first.text, 'answer'); assert.equal(f.handles.length, 2);
  assert.equal(f.handles[0].writes.length, 2); assert.equal(f.handles[1].writes.length, 2);
  assert.notEqual([...f.pool.entries.values()][0].processKey, [...f.pool.entries.values()][1].processKey);
});

test('跨任务权限切换不能触碰旧终端', async t => {
  const f = fixture(t), restricted = {fullAccess: false, sandboxMode: 'workspace-write', approvalPolicy: 'ask'}, full = {fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'};
  await f.pool.execute({...f.args, access: 'write', permissionContext: restricted});
  const old = [...f.pool.entries.values()][0], other = {...f.args, access: 'write', permissionContext: full, terminalInfo: {...f.args.terminalInfo, owner: 'other-owner'}};
  await assert.rejects(f.pool.acquire(other), /终端归属不同/);
  assert(old.pty);
});

test('完成回调必须匹配当前调用；人工消息不能伪造自动完成', () => {
  const active = {jobId: 'job', marker: '[DSH_CALL:job]'};
  const codex = {'thread-id': 'session', type: 'agent-turn-complete', 'last-assistant-message': 'done', 'input-messages': ['old', `${active.marker}\ntask`]};
  assert.equal(hookEvent('codex', codex, active).type, 'completed');
  assert.equal(hookEvent('codex', {...codex, 'input-messages': [active.marker, 'human message']}, active), undefined);
  assert.equal(hookEvent('codex', {...codex, 'input-messages': [`Generate a title for this user message: ${active.marker}\ntask`]}, active), undefined);
  assert.equal(hookEvent('codex', {...codex, 'thread-id': 'background'}, null, null, {sessionId: 'session'}), undefined);
  const claude = {session_id: 'session', hook_event_name: 'Stop', last_assistant_message: 'done'};
  assert.equal(hookEvent('claude-code', claude, active, {sessionId: 'session', jobId: 'other'}).type, 'manual-completed');
  assert.equal(hookEvent('claude-code', claude, active, {sessionId: 'session', jobId: 'job'}).jobId, 'job');
  assert.equal(hookEvent('codex', {...codex, 'thread-id': '../escape'}, active), undefined);
});

test('终端 hook 完整保留长上报，超过安全容量则显式标记失败', () => {
  const active = {jobId: 'job', marker: '[DSH_CALL:job]'};
  const output = 'x'.repeat(20000);
  const claude = {session_id: 'session', hook_event_name: 'Stop', last_assistant_message: output};
  const event = hookEvent('claude-code', claude, active, {sessionId: 'session', jobId: 'job'});
  assert.equal(event.text, output);
  assert.equal(event.failed, false);

  const oversized = hookEvent('claude-code', {...claude, last_assistant_message: 'x'.repeat(MAX_AGENT_OUTPUT_BYTES + 1)}, active,
    {sessionId: 'session', jobId: 'job'});
  assert.equal(oversized.failed, true);
  assert.equal(oversized.text, '');
  assert.match(oversized.error, /超过 1 MiB/);
});

test('Claude hook 将 envelope 上限与 Agent 文本上限分离，并为超大 envelope 写入当前任务失败事件', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsho-hook-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const state = {jobId: 'job', marker: '[DSH_CALL:job]'};
  writeFileSync(join(directory, 'active.json'), JSON.stringify(state));
  writeFileSync(join(directory, 'started.json'), JSON.stringify({type: 'started', sessionId: 'session', jobId: 'job'}));
  writeFileSync(join(directory, 'identity.json'), JSON.stringify({sessionId: 'session'}));

  const payload = {session_id: 'session', hook_event_name: 'Stop', last_assistant_message: 'answer', filler: 'x'.repeat(MAX_AGENT_OUTPUT_BYTES + 1000)};
  const envelopeBytes = Buffer.byteLength(JSON.stringify(payload));
  assert(envelopeBytes > MAX_AGENT_OUTPUT_BYTES && envelopeBytes < MAX_HOOK_ENVELOPE_BYTES);
  assert.equal(hookEvent('claude-code', payload, state, {sessionId: 'session', jobId: 'job'}).text, 'answer');

  assert.equal(writeFailureEvent(directory, state, {sessionId: 'session', jobId: 'job'}, {sessionId: 'session'}, HOOK_ENVELOPE_TOO_LARGE_ERROR), true);
  const event = JSON.parse(readFileSync(join(directory, 'event.json')));
  assert.equal(event.jobId, 'job');
  assert.equal(event.sessionId, 'session');
  assert.equal(event.failed, true);
  assert.equal(event.text, '');
  assert.equal(event.error, HOOK_ENVELOPE_TOO_LARGE_ERROR);
});

test('可见终端只向调用方呈现白名单内的 hook 超限原因', async t => {
  const f = fixture(t, {eventFailed: true, eventError: AGENT_OUTPUT_TOO_LARGE_ERROR});
  await assert.rejects(f.pool.execute(f.args), {message: AGENT_OUTPUT_TOO_LARGE_ERROR});
});

test('同一任务连续调用复用 PTY 和原生历史，审核独立分配', async t => {
  const f = fixture(t);
  assert.equal((await f.pool.execute(f.args)).text, 'answer');
  await f.pool.execute({...f.args, continuity: {...f.args.continuity, previous: f.sessions.at(-1)}});
  assert.equal(f.handles.length, 1); assert.equal(f.sessions.at(-1).turns, 2);
  await f.pool.execute({...f.args, continuity: {...f.args.continuity, binding: 'review-binding'}, terminalInfo: {...f.args.terminalInfo, phase: '审核'}});
  assert.equal(f.handles.length, 2);
  assert.equal(f.pool.list('another-owner').length, 0);
  assert.equal(f.pool.list('owner')[0].screen, undefined);
});

test('只完成初始化但没有消息轮次的终端不尝试恢复不存在的原生历史',async t=>{
  const f=fixture(t);await f.pool.execute(f.args);
  const prior={...f.sessions.at(-1),turns:0};await f.pool.stop([...f.pool.entries.values()][0]);
  await f.pool.execute({...f.args,continuity:{...f.args.continuity,previous:prior}});
  assert.equal(f.handles.length,2);assert(!f.handles[1].spec.argv.includes('resume'));
});

test('已提交首轮但尚未完成的终端可显式重新打开原生会话，不自动发送新提示词', async t => {
  const f = fixture(t), entry = await f.pool.acquire(f.args);
  entry.sessionId = 'native-session'; entry.started = true; entry.turns = 0; entry.status = 'exited'; entry.pty = null;
  const snapshot = f.pool.snapshot(entry, false);
  assert.equal(snapshot.resumable, true); assert.equal(snapshot.canReopen, true);
  const reopening = f.pool.reopen(entry.id, 'owner');
  while (f.handles.length < 2) await new Promise(resolve => setTimeout(resolve, 10));
  writeFileSync(join(entry.directory, 'event.json'), JSON.stringify({eventId: 'reopened', type: 'ready', sessionId: 'native-session'}));
  const reopened = await reopening;
  assert.equal(reopened.status, 'idle'); assert.equal(reopened.control, 'human'); assert(reopened.lease); assert.equal(f.handles.length, 2);
  assert.deepEqual(f.handles[1].spec.argv.slice(0, 3), ['mock-codex', 'resume', 'native-session']);
  assert.equal(f.handles[1].writes.length, 0);
  await f.pool.input(entry.id, 'owner', 'inspect\r', reopened.lease);
  assert.equal(f.handles[1].writes.at(-1), 'inspect\r');
});

test('首轮 UserPromptSubmit 会写入 turns=0 的可恢复 checkpoint', async t => {
  const f = fixture(t), entry = await f.pool.acquire(f.args);
  entry.sessionId = 'native-session';
  entry.job = {jobId: 'current', reject() {}};
  writeFileSync(join(entry.directory, 'started.json'), JSON.stringify({type: 'started', jobId: 'old', sessionId: 'native-session', at: 123}));
  f.pool.markStarted(entry, f.args, 'current');
  assert.equal(entry.started, false); assert.equal(f.sessions.length, 0);
  writeFileSync(join(entry.directory, 'started.json'), JSON.stringify({type: 'started', jobId: 'current', sessionId: 'native-session', at: 123}));
  f.pool.markStarted(entry, f.args, 'current');
  assert.equal(entry.started, true); assert.equal(entry.turns, 0); assert.equal(f.sessions.at(-1).started, true);
  assert.equal(JSON.parse(readFileSync(join(entry.directory, 'identity.json'))).turns, 0);
});

test('重新打开旧终端的清理失败会阻止新启动，并保留失败状态', async t => {
  const f = fixture(t, {cleanupFailure: true}), entry = await f.pool.acquire(f.args);
  entry.sessionId = 'native-session'; entry.started = true; entry.status = 'exited';
  await assert.rejects(f.pool.reopen(entry.id, 'owner'), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
  assert.equal(entry.status, 'failed'); assert.equal(entry.pty !== null, true);
  await assert.rejects(f.pool.acquire({...f.args, continuity: {...f.args.continuity, binding: 'new'}}), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
});

test('重新打开启动失败会标记 failed，修复后可以再次尝试', async t => {
  const f = fixture(t), entry = await f.pool.acquire(f.args);
  entry.sessionId = 'native-session'; entry.started = true; entry.status = 'exited'; entry.pty = null;
  const original = f.pool.ctx.subprocess.spawnTerminal;
  f.pool.ctx.subprocess.spawnTerminal = async () => {throw new Error('spawn failed');};
  await assert.rejects(f.pool.reopen(entry.id, 'owner'), /spawn failed/);
  assert.equal(entry.status, 'failed');
  f.pool.ctx.subprocess.spawnTerminal = original;
  const reopening = f.pool.reopen(entry.id, 'owner');
  while (f.handles.length < 2) await new Promise(resolve => setTimeout(resolve, 10));
  writeFileSync(join(entry.directory, 'event.json'), JSON.stringify({eventId: 'retry', type: 'ready', sessionId: 'native-session'}));
  const resumed = await reopening;
  assert.equal(resumed.control, 'human'); assert(resumed.lease);
});

test('授权事件只关联当前原生会话及调用，不输出批准决定', () => {
  const active = {jobId: 'job', marker: '[DSH_CALL:job]'}, started = {sessionId: 'session', jobId: 'job'};
  const payload = {session_id: 'session', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: {command: 'secret'}};
  const event = hookEvent('claude-code', payload, active, started, {sessionId: 'session'});
  assert.deepEqual(event, {type: 'permission-required', sessionId: 'session', jobId: 'job', toolName: 'Bash'});
  assert.equal(hookEvent('claude-code', payload, active, {...started, jobId: 'old'}), undefined);
  assert.equal(hookEvent('claude-code', {...payload, session_id: 'other'}, active, started), undefined);
  assert.equal(hookEvent('claude-code', payload, null, started), undefined);
  assert.equal(hookEvent('claude-code', {...payload, permission_mode: 'dontAsk'}, active, started), undefined);
  assert.equal(hookEvent('claude-code', {...payload, hook_event_name: 'Notification', notification_type: 'idle_prompt'}, active, started), undefined);
  assert.equal(hookEvent('claude-code', {...payload, hook_event_name: 'Notification', notification_type: 'permission_prompt'}, active, started), undefined, '通知不能抢先中断仍在等待用户选择的授权请求');
});

test('等待授权立即中断自动调用并保留 PTY；接管不会取消授权框', async t => {
  const f = fixture(t, {complete: false});
  const controller = new AbortController();
  let alerted = 0;
  const call = f.pool.execute({...f.args, signal: controller.signal, onAttention: error => {alerted++; controller.abort(error);}});
  while (!f.handles[0]?.writes.includes('\r')) await new Promise(resolve => setTimeout(resolve, 10));
  const entry = [...f.pool.entries.values()][0], active = JSON.parse(readFileSync(join(entry.directory, 'active.json')));
  entry.sessionId = 'session';
  writeFileSync(join(entry.directory, 'attention.json'), JSON.stringify({type: 'permission-required', jobId: 'old', sessionId: 'session', toolName: 'Bash'}));
  await new Promise(resolve => setTimeout(resolve, 120)); assert.equal(alerted, 0);
  writeFileSync(join(entry.directory, 'attention.json'), JSON.stringify({type: 'permission-required', jobId: active.jobId, sessionId: 'session', toolName: 'Bash'}));
  await assert.rejects(call, {code: 'ORCHESTRATOR_APPROVAL_REQUIRED'});
  assert.equal(alerted, 1); assert.equal(entry.status, 'waiting'); assert(entry.pty);
  assert.equal(f.handles[0].spec.signal.aborted, false, '编排暂停不能通过宿主 signal 杀掉授权终端');
  await assert.rejects(f.pool.execute(f.args), /人工接管/);
  const writes = f.handles[0].writes.length, lease = await f.pool.takeover(entry.id, 'owner');
  assert.equal(f.handles[0].writes.length, writes);
  await f.pool.input(entry.id, 'owner', '1\r', lease.lease);
  assert.equal(f.handles[0].writes.at(-1), '1\r');
});

test('授权选择器不可用时立即转人工等待，避免 hook 超时后终端被关闭', async t => {
  const f = fixture(t), entry = await f.pool.acquire(f.args), requestId = '12345678-1234-4123-8123-123456789015';
  const request = {requestId, toolName: 'Bash', toolInput: {command: 'printf safe'}};
  request.requestHash = permissionRequestHash(request);
  const path = join(entry.directory, `permission-request-${requestId}.json`);
  writeFileSync(path, JSON.stringify(request));
  entry.job = {jobId: 'job'};
  await assert.rejects(f.pool.requestPermission(entry, {...f.args, parent: {}}, 'job', request, path), {code: 'ORCHESTRATOR_APPROVAL_REQUIRED'});
  assert.equal(entry.control, 'human'); assert.equal(entry.status, 'waiting'); assert(entry.pty);
  assert.equal(JSON.parse(readFileSync(join(entry.directory, `permission-response-${requestId}.json`))).behavior, 'fallback');
  const lease = await f.pool.takeover(entry.id, 'owner');
  await f.pool.input(entry.id, 'owner', '1\r', lease.lease);
  assert.equal(f.handles[0].writes.at(-1), '1\r');
});

test('Claude 请求通过 DSH 原生选项展示完整参数，并只向匹配的请求回传选择', async t => {
  const f = fixture(t, {complete: false}), answer = Promise.withResolvers(), waits = [];
  let shown;
  const parent = {ctx: {get(name) {assert.equal(name, 'userQuestions'); return {ask: request => {shown = request; return answer.promise;}};}}};
  const call = f.pool.execute({...f.args, parent, onPermissionWait: value => waits.push(value)});
  while (!f.handles[0]?.writes.includes('\r')) await new Promise(resolve => setTimeout(resolve, 10));
  const entry = [...f.pool.entries.values()][0], active = JSON.parse(readFileSync(join(entry.directory, 'active.json')));
  entry.sessionId = 'session';
  const requestId = '12345678-1234-4123-8123-123456789012';
  const path = join(entry.directory, `permission-request-${requestId}.json`);
  const request = {requestId, jobId: active.jobId, sessionId: 'session', toolName: 'Bash', toolInput: {command: 'printf safe'}};
  request.requestHash = permissionRequestHash(request); writeFileSync(path, JSON.stringify(request));
  while (!shown) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(shown.agent, parent); assert.match(shown.questions[0].detail, /printf safe/);
  assert.deepEqual(shown.questions[0].options.map(option => option.label), ['允许本次', '拒绝']);
  assert.equal(entry.status, 'waiting'); assert.deepEqual(waits, [true]);
  answer.resolve({answers: [{id: shown.questions[0].id, selected: ['允许本次']}]});
  const response = join(entry.directory, `permission-response-${requestId}.json`);
  while (!readable(response)) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(JSON.parse(readFileSync(response)), {requestId, requestHash: request.requestHash, behavior: 'allow'});
  assert.deepEqual(waits, [true, false]);
  writeFileSync(join(entry.directory, 'event.json'), JSON.stringify({eventId: 'completed', type: 'completed', jobId: active.jobId, sessionId: 'session', text: 'answer'}));
  assert.equal((await call).text, 'answer');
});

test('接管授权等待不发送中断或接收迟到的弹窗选择', async t => {
  const f = fixture(t, {complete: false}), answer = Promise.withResolvers();
  let shown;
  const parent = {ctx: {get: () => ({ask: request => {shown = request; return answer.promise;}})}};
  const call = f.pool.execute({...f.args, parent});
  while (!f.handles[0]?.writes.includes('\r')) await new Promise(resolve => setTimeout(resolve, 10));
  const entry = [...f.pool.entries.values()][0], active = JSON.parse(readFileSync(join(entry.directory, 'active.json')));
  entry.sessionId = 'session'; const requestId = '12345678-1234-4123-8123-123456789013';
  const request = {requestId, jobId: active.jobId, sessionId: 'session', toolName: 'Bash', toolInput: {command: 'printf safe'}};
  request.requestHash = permissionRequestHash(request); writeFileSync(join(entry.directory, `permission-request-${requestId}.json`), JSON.stringify(request));
  while (!shown) await new Promise(resolve => setTimeout(resolve, 10));
  const count = f.handles[0].writes.length;
  await f.pool.takeover(entry.id, 'owner');
  await assert.rejects(call, /接管终端/);
  answer.resolve({answers: [{id: shown.questions[0].id, selected: ['允许本次']}]});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.handles[0].writes.length, count);
  assert.equal(JSON.parse(readFileSync(join(entry.directory, `permission-response-${requestId}.json`))).behavior, 'fallback');
});

test('确认时请求参数发生变化则回到原生授权，不能批准被替换的命令', async t => {
  const f = fixture(t, {complete: false}), answer = Promise.withResolvers(); let shown;
  const parent = {ctx: {get: () => ({ask: request => {shown = request; return answer.promise;}})}};
  const controller = new AbortController(), call = f.pool.execute({...f.args, parent, signal: controller.signal});
  while (!f.handles[0]?.writes.includes('\r')) await new Promise(resolve => setTimeout(resolve, 10));
  const entry = [...f.pool.entries.values()][0], active = JSON.parse(readFileSync(join(entry.directory, 'active.json')));
  entry.sessionId = 'session'; const requestId = '12345678-1234-4123-8123-123456789014';
  const path = join(entry.directory, `permission-request-${requestId}.json`);
  const request = {requestId, jobId: active.jobId, sessionId: 'session', toolName: 'Bash', toolInput: {command: 'printf safe'}};
  request.requestHash = permissionRequestHash(request); writeFileSync(path, JSON.stringify(request));
  while (!shown) await new Promise(resolve => setTimeout(resolve, 10));
  writeFileSync(path, JSON.stringify({...request, toolInput: {command: 'different command'}}));
  answer.resolve({answers: [{id: shown.questions[0].id, selected: ['允许本次']}]});
  const response = join(entry.directory, `permission-response-${requestId}.json`);
  while (!readable(response)) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(JSON.parse(readFileSync(response)).behavior, 'fallback');
  controller.abort(new Error('test finished')); await assert.rejects(call, /test finished/);
});

function readable(path) {try {readFileSync(path); return true;} catch {return false;}}

test('人工接管阻止自动投递；租约更新拒绝旧输入，交还保留历史', async t => {
  const f = fixture(t); await f.pool.execute(f.args);
  const entry = [...f.pool.entries.values()][0];
  await assert.rejects(f.pool.takeover(entry.id, 'other'), /不属于/);
  const first = await f.pool.takeover(entry.id, 'owner');
  await assert.rejects(f.pool.execute(f.args), /人工接管/);
  const second = await f.pool.takeover(entry.id, 'owner');
  await assert.rejects(f.pool.input(entry.id, 'owner', 'old', first.lease), /控制权/);
  await f.pool.input(entry.id, 'owner', 'human', second.lease);
  assert.equal(f.handles[0].writes.at(-1), 'human');
  assert.equal(f.pool.list('owner', entry.id)[0].lease, undefined);
  const released = await f.pool.release(entry.id, 'owner', second.lease);
  assert.equal(released.status, 'closed'); assert.equal(released.nativeSessionId, 'native-session');
  await assert.rejects(f.pool.input(entry.id, 'owner', 'late', second.lease), /控制权/);
});

test('达到终端上限仅回收空闲自动终端，人工终端不会被挤掉', async t => {
  const f = fixture(t, {maxLive: 1}); await f.pool.execute(f.args);
  const entry = [...f.pool.entries.values()][0]; await f.pool.takeover(entry.id, 'owner');
  const other = {...f.args, continuity: {...f.args.continuity, binding: 'other'}};
  await assert.rejects(f.pool.execute(other), /上限/); assert.equal(f.handles.length, 1);
  await f.pool.release(entry.id, 'owner', entry.lease); await f.pool.execute(other);
  assert.equal(f.handles.length, 2);
});

test('并发分配不能回收仍在启动的终端或重复占用同一终端', async t => {
  const f = fixture(t, {maxLive: 1});
  const entry = await f.pool.acquire(f.args); assert.equal(entry.status, 'starting');
  await assert.rejects(f.pool.acquire(f.args), /启动/);
  await assert.rejects(f.pool.acquire({...f.args, continuity: {...f.args.continuity, binding: 'parallel'}}), /上限/);
  assert.equal(f.handles.length, 1);
});

test('完成身份变化停止 CLI；资源清理失败后禁止新启动', async t => {
  const f = fixture(t, {wrongSession: true}); await f.pool.execute(f.args);
  await assert.rejects(f.pool.execute(f.args), /身份/);
  assert.equal([...f.pool.entries.values()][0].pty, null);
  const options = {cleanupFailure: true}, g = fixture(t, options);
  await g.pool.execute(g.args);
  await assert.rejects(g.pool.stop([...g.pool.entries.values()][0]), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
  await assert.rejects(g.pool.execute({...g.args, continuity: {...g.args.continuity, binding: 'next'}}), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
  assert.equal(g.handles.length, 1);
});

test('调用取消立即退出等待并释放终端，不接收旧结果', async t => {
  const f = fixture(t, {complete: false}), controller = new AbortController();
  const call = f.pool.execute({...f.args, signal: controller.signal, onStarted: () => setTimeout(() => controller.abort(new Error('paused')), 500)});
  await assert.rejects(call, /paused/);
  assert.equal([...f.pool.entries.values()][0].pty, null);
});
