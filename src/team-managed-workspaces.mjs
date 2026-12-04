import path from "node:path";
import { mkdir,lstat,realpath,rm,readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createCommandScheduler } from "./team-scheduler.mjs";
import { DEFAULT_LIMITS,inside,safeFilePath,provisionFileWorkspace,inspectChangePlan,applyChangePlan,rollbackChangePlan,verifyIntegrated,scanFiles,previewFileChange } from "./team-file-workspace.mjs";
import { ensureExactProjectTrust,removeExactProjectTrust,resolveCodexConfigPath } from "./trust-config.mjs";
import { registerProject,projectRefForRoot,resolveProjectRoot } from "./project-registry.mjs";
import { loadConnectionRegistry,getConnection } from "./connection-registry.mjs";
import { resolveConnectionPaths } from "./connection-paths.mjs";
import { grantConnectionProjectAccess,revokeConnectionProjectAccess } from "./connection-project-access.mjs";
import { withRuntimeMutationLock } from "./runtime-mutation-lock.mjs";

const same=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
async function exactDirectory(root){
  const stat=await lstat(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!same(await realpath(root),root))throw new Error("Managed directory changed or is a symlink");
  return {dev:String(stat.dev),ino:String(stat.ino)};
}
function sameDirectory(a,b){return a.dev===b.dev&&a.ino===b.ino;}
function validatePolicy(p){
  if(!p||p.version!==1||typeof p.enabled!=="boolean"||typeof p.source!=="string"||typeof p.parent!=="string"||
    !path.isAbsolute(p.source)||!path.isAbsolute(p.parent)||inside(p.source,p.parent)||inside(p.parent,p.source)||
    !Number.isSafeInteger(p.maxWorkspaces)||p.maxWorkspaces<1||p.maxWorkspaces>16||
    !Number.isSafeInteger(p.maxTotalBytes)||p.maxTotalBytes<1||
    !Number.isSafeInteger(p.limits?.maxBytes)||p.limits.maxBytes<1||
    !Number.isSafeInteger(p.limits?.maxFiles)||p.limits.maxFiles<1||
    !Number.isSafeInteger(p.limits?.maxFileBytes)||p.limits.maxFileBytes<1||
    (p.limits.exclude!==undefined&&(!Array.isArray(p.limits.exclude)||p.limits.exclude.length>100)))throw new Error("Invalid local managed workspace policy");
  for(const entry of p.limits.exclude??[])safeFilePath(entry);
  return p;
}
export async function enableManagedPolicy({teams,store,access,source,allowCopy,autoClean,maxBytes,maxWorkspaces,maxTotalBytes,exclude=[],allowUiExclusions}){
  if(!access?.enforced||!access.connectionId)throw new Error("Use a saved scoped Rootbound connection");
  const resolved=await resolveProjectRoot(source),root=resolved.root,ref=projectRefForRoot(root);
  const registered=store.getProject(ref);
  if(!registered?.trusted||!access.projectRefs.includes(ref))throw new Error("Connect and trust this project before enabling Teams");
  const old=teams.workspacePolicy(access.connectionId,ref);
  const parent=path.join(path.dirname(root),".rootbound-teams-"+ref.slice(8)+"-"+access.connectionId.slice(-12));
  if(old){
    if(old.source!==root||old.parent!==parent||!sameDirectory(await exactDirectory(parent),old.parentIdentity))throw new Error("Existing managed workspace parent changed; inspect it locally");
  }else await mkdir(parent,{mode:0o700});
  const policy=validatePolicy({version:1,enabled:true,source:root,parent,parentIdentity:await exactDirectory(parent),sourceIdentity:await exactDirectory(root),
    allowCopy:allowCopy??old?.allowCopy??false,autoClean:autoClean??old?.autoClean??true,allowUiExclusions:allowUiExclusions??old?.allowUiExclusions??false,maxWorkspaces:maxWorkspaces??old?.maxWorkspaces??8,maxTotalBytes:maxTotalBytes??old?.maxTotalBytes??16*1024**3,limits:{...DEFAULT_LIMITS,...old?.limits,maxBytes:maxBytes??old?.limits?.maxBytes??DEFAULT_LIMITS.maxBytes,exclude:[...new Set([...(old?.limits?.exclude??[]),...exclude.map(safeFilePath)])]}});
  teams.setWorkspacePolicy(access.connectionId,ref,policy);
  return {projectRef:ref,...policy};
}

