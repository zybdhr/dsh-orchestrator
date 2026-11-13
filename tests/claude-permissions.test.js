import test from 'node:test';
import assert from 'node:assert/strict';
import {withClaudeTools, withClaudeWriteTools, CLAUDE_WRITE_TOOLS, scopedClaudeWriteRules} from '../src/claude-permissions.js';
import {configuredProvider} from '../src/native-models.js';
import {DshAdapter} from '../src/adapter.js';

test('Claude 写任务仅追加明确验证工具，接口不符则拒绝启动', () => {
  const spec = {argv:['node','cli.js','--permission-mode','acceptEdits'], env:{EXISTING:'keep'}};
  const next = withClaudeWriteTools(spec);
  assert.equal(next.env,spec.env); assert.equal(spec.argv.length,4);
  assert.equal(next.argv.at(-1),CLAUDE_WRITE_TOOLS.join(','));
  assert(!CLAUDE_WRITE_TOOLS.includes('Bash')); assert(!CLAUDE_WRITE_TOOLS.includes('Bash(*)'));
  assert.throws(()=>withClaudeWriteTools({argv:['--permission-mode','dontAsk']}),/接口发生变化/);
  assert.throws(()=>withClaudeWriteTools({argv:[...spec.argv,'--allowedTools','Read']}),/合并/);
});

test('Claude 写调用使用 acceptEdits，原始只读配置保持不变', async () => {
  const config={permissionMode:'dontAsk',model:'domestic',env:{}}; let supplied;
  const ctx={subagents:{getProvider:()=>({start(){},config}),registerProvider:()=>()=>{}},subprocess:{spawn:s=>s},logger:{}};
  const provider=await configuredProvider(ctx,'claude-code',{writeAccess:true},async()=>({apply(c,opts){supplied=opts;c.subagents.registerProvider({name:opts.providerName});}}));
  assert.equal(supplied.permissionMode,'acceptEdits');assert.equal(config.permissionMode,'dontAsk');provider.dispose();
});

test('适配器只为 Claude 写任务开启写权限，审核读取不升级', async () => {
  const seen=[];
  const adapter=new DshAdapter({subagents:{getProvider:()=>({}),async startActivation(){return{childId:'probe',result:Promise.resolve({stopReason:'completed',output:[]}),async dispose(){}};}}},{configureProvider:async(_c,_p,options)=>{seen.push(options);return{name:'scoped',dispose(){}};}});
  for(const access of ['write','read'])await adapter.execute({provider:'claude-code',access,modelOptions:{model:'domestic'},signal:new AbortController().signal});
  assert.equal(seen[0].writeAccess,true);assert.equal(seen[1].writeAccess,undefined);
});

test('适配器把 Codex 写任务的访问类型传到原生协议配置', async () => {
  const seen=[];
  const adapter=new DshAdapter({subagents:{getProvider:()=>({}),async startActivation(){return{childId:'probe',result:Promise.resolve({stopReason:'completed',output:[]}),async dispose(){}};}}},{configureProvider:async(_c,_p,options)=>{seen.push(options);return{name:'scoped',dispose(){}};}});
  await adapter.execute({provider:'codex',access:'write',modelOptions:{model:'domestic'},signal:new AbortController().signal});
  assert.equal(seen[0].writeAccess,true);
});


test('审核保留 dontAsk 且只开放声明的测试工具，不开放编辑或通用 Bash',()=>{
  const spec={argv:['node','cli','--permission-mode','dontAsk']};
  const read=withClaudeTools(spec).argv.at(-1);
  assert(read.includes('Bash(git diff:*)'));assert(!read.includes('pytest'));assert(!read.includes('Edit'));
  const verify=withClaudeTools(spec,{verification:['typescript']});
  assert.equal(verify.argv[3],'dontAsk');assert(verify.argv.at(-1).includes('Bash(npx tsc:*)'));
  assert(!verify.argv.at(-1).includes('pytest'));assert(!verify.argv.at(-1).includes('Write'));
  assert.throws(()=>withClaudeTools(spec,{verification:['all']}),/未知/);
});

test('合同范围把写授权收窄到声明路径的 Edit/Write 规则',()=>{
  const spec={argv:['node','cli','--permission-mode','acceptEdits']};
  const tools=withClaudeTools(spec,{writeAccess:true,scope:['backend/']}).argv.at(-1).split(',');
  assert(tools.includes('Edit(backend/**)'));
  assert(tools.includes('Write(backend/**)'));
  assert(!tools.includes('Edit'), 'must not include bare Edit');
  assert(!tools.includes('Write'), 'must not include bare Write');
  // 收窄后仍保留只读命令和写 Bash 授权，与未收窄写任务一致。
  assert(tools.includes('Read'));
  assert(tools.includes('Bash(uv run pytest:*)'));
});

test('全项目或空范围维持整目录 Edit/Write 语义',()=>{
  const spec={argv:['node','cli','--permission-mode','acceptEdits']};
  for(const scope of [['.'], [], undefined]){
    const tools=withClaudeTools(spec,{writeAccess:true,scope}).argv.at(-1).split(',');
    assert(tools.includes('Edit')&&tools.includes('Write'));
  }
});

test('合同范围含危险字符时拒绝启动，不静默扩大写权限',()=>{
  const spec={argv:['node','cli','--permission-mode','acceptEdits']};
  assert.throws(()=>withClaudeTools(spec,{writeAccess:true,scope:['../escape']}),/无法安全转换/);
  assert.throws(()=>withClaudeTools(spec,{writeAccess:true,scope:['/abs/path']}),/无法安全转换/);
  assert.throws(()=>withClaudeTools(spec,{writeAccess:true,scope:['a,b']}),/无法安全转换/);
});

test('scopedClaudeWriteRules 目录带斜杠转 ** 且文件保留精确路径',()=>{
  assert.deepEqual(scopedClaudeWriteRules(['src/app/','docs/readme.md']),['src/app/**','docs/readme.md']);
  assert.equal(scopedClaudeWriteRules(['.','src/']),null);
});
