import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough, Writable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {createSessionProvider} from '../src/native-sessions.js';

function fixture(provider = 'codex', behavior = {}) {
  const providers = new Map([[provider, {config: {model: 'test-model', permissionMode: provider === 'codex' ? 'never' : 'dontAsk', env: {}, disposeGraceMs: 1000}, start() {}}]]);
  const native = new Map(), requests = [], spawns = [], sessions = [], events = [];
  let exits = 0;
  const ctx = {get() {}, subagents: {getProvider: name => providers.get(name), registerProvider: p => {providers.set(p.name, p); return () => providers.delete(p.name);}},
    subprocess: {spawn(spec) {
      spawns.push(spec);
      const stdout = new PassThrough(), stderr = new PassThrough(), done = Promise.withResolvers();
      const send = frame => stdout.write(JSON.stringify({jsonrpc: '2.0', ...frame}) + '\n');
      let threadId;
      const stdin = new Writable({write(chunk, _enc, next) {
        for (const line of chunk.toString().trim().split('\n').filter(Boolean)) {
          const frame = JSON.parse(line); requests.push(frame);
          if (!frame.method || frame.id == null) continue;
          if (frame.method === 'initialize') send({id: frame.id, result: {}});
          if (frame.method === 'thread/start') {threadId = randomUUID(); native.set(threadId, true); send({id: frame.id, result: {thread: {id: threadId, ephemeral: false}}});}
          if (frame.method === 'thread/resume') {
            threadId = frame.params.threadId;
            send(native.has(threadId) ? {id: frame.id, result: {thread: {id: behavior.wrongId ? randomUUID() : threadId, ephemeral: false}}} : {id: frame.id, error: {code: -1, message: 'missing native history'}});
          }
          if (['turn/start', 'thread/compact/start'].includes(frame.method)) {
            const turnId = randomUUID(), compact = frame.method === 'thread/compact/start';
            const notify = () => {
              send({method: 'turn/started', params: {threadId, turn: {id: turnId}}});
              if (behavior.liveEvents) {
                send({method: 'item/started', params: {threadId, turnId, item: {type: 'commandExecution', id: 'command-1', command: 'echo private-command-marker'}}});
                send({method: 'item/commandExecution/outputDelta', params: {threadId, turnId, itemId: 'command-1', delta: 'private-output-marker'}});
                send({method: 'item/agentMessage/delta', params: {threadId, turnId, itemId: 'message-1', delta: behavior.output}});
                send({method: 'item/completed', params: {threadId, turnId, item: {type: 'commandExecution', id: 'command-1', command: 'echo private-command-marker', exitCode: 0, status: 'completed'}}});
              }
              if (behavior.tools) {send({method:'item/completed',params:{threadId,turnId,item:{type:'mcpToolCall',status:'completed',server:'playwright',tool:'browser_click',arguments:{password:'do-not-log'}}}});send({method:'item/completed',params:{threadId,turnId,item:{type:'mcpToolCall',status:'failed',server:'playwright',tool:'browser_fill_form'}}});}
              send({method: 'item/completed', params: {threadId, turnId, item: compact ? {type: 'contextCompaction'} : {type: 'agentMessage', ...(behavior.liveEvents ? {id: 'message-1'} : {}), phase: 'final_answer', text: behavior.output ?? 'answer'}}});
              send({method: 'turn/completed', params: {threadId, turn: {id: turnId, status: behavior.overflow ? 'failed' : 'completed', ...(behavior.overflow ? {error: {codexErrorInfo: 'contextWindowExceeded'}} : {})}}});
            };
            if (behavior.early && !behavior.hang) notify();
            send({id: frame.id, result: compact ? {} : {turn: {id: turnId}}});
            if (!behavior.early && !behavior.hang) setImmediate(notify);
          }
        }
        next();
      }});
      return {stdin, stdout, stderr, done: done.promise, terminate() {exits++; done.resolve({exitCode: 0, signal: null});}, waitForExit: async () => {if (behavior.cleanupFailure) throw new Error('cannot observe range'); return true;}};
    }}};
  const continuity = {binding: 'task-execution-binding', operation: 'task', onSession: s => sessions.push(s), onEvent: e => events.push(e)};
  const options = {model: 'test-model', reasoningEffort: 'high', continuity};
  const dependencies = {resolveRuntime: () => ({argv: ['/fake/codex']})};
  const execute = async (extra = {}) => {
    const configured = await createSessionProvider(ctx, provider, {...options, ...extra}, dependencies);
    try {
      const run = await providers.get(configured.name).start({cwd: process.cwd(), prompt: [{type: 'text', text: 'task'}], signal: new AbortController().signal});
      try {return {result: await run.result, failure: configured.failure()};} finally {await run.dispose();}
    } finally {configured.dispose();}
  };
  return {ctx, options, dependencies, continuity, execute, providers, sessions, events, requests, spawns, native, get exits() {return exits;}};
}