export function createManagedWorkspaceService({teams,store,paths,projectAccessProvider,env=process.env,clone,lock=fn=>withRuntimeMutationLock(paths,fn),trust=ensureExactProjectTrust,untrust=removeExactProjectTrust,grant=grantConnectionProjectAccess,revoke=revokeConnectionProjectAccess,provisionConcurrency=2,onTiming=()=>{}}){
  let queue=Promise.resolve();
  const captureSlots=createCommandScheduler({concurrency:provisionConcurrency,queueLimit:32,onTiming:(stage,ms)=>onTiming("workspaceQueue",ms)});
  const captures=new Set(),drainWaiters=new Set();
  let closing=false;
  function serialized(fn){
    const operation=queue.then(()=>lock(fn));
    queue=operation.catch(()=>{});
    return operation;
  }
  async function currentPolicy(main){
    const access=await projectAccessProvider();
    if(!access?.enforced||!access.projectRefs.includes(main.projectRef))throw new Error("Source project is not authorized");
    const p=teams.workspacePolicy(access.connectionId,main.projectRef);
    if(!p?.enabled)return null;
    validatePolicy(p);
    if(!same(main.root,p.source)||!sameDirectory(await exactDirectory(p.source),p.sourceIdentity)||!sameDirectory(await exactDirectory(p.parent),p.parentIdentity))throw new Error("Approved project or workspace parent has changed");
    return {policy:p,access};
  }
  async function connectionPaths(connectionId){
    const registry=await loadConnectionRegistry({paths});
    const connection=getConnection(registry,connectionId);
    if(!connection)throw new Error("Managed workspace connection no longer exists");
    return resolveConnectionPaths({paths,connection});
  }
  function validateRecord(record,main,policy,access){
    if(!record||record.connection!==access.connectionId||record.projectRef!==main.projectRef||
      record.root!==path.join(policy.parent,record.taskId)||record.source!==policy.source||
      record.workspaceRef!==projectRefForRoot(record.root))throw new Error("Managed workspace registration mismatch");
  }
  async function recordFor(main,task,{metadataOnly=false}={}){
    const context=await currentPolicy(main);
    if(!context)throw new Error("Managed workspace permission is disabled");
    const record=metadataOnly?teams.managedWorkspaceMeta(task.id):teams.managedWorkspace(task.id);
    validateRecord(record,main,context.policy,context.access);
    if(record.status!=="ready"||task.workspace&&task.workspace!==record.workspaceRef)throw new Error("Managed workspace not ready");
    if(!sameDirectory(await exactDirectory(record.root),record.rootIdentity))throw new Error("Managed workspace root was replaced");
    if(!context.access.projectRefs.includes(record.workspaceRef)||!store.getProject(record.workspaceRef)?.trusted)throw new Error("Managed workspace authorization revoked");
    return {...context,record,limits:record.snapshotLimits??context.policy.limits};
  }
  async function ensureRegistration(record,access){
    const cpaths=await connectionPaths(access.connectionId);
    await trust(record.root,{configPath:resolveCodexConfigPath({env}),backupsDir:paths.backupsDir});
    // Rootbound exact-root registration (not a user-controlled arbitrary path).
    const registered=await registerProject(store,record.root,{trusted:true});
    if(registered.projectRef!==record.workspaceRef||!same(registered.root,record.root))throw new Error("Managed workspace resolved to a different project");
    await grant({paths:cpaths,projectRef:record.workspaceRef,seedProjectRefs:access.projectRefs});
  }
  return {
    async enabled(main){return !!await currentPolicy(main);},
    async check(main,task){await recordFor(main,task,{metadataOnly:true});},
    async appendExclusion(main,relative){
      return serialized(async()=>{
        const context=await currentPolicy(main);
        if(!context?.policy.allowUiExclusions)throw new Error("Locally enable UI exclusions with rootbound teams enable PROJECT --allow-ui-exclusions");
        const {policy,access}=context;
        const updated=validatePolicy({...policy,limits:{...policy.limits,exclude:[...new Set([...(policy.limits.exclude??[]),safeFilePath(relative)])]}});
        teams.setWorkspacePolicy(access.connectionId,main.projectRef,updated);
        return {exclude:updated.limits.exclude,futureWorkspacesOnly:true};
      });
    },
    async provision(main,task,onProgress=()=>{},signal){
      if(closing)throw new Error("Workspace service is closing");
      if(captures.has(task.id))throw new Error("Workspace provisioning already in progress");
      captures.add(task.id);
      let release,record;
      try{
        release=await captureSlots.acquire({key:main.projectRef,signal});
        // Reserve budget and exact destination under the short mutation lock.
        // Never hold that lock while hashing or copying project files.
        const reserved=await serialized(async()=>{
          const context=await currentPolicy(main);
          if(!context)throw new Error("Enable automatic workspaces once locally: rootbound teams enable PROJECT");
          const {policy,access}=context;
          const previous=teams.managedWorkspace(task.id);
          if(previous){
            validateRecord(previous,main,policy,access);
            if(previous.status!=="ready")throw new Error("Previous managed workspace setup was interrupted; inspect with rootbound teams status and recover locally");
            if(!sameDirectory(await exactDirectory(previous.root),previous.rootIdentity))throw new Error("Managed workspace root was replaced");
            if(!access.projectRefs.includes(previous.workspaceRef)||!store.getProject(previous.workspaceRef)?.trusted)throw new Error("Managed workspace access revoked");
            return {existing:previous};
          }
          const retained=teams.managedWorkspaceMetas(access.connectionId,main.projectRef).filter(r=>r.status!=="cleaned");
          if(retained.length>=policy.maxWorkspaces)throw new Error("Managed workspace count limit reached");
          const used=retained.reduce((sum,e)=>sum+(e.baselineBytes??e.reservationBytes??policy.limits.maxBytes),0);
          if(used>=policy.maxTotalBytes)throw new Error("Managed workspace total logical budget reached");
          const root=path.join(policy.parent,task.id),workspaceRef=projectRefForRoot(root);
          const snapshotLimits={...policy.limits,maxBytes:Math.min(policy.limits.maxBytes,policy.maxTotalBytes-used)};
          const reservation={taskId:task.id,connection:access.connectionId,projectRef:main.projectRef,workspaceRef,source:policy.source,root,status:"provisioning",createdAt:Date.now(),snapshotLimits};
          teams.saveManagedWorkspace(reservation);
          return {reservation,allowCopy:policy.allowCopy};
        });
        if(reserved.existing)return reserved.existing;
        record=reserved.reservation;
        if(signal?.aborted)throw signal.reason??new Error("Provisioning cancelled");
        const beforeCapture=await currentPolicy(main);
        if(!beforeCapture)throw new Error("Managed workspace permission was revoked before capture");
        validateRecord(record,main,beforeCapture.policy,beforeCapture.access);
        const begin=performance.now();
        let created;
        try{
          created=await provisionFileWorkspace({source:record.source,destination:record.root,allowCopy:reserved.allowCopy,limits:record.snapshotLimits,onProgress,...(clone?{clone}:{})});
        }finally{try{onTiming("workspaceCapture",performance.now()-begin);}catch{}}
        const rootIdentity=await exactDirectory(record.root);
        // Keep a durable completed capture even if authorization was revoked
        // while copying. No access is granted until the final revalidation.
        record={...record,baseline:created.baseline,mode:created.mode,rootIdentity,status:"registering"};
        return await serialized(async()=>{
          teams.saveManagedWorkspace(record);
          onProgress({phase:"registering"});
          const again=await currentPolicy(main);
          if(!again)throw new Error("Managed workspace permission was revoked");
          validateRecord(record,main,again.policy,again.access);
          if(!sameDirectory(await exactDirectory(record.root),rootIdentity))throw new Error("Managed workspace root was replaced");
          if(closing||signal?.aborted)throw signal?.reason??new Error("Provisioning cancelled before registration");
          await ensureRegistration(record,again.access);
          record.status="ready";teams.saveManagedWorkspace(record);
          return record;
        });
      }catch(error){
        if(record){
          // Do not remove a partial or unexpected directory. An unused
          // reservation can be dropped, with the original error preserved.
          await serialized(async()=>{
            let absent=false;try{await lstat(record.root);}catch(e){if(e.code==="ENOENT")absent=true;}
            if(absent&&record.status==="provisioning")teams.forgetManagedReservation(task.id,record.workspaceRef);
            else teams.saveManagedWorkspace({...record,error:String(error.message).slice(0,1000)});
          });
        }
        throw error;
      }finally{
        release?.();captures.delete(task.id);
        if(!captures.size){for(const wake of drainWaiters)wake();drainWaiters.clear();}
      }
    },
    provisioningCapacity(){return captureSlots.snapshot();},
    async close(){closing=true;captureSlots.close();if(captures.size)await new Promise(resolve=>drainWaiters.add(resolve));await queue;},
    async plan(main,task){
      const {record,limits}=await recordFor(main,task);
      const plan=await inspectChangePlan({source:record.source,workspace:record.root,baseline:record.baseline,limits});
      return {...plan,mode:record.mode,baselineSkipped:record.baseline.skipped,integrated:record.integration?.status==="applied"&&record.integration.digest===plan.digest,
        journalStatus:record.integration?.status??null};
    },
    async preview(main,task,relative){
      const {record,limits}=await recordFor(main,task);
      return previewFileChange({source:record.source,workspace:record.root,baseline:record.baseline,relative,limits});
    },
    async submit(main,task){
      const plan=await this.plan(main,task);
      if(!plan.changes.length)throw new Error("No changed files to submit");
      return plan;
    },
    async integrate(main,task,expectedDigest){
      return serialized(async()=>{
        const {record,limits}=await recordFor(main,task);
        if(task.submission_digest!==expectedDigest)throw new Error("Integration requires the reviewed submission digest");
        if(record.integration?.status==="applying")throw new Error("Interrupted integration requires local recovery");
        if(record.integration?.status==="applied"){
          if(record.integration.digest!==expectedDigest)throw new Error("Previous integration must be recovered first");
          if(!await verifyIntegrated({source:record.source,changes:record.integration.changes,limits}))throw new Error("Integrated files have changed; inspect before retrying");
          return {alreadyIntegrated:true,digest:expectedDigest,changes:record.integration.changes.length};
        }
        const plan=await inspectChangePlan({source:record.source,workspace:record.root,baseline:record.baseline,limits});
        if(plan.digest!==expectedDigest||plan.conflicts.length)throw new Error("Submission changed or original has conflicts: "+plan.conflicts.join(", "));
        const journalParent=path.join(paths.stateDir,"team-integrations");await mkdir(journalParent,{recursive:true,mode:0o700});
        await exactDirectory(journalParent);
        const journal=path.join(journalParent,randomUUID());
        record.integration={status:"applying",digest:expectedDigest,journal,changes:plan.changes};
        teams.saveManagedWorkspace(record);
        try{
          const applied=await applyChangePlan({source:record.source,workspace:record.root,baseline:record.baseline,expectedDigest,journal,limits});
          record.integration.status="applied";teams.saveManagedWorkspace(record);
          return {...applied,journal:undefined};
        }catch(error){
          // A successful internal rollback is recorded; any ambiguous crash
          // stays in applying state and blocks further writes.
          try{
            const j=JSON.parse(await readFile(path.join(journal,"journal.json"),"utf8"));
            if(j.status==="rolled_back"){record.integration.status="rolled_back";teams.saveManagedWorkspace(record);}
          }catch(e){if(e.code==="ENOENT"){record.integration.status="not_applied";teams.saveManagedWorkspace(record);}}
          throw error;
        }
      });
    },
    async verified(main,task){
      const {record,limits}=await recordFor(main,task);
      return record.integration?.status==="applied"&&record.integration.digest===task.submission_digest&&
        await verifyIntegrated({source:record.source,changes:record.integration.changes,limits});
    },
    async cleanup(main,task){
      return serialized(async()=>{
        const {record,policy,access,limits}=await recordFor(main,task);
        if(!policy.autoClean||task.state!=="accepted"||record.integration?.status!=="applied")return {retained:true};
        const actual=await scanFiles(record.root,limits,{rejectLinks:true,snapshotPolicy:record.baseline.policy});
        if(actual.digest!==task.submission_digest||actual.skipped.length||!await verifyIntegrated({source:record.source,changes:record.integration.changes,limits}))return {retained:true,reason:"Workspace or source changed, or excluded files are present"};
        teams.reserveCleanup(record.workspaceRef);
        try{
          record.status="cleaning";teams.saveManagedWorkspace(record);
          const cpaths=await connectionPaths(access.connectionId);
          await revoke({paths:cpaths,projectRef:record.workspaceRef});
          await untrust(record.root,{configPath:resolveCodexConfigPath({env}),backupsDir:paths.backupsDir});
          const row=store.getProject(record.workspaceRef);
          if(row)store.upsertProject({...row,trusted:false,updatedAt:Date.now()});
          // Recheck after revocation, preserve unexpected changes.
          const latest=await scanFiles(record.root,limits,{rejectLinks:true,snapshotPolicy:record.baseline.policy});
          if(latest.digest!==actual.digest||latest.skipped.length)throw new Error("Workspace changed during cleanup; retained");
          await rm(record.root,{recursive:true,force:false});
          record.status="cleaned";record.cleanedAt=Date.now();teams.saveManagedWorkspace(record);
          return {cleaned:true};
        }finally{teams.releaseCleanup(record.workspaceRef);}
      });
    },
    async rollback(main,task){
      return serialized(async()=>{
        const {record,limits}=await recordFor(main,task);
        if(task.state!=="submitted")throw new Error("Rollback is available before acceptance; accepted work requires explicit local recovery");
        if(!record.integration||!["applying","applied"].includes(record.integration.status))throw new Error("No active integration journal");
        const result=await rollbackChangePlan({journal:record.integration.journal,source:record.source,limits});
        record.integration.status="rolled_back";teams.saveManagedWorkspace(record);
        return result;
      });
    },
  };
}

