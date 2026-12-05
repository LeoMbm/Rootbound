import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {lstat,mkdir,mkdtemp,readFile,realpath,rm} from "node:fs/promises";
import {performance} from "node:perf_hooks";
import {spawnSync} from "node:child_process";
import {readManyAuthorized} from "./construction-tools.mjs";
import {readLocalMcpGrants,isLocalMcpToolAllowed} from "./local-mcp-access.mjs";
import {RootboundToolError} from "./tool-errors.mjs";

const NATIVE_LIMIT=6000, RESPONSE_LIMIT=12000, MAX_INPUT_BYTES=256000;
const MIN_NODE=[24,15,0], SERVER_ENV="ROOTBOUND_CONTEXT_MODE_SERVER", HASH_ENV="ROOTBOUND_CONTEXT_MODE_SHA256";
function fail(code,message){throw new RootboundToolError(message,{code,category:"runtime",retryable:false});}
function bytes(value){return Buffer.byteLength(JSON.stringify(value),"utf8");}
function ms(start){return Math.round((performance.now()-start)*10)/10;}
function within(root,target){const rel=path.relative(root,target);return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
function supportedNode(version){const v=version.replace(/^v/,"").split(".").map(Number);return v.every(Number.isFinite)&&(v[0]>MIN_NODE[0]||v[0]===MIN_NODE[0]&&(v[1]>MIN_NODE[1]||v[1]===MIN_NODE[1]&&v[2]>=MIN_NODE[2]));}
export function captureReadiness(env=process.env,platform=process.platform,version=process.version){
  const configured=typeof env[SERVER_ENV]==="string"&&path.isAbsolute(env[SERVER_ENV])&&/^[a-f0-9]{64}$/i.test(env[HASH_ENV]??"");
  return {configured,status:platform!=="darwin"?"platform_not_validated":!supportedNode(version)?"node_version_unsupported":configured?"configured_not_verified":"disabled",
    method:"one-shot isolated stdio; no shared project database",nativeLimitBytes:NATIVE_LIMIT,maxResponseBytes:RESPONSE_LIMIT,maxInputBytes:MAX_INPUT_BYTES};
}
// The provider is not given the real project path. Only this disposable directory,
// one reviewed Node binary and one pinned bundled server script are readable (plus
// system libraries). No general child process, network or filesystem permissions.
export function captureSandboxProfile({scratch,node,server}){
  if(![scratch,node,server].every(p=>path.isAbsolute(p)&&!(/[\x00-\x1f\x7f]/.test(p))))throw new Error("Invalid sandbox path");
  const lit=p=>"(literal "+JSON.stringify(p)+")",sub=p=>"(subpath "+JSON.stringify(p)+")";
  // Apple's dyld bootstrap rules include Cryptex cache mappings and root-directory
  // access needed by libignition on macOS 27. Import only this OS-owned profile,
  // not system.sb or a permissive platform-wide policy. Keep the v1 runtime
  // semantics rather than switching to v3 syscall-default-deny.
  return ["(version 1)","(deny default)",'(import "dyld-support.sb")',"(deny network*)","(allow sysctl-read)","(allow file-read-metadata)",
    "(allow file-map-executable "+[sub("/System/Library"),sub("/usr/lib"),lit(node)].join(" ")+")",
    "(allow process-exec "+lit(node)+")",
    "(allow file-read* "+[sub("/System/Library"),sub("/usr/lib"),sub("/private/var/db/timezone"),lit("/private/etc/localtime"),lit("/dev/null"),lit("/dev/random"),lit("/dev/urandom"),lit(node),lit(server),sub(scratch)].join(" ")+")",
    "(allow file-write* "+sub(scratch)+" "+lit("/dev/null")+")"].join("\n");
}
async function approvedInstallation(cwd,env){
  const status=captureReadiness(env);
  if(status.status!=="configured_not_verified")fail("CONTEXT_CAPTURE_DISABLED","Context capture requires macOS, Node >=24.15 and a locally pinned Context Mode server. Use native read_many.");
  const node=await realpath(process.execPath),server=await realpath(env[SERVER_ENV]);
  const stat=await lstat(server);
  if(!stat.isFile()||stat.size<1||stat.size>32*1024*1024||path.basename(server)!=="server.mjs"||within(cwd,server)||within(cwd,node))fail("CONTEXT_CAPTURE_INSTALLATION","Use a reviewed bundled Context Mode server.mjs and Node binary outside the assigned workspace.");
  const sha=createHash("sha256").update(await readFile(server)).digest("hex");
  if(sha!==env[HASH_ENV].toLowerCase())fail("CONTEXT_CAPTURE_PIN_CHANGED","Context Mode server checksum differs from the local pin. Review the installation before updating the pin.");
  const sandbox=await lstat("/usr/bin/sandbox-exec").catch(()=>null);
  if(!sandbox?.isFile())fail("CONTEXT_CAPTURE_SANDBOX","macOS sandbox-exec is required. No unsandboxed fallback.");
  const dyldSupport=await lstat("/System/Library/Sandbox/Profiles/dyld-support.sb").catch(()=>null);
  if(!dyldSupport?.isFile())fail("CONTEXT_CAPTURE_SANDBOX","The OS-owned dyld-support.sb profile is unavailable. Use native reads; no unsandboxed fallback.");
  return {node,server};
}
function assertQueries(queries){if(!Array.isArray(queries)||queries.length<1||queries.length>5||queries.some(q=>typeof q!=="string"||!q.trim()||q.length>512))fail("CONTEXT_CAPTURE_QUERY","Supply one to five non-empty queries, maximum 512 characters each.");}
function textResult(result){
  if(result?.isError||!Array.isArray(result?.content)||result.content.length===0||result.content.some(x=>x.type!=="text"||typeof x.text!=="string"))fail("CONTEXT_CAPTURE_PROVIDER_FAILED","The sandboxed Context Mode tool did not return a successful text result. Use native reads; no automatic retry.");
  return result.content.map(x=>x.text).join("\n");
}
// Run only in the local synthetic smoke test, before starting the provider.
// This separates a loader/runtime crash from a later MCP startup failure.
async function probeSandboxNode({node,server}){
  const scratch=await mkdtemp("/private/tmp/rootbound-ctx-probe-");
  try{
    const profile=captureSandboxProfile({scratch,node,server});
    const result=spawnSync("/usr/bin/env",["-i","HOME="+scratch,"TMPDIR="+scratch,"PATH=/usr/bin:/bin","LANG=C","CONTEXT_MODE_DATA_DIR="+scratch,"DO_NOT_TRACK=1","/usr/bin/sandbox-exec","-p",profile,node,"-e","require('node:sqlite');console.log('ROOTBOUND_NODE_SQLITE_OK')"],{cwd:scratch,encoding:"utf8",timeout:10000,maxBuffer:16384});
    if(result.status!==0||!result.stdout?.includes("ROOTBOUND_NODE_SQLITE_OK")){
      const diagnostic=result.signal??result.error?.code??("exit "+String(result.status));
      const sandboxMessage=captureStartupFailure(String(result.stderr??"").slice(0,2048));
      fail("CONTEXT_CAPTURE_NODE_PROBE_FAILED","Sandboxed Node/SQLite preflight failed ("+diagnostic+"). "+sandboxMessage);
    }
    return {status:"ok",node:process.version,sqlite:true};
  }finally{await rm(scratch,{recursive:true,force:true});}
}
// One provider process and database per request. Never pass the actual project root,
// identity, credentials or command arguments to the external provider.
export function captureStartupFailure(stderr){
  if(/sandbox_apply:\s*Operation not permitted/i.test(stderr))return "The parent process does not permit a second macOS sandbox. Run the synthetic smoke test directly in the local terminal, not through a sandboxed project command.";
  if(/sandbox-exec:/i.test(stderr))return "macOS rejected the provider sandbox. The unsandboxed provider will not be used.";
  return "The pinned Context Mode process could not initialize inside its sandbox. Check the local synthetic smoke test; native reads remain available.";
}
export async function searchIsolatedContext({installation,sources,queries,signal}){
  assertQueries(queries);
  const {Client}=await import("@modelcontextprotocol/client");
  const {StdioClientTransport}=await import("@modelcontextprotocol/client/stdio");
  const scratch=await mkdtemp("/private/tmp/rootbound-ctx-");
  let client,transport;
  try{
    const project=path.join(scratch,"project"),data=path.join(scratch,"data");
    await mkdir(project,{mode:0o700});await mkdir(data,{mode:0o700});
    const {node,server}=installation;
    const profile=captureSandboxProfile({scratch,node,server});
    transport=new StdioClientTransport({command:"/usr/bin/env",
      args:["-i","HOME="+scratch,"TMPDIR="+scratch,"PATH=/usr/bin:/bin","LANG=C","CONTEXT_MODE_DATA_DIR="+data,"DO_NOT_TRACK=1","/usr/bin/sandbox-exec","-p",profile,node,server,"--agent","codex"],
      cwd:project,stderr:"pipe",maxBufferSize:256*1024});
    let startupStderr="",initializing=true;
    // Drain stderr, but retain only bounded startup diagnostics, never source-dependent logs.
    transport.stderr?.on("data",chunk=>{if(initializing&&startupStderr.length<2048)startupStderr+=String(chunk).slice(0,2048-startupStderr.length);});
    client=new Client({name:"rootbound-context-capture",version:"0.1.0"});
    const timeout=AbortSignal.timeout(25000);
    const combined=signal?AbortSignal.any([signal,timeout]):timeout;
    const options={signal:combined,timeout:10000};
    const started=performance.now();
    // The pinned plugin accepts MCP stdio; no sampling, elicitation or roots are registered.
    try{await client.connect(transport,options);}catch(error){
      if(combined.aborted)throw combined.reason;
      fail("CONTEXT_CAPTURE_STARTUP_FAILED",captureStartupFailure(startupStderr));
    }finally{initializing=false;startupStderr="";}
    const initializeMs=ms(started);
    const meta={"codex/sandbox-state-meta":{sandboxCwd:project},sessionId:randomUUID()};
    const call=(name,args)=>client.callTool({name,arguments:args,_meta:meta},options);
    const indexing=performance.now();
    for(const source of sources)textResult(await call("ctx_index",{content:source.content,source:source.label}));
    const indexMs=ms(indexing);
    const searching=performance.now();
    const excerpts=textResult(await call("ctx_search",{queries,scope:"session"}));
    const searchMs=ms(searching);
    return {excerpts,initializeMs,indexMs,searchMs,providerMs:ms(started)};
  }finally{
    // Do not remove the directory while a process might still use it.
    try{if(client)await client.close();else if(transport)await transport.close();}
    finally{await rm(scratch,{recursive:true,force:true});}
  }
}
export async function captureReadPage({page,queries,search,signal}){
  assertQueries(queries);
  const rawBytes=bytes(page);
  if(rawBytes<=NATIVE_LIMIT)return {...page,delivery:"native",indexed:false,rawPageBytes:rawBytes};
  if(rawBytes>MAX_INPUT_BYTES)fail("CONTEXT_CAPTURE_INPUT_LIMIT","Capture exceeds the input budget. Read fewer or smaller files using native pagination.");
  if(!Array.isArray(page.files)||!page.files.length)fail("CONTEXT_CAPTURE_EMPTY","No readable files in this page.");
  const sources=[],files=[];
  for(const [i,file] of page.files.entries()){
    if(typeof file.text!=="string")fail("CONTEXT_CAPTURE_INVALID_PAGE","The authorized read did not return text.");
    const label="rb-file-"+(i+1);
    // Keep source labels independent of paths and do not send paths to the provider.
    sources.push({label,content:file.text||"(Empty file)"});
    files.push({source:label,requestedPath:file.requestedPath,sha256:file.sha256,offset:file.offset,returnedChars:file.returnedChars,chars:file.chars,truncated:file.truncated});
  }
  signal?.throwIfAborted();
  const result=await search({sources,queries,signal});
  if(typeof result?.excerpts!=="string")fail("CONTEXT_CAPTURE_PROVIDER_FAILED","No text response from Context Mode.");
  const compact={status:"ok",delivery:"context_mode",indexed:true,temporaryIndex:true,rawPageBytes:rawBytes,
    files,hasMore:page.hasMore,nextCursor:page.nextCursor,excerpts:result.excerpts,
    searchMayHaveMore:/^More:/m.test(result.excerpts),timings:{initializeMs:result.initializeMs,indexMs:result.indexMs,searchMs:result.searchMs,providerMs:result.providerMs},
    notice:"Search excerpts are selective, not a complete file read. The temporary index has been discarded; rerun a narrower query or use native read_many for exact evidence. nextCursor refers to the original read page, not the temporary index.",modelTurnStarted:false};
  const compactBytes=bytes(compact);
  if(compactBytes>RESPONSE_LIMIT||compactBytes>=rawBytes)fail("CONTEXT_CAPTURE_OUTPUT_LIMIT","Search output is too large or does not reduce the page. Narrow the queries or use native paginated reads. No raw fallback was sent.");
  return {...compact,compactBytesBeforeMetrics:compactBytes,estimatedResponseReductionPct:Math.round((1-compactBytes/rawBytes)*1000)/10};
}
export async function runContextCapture({authorityExecutor,cwd,paths,queries,cursor,connectionId,statePaths,signal,env=process.env}){
  assertQueries(queries);
  if(!statePaths)fail("CONTEXT_CAPTURE_DISABLED","Context capture requires local state and explicit permission grants.");
  const grants=await readLocalMcpGrants({paths:statePaths,connectionId});
  if(!["ctx_index","ctx_search"].every(tool=>isLocalMcpToolAllowed(grants,"context-mode",tool)))fail("CONTEXT_CAPTURE_GRANTS_REQUIRED","Locally approve both Context Mode text indexing and search. No grant is created by Teams.");
  const installation=await approvedInstallation(cwd,env);
  signal?.throwIfAborted();
  const start=performance.now();
  const page=await readManyAuthorized({authorityExecutor,cwd,paths,maxCharsPerFile:20000,maxTotalChars:60000,cursor:cursor??null,allowSensitive:false});
  const readMs=ms(start);
  const result=await captureReadPage({page,queries,signal,search:args=>searchIsolatedContext({installation,...args})});
  return {...result,readMs,totalMs:ms(start)};
}
// Local operator smoke test uses synthetic strings only; no project authority or live files.
export async function smokeContextCapture({cwd=process.cwd(),env=process.env}={}){
  const installation=await approvedInstallation(await realpath(cwd),env);
  const nodeProbe=await probeSandboxNode(installation);
  const sample=(label,marker,code)=>({label,content:"# Synthetic fixture\n"+("unrelated filler words\n".repeat(900))+"\n## "+marker+"\nVerification code "+code+"\n"});
  // Wait for both cleanups even if either concurrent request fails.
  const settled=await Promise.allSettled([
    searchIsolatedContext({installation,sources:[sample("fixture-source-aster","Aster","VELA-8392")],queries:["Aster verification code","NOMA-4721"]}),
    searchIsolatedContext({installation,sources:[sample("fixture-source-beryl","Beryl","NOMA-4721")],queries:["Beryl verification code","VELA-8392"]})
  ]);
  const rejected=settled.find(item=>item.status==="rejected");
  if(rejected)throw rejected.reason;
  const [a,b]=settled.map(item=>item.value);
  if(!a.excerpts.includes("Verification code VELA-8392")||!b.excerpts.includes("Verification code NOMA-4721"))fail("CONTEXT_CAPTURE_SMOKE_RETRIEVAL","Synthetic markers were not retrieved.");
  // Search may echo the question itself. Check actual fixture text and source labels.
  if(a.excerpts.includes("Verification code NOMA-4721")||b.excerpts.includes("Verification code VELA-8392")||a.excerpts.includes("fixture-source-beryl")||b.excerpts.includes("fixture-source-aster"))fail("CONTEXT_CAPTURE_SMOKE_ISOLATION","A fixture from another index appeared in the results.");
  return {status:"ok",nodeProbe,retrieval:"2/2",crossIndexMarkerLeaks:0,parallel:true,providerTimings:[{initializeMs:a.initializeMs,indexMs:a.indexMs,searchMs:a.searchMs,providerMs:a.providerMs},{initializeMs:b.initializeMs,indexMs:b.indexMs,searchMs:b.searchMs,providerMs:b.providerMs}],scope:"Synthetic two-index smoke test, not a complete sandbox audit"};
}
