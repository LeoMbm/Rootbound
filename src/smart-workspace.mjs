import path from "node:path";
import { constants } from "node:fs";
import { copyFile, mkdir, lstat, chmod, readlink, symlink, realpath, statfs } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveGitExecutable } from "./git-executable.mjs";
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
async function tracked(cwd) {
  const raw = await git(cwd,"ls-tree","-r","-l","-z","HEAD");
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
      // FORCE refuses fallback to physical copying on unsupported filesystems.
      await copyFile(from,to,constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
      await chmod(to,entry.mode==="100755"?0o755:0o644);
    }
  }
  // Populate only the index; preserve cloned file data.
  await git(dest,"read-tree","HEAD");
  await clean(dest);
}

export async function planWorkspace({source,mode="auto",sparse=[]}) {
  const root=await realpath(await text(source,"rev-parse","--show-toplevel"));
  if (!["auto","readonly","sparse","cow","full"].includes(mode)) throw new Error("Unknown workspace mode");
  if (mode==="readonly") return {root,mode,trackedBytes:0,trackedFiles:0};
  const entries=await tracked(root);
  const selected=mode==="auto" ? (sparse.length?"sparse":"cow") : mode;
  if (selected==="sparse" && !sparse.length) throw new Error("Sparse mode requires directories");
  const dirs=sparse.map(safeRelative);
  for (const dir of dirs) {
    if (!entries.some(e=>e.relative.startsWith(dir+"/"))) throw new Error("Sparse directory not found in HEAD: "+dir);
  }
  // Cone mode includes root-level files and immediate files of parent directories.
  const included=selected==="sparse" ? entries.filter(e=>!e.relative.includes("/") || dirs.some(d=>e.relative.startsWith(d+"/") || d.startsWith(path.posix.dirname(e.relative)+"/"))) : entries;
  const bytes=included.reduce((sum,e)=>sum+e.size,0);
  return {root,mode:selected,trackedBytes:bytes,trackedFiles:included.length};
}

// Local operator API. Does not grant Rootbound/Codex trust or modify the source.
export async function createSmartWorkspace({source,destination,branch,mode="auto",sparse=[],maxBytes=null}) {
  const plan=await planWorkspace({source,mode,sparse});
  if (plan.mode==="readonly") return {...plan,path:plan.root,created:false};
  if (typeof branch!=="string" || !/^rootbound-teams\/[a-zA-Z0-9][a-zA-Z0-9._/-]{0,100}$/.test(branch)) throw new Error("Use a rootbound-teams/ branch");
  await git(plan.root,"check-ref-format","--branch",branch);
  if (!destination) throw new Error("Workspace destination required");
  const parent=await realpath(path.dirname(path.resolve(destination)));
  const dest=path.join(parent,path.basename(destination));
  if (within(plan.root,dest) || within(dest,plan.root)) throw new Error("Use a sibling or external workspace, not a nested project");
  await missing(dest);
  if (maxBytes!==null && (!Number.isSafeInteger(maxBytes) || maxBytes<0 || plan.trackedBytes>maxBytes)) throw new Error("Tracked logical storage budget exceeded");
  const free=await statfs(parent,{bigint:true});
  if (plan.mode!=="cow" && BigInt(plan.trackedBytes)>free.bavail*free.bsize) throw new Error("Insufficient free space");
  const base=await text(plan.root,"rev-parse","HEAD");
  if (plan.mode==="cow") {
    // Untracked files are deliberately excluded; reject tracked modifications.
    if ((await git(plan.root,"status","--porcelain=v1","-z","--untracked-files=no")).length) throw new Error("Commit tracked changes before cloning");
  }
  await git(plan.root,"-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),"worktree","add","--no-checkout","-b",branch,"--",dest,base);
  try {
    if (plan.mode==="cow") {
      await cloneTracked(plan.root,dest,await tracked(plan.root));
    } else if (plan.mode==="sparse") {
      await git(dest,"sparse-checkout","set","--cone","--",...sparse);
      await git(dest,"read-tree","-mu","HEAD");
      await clean(dest);
    } else {
      await git(dest,"read-tree","-mu","HEAD");
      await clean(dest);
    }
    if (await text(dest,"rev-parse","HEAD")!==base) throw new Error("Workspace base changed");
    return {...plan,path:dest,branch,base,created:true,physicalBytes:null};
  } catch (error) {
    // Remove only the worktree this call just created. Retain its branch if
    // cleanup fails; do not silently delete any user work.
    try {
      await git(plan.root,"worktree","remove","--force","--",dest);
      await git(plan.root,"branch","-d",branch);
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
  if (await realpath(common)!==await realpath(await text(dest,"rev-parse","--path-format=absolute","--git-common-dir"))) throw new Error("Not a worktree of source");
  // Include ignored build artefacts in the refusal, rather than silently deleting them.
  if ((await git(dest,"status","--porcelain=v1","-z","--untracked-files=all","--ignored")).length) throw new Error("Remove or preserve workspace changes and ignored files first");
  await git(root,"merge-base","--is-ancestor",await text(dest,"rev-parse","HEAD"),"HEAD");
  await git(root,"worktree","remove","--",dest);
  return {removed:true,branchRetained:branch};
}
