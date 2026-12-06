// Run from the local operator terminal, not from a Teams worker.
// --setup explicitly permits isolated benchmark dependency/model downloads.
// No production runtime dependency, MCP registration or project-file access.
import {spawnSync} from "node:child_process";
import {mkdir,readFile,writeFile,statfs,realpath} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {verifyCorpus,summarize} from "../benchmarks/context-routing/evaluate.mjs";

const args=process.argv.slice(2);
if(args.includes("--help")){
  console.log("Usage: node scripts/benchmark-context-routing.mjs [--setup] [--baseline-only]\n--setup downloads pinned npm/Python libraries and a multilingual model into ROOTBOUND_BENCH_CACHE (default ~/.cache/rootbound-routing-bench-v1).\nWithout --setup, installed/cache-only engines are used. --baseline-only needs no dependencies. Results: report.json in cache. No model APIs or project access.");
  process.exit(0);
}
if(args.some(a=>!["--setup","--baseline-only"].includes(a)))throw Error("Unknown benchmark option");
const setup=args.includes("--setup"),baselineOnly=args.includes("--baseline-only");
if(setup&&baselineOnly)throw Error("Choose --setup or --baseline-only");
const source=fileURLToPath(new URL("../benchmarks/context-routing/",import.meta.url));
const corpusPath=path.join(source,"corpus.json");
const raw=await readFile(corpusPath,"utf8"),corpus=JSON.parse(raw);verifyCorpus(corpus);
const cache=path.resolve(process.env.ROOTBOUND_BENCH_CACHE??path.join(os.homedir(),".cache","rootbound-routing-bench-v1"));
await mkdir(cache,{recursive:true,mode:0o700});
const canonical=await realpath(cache),nodeDir=path.join(canonical,"node"),modelDir=path.join(canonical,"models"),uvDir=path.join(canonical,"uv");
for(const dir of [nodeDir,modelDir,uvDir])await mkdir(dir,{recursive:true,mode:0o700});
const deps={minisearch:"7.2.0","wink-bm25-text-search":"3.1.2"};
const pythonRequirement="semantic-router[fastembed]==1.3.1";
const env={PATH:process.env.PATH??"/usr/bin:/bin",HOME:os.homedir(),TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",UV_CACHE_DIR:uvDir,HF_HOME:path.join(canonical,"hf"),FASTEMBED_CACHE_PATH:modelDir,DO_NOT_TRACK:"1",HF_HUB_DISABLE_TELEMETRY:"1",TOKENIZERS_PARALLELISM:"false",OMP_NUM_THREADS:"2",OPENBLAS_NUM_THREADS:"2",npm_config_cache:path.join(canonical,"npm-cache"),npm_config_registry:"https://registry.npmjs.org/",UV_DEFAULT_INDEX:"https://pypi.org/simple"};
if(!setup){env.UV_OFFLINE="1";env.HF_HUB_OFFLINE="1";env.TRANSFORMERS_OFFLINE="1";}
const results=[],setupResults=[];
const round=n=>Math.round(n*1000)/1000;
function execute(bin,argv,{timeout=300000,inherit=false}={}){
  const start=performance.now();
  const r=spawnSync(bin,argv,{cwd:canonical,env,encoding:"utf8",timeout,maxBuffer:16*1024*1024,stdio:inherit?["ignore","inherit","inherit"]:["ignore","pipe","pipe"],windowsHide:true});
  if(r.error||r.status!==0)throw Error((r.error?.code??r.signal??"exit "+r.status)+(r.stderr?": "+String(r.stderr).trim().slice(-1800):""));
  return {stdout:r.stdout??"",wallMs:round(performance.now()-start)};
}
function available(bin,argv){
  try{return {available:true,version:execute(bin,argv,{timeout:10000}).stdout.trim().slice(0,250)};}catch(e){return {available:false,reason:String(e.message).slice(0,300)};}
}
let lexicalReady=!baselineOnly;
if(setup){
  const st=await statfs(canonical);
  const free=Number(st.bavail)*Number(st.bsize);
  if(free<3*1024**3)throw Error("Less than 3 GiB free on the benchmark cache volume. Set ROOTBOUND_BENCH_CACHE to a larger volume.");
  console.error("Preparing benchmark-only dependencies in "+canonical);
  await writeFile(path.join(nodeDir,"package.json"),JSON.stringify({name:"rootbound-routing-bench-local",private:true,dependencies:deps},null,2)+"\n");
  try{
    const r=execute("npm",["install","--prefix",nodeDir,"--ignore-scripts","--no-audit","--no-fund"],{timeout:300000,inherit:true});setupResults.push({engine:"lexical-dependencies",status:"ok",wallMs:r.wallMs});
  }catch(e){lexicalReady=false;setupResults.push({engine:"lexical-dependencies",status:"failed",error:e.message});}
}
async function run(kind,bin,argv){
  console.error("Benchmark: "+kind+" (100 held-out requests)");
  try{
    const r=execute(bin,argv,{timeout:600000});
    const result=JSON.parse(r.stdout.trim());
    if(result.engine!==kind)throw Error("Engine identity mismatch");
    const {predictions,...metrics}=result;
    results.push({...metrics,status:"ok",processWallMs:r.wallMs,...summarize(corpus.test,predictions)});
  }catch(e){results.push({engine:kind,status:"failed",error:String(e.message).slice(0,2000)});}
}
await run("deterministic",process.execPath,[path.join(source,"worker.mjs"),"deterministic",corpusPath,nodeDir]);
if(!baselineOnly){
  if(lexicalReady)for(const kind of ["minisearch","super-mcp-bm25"])await run(kind,process.execPath,[path.join(source,"worker.mjs"),kind,corpusPath,nodeDir]);
  else for(const kind of ["minisearch","super-mcp-bm25"])results.push({engine:kind,status:"skipped",reason:"Benchmark dependency installation failed"});
  const uv=available("uv",["--version"]);
  if(uv.available){
    // uv installs packages only with explicit --setup. Model initialization
    // and optional download are inside processWallMs, not query latency.
    await run("semantic-router","uv",["run","--no-project","--python","3.12","--with",pythonRequirement,"python",path.join(source,"semantic.py"),corpusPath,modelDir]);
  }else results.push({engine:"semantic-router",status:"skipped",reason:"uv executable unavailable"});
}else for(const kind of ["minisearch","super-mcp-bm25","semantic-router"])results.push({engine:kind,status:"skipped",reason:"--baseline-only"});
// Read-only availability probes; no container pull, startup, mount or Docker
// daemon request. Runtime isolation must be benchmarked separately.
const toolhive={cli:available("thv",["version"]),dockerCli:available("docker",["--version"]),podmanCli:available("podman",["--version"]),colimaCli:available("colima",["version"]),status:"not_measured",reason:"Container/VM startup, confinement and resource overhead require a separate synthetic execution benchmark; CLI presence alone is not evidence."};
let lockSha256=null;
try{lockSha256=createHash("sha256").update(await readFile(path.join(nodeDir,"package-lock.json"))).digest("hex");}catch{}
const report={schema:1,createdAt:new Date().toISOString(),corpusSha256:createHash("sha256").update(raw).digest("hex"),scope:"100 held-out synthetic requests; local recommendation only. No ChatGPT calls, real project, MCP execution, permission decisions, token measurement or end-to-end agent benchmark. Human-authored labels; no independent annotation. First-run package/model downloads are possible with --setup; offline environment flags are best-effort, not a security sandbox.",policy:corpus.policy,host:{platform:process.platform,arch:process.arch,node:process.version,cpu:os.cpus()[0]?.model,logicalCpus:os.cpus().length,memoryBytes:os.totalmem()},configuration:{setup,baselineOnly,catalogRoutes:corpus.catalog.length,trainingExamples:corpus.catalog.reduce((n,r)=>n+r.utterances.length,0),calibrationCount:corpus.calibration.length,testCount:corpus.test.length,packageVersions:deps,nodeLockSha256:lockSha256,pythonRequirement,superMcpUpstreamCommit:"999f814b6cc7eec261836ec134c354ad85ac28ae"},setupResults,results,toolhive};
const file=path.join(canonical,"report.json");await writeFile(file,JSON.stringify(report,null,2)+"\n");
const summary=results.map(r=>r.status==="ok"?{engine:r.engine,status:r.status,correct:r.correct,total:r.total,accuracyPct:r.accuracyPct,falseDispatch:r.falseDispatch,falseAbstain:r.falseAbstain,wrongEngine:r.wrongEngine,weightedLoss:r.weightedLoss,p50Ms:r.latencyMs.p50,p95Ms:r.latencyMs.p95,initializeMs:round(r.initializeMs),calibrationMs:round(r.calibrationMs),cpuMs:round(r.evaluationCpuMs),peakRssMiB:round(r.peakProcessRssBytes/1024**2),processWallMs:r.processWallMs}:{engine:r.engine,status:r.status,error:r.error??r.reason});
console.log(JSON.stringify({status:results.every(r=>r.status==="ok"||baselineOnly&&r.status==="skipped")?"ok":"partial",report:file,summary,toolhive},null,2));
if(results.some(r=>r.status==="failed"||!baselineOnly&&r.status==="skipped"))process.exitCode=1;
