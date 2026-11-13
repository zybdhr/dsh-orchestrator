import {conversationDesign} from './v2/conversation-design.js';
import {controlWorkflowTerminal} from './v2/terminal-control.js';
import {recheckRequirements} from './v2/requirements-review.js';
import {reviseContract} from './v2/contract-revision.js';
const PREFIX = '/dsh-orchestrator/api';
const send = (res, code, data) => { res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}); res.end(JSON.stringify(data)); };

export async function jsonBody(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new Error('只接受 JSON 请求');
  let text = '', size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 32768) throw new Error('请求过大'); text += chunk.toString('utf8'); }
  return JSON.parse(text);
}

/** 复用宿主的认证/Origin gate；宿主不提供 gate 时拒绝访问，不能静默放行。 */
export function mountRoutes(ctx, engine, v2) {
  return ctx.webServer.register({kind: 'prefix', path: PREFIX, handler: async (req, res) => {
    const connection = ctx.get('connection');
    if (typeof connection?.requestRejection !== 'function') return send(res, 503, {error: 'DSH 认证服务尚未就绪'});
    try {
      const rejection = connection.requestRejection(req);
      if (rejection !== undefined) return send(res, rejection, {error: '需要 DSH 登录或请求来源不受信任'});
      const url = new URL(req.url, 'http://localhost'), path = url.pathname;
      if (req.method === 'GET' && path.startsWith(`${PREFIX}/v2/`)) {
        const action = path.slice(`${PREFIX}/v2/`.length);
        const owner = url.searchParams.get('owner') ?? '';
        if (action === 'conversation-design') {
          const draft = conversationDesign(v2, owner, 'read');
          const nodeId = url.searchParams.get('node');
          if (nodeId) {
            const node = draft?.workflow.nodes.find(item => item.id === nodeId);
            if (!node) return send(res, 404, {error: '环节不存在'});
            const ids = new Set([...(node.identities ?? []).map(binding => binding.identityId),
              node.coordinatorIdentityId, node.summaryIdentityId]);
            const identities = v2.identities().filter(identity => ids.has(identity.id))
              .map(({id, name, responsibility, prompt}) => ({id, name, responsibility, prompt}));
            return send(res, 200, {identities});
          }
          const identities = draft ? v2.identities().map(({id, name}) => ({id, name})) : [];
          if (draft && url.searchParams.get('revision') === draft.revision) return send(res, 200, {identities});
          return send(res, 200, {draft, identities});
        }
        if (action === 'session-entry') return send(res, 200, v2.sessionEntry.state(owner));
        if (action === 'panel') return send(res, 200, await v2.panel(owner));
        if (action === 'runs') return send(res, 200, {runs: owner ? v2.list(owner) : []});
        if (action === 'run') {
          const id = url.searchParams.get('id');
          if (!id) return send(res, 400, {error: '缺少运行 id'});
          return send(res, 200, v2.snapshot(id, owner));
        }
        if (action === 'models') return send(res, 200, await v2.models(url.searchParams.get('refresh') === '1'));
        if (action === 'tools') return send(res, 200, await v2.tools(url.searchParams.get('query') ?? '', url.searchParams.get('preset') ?? ''));
        if (action === 'presets') return send(res, 200, {presets: await v2.presets()});
        if (action === 'capabilities') return send(res, 200, {capabilities: v2.capabilities()});
        if (action === 'workflow') {
          const workflow = v2.findWorkflow(url.searchParams.get('id') ?? '');
          return workflow ? send(res, 200, workflow) : send(res, 404, {error: '工作流不存在'});
        }
        if (action === 'workflow/default') return send(res, 200, {workflow: v2.template(url.searchParams.get('kind') || 'default')});
        return send(res, 404, {error: '接口不存在'});
      }
      if (req.method === 'GET' && path === `${PREFIX}/state`) return send(res, 200, {
        config: engine.config, providers: engine.providers(), modelCatalog: await (engine.ensureModelCatalog?.() ?? engine.modelCatalog()), root: engine.store.root,
        runs: engine.list().map(({tasks, events, ...run}) => ({...run, tasks: tasks.map(({prompt, ...task}) => task), events: events.slice(-30)})),
      });
      if (req.method === 'GET' && path === `${PREFIX}/terminals`) {
        const owner = url.searchParams.get('owner');
        if (!owner || owner.length > 200) return send(res, 400, {error: '缺少有效会话标识'});
        const terminals = (engine.adapter.terminals?.list(owner, url.searchParams.get('id')) ?? []).map(terminal => {
          try {return {...terminal,runStatus: terminal.version===2 ? v2.findOwned(terminal.runId,owner).status : engine.snapshot(terminal.runId,owner).status};}
          catch {return terminal;}
        });
        return send(res, 200, {terminals});
      }
      // 除宿主认证外，浏览器写入再要求同源 Origin 与专有请求头，防止表单 CSRF。
      if (req.method !== 'POST') return send(res, 405, {error: '方法不支持'});
      if (req.headers['x-dsh-orchestrator'] !== '1') return send(res, 403, {error: '缺少同源请求标记'});
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, {error: '跨域请求已拒绝'});
      const body = await jsonBody(req);
      if (path.startsWith(`${PREFIX}/v2/`)) {
        const action = path.slice(`${PREFIX}/v2/`.length);
        if (action === 'conversation-design/publish' || action === 'conversation-design/undo') {
          return send(res, 200, {draft: conversationDesign(v2, body.owner, action.split('/')[1], body)});
        }
        if (action === 'session-entry/select') return send(res, 200, await v2.sessionEntry.select(body.owner, body.workflowId));
        if (action === 'identity/save') return send(res, 200, {identity: v2.saveIdentity(body)});
        if (action === 'identity/copy') return send(res, 200, {identity: v2.copyIdentity(body.id)});
        if (action === 'identity/delete') return send(res, 200, v2.deleteIdentity(body.id, {replaceWith: body.replaceWith || ''}));
        if (action === 'workflow/validate') return send(res, 200, {workflow: v2.validateWorkflow(body.workflow ?? body)});
        if (action === 'workflow/template') return send(res, 200, {workflow: v2.createTemplate(body.kind)});
        if (action === 'workflow/save') return send(res, 200, {workflow: v2.saveWorkflow(body.workflow ?? body, {draft: body.draft === true})});
        if (action === 'workflow/delete') return send(res, 200, v2.deleteWorkflow(body.id));
        if (action === 'draft') return send(res, 200, {workflow: await v2.draft(body)});
        if (action === 'config') return send(res, 200, {config: v2.updateConfig(body)});
        if (action === 'probe') return send(res, 200, await v2.probe(body));
        // 运行入口只在会话输入区（session-entry 会直接调用 v2.start）；设置页不再提供启动入口。
        if(action==='run/retry-bootstrap') return send(res,200,{run:await v2.retryTerminalBootstrap(body)});
        if(action==='run/recheck-requirements') return send(res,200,{run:recheckRequirements(v2,body)});
        if(action==='run/revise-contract') return send(res,200,{run:reviseContract(v2,body)});
        if (action === 'run/control') {
          const actionName = body.action;
          if (!['pause', 'cancel'].includes(actionName)) return send(res, 400, {error: '运行操作无效'});
          return send(res, 200, {run: v2.control(body.id, body.owner, actionName)});
        }
        if (action === 'run/resume') {
          const resumed = await v2.resume({id: body.id, owner: body.owner, confirmInterrupted: body.confirmInterrupted === true});
          return send(res, 200, {run: resumed.run});
        }
        if (action === 'run/confirm') {
          const result = await v2.confirmStage({id: body.id, owner: body.owner, nodeId: body.nodeId, decision: body.decision, feedback: body.feedback});
          return send(res, 200, {run: result.run});
        }
        return send(res, 404, {error: '接口不存在'});
      }
      if (path === `${PREFIX}/models/refresh`) return send(res, 200, await engine.refreshModels());
      if (path === `${PREFIX}/terminal/control`) {
        const pool = engine.adapter.terminals;
        if (!pool) throw new Error('可见子代理终端未启用');
        const entry = pool.owned(body.id, body.owner);
        if(entry.meta.version===2) return send(res,200,await controlWorkflowTerminal(v2,pool,entry,body));
        const state = engine.snapshot(entry.meta.runId, body.owner);
        if (state.owner !== body.owner) throw new Error('只能操作当前会话的终端');
        if (body.action === 'reopen') {
          const terminal = pool.snapshot?.(entry, false);
          if (terminal?.canReopen !== true) throw new Error('终端已结束，当前没有可恢复的原生会话');
          if (['completed', 'cancelled'].includes(state.status)) throw new Error('运行已结束，不能重新打开终端');
          if (engine.active) throw new Error('仍有活动编排或其他调用，请先暂停并等待调用停止');
          if (typeof pool.reopen !== 'function') throw new Error('当前终端后端不支持重新打开原生会话');
          return send(res, 200, await pool.reopen(entry.id, body.owner));
        }
        if (body.action === 'takeover') {
          try {return send(res, 200, await pool.takeover(body.id, body.owner));}
          finally {if (engine.active?.state.id === state.id) engine.control(state.id, body.owner, 'pause');}
        }
        if (body.action === 'input') {await pool.input(body.id, body.owner, body.data, body.lease); return send(res, 200, {ok: true});}
        if (body.action === 'release') {
          if (body.resume === true && ['completed', 'cancelled'].includes(state.status)) throw new Error('运行已结束，请交还并保持暂停；不会重新执行已结束任务');
          const snapshot = await pool.release(body.id, body.owner, body.lease);
          const until = Date.now() + 5000;
          while (engine.active?.state.id === state.id && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
          if (engine.active?.state.id === state.id) throw new Error('编排仍在停止，请稍后显式恢复');
          const latest = engine.snapshot(state.id, body.owner), task = latest.tasks.find(task => task.id === entry.meta.taskId);
          const slot = entry.meta.phase === '审核' ? 'review' : 'execution';
          if (entry.sessionId && task?.state === 'interrupted' && latest.calls?.findLast(call => call.taskId === task.id)?.terminalId === entry.id) {
            task.sessions ??= {};
            if (!task.sessions[slot] || task.sessions[slot].binding === entry.binding) {
              task.sessions[slot] = {...task.sessions[slot], id: entry.sessionId, provider: entry.provider, binding: entry.binding, profileKey: entry.profileKey, turns: entry.turns,
                started: entry.started === true, resumable: Boolean(entry.started === true && entry.sessionId)};
              engine.record(latest, 'terminal-returned', '人工终端已交还，原生会话历史保留', task.id);
            }
          }
          if (body.resume === true) {
            if (engine.active) throw new Error('编排仍在停止或另一项运行仍活动，请稍后显式恢复');
            let earlyError;
            engine.run(state.id, body.owner, entry.parent, {retryInterrupted: true}).catch(error => {
              earlyError = error;
              const latest = engine.snapshot(state.id, body.owner); engine.record(latest, 'terminal-resume-failed', error.message, entry.meta.taskId);
            });
            await new Promise(resolve => setImmediate(resolve));
            if (earlyError) throw earlyError;
          }
          return send(res, 200, snapshot);
        }
        if (body.action === 'close') {
          if (entry.job) throw new Error('请先接管暂停正在执行的终端');
          if (entry.control === 'human' && entry.lease !== body.lease) throw new Error('请先接管此终端的控制权');
          await pool.stop(entry); return send(res, 200, {ok: true});
        }
        throw new Error('无效终端操作');
      }
      if (path === `${PREFIX}/control`) {
        const state = engine.snapshot(body.runId);
        return send(res, 200, engine.control(body.runId, state.owner, body.action));
      }
      if (path === `${PREFIX}/config`) {
        if (engine.active) throw new Error('请先结束或暂停当前运行，再修改配置');
        return send(res, 200, engine.updateConfig(body));
      }
      return send(res, 404, {error: '接口不存在'});
    } catch (error) {
      if (!res.headersSent) send(res, 400, {error: error.message, ...(error.code ? {code: error.code} : {}),
        ...(error.references ? {references: error.references} : {})});
    }
  }});
}
