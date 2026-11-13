import test from 'node:test';
import assert from 'node:assert/strict';
import {parentPermissionContext, grantsFullWriteAccess} from '../src/permission-context.js';

function parent({sandbox = 'danger-full-access', approval = 'never', preset = 'danger-full-access', projectionSandbox} = {}) {
  const session = {};
  const state = {sandbox: projectionSandbox === undefined ? sandbox : projectionSandbox, approval, preset, seeded: true};
  const services = {
    permissionPresets: {permissionState: value => {assert.equal(value, session); return state;}, current: value => {assert.equal(value, session); return preset;}},
    sandboxPolicy: {resolve: () => ({mode: sandbox})},
    approval: {effectivePolicy: value => {assert.equal(value, session); return approval;}, config: {policy: 'ask'}},
  };
  return {session, ctx: {get: name => services[name]}};
}

test('权限读取使用父会话的真实 projection/effective API，并只识别明确全权限', () => {
  const value = parentPermissionContext(parent(), {});
  assert.equal(value.known, true);
  assert.equal(value.fullAccess, true);
  assert.equal(grantsFullWriteAccess(value), true);
  assert.equal(parentPermissionContext(parent({sandbox: 'workspace-write'}), {}).fullAccess, false);
  assert.equal(parentPermissionContext(parent({approval: 'ask'}), {}).fullAccess, false);
});

test('permission projection 缺少 sandbox 时才读取 sandboxPolicy，不从文字猜测', () => {
  const value = parentPermissionContext(parent({projectionSandbox: null}), {});
  assert.equal(value.sandboxMode, 'danger-full-access');
  assert.equal(value.fullAccess, true);
  assert.equal(parentPermissionContext({}, {}).known, false);
});
