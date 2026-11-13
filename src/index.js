import {mountDesignTool, workflowDesignSkill} from './v2/conversation-design.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Orchestrator } from './engine.js';
import { OrchestratorV2 } from './v2/index.js';
import { DshAdapter } from './adapter.js';
import { mountRoutes } from './http.js';
import {VisibleTerminals} from './visible-terminals.js';

export const name = 'local-orchestrator';
// `inject` 已声明依赖：Cordis 会等 subagents / subprocess 就绪后再调用 apply，
// 这里不要再手工等待（异步 apply 不会被框架等待，会把插件判定为加载失败）。
export const inject = ['subagents', 'subprocess'];
export function apply(ctx, config = {}) {
  const root = config.dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'orchestrator');
  const terminals = new VisibleTerminals(ctx, {root: join(root, 'terminals')});
  const adapter = new DshAdapter(ctx, {terminals});
  const engine = new Orchestrator({root, adapter, config});
  const v2 = new OrchestratorV2({root, ctx, adapter, v1: engine});
  ctx.provide('orchestrator', engine);
  ctx.provide('orchestratorV2', v2);
  ctx.inject(['skills', 'tools'], host => {
    host.skills.register(workflowDesignSkill);
    mountDesignTool(host, v2);
  });
  ctx.effect(() => async () => {
    try { await v2.close(); }
    finally { try { await engine.close(); } finally { await terminals.close(); } }
  }, 'orchestrator: 调度、身份流程运行与子代理终端停止');
  ctx.inject(['webServer'], web => web.effect(() => mountRoutes(web, engine, v2), 'orchestrator: 认证后的本地 API'));
}