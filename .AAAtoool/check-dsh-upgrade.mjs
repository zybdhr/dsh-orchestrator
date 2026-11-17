import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {DSH_PROVIDER_PACKAGES, TESTED_DSH_VERSION, resolveDshCommand} from './shared-runtime.mjs';

const {values} = parseArgs({options: {'dsh-bin': {type: 'string'}, offline: {type: 'boolean'}, help: {type: 'boolean'}}});
if (values.help) {
  console.log('npm run check:dsh-upgrade -- [--dsh-bin DSH入口] [--offline]');
  process.exit(0);
}
if (process.platform === 'win32') throw new Error('此检查需要 POSIX 进程组');

const project = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
const fixture = name => join(project, 'tests', 'fixtures', name);
const executable = resolveDshCommand({bin: values['dsh-bin']});
const root = join(project, 'work', 'verification');
mkdirSync(root, {recursive: true});
const work = mkdtempSync(join(root, 'dsh-upgrade-'));
const dshHome = join(work, 'dsh');
const profile = join(dshHome, 'profiles', 'web');
const cwd = join(work, 'workspace');
const bin = join(work, 'bin');
const checkpoint = join(work, 'checkpoint.json');
mkdirSync(cwd);
mkdirSync(bin);
symlinkSync(fixture('dsh-upgrade-codex-cli.mjs'), join(bin, 'codex'));

const installationEnv = {...process.env, DSH_HOME: dshHome};
const hostEnv = {
  PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
  DSH_HOME: dshHome,
  DSH_TELEMETRY_DISABLED: '1',
};
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => controller.abort(new Error(signal)));
}
let phase = 'host-version';

function run(command, args, env = installationEnv) {
  const result = spawnSync(command, args, {cwd: project, env, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024});
  writeFileSync(join(work, phase + '.log'), (result.stdout ?? '') + (result.stderr ?? ''), {mode: 0o600});
  assert.equal(result.status, 0, `${phase} 失败（${result.error?.code ?? result.status}）`);
  return result.stdout.trim();
}

async function waitFor(read, child) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    controller.signal.throwIfAborted();
    const result = read();
    if (result) return result;
    assert(child.exitCode === null && child.signalCode === null, 'DSH 在检查结束前退出');
    await delay(100, undefined, {signal: controller.signal});
  }
  throw new Error('等待 DSH 检查结果超时');
}

async function stopChild(child, exited, interrupted) {
  function stop(signal) {
    try {process.kill(-child.pid, signal);}
    catch (error) {if (error.code !== 'ESRCH') throw error;}
  }
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (interrupted) {
    stop('SIGKILL');
    await exited;
    return;
  }
  stop('SIGTERM');
  const timeout = delay(8000, false, {ref: false});
  if (await Promise.race([exited.then(() => true), timeout])) return;
  stop('SIGKILL');
  await exited;
  throw new Error('DSH 未在收到 SIGTERM 后正常退出');
}

async function checkHttp(loginUrl) {
  const login = new URL(loginUrl);
  assert.equal(login.protocol, 'http:');
  assert.equal(login.hostname, '127.0.0.1');
  const request = (url, headers = {}) => fetch(url, {headers, redirect: 'manual', signal: AbortSignal.timeout(5000)});
  const capabilities = new URL('/dsh-orchestrator/api/v2/capabilities', login.origin);
  const anonymous = await request(capabilities);
  assert.equal(anonymous.status, 401, '未登录能力查询应返回 401');
  await anonymous.body.cancel();
  const authentication = await request(login);
  const cookie = authentication.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  await authentication.body?.cancel();
  assert(Boolean(cookie), '未取得 DSH 登录 Cookie');
  const status = await request(capabilities, {cookie});
  assert.equal(status.status, 200, '已登录能力查询应返回 200');
  const body = await status.json();
  assert.deepEqual(body.capabilities.map(backend => backend.backend).sort(), ['claude-code', 'codex', 'dsh']);
  assert(body.capabilities.every(backend => backend.available && backend.resume && backend.cancel),
    'DSH、Codex 和 Claude Code 应报告可用并支持恢复和取消');
}

