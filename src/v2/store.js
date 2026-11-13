import {existsSync, mkdirSync, openSync, closeSync, writeFileSync, fsyncSync, renameSync, readFileSync, readdirSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export const STORE_VERSION = 2;
export const LIMITS = Object.freeze({identities: 100, workflows: 100, runs: 200, events: 500, calls: 2000, output: 16000});

const assert = (ok, message) => {if (!ok) throw new Error(message);};

/** 统一 v2 持久化：身份、工作流与版本化运行记录分开存放，沿用宿主单实例目录锁。 */
export class V2Store {
  constructor(root) {
    this.root = root;
    this.identitiesPath = join(root, 'identities.json');
    this.workflowsPath = join(root, 'workflows.json');
    this.runsDir = join(root, 'runs-v2');
    mkdirSync(this.runsDir, {recursive: true, mode: 0o700});
    this.token = randomUUID();
  }
  readJson(path, fallback) {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  }
  atomic(path, value) {
    const data = JSON.stringify(value);
    assert(Buffer.byteLength(data) <= 8 * 1024 * 1024, '记录超过 8 MiB 上限');
    const tmp = `${path}.${this.token}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {writeFileSync(fd, data); fsyncSync(fd);} finally {closeSync(fd);}
    renameSync(tmp, path);
    const dir = openSync(this.runsDir, 'r');
    try {fsyncSync(dir);} finally {closeSync(dir);}
  }
  identitiesDoc() {
    const doc = this.readJson(this.identitiesPath, {version: STORE_VERSION, items: []});
    assert(doc.version === STORE_VERSION && Array.isArray(doc.items), '身份存储版本不支持或已损坏');
    return doc;
  }
  workflowsDoc() {
    const doc = this.readJson(this.workflowsPath, {version: STORE_VERSION, items: []});
    assert(doc.version === STORE_VERSION && Array.isArray(doc.items), '工作流存储版本不支持或已损坏');
    return doc;
  }
  saveIdentities(items) {
    assert(items.length <= LIMITS.identities, `身份数量不能超过 ${LIMITS.identities}`);
    this.atomic(this.identitiesPath, {version: STORE_VERSION, updatedAt: new Date().toISOString(), items});
  }
  saveWorkflows(items) {
    assert(items.length <= LIMITS.workflows, `工作流数量不能超过 ${LIMITS.workflows}`);
    this.atomic(this.workflowsPath, {version: STORE_VERSION, updatedAt: new Date().toISOString(), items});
  }
  runPath(id) {
    assert(/^[a-f0-9-]{36}$/.test(id), '运行 id 无效');
    return join(this.runsDir, `${id}.json`);
  }
  runIds() {
    return readdirSync(this.runsDir).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
      .sort().reverse().slice(0, LIMITS.runs).map(name => name.slice(0, -5));
  }
  readRun(id) {
    const run = JSON.parse(readFileSync(this.runPath(id), 'utf8'));
    assert(run.version === STORE_VERSION && run.id === id && run.nodes && typeof run.nodes === 'object', '不支持或已损坏的 v2 运行记录');
    return run;
  }
  writeRun(run) {
    this.atomic(this.runPath(run.id), run);
  }
  removeRun(id) {unlinkSync(this.runPath(id));}
}
