// Local operator benchmark. Never installed as a remote MCP tool.
// Runs only fixed read-oriented commands; does not initialize or update graphs.
// Third-party binaries execute with the operator's privileges here. Review them first.
import {spawnSync} from "node:child_process";
import {realpathSync,lstatSync,existsSync} from "node:fs";
import path from "node:path";
import {performance} from "node:perf_hooks";

const argv=process.argv.slice(2);
if(argv.length!==1||argv[0]==="--help"){
  console.log("Usage: node scripts/benchmark-context-providers.mjs /absolute/project/path\nOptional absolute executable paths: ROOTBOUND_RTK_BIN, ROOTBOUND_CODEGRAPH_BIN, ROOTBOUND_CODE_REVIEW_GRAPH_BIN. Prebuilt indexes only; no install, build or sync.");
  process.exitCode=argv[0]==="--help"?0:1;
}else{
  const cwd=realpathSync(argv[0]);
  if(!lstatSync(cwd).isDirectory())throw new Error("Project path is not a directory");
  const env={...process.env,RTK_TELEMETRY_DISABLED:"1",CODEGRAPH_TELEMETRY:"0",DO_NOT_TRACK:"1",GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0"};
  const rootGit=existsSync(path.join(cwd,".git"));
  function executable(key){
    const value=env[key];
    if(!value)return null;
    if(!path.isAbsolute(value))throw new Error(key+" requires an absolute path");
    const bin=realpathSync(value),rel=path.relative(cwd,bin),info=lstatSync(bin);
    if(!info.isFile()||!(info.mode&0o111)||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep)))throw new Error(key+" must be an executable outside the project");
    return bin;
  }
  const rtk=executable("ROOTBOUND_RTK_BIN"),graph=executable("ROOTBOUND_CODEGRAPH_BIN"),review=executable("ROOTBOUND_CODE_REVIEW_GRAPH_BIN");
  function sample(bin,args){
    const start=performance.now();
    const r=spawnSync(bin,args,{cwd,env,encoding:"buffer",timeout:20000,maxBuffer:4*1024*1024,windowsHide:true});
    return {durationMs:Math.round((performance.now()-start)*10)/10,exitCode:r.status,stdoutBytes:r.stdout?.length??0,stderrBytes:r.stderr?.length??0,error:r.error?.code??null};
  }
  function median(xs){return [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];}
  function row(name,attempts){
    return {name,samples:attempts.length,successful:attempts.filter(x=>x.exitCode===0&&!x.error).length,medianMs:median(attempts.map(x=>x.durationMs)),medianStdoutBytes:median(attempts.map(x=>x.stdoutBytes)),medianStderrBytes:median(attempts.map(x=>x.stderrBytes)),attempts};
  }
  const results=[],skipped=[];
  if(rootGit){
    for(const args of [["status","--short"],["diff","--stat"],["log","-n","10","--oneline"]]){
      const raw=[],compact=[];
      // Alternate order to reduce warm-cache/order bias.
      for(let i=0;i<3;i++){
        if(rtk&&i%2){compact.push(sample(rtk,["git",...args]));raw.push(sample("git",args));}
        else{raw.push(sample("git",args));if(rtk)compact.push(sample(rtk,["git",...args]));}
      }
      results.push(row("git "+args.join(" "),raw));
      if(rtk)results.push(row("rtk git "+args.join(" "),compact));
    }
    if(!rtk)skipped.push("RTK binary not configured");
  }else skipped.push("Git/RTK benchmark: no .git at exact project root");
  if(graph&&existsSync(path.join(cwd,".codegraph","codegraph.db"))){
    results.push(row("CodeGraph strict readiness",[sample(graph,["status",cwd,"--json","--strict"])]));
  }else skipped.push("CodeGraph readiness: binary or exact-root index missing");
  if(review&&existsSync(path.join(cwd,".code-review-graph","graph.db"))){
    results.push(row("Code Review Graph status",[sample(review,["status","--repo",cwd])]));
  }else skipped.push("Code Review Graph readiness: binary or exact-root index missing");
  console.log(JSON.stringify({scope:"Local subprocess benchmark; excludes MCP/browser/model. Status timings are readiness probes, not graph accuracy comparisons. Inspect graph node counts and freshness before testing retrieval.",results,skipped},null,2));
}
