import {createHash} from 'node:crypto';
import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {normalizeWorkspacePath, isDefaultExcludedPath} from './quality.js';

const exec = promisify(execFile), MAX_FILES = 1000, MAX_BYTES = 32 * 1024 * 1024;
export const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const skippedDirectories = new Set(['node_modules', '.venv', '__pycache__']);

/** 有界完成审计；Git 记录用于发现范围外变更，声明范围内的内容哈希用于防止旧审查复用。 */
export async function snapshotWorkspace(cwd, patterns = []) {
  const root = await realpath(cwd), files = Object.create(null), dirty = Object.create(null), gaps = [];
  let bytes = 0, count = 0, mode = 'declared-paths';
  const fingerprint = async path => {
    const normalized = normalizeWorkspacePath(path);
    if (normalized === undefined || isDefaultExcludedPath(normalized)) return null;
    const absolute = resolve(root, normalized);
    if (absolute !== root && !absolute.startsWith(root + '/')) throw Error('产物路径逃逸项目');
    try {
      // 逐级检查，禁止通过中间目录链接读取项目外文件。
      let parent = root;
      for (const part of normalized.split('/').filter(Boolean)) {parent = join(parent, part); if ((await lstat(parent)).isSymbolicLink()) throw Error('产物路径为符号链接');}
      const stat = await lstat(absolute);
      if (!stat.isFile()) return null;
      if (++count > MAX_FILES || stat.size > 2 * 1024 * 1024 || bytes + stat.size > MAX_BYTES) throw Error('产物审计超过读取上限');
      bytes += stat.size;
      return digest(await readFile(absolute));
    } catch (error) {if (error.code === 'ENOENT') return 'absent'; throw error;}
  };
  const walk = async path => {
    if (count >= MAX_FILES) throw Error('产物审计超过文件上限');
    if (isDefaultExcludedPath(path)) return;
    let parent = root;
    for (const part of path.split('/').filter(Boolean)) {
      parent = join(parent, part);
      try {if ((await lstat(parent)).isSymbolicLink()) throw Error('产物路径为符号链接');}
      catch (error) {if (error.code !== 'ENOENT') throw error; break;}
    }
    const stat = await lstat(join(root, path)).catch(error => {if (error.code === 'ENOENT') return null; throw error;});
    if (!stat) {files[path] = 'absent'; return;}
    if (stat.isSymbolicLink()) throw Error('产物路径为符号链接');
    if (stat.isFile()) {const hash = await fingerprint(path); if (hash !== null) files[path] = hash; return;}
    if (!stat.isDirectory()) throw Error('产物不是普通文件或目录');
    for (const entry of (await readdir(join(root, path), {withFileTypes: true})).sort((a,b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue;
      await walk(path ? `${path}/${entry.name}` : entry.name);
    }
  };
  for (const pattern of patterns) {
    const path = normalizeWorkspacePath(pattern);
    if (path === undefined) {gaps.push({path: pattern, reason: '非法产物路径'}); continue;}
    try {await walk(path);} catch (error) {gaps.push({path: pattern, reason: error.message});}
  }
  try {
    const top = (await exec('git', ['-C', root, 'rev-parse', '--show-toplevel'], {timeout: 3000, maxBuffer: 65536})).stdout.trim();
    if (await realpath(top) === root) {
      mode = 'git-and-content';
      const {stdout} = await exec('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], {timeout: 5000, maxBuffer: 1024 * 1024});
      const entries = stdout.split('\0').filter(Boolean);
      for (let i = 0; i < entries.length; i++) {
        const row = entries[i], status = row.slice(0, 2), paths = [row.slice(3)];
        if (/[RC]/.test(status) && entries[i + 1]) paths.push(entries[++i]);
        for (const path of paths) {
          if (isDefaultExcludedPath(path)) {dirty[path] = `excluded:${status}`; continue;}
          try {dirty[path] = `${status}:${await fingerprint(path)}`;} catch (error) {gaps.push({path, reason: error.message});}
        }
      }
    }
  } catch (error) {
    // 无 Git 项目仍核验合同内的产物；有效 Git 审计中途失败不能冒充审计成功。
    if (mode === 'git-and-content' || error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') gaps.push({path: '.', reason: 'Git 变更审计未能完成'});
  }
  return {mode, files, dirty, gaps, fingerprint: digest(files)};
}
export function changedBetween(before, after) {
  return [...new Set([...Object.keys(before.files), ...Object.keys(after.files), ...Object.keys(before.dirty), ...Object.keys(after.dirty)])]
    .filter(path => before.files[path] !== after.files[path] || before.dirty[path] !== after.dirty[path]);
}
