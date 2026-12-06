import path from "node:path";
import { constants } from "node:fs";
import { mkdir, lstat, realpath, readdir, open, chmod, copyFile, rename, unlink, link, rm, statfs, readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { cloneFilesStrict } from "./strict-file-clone.mjs";
import {beginSnapshotPolicy,createPolicyMatcher} from "./team-snapshot-policy.mjs";
import {setTimeout as delay} from "node:timers/promises";

export const DEFAULT_LIMITS = Object.freeze({ maxFiles: 30000, maxBytes: 4 * 1024 ** 3, maxFileBytes: 256 * 1024 ** 2 });
const excluded = new Set([".git",".hg",".svn",".codex",".rootbound",".codegraph",".ssh",".aws",".gnupg",".npmrc",".netrc",".pypirc","node_modules",".next",".nuxt",".turbo",".cache",".venv","__pycache__","coverage","dist","build","target",".ds_store"]);
function skip(name) {
  const lower=name.toLowerCase();
  return excluded.has(lower)||lower.startsWith(".rootbound-stage-")||lower.startsWith(".rootbound-teams-")||lower===".env"||lower.startsWith(".env.")||/\.(pem|key|p12|pfx|keystore)$/.test(lower);
}
export function safeFilePath(value) {
  if(typeof value!=="string"||!value||value.length>4096||value.includes("\\")||value.includes("\0")||path.isAbsolute(value)||
    value.split("/").some(part=>!part||part==="."||part===".."||skip(part)||/[\x00-\x1f<>:"|?*]/.test(part)||/[. ]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw new Error("Unsupported or excluded managed file path");
  return value;
}
export function inside(root,target){
  const relative=path.relative(root,target);
  return relative===""||(!path.isAbsolute(relative)&&relative!==".."&&!relative.startsWith(".."+path.sep));
}
async function optionalStat(file){try{return await lstat(file);}catch(e){if(e.code==="ENOENT")return null;throw e;}}
async function exactRoot(root){
  const absolute=path.resolve(root), actual=await realpath(absolute);
  if(actual!==absolute&&!(process.platform==="win32"&&actual.toLowerCase()===absolute.toLowerCase()))throw new Error("Managed root changed or is a symlink");
  if(!(await lstat(absolute)).isDirectory())throw new Error("Managed root is not a directory");
  return actual;
}
// Refuse symlink ancestors, including a symlink replacing an existing folder.
async function targetPath(root,relative,{parents=false}={}){
  const parts=safeFilePath(relative).split("/");
  let current=root;
  for(const name of parts.slice(0,-1)){
    current=path.join(current,name);
    let st=await optionalStat(current);
    if(!st&&parents){try{await mkdir(current,{mode:0o700});}catch(e){if(e.code!=="EEXIST")throw e;}st=await optionalStat(current);}
    if(!st&&!parents)return path.join(root,...parts);
    if(!st?.isDirectory()||st.isSymbolicLink())throw new Error("Unsafe directory ancestor: "+relative);
  }
  return path.join(root,...parts);
}
async function fingerprint(file,maxFileBytes=DEFAULT_LIMITS.maxFileBytes){
  const st=await optionalStat(file);
  if(!st)return null;
  if(!st.isFile()||st.isSymbolicLink())throw new Error("Not an ordinary file: "+file);
  if(st.size>maxFileBytes)throw new Error("File size exceeds managed limit: "+file);
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.size!==st.size||before.mtimeMs!==st.mtimeMs||
      (process.platform!=="win32"&&(before.dev!==st.dev||before.ino!==st.ino)))throw new Error("File changed while opening");
    const opened=await lstat(file);
    if(!opened.isFile()||opened.isSymbolicLink()||opened.size!==before.size||opened.mtimeMs!==before.mtimeMs)throw new Error("File changed while opening");
    const hash=createHash("sha256");
    for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
    const after=await handle.stat();
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error("File changed while hashing");
    return {sha:hash.digest("hex"),size:after.size,mode:after.mode&0o777};
  }finally{await handle.close();}
}
const equal=(a,b)=>a===null||b===null?a===b:a.sha===b.sha&&a.size===b.size&&a.mode===b.mode;
function ordered(entries){return Object.fromEntries(Object.entries(entries).sort(([a],[b])=>a<b?-1:a>b?1:0));}
export function manifestDigest(entries){return createHash("sha256").update(JSON.stringify(ordered(entries))).digest("hex");}
function excludedByPolicy(relative,limits){return (limits.exclude??[]).some(prefix=>relative===prefix||relative.startsWith(prefix+"/"));}
function changed(paths=[]){const error=new Error("Source or snapshot changed while preparing workspace"+(paths.length?": "+paths.join(", "):"; retry"));error.code="SNAPSHOT_SOURCE_CHANGED";error.paths=paths;return error;}
export async function scanFiles(root,limits=DEFAULT_LIMITS,{rejectLinks=false,capturePolicy=false,snapshotPolicy=null}={}){
  root=await exactRoot(root);
  const capture=capturePolicy?await beginSnapshotPolicy(root):null;
  const match=capture?.match??(snapshotPolicy?createPolicyMatcher(snapshotPolicy):null);
  const entries=Object.create(null),skipped=[],seen=new Set();
  let bytes=0,count=0;
  async function visit(directory,prefix=""){
    if(capture){try{await capture.visit(directory,prefix.slice(0,-1));}catch(error){if(["ENOENT","ENOTDIR","SNAPSHOT_SOURCE_CHANGED"].includes(error.code))throw changed([prefix+".gitignore"]);throw error;}}
    let children;try{children=await readdir(directory,{withFileTypes:true});}catch(error){if(capture&&["ENOENT","ENOTDIR"].includes(error.code))throw changed([prefix.slice(0,-1)||"."]);throw error;}
    for(const dirent of children){
      const relative=prefix+dirent.name;
      if(skip(dirent.name)||excludedByPolicy(relative,limits)||match?.excluded(relative,dirent.isDirectory())){if(skipped.length<100)skipped.push(relative);continue;}
      safeFilePath(relative);
      if(++count>limits.maxFiles)throw new Error("Managed workspace entry limit exceeded");
      const file=path.join(directory,dirent.name);let st;
      try{st=await lstat(file);}catch(error){if(capture&&["ENOENT","ENOTDIR"].includes(error.code))throw changed([relative]);throw error;}
      if(st.isSymbolicLink()){if(rejectLinks)throw new Error("Symlink in managed workspace: "+relative);if(skipped.length<100)skipped.push(relative);continue;}
      if(st.isDirectory()){await visit(file,relative+"/");continue;}
      if(!st.isFile())throw new Error("Unsupported special file: "+relative);
      const folded=relative.normalize("NFC").toLowerCase();
      if(seen.has(folded))throw new Error("Case or Unicode-colliding paths: "+relative);
      seen.add(folded);
      let info;try{info=await fingerprint(file,limits.maxFileBytes);}catch(error){if(capture&&(["ENOENT","ENOTDIR"].includes(error.code)||/^File changed while /.test(error.message)))throw changed([relative]);throw error;}
      if(!info)throw capture?changed([relative]):new Error("File disappeared during scan: "+relative);
      bytes+=info.size;if(bytes>limits.maxBytes)throw new Error("Managed workspace logical budget exceeded");
      entries[relative]=info;
    }
  }
  await visit(root);
  return {entries:ordered(entries),bytes,count:Object.keys(entries).length,skipped,digest:manifestDigest(entries),...(capture?{policy:capture.policy}:{})};
}
export function diffManifests(before,after){
  const changes=[];
  for(const file of [...new Set([...Object.keys(before),...Object.keys(after)])].sort()){
    const from=Object.hasOwn(before,file)?before[file]:null,to=Object.hasOwn(after,file)?after[file]:null;
    if(!equal(from,to))changes.push({file,kind:!from?"added":!to?"deleted":"modified",before:from,after:to});
  }
  return changes;
}
export async function writeJsonAtomic(file,value){
  const temp=file+"."+randomUUID()+".tmp";
  const handle=await open(temp,"wx",0o600);
  try{await handle.writeFile(JSON.stringify(value)+"\n");await handle.sync();}finally{await handle.close();}
  try{await rename(temp,file);}catch(e){await unlink(temp).catch(()=>{});throw e;}
}
async function provisionOnce({source,destination,limits,allowCopy,clone,onProgress}){
  source=await exactRoot(source);
  const parent=await exactRoot(path.dirname(destination));
  destination=path.join(parent,path.basename(destination));
  if(inside(source,destination)||inside(destination,source))throw new Error("Workspace must be outside original project");
  onProgress({phase:"inventory"});
  const baseline=await scanFiles(source,limits,{capturePolicy:true});
  const space=await statfs(parent,{bigint:true});
  await mkdir(destination,{mode:0o700});
  let mode="cow";
  try{
    const pairs=[];
    for(const relative of Object.keys(baseline.entries)){
      const from=await targetPath(source,relative),to=await targetPath(destination,relative,{parents:true});
      const stat=await optionalStat(from);
      if(!stat?.isFile()||stat.isSymbolicLink())throw changed([relative]);
      pairs.push({source:from,destination:to});
    }
    onProgress({phase:"cloning",files:baseline.count,bytes:baseline.bytes});
    try{await clone(pairs);}
    catch(error){
      // A clone error can also mean the source disappeared, not lack of CoW.
      // Only inspect the source again on this exceptional path.
      for(const relative of Object.keys(baseline.entries)){
        try{if(!equal(await fingerprint(await targetPath(source,relative),limits.maxFileBytes),baseline.entries[relative]))throw changed([relative]);}
        catch(failure){if(failure.code==="SNAPSHOT_SOURCE_CHANGED")throw failure;if(["ENOENT","ENOTDIR"].includes(failure.code)||/^File changed while /.test(failure.message))throw changed([relative]);throw failure;}
      }
      if(!allowCopy)throw new Error("Copy-on-Write unavailable. Enable bounded physical copy locally to allow fallback.",{cause:error});
      if(BigInt(baseline.bytes)>space.bavail*space.bsize)throw new Error("Not enough free space for physical copy");
      // Only remove files made inside the new, private destination.
      for(const pair of pairs){if(await optionalStat(pair.destination))await unlink(pair.destination);}
      for(const pair of pairs){try{await copyFile(pair.source,pair.destination,constants.COPYFILE_EXCL);}catch(error){if(["ENOENT","ENOTDIR"].includes(error.code))throw changed([path.relative(source,pair.source).split(path.sep).join("/")]);throw error;}}
      mode="copy";
    }
    for(const relative of Object.keys(baseline.entries))await chmod(await targetPath(destination,relative),baseline.entries[relative].mode);
    onProgress({phase:"verifying",files:baseline.count,bytes:baseline.bytes});
    // Validate the captured bytes against the original manifest. The source
    // is allowed to advance after capture; integration checks changed paths.
    const actual=await scanFiles(destination,limits,{rejectLinks:true,snapshotPolicy:baseline.policy});
    if(actual.digest!==baseline.digest)throw changed(diffManifests(baseline.entries,actual.entries).slice(0,12).map(c=>c.file));
    return {source,destination,baseline,mode,physicalBytes:null};
  }catch(error){await rm(destination,{recursive:true,force:true});throw error;}
}
export async function provisionFileWorkspace({source,destination,limits=DEFAULT_LIMITS,allowCopy=false,clone=cloneFilesStrict,maxAttempts=3,onProgress=()=>{}}){
  if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>3)throw new Error("Invalid snapshot retry limit");
  for(let attempt=1;attempt<=maxAttempts;attempt++){
    try{return await provisionOnce({source,destination,limits,allowCopy,clone,onProgress:status=>onProgress({...status,attempt,maxAttempts})});}
    catch(error){
      if(error.code!=="SNAPSHOT_SOURCE_CHANGED"||attempt===maxAttempts)throw error;
      onProgress({phase:"retrying",attempt,maxAttempts,paths:error.paths??[]});
      await delay(150*attempt);
    }
  }
}
// Integrations are optimistic, file-granular transactions. A durable journal
// outside the project preserves originals and permits explicit crash recovery.
// The user must not modify the same paths from an external process mid-apply.
async function currentAt(root,relative,limits){return fingerprint(await targetPath(root,relative),limits.maxFileBytes);}
async function installFile(fromRoot,toRoot,relative,expected,limits,expectedDestination=null){
  const source=await targetPath(fromRoot,relative),dest=await targetPath(toRoot,relative,{parents:true});
  if(!equal(await fingerprint(source,limits.maxFileBytes),expected))throw new Error("Input differs from reviewed content");
  const temp=path.join(path.dirname(dest),".rootbound-stage-"+randomUUID());
  try{
    await copyFile(source,temp,constants.COPYFILE_EXCL);
    // Windows FlushFileBuffers requires a writable handle, even for an
    // otherwise read-only source. Flush before restoring the final mode.
    await chmod(temp,0o600);
    const staged=await open(temp,"r+");try{await staged.sync();}finally{await staged.close();}
    await chmod(temp,expected.mode);
    if(!equal(await fingerprint(temp,limits.maxFileBytes),expected))throw new Error("Staged content differs from reviewed content");
    if(!equal(await fingerprint(dest,limits.maxFileBytes),expectedDestination))throw new Error("Destination changed during integration: "+relative);
    // New files must never replace a newly created destination. Linking the
    // private staged inode is atomic and does not share it with the worker.
    if(expectedDestination===null)await link(temp,dest);else await rename(temp,dest);
  }finally{await unlink(temp).catch(e=>{if(e.code!=="ENOENT")throw e;});}
}
export async function inspectChangePlan({source,workspace,baseline,limits=DEFAULT_LIMITS}){
  await exactRoot(source);await exactRoot(workspace);
  const current=await scanFiles(workspace,limits,{rejectLinks:true,snapshotPolicy:baseline.policy});
  const frozen=baseline.policy?createPolicyMatcher(baseline.policy):null;
  for(const name of Object.keys(baseline.entries))if(excludedByPolicy(name,limits)||frozen?.excluded(name,false))throw new Error("Snapshot policy conflicts with its original manifest: "+name);
  const changes=diffManifests(baseline.entries,current.entries);
  if(changes.length>1000)throw new Error("Too many changed files for one integration (limit 1000)");
  const conflicts=[];
  for(const change of changes){
    try{if(!equal(await currentAt(source,change.file,limits),change.before))conflicts.push(change.file);}
    catch{conflicts.push(change.file);}
  }
  return {digest:current.digest,changes,conflicts,skipped:current.skipped};
}
export async function previewFileChange({source,workspace,baseline,relative,limits=DEFAULT_LIMITS}){
  await exactRoot(source);await exactRoot(workspace);
  const file=safeFilePath(relative);
  if(excludedByPolicy(file,limits)||baseline.policy&&createPolicyMatcher(baseline.policy).excluded(file,false))throw new Error("File excluded by local policy");
  const before=Object.hasOwn(baseline.entries,file)?baseline.entries[file]:null;
  const after=await currentAt(workspace,file,limits);
  if(equal(before,after))throw new Error("File is unchanged");
  async function excerpt(root,expected){
    if(!expected)return {text:null};
    const target=await targetPath(root,file);
    if(!equal(await fingerprint(target,limits.maxFileBytes),expected))return {text:null,unavailable:"File differs from expected version"};
    const handle=await open(target,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try{
      const buffer=Buffer.alloc(Math.min(expected.size,16000));
      const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
      const slice=buffer.subarray(0,bytesRead);
      if(slice.includes(0))return {text:null,binary:true,size:expected.size};
      const text=new TextDecoder("utf-8",{fatal:true}).decode(slice);
      if(!equal(await fingerprint(target,limits.maxFileBytes),expected))throw new Error("File changed while previewing");
      return {text,truncated:expected.size>bytesRead};
    }catch(error){if(error instanceof TypeError)return {text:null,binary:true,size:expected.size};throw error;}
    finally{await handle.close();}
  }
  return {file,before,after,original:await excerpt(source,before),proposed:await excerpt(workspace,after)};
}
export async function applyChangePlan({source,workspace,baseline,expectedDigest,journal,limits=DEFAULT_LIMITS}){
  const plan=await inspectChangePlan({source,workspace,baseline,limits});
  if(plan.digest!==expectedDigest)throw new Error("Workspace changed since submission");
  if(!plan.changes.length)throw new Error("No changes to integrate");
  if(plan.conflicts.length)throw new Error("Original project changed: "+plan.conflicts.join(", "));
  await mkdir(journal,{mode:0o700});
  const backup=path.join(journal,"backup");await mkdir(backup,{mode:0o700});
  const record={version:1,source,workspace,digest:expectedDigest,changes:plan.changes,status:"prepared",applied:[]};
  const file=path.join(journal,"journal.json");
  // Preserve all original bytes before touching the source, then recheck.
  for(const change of plan.changes)if(change.before)await installFile(source,backup,change.file,change.before,limits);
  await writeJsonAtomic(file,record);
  try{
    for(const change of plan.changes){
      if(!equal(await currentAt(source,change.file,limits),change.before))throw new Error("Original changed during integration: "+change.file);
      // Persist intent before mutation so interrupted writes can be recovered.
      record.status="applying";record.inFlight=change.file;await writeJsonAtomic(file,record);
      if(change.after)await installFile(workspace,source,change.file,change.after,limits,change.before);
      else await unlink(await targetPath(source,change.file));
      record.applied.push(change.file);record.inFlight=null;await writeJsonAtomic(file,record);
    }
    record.status="applied";await writeJsonAtomic(file,record);
    return {digest:plan.digest,changes:plan.changes.length,journal};
  }catch(error){
    try{await rollbackChangePlan({journal,source,limits});}catch(rollback){throw new AggregateError([error,rollback],"Integration failed; recovery required. Backups retained: "+journal);}
    throw error;
  }
}
export async function rollbackChangePlan({journal,source,limits=DEFAULT_LIMITS}){
  const file=path.join(journal,"journal.json"),record=JSON.parse(await readFile(file,"utf8"));
  if(record.version!==1||record.source!==await exactRoot(source)||!["prepared","applying","applied","rolling_back","rolled_back"].includes(record.status))throw new Error("Invalid recovery journal");
  if(record.status==="rolled_back")return {rolledBack:true};
  const affected=new Set([...record.applied,...(record.inFlight?[record.inFlight]:[])]);
  const changes=record.changes.filter(c=>affected.has(c.file)).reverse();
  // Never overwrite unrelated changes made after integration.
  for(const change of changes){
    const current=await currentAt(source,change.file,limits);
    if(!equal(current,change.before)&&!equal(current,change.after))throw new Error("Rollback conflict: "+change.file);
    if(change.before&&!equal(await currentAt(path.join(journal,"backup"),change.file,limits),change.before))throw new Error("Rollback backup is invalid");
  }
  record.status="rolling_back";await writeJsonAtomic(file,record);
  for(const change of changes){
    const current=await currentAt(source,change.file,limits);
    if(equal(current,change.before))continue;
    if(!equal(current,change.after))throw new Error("Rollback conflict: "+change.file);
    if(change.before)await installFile(path.join(journal,"backup"),source,change.file,change.before,limits,change.after);
    else await unlink(await targetPath(source,change.file));
  }
  record.status="rolled_back";await writeJsonAtomic(file,record);
  return {rolledBack:true};
}
export async function verifyIntegrated({source,changes,limits=DEFAULT_LIMITS}){
  for(const c of changes)if(!equal(await currentAt(source,c.file,limits),c.after))return false;
  return true;
}
