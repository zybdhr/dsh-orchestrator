#!/usr/bin/env node
import {appendFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';

const logDirectory = join(process.cwd(), '.dsh-upgrade-codex-fixture');
mkdirSync(logDirectory, {recursive: true, mode: 0o700});
const logPath = join(logDirectory, `codex-${process.pid}.jsonl`);
const record = value => appendFileSync(logPath, `${JSON.stringify(value)}\n`, {encoding: 'utf8', mode: 0o600});
let buffer = '';
let threadId;
let turnNumber = 0;
let stopping = false;

record({kind: 'start', pid: process.pid, cwd: process.cwd()});

function send(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function notify(method, params) {
  send({jsonrpc: '2.0', method, params});
}

function answerTurn(request, params) {
  const input = Array.isArray(params.input) ? params.input : [];
  const prompt = input.filter(item => item?.type === 'text').map(item => item.text ?? '').join('\n');
  const id = `turn-${process.pid}-${++turnNumber}`;
  send({jsonrpc: '2.0', id: request.id, result: {turn: {id}}});
  if (prompt.includes('DSHO_CODEX_FIXTURE_CANCEL_')) return;
  setImmediate(() => {
    notify('turn/started', {threadId, turn: {id}});
    notify('item/completed', {threadId, turnId: id,
      item: {id: `answer-${turnNumber}`, type: 'agentMessage', phase: 'final_answer', text: 'DSH_UPGRADE_CODEX_OK'}});
    notify('turn/completed', {threadId, turn: {id, status: 'completed'}});
  });
}

function handle(request) {
  record({kind: 'request', request});
  const params = request.params ?? {};
  switch (request.method) {
    case 'initialize':
      send({jsonrpc: '2.0', id: request.id, result: {serverInfo: {name: 'dsh-upgrade-codex-fixture', version: '1'}}});
      return;
    case 'thread/start':
      threadId = `thread-${process.pid}`;
      send({jsonrpc: '2.0', id: request.id, result: {thread: {id: threadId, ephemeral: false}}});
      return;
    case 'thread/resume':
      threadId = params.threadId;
      send({jsonrpc: '2.0', id: request.id, result: {thread: {id: threadId, ephemeral: false}}});
      return;
    case 'model/list':
      send({jsonrpc: '2.0', id: request.id, result: {data: [{
        id: 'dsh-upgrade-codex-fixture-model',
        model: 'dsh-upgrade-codex-fixture-model',
        displayName: 'DSH Upgrade Codex Fixture Model',
        supportedReasoningEfforts: [{reasoningEffort: 'high'}],
      }], nextCursor: null}});
      return;
    case 'turn/start':
      answerTurn(request, params);
      return;
    default:
      send({jsonrpc: '2.0', id: request.id, error: {code: -32601, message: 'fixture method not found'}});
  }
}

function acceptLine(line) {
  if (!line.trim()) return;
  let request;
  try {request = JSON.parse(line);} catch {return;}
  if (request && typeof request === 'object' && Object.hasOwn(request, 'method')) handle(request);
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  while (buffer.includes('\n')) {
    const end = buffer.indexOf('\n');
    acceptLine(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
  }
});
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.on('SIGTERM', () => {
  if (stopping) return;
  stopping = true;
  record({kind: 'signal', pid: process.pid, signal: 'SIGTERM'});
  process.exit(0);
});
process.on('SIGINT', () => {
  if (stopping) return;
  stopping = true;
  record({kind: 'signal', pid: process.pid, signal: 'SIGINT'});
  process.exit(0);
});
process.on('exit', code => record({kind: 'exit', pid: process.pid, code}));
