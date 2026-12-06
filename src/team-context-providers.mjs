import path from "node:path";
import {lstat,realpath} from "node:fs/promises";
import {performance} from "node:perf_hooks";
import {isSensitivePath} from "./secret-boundaries.mjs";

const config=Object.freeze({
  rtk:{env:"ROOTBOUND_RTK_BIN",operations:["status","diff_stat","log"],upstream:"https://github.com/rtk-ai/rtk",edition:"OSS"},
  codegraph:{env:"ROOTBOUND_CODEGRAPH_BIN",operations:["status","symbol","context","impact","callers"],upstream:"https://github.com/colbymchenry/codegraph"}
});
const rtkCommands=Object.freeze({
  status:["git","status","--short"],
  diff_stat:["git","diff","--stat"],
  log:["git","log","-n","10","--oneline"]
});
const MAX_RESPONSE_BYTES=12000;
export const providerRouting=Object.freeze({
  default:"native_rootbound",
  revision:"typed-intent-v1",
  choose:"Choose the operation, not a second language model. For exact source use native read_many/search_batch; for named symbol candidates or relationships use provider_call with provider auto and operation symbol/context/callers/impact; for several large sources use context_read; for explicitly lossy Git summaries use provider rtk. Do not query every engine. Never infer authorization from a route.",
  smallGit:"Use raw Git for short status, diff-stat and log results. RTK is an explicit lossy option, not an automatic wrapper.",
  exactEvidence:"Use existing repo_search/read_many and exact source for evidence. Do not rely on graph edges or compressed output as proof.",
  graph:"For structural questions on a read-only task, use the configured CodeGraph adapter. Rootbound requires strict status at the exact root before every query. A graph may change after that check; verify exact source, never treat absence of an edge as independence.",
  symbols:"CodeGraph symbol finds candidate definitions and line ranges, not complete bodies. Verify exact source using native reads. Serena passed a local synthetic smoke but is not enabled remotely; its persistent LSP confinement remains unvalidated.",
  largeReads:"Use opt-in context_read for bounded, selective large-file pages; use native read_many for full, exact evidence.",
  fallback:"If a provider is disabled, stale, unavailable or oversized, narrow the request or use native tools. Do not retry with elevated authority or automatically switch to another provider.",
  profiles:"Ponytail and Caveman are existing optional skills; apply only when the user requests them, never at the expense of correctness. Serena is local-only until runtime confinement is validated."
});
function fail(message,code="CONTEXT_PROVIDER_INVALID"){const e=new Error(message);e.code=code;throw e;}
function inside(root,target){const rel=path.relative(root,target);return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
function validateQuery(value){
  if(typeof value!=="string"||!value.trim()||value.length>240||value.trim().startsWith("-")||/[\x00-\x1f\x7f]/.test(value))fail("Provide a bounded symbol or task query, not CLI options");
  return value.trim();
}
export function providerCatalogue(env=process.env,platform=process.platform){
  return {
    revision:"context-providers-1",routing:providerRouting,
    providers:Object.entries(config).map(([id,c])=>({id,operations:[...c.operations],upstream:c.upstream,configured:platform==="darwin"&&typeof env[c.env]==="string"&&path.isAbsolute(env[c.env]),status:platform!=="darwin"?"platform_not_validated":typeof env[c.env]==="string"&&path.isAbsolute(env[c.env])?"configured_not_verified":env[c.env]?"invalid_configuration":"disabled"})),
    candidates:[
      {id:"context-mode",status:"isolated_capture_available_check_readiness",upstream:"https://github.com/mksglu/context-mode"},
      {id:"serena",status:"local_smoke_passed_remote_disabled",upstream:"https://github.com/oraios/serena"},
      {id:"code-review-graph",status:"benchmark_and_isolation_required",upstream:"https://github.com/tirth8205/code-review-graph"},
      {id:"ponytail",status:"optional_operator_skill",upstream:"https://github.com/DietrichGebert/ponytail"},
      {id:"caveman",status:"optional_operator_skill",upstream:"https://github.com/JuliusBrussee/caveman"}
    ],
    scope:"Experimental opt-in CLI adapters; no auto install, no external MCP delegation, no model turns. Configuration does not prove availability."
  };
}
export function resolveContextProvider(provider,operation){
  if(provider==="auto"){
    if(["symbol","context","impact","callers"].includes(operation))return "codegraph";
    fail("Automatic routing is only available for structural discovery. Use native Git or explicitly select RTK for a lossy summary.");
  }
  if(!Object.hasOwn(config,provider))fail("Unknown context provider");
  return provider;
}
export function providerArguments(provider,operation,query,cwd){
  provider=resolveContextProvider(provider,operation);
  if(provider==="rtk"){
    if(!Object.hasOwn(rtkCommands,operation)||query!==undefined)fail("Unsupported RTK operation");
    return [...rtkCommands[operation]];
  }
  if(provider!=="codegraph")fail("Unknown context provider");
  if(operation==="status"){if(query!==undefined)fail("CodeGraph status does not accept a query");return ["status",cwd,"--json","--strict"];}
  const value=validateQuery(query);
  if(operation==="symbol")return ["query",value,"--path",cwd,"--limit","8","--json"];
  if(operation==="context")return ["context",value,"--path",cwd,"--format","json","--max-nodes","8","--no-code"];
  if(operation==="impact")return ["impact",value,"--path",cwd,"--depth","2","--json"];
  if(operation==="callers")return ["callers",value,"--path",cwd,"--limit","10","--json"];
  fail("Unsupported CodeGraph operation");
}
export async function runContextProvider({provider,operation,query,cwd,mode,authorityExecutor,env=process.env,platform=process.platform,fs={lstat,realpath}}){
  provider=resolveContextProvider(provider,operation);
  if(platform!=="darwin")fail("Context provider adapter is experimental on macOS only","CONTEXT_PROVIDER_PLATFORM");
  const args=providerArguments(provider,operation,query,cwd);
  const configured=env[config[provider].env];
  if(!configured||!path.isAbsolute(configured))fail("Provider disabled; the local operator must configure an absolute executable path","CONTEXT_PROVIDER_DISABLED");
  const bin=await fs.realpath(configured);
  const binary=await fs.lstat(bin);
  if(!binary.isFile()||!(binary.mode&0o111)||inside(cwd,bin))fail("Provider executable must be an executable file outside the assigned workspace","CONTEXT_PROVIDER_BINARY");
  if(provider==="codegraph"){
    if(mode!=="readonly")fail("CodeGraph is restricted to read-only tasks until independent workspace indexing is validated","CONTEXT_PROVIDER_WORKSPACE");
    const indexDir=path.join(cwd,".codegraph"),db=path.join(indexDir,"codegraph.db");
    const directory=await fs.lstat(indexDir).catch(()=>null),file=await fs.lstat(db).catch(()=>null);
    if(!directory?.isDirectory()||directory.isSymbolicLink()||!file?.isFile()||file.isSymbolicLink()||await fs.realpath(indexDir)!==indexDir||await fs.realpath(db)!==db)fail("A locally prepared, non-symlink CodeGraph index must exist at the exact workspace root","CONTEXT_PROVIDER_INDEX_REQUIRED");
  }
  const prefix=provider==="codegraph"
    ?["/usr/bin/env","CODEGRAPH_TELEMETRY=0","CODEGRAPH_NO_DOWNLOAD=1","DO_NOT_TRACK=1","GIT_OPTIONAL_LOCKS=0",bin]
    :["/usr/bin/env","RTK_TELEMETRY_DISABLED=1","CODEGRAPH_TELEMETRY=0","GIT_OPTIONAL_LOCKS=0",bin];
  const started=performance.now();
  // Only the existing Rootbound read-only authority lane executes third-party
  // binaries. A strict freshness check is mandatory before a graph query.
  // Never run init, sync, install or any mutating command remotely.
  const execute=argv=>authorityExecutor.exec({command:[...prefix,...argv],cwd,access:"readOnly",timeoutMs:20000});
  const resultEnvelope=(result,phase)=>{
    const stdout=String(result.stdout??""),stderr=String(result.stderr??"");
    const bytes=Buffer.byteLength(stdout)+Buffer.byteLength(stderr);
    if(result.stdoutTruncated||result.stderrTruncated||bytes>MAX_RESPONSE_BYTES)return {status:"failed",provider,operation,phase,exitCode:result.exitCode,outputBytes:bytes,outputLimitBytes:MAX_RESPONSE_BYTES,outputOmitted:true,error:"Provider output exceeded the delivery budget. Narrow the query or use the existing paginated/raw Rootbound tools.",modelTurnStarted:false};
    if(result.exitCode!==0)return {status:"failed",provider,operation,phase,exitCode:result.exitCode,stderr,outputBytes:bytes,error:phase==="freshness"?"CodeGraph strict readiness failed. Locally inspect or refresh the exact-root index; no remote query was run.":"Provider failed under the read-only authority. No automatic retry or privilege escalation.",modelTurnStarted:false};
    return {stdout,stderr,bytes};
  };
  let freshnessMs=null;
  if(provider==="codegraph"){
    const checkStart=performance.now();
    const status=resultEnvelope(await execute(providerArguments("codegraph","status",undefined,cwd)),"freshness");
    freshnessMs=Math.round(performance.now()-checkStart);
    if(status.status==="failed")return {...status,freshnessMs};
    try{
      const payload=JSON.parse(status.stdout);
      if(!payload||Array.isArray(payload)||typeof payload!=="object"||Object.keys(payload).length===0)throw new Error("empty status");
    }catch{
      return {status:"failed",provider,operation,phase:"freshness",error:"CodeGraph strict status did not return a JSON status object. Check the installed CLI version.",freshnessMs,modelTurnStarted:false};
    }
    if(operation==="status")return {status:"ok",provider,operation,exitCode:0,stdout:status.stdout,stderr:status.stderr,outputBytes:status.bytes,durationMs:Math.round(performance.now()-started),freshnessMs,lossy:false,indexFreshness:"strict_status_passed_at_check",modelTurnStarted:false};
  }
  const result=resultEnvelope(await execute(args),"query");
  if(result.status==="failed")return {...result,...(freshnessMs===null?{}:{freshnessMs})};
  if(provider==="codegraph"){
    let parsed;
    try{parsed=JSON.parse(result.stdout);if(!parsed||typeof parsed!=="object")throw new Error("invalid graph output");}
    catch{return {status:"failed",provider,operation,phase:"query",error:"CodeGraph did not return structured JSON. Check CLI compatibility; no raw fallback.",freshnessMs,modelTurnStarted:false};}
    // Check named source-path fields in the documented graph result shape.
    // Reject the whole response rather than leaking a sensitive/foreign path
    // through a node, edge or file metadata. This is not a content scanner.
    const paths=new Set();let drift=false;
    const walk=x=>{
      if(!x||typeof x!=="object")return;
      if(Array.isArray(x)){x.forEach(walk);return;}
      for(const [key,value] of Object.entries(x)){
        if(key==="changedOnDisk"&&Array.isArray(value)&&value.length)drift=true;
        if(["filePath","file_path","relative_path","relativePath"].includes(key)&&typeof value==="string"&&value)paths.add(value);
        walk(value);
      }
    };
    walk(parsed);
    if(drift)return {status:"failed",provider,operation,phase:"query",error:"CodeGraph reported source drift after strict readiness. Refresh the index locally, or use native reads.",freshnessMs,modelTurnStarted:false};
    for(const value of paths){
      const target=path.resolve(cwd,value),relative=path.relative(cwd,target);
      let canonical;
      try{canonical=await fs.realpath(target);}catch{}
      if(!canonical||!inside(cwd,target)||!inside(cwd,canonical)||relative.split(path.sep).some(isSensitivePath)||path.relative(cwd,canonical).split(path.sep).some(isSensitivePath)){
        return {status:"failed",provider,operation,phase:"query",error:"Graph contains an unavailable, sensitive or out-of-workspace source path. Use authorized native reads.",freshnessMs,modelTurnStarted:false};
      }
    }
    if(operation==="symbol"){
      if(!Array.isArray(parsed))return {status:"failed",provider,operation,phase:"query",error:"Unexpected CodeGraph symbol result shape.",freshnessMs,modelTurnStarted:false};
      // Deliver candidate metadata only. Never return indexed source bodies or
      // docstrings from symbol lookup. FTS may return non-exact matches.
      const candidates=parsed.slice(0,8).map(hit=>hit?.node??hit).filter(n=>n&&typeof n.name==="string"&&typeof n.filePath==="string").map(n=>({name:n.name,kind:n.kind??null,filePath:n.filePath,startLine:Number.isInteger(n.startLine)?n.startLine:null,endLine:Number.isInteger(n.endLine)?n.endLine:null}));
      return {status:"ok",provider,operation,exitCode:0,candidates,outputBytes:Buffer.byteLength(JSON.stringify(candidates)),durationMs:Math.round(performance.now()-started),freshnessMs,lossy:false,indexFreshness:"strict_status_passed_before_query",evidence:"Candidate locations only; verify exact source with native reads. Missing candidates do not prove absence.",modelTurnStarted:false};
    }
  }
  return {status:"ok",provider,operation,exitCode:0,stdout:result.stdout,stderr:result.stderr,outputBytes:result.bytes,durationMs:Math.round(performance.now()-started),lossy:provider==="rtk",indexFreshness:provider==="codegraph"?"strict_status_passed_before_query":null,...(freshnessMs===null?{}:{freshnessMs}),modelTurnStarted:false};

}
