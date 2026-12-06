import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {lstat,mkdir,mkdtemp,readFile,realpath,rm} from "node:fs/promises";
import {performance} from "node:perf_hooks";
import {spawnSync} from "node:child_process";
import {readBalancedAuthorized} from "./construction-tools.mjs";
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
    method:"one-shot isolated stdio; no shared project database",captureRevision:"balanced-v2",nativeLimitBytes:NATIVE_LIMIT,maxResponseBytes:RESPONSE_LIMIT,maxInputBytes:MAX_INPUT_BYTES};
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
export async function searchIsolatedContext({installation,sources,queries,queryPlan=null,signal}){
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
    // Separate local calls give each question its own provider search budget.
    // Use the provider's source filter when the caller named an unambiguous file.
    // No extra remote MCP calls, and no new ranking/index engine.
    let excerpts,queryResults;
    if(queryPlan){
      queryResults=[];
      for(const plan of queryPlan){
        combined.throwIfAborted();
        if(plan.status==="source_not_in_page"){
          queryResults.push({...plan,text:"",status:"source_not_in_page"});continue;
        }
        const reply=await call("ctx_search",{queries:[plan.searchQuery],scope:"session",...(plan.source?{source:plan.source}:{})});
        if(reply?.isError){
          // Do not expose arbitrary provider error text. Other successful queries
          // can still be returned; cancellation/connection errors fail closed.
          queryResults.push({...plan,text:"",status:"provider_error"});continue;
        }
        const text=textResult(reply);
        queryResults.push({...plan,text,status:"returned",providerHasMore:/^More:/m.test(text)});
      }
      if(queryResults.every(x=>x.status==="provider_error"))fail("CONTEXT_CAPTURE_PROVIDER_FAILED","All Context Mode searches failed.");
    }else{
      // Keep the original synthetic isolation smoke path.
      excerpts=textResult(await call("ctx_search",{queries,scope:"session"}));
    }
    const searchMs=ms(searching);
    return {excerpts,queryResults,initializeMs,indexMs,searchMs,providerMs:ms(started)};
  }finally{
    // Do not remove the directory while a process might still use it.
    try{if(client)await client.close();else if(transport)await transport.close();}
    finally{await rm(scratch,{recursive:true,force:true});}
  }
}
// Exact basename/stem routing only. Ambiguous names keep the provider's global
// search. Do not equate array position with user intent.
export function planCaptureQueries(queries,files){
  return queries.map((query,index)=>{
    const matches=[];
    for(const file of files){
      const basename=path.basename(file.requestedPath),stem=basename.replace(/\.[^.]+$/,"");
      const names=[basename,stem,stem.replace(/\.(test|spec)$/i,"")].filter((v,i,a)=>v.length>=3&&a.indexOf(v)===i);
      for(const name of names){
        const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        const match=new RegExp("(^|[^\\p{L}\\p{N}_])("+escaped+")(?=$|[^\\p{L}\\p{N}_])","iu").exec(query);
        if(match){matches.push({file,start:match.index+match[1].length,length:match[2].length});break;}
      }
    }
    if(matches.length!==1)return {queryIndex:index,searchQuery:query,source:null,status:"planned"};
    const {file,start,length}=matches[0];
    const searchQuery=(query.slice(0,start)+" "+query.slice(start+length)).trim().replace(/\s+/g," ")||query;
    return {queryIndex:index,searchQuery,source:file.source,status:file.returnedChars===0?"source_not_in_page":"planned"};
  });
}
function clipText(text,limit){
  // Budget UTF-8 bytes of the JSON-encoded text, including escaped characters.
  // Never split a surrogate pair. Prefer a complete line if one fits nearby.
  if(bytes(text)<=limit)return {text,clipped:false};
  let lo=0,hi=text.length;
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(bytes(text.slice(0,mid))<=limit)lo=mid;else hi=mid-1;}
  if(lo>0&&/[\uD800-\uDBFF]/.test(text[lo-1]))lo--;
  const nl=text.lastIndexOf("\n",lo-1);
  if(nl>=0&&nl>lo*.65)lo=nl;
  return {text:text.slice(0,lo),clipped:true};
}
function stripProviderControls(text){
  // ctx_search emits a header and a More instruction. The temporary index will
  // be discarded, so do not pass its unusable continuation command to the model.
  return text.replace(/^Query "[^\n]*":\n/,"").replace(/\nMore: ctx_search\([^\n]*\)(?=\n|$)/g,"").trim();
}
function compactQueryResults(results,queries,files,rawBytes,page,timings){
  const cap=Math.min(RESPONSE_LIMIT-400,rawBytes-1);
  const rows=results.map(row=>({queryIndex:row.queryIndex,source:row.source??null,status:row.status,providerHasMore:row.providerHasMore===true,outputClipped:false,returnedBytes:0,body:stripProviderControls(row.text??"")}));
  const manifest={status:"ok",delivery:"context_mode",indexed:true,temporaryIndex:true,rawPageBytes:rawBytes,files,hasMore:page.hasMore,nextCursor:page.nextCursor,pagination:page.pagination??"native",excerpts:"",
    queryCoverage:rows.map(({body,...row})=>row),outputPartial:false,searchMayHaveMore:rows.some(r=>r.providerHasMore),timings,
    notice:"Selective excerpts only; verify exact evidence with read_many. The temporary index is destroyed. nextCursor continues each unfinished source with context_read; completed sources are not re-indexed. A returned excerpt is not proof that the question was answered.",modelTurnStarted:false};
  // Keep the complete manifest even if the answer is oversized. Fairly allocate
  // remaining bytes to each question, redistribute unused quota from short ones.
  const room=cap-bytes(manifest)-200;
  if(room<0)fail("CONTEXT_CAPTURE_OUTPUT_LIMIT","Context metadata exceeds the output budget. Use shorter paths or fewer files.");
  const needs=rows.map(r=>r.body?bytes(r.body)+55:0);
  let budgets=needs.map(()=>0),left=room,active=needs.map((n,i)=>n?i:-1).filter(i=>i>=0);
  while(left>0&&active.length){
    const share=Math.max(1,Math.floor(left/active.length));
    for(const i of active){const n=Math.min(left,share,needs[i]-budgets[i]);budgets[i]+=n;left-=n;if(!left)break;}
    active=active.filter(i=>budgets[i]<needs[i]);
  }
  const render=()=>{
    const blocks=[];
    for(const [i,row] of rows.entries()){
      const header="Query "+(row.queryIndex+1)+":\n";
      const clipped=clipText(row.body,Math.max(2,budgets[i]-bytes(header)-12));
      const body=budgets[i]>bytes(header)+12?clipped.text:"";
      manifest.queryCoverage[i]={queryIndex:row.queryIndex,source:row.source,status:row.status,providerHasMore:row.providerHasMore,outputClipped:body!==row.body,returnedBytes:Buffer.byteLength(body,"utf8")};
      if(body)blocks.push(header+body);
    }
    manifest.excerpts=blocks.join("\n\n");
    manifest.outputPartial=manifest.queryCoverage.some(r=>r.outputClipped||r.status!=="returned");
  };
  render();
  // Recheck actual serialized bytes including all escaping and coverage metrics.
  // The conservative reserve normally suffices. Reduce quotas, never drop the
  // source manifest, never fall back to a huge raw response.
  while(bytes(manifest)>cap&&budgets.some(n=>n>0)){
    budgets=budgets.map(n=>Math.max(0,Math.floor(n*.85)-16));render();
  }
  if(bytes(manifest)>cap)fail("CONTEXT_CAPTURE_OUTPUT_LIMIT","Context metadata exceeds the output budget. Use fewer files.");
  return manifest;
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
    // Retain every requested file in the manifest, even when its cursor is at EOF.
    if(file.returnedChars>0)sources.push({label,content:file.text});
    files.push({source:label,requestedPath:file.requestedPath,sha256:file.sha256,offset:file.offset,returnedChars:file.returnedChars,chars:file.chars,truncated:file.truncated});
  }
  const queryPlan=planCaptureQueries(queries,files);
  signal?.throwIfAborted();
  const result=await search({sources,queries,queryPlan,signal});
  if(!Array.isArray(result?.queryResults)||result.queryResults.length!==queries.length||result.queryResults.some((row,i)=>row.queryIndex!==i||typeof row.text!=="string"))fail("CONTEXT_CAPTURE_PROVIDER_FAILED","No complete per-query response envelope from Context Mode.");
  const compact=compactQueryResults(result.queryResults,queries,files,rawBytes,page,{initializeMs:result.initializeMs,indexMs:result.indexMs,searchMs:result.searchMs,providerMs:result.providerMs});
  const compactBytes=bytes(compact);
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
  const page=await readBalancedAuthorized({authorityExecutor,cwd,paths,maxCharsPerFile:20000,maxTotalChars:60000,cursor:cursor??null,signal});
  const readMs=ms(start);
  const result=await captureReadPage({page,queries,signal,search:args=>searchIsolatedContext({installation,...args})});
  const output={...result,readMs,totalMs:ms(start)};
  if(bytes(output)>RESPONSE_LIMIT)fail("CONTEXT_CAPTURE_OUTPUT_LIMIT","Context metadata exceeds the final response budget.");
  return output;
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
  // Exercise the new production compaction path with five distinct sources,
  // identical query terms, file-name scoping and a strictly bounded response.
  const markers=["ASTER-1031","BERYL-2042","CEDAR-3053","DELTA-4064","EMBER-5075"];
  const files=markers.map((code,i)=>{
    const text="# Verification\nVerification code "+code+"\n\n## Unrelated material\n"+"Fictional archival material. ".repeat(250);
    return {requestedPath:"Fixture"+i+".test.tsx",text,chars:text.length,returnedChars:text.length,offset:0,truncated:false,sha256:createHash("sha256").update(text).digest("hex")};
  });
  const balanced=await captureReadPage({page:{files,hasMore:false,nextCursor:null,pagination:"balanced-v2"},
    queries:files.map((_,i)=>"Fixture"+i+" verification code"),
    search:args=>searchIsolatedContext({installation,...args})});
  const sections=balanced.excerpts.split(/(?:^|\n\n)Query \d+:\n/).slice(1);
  if(sections.length!==5||balanced.queryCoverage.some((row,i)=>row.source!=="rb-file-"+(i+1)||row.status!=="returned")||
      sections.some((body,i)=>!body.includes(markers[i])||markers.some((marker,j)=>i!==j&&body.includes(marker)))||
      bytes(balanced)>RESPONSE_LIMIT)fail("CONTEXT_CAPTURE_SMOKE_BALANCED","Five-source scoped retrieval or response budget failed.");
  const balancedCapture={retrieval:"5/5",sources:balanced.files.length,rawPageBytes:balanced.rawPageBytes,compactBytesBeforeMetrics:balanced.compactBytesBeforeMetrics,estimatedResponseReductionPct:balanced.estimatedResponseReductionPct,outputPartial:balanced.outputPartial,timings:balanced.timings};
  return {status:"ok",nodeProbe,retrieval:"2/2",balancedCapture,crossIndexMarkerLeaks:0,parallel:true,providerTimings:[{initializeMs:a.initializeMs,indexMs:a.indexMs,searchMs:a.searchMs,providerMs:a.providerMs},{initializeMs:b.initializeMs,indexMs:b.indexMs,searchMs:b.searchMs,providerMs:b.providerMs}],scope:"Synthetic two-index isolation and five-source retrieval smoke test, not a complete sandbox audit"};
}
