const empty = () => ({
  known: false,
  preset: null,
  sandboxMode: null,
  approvalPolicy: null,
  fullAccess: false,
});

function service(ctx, name) {
  try {
    const value = ctx?.get?.(name);
    if (value) return value;
  } catch {}
  return undefined;
}

export function parentPermissionContext(parent, fallbackContext) {
  const session = parent?.session;
  const ctx = parent?.ctx ?? fallbackContext;
  if (!session || typeof ctx?.get !== 'function') return empty();
  const presets = service(ctx, 'permissionPresets');
  const sandbox = service(ctx, 'sandboxPolicy');
  const approval = service(ctx, 'approval');
  if (!presets?.permissionState || !presets?.current || !approval?.effectivePolicy) return empty();
  try {
    const state = presets.permissionState(session);
    const sandboxMode = state?.sandbox ?? sandbox?.resolve?.({session})?.mode;
    const approvalPolicy = approval.effectivePolicy(session);
    const preset = presets.current(session);
    const known = ['read-only', 'workspace-write', 'danger-full-access'].includes(sandboxMode)
      && ['ask', 'never'].includes(approvalPolicy)
      && (typeof preset === 'string' || preset === null);
    return {
      known,
      preset: typeof preset === 'string' ? preset : null,
      sandboxMode: known ? sandboxMode : null,
      approvalPolicy: known ? approvalPolicy : null,
      fullAccess: known && sandboxMode === 'danger-full-access' && approvalPolicy === 'never',
      seeded: state?.seeded === true,
    };
  } catch {
    return empty();
  }
}

export function grantsFullWriteAccess(permission) {
  return permission?.fullAccess === true
    && permission?.sandboxMode === 'danger-full-access'
    && permission?.approvalPolicy === 'never';
}