// Recovery is local-only, with the managed runtime stopped and its mutation
// lock held by the CLI. Never accepts an arbitrary path or remote identity.
export async function recoverManagedWorkspace({teams,store,access,taskId,paths,action}){
  const record=teams.managedWorkspace(taskId),task=teams.localTask(taskId);
  if(!record||!task||record.connection!==access.connectionId||!access.projectRefs.includes(record.projectRef))throw new Error("Managed task is not available on this connection");
  const policy=validatePolicy(teams.workspacePolicy(access.connectionId,record.projectRef));
  const limits=record.snapshotLimits??policy.limits;
  if(!sameDirectory(await exactDirectory(policy.source),policy.sourceIdentity)||!sameDirectory(await exactDirectory(policy.parent),policy.parentIdentity)||
    record.source!==policy.source||record.root!==path.join(policy.parent,taskId))throw new Error("Managed paths changed");
  if(action==="retry"){
    if(task.state!=="pending"||record.status!=="provisioning")throw new Error("Only an unused provisioning reservation can be reset");
    try{await lstat(record.root);throw new Error("Workspace exists; preserve and inspect it, no files will be removed");}catch(e){if(e.code!=="ENOENT")throw e;}
    teams.forgetManagedReservation(taskId,record.workspaceRef);return {retry:true};
  }
  if(action==="rollback"||action==="rollback-accepted"){
    const accepted=["accepted","invalidated"].includes(task.state);
    if(task.state!=="submitted"&&!(accepted&&action==="rollback-accepted"))throw new Error("Accepted work requires the explicit --rollback-accepted flag");
    if(!record.integration||!["applying","applied"].includes(record.integration.status))throw new Error("No recoverable integration");
    const journal=record.integration.journal,expectedParent=path.join(paths.stateDir,"team-integrations");
    if(path.dirname(journal)!==expectedParent||!/^[-a-f0-9]{36}$/.test(path.basename(journal)))throw new Error("Invalid recorded integration journal path");
    await exactDirectory(expectedParent);
    if(task.state==="accepted"){
      if(!await verifyIntegrated({source:policy.source,changes:record.integration.changes,limits}))throw new Error("Integrated files have changed; automatic rollback refused");
      // Invalidate before restoring bytes so a crash cannot leave dependencies
      // satisfied after the original content has been restored.
      teams.invalidateAcceptedForRollback(taskId);
    }
    const result=await rollbackChangePlan({journal,source:policy.source,limits});
    record.integration.status="rolled_back";teams.saveManagedWorkspace(record);
    return result;
  }
  throw new Error("Unknown recovery action");
}
