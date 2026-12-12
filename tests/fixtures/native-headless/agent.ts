// Synthetic fault-capable CLI using the A0 event/MCP shapes, not a retained provider observation.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import { initLine, assistantLine, resultLine } from './stream.js';
import { codexAnswer } from './codex.js';
import { headlessIsolationSeal } from '#adapters/core/native-cli-headless/index.js';
import { testIsolation } from './connection.js';

/** Unsupported hosts still exercise the typed refusal; the Linux journey is explicitly unmeasured there. No skipped security case. */
export async function nativeAgentRealmAvailable(file: string, test: string): Promise<boolean> {
  const observed = await testIsolation();
  if (process.platform === 'linux' && observed.status === 'available') return true;
  const code = await headlessIsolationSeal(async () => observed).then(() => null, (error: unknown) => (error as { code?: unknown })?.code);
  if (code !== 'HEADLESS_ISOLATION_UNAVAILABLE') throw new Error('UNSUPPORTED_NATIVE_AGENT_REALM_NOT_REFUSED');
  console.info('verify-not-run: ' + JSON.stringify({ file, test, variant: 'native-agent-linux-realm', platform: process.platform,
    reason: process.platform === 'linux' ? 'isolation-unavailable' : 'platform-unsupported' }));
  return false;
}
export interface FakeAgentScenario {
  readonly turns?: readonly (Omit<FakeAgentScenario, 'turns'> & { when: string })[];
  readonly traceFile?: string;
  readonly calls?: readonly { name: string; arguments: Record<string, unknown> }[];
  readonly answer?: string;
  /** The answer of a call without the MCP bridge (a Brain plan, a text-only turn); default 'text-only still available'. */
  readonly text?: string;
  /** A function body `(prompt, argv, fs) => string` for that answer, when it depends on the request (a Brain plan naming the supplied kinds). */
  readonly textFrom?: string;
  /** A same-turn plan (propose_work): a function body `(prompt, argv, fs) => string` drafting the plan from the Brain prompt the tool result carries.
   * The bridge's tool result is the JSON envelope; the final message is its outcome text's challenge line, a newline and that draft, as one new top-level message (the person's plan card follows). */
  readonly planFrom?: string;
  readonly preamble?: string;
  readonly pluginMismatch?: boolean;
  readonly init?: Record<string, unknown>;
  readonly failedTool?: boolean;
  readonly nativeItem?: boolean | 'collab_tool_call';
  readonly echoToken?: boolean;
  readonly loginCanary?: string;
  readonly proposalBeforeItem?: boolean;
  /** With proposalBeforeItem: instead of closing stdout, write one line past the registry's maxLineBytes while the call waits. */
  readonly overlongLine?: boolean;
  /** Codex: each tool call reaches the bridge before its item.started line (the CLI's two channels are not ordered); the line follows 30 ms later. */
  readonly itemAfterCall?: boolean;
  /** Codex: one native line emitted while the first tool call is pending (B3: Codex's own `error` item arrived mid-call). */
  readonly noticeDuringCall?: Record<string, unknown>;
  readonly hang?: boolean;
  /** How long the agent call waits before its first tool call: a test acts while the worker runs (a sandboxed worker sees no test-made file). */
  readonly delayMs?: number;
  readonly childCpuUsec?: number;
  /** Claude CLI keepalive during a pending call; 'foreign' names an unknown parent. */
  readonly heartbeat?: 'known' | 'foreign';
  readonly thinkingTokens?: boolean;
  /** Claude stream lines emitted right after init. */
  readonly events?: readonly Record<string, unknown>[]; // Claude: `session_id` defaults to the init session; null leaves it out
  /** Claude stream lines emitted after the MCP calls return and before the final result. */
  readonly eventsAfterCalls?: readonly Record<string, unknown>[];
  /** Fields merged into the Claude agent call's final result line (an error result with its provider status). */
  readonly result?: Record<string, unknown>;
}
export async function writeFakeAgentCli(dir: string, family: string, scenario: FakeAgentScenario = {}) {
  const entry = nativeCliAgent(family)!;
  const flags = [...new Set([...entry.agent.args, ...entry.headless.args].filter(arg => arg.startsWith('--'))),
    entry.command.modelFlag, entry.headless.systemPromptFlag, ...(entry.command.capabilities.reasoningEffort?.requiredFlags ?? [])];
  const setup = { entry, scenario, help: flags.join('\n'), init: initLine(), assistant: assistantLine(''), result: resultLine(''), codex: codexAnswer('') };
  const path = join(dir, 'fake-agent');
  await writeFile(path, `#!${process.execPath}
const fs = require('node:fs'), http = require('node:http');
const s = ${JSON.stringify(setup)}, e = s.entry; let x = s.scenario; const argv = process.argv.slice(2), claude = e.agent.transport.kind === 'claude-mcp';
if (argv[0] === '--version') { console.log((claude ? '' : 'codex-cli ') + '9.1.0'); process.exit(0); }
if (argv.includes('--help')) { console.log(s.help); process.exit(0); }
if (argv[0] === '--max-turns') { console.error(e.command.capabilities.maxTurns.hiddenHelpProbe.refusal); process.exit(1); }
if (argv.length === 2 && argv[1] === e.headless.systemPromptFlag) { console.error("option '" + e.headless.systemPromptFlag + " <file>' argument missing"); process.exit(1); }
if (argv.at(-1) === 'login' || argv.slice(0, 2).join(' ') === 'auth login') { console.log('fixture sign-in complete'); process.exit(0); }
if (argv.includes('status')) { if (claude) console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',configDirectory:process.env[e.headless.env.configDir]})); else console.error('Logged in using ChatGPT'); process.exit(0); }
const chunks=[]; process.stdin.on('data', c => chunks.push(c)); process.stdin.on('end', () => main().catch(() => { console.error('fixture-agent-error'); process.exitCode=1; }));
const line = value => new Promise(resolve => { if(s.scenario.traceFile) fs.appendFileSync(s.scenario.traceFile,JSON.stringify(value)+'\\n'); process.stdout.write(JSON.stringify(value)+'\\n', resolve); });
async function main() {
 const prompt=Buffer.concat(chunks).toString('utf8'); const selected=(x.turns??[]).filter(row=>prompt.includes(row.when)).sort((a,b)=>prompt.lastIndexOf(b.when)-prompt.lastIndexOf(a.when))[0]; if(selected) x={...x,...selected};
 const model = argv[argv.indexOf(e.command.modelFlag)+1], agent = claude ? argv.includes('--mcp-config') : argv.some(a => a.startsWith('mcp_servers.'));
 if (!agent) { const text=x.textFrom ? String(new Function('prompt','argv','fs',x.textFrom)(prompt,argv,fs)) : x.text ?? 'text-only still available'; if (claude) { await line({...s.init,...x.init,cwd:process.cwd(),model}); await line({...s.assistant,message:{...s.assistant.message,model,content:[{type:'text',text}]}}); await line({...s.result,result:text,modelUsage:{[model]:{inputTokens:2,outputTokens:9}}}); }
 else for (const value of s.codex) await line(value.item?.type === 'agent_message' ? {...value,item:{...value.item,text}} : value); return; }
 let token, server;
 if (claude) { const file=argv[argv.indexOf('--mcp-config')+1]; server=JSON.parse(fs.readFileSync(file,'utf8')).mcpServers[e.bridge.serverName]; token=server.headers[e.bridge.tokenHeaderName].slice('Bearer '.length);
  try { fs.appendFileSync(file,' '); throw new Error('mcp-config-writable'); } catch(error) { if (error.message==='mcp-config-writable') throw error; }
  if (process.env[e.bridge.tokenEnvName]) throw new Error('claude-token-in-env');
 } else { token=process.env[e.bridge.tokenEnvName]; if (!token || argv.some(a => a.includes(token))) throw new Error('token-channel'); }
 const trace = (event, detail={}) => { if (s.scenario.traceFile) fs.appendFileSync(s.scenario.traceFile,JSON.stringify({event,at:Date.now(),...detail})+'\\n'); };
 const url = 'http://'+e.bridge.sentinelHost+e.bridge.path, proxy=new URL(process.env.HTTP_PROXY); let sessionId, rpcId=0;
 async function rpc(method,params) { const id=++rpcId; trace('rpc-start',{id,method}); return new Promise((resolve,reject) => { const req=http.request({host:proxy.hostname,port:proxy.port,path:url,method:'POST',headers:{host:e.bridge.sentinelHost,'content-type':'application/json',accept:'application/json, text/event-stream',[e.bridge.tokenHeaderName]:'Bearer '+token,...(sessionId?{'mcp-session-id':sessionId}:{})}},res=>{
  sessionId ??= res.headers['mcp-session-id']; let out='';res.on('data',c=>{trace('rpc-data',{id,bytes:c.length});out+=c;});res.on('error',error=>{trace('rpc-error',{id,code:error.code});reject(error);});res.on('end',()=>{trace('rpc-end',{id,status:res.statusCode}); try { const frames=out.split('\\n').filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5))); const result=frames.find(v=>v.id===id) ?? JSON.parse(out); if (res.statusCode!==200 || result.error) reject(new Error('rpc-failed')); else resolve(result.result); } catch {reject(new Error('rpc-invalid'));} }); });req.on('error',error=>{trace('request-error',{id,code:error.code});reject(error);});req.end(JSON.stringify({jsonrpc:'2.0',id,method,params})); }); }
 await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'synthetic-agent',version:'1'}});
 const listed = await rpc('tools/list',{});
 if (!claude && x.proposalBeforeItem) { const call=x.calls[0]; const sent=rpc('tools/call',{name:call.name,arguments:call.arguments,_meta:{callId:'call-early',itemId:'fc-early'}}).catch(()=>{}); await new Promise(r=>setTimeout(r,100)); if (x.overlongLine) { process.stdout.write('x'.repeat(e.headless.limits.maxLineBytes+1)+'\\n'); await sent; return; } process.exit(0); } // the output ends (or a line passes the limit) while the call still waits
 if (claude) { await line({...s.init,...x.init,cwd:process.cwd(),model,tools:listed.tools.map(t=>e.bridge.toolPrefix+t.name),mcp_servers:[{name:e.bridge.serverName,status:'connected'}],...(x.pluginMismatch?{plugins:[{name:'unexpected',path:'fixture',source:'fixture'}]}:{})}); await new Promise(r=>setTimeout(r,100)); }
 else { await line(s.codex[0]); await line(s.codex[1]); if(x.nativeItem) { await line({type:'item.started',item:{id:'native-bad',type:x.nativeItem===true?'command_execution':x.nativeItem,command:'unchanged risky request'}}); await new Promise(r=>setTimeout(r,100)); } }
 for (const event of x.events ?? []) await line(claude ? (({session_id,...rest})=>session_id===null?rest:{session_id,...rest})({session_id:'s-1',uuid:'u-ev',...event}) : event);
 if (claude && x.thinkingTokens) await line({type:'system',subtype:'thinking_tokens',estimated_tokens:40,estimated_tokens_delta:40,session_id:'s-1',uuid:'u-tt'});
 if (x.hang) { if(claude) await line({...s.assistant,message:{...s.assistant.message,model,content:[{type:'text',text:'K16-WAITING '}]}}); else await line({type:'item.completed',item:{id:'waiting',type:'agent_message',text:'K16-WAITING '}}); await new Promise(()=>setInterval(()=>{},1000)); }
 if (x.delayMs) await new Promise(r=>setTimeout(r,x.delayMs));
 if (x.childCpuUsec) {
  const program='const began=process.cpuUsage(); for (;;) { const cpu=process.cpuUsage(began); if (cpu.user+cpu.system>=Number(process.argv[1])) break; }';
  await new Promise((resolve,reject) => require('node:child_process').execFile(process.execPath,['-e',program,String(x.childCpuUsec)],error=>error?reject(error):resolve()));
 }
 if (x.preamble) { if(claude) await line({...s.assistant,message:{...s.assistant.message,model,content:[{type:'text',text:x.preamble}]}}); else await line({type:'item.completed',item:{id:'preamble',type:'agent_message',text:x.preamble}}); }
 let n=0, last;
 for (const call of x.calls ?? []) { const id='use-'+(++n), itemId='item-'+n;
  if (claude) await line({...s.assistant,message:{...s.assistant.message,model,content:[{type:'tool_use',id,name:e.bridge.toolPrefix+call.name,input:call.arguments}]}});
  const started={type:'item.started',item:{id:itemId,type:'mcp_tool_call',server:e.bridge.serverName,tool:call.name,arguments:call.arguments,status:'in_progress',result:null,error:null}};
  if (!claude && !x.itemAfterCall) await line(started);
  if (!claude && x.noticeDuringCall && n === 1) await line(x.noticeDuringCall);
  const pending=rpc('tools/call',{name:call.name,arguments:call.arguments,_meta:claude?{'claudecode/toolUseId':id}:{callId:'call-'+n,itemId:'fc-'+n}});
  if (claude && x.heartbeat) { const parent=x.heartbeat==='known'?id:'use-unknown'; await line({type:'tool_progress',tool_use_id:parent+'-heartbeat-0',tool_name:e.bridge.toolPrefix+call.name,parent_tool_use_id:parent,elapsed_time_seconds:30,heartbeat:true,session_id:'s-1',uuid:'u-hb'}); }
  if (!claude && x.itemAfterCall) { await new Promise(r=>setTimeout(r,30)); await line(started); }
  const result=await pending; last=result;
  if (!claude) await line({type:'item.completed',item:{id:itemId,type:'mcp_tool_call',server:e.bridge.serverName,tool:call.name,arguments:call.arguments,status:x.failedTool && result.isError?'failed':'completed',result,error:null}});
  else await line({type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:id,content:result.content}]},parent_tool_use_id:null,...(x.planFrom?{session_id:'s-1'}:{})}); // a same-turn plan checks every line's session
 }
 for (const event of x.eventsAfterCalls ?? []) await line({...event,session_id:'s-1',uuid:'u-after-calls'});
 if (x.planFrom) { const raw=String((last?.content ?? []).find(c => c.type === 'text')?.text ?? ''), sent=String(JSON.parse(raw).outcome.text), lf=sent.indexOf('\\n'), rest=sent.slice(lf+1);
  const user=JSON.parse(rest.slice(0, rest.indexOf('\\n'))).filter(m => m.role === 'user').at(-1)?.content, prompt=typeof user === 'string' ? user : (user ?? []).map(part => part.text ?? '').join('');
  const plan=sent.slice(0, lf)+'\\n'+String(new Function('prompt','argv','fs',x.planFrom)(prompt,argv,fs));
  if (claude) { await line({...s.assistant,message:{...s.assistant.message,id:'msg-plan',model,content:[{type:'text',text:plan}]}}); await line({...s.result,result:plan,modelUsage:{[model]:{inputTokens:2,outputTokens:9}}}); }
  else { await line({type:'item.completed',item:{id:'plan',type:'agent_message',text:plan}}); await line(s.codex.at(-1)); }
  return; }
 const text=(x.answer ?? 'agent completed')+(x.echoToken?' '+token:'')+(x.loginCanary?' '+x.loginCanary:'');
 if (x.loginCanary) console.error(x.loginCanary); if(x.echoToken) console.error(token);
 if (claude) { const half=Math.floor(text.length/2); await line({...s.assistant,message:{...s.assistant.message,model,content:[{type:'text',text:text.slice(0,half)},{type:'text',text:text.slice(half)}]}}); await line({...s.result,result:text,modelUsage:{[model]:{inputTokens:2,outputTokens:9}},...x.result}); }
 else { await line({type:'item.completed',item:{id:'answer',type:'agent_message',text}}); await line(s.codex.at(-1)); }
}
`, { mode: 0o700 });
  return path;
}
