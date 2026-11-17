import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

/** 官方提供方的实例配置未包含在 DSH 的公开描述类型中。 */
export function officialProviderConfig(ctx, name, {required = false} = {}) {
  const provider = ctx.subagents.getProvider(name);
  const config = provider?.config;
  const valid = config && typeof config === 'object' && !Array.isArray(config);
  if (required && (!valid || typeof provider.start !== 'function')) {
    throw new Error(`官方后端 ${name} 未提供可用的实例配置，请核对 DSH 和官方插件版本`);
  }
  return valid ? config : {};
}

function providerEntry(ctx, name) {
  const dir = ctx.get?.('profileContext')?.dir;
  const require = createRequire(dir ? join(dir, 'package.json') : import.meta.url);
  return require.resolve(`@deepseek-ai/dsh-subagent-${name}`);
}

export function loadOfficialProvider(ctx, name) {
  return import(pathToFileURL(providerEntry(ctx, name)).href);
}

export function loadClaudeSdk(ctx) {
  const require = createRequire(providerEntry(ctx, 'claude-code'));
  return import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
}