async function boot(name) {
  const log = join(work, name + '.server.log');
  const report = join(work, name + '.json');
  const patch = join(work, name + '.patch.yml');
  writeFileSync(patch, [
    '- insert:',
    '    - id: orchestrator-upgrade-test',
    `      name: ${JSON.stringify(fixture('dsh-upgrade-plugin.mjs'))}`,
    '      config:',
    `        phase: ${name}`,
    `        cwd: ${JSON.stringify(cwd)}`,
    `        checkpoint: ${JSON.stringify(checkpoint)}`,
    `        report: ${JSON.stringify(report)}`,
    '',
  ].join('\n'), {mode: 0o600});
  const fd = openSync(log, 'wx', 0o600);
  let child;
  try {
    child = spawn(executable.command, [...executable.args, '--profile', 'web', '--patch', patch, '--no-open',
      '--host', '127.0.0.1', '--port', '0'], {cwd, env: hostEnv, detached: true, stdio: ['ignore', fd, fd]});
  } finally {
    closeSync(fd);
  }
  const exited = new Promise(resolve => child.once('close', resolve));
  let interrupted = false;
  try {
    await new Promise((resolve, reject) => {child.once('spawn', resolve); child.once('error', reject);});
    phase = name + '-capabilities';
    const loginUrl = await waitFor(() => readFileSync(log, 'utf8').match(/dsh web: (http:\/\/\S+)/)?.[1], child);
    await checkHttp(loginUrl);
    phase = name + '-behavior';
    const result = await waitFor(() => existsSync(report) && JSON.parse(readFileSync(report, 'utf8')), child);
    assert(result.ok === true, '宿主行为检查失败，请查看 ' + report);
    interrupted = name === 'initial';
    return result.checks;
  } finally {
    await stopChild(child, exited, interrupted);
  }
}

try {
  assert.equal(run(executable.command, [...executable.args, '--version']), TESTED_DSH_VERSION, 'DSH 版本与 package.json 不一致');
  phase = 'pack';
  run('npm', ['pack', '--ignore-scripts', '--pack-destination', work, '--silent']);
  const archive = join(work, `${manifest.name}-${manifest.version}.tgz`);
  phase = 'install';
  run(executable.command, [...executable.args, 'plugin', '--profile', 'web', 'add', '--save-exact',
    ...DSH_PROVIDER_PACKAGES.map(name => `${name}@${TESTED_DSH_VERSION}`), archive, ...(values.offline ? ['--offline'] : [])]);
  const installed = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
  for (const name of DSH_PROVIDER_PACKAGES) {
    const pkg = JSON.parse(readFileSync(join(profile, 'node_modules', name, 'package.json'), 'utf8'));
    assert.equal(installed.dependencies[name], TESTED_DSH_VERSION, name);
    assert.equal(pkg.version, TESTED_DSH_VERSION, name);
    assert(installed.dsh.profile.bundles.includes(name), name + ' 未启用');
  }
  assert(installed.dsh.profile.bundles.includes(manifest.name), '编排插件未启用');
  const orchestrator = JSON.parse(readFileSync(join(profile, 'node_modules', manifest.name, 'package.json'), 'utf8'));
  assert.equal(orchestrator.version, manifest.version, '编排插件安装版本与安装包不一致');
  assert.equal(orchestrator.engines.dsh, TESTED_DSH_VERSION, '编排插件兼容声明与测试宿主不一致');
  const initial = await boot('initial');
  const restart = await boot('restart');
  console.log(JSON.stringify({ok: true, host: TESTED_DSH_VERSION, archive, work, capabilities: '401/200', initial, restart}, null, 2));
} catch (error) {
  // 启动日志含单次登录 URL，诊断保存在临时目录。
  console.error(JSON.stringify({ok: false, phase, work, error: String(error.message).replace(/https?:\/\/\S+/g, '[URL]')}));
  process.exitCode = 1;
}
