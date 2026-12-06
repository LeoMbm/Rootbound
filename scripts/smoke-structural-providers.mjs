// LOCAL OPERATOR ONLY. This is a synthetic compatibility benchmark, NOT a
// sandbox or a remote MCP endpoint. Explicitly installed, trusted providers run
// as the local user and Serena may prepare language-server dependencies.
// No real repository or credentials are passed. No provider is installed here.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,writeFile,readFile,realpath,lstat,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {providerArguments} from "../src/team-context-providers.mjs";

const fixture={
  "package.json":JSON.stringify({name:"rootbound-structural-fixture",private:true,type:"module"},null,2)+"\n",
  "tsconfig.json":JSON.stringify({compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",strict:true,noEmit:true},include:["src/**/*.ts"]},null,2)+"\n",
  "src/amount.ts":"export function normalizeAmount(amount: number): number {\n  return Math.max(0, Math.round(amount * 100));\n}\n",
  "src/invoice.ts":"import { normalizeAmount } from './amount';\nexport function createInvoice(amount: number) {\n  return { cents: normalizeAmount(amount) };\n}\n",
  "src/preview.ts":"import { normalizeAmount } from './amount';\nexport function previewInvoice(amount: number) {\n  return normalizeAmount(amount) / 100;\n}\n",
  "src/unrelated.ts":"// normalizeAmount is mentioned here but never referenced as code.\nexport function unrelatedAmount(amount: number) {\n  return amount + 42;\n}\n"
};
const ms=start=>Math.round((performance.now()-start)*10)/10;
const bytes=value=>Buffer.byteLength(typeof value==="string"?value:JSON.stringify(value),"utf8");
const digest=value=>createHash("sha256").update(value).digest("hex");
function assert(ok,message){if(!ok)throw new Error(message);}
function inside(root,target){const rel=path.relative(root,target);return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
async function resolveBinary(value,root){
  assert(typeof value==="string"&&path.isAbsolute(value),"Configure an absolute installed provider executable path.");
  const binary=await realpath(value),st=await lstat(binary);
  assert(st.isFile()&&(st.mode&0o111)&&!inside(root,binary),"Provider must be an executable outside the fixture.");
  return binary;
}
function parseJson(text){
  try{const out=JSON.parse(text);assert(out&&typeof out==="object","Expected JSON object or array");return out;}
  catch{throw new Error("Provider did not return structured JSON");}
}
function rows(value){
  const found=[];
  function walk(x){
    if(Array.isArray(x)){x.forEach(walk);return;}
    if(x&&typeof x==="object"){found.push(x);Object.values(x).forEach(walk);}
  }
  walk(value);return found;
}
function exactSymbol(row,symbol){
  // Handle provider-specific qualified/name-path variants, not arbitrary
  // string occurrences in prompts, source bodies or error messages.
  return ["name","name_path","namePath","qualifiedName","qualified_name","symbolName","symbol_name"].some(k=>{
    const v=row[k];
    return typeof v==="string"&&(v===symbol||v.endsWith("/"+symbol)||v.endsWith("."+symbol)||v.endsWith("::"+symbol));
  });
}
function fileOf(row,file){
  return ["file","path","filePath","file_path","relative_path","relativePath"].some(k=>{
    const v=row[k];return typeof v==="string"&&(v===file||v.endsWith("/"+file));
  });
}
export function checkSymbol(value,symbol,file){
  return rows(value).some(r=>exactSymbol(r,symbol)&&fileOf(r,file));
}
export function checkBody(value){
  return rows(value).some(r=>exactSymbol(r,"normalizeAmount")&&fileOf(r,"src/amount.ts")&&typeof r.body==="string"&&r.body.includes("Math.max(0, Math.round(amount * 100))"));
}
export function checkReferences(value){
  const all=rows(value);
  // Serena's tools interface may group references by relative path, then
  // symbol kind; the path is no longer repeated in each row. Expand only
  // the documented grouping at known fixture file keys, never free text.
  if(value&&!Array.isArray(value)&&typeof value==="object"){
    for(const file of ["src/amount.ts","src/invoice.ts","src/preview.ts","src/unrelated.ts"]){
      if(!Object.hasOwn(value,file))continue;
      for(const row of rows(value[file]))all.push({...row,relative_path:file});
      if(file==="src/unrelated.ts"&&Object.keys(value[file]??{}).length)all.push({relative_path:file});
    }
  }
  // Import references may legitimately accompany call sites; the decoy file
  // must not be reported as a referencing symbol or definition.
  return all.some(r=>exactSymbol(r,"createInvoice")&&fileOf(r,"src/invoice.ts"))
    &&all.some(r=>exactSymbol(r,"previewInvoice")&&fileOf(r,"src/preview.ts"))
    &&!all.some(r=>fileOf(r,"src/unrelated.ts"));
}
export function graphCheck(value,operation){
  if(operation==="callers")return checkReferences(value);
  if(operation==="context")return checkSymbol(value,"normalizeAmount","src/amount.ts");
  if(operation==="impact")return checkReferences(value);
  return false;
}
function textResult(reply){
  assert(!reply?.isError,"Serena returned a tool error; inspect local smoke logs and the installed version.");
  assert(Array.isArray(reply?.content)&&reply.content.length>0&&reply.content.every(x=>x.type==="text"&&typeof x.text==="string"),"Serena did not return a text tool result");
  // Serena versions can wrap a JSON result in an MCP text block; accept
  // structuredContent only if it actually has the expected data shape.
  const result=reply.content.map(x=>x.text).join("\n");
  return parseJson(result);
}
async function makeFixture(root){
  for(const [rel,text] of Object.entries(fixture)){
    const file=path.join(root,rel);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,text);
  }
}
async function checkFixture(root){
  for(const [rel,text] of Object.entries(fixture))assert(digest(await readFile(path.join(root,rel)))===digest(text),"A fixture source was changed: "+rel);
}
function command(binary,args,root,env,timeout=60000){
  const start=performance.now();
  const r=spawnSync(binary,args,{cwd:root,env,encoding:"utf8",timeout,maxBuffer:2*1024*1024,windowsHide:true});
  if(r.error||r.status!==0)throw new Error("Provider command "+args[0]+" failed ("+(r.error?.code??r.signal??r.status)+")"+(r.stderr?": "+String(r.stderr).trim().slice(-800):""));
  return {text:r.stdout??"",durationMs:ms(start),outputBytes:bytes(r.stdout??"")};
}
async function graphSmoke({binary,root,env}){
  const version=command(binary,["--version"],root,env).text.trim().slice(0,200);
  const init=command(binary,["init",root,"--local-only"],root,env,120000);
  const ready=command(binary,providerArguments("codegraph","status",undefined,root),root,env);
  const status=parseJson(ready.text);assert(!Array.isArray(status)&&Object.keys(status).length>0,"CodeGraph status is empty");
  const checks=[];
  for(const [operation,query] of [["context","normalizeAmount"],["callers","normalizeAmount"],["impact","normalizeAmount"]]){
    // Reproduce the runtime's required freshness gate, measuring it separately.
    const preflight=command(binary,providerArguments("codegraph","status",undefined,root),root,env);
    parseJson(preflight.text);
    const r=command(binary,providerArguments("codegraph",operation,query,root),root,env);
    const value=parseJson(r.text);
    checks.push({operation,passed:graphCheck(value,operation),freshnessMs:preflight.durationMs,queryMs:r.durationMs,outputBytes:r.outputBytes,withinRuntimeBudget:r.outputBytes<=12000});
  }
  // An absent symbol must not silently resolve to a different definition.
  const missing=command(binary,["query","rbMissingSymbol_8271","--path",root,"--limit","5","--json"],root,env);
  const absent=parseJson(missing.text);
  const negative=!rows(absent).some(r=>["name","name_path","namePath","qualifiedName","qualified_name"].some(k=>typeof r[k]==="string"&&r[k].length>0));
  checks.push({operation:"missing_symbol",passed:negative,queryMs:missing.durationMs,outputBytes:missing.outputBytes});
  await checkFixture(root);
  return {provider:"codegraph",version,indexMs:init.durationMs,initialStatusMs:ready.durationMs,checks,passed:checks.every(x=>x.passed&&x.withinRuntimeBudget!==false)};
}
async function serenaSmoke({binary,root,env}){
  const {Client}=await import("@modelcontextprotocol/client");
  const {StdioClientTransport}=await import("@modelcontextprotocol/client/stdio");
  const version=command(binary,["--version"],root,env).text.trim().slice(0,200);
  // Never expose the REPL, edits, shell, memory, or project activation to
  // the agent. This local driver invokes exactly three symbolic read tools.
  const transport=new StdioClientTransport({command:binary,
    args:["start-mcp-server","--project",root,"--context","agent","--agent-interface","tools","--mode","no-onboarding","--mode","no-memories","--enable-web-dashboard","false","--enable-gui-log-window","false"],
    cwd:root,env,stderr:"pipe",maxBufferSize:256*1024});
  let diagnostic="";
  transport.stderr?.on("data",chunk=>{diagnostic=(diagnostic+String(chunk)).slice(-1600);});
  const client=new Client({name:"rootbound-structural-smoke",version:"0.1.0"});
  const options={signal:AbortSignal.timeout(240000),timeout:120000};
  const started=performance.now();
  try{
    await client.connect(transport,options);
    const initializeMs=ms(started),list=await client.listTools({},options);
    const tools=new Map(list.tools.map(t=>[t.name,t]));
    for(const name of ["get_symbols_overview","find_symbol","find_referencing_symbols"])assert(tools.has(name),"Installed Serena does not expose "+name+" in tools mode.");
    const checks=[];
    const call=async(name,args)=>{
      const declared=tools.get(name).inputSchema;
      assert(declared?.properties&&Object.keys(args).every(k=>Object.hasOwn(declared.properties,k)),"Serena schema mismatch for "+name);
      const start=performance.now();
      const reply=await client.callTool({name,arguments:args},options);
      return {value:textResult(reply),queryMs:ms(start),outputBytes:bytes(reply)};
    };
    // Warm up the three fixture files first. Some TypeScript language servers
    // only discover references in modules whose files have been opened.
    for(const relative_path of ["src/amount.ts","src/invoice.ts","src/preview.ts"]){
      await call("get_symbols_overview",{relative_path,depth:0,max_answer_chars:3000});
    }
    const body=await call("find_symbol",{name_path_pattern:"normalizeAmount",relative_path:"src/amount.ts",include_body:true,depth:0,max_answer_chars:4000});
    checks.push({operation:"symbol_body",passed:checkBody(body.value),queryMs:body.queryMs,outputBytes:body.outputBytes});
    const refs=await call("find_referencing_symbols",{name_path:"normalizeAmount",relative_path:"src/amount.ts",max_answer_chars:6000});
    checks.push({operation:"references",passed:checkReferences(refs.value),queryMs:refs.queryMs,outputBytes:refs.outputBytes});
    const absent=await call("find_symbol",{name_path_pattern:"rbMissingSymbol_8271",relative_path:"src/amount.ts",include_body:false,depth:0,max_answer_chars:2000});
    checks.push({operation:"missing_symbol",passed:!rows(absent.value).some(r=>["name","name_path","namePath"].some(k=>typeof r[k]==="string"&&r[k].length>0)),queryMs:absent.queryMs,outputBytes:absent.outputBytes});
    await checkFixture(root);
    return {provider:"serena",version,initializeMs,totalMs:ms(started),checks,passed:checks.every(x=>x.passed)};
  }catch(error){
    throw new Error(String(error.message)+(diagnostic?"\nLocal Serena diagnostic (fixture only): "+diagnostic.slice(-800):""));
  }finally{await client.close();}
}
export async function smokeStructuralProviders(env=process.env){
  const selected=[["codegraph","ROOTBOUND_CODEGRAPH_BIN",graphSmoke],["serena","ROOTBOUND_SERENA_BIN",serenaSmoke]].filter(([,key])=>env[key]);
  assert(selected.length>0,"Set ROOTBOUND_CODEGRAPH_BIN and/or ROOTBOUND_SERENA_BIN to installed executable paths.");
  const scratch=await mkdtemp(path.join(os.tmpdir(),"rootbound-structural-smoke-"));
  const results=[];
  try{
    for(const [provider,key,run] of selected){
      const base=path.join(scratch,provider),root=path.join(base,"project"),home=path.join(base,"home"),tmp=path.join(base,"tmp");
      await mkdir(root,{recursive:true,mode:0o700});await mkdir(home,{mode:0o700});await mkdir(tmp,{mode:0o700});
      await makeFixture(root);
      // Do not copy tokens or general inherited credentials. Local operator
      // PATH is retained for language runtimes; this is not OS confinement.
      const isolatedEnv={HOME:home,TMPDIR:tmp,PATH:env.PATH??"/usr/bin:/bin",LANG:"en_US.UTF-8",SERENA_HOME:path.join(home,".serena"),XDG_CACHE_HOME:path.join(home,".cache"),DO_NOT_TRACK:"1",CODEGRAPH_TELEMETRY:"0",CODEGRAPH_NO_DOWNLOAD:"1",GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0"};
      try{const binary=await resolveBinary(env[key],root);results.push(await run({binary,root,env:isolatedEnv}));}
      catch(error){results.push({provider,passed:false,error:String(error.message).slice(0,1600)});}
    }
    return {status:results.every(r=>r.passed)?"ok":"failed",results,scope:"Local operator synthetic TypeScript fixture; no real project. No OS sandbox proof, no remote Serena enablement, no model/token benchmark. Both providers use their own engines."};
  }finally{await rm(scratch,{recursive:true,force:true});}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  try{const result=await smokeStructuralProviders();console.log(JSON.stringify(result,null,2));if(result.status!=="ok")process.exitCode=1;}
  catch(error){console.error(String(error.message));process.exitCode=1;}
}
