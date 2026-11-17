import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {LlmAdapter} from '@deepseek-ai/dsh-llm';
import {grantsFullWriteAccess, parentPermissionContext} from '../../src/permission-context.js';
import {runDshUpgradeCodex} from './dsh-upgrade-codex.mjs';

export const inject = ['llm', 'agents', 'subagents', 'subprocess', 'orchestratorV2', 'permissionPresets'];

const PROVIDER = 'dsh-upgrade-test';
const MODEL = 'deterministic';
const textOf = message => (message?.content ?? [])
  .filter(block => block?.type === 'text')
  .map(block => String(block.text ?? ''))
  .join('\n');

function userText(options) {
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  return messages.filter(message => message?.role === 'user').map(textOf).join('\n');
}

function deferred() {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise, resolve};
}

function waitFor(predicate, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolvePromise, reject) => {
    const poll = () => {
      if (predicate()) {resolvePromise(); return;}
      if (Date.now() >= deadline) {reject(new Error(`Timed out waiting for ${label}`)); return;}
      setTimeout(poll, 20);
    };
    poll();
  });
}

function stage(id, title, identityId, access = 'read') {
  return {id, type: 'stage', title, x: 0, y: 0,
    identities: [{identityId, duties: '完成确定性宿主集成检查', access}],
    autoSplit: false, coordinatorIdentityId: '', summaryIdentityId: '',
    maxItems: 1, maxConcurrency: 1,
    requirements: {input: '', output: '返回结构化检查结果', completion: ''}};
}

function endNode() {return {id: 'end', type: 'end', title: '结束', x: 0, y: 180};}

function workflow(id, name, nodes, edges) {return {id, name, description: '临时 DSH 升级集成检查', nodes, edges};}

function writeReport(path, value) {
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  writeFileSync(temporary, JSON.stringify(value, null, 2), {flag: 'wx', mode: 0o600});
  renameSync(temporary, path);
}

function instrumentAgents(ctx, lifecycle, readonlyObservations) {
  const agents = ctx.get('agents');
  const restore = [];
  for (const method of ['create', 'resume']) {
    const original = agents?.[method];
    if (typeof original !== 'function') continue;
    const bound = original.bind(agents);
    const wrapped = async options => {
      const testChild = options?.agentOptions?.provider === PROVIDER
        && (options.meta?.origin === 'subagent' || method === 'resume');
      if (!testChild) return bound(options);

      const setup = options.setup;
      const forwarded = {...options, setup: async (...args) => {
        const agentCtx = args[0], agent = args[1];
        const guards = [];
        const tools = agentCtx?.tools;
        const originalGuard = tools?.guard;
        if (tools && typeof tools.guard === 'function') {
          const register = tools.guard.bind(tools);
          tools.guard = guard => {guards.push(guard); return register(guard);};
        }
        try {await setup?.(...args);}
        finally {if (tools && originalGuard) tools.guard = originalGuard;}
        const denial = guards.map(guard => guard({name: 'write'})).find(Boolean);
        if (denial) readonlyObservations.push({denial: String(denial), visibleTools: (tools?.schemas?.(agent) ?? []).map(item => item.name)});
      }};
      const handle = await bound(forwarded);
      const dispose = handle?.dispose?.bind(handle);
      lifecycle.push({method, sessionId: String(handle?.agent?.session?.id ?? options.resumeSessionId ?? ''), disposed: false});
      const entry = lifecycle.at(-1);
      return new Proxy(handle, {get(target, key, receiver) {
        if (key !== 'dispose' || typeof dispose !== 'function') return Reflect.get(target, key, receiver);
        return async (...args) => {
          if (!entry.disposed) {
            entry.disposed = true;
            await dispose(...args);
          }
        };
      }});
    };
    agents[method] = wrapped;
    restore.push(() => {agents[method] = original;});
  }
  return () => {for (const undo of restore.reverse()) undo();};
}

