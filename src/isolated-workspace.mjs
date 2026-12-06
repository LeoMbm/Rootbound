import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir,readFile,writeFile,realpath,readdir,lstat,rm,unlink } from "node:fs/promises";

// Independent index and refs, read-only borrowing of source objects. The pin
// keeps the base and its entire reachable history alive across source Git GC.
export async function createIsolatedGit({source,destination,branch,base,git,text}) {
  const common=await realpath(await text(source,"rev-parse","--path-format=absolute","--git-common-dir"));
  const objects=await realpath(path.join(common,"objects"));
  try {
    await lstat(path.join(objects,"info","alternates"));
    throw new Error("Cannot borrow from a source that already borrows Git objects");
  } catch(error){if(error.code!=="ENOENT")throw error;}
  if(/[\r\n]/.test(objects))throw new Error("Unsupported Git object path");
  const token=randomUUID();
  const pin="refs/rootbound-teams/pins/"+token;
  const registry=path.join(common,"rootbound-teams");
  const manifest=path.join(registry,token+".json");
  let created=false,pinned=false,registered=false;
  async function cleanup(){
    // Only delete a directory this call created, never a pre-existing path.
    if(created)await rm(destination,{recursive:true,force:true});
    if(pinned)await git(source,"update-ref","-d",pin,base);
    if(registered)await unlink(manifest);
  }
  try{
    await git(source,"update-ref",pin,base,"0".repeat(base.length));pinned=true;
    await mkdir(destination,{mode:0o700});created=true;
    await git(destination,"init","--quiet","--template=");
    // Match the source object format (the current preview accepts SHA-1).
    if((await text(destination,"rev-parse","--show-object-format"))!==(await text(source,"rev-parse","--show-object-format")))throw new Error("Source Git object format differs from the isolated workspace");
    const alternate=process.platform==="win32"?objects.replaceAll("\\","/"):objects;
    await writeFile(path.join(destination,".git","objects","info","alternates"),alternate+"\n",{flag:"wx",mode:0o600});
    await git(destination,"symbolic-ref","HEAD","refs/heads/"+branch);
    await git(destination,"update-ref","refs/heads/"+branch,base);
    for(const [key,value] of [["rootbound.teamsSource",source],["rootbound.teamsPin",pin],["rootbound.teamsBase",base]])await git(destination,"config","--local",key,value);
    for(const key of ["user.name","user.email"]){
      let value;
      try{value=await text(source,"config","--get",key);}catch{continue;}
      if(value)await git(destination,"config","--local",key,value);
    }
    await mkdir(registry,{recursive:true,mode:0o700});
    await writeFile(manifest,JSON.stringify({version:1,source,destination,branch,base,pin},null,2)+"\n",{flag:"wx",mode:0o600});registered=true;
    return {cleanup,pin};
  }catch(error){
    try{await cleanup();}catch(failure){throw new AggregateError([error,failure],"Isolated workspace setup failed; inspect retained pin or directory");}
    throw error;
  }
}

export async function listIsolatedWorkspaces(source,{text}) {
  const common=await realpath(await text(source,"rev-parse","--path-format=absolute","--git-common-dir"));
  const registry=path.join(common,"rootbound-teams");
  let entries;
  try{entries=await readdir(registry,{withFileTypes:true});}catch(error){if(error.code==="ENOENT")return [];throw error;}
  const result=[];
  for(const entry of entries){
    if(!entry.isFile()||!/^[a-f0-9-]{36}\.json$/.test(entry.name))continue;
    const record=JSON.parse(await readFile(path.join(registry,entry.name),"utf8"));
    if(record.version!==1||record.source!==source||record.pin!=="refs/rootbound-teams/pins/"+entry.name.slice(0,-5)||typeof record.destination!=="string"||!path.isAbsolute(record.destination)||typeof record.branch!=="string")throw new Error("Invalid isolated workspace registry entry");
    result.push({...record,manifest:path.join(registry,entry.name)});
  }
  return result;
}

export async function removeIsolatedGit({source,destination,branch,git,text}) {
  const record=(await listIsolatedWorkspaces(source,{text})).find(r=>r.destination===destination&&r.branch===branch);
  if(!record)throw new Error("No matching isolated workspace registration");
  if(await realpath(await text(destination,"rev-parse","--show-toplevel"))!==destination)throw new Error("Not the exact workspace root");
  const common=await realpath(await text(destination,"rev-parse","--path-format=absolute","--git-common-dir"));
  if(common!==await realpath(path.join(destination,".git")))throw new Error("Workspace Git metadata is not independent");
  if(await text(destination,"config","--local","--get","rootbound.teamsPin")!==record.pin)throw new Error("Workspace pin differs from registry");
  if(await text(source,"rev-parse",record.pin)!==record.base)throw new Error("Source pin differs from registered base");
  const commit=await text(destination,"rev-parse","HEAD");
  await git(source,"merge-base","--is-ancestor",commit,"HEAD");
  const refs=(await text(destination,"for-each-ref","--format=%(refname)")).split("\n").filter(Boolean);
  if(refs.some(ref=>ref!=="refs/heads/"+branch))throw new Error("Preserve additional workspace refs before removing it");
  // A changed branch must also exist in the source so its named history is
  // retained. Unchanged workspaces need only the already-merged base.
  if(commit!==record.base){
    const retained=await text(source,"rev-parse","refs/heads/"+branch);
    await git(source,"merge-base","--is-ancestor",commit,retained);
  }
  await rm(destination,{recursive:true,force:false});
  await git(source,"update-ref","-d",record.pin,record.base);
  await unlink(record.manifest);
  return {removed:true,branchRetained:commit!==record.base,layout:"isolated"};
}
