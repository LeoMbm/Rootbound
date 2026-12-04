import path from "node:path";
import {constants} from "node:fs";
import {lstat,open} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import ignore from "ignore";
import {resolveGitExecutable} from "./git-executable.mjs";
const exec=promisify(execFile);
const MAX_RULE_BYTES=128*1024,MAX_TOTAL_RULE_BYTES=1024*1024;
async function readRules(file){
  let st;
  try{st=await lstat(file);}catch(e){if(e.code==="ENOENT")return null;throw e;}
  // Like Git, never follow an ignore-file symlink.
  if(st.isSymbolicLink())return null;
  if(!st.isFile()||st.size>MAX_RULE_BYTES)throw new Error("Unsupported or oversized ignore file: "+path.basename(file));
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.size>MAX_RULE_BYTES)throw new Error("Invalid ignore file");
    const buffer=Buffer.alloc(before.size+1);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    const after=await handle.stat();
    if(bytesRead!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs){
      const error=new Error("Ignore rules changed during capture");error.code="SNAPSHOT_SOURCE_CHANGED";throw error;
    }
    return buffer.subarray(0,bytesRead).toString("utf8");
  }finally{await handle.close();}
}
async function trackedFiles(root){
  // Git is only needed to protect tracked-file exceptions in a Git project.
  // Never create a repository or mutate its index. Gitless roots work without Git.
  let marker;
  try{marker=await lstat(path.join(root,".git"));}catch(e){if(e.code==="ENOENT")return [];throw e;}
  if(marker.isSymbolicLink()||(!marker.isFile()&&!marker.isDirectory()))throw new Error("Unsupported Git metadata");
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("GIT_")));
  const result=await exec(await resolveGitExecutable(),["--no-optional-locks","ls-files","--cached","-z"],{cwd:root,env,timeout:15000,maxBuffer:16*1024*1024,windowsHide:true});
  const paths=[...new Set(result.stdout.split("\0").filter(Boolean))];
  if(paths.length>100000)throw new Error("Tracked-file inventory exceeds snapshot policy limit");
  return paths;
}
function matcher(text){return ignore({ignorecase:false}).add(text);}
export function createPolicyMatcher(policy){
  const tracked=new Set(policy?.tracked??[]),prefixes=new Set();
  for(const file of tracked){let i=file.lastIndexOf("/");while(i>=0){prefixes.add(file.slice(0,i));i=file.lastIndexOf("/",i-1);}}
  const rules=new Map((policy?.gitRules??[]).map(r=>[r.base,matcher(r.text)]));
  const custom=matcher(policy?.rootboundRules??"");
  const cache=new Map();
  function gitIgnored(relative,directory){
    const key=relative+(directory?"/":"");
    if(cache.has(key))return cache.get(key);
    const slash=relative.lastIndexOf("/");
    // Git cannot reinclude a child of an excluded directory.
    if(slash>=0&&gitIgnored(relative.slice(0,slash),true)){cache.set(key,true);return true;}
    let excluded=false;
    const parts=relative.split("/");
    for(let i=0;i<parts.length;i++){
      const base=parts.slice(0,i).join("/"),rule=rules.get(base);
      if(!rule)continue;
      const candidate=parts.slice(i).join("/")+(directory?"/":"");
      const result=rule.test(candidate);
      if(result.ignored)excluded=true;
      else if(result.unignored)excluded=false;
    }
    cache.set(key,excluded);return excluded;
  }
  return {
    add(base,text){rules.set(base,matcher(text));cache.clear();},
    excluded(relative,directory){
      if(custom.ignores(relative+(directory?"/":"")))return true;
      if(directory?prefixes.has(relative):tracked.has(relative))return false;
      return gitIgnored(relative,directory);
    },
  };
}
export async function beginSnapshotPolicy(root){
  const rootboundRules=await readRules(path.join(root,".rootboundignore"))??"";
  const policy={version:1,rootboundRules,gitRules:[],tracked:await trackedFiles(root)};
  const match=createPolicyMatcher(policy);
  let total=Buffer.byteLength(rootboundRules);
  return {
    policy,match,
    async visit(directory,base){
      const text=await readRules(path.join(directory,".gitignore"));
      if(text===null)return;
      total+=Buffer.byteLength(text);
      if(total>MAX_TOTAL_RULE_BYTES||policy.gitRules.length>=1024)throw new Error("Snapshot ignore rule budget exceeded");
      policy.gitRules.push({base,text});match.add(base,text);
    },
  };
}