export function apply(ctx, config) {
  const phase = config.phase ?? 'initial';
  const reportPath = resolve(config.report);
  const cwd = resolve(config.cwd);
  const checkpointPath = resolve(config.checkpoint ?? `${reportPath}.checkpoint.json`);
  const entered = {cancel: deferred(), restart: deferred()};
  const calls = {cancel: 0, restart: 0, normal: 0};
  const lifecycle = [];
  const readonlyObservations = [];
  let phaseName = 'setup';
  let handle;
  let preserveOwnerForRestart = false;
  const adapter = new class extends LlmAdapter {
    providerInfo(provider) {return {id: provider, name: 'DSH upgrade integration fixture'};}
    async listModels(provider) {return [{provider, id: MODEL, name: 'Deterministic fixture model'}];}
    async *stream(options) {
      const prompt = userText(options);
      if (prompt.includes('HOST_CANCEL_WAIT')) {
        calls.cancel++;
        entered.cancel.resolve();
        await new Promise(resolvePromise => {
          if (options.signal?.aborted) {resolvePromise(); return;}
          options.signal?.addEventListener('abort', resolvePromise, {once: true});
        });
        return;
      }
      if (prompt.includes('HOST_RESTART_WAIT')) {
        calls.restart++;
        if (phase === 'initial') {
          entered.restart.resolve();
          // The upgrade harness must force-stop this initial host after it reads
          // the checkpoint, so the next process exercises OrchestratorV2.recover().
          await new Promise(() => {});
          return;
        }
      }
      calls.normal++;
      const response = {status: 'ok', summary: 'deterministic DSH host check completed',
        data: {fixture: true}, evidence: 'deterministic DSH LLM adapter'};
      yield {type: 'text-delta', index: 0, text: JSON.stringify(response)};
      yield {type: 'finish', reason: {kind: 'stop'}};
    }
  }();
  const unregister = ctx.llm.registerAdapter([PROVIDER], adapter);
  const restoreAgents = instrumentAgents(ctx, lifecycle, readonlyObservations);
  const timer = setTimeout(async () => {
    try {
      assert(['initial', 'restart'].includes(phase), 'phase must be initial or restart');
      assert(config.report && config.cwd, 'report and cwd are required');
      const service = ctx.orchestratorV2;
      assert(service && typeof service.start === 'function' && typeof service.resume === 'function');
      assert(ctx.agents && typeof ctx.agents.create === 'function');
      service.hub.readNativeCatalog = async () => ({
        default: {provider: PROVIDER, model: MODEL, reasoningEffort: ''},
        groups: [{id: PROVIDER, name: 'Fixture provider', models: [{id: MODEL, name: MODEL, reasoning: {efforts: [], defaultEffort: ''}}]}],
      });
      service.updateConfig({maxConcurrency: 1, identityConcurrency: 1, taskTimeoutMs: 600000, stallTimeoutMs: 0});

      if (phase === 'initial') await runInitial(service);
      else await runRestart(service);
    } catch (error) {
      writeReport(reportPath, {ok: false, phase: phaseName, error: String(error?.message ?? error).slice(0, 600)});
    } finally {
      if (!preserveOwnerForRestart) try {await handle?.dispose?.();} catch {}
    }
  }, 1500);

  async function createOwner() {
    handle = await ctx.agents.create({sessionId: randomUUID(), agentOptions: {provider: PROVIDER, model: MODEL}, meta: {cwd}});
    const agent = handle.agent ?? handle;
    const owner = String(agent.id ?? agent.session?.id ?? '');
    assert(owner, 'owner session id is unavailable');
    agent.send({id: randomUUID(), role: 'user', content: [{type: 'text', text: 'HOST_FIXTURE_OWNER_SESSION'}], source: {kind: 'user'}}, 'next-turn', true);
    await agent.whenIdle();
    return {agent, owner};
  }

  function ensureIdentity(service, preset = '') {
    const identity = service.saveIdentity({id: 'dsh-upgrade-agent', name: '升级集成 Agent',
      prompt: '只按本机集成检查任务返回结构化结果。', preset,
      model: {backend: 'dsh', provider: PROVIDER, model: MODEL}, tools: {dsh: [], claude: {access: 'read'}}});
    return identity;
  }

  function persistWorkflow(service, item) {return service.saveWorkflow(item);}

  async function runInitial(service) {
    phaseName = 'initial-owner';
    const {agent, owner} = await createOwner();
    const permissionPresets = ctx.get('permissionPresets');
    assert.equal(typeof permissionPresets?.set, 'function', 'host permission preset service is unavailable');
    permissionPresets.set(agent.session, 'danger-full-access');
    const projection = parentPermissionContext(agent, ctx);
    assert(grantsFullWriteAccess(projection), 'parent session did not project explicit full access');
    phaseName = 'codex-activation';
    const codex = await runDshUpgradeCodex({ctx, service, parentAgent: agent, cwd});
    const identity = ensureIdentity(service);

    phaseName = 'readonly-run';
    const readonly = persistWorkflow(service, workflow('dsh-upgrade-readonly', '只读保护检查', [
      stage('probe', 'HOST_READONLY_PROBE', identity.id), endNode(),
    ], [{id: 'probe-end', from: 'probe', to: 'end'}]));
    const beforeReadonlyDisposals = lifecycle.filter(row => row.disposed).length;
    const readonlySummary = await service.start({owner, workflowId: readonly.id, goal: 'HOST_READONLY_PROBE', cwd, parentAgent: agent});
    const readonlyPromise = service.active?.promise;
    assert(readonlyPromise, 'readonly run did not become active');
    await readonlyPromise;
    const readonlyRun = service.store.readRun(readonlySummary.id);
    assert.equal(readonlyRun.status, 'completed');
    assert(readonlyObservations.some(row => /只读工作项不能使用该写文件工具/.test(row.denial)), 'actual DSH setup guard did not reject write for a read-only task');
    assert(lifecycle.filter(row => row.disposed).length > beforeReadonlyDisposals, 'read-only DSH child was not disposed');

    phaseName = 'cancel-run';
    const cancelFlow = persistWorkflow(service, workflow('dsh-upgrade-cancel', '取消清理检查', [
      stage('cancel', 'HOST_CANCEL_WAIT', identity.id), endNode(),
    ], [{id: 'cancel-end', from: 'cancel', to: 'end'}]));
    const beforeCancelDisposals = lifecycle.filter(row => row.disposed).length;
    const cancelSummary = await service.start({owner, workflowId: cancelFlow.id, goal: 'HOST_CANCEL_WAIT', cwd, parentAgent: agent});
    const cancelPromise = service.active?.promise;
    assert(cancelPromise, 'cancel run did not become active');
    await Promise.race([entered.cancel.promise, cancelPromise.then(() => {throw new Error('cancel run settled before the fixture model entered');})]);
    service.control(cancelSummary.id, owner, 'cancel');
    await cancelPromise;
    const cancelled = service.store.readRun(cancelSummary.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.calls.length, 1);
    assert.equal(cancelled.calls[0].status, 'interrupted');
    assert.equal(calls.cancel, 1, 'cancellation started an extra model call');
    assert(lifecycle.filter(row => row.disposed).length > beforeCancelDisposals, 'cancelled DSH child was not disposed');

    phaseName = 'restart-checkpoint';
    const recoveryFlow = persistWorkflow(service, workflow('dsh-upgrade-recovery', '重启恢复检查', [
      stage('before', 'HOST_RESTART_BEFORE', identity.id),
      stage('resume', 'HOST_RESTART_WAIT', identity.id),
      endNode(),
    ], [{id: 'before-resume', from: 'before', to: 'resume'}, {id: 'resume-end', from: 'resume', to: 'end'}]));
    const recoverySummary = await service.start({owner, workflowId: recoveryFlow.id, goal: 'HOST_RESTART_RUN', cwd, parentAgent: agent});
    const recoveryPromise = service.active?.promise;
    assert(recoveryPromise, 'recovery run did not become active');
    await Promise.race([entered.restart.promise, recoveryPromise.then(() => {throw new Error('recovery run settled before the fixture model entered');})]);
    await waitFor(() => {
      const current = service.store.readRun(recoverySummary.id);
      return current.nodes.resume?.items?.[0]?.session?.id && current.calls.some(call => call.nodeId === 'resume' && call.status === 'running');
    }, 'persisted active DSH session');
    const activeRun = service.store.readRun(recoverySummary.id);
    const sessionId = activeRun.nodes.resume.items[0].session.id;
    assert.equal(activeRun.status, 'running');
    assert.equal(activeRun.nodes.before.state, 'completed');
    writeReport(checkpointPath, {runId: recoverySummary.id, owner, sessionId, workflowId: recoveryFlow.id, cwd,
      projection, savedAt: new Date().toISOString()});
    writeReport(reportPath, {ok: true, phase: 'initial', checks: [
      'deterministic DSH LLM provider registered',
      'parent permission projection reported explicit full access',
      'Codex activation passed read, write, resume, cancellation, and process-release checks',
      'read-only DSH setup guard rejected write',
      'cancelled DSH run stopped and disposed its child',
      'active DSH session and completed checkpoint persisted for host restart',
    ], checkpoint: checkpointPath, runId: recoverySummary.id, owner, sessionId,
      permission: projection, codex, releasedChildren: lifecycle.filter(row => row.disposed).length});
    preserveOwnerForRestart = true;
  }

  async function runRestart(service) {
    phaseName = 'restart-checkpoint-read';
    const checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
    assert.equal(resolve(checkpoint.cwd), cwd, 'host restart must reuse the same isolated cwd');
    const recovered = service.store.readRun(checkpoint.runId);
    assert.equal(recovered.owner, checkpoint.owner);
    assert.equal(recovered.status, 'paused', `recovered run has status ${recovered.status}`);
    assert(recovered.events.some(event => event.type === 'recovered'), `the new OrchestratorV2 instance did not recover an active host run; events=${JSON.stringify(recovered.events.map(event => event.type))}`);
    assert.equal(recovered.nodes.before.state, 'completed');
    assert.equal(recovered.nodes.resume.state, 'interrupted');
    assert(recovered.calls.every(call => !['starting', 'running'].includes(call.status)));
    const interrupted = recovered.nodes.resume.items.find(item => item.session?.id === checkpoint.sessionId);
    assert(interrupted, `persisted native DSH session ${checkpoint.sessionId} was lost during host restart`);
    assert.equal(interrupted.state, 'interrupted');

    phaseName = 'restart-parent-session';
    const sessions = ctx.get('sessionController');
    assert(typeof sessions?.resolveAgent === 'function', 'host cannot resolve the original owner session');
    const resolved = await sessions.resolveAgent(checkpoint.owner);
    assert(resolved?.agent, 'original owner DSH session was not restored');
    assert(grantsFullWriteAccess(parentPermissionContext(resolved.agent, ctx)), 'restored owner permission projection changed across host restart');
    const projection = parentPermissionContext(resolved.agent, ctx);

    phaseName = 'restart-resume';
    const resumed = await service.resume({id: checkpoint.runId, owner: checkpoint.owner,
      parentAgent: resolved.agent, confirmInterrupted: true});
    await resumed.promise;
    const final = service.store.readRun(checkpoint.runId);
    assert.equal(final.status, 'completed', `resumed run ended with status ${final.status}`);
    assert.equal(final.nodes.before.state, 'completed');
    assert.equal(final.calls.filter(call => call.nodeId === 'before').length, 1, 'completed pre-restart work was repeated');
    const resumedIds = lifecycle.filter(row => row.method === 'resume').map(row => row.sessionId);
    assert(resumedIds.includes(checkpoint.sessionId), `DSH native session ${checkpoint.sessionId} was not resumed; observed ids=${JSON.stringify(resumedIds)}`);
    assert(lifecycle.filter(row => row.method === 'resume').every(row => row.disposed), 'resumed DSH child was not released');
    assert(final.calls.some(call => call.nodeId === 'resume' && call.status === 'completed'));
    writeReport(reportPath, {ok: true, phase: 'restart', checks: [
      'host recovery changed active run and call to paused/interrupted',
      'completed pre-restart work stayed complete and did not rerun',
      'original DSH owner session was restored',
      'interrupted DSH native session resumed with the same session id',
      'resumed DSH child was disposed after completion',
    ], runId: checkpoint.runId, owner: checkpoint.owner, sessionId: checkpoint.sessionId,
      status: final.status, permission: projection, resumedSessionIds: resumedIds});
  }

  ctx.effect(() => async () => {
    clearTimeout(timer);
    unregister();
    restoreAgents();
    if (!preserveOwnerForRestart) await handle?.dispose?.();
  }, 'DSH upgrade integration fixture');
}
