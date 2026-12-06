// Local operator entry point, never exposed as a Teams tool. No installers,
// agents or background watcher. Index writes require --prepare-index consent.
import path from "node:path";
import {access,lstat,realpath,readFile} from "node:fs/promises";
import {constants} from "node:fs";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {fileURLToPath,pathToFileURL} from "node:url";
import {providerArguments} from "../src/team-context-providers.mjs";

export function parseArgs(args){
  if(args.length===0||args.includes("--help"))return null;
  const [project,...opts]=args;
  if(!path.isAbsolute(project))throw Error("Pass an absolute, explicitly chosen project path");
  const config={project,prepareIndex:false,upgrade:false,contextModeServer:null};
  for(let i=0;i<opts.length;i++){
    const flag=opts[i];
    if(flag==="--prepare-index")config.prepareIndex=true;
    else if(flag==="--upgrade")config.upgrade=true;
    else if(flag==="--context-mode-server"){if(config.contextModeServer||!path.isAbsolute(opts[++i]??""))throw Error("Pass one absolute reviewed Context Mode server.mjs path");config.contextModeServer=opts[i];}
    else throw Error("Unknown option: "+flag);
  }
  return config;
}
function inside(root,target){const rel=path.relative(root,target);return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
async function findExecutable(name,root,override){
  const paths=override?[override]:String(process.env.PATH??"").split(path.delimiter).filter(path.isAbsolute).map(dir=>path.join(dir,name));
  for(const candidate of paths){
    if(!path.isAbsolute(candidate))continue;
    try{const file=await realpath(candidate),s=await lstat(file);if(s.isFile()&&!inside(root,file)){await access(file,constants.X_OK);return file;}}catch{}
  }
  return null;
}
async function ensureIndexPath(root){
  const dir=path.join(root,".codegraph"),db=path.join(dir,"codegraph.db");
  const d=await lstat(dir).catch(e=>{if(e.code==="ENOENT")return null;throw e;});
  if(!d)return {exists:false};
  if(!d.isDirectory()||d.isSymbolicLink()||await realpath(dir)!==dir)throw Error("Refusing non-canonical .codegraph directory");
  const s=await lstat(db).catch(e=>{if(e.code==="ENOENT")return null;throw e;});
  if(s&&(!s.isFile()||s.isSymbolicLink()||await realpath(db)!==db))throw Error("Refusing non-canonical graph database");
  return {exists:!!s};
}
export function indexDecision({exists,fresh,prepareIndex}){
  if(exists&&fresh)return "reuse";
  if(!prepareIndex)return "disabled";
  return exists?"sync":"init";
}
function run(bin,args,{cwd,env,inherit=false,timeout=60000}={}){
  const r=spawnSync(bin,args,{cwd,env,encoding:"utf8",stdio:inherit?"inherit":["ignore","pipe","pipe"],timeout,maxBuffer:2*1024*1024});
  return {ok:r.status===0&&!r.error,stdout:r.stdout??"",error:r.error?.code??r.signal??r.status};
}
export async function launch(config){
  if(process.platform!=="darwin")throw Error("This context-provider launcher has only been designed for macOS");
  const cwd=await realpath(config.project);
  const localHome=await realpath(process.env.HOME??"/");
  if(cwd===path.parse(cwd).root||cwd===localHome||inside(cwd,localHome)||!(await lstat(cwd)).isDirectory())throw Error("Choose a specific project, not a filesystem root or home directory");
  const repo=fileURLToPath(new URL("../",import.meta.url)),env={...process.env,ROOTBOUND_TEAMS:"1",ROOTBOUND_COMMAND_CONCURRENCY:process.env.ROOTBOUND_COMMAND_CONCURRENCY??"4",ROOTBOUND_COMMAND_QUEUE:process.env.ROOTBOUND_COMMAND_QUEUE??"16"};
  const rootbound=await findExecutable("rootbound",cwd);
  if(!rootbound)throw Error("Rootbound executable not found outside the project");
  const rtk=await findExecutable("rtk",cwd,env.ROOTBOUND_RTK_BIN);
  if(rtk)env.ROOTBOUND_RTK_BIN=rtk;else delete env.ROOTBOUND_RTK_BIN;
  const graph=await findExecutable("codegraph",cwd,env.ROOTBOUND_CODEGRAPH_BIN);
  delete env.ROOTBOUND_CODEGRAPH_BIN;
  // No implicit repinning: an explicit operator path authorizes a new hash;
  // otherwise only a matching existing pin is carried forward.
  const server=config.contextModeServer??env.ROOTBOUND_CONTEXT_MODE_SERVER;
  const expected=env.ROOTBOUND_CONTEXT_MODE_SHA256;
  delete env.ROOTBOUND_CONTEXT_MODE_SERVER;delete env.ROOTBOUND_CONTEXT_MODE_SHA256;
  if(server){
    try{
      const real=await realpath(server),info=await lstat(real);
      if(!path.isAbsolute(server)||path.basename(real)!=="server.mjs"||inside(cwd,real)||!info.isFile()||info.size>32*1024*1024)throw Error("Invalid reviewed Context Mode bundle");
      const sha=createHash("sha256").update(await readFile(real)).digest("hex");
      if(!config.contextModeServer&&sha!==expected)throw Error("Existing Context Mode pin missing or changed; explicit local review needed");
      env.ROOTBOUND_CONTEXT_MODE_SERVER=real;env.ROOTBOUND_CONTEXT_MODE_SHA256=sha;
    }catch(error){console.error("Context Mode disabled: "+error.message);}
  }
  // Index preparation is operator-owned and restricted to the selected root.
  // Never run an agent-triggered sync, daemon or automatic force-rebuild.
  const graphEnv={...env,CODEGRAPH_TELEMETRY:"0",CODEGRAPH_NO_DOWNLOAD:"1",DO_NOT_TRACK:"1",GIT_OPTIONAL_LOCKS:"0"};
  let graphState="disabled";
  if(graph){
    try{
      const {exists}=await ensureIndexPath(cwd);
      const strict=()=>{const r=run(graph,providerArguments("codegraph","status",undefined,cwd),{cwd,env:graphEnv,timeout:60000});if(!r.ok)return false;try{const p=JSON.parse(r.stdout);return !!p&&!Array.isArray(p)&&typeof p==="object"&&Object.keys(p).length>0;}catch{return false;}};
      const action=indexDecision({exists,fresh:exists&&strict(),prepareIndex:config.prepareIndex});
      if(action==="init"||action==="sync"){
        console.error("Preparing CodeGraph index locally: "+action+" (only .codegraph is intended to change)");
        const args=action==="init"?["init",cwd,"--local-only","--yes"]:["sync",cwd];
        const r=run(graph,args,{cwd,env:graphEnv,inherit:true,timeout:15*60*1000});
        if(!r.ok)throw Error("CodeGraph "+action+" failed or timed out");
      }
      if(action!=="disabled"&&(await ensureIndexPath(cwd)).exists&&strict()){env.ROOTBOUND_CODEGRAPH_BIN=graph;graphState=action==="reuse"?"reused_fresh":"prepared_fresh";}
      else console.error("CodeGraph disabled: no strict-ready exact-root index. Native tools remain available.");
    }catch(error){console.error("CodeGraph disabled: "+error.message);}
  }
  console.log(JSON.stringify({contextRouting:"typed-intent-v1",native:"available",codegraph:graphState,contextMode:env.ROOTBOUND_CONTEXT_MODE_SERVER?"pinned_check_on_use":"disabled",rtk:rtk?"configured_check_on_use":"disabled",serena:"local_only_remote_disabled",scope:"Local readiness; remote authority and context grants still checked per request."}));
  if(config.upgrade){
    const stopped=run(rootbound,["stop"],{cwd:repo,env,inherit:true,timeout:60000});if(!stopped.ok)throw Error("Rootbound stop failed; upgrade not attempted");
    const upgraded=run(rootbound,["upgrade","--from",repo],{cwd:repo,env,inherit:true,timeout:15*60*1000});if(!upgraded.ok)throw Error("Rootbound upgrade failed; start not attempted");
  }
  const started=run(rootbound,["start",cwd],{cwd:repo,env,inherit:true,timeout:120000});
  if(!started.ok)throw Error("Rootbound start failed");
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  try{const config=parseArgs(process.argv.slice(2));if(!config)console.log("npm run start:teams-context -- /absolute/project [--prepare-index] [--upgrade] [--context-mode-server /reviewed/server.mjs]\n--prepare-index authorizes local CodeGraph init/sync for this project; never force-rebuilds.");else await launch(config);}
  catch(e){console.error(e.message);process.exitCode=1;}
}