async function startClaudeRun(f) {
  const configured = await createSessionProvider(f.ctx, 'claude-code', {...f.options}, f.dependencies);
  try {
    const run = await f.providers.get(configured.name).start({cwd: process.cwd(), prompt: [{type: 'text', text: 'task'}], signal: new AbortController().signal});
    return {run, close: async () => {await run.dispose(); configured.dispose();}};
  } catch (error) {
    configured.dispose();
    throw error;
  }
}

test('原生 Codex 会话在首轮前保存，后续恢复；早到通知和进程释放正确', async () => {
  const f = fixture('codex', {early: true});
  assert.equal((await f.execute()).result.stopReason, 'completed');
  const first = f.sessions.at(-1);
  assert.equal(first.turns, 1); assert(f.events.some(e => e.type === 'created'));
  assert.equal((await f.execute({continuity: {...f.continuity, previous: first}})).result.stopReason, 'completed');
  assert.equal(f.sessions.at(-1).id, first.id); assert.equal(f.sessions.at(-1).turns, 2);
  assert(f.events.some(e => e.type === 'resumed')); assert.equal(f.exits, 2);
  assert.equal(f.requests.filter(r => r.method === 'thread/start').length, 1);
  assert.equal(f.requests.filter(r => r.method === 'thread/resume').length, 1);
  assert.equal(f.requests.find(r => r.method === 'thread/start').params.ephemeral, false);
});

test('原生会话完整保留长结构化上报，超过安全容量则显式失败', async () => {
  const output = 'x'.repeat(20000);
  const f = fixture('codex', {output});
  const completed = await f.execute();
  assert.equal(completed.result.stopReason, 'completed');
  assert.equal(completed.result.output[0].text, output);

  const oversized = fixture('codex', {output: 'x'.repeat(1024 * 1024 + 1)});
  const failed = await oversized.execute();
  assert.equal(failed.result.stopReason, 'error');
  assert.equal(failed.failure.code, 'ORCHESTRATOR_OUTPUT_TOO_LARGE');
  assert.match(failed.failure.message, /超过 1 MiB/);
});

