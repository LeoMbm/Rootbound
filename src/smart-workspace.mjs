import path from "node:path";
import { mkdir, lstat, chmod, readlink, symlink, realpath, statfs, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveGitExecutable } from "./git-executable.mjs";
import { cloneFilesStrict } from "./strict-file-clone.mjs";
import { createIsolatedGit,listIsolatedWorkspaces,removeIsolatedGit } from "./isolated-workspace.mjs";
const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec(await resolveGitExecutable(), ["-C",cwd,...args], {
  encoding:"buffer", timeout:120_000, maxBuffer:64*1024*1024, windowsHide:true,
})).stdout;
const text = async (cwd,...args) => (await git(cwd,...args)).toString("utf8").trim();
const within = (root, candidate) => {
  const relative = path.relative(root,candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(".."+path.sep) && !path.isAbsolute(relative));
};
async function missing(target) {
  try { await lstat(target); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new Error("Destination already exists");
}
function safeRelative(value) {
  if (!value || value.includes("\\") || path.isAbsolute(value) || value.split("/").some(part=>!part || [".","..",".git"].includes(part.toLowerCase()))) {
    throw new Error("Unsupported Git path in managed workspace");
  }
  return value;
}
async function tracked(cwd, revision="HEAD") {
  const raw = await git(cwd,"ls-tree","-r","-l","-z",revision);
  return raw.toString("utf8").split("\0").filter(Boolean).map(entry => {
    const tab=entry.indexOf("\t");
    const [mode,type,sha,size]=entry.slice(0,tab).trim().split(/\s+/);
    const relative=safeRelative(entry.slice(tab+1));
    if (type !== "blob" || !["100644","100755","120000"].includes(mode) || !/^\d+$/.test(size)) throw new Error("Managed workspace requires ordinary tracked files (no submodules)");
    return {mode,sha,size:Number(size),relative};
  });
}
async function clean(cwd) {
  if ((await git(cwd,"status","--porcelain=v1","-z","--untracked-files=all")).length) throw new Error("Workspace is not clean");
}
async function cloneTracked(source,dest,entries) {
  const files = [];
  for (const entry of entries) {
    const from=path.join(source,entry.relative), to=path.join(dest,entry.relative);
    // Do not traverse symlink ancestors in the source checkout.
    if (!within(source,await realpath(path.dirname(from)))) throw new Error("Tracked source escapes project");
    await mkdir(path.dirname(to),{recursive:true});
    const info=await lstat(from);
    if (entry.mode==="120000") {
      if (!info.isSymbolicLink()) throw new Error("Tracked symlink differs from index");
      await symlink(await readlink(from),to);
    } else {
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Tracked file differs from index");
      files.push({ source: from, destination: to, mode: entry.mode });
    }
  }
  await cloneFilesStrict(files);
  for (const file of files) await chmod(file.destination,file.mode==="100755"?0o755:0o644);
  // Populate only the index; preserve cloned file data.
  await git(dest,"read-tree","HEAD");
  await clean(dest);
}

export async function planWorkspace({source,mode="auto",sparse=[]}) {
  if (!["auto","readonly","sparse","cow","full"].includes(mode)) throw new Error("Unknown workspace mode");
  if (mode==="readonly"){const root=await realpath(source);if(!(await lstat(root)).isDirectory())throw new Error("Project is not a directory");return {root,mode,trackedBytes:0,trackedFiles:0};}
  const root=await realpath(await text(source,"rev-parse","--show-toplevel"));
  const base=await text(root,"rev-parse","HEAD");
  const entries=await tracked(root,base);
  const selected=mode==="auto" ? (sparse.length?"sparse":"cow") : mode;
  if (selected==="sparse" && !sparse.length) throw new Error("Sparse mode requires directories");
  const dirs=sparse.map(safeRelative);
  for (const dir of dirs) {
    if (!entries.some(e=>e.relative.startsWith(dir+"/"))) throw new Error("Sparse directory not found in HEAD: "+dir);
  }
  // Cone mode includes root-level files and immediate files of parent directories.
  const included=selected==="sparse" ? entries.filter(e=>!e.relative.includes("/") || dirs.some(d=>e.relative.startsWith(d+"/") || d.startsWith(path.posix.dirname(e.relative)+"/"))) : entries;
  const bytes=included.reduce((sum,e)=>sum+e.size,0);
  return {root,base,mode:selected,trackedBytes:bytes,trackedFiles:included.length};
}

// Local operator API. Does not grant Rootbound/Codex trust or modify the source.
export async function createSmartWorkspace({source,destination,branch,mode="auto",sparse=[],maxBytes=null,teamMaxBytes=null,layout="isolated"}) {
  const plan=await planWorkspace({source,mode,sparse});
  if (plan.mode==="readonly") return {...plan,path:plan.root,created:false};
  if(!["isolated","linked"].includes(layout))throw new Error("Invalid Git workspace layout");
  if (typeof branch!=="string" || !/^rootbound-teams\/[a-zA-Z0-9][a-zA-Z0-9._/-]{0,100}$/.test(branch)) throw new Error("Use a rootbound-teams/ branch");
  await git(plan.root,"check-ref-format","--branch",branch);
  if (!destination) throw new Error("Workspace destination required");
  const parent=await realpath(path.dirname(path.resolve(destination)));
  const dest=path.join(parent,path.basename(destination));
  if (within(plan.root,dest) || within(dest,plan.root)) throw new Error("Use a sibling or external workspace, not a nested project");
  await missing(dest);
  if (maxBytes!==null && (!Number.isSafeInteger(maxBytes) || maxBytes<0 || plan.trackedBytes>maxBytes)) throw new Error("Tracked logical storage budget exceeded");
  if(teamMaxBytes!==null) {
    if(!Number.isSafeInteger(teamMaxBytes)||teamMaxBytes<0)throw new Error("Invalid team storage budget");
    const parts=branch.split("/");
    if(parts.length<3)throw new Error("Team budget requires rootbound-teams/TEAM/WORKSPACE branch names");
    const prefix="refs/heads/"+parts.slice(0,2).join("/")+"/";
    const records=(await git(plan.root,"worktree","list","--porcelain","-z")).toString("utf8").split("\0");
    let current=null,total=0;
    for(const record of records){
      if(record.startsWith("worktree "))current=record.slice(9);
      if(record.startsWith("branch "+prefix)&&current){
        const info=await inspectWorkspace(current);
        if(info.truncated)throw new Error("Cannot verify team logical storage budget: inspection limit reached");
        total+=info.logicalBytes;
      }
    }
    for(const record of await listIsolatedWorkspaces(plan.root,{text})){
      if(!("refs/heads/"+record.branch).startsWith(prefix))continue;
      const info=await inspectWorkspace(record.destination);
      if(info.truncated)throw new Error("Cannot verify team logical storage budget: inspection limit reached");
      total+=info.logicalBytes;
    }
    if(total+plan.trackedBytes>teamMaxBytes)throw new Error("Team logical storage budget exceeded");
  }
  const free=await statfs(parent,{bigint:true});
  if (plan.mode!=="cow" && BigInt(plan.trackedBytes)>free.bavail*free.bsize) throw new Error("Insufficient free space");
  const base=plan.base;
  if(await text(plan.root,"rev-parse","HEAD")!==base)throw new Error("Source HEAD changed during planning");
  if (plan.mode==="cow") {
    // Untracked files are deliberately excluded; reject tracked modifications.
    if ((await git(plan.root,"status","--porcelain=v1","-z","--untracked-files=no")).length) throw new Error("Commit tracked changes before cloning");
  }
  let isolated=null;
  if(layout==="isolated")isolated=await createIsolatedGit({source:plan.root,destination:dest,branch,base,git,text});
  else await git(plan.root,"-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),"worktree","add","--no-checkout","-b",branch,"--",dest,base);
  try {
    if (plan.mode==="cow") {
      await cloneTracked(plan.root,dest,await tracked(plan.root,base));
      if(await text(plan.root,"rev-parse","HEAD")!==base)throw new Error("Source HEAD changed during cloning");
    } else if (plan.mode==="sparse") {
      await git(dest,"sparse-checkout","set","--cone","--",...sparse);
      await git(dest,"read-tree","-mu","HEAD");
      await clean(dest);
    } else {
      await git(dest,"read-tree","-mu","HEAD");
      await clean(dest);
    }
    if (await text(dest,"rev-parse","HEAD")!==base) throw new Error("Workspace base changed");
    return {...plan,path:dest,branch,base,created:true,layout,physicalBytes:null};
  } catch (error) {
    // Remove only the worktree this call just created. Retain its branch if
    // cleanup fails; do not silently delete any user work.
    try {
      if(isolated)await isolated.cleanup();
      else {
        await git(plan.root,"worktree","remove","--force","--",dest);
        await git(plan.root,"branch","-d",branch);
      }
    } catch (cleanup) {
      throw new AggregateError([error,cleanup],"Workspace creation failed; inspect retained worktree and branch");
    }
    throw error;
  }
}
export async function removeSmartWorkspace({source,destination}) {
  const root=await realpath(await text(source,"rev-parse","--show-toplevel"));
  const dest=await realpath(destination);
  if (within(root,dest) || within(dest,root)) throw new Error("Refusing to remove source or nested project");
  const branch=await text(dest,"symbolic-ref","--short","HEAD");
  if (!branch.startsWith("rootbound-teams/")) throw new Error("Not a Teams branch");
  const common=await text(root,"rev-parse","--path-format=absolute","--git-common-dir");
  const linked=await realpath(common)===await realpath(await text(dest,"rev-parse","--path-format=absolute","--git-common-dir"));
  // Include ignored build artefacts in the refusal, rather than silently deleting them.
  if ((await git(dest,"status","--porcelain=v1","-z","--untracked-files=all","--ignored")).length) throw new Error("Remove or preserve workspace changes and ignored files first");
  if(!linked)return removeIsolatedGit({source:root,destination:dest,branch,git,text});
  await git(root,"merge-base","--is-ancestor",await text(dest,"rev-parse","HEAD"),"HEAD");
  await git(root,"worktree","remove","--",dest);
  return {removed:true,branchRetained:branch};
}

export async function inspectWorkspace(workspace,{maxEntries=200000}={}) {
  if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>1000000)throw new Error("Invalid inspection limit");
  const root=await realpath(workspace);
  let entries=0,logicalBytes=0,allocatedBytes=0,allocationKnown=true,truncated=false;
  const stack=[root];
  while(stack.length&&!truncated){
    const directory=stack.pop();
    for(const entry of await readdir(directory,{withFileTypes:true})){
      if(entry.name===".git")continue;
      if(++entries>maxEntries){truncated=true;break;}
      const item=path.join(directory,entry.name);
      const info=await lstat(item);
      if(info.isDirectory()&&!info.isSymbolicLink()){stack.push(item);continue;}
      if(!info.isFile()&&!info.isSymbolicLink())continue;
      logicalBytes+=info.size;
      if(Number.isFinite(info.blocks))allocatedBytes+=info.blocks*512;
      else allocationKnown=false;
    }
  }
  const fs=await statfs(root,{bigint:true});
  return {root,entries:Math.min(entries,maxEntries),logicalBytes,allocatedBytes:allocationKnown?allocatedBytes:null,uniquePhysicalBytes:null,freeVolumeBytes:(fs.bavail*fs.bsize).toString(),truncated};
}
export function dependencyInstallArgs(method="clone") {
  if(!["clone","auto"].includes(method))throw new Error("Dependency method must be clone or explicitly selected auto");
  return ["install","--frozen-lockfile","--ignore-scripts","--package-import-method="+method];
}
export async function installWorkspaceDependencies(workspace,method="clone") {
  const root=await realpath(workspace);
  const branch=await text(root,"symbolic-ref","--short","HEAD");
  if(!branch.startsWith("rootbound-teams/"))throw new Error("Dependency setup requires a Teams branch");
  if(!(await lstat(path.join(root,"pnpm-lock.yaml"))).isFile())throw new Error("Workspace does not contain a pnpm lockfile");
  if(process.platform==="win32")throw new Error("Use pnpm manually on Windows");
  const {stdout,stderr}=await exec("pnpm",dependencyInstallArgs(method),{cwd:root,timeout:600000,maxBuffer:4*1024*1024});
  return {method,stdout,stderr,storage:await inspectWorkspace(root)};
}
