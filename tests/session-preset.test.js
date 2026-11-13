import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ORCHESTRATOR_PRESET_IDS, SESSION_TOOL_MODES, isOrchestratorPreset, normalizeSessionTools} from '../src/v2/session-preset.js';

const presetYaml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');

test('档位归一：未知值回落只读，三档 id 与守卫一致', () => {
  assert.deepEqual(SESSION_TOOL_MODES, ['monitor', 'write', 'full']);
  assert.equal(normalizeSessionTools('write'), 'write');
  assert.equal(normalizeSessionTools('full'), 'full');
  assert.equal(normalizeSessionTools('nope'), 'monitor');
  assert.equal(normalizeSessionTools(undefined), 'monitor');
  assert.deepEqual(ORCHESTRATOR_PRESET_IDS, {monitor: 'orchestrator', write: 'orchestrator-write', full: 'orchestrator-full'});
});

test('编排预设 id 判定覆盖三档，避免新会话看不到编排模式', () => {
  assert.equal(isOrchestratorPreset('orchestrator'), true);
  assert.equal(isOrchestratorPreset('orchestrator-write'), true);
  assert.equal(isOrchestratorPreset('orchestrator-full'), true);
  assert.equal(isOrchestratorPreset('standard'), false);
  assert.equal(isOrchestratorPreset(null), false);
});

test('组合层只声明一条编排预设，工具全量挂上、由插件档位收窄', () => {
  assert.equal((presetYaml.match(/name: '@deepseek-ai\/dsh-agent-preset'/g) ?? []).length, 1);
  assert(presetYaml.includes('id: orchestrator'));
  // 工具全挂：写工具与 shell 都在预设里，实际放行由 tools 模块按设置档位决定
  assert(presetYaml.includes('write: true'));
  assert(presetYaml.includes('edit: true'));
  assert(presetYaml.includes("name: '@deepseek-ai/dsh-tool-bash'"));
  // orchestrator-tools 必须排在工具之后，才能对已注册工具做 restrict
  const toolsAt = presetYaml.indexOf('id: orchestrator-tools');
  assert(toolsAt > 0);
  for (const after of ["id: monitor-files", "id: monitor-shell", "id: monitor-web"]) {
    assert(presetYaml.indexOf(after) < toolsAt, `${after} 应排在 orchestrator-tools 之前`);
  }
  // 档位不再写进预设：改由插件配置提供
  assert(!presetYaml.includes('sessionTools:'));
});

test('运行策略可保存编排会话工具档位，未知值回落只读', async () => {
  const {OrchestratorV2} = await import('../src/v2/index.js');
  const base = {maxConcurrency: 2, identityConcurrency: 1, maxExecutions: 10, taskTimeoutMs: 1000};
  assert.equal(OrchestratorV2.prototype.validateConfig.call({}, {...base, sessionTools: 'full'}).sessionTools, 'full');
  assert.equal(OrchestratorV2.prototype.validateConfig.call({}, {...base, sessionTools: 'write'}).sessionTools, 'write');
  assert.equal(OrchestratorV2.prototype.validateConfig.call({}, {...base, sessionTools: 'unknown'}).sessionTools, 'monitor');
  assert.equal(OrchestratorV2.prototype.validateConfig.call({}, base).sessionTools, 'monitor');
});

test('协调者守卫按档位放行：只读档拒写，可写档放行 write/edit，命令档再放行 bash', async () => {
  const {coordinatorDenial, enforceCoordinator, sessionExtraTools} = await import('../src/tools.js');
  const run = mode => {
    let guard, restrict;
    enforceCoordinator({tools: {
      schemas: () => ['read', 'write', 'edit', 'bash', 'dsh_browser_click'].map(name => ({name})),
      restrict: value => {restrict = value;}, guard: fn => {guard = fn;}}}, mode);
    return {guard, restrict};
  };

  const monitor = run('monitor');
  assert.equal(monitor.guard({name: 'read'}), undefined);
  assert.match(monitor.guard({name: 'write'}), /委派/);
  assert.match(monitor.guard({name: 'bash'}), /委派/);
  assert.deepEqual(monitor.restrict, {deny: ['write', 'edit', 'bash', 'dsh_browser_click']});

  const write = run('write');
  assert.equal(write.guard({name: 'write'}), undefined);
  assert.equal(write.guard({name: 'edit'}), undefined);
  assert.match(write.guard({name: 'bash'}), /命令执行/);
  assert.deepEqual(write.restrict, {deny: ['bash', 'dsh_browser_click']});

  const full = run('full');
  assert.equal(full.guard({name: 'write'}), undefined);
  assert.equal(full.guard({name: 'bash'}), undefined);
  assert.match(full.guard({name: 'dsh_browser_click'}), /网页业务交互/);
  assert.deepEqual(full.restrict, {deny: ['dsh_browser_click']});

  // 缺省仍按只读档，保持旧行为
  assert.deepEqual(sessionExtraTools(undefined), []);
  assert.match(coordinatorDenial({name: 'write'}), /委派/);
});