test('恢复不到原历史时阻塞，不暗中新建会话或发送业务提示', async () => {
  const f = fixture(); await f.execute(); const first = f.sessions.at(-1); f.native.clear();
  await assert.rejects(f.execute({continuity: {...f.continuity, previous: first}}), {code: 'ORCHESTRATOR_SESSION_BLOCKED'});
  assert.equal(f.requests.filter(r => r.method === 'thread/start').length, 1);
  assert.equal(f.requests.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(f.exits, 2);
});

test('后端返回另一个会话 ID 时拒绝执行', async () => {
  const f = fixture('codex', {wrongId: true}); await f.execute();
  await assert.rejects(f.execute({continuity: {...f.continuity, previous: f.sessions.at(-1)}}), {code: 'ORCHESTRATOR_SESSION_BLOCKED'});
  assert.equal(f.requests.filter(r => r.method === 'turn/start').length, 1);
});

test('会话归属不匹配在启动进程前拒绝，原生配置变化则明确建立新会话', async () => {
  const f = fixture(); await f.execute(); const first = f.sessions.at(-1);
  await assert.rejects(f.execute({continuity: {...f.continuity, previous: {...first, binding: 'another-task'}}}), /归属/);
  assert.equal(f.spawns.length, 1);
  f.providers.get('codex').config.model = 'changed-native-model';
  await f.execute({continuity: {...f.continuity, previous: first}});
  assert.notEqual(f.sessions.at(-1).id, first.id); assert(f.events.some(e => e.type === 'replaced'));
});

test('Codex 超限保存恢复标记；压缩等待完成事件且不提交业务 turn', async () => {
  const f = fixture('codex', {overflow: true});
  const failed = await f.execute();
  assert.equal(failed.result.stopReason, 'error'); assert.equal(failed.failure.code, 'ORCHESTRATOR_CONTEXT_LIMIT');
  assert.equal(f.sessions.at(-1).recovery, 'compact');
  const normal = fixture(); await normal.execute(); const previous = normal.sessions.at(-1);
  const compact = await normal.execute({continuity: {...normal.continuity, previous, operation: 'compact'}});
  assert.equal(compact.result.stopReason, 'completed'); assert.equal(normal.sessions.at(-1).compactions, 1);
  assert.equal(normal.requests.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(normal.requests.filter(r => r.method === 'thread/compact/start').length, 1);
});

test('Claude 使用持久会话及相同 resume，保留权限并观察压缩边界', async () => {
  const longOutput = 'x'.repeat(20000), f = fixture('claude-code'), calls = [];
  f.dependencies.query = ({prompt, options}) => {
    calls.push({prompt, options});
    options.spawnClaudeCodeProcess({command: '/fake/claude', args: ['--permission-mode', options.permissionMode], cwd: options.cwd, env: options.env, signal: options.abortController.signal});
    const iterator = (async function* () {
      const session_id = options.resume ?? options.sessionId;
      yield {type: 'system', subtype: 'init', session_id};
      if (prompt.startsWith('/compact')) yield {type: 'system', subtype: 'compact_boundary', session_id};
      yield {type: 'result', subtype: 'success', is_error: false, result: longOutput, session_id};
    })();
    iterator.close = () => {}; return iterator;
  };
  const first = await f.execute();
  assert.equal(first.result.output[0].text, longOutput);
  const previous = f.sessions.at(-1);
  await f.execute({continuity: {...f.continuity, previous}});
  await f.execute({continuity: {...f.continuity, previous: f.sessions.at(-1), operation: 'compact'}});
  assert.equal(calls[0].options.persistSession, true); assert.equal(calls[1].options.resume, previous.id);
  assert.equal(calls[0].options.settings.autoCompactEnabled, true);
  assert.equal(calls[0].options.permissionMode, 'dontAsk');
  assert(!f.spawns[0].argv.at(-1).includes('Write')); assert.equal(f.sessions.at(-1).compactions, 1);
  assert.equal(f.exits, 3);
});

test('明确宿主全权限时 Claude 协议使用 bypassPermissions 官方参数', async () => {
  const f = fixture('claude-code'), calls = [];
  f.dependencies.query = ({options}) => {
    calls.push(options);
    options.spawnClaudeCodeProcess({command: '/fake/claude', args: ['--permission-mode', options.permissionMode], cwd: options.cwd, env: options.env, signal: options.abortController.signal});
    const iterator = (async function* () { const session_id = options.sessionId; yield {type: 'system', subtype: 'init', session_id}; yield {type: 'result', subtype: 'success', is_error: false, result: 'answer', session_id}; })();
    iterator.close = () => {}; return iterator;
  };
  await f.execute({writeAccess: true, permissionContext: {known: true, fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'}});
  assert.equal(calls[0].permissionMode, 'bypassPermissions');
  assert.equal(calls[0].allowDangerouslySkipPermissions, true);
  assert(f.spawns[0].argv.includes('--dangerously-skip-permissions'));
  assert(!f.spawns[0].argv.includes('--allowedTools'));
});

test('明确宿主全权限时 Codex 协议使用 full sandbox 与 never approval', async () => {
  const f = fixture('codex');
  await f.execute({writeAccess: true, permissionContext: {known: true, fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'}});
  const request = f.requests.find(item => item.method === 'thread/start');
  assert.equal(request.params.sandbox, 'danger-full-access');
  assert.equal(request.params.approvalPolicy, 'never');
});

test('Codex 显式限制只读任务和未获得全权限的写任务', async () => {
  const f = fixture('codex');
  f.providers.get('codex').config.permissionMode = 'dangerously-bypass-approvals-and-sandbox';
  const permissionContext = {known: true, fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'};
  await f.execute({permissionContext});
  await f.execute({writeAccess: true, permissionContext: {...permissionContext, approvalPolicy: 'ask'}});
  const [read, write] = f.requests.filter(item => item.method === 'thread/start').map(item => item.params);
  assert.equal(read.sandbox, 'read-only');
  assert.equal(write.sandbox, 'workspace-write');
  assert.equal(read.approvalPolicy, 'never');
  assert.equal(write.approvalPolicy, 'never');
});

test('父会话全权限不会升级只读协议工作项', async () => {
  const f = fixture('claude-code'), calls = [];
  f.dependencies.query = ({options}) => {
    calls.push(options);
    options.spawnClaudeCodeProcess({command: '/fake/claude', args: ['--permission-mode', options.permissionMode], cwd: options.cwd, env: options.env, signal: options.abortController.signal});
    const iterator = (async function* () { const session_id = options.sessionId; yield {type: 'system', subtype: 'init', session_id}; yield {type: 'result', subtype: 'success', is_error: false, result: 'answer', session_id}; })();
    iterator.close = () => {}; return iterator;
  };
  f.providers.get('claude-code').config.permissionMode = 'bypassPermissions';
  for (const permissionContext of [undefined, {known: true, fullAccess: true, sandboxMode: 'danger-full-access', approvalPolicy: 'never'}]) {
    await f.execute({permissionContext});
    assert.equal(calls.at(-1).permissionMode, 'dontAsk');
    assert.equal(calls.at(-1).allowDangerouslySkipPermissions, undefined);
    assert(!f.spawns.at(-1).argv.at(-1).includes('Write'));
  }
});

test('原生 Codex 取消立即结束等待，dispose 幂等且等待 managed range 释放', async () => {
  const f = fixture('codex', {hang: true});
  const configured = await createSessionProvider(f.ctx, 'codex', f.options, f.dependencies);
  const controller = new AbortController();
  try {
    const run = await f.providers.get(configured.name).start({cwd: process.cwd(), prompt: [{type: 'text', text: 'task'}], signal: controller.signal});
    controller.abort(); assert.equal((await run.result).stopReason, 'aborted');
    await Promise.all([run.dispose(), run.dispose()]); assert.equal(f.exits, 1);
  } finally {configured.dispose();}
});

test('无法确认 managed range 释放时报告清理失败', async () => {
  const f = fixture('codex', {cleanupFailure: true});
  await assert.rejects(f.execute(), {code: 'ORCHESTRATOR_CLEANUP_FAILED'});
});

test('原生工具证据只接收成功执行的动作，原始敏感参数不进入工作流记录', async () => {
  const codex=fixture('codex',{tools:true});await codex.execute();
  const records=codex.events.filter(event=>event.type==='tool');
  assert.equal(records.length,1);assert.equal(records[0].tool.name,'playwright/browser_click');
  assert(!JSON.stringify(records).includes('do-not-log'));
  const claude=fixture('claude-code');
  claude.dependencies.query=({options})=>{
    options.spawnClaudeCodeProcess({command:'/fake/claude',args:['--permission-mode',options.permissionMode],cwd:options.cwd,env:options.env,signal:options.abortController.signal});
    const iterator=(async function*(){const session_id=options.sessionId;
      yield{type:'assistant',session_id,message:{content:[{type:'tool_use',id:'a',name:'browser_click',input:{password:'do-not-log'}},{type:'tool_use',id:'b',name:'browser_fill',input:{value:'private'}}]}};
      yield{type:'user',session_id,message:{content:[{type:'tool_result',tool_use_id:'a',content:'done'},{type:'tool_result',tool_use_id:'b',is_error:true,content:'failed'}]}};
      yield{type:'result',session_id,subtype:'success',is_error:false,result:'answer'};
    })();iterator.close=()=>{};return iterator;
  };
  await claude.execute();
  const tools=claude.events.filter(event=>event.type==='tool');assert.equal(tools.length,1);assert.equal(tools[0].tool.name,'browser_click');assert(!JSON.stringify(tools).includes('do-not-log'));
});

test('Codex 流式文本、工具进度与完成事件在最终消息前送达且不泄露命令输出', async () => {
  const f = fixture('codex', {liveEvents: true, output: 'Live Codex answer'});
  const completed = await f.execute();
  assert.equal(completed.result.stopReason, 'completed');
  assert.deepEqual(f.events.filter(event => event.type === 'text'), [{type: 'text', text: 'Live Codex answer'}]);
  assert.deepEqual(f.events.filter(event => event.type === 'tool-start'), [{type: 'tool-start', id: 'command-1', name: 'shell'}]);
  assert.deepEqual(f.events.filter(event => event.type === 'tool-finish'), [{type: 'tool-finish', id: 'command-1', name: 'shell', success: true}]);
  assert.deepEqual(f.events.filter(event => event.type === 'activity'), [{type: 'activity', phase: 'tool-input'}]);
  assert.deepEqual(f.events.filter(event => event.type === 'tool').map(event => event.tool.name), ['shell']);
  assert(!JSON.stringify(f.events).includes('private-command-marker'));
  assert(!JSON.stringify(f.events).includes('private-output-marker'));
});

test('Claude 流式文本和工具状态在最终结果前送达且不泄露输入内容', async () => {
  const f = fixture('claude-code'), reachedGate = Promise.withResolvers(), releaseFinal = Promise.withResolvers(), calls = [];
  f.dependencies.query = ({options}) => {
    calls.push(options);
    options.spawnClaudeCodeProcess({command: '/fake/claude', args: ['--permission-mode', options.permissionMode], cwd: options.cwd, env: options.env, signal: options.abortController.signal});
    const iterator = (async function* () {
      const session_id = options.sessionId;
      yield {type: 'system', subtype: 'init', session_id};
      yield {type: 'stream_event', session_id, event: {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: 'Visible answer'}}};
      yield {type: 'assistant', session_id, message: {content: [
        {type: 'text', text: 'Visible answer'},
        {type: 'tool_use', id: 'tool-ok', name: 'browser_click', input: {password: 'sensitive-input-marker'}},
        {type: 'tool_use', id: 'tool-fail', name: 'browser_fill', input: {value: 'private-input-marker'}},
      ]}};
      yield {type: 'stream_event', session_id, event: {type: 'content_block_delta', index: 1, delta: {type: 'input_json_delta', partial_json: '{"value":"stream-input-marker"}'}}};
      yield {type: 'user', session_id, message: {content: [
        {type: 'tool_result', tool_use_id: 'tool-ok', content: 'completed'},
        {type: 'tool_result', tool_use_id: 'tool-fail', is_error: true, content: 'failed'},
      ]}};
      reachedGate.resolve();
      await releaseFinal.promise;
      yield {type: 'result', subtype: 'success', is_error: false, result: 'Visible answer', session_id};
    })();
    iterator.close = () => {};
    return iterator;
  };

  let handle;
  try {
    handle = await startClaudeRun(f);
    const outcome = handle.run.result;
    await Promise.race([reachedGate.promise, outcome.then(() => {throw new Error('Claude run finished before the stream gate');})]);
    assert.equal(calls[0].includePartialMessages, true);
    assert.deepEqual(f.events.filter(event => event.type === 'text'), [{type: 'text', text: 'Visible answer'}]);
    assert.deepEqual(f.events.filter(event => event.type === 'tool-start'), [
      {type: 'tool-start', id: 'tool-ok', name: 'browser_click'},
      {type: 'tool-start', id: 'tool-fail', name: 'browser_fill'},
    ]);
    assert.deepEqual(f.events.filter(event => event.type === 'tool-finish'), [
      {type: 'tool-finish', id: 'tool-ok', name: 'browser_click', success: true},
      {type: 'tool-finish', id: 'tool-fail', name: 'browser_fill', success: false},
    ]);
    assert.deepEqual(f.events.filter(event => event.type === 'activity'), [{type: 'activity', phase: 'tool-input'}]);
    const evidence = f.events.filter(event => event.type === 'tool');
    assert.deepEqual(evidence.map(event => event.tool.name), ['browser_click']);
    assert(!JSON.stringify(f.events).includes('sensitive-input-marker'));
    assert(!JSON.stringify(f.events).includes('private-input-marker'));
    assert(!JSON.stringify(f.events).includes('stream-input-marker'));
    assert(!JSON.stringify(f.events).includes('"arguments"'));
    assert(!JSON.stringify(f.events).includes('thinking'));

    releaseFinal.resolve();
    const completed = await outcome;
    assert.equal(completed.stopReason, 'completed');
    assert.equal(f.events.filter(event => event.type === 'text').length, 1);
  } finally {
    releaseFinal.resolve();
    if (handle) {
      await Promise.allSettled([handle.run.result]);
      await handle.close();
    }
  }
});

test('Claude 完整 assistant 文本在没有流式增量时发送一次', async () => {
  const f = fixture('claude-code'), reachedGate = Promise.withResolvers(), releaseFinal = Promise.withResolvers();
  f.dependencies.query = ({options}) => {
    options.spawnClaudeCodeProcess({command: '/fake/claude', args: ['--permission-mode', options.permissionMode], cwd: options.cwd, env: options.env, signal: options.abortController.signal});
    const iterator = (async function* () {
      const session_id = options.sessionId;
      yield {type: 'system', subtype: 'init', session_id};
      yield {type: 'assistant', session_id, message: {content: [{type: 'text', text: 'Complete assistant answer'}]}};
      reachedGate.resolve();
      await releaseFinal.promise;
      yield {type: 'result', subtype: 'success', is_error: false, result: 'Complete assistant answer', session_id};
    })();
    iterator.close = () => {};
    return iterator;
  };

  let handle;
  try {
    handle = await startClaudeRun(f);
    const outcome = handle.run.result;
    await Promise.race([reachedGate.promise, outcome.then(() => {throw new Error('Claude run finished before the fallback gate');})]);
    assert.deepEqual(f.events.filter(event => event.type === 'text'), [{type: 'text', text: 'Complete assistant answer'}]);
    releaseFinal.resolve();
    const completed = await outcome;
    assert.equal(completed.stopReason, 'completed');
    assert.equal(f.events.filter(event => event.type === 'text').length, 1);
  } finally {
    releaseFinal.resolve();
    if (handle) {
      await Promise.allSettled([handle.run.result]);
      await handle.close();
    }
  }
});
