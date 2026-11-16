import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OrchestratorV2} from '../src/v2/index.js';
import {identityPrompt, normalizeIdentity} from '../src/v2/schema.js';

test('旧职责和提示词不同则合并，重复内容只保留一份', () => {
  assert.equal(identityPrompt({responsibility: '负责接口设计', prompt: '负责接口设计\n额外要求：保留兼容性'}),
    '负责接口设计\n额外要求：保留兼容性');
  assert.equal(identityPrompt({responsibility: '负责接口设计', prompt: '只检查错误处理'}),
    '负责接口设计\n\n只检查错误处理');
  assert.equal(identityPrompt({responsibility: '负责接口设计', prompt: ''}), '负责接口设计');
});

test('身份规范化支持仅 prompt 创建和部分更新，并移除旧 responsibility 字段', () => {
  const created = normalizeIdentity({name: '接口工程师', prompt: '实现并验证接口'});
  assert.equal(created.prompt, '实现并验证接口');
  assert.equal(Object.hasOwn(created, 'responsibility'), false);

  const updated = normalizeIdentity({id: created.id, prompt: '实现接口并记录验证证据'}, created);
  assert.equal(updated.id, created.id);
  assert.equal(updated.prompt, '实现接口并记录验证证据');
  assert.equal(Object.hasOwn(updated, 'responsibility'), false);
  assert.throws(() => normalizeIdentity({name: '缺少提示词'}), /身份提示词/);
});

test('构造服务时迁移旧身份字段，合并不同文本并保留原始时间戳', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsho-identity-prompt-migration-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const createdAt = '2026-10-01T00:00:00.000Z';
  const updatedAt = '2026-10-02T00:00:00.000Z';
  const legacy = [
    {version: 2, id: 'legacy-distinct', name: '旧身份一', responsibility: '核对接口行为', prompt: '补充错误处理和回滚要求',
      model: {backend: 'dsh'}, tools: {dsh: []}, createdAt, updatedAt},
    {version: 2, id: 'legacy-duplicate', name: '旧身份二', responsibility: '独立检查结果', prompt: '独立检查结果\n记录证据',
      model: {backend: 'dsh'}, tools: {dsh: []}, createdAt, updatedAt},
    {version: 2, id: 'legacy-long', name: '旧身份三', responsibility: 'r'.repeat(4000), prompt: 'p'.repeat(16000),
      model: {backend: 'dsh'}, tools: {dsh: []}, createdAt, updatedAt},
  ];
  writeFileSync(join(root, 'identities.json'), JSON.stringify({version: 2, items: legacy}));
  writeFileSync(join(root, 'workflows.json'), JSON.stringify({version: 2, items: []}));
  writeFileSync(join(root, 'v2-meta.json'), JSON.stringify({version: 2, seededAt: createdAt}));

  const v1 = {config: {maxConcurrency: 2, maxExecutions: 40, taskTimeoutMs: 600000,
    executionMode: 'protocol', models: []}};
  const service = new OrchestratorV2({root, ctx: {}, adapter: {providers: () => []}, v1});
  const migrated = service.identities();

  assert.deepEqual(migrated.map(({id, prompt}) => ({id, prompt})), [
    {id: 'legacy-distinct', prompt: '核对接口行为\n\n补充错误处理和回滚要求'},
    {id: 'legacy-duplicate', prompt: '独立检查结果\n记录证据'},
    {id: 'legacy-long', prompt: `${'r'.repeat(4000)}\n\n${'p'.repeat(16000)}`},
  ]);
  assert(migrated.every(identity => !Object.hasOwn(identity, 'responsibility')));
  assert(migrated.every(identity => identity.createdAt === createdAt && identity.updatedAt === updatedAt));
  const editableLong = service.saveIdentity({id: 'legacy-long', name: '更新后的旧身份', prompt: migrated[2].prompt});
  assert.equal(editableLong.prompt.length, 20002, '合并后的最大旧字段可在身份编辑时保存');
  assert.equal(editableLong.name, '更新后的旧身份');
  const persisted = JSON.parse(readFileSync(join(root, 'identities.json'), 'utf8'));
  assert(persisted.items.every(identity => !Object.hasOwn(identity, 'responsibility')));
});
