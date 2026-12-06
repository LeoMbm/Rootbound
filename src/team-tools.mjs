import path from "node:path";
import {randomUUID} from "node:crypto";
import {reviewVersion,reviewInstruction} from "./team-review-anchor.mjs";
import {performance} from "node:perf_hooks";
import {searchPageAuthorized} from "./repo-tools.mjs";
import {providerCatalogue,providerRouting,runContextProvider,resolveContextProvider} from "./team-context-providers.mjs";
import {captureReadiness,runContextCapture} from "./team-context-capture.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpath,lstat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dashboardDelta } from "./team-dashboard-delta.mjs";
import { teamIdentity } from "./team-sessions.mjs";
import { TEAM_TEMPLATE_NAMES } from "./team-templates.mjs";
import { typedToolResponse } from "./tool-errors.mjs";
import { resolveGitExecutable } from "./git-executable.mjs";
import { resolveProjectScope } from "./project-scope.mjs";
import { readFileSync } from "node:fs";
const require=createRequire(import.meta.url);
const z=require("zod/v4");
const ref=z.string().uuid();
const projectRef=z.string().regex(/^project_[0-9a-f]{20}$/);
const label=z.string().min(1).max(120);
const body=z.string().min(1).max(8000);
const teamField={teamId:ref};
const evidenceSpec=z.object({criterionId:ref,note:body}).strict();
const evidenceBatch=z.array(evidenceSpec).min(1).max(24);
const noteBatch=z.array(z.string().min(1).max(4000)).min(1).max(8).refine(notes=>notes.reduce((n,note)=>n+note.length,0)<=16000);
const batchKey=z.string().min(1).max(120);
const searchSpec=z.object({query:z.string().min(1).max(512),glob:z.string().min(1).max(4096).optional(),maxResults:z.number().int().min(1).max(20).default(10)}).strict();
const workflow=Object.freeze({
  revision:"teams-workflow-3",
  sessionReuse:"A submitted read-only task frees the conversation for a new claim without accepting the report. Submitted write tasks remain reserved until review. Reuse the same conversation or choose a distinct member name; never take over another session.",
  contextRouting:providerRouting,
  preferred:"Use team.join with claimTaskId; claim includes brief and criteria. Use team.control search_batch for independent searches, codex.read_many for known files, publish_batch for separate collective observations and team.submit with evidence.",
  compatibility:"If the connector exposes older join/submit schemas, use team.control actions join_claim and submit_bundle (same authorization and transaction). Never re-claim or inspect merely to retrieve a brief already returned.",
  actions:{
    join_claim:"teamId, taskId, memberName",
    search_batch:"teamId, taskId, queries: [{query, glob?, maxResults?}] (1–5, read-only)",
    publish_batch:"teamId, notes: [text], batchId (stable unique retry key)",
    submit_bundle:"teamId, taskId, result, evidence: [{criterionId,note}]",
    mission_plan:"teamId, objective, parallelism (1–4), tasks (1–16; each key, title, brief, mode, criteria, deps by key, priority 0–100); use a new empty team",
    mission_status:"teamId; reports ready tasks, review and waiting; no execution",
    link_chat:"teamId, taskId, memberName (current owner), url (user-supplied ChatGPT conversation permalink or null), confirmed:true; navigation only, no send",
    mailbox_send:"Coordinator only: teamId, taskId, memberName (current owner), text, requestKey (stable retry key)",
    mailbox_review:"Coordinator only: taskId, memberName, file, side, line, version from team.inspect, expectedHead for Git, text, requestKey; validates the inspected diff and queues an instruction",
    mailbox_list:"teamId, taskId; check addressed instructions before starting/resuming work and periodically during work",
    mailbox_ack:"teamId, taskId, instructionId; acknowledge receipt only, not completion; only the addressed current owner",
    performance:"teamId (leader only)",
    providers:"teamId (read provider catalogue)",
    provider_call:"teamId, taskId, provider (auto/codegraph/rtk), operation, query? (auto: structural symbol/context/impact/callers; rtk: explicitly lossy Git summary)",
    context_read:"teamId, taskId, paths (1–5), queries (1–5), cursor?; optional isolated capture and search of an authorized file page"
  }
});
function contextAvailability(){
  const catalogue=providerCatalogue(),capture=captureReadiness();
  return {revision:providerRouting.revision,native:{status:"available"},contextMode:{status:capture.status,configured:capture.configured},codegraph:catalogue.providers.find(p=>p.id==="codegraph"),rtk:catalogue.providers.find(p=>p.id==="rtk"),serena:{status:"local_only_remote_disabled"}};
}
function workflowFor(){return {...workflow,contextAvailability:contextAvailability()};}
const versionHash=z.string().regex(/^[a-f0-9]{64}$/);
const knownVersions=z.object({sections:z.record(z.enum(["team","members","setup","capacity","detail","modelTurnStarted"]),versionHash),tasks:z.record(ref,versionHash).refine(v=>Object.keys(v).length<=256)}).strict();
const taskSpec=z.object({title:label,brief:body,mode:z.enum(["readonly","write"]),criteria:z.array(z.string().min(1).max(240)).max(24).default([])}).strict();
const missionKey=z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const missionSpec=taskSpec.extend({key:missionKey,deps:z.array(missionKey).max(15).default([]),priority:z.number().int().min(0).max(100).default(0)}).strict();
export const TEAM_TOOL_NAMES=Object.freeze(["team.create","team.join","team.status","team.thread","team.tasks","team.claim","team.submit","team.review","team.memory","team.messages","team.dashboard","team.control","team.inspect","team.scan","team.integrate","team.performance","team.launch","team.library"]);
const uri="ui://rootbound/teams-v2.html";
const widgetMeta={ui:{resourceUri:uri,visibility:["model","app"]},"openai/outputTemplate":uri};
const globalWidgetMeta={...widgetMeta,"openai/ui":{entrypoints:[{type:"global"}]}};
const appMeta={ui:{visibility:["app"]},"openai/widgetAccessible":true};
const interactiveMeta={ui:{visibility:["model","app"]},"openai/widgetAccessible":true};
const readonlyTools=new Set(["codex.context_read","codex.provider_rtk","codex.provider_codegraph","codex.search_many","codex.repo_search","codex.read_many","codex.git_status","codex.git_diff","codex.project_context","codex.skill_list","codex.skill_read"]);
const commandControls=new Set(["codex.command_poll","codex.command_write","codex.command_terminate"]);
const writeTools=new Set(["codex.apply_patch","codex.precise_edit","codex.command_start","codex.command_exec"]);
const activeStatuses=new Set(["starting","running","stopping"]);
const leaseTools=new Set(["codex.context_read","codex.provider_rtk","codex.provider_codegraph","codex.search_many","codex.repo_search","codex.read_many","codex.git_status","codex.git_diff","codex.apply_patch","codex.precise_edit","codex.command_exec"]);
// Deliberately omit raw argv, shell strings, stdout and file contents from telemetry.
function operationLabel(name,args){
  if(!Array.isArray(args.command))return null;
  const bin=path.basename(String(args.command[0]??"")).toLowerCase().replace(/\.(exe|cmd|bat)$/,"");
  const action=args.command[1]==="run"?args.command[2]:args.command[1];
  if(["npm","pnpm","yarn","bun"].includes(bin)&&["test","build","lint","typecheck","check"].includes(action))return bin+" "+action;
  if(bin==="git"&&["commit","status","diff","add","merge","fetch"].includes(action))return "git "+action+" command";
  if(bin==="pytest")return "pytest";
  return null;
}
function observedEdit(root,payload){
  if(!payload?.changed||payload.previewOnly||typeof payload.path!=="string")return null;
  const relative=path.relative(root,payload.path);
  return relative&&relative!==".."&&!relative.startsWith(".."+path.sep)&&!path.isAbsolute(relative)?relative:null;
}
const samePath=(left,right)=>process.platform==="win32"?left.toLowerCase()===right.toLowerCase():left===right;

export function createTeamsRuntime({teams,store,projectAccessProvider,authorityExecutor,maxConcurrent=4,commandCapacity=()=>null,managedWorkspaces=null,teamPerformance=null,poolSnapshot=()=>null,executionScheduler=null,statePaths=null}) {
  const scopedCall=new AsyncLocalStorage();
  const busy=new Set();
  const starting=new Set();
  const operations=new Map();
  const claiming=new Set();
  const scans=new Set();
  const coordinationCalls=new Map();
  async function access() {
    const current=await projectAccessProvider();
    if (!current?.enforced || !current.connectionId) throw new Error("Teams requires a saved, scoped Rootbound connection");
    return current;
  }
  async function identity(ctx) { return teamIdentity(ctx,(await access()).connectionId); }
  async function registeredProject(ref,current=null) {
    current=current??await access();
    const scope=resolveProjectScope({projects:store.listProjects(),allowedProjectRefs:current.projectRefs,projectRef:ref});
    if (!scope.project.trusted) throw new Error("Workspace is not locally trusted");
    const root=await realpath(scope.projectRoot);
    return {...scope.project,root};
  }
  async function project(ref,current=null) {
    const candidate=await registeredProject(ref,current),root=candidate.root;
    const auth=await measured("authority",()=>authorityExecutor.resolveAuthority({cwd:root,access:"readOnly",timeoutMs:10000}));
    if (!auth.trustedAncestor || !samePath(await realpath(auth.trustedAncestor),root)) throw new Error("Workspace requires exact-root trust");
    return candidate;
  }
  const measured=(stage,fn)=>teamPerformance?teamPerformance.measure(stage,fn):fn();
  async function registeredTeam(who,teamId,current=null){return registeredProject(teams.lookup(who,teamId).projectRef,current);}
  async function authorizedTeam(who,teamId) {
    return project(teams.lookup(who,teamId).projectRef);
  }
  // Dashboard polling reads only the coordination database and current project
  // grants. No Git, model, sandbox process, or filesystem contents are read.
  async function dashboardAccess(who,teamId) {
    const current=await access();
    const ref=teams.lookup(who,teamId).projectRef;
    const project=store.listProjects().find(p=>p.projectRef===ref);
    if(!project?.trusted||!current.projectRefs.includes(ref))throw new Error("Team project is no longer authorized");
    return current;
  }
  async function dashboard(who,teamId,args={}) {
    const current=await dashboardAccess(who,teamId);
    const data=teams.dashboard(who,teamId,args);
    const launches=data.team.role==="leader"?teams.launchStatuses(who,teamId):new Map();
    for(const task of data.tasks){
      task.operation=operations.get(task.id)??null;
      task.launch=launches.get(task.id)??null;
      const managed=teams.managedWorkspaceMeta(task.id);
      task.provisioning=teams.provisioning(task.id);
      if(task.state==="pending"&&["queued","provisioning","retrying"].includes(task.provisioning?.state)&&!busy.has(task.id))task.provisioning={...task.provisioning,state:"failed",code:"PROVISIONING_INTERRUPTED",message:"Previous provisioning is no longer active. Ask the same worker to retry; interrupted files are retained for local recovery."};
      task.managed=managed?{mode:managed.mode,status:managed.status,integrated:managed.integrationStatus==="applied",skipped:managed.skipped}:null;
      task.workspaceAuthorized=!task.workspace||current.projectRefs.includes(task.workspace)||managed?.status==="cleaned";
      if(!task.workspaceAuthorized)task.chatLink=null;
      task.commands=task.workspaceAuthorized?teams.recentCommands(task.id).map(id=>store.getCommand(id)).filter(Boolean)
        .map(c=>({id:c.commandId,status:c.status,exitCode:c.exitCode??null,startedAt:c.startedAt,finishedAt:c.finishedAt??null})):[];
    }
    if(data.detail?.workspace&&!current.projectRefs.includes(data.detail.workspace)&&teams.managedWorkspaceMeta(data.detail.id)?.status!=="cleaned")data.detail=null;
    const policy=teams.workspacePolicy(current.connectionId,data.team.projectRef);
    const launchQueue=data.team.role==="leader"?teams.launchBatch(who,teamId):null;
    const lab=teams.labInfo(who,teamId);
    return {...data,setup:{launchQueue,lab,mission:teams.mission(who,teamId),contextProviders:contextAvailability(),automatic:policy?.enabled===true,allowCopy:policy?.allowCopy===true,autoClean:policy?.autoClean===true,exclude:policy?.limits?.exclude??[],allowUiExclusions:policy?.allowUiExclusions===true},capacity:{configured:maxConcurrent,buffered:commandCapacity(),provisioning:managedWorkspaces?.provisioningCapacity?.()??null,activeTeamCommands:teams.unsettledCommandIds().filter(id=>activeStatuses.has(store.getCommand(id)?.status)).length}};
  }
  async function gitRaw(workspace,...args) {
    const result=await authorityExecutor.exec({command:[await resolveGitExecutable(),"--no-optional-locks",...args],cwd:workspace.root,access:"readOnly",timeoutMs:15000});
    if(result.exitCode!==0 || result.stdoutTruncated || result.stderrTruncated) throw new Error("Git validation failed: "+args[0]);
    return result.stdout;
  }
  async function git(workspace,...args) {return (await gitRaw(workspace,...args)).trim();}
  async function worktree(main,ref) {
    const candidate=await project(ref);
    if (samePath(main.root,candidate.root)) throw new Error("Write tasks require a separate authorized workspace");
    const root=await realpath(await git(candidate,"rev-parse","--show-toplevel"));
    const relative=path.relative(main.root,root);
    if(relative!==""&&!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative))throw new Error("Teams workspace must not be nested in the original project");
    const common=await realpath(await git(candidate,"rev-parse","--path-format=absolute","--git-common-dir"));
    const mainCommon=await realpath(await git(main,"rev-parse","--path-format=absolute","--git-common-dir"));
    if(!samePath(root,candidate.root))throw new Error("Workspace must be an exact Git root");
    if(!samePath(common,mainCommon)){
      if(!samePath(common,await realpath(path.join(candidate.root,".git"))))throw new Error("Workspace Git metadata is not independent");
      const source=await realpath(await git(candidate,"config","--local","--get","rootbound.teamsSource"));
      const pin=await git(candidate,"config","--local","--get","rootbound.teamsPin");
      const base=await git(candidate,"config","--local","--get","rootbound.teamsBase");
      if(!samePath(source,main.root)||!/^refs\/rootbound-teams\/pins\/[0-9a-f-]{36}$/.test(pin)||!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(base))throw new Error("Workspace is not registered to the team project");
      if(await git(main,"rev-parse",pin)!==base)throw new Error("Workspace base pin is missing or changed");
    }
    const branch=await git(candidate,"symbolic-ref","--short","HEAD");
    if (!branch.startsWith("rootbound-teams/")) throw new Error("Workspace must use a rootbound-teams/ branch");
    return {candidate,branch};
  }
  function hasCommands(taskId) {
    return teams.unsettledCommandIds(taskId).some(id=>activeStatuses.has(store.getCommand(id)?.status));
  }
  function idle(taskId) {
    if(busy.has(taskId)||hasCommands(taskId)) throw new Error("Finish or reconcile the task's active command before changing its state");
  }
  async function exclusive(taskId,operation) {
    idle(taskId); busy.add(taskId);
    try { return await operation(); } finally { busy.delete(taskId); }
  }
  // Existing local authorization remains authoritative. This guard prevents
  // accidental cross-task operations; it is not a replacement sandbox.
  async function invoke(name,args,ctx,handler) {
    const meta=ctx?.mcpReq?._meta??ctx?._meta;
    if (!meta?.["openai/session"] || !meta?.["openai/subject"]) {
      if(commandControls.has(name)&&teams.commandOwner(args.commandId))return typedToolResponse(()=>{throw new Error("Team command requires ChatGPT session metadata");},{operation:name});
      return handler(args,ctx);
    }
    let who;
    try { who=await identity(ctx); } catch(error) {
      if(commandControls.has(name)&&teams.commandOwner(args.commandId))return typedToolResponse(()=>{throw error;},{operation:name});
      return handler(args,ctx);
    }
    return guarded(who,name,args,ctx,handler);
  }
  async function guarded(who,name,args,ctx,handler) {
    const task=teams.active(who);
    if (commandControls.has(name)) {
      const owner=teams.commandOwner(args.commandId);
      if(owner && owner.session!==who.session) return typedToolResponse(()=>{throw new Error("Command belongs to another team session");},{operation:name});
      if(!owner && (task||teams.isWorker(who))) return typedToolResponse(()=>{throw new Error("Command does not belong to the active task");},{operation:name});
      if(owner) {
        try {
          if(!task || task.id!==owner.task) throw new Error("Command is no longer associated with an active task");
          const current=await access();
          const main=await registeredTeam(who,task.team,current);
          if(name==="codex.command_write")await project(task.workspace,current);else await registeredProject(task.workspace,current);
          if(task.workspace_kind==="files"){if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");await managedWorkspaces.check(main,task);}
          teams.touch(who,task.team);
        } catch(error) { return typedToolResponse(()=>{throw error;},{operation:name}); }
      }
      const response=await measured("poll",()=>handler(args,ctx));
      if(owner){
        const observed=store.getCommand(args.commandId);
        if(observed)try{teams.observeCommand(who,args.commandId,observed.status,observed.exitCode??null);}catch{}
      }
      return response;
    }
    if(!task) {
      if(teams.isWorker(who)&&name!=="codex.workspace_list")return typedToolResponse(()=>{throw new Error("Claim a Teams task or leave the team before using project tools");},{operation:name});
      return handler(args,ctx);
    }
    let acquired=false, releaseExecution=null;
    const startedAt=Date.now(),started=performance.now(),requestId=randomUUID();
    let phase="admission",queueMs=null,guardMs=null,executionMs=null;
    const record=(outcome,extra={})=>{try{teams.recordOperation(who,task.id,{tool:name,outcome,durationMs:performance.now()-started,requestId,phase,queueMs,guardMs,executionMs,...extra});}catch{teamPerformance?.record?.("telemetryFailure",0);}};
    try {
      if(teams.labInfo(who,task.team))throw new Error("Launcher diagnostic tasks use Teams coordination only; no project tools are permitted");
      if(!readonlyTools.has(name)&&!writeTools.has(name)) throw new Error("This tool is unavailable during an active Teams task; use the assigned workspace tools");
      if(args.bindingRef||args.rescueRef) throw new Error("Continuity bindings cannot be combined with a Teams task");
      const inspection=readonlyTools.has(name);
      if(busy.has(task.id)||(!inspection&&hasCommands(task.id))) throw new Error("Another operation is active for this task");
      if((task.mode==="readonly"||task.state==="submitted")&&writeTools.has(name)&&!(name==="codex.command_exec"&&args.access==="readOnly")) throw new Error("Task is read-only");
      busy.add(task.id); acquired=true;
      if(executionScheduler&&name!=="codex.command_start"){
        operations.set(task.id,{tool:name,startedAt,phase:"queued"});
        phase="queue";const queued=performance.now();
        try{releaseExecution=await executionScheduler.acquire({signal:ctx?.mcpReq?.signal??ctx?.signal,key:task.workspace,kind:inspection?"read":"short"});}finally{queueMs=performance.now()-queued;}
      }
      const reuseLease=leaseTools.has(name)&&typeof authorityExecutor.runWithExactAuthority==="function";
      phase="guard";const guardStart=performance.now();
      const workspace=await measured("guard",async()=>{
        const current=await access();
        const main=await registeredTeam(who,task.team,current);
        const workspace=await (reuseLease?registeredProject(task.workspace,current):project(task.workspace,current));
        if(task.workspace_kind==="files"){
          if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
          await managedWorkspaces.check(main,task);
        }else if(main.projectRef!==workspace.projectRef)await project(main.projectRef,current);
        return workspace;
      }).finally(()=>{guardMs=performance.now()-guardStart;});
      teams.touch(who,task.team);
      if(args.cwd) {
        const requested=await realpath(path.resolve(workspace.root,args.cwd));
        if(!samePath(requested,workspace.root)) throw new Error("Use the assigned workspace root as cwd");
      }
      if(name==="codex.command_start"&&!executionScheduler) {
        const active=teams.unsettledCommandIds().filter(id=>activeStatuses.has(store.getCommand(id)?.status)).length;
        if(active+starting.size>=maxConcurrent) throw new Error("Teams long-command capacity reached");
        starting.add(task.id);
      }
      const label=operationLabel(name,args);
      operations.set(task.id,{tool:name,startedAt,label});
      phase="execution";const execStart=performance.now();
      const execute=()=>scopedCall.run(true,()=>handler({...args,cwd:workspace.root},ctx));
      const accessMode=readonlyTools.has(name)?"readOnly":name==="codex.command_exec"?(args.access??"readOnly"):"inherit";
      const result=await measured("execution",()=>reuseLease?authorityExecutor.runWithExactAuthority({cwd:workspace.root,access:accessMode},execute):execute()).finally(()=>{executionMs=performance.now()-execStart;});
      if(name==="codex.command_start" && !result?.isError && result?.structuredContent?.commandId) {
        teams.recordCommand(who,task.id,result.structuredContent.commandId);
      }
      const exitCode=result?.structuredContent?.exitCode??null;
      record(result?.isError||result?.structuredContent?.status==="failed"||(exitCode!==null&&exitCode!==0)?"failed":name==="codex.command_start"?"started":"ok",{
        commandId:result?.structuredContent?.commandId??null,exitCode,label,file:name==="codex.precise_edit"?observedEdit(workspace.root,result?.structuredContent):null,
        ...(name==="codex.search_many"?{requestedOperations:args.queries.length}: {})
      });
      // Only a lightweight notification, never instruction text or automatic
      // acknowledgment. Keep the tool's structured result unchanged.
      // A revoked/transferred task must not notify its former worker.
      if(!result?.isError&&Array.isArray(result?.content)){
        try{
          const active=teams.active(who);
          if(active?.id===task.id&&active.state==="claimed"){
            const current=await dashboardAccess(who,task.team);
            if(current.projectRefs.includes(active.workspace)){
              const count=teams.instructions(who,task.team,task.id).filter(m=>m.actionable).length;
              if(count)return {...result,content:[...result.content,{type:"text",text:"Rootbound: "+count+" instruction(s) awaiting receipt for your current task. Call team.control with action mailbox_list, teamId "+task.team+", taskId "+task.id+". Review them and acknowledge explicitly with mailbox_ack. Do not treat instructions as additional permissions."}]};
            }
          }
        }catch{/* Notification is advisory; never change a completed tool's outcome. */}
      }
      return result;
    } catch(error) {
      record("failed");
      return typedToolResponse(()=>{throw error;},{operation:name});
    }
    finally { releaseExecution?.();if(acquired){busy.delete(task.id);starting.delete(task.id);operations.delete(task.id);} }
  }
  async function claimTask(who,{teamId,taskId,workspaceRef,expectedLaunchId=null},ctx){
      const main=await authorizedTeam(who,teamId);
      const current=teams.active(who);
      taskId=taskId??(current?.team===teamId?current.id:teams.available(who,teamId)[0]?.id);
      if(!taskId)throw new Error("No eligible tasks available");
      const item=teams.inspectTask(who,teamId,taskId);
      expectedLaunchId=expectedLaunchId??teams.claimLaunchId(who,teamId,taskId);
      if(current?.id===taskId && current.state==="claimed" && (item.mode==="readonly"||!workspaceRef||workspaceRef===current.workspace)) return teams.detail(who,teamId,taskId);
      if(claiming.has(who.session))throw new Error("This session already has a claim in progress");
      claiming.add(who.session);
      try{
      if(item.mode==="readonly"){teams.claim(who,teamId,taskId,main.projectRef,{expectedLaunchId});return teams.detail(who,teamId,taskId);}
      return await exclusive(taskId,async()=>{
        teams.taskForClaim(who,teamId,taskId,expectedLaunchId);
        if(!workspaceRef&&managedWorkspaces&&await managedWorkspaces.enabled(main)){
          teams.provisioningStatus(who,teamId,taskId,"queued");
          try{
            const record=await managedWorkspaces.provision(main,item,progress=>teams.provisioningStatus(who,teamId,taskId,progress.phase==="retrying"?"retrying":"provisioning",progress),ctx?.mcpReq?.signal??ctx?.signal);
            await project(record.workspaceRef);
            const claimed=teams.claim(who,teamId,taskId,record.workspaceRef,{baseSha:record.baseline.digest,workspaceKind:"files",expectedLaunchId});
            teams.provisioningStatus(who,teamId,taskId,"ready",{mode:record.mode});
            return {...claimed,...teams.detail(who,teamId,taskId),workspaceRoot:record.root,isolation:record.mode,skippedPaths:record.baseline.skipped,submissionInstructions:"Edit in the assigned workspace. No Git commit required; report evidence and call team.submit."};
          }catch(error){
            teams.provisioningStatus(who,teamId,taskId,"failed",{code:error.code??"PROVISIONING_FAILED",message:String(error.message).slice(0,1000),paths:(error.paths??[]).slice(0,12)});
            throw error;
          }
        }
        const validate=async(ref)=>{
          const {candidate,branch}=await worktree(main,ref);
          if(await git(candidate,"status","--porcelain=v1","--untracked-files=all")) throw new Error("Workspace must be clean at claim");
          const baseSha=await git(candidate,"rev-parse","HEAD");
          await git(main,"merge-base","--is-ancestor",baseSha,"HEAD");
          return {baseSha,branch};
        };
        if(workspaceRef){teams.claim(who,teamId,taskId,workspaceRef,{...await validate(workspaceRef),expectedLaunchId});return teams.detail(who,teamId,taskId);}
        for(const candidate of (await access()).projectRefs){
          if(candidate===main.projectRef)continue;
          let info;
          try{info=await validate(candidate);}catch{continue;}
          try{teams.claim(who,teamId,taskId,candidate,{...info,expectedLaunchId});return teams.detail(who,teamId,taskId);}
          catch(error){if(!String(error.message).includes("Workspace already reserved"))throw error;}
        }
        throw new Error("No eligible workspace. Enable automatic workspaces once with rootbound teams enable PROJECT, or connect a manual Git workspace.");
      });
      }finally{claiming.delete(who.session);}
  }
  function register(server) {
    async function coordinated(who,args,ctx,fn){
      const teamId=args.teamId;
      if(!teamId)return fn(who,args,ctx);
      coordinationCalls.set(teamId,(coordinationCalls.get(teamId)||0)+1);
      try{return await fn(who,args,ctx);}
      finally{const n=coordinationCalls.get(teamId)-1;if(n)coordinationCalls.set(teamId,n);else coordinationCalls.delete(teamId);}
    }
    function tool(name,description,schema,fn,readOnly=false,meta=null) {
      server.registerTool(name,{...(name==="team.status"?{title:"Rootbound Teams"}:name==="team.thread"?{title:"Rootbound session"}:{}),description,inputSchema:schema,annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:false,openWorldHint:false},...(meta?{_meta:meta}:{})},
        (args,ctx)=>typedToolResponse(()=>measured(name==="team.dashboard"?"dashboard":name==="team.claim"||name==="team.join"&&args.claimTaskId||name==="team.control"&&args.action==="join_claim"?"provision":name==="team.inspect"&&(args.gitEvidence||args.file)||(["team.scan","team.integrate","team.submit","team.review"].includes(name)||name==="team.control"&&args.action==="submit_bundle")?"execution":"control",async()=>coordinated(await identity(ctx),args,ctx,fn)),{operation:name,compactText:name==="team.dashboard"}));
    }
    const obj=fields=>z.object(fields).strict();
    tool("team.create","Create a persistent model-free team for an already authorized project, optionally with up to 16 independent tasks in one transaction. The widget generates invitations; agents claim their exact task and automatic workspaces are created on demand.",obj({name:label,projectRef,memberName:label,tasks:z.array(taskSpec).max(16).default([])}),async(who,args)=>{
      await project(args.projectRef);const created=teams.create(who,args);return {...await dashboard(who,created.team.id),workflow:workflowFor()};
    },false,widgetMeta);
    tool("team.join","Join an existing team. Supply claimTaskId to join and claim the exact task in one call. Native invitations also require their launchId; do not omit it. Returns the full brief and criteria. Known claim conflicts are checked before joining. If provisioning fails, membership remains joined.",obj({...teamField,name:label.optional(),leave:z.boolean().default(false),claimTaskId:ref.optional(),launchId:ref.optional()}),async(who,{teamId,name,leave,claimTaskId,launchId},ctx)=>{
      if(launchId){
        if(leave||!claimTaskId)throw new Error("Native invitation requires its exact claimTaskId");
        await dashboardAccess(who,teamId);
        teams.joinLaunch(who,teamId,claimTaskId,launchId);
        const existing=teams.inspectTask(who,teamId,claimTaskId);
        if(existing.state==="submitted"||existing.state==="accepted")return {joined:true,task:teams.detail(who,teamId,claimTaskId),workflow:workflowFor()};
        return {joined:true,task:await claimTask(who,{teamId,taskId:claimTaskId,expectedLaunchId:launchId},ctx),workflow:workflowFor()};
      }
      await dashboardAccess(who,teamId);if(leave){if(claimTaskId)throw new Error("Cannot claim while leaving");return teams.leave(who,teamId);}if(!name)throw new Error("Joining requires a member name");
      const joined=teams.join(who,teamId,name,claimTaskId??null);
      if(!claimTaskId)return {...joined,workflow:workflowFor()};
      return {joined:true,task:await claimTask(who,{teamId,taskId:claimTaskId},ctx),workflow:workflowFor()};
    });
    server.registerResource("Rootbound Teams",uri,{title:"Rootbound Teams",mimeType:"text/html;profile=mcp-app"},async()=>({contents:[{uri,mimeType:"text/html;profile=mcp-app",text:readFileSync(new URL("./teams-widget.html",import.meta.url),"utf8").replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>readFileSync(new URL("./teams-widget.js",import.meta.url),"utf8")),_meta:{"openai/ui":{availableDisplayModes:["inline","fullscreen"],preferredDisplayMode:"inline"}}}]}));
    tool("team.status","List authorized teams, find an exact teamName, or inspect a joined team by teamId. To resume coordinator access in a new conversation use team.control request_resume, local approval, then resume. Last seen is not model activity.",obj({teamId:ref.optional(),teamName:label.optional()}),async(who,{teamId,teamName})=>{
      if(teamId&&teamName)throw new Error("Specify teamId or teamName, not both");
      if(teamName){
        const current=await access(),t=teams.findByName(who,teamName);
        if(!t||!current.projectRefs.includes(t.projectRef))throw new Error("Team not found on this connection");
        if(!t.role)return {teams:[t],resumeRequired:true};
        teamId=t.id;
      }
      const current=await access(),projects=new Map(store.listProjects().filter(p=>p.trusted&&current.projectRefs.includes(p.projectRef)).map(p=>[p.projectRef,p.name]));
      const catalog=teams.list(who).filter(t=>projects.has(t.projectRef)).map(t=>({...t,projectName:projects.get(t.projectRef)||"Project"}));
      if(!teamId)return {teams:catalog,studioHome:true};
      return {...await dashboard(who,teamId),workflow:workflowFor(),studioHome:true,studioCatalog:catalog};
    },true,globalWidgetMeta);
    // Opening the thread panel is read-only. Derive the task from authenticated
    // session membership; a caller cannot supply an arbitrary worker identity.
    tool("team.thread","Open the Rootbound panel for this native ChatGPT conversation. Finds its active authorized task, or lists joined teams. No claim or model turn.",obj({}),async(who)=>{
      const current=await access();
      const joined=teams.list(who).filter(t=>t.role&&current.projectRefs.includes(t.projectRef));
      const active=teams.active(who);
      if(active&&joined.some(t=>t.id===active.team)){
        const snapshot=await dashboard(who,active.team,{taskId:active.id});
        if(snapshot.detail&&snapshot.tasks.some(t=>t.id===active.id&&t.workspaceAuthorized!==false)){
          return {...snapshot,threadTaskId:active.id};
        }
        return {teams:joined,threadUnavailable:true,modelTurnStarted:false};
      }
      return {teams:joined,modelTurnStarted:false};
    },true,{...widgetMeta,"openai/ui":{entrypoints:[{type:"thread"}]}});
    tool("team.tasks","Leader creates or assigns tasks; owner/leader releases a claimed task without deleting files.",z.discriminatedUnion("action",[
      obj({...teamField,action:z.literal("add"),title:label,brief:body,mode:z.enum(["readonly","write"]),deps:z.array(ref).max(32).default([]),criteria:z.array(z.string().min(1).max(240)).max(24).default([])}),
      obj({...teamField,action:z.literal("release"),taskId:ref,note:body}),
      obj({...teamField,action:z.literal("assign"),taskId:ref,memberName:label.nullable()}),
      obj({...teamField,action:z.literal("template"),template:z.enum(TEAM_TEMPLATE_NAMES),brief:z.string().min(1).max(6000)}),
      obj({...teamField,action:z.literal("batch"),tasks:z.array(taskSpec).min(1).max(16)}),
    ]),async(who,args)=>{
      await dashboardAccess(who,args.teamId);
      if(args.action==="add") return teams.addTask(who,args.teamId,args);
      if(args.action==="template") return teams.addTemplate(who,args.teamId,args.template,args.brief);
      if(args.action==="batch") return teams.addTasks(who,args.teamId,args.tasks);
      if(args.action==="assign") return teams.assign(who,args.teamId,args.taskId,args.memberName);
      return exclusive(args.taskId,()=>teams.release(who,args.teamId,args.taskId,args.note));
    },false,interactiveMeta);
    tool("team.claim","Atomically claim a task; automatically provision a locally authorized isolated workspace for write work if enabled. No Git commit is required for file-snapshot tasks. Read-only tasks use the original project. The claim result includes the full brief, criteria and any frozen agentProfile; profile guidance does not widen permissions. Report evidence in a batch or include it in submission.",obj({...teamField,taskId:ref.optional(),workspaceRef:projectRef.optional()}),claimTask);
    const submitTask=async(who,{teamId,taskId,result,evidence})=>{
      const main=await authorizedTeam(who,teamId);
      return exclusive(taskId,async()=>{
        // Submission retries must target the exact owned report, even after
        // a read-only worker has moved to another task. Never change evidence.
        const submitted=teams.submittedByOwner(who,teamId,taskId);
        if(submitted){
          if(submitted.result!==result.trim())throw new Error("Task is already submitted");
          const detail=teams.detail(who,teamId,taskId);
          if(evidence.some(e=>!detail.criteria.some(c=>c.id===e.criterionId&&c.evidence===e.note.trim())))throw new Error("Submitted evidence cannot be changed without requesting changes");
          return detail;
        }
        const current=teams.active(who);
        if(!current||current.id!==taskId||current.team!==teamId||current.state!=="claimed") throw new Error("Task is not claimed by this session");
        let commit=null;
        if(current.workspace_kind==="files"){
          if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
          await project(current.workspace);
          const plan=await managedWorkspaces.submit(main,current);
          return teams.submit(who,teamId,taskId,result,null,plan.digest,evidence);
        }
        if(current.mode==="write"){
          const {candidate,branch}=await worktree(main,current.workspace);
          if(branch!==current.branch||await git(candidate,"status","--porcelain=v1","--untracked-files=all")) throw new Error("Workspace branch changed or has uncommitted changes");
          commit=await git(candidate,"rev-parse","HEAD");
          if(commit===current.base_sha) throw new Error("No new commit to submit");
          await git(candidate,"merge-base","--is-ancestor",current.base_sha,commit);
        }
        return teams.submit(who,teamId,taskId,result,commit,null,evidence);
      });
    };
    tool("team.submit","Submit evidence and test results, optionally reporting all remaining criteria atomically with the submission. Managed file tasks are fingerprinted automatically; traditional Git tasks require a clean committed worktree.",obj({...teamField,taskId:ref,result:body,evidence:z.array(evidenceSpec).max(24).default([])}),submitTask);
    tool("team.review","Leader requests changes or accepts work. Managed file tasks must be integrated and verified; traditional Git tasks require their submitted commit merged.",obj({...teamField,taskId:ref,accept:z.boolean(),note:body}),async(who,{teamId,taskId,accept,note})=>{
      const main=await authorizedTeam(who,teamId);
      return exclusive(taskId,async()=>{
        const item=teams.inspectTask(who,teamId,taskId);
        if(accept&&item.workspace_kind==="files"){
          teams.assertReviewReady(who,teamId,taskId);
          if(!managedWorkspaces||!await managedWorkspaces.verified(main,item))throw new Error("Integrate the reviewed file submission before acceptance");
        }else if(accept&&item.mode==="write"){
          if(!item.commit_sha) throw new Error("No submitted commit");
          await git(main,"merge-base","--is-ancestor",item.commit_sha,"HEAD");
        }
        if(!accept&&item.workspace_kind==="files"&&teams.managedWorkspace(taskId)?.integration?.status==="applied")throw new Error("Roll back the integrated submission before requesting changes");
        const reviewed=teams.review(who,teamId,taskId,accept,note);
        if(accept&&item.workspace_kind==="files"){
          try{reviewed.cleanup=await managedWorkspaces.cleanup(main,reviewed);}catch(error){reviewed.cleanup={retained:true,reason:error.message};}
        }
        return reviewed;
      });
    },false,interactiveMeta);
    const performanceSnapshot=async(who,{teamId})=>{
      await dashboardAccess(who,teamId);teams.assertLeader(who,teamId);
      return {performance:teamPerformance?.snapshot()??null,teamOperations:teams.operationSummary(who,teamId),pool:poolSnapshot(),scheduler:commandCapacity()};
    };
    tool("team.performance","Read bounded local runtime timing percentiles, per-agent operation summaries and process resource metrics. Does not measure ChatGPT or browser latency.",obj(teamField),performanceSnapshot,true,interactiveMeta);
    tool("team.launch","App-only native conversation launch ledger. Prepare one exact pending task after user approval, record the host receipt, or cancel an unclaimed invitation. This tool does not send a message or start a model.",z.discriminatedUnion("action",[
      obj({...teamField,action:z.literal("prepare"),taskId:ref,mode:z.enum(["send","draft"]),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("receipt"),taskId:ref,launchId:ref,outcome:z.enum(["sent","draft","uncertain"]),diagnostic:z.enum(["timeout","rejected","invalid_response","interrupted"]).optional()}),
      obj({...teamField,action:z.literal("batch_start"),taskIds:z.array(ref).min(1).max(4),mode:z.enum(["send","draft"]),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("mission_batch_start"),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("batch_next"),batchId:ref,index:z.number().int().min(0).max(3),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("batch_stop"),batchId:ref,confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("lab_create"),size:z.union([z.literal(1),z.literal(4)]),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("invitation"),taskId:ref,launchId:ref}),
      obj({...teamField,action:z.literal("cancel"),taskId:ref,launchId:ref,confirmed:z.literal(true)})
    ]),async(who,args)=>{
      await dashboardAccess(who,args.teamId);teams.assertLeader(who,args.teamId);
      if(args.action==="invitation")return teams.launchInvitation(who,args.teamId,args.taskId,args.launchId);
      if(args.action==="receipt")return teams.launchReceipt(who,args.teamId,args.taskId,args.launchId,args.outcome,args.diagnostic??null);
      if(args.action==="batch_start")return teams.startLaunchBatch(who,args.teamId,args.taskIds,args.mode);
      if(args.action==="mission_batch_start")return teams.startLaunchBatch(who,args.teamId,null,"send");
      if(args.action==="batch_next")return teams.nextLaunchBatch(who,args.teamId,args.batchId,args.index,id=>busy.has(id));
      if(args.action==="batch_stop")return teams.stopLaunchBatch(who,args.teamId,args.batchId);
      if(args.action==="lab_create"){
        const main=await authorizedTeam(who,args.teamId);
        const created=teams.create(who,{name:"Launcher Lab · "+randomUUID().slice(0,8),projectRef:main.projectRef,memberName:"Lab coordinator",labSize:args.size,
          tasks:Array.from({length:args.size},(_,i)=>({title:"Diagnostic agent "+(i+1),mode:"readonly",brief:"Native launcher acceptance check. Do not read or modify project files, run commands, or search the web. Confirm the exact task claim, report the criterion using the actual task ID, then submit. Stop after submission.",criteria:["Exact task claimed in this conversation; no filesystem operations performed"]}))});
        return dashboard(who,created.team.id);
      }
      if(busy.has(args.taskId))throw new Error("Task operation in progress");
      if(args.action==="cancel")return teams.cancelLaunch(who,args.teamId,args.taskId,args.launchId);
      return teams.prepareLaunch(who,args.teamId,args.taskId,args.mode);
    },false,appMeta);
    tool("team.library","Leader manages reusable instructional profiles and saved team structures. Profiles never change sandbox permissions or select a model. Saved teams contain task briefs, criteria and dependency structure, not results or workspaces.",z.discriminatedUnion("action",[
      obj({...teamField,action:z.literal("list")}),
      obj({...teamField,action:z.literal("save_profile"),profileId:ref.optional(),expectedVersion:z.number().int().min(1).optional(),name:label,mode:z.enum(["readonly","write"]),instructions:z.string().min(1).max(4000),skills:z.array(z.string().min(1).max(100)).max(12),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("apply_profile"),taskId:ref,profileId:z.string().min(1).max(100),expectedVersion:z.number().int().min(1).optional(),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("save_team"),name:label,confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("instantiate"),templateId:ref,name:label,projectRef:projectRef.optional(),confirmed:z.literal(true)})
    ]),async(who,args)=>{
      await dashboardAccess(who,args.teamId);teams.assertLeader(who,args.teamId);
      if(args.action==="list")return teams.library(who,args.teamId);
      if(args.action==="save_profile")return teams.saveProfile(who,args.teamId,args);
      if(args.action==="apply_profile")return exclusive(args.taskId,()=>teams.applyProfile(who,args.teamId,args.taskId,args.profileId,args.expectedVersion??null));
      if(args.action==="save_team")return teams.saveTeamTemplate(who,args.teamId,args.name);
      const target=await project(args.projectRef??teams.lookup(who,args.teamId).projectRef);
      const created=teams.create(who,{name:args.name,projectRef:target.projectRef,memberName:"Coordinator",savedTemplateId:args.templateId});
      return dashboard(who,created.team.id);
    },false,interactiveMeta);
    tool("team.dashboard","Refresh the Teams widget from coordination state only. Does not launch model or authority processes.",obj({...teamField,after:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),taskId:ref.optional(),known:knownVersions.optional()}),async(who,{teamId,after,taskId,known})=>dashboardDelta(await dashboard(who,teamId,{after:after??null,taskId:taskId??null}),known),true,appMeta);
    async function inspectTaskChanges(who,{teamId,taskId,gitEvidence,file,expectedHead,workingTree=false}){
      await dashboardAccess(who,teamId);
      const item=teams.detail(who,teamId,taskId);
      if(item.workspace&&!(await access()).projectRefs.includes(item.workspace))throw new Error("Task workspace is no longer authorized");
      if(workingTree&&(!gitEvidence||item.workspace_kind==="files"||item.mode!=="write"||!item.workspace||!item.base_sha))throw new Error("Working tree inspection requires an authorized Git workspace");
      if(!file&&!gitEvidence)return item;
      const main=await authorizedTeam(who,teamId);
      if(file&&item.workspace_kind!=="files"&&(!gitEvidence||!expectedHead||item.mode!=="write"||!item.workspace||!item.base_sha))throw new Error("Git file diff requires an inspected Git HEAD");
      if(expectedHead&&(!file||item.workspace_kind==="files"))throw new Error("Expected HEAD is only used for committed Git file diffs");
      if(item.workspace_kind==="files"&&file){
        if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
        await project(item.workspace);
        const preview=await managedWorkspaces.preview(main,item,file);
        return {id:item.id,preview,reviewVersion:reviewVersion(preview)};
      }
      if(item.workspace_kind==="files"&&gitEvidence){
        if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
        await project(item.workspace);
        const plan=await managedWorkspaces.plan(main,item);
        return {...item,files:{...plan,changes:plan.changes.slice(0,200),totalChanges:plan.changes.length,truncated:plan.changes.length>200}};
      }
      if(!gitEvidence||item.mode!=="write"||!item.workspace||!item.base_sha)return item;
      const {candidate,branch}=await worktree(main,item.workspace);
      if(branch!==item.branch)throw new Error("Workspace branch changed");
      const head=await git(candidate,"rev-parse","HEAD");
      await git(candidate,"merge-base","--is-ancestor",item.base_sha,head);
      if(expectedHead&&expectedHead!==head)throw new Error("Git HEAD changed; refresh the change list");
      // In working-tree mode compare the task base to the current checkout, not
      // just HEAD. Keep ignored files out and never mutate the index.
      const compare=workingTree?[item.base_sha]:[item.base_sha,head];
      const changed=await gitRaw(candidate,"diff","--no-renames","--no-ext-diff","--no-textconv","--ignore-submodules=dirty","--name-status","-z",...compare,"--");
      const records=changed.split("\0");if(records.at(-1)==="")records.pop();
      if(records.length%2)throw new Error("Incomplete Git change list");
      const trackedStatus=new Map();
      for(let i=0;i<records.length;i+=2)trackedStatus.set(records[i+1],records[i]);
      const tracked=[...trackedStatus.keys()];
      const untracked=workingTree?(await gitRaw(candidate,"ls-files","--others","--exclude-standard","-z","--")).split("\0").filter(Boolean):[];
      const changedPaths=[...new Set([...tracked,...untracked])];
      async function recheck(){
        const current=await dashboardAccess(who,teamId),latest=teams.detail(who,teamId,taskId);
        if(!current.projectRefs.includes(item.workspace)||latest.workspace!==item.workspace||latest.owner!==item.owner||latest.base_sha!==item.base_sha||latest.branch!==item.branch)throw new Error("Task or workspace changed; refresh the change list");
        if(workingTree&&(await git(candidate,"rev-parse","HEAD")!==head||await git(candidate,"symbolic-ref","--short","HEAD")!==branch))throw new Error("Git checkout changed; refresh the change list");
      }
      if(file){
        if(!changedPaths.includes(file))throw new Error("File is not in the inspected change list");
        const isNew=workingTree&&untracked.includes(file);
        if(isNew&&tracked.includes(file))throw new Error("File has conflicting index and working-tree entries; preview unavailable");
        if(isNew){
          // Never use --no-index on directories, symlinks, or outside the
          // authorized checkout. Git's literal path is derived from ls-files.
          const target=path.resolve(candidate.root,file),relative=path.relative(candidate.root,target);
          if(!relative||relative===".."||relative.startsWith(".."+path.sep)||path.isAbsolute(relative)||!samePath(await realpath(target),target)||!(await lstat(target)).isFile())throw new Error("Untracked file is not a regular file inside the workspace");
        }
        const flags=["--no-ext-diff","--no-textconv","--no-color","--unified=3"];
        const args=isNew?["diff","--no-index",...flags,"--","/dev/null",file]:["diff","--no-renames","--ignore-submodules=dirty",...flags,...compare,"--",file];
        const result=await authorityExecutor.exec({command:[await resolveGitExecutable(),"--no-optional-locks","--literal-pathspecs",...args],cwd:candidate.root,access:"readOnly",timeoutMs:15000});
        if(result.exitCode!==0&&!(isNew&&result.exitCode===1))throw new Error("Git file diff inspection failed");
        const diff=result.stdout.slice(0,24000);
        if(workingTree&&!diff&&!result.stdoutTruncated)throw new Error("File changed during inspection; refresh the change list");
        await recheck();
        const gitFile={file,head,diff,truncated:!!result.stdoutTruncated||result.stdout.length>diff.length,...(workingTree?{workingTree:true}:{})};
        return {id:item.id,gitFile,reviewVersion:reviewVersion(gitFile)};
      }
      if(workingTree){
        await recheck();
        return {...item,git:{head,changedPaths:changedPaths.slice(0,200),totalPaths:changedPaths.length,pathsTruncated:changedPaths.length>200,untrackedPaths:changedPaths.slice(0,200).filter(p=>untracked.includes(p)),entries:changedPaths.slice(0,200).map(file=>({file,kind:untracked.includes(file)&&trackedStatus.has(file)?"conflict":untracked.includes(file)?"added":({A:"added",D:"deleted",M:"modified",T:"modified",U:"conflict"})[trackedStatus.get(file)]??"modified"})),workingTree:true,committedOnly:false}};
      }
      const stats=await git(candidate,"diff","--no-ext-diff","--no-textconv","--stat",item.base_sha,head,"--");
      const diffResult=await authorityExecutor.exec({command:[await resolveGitExecutable(),"--no-optional-locks","diff","--no-ext-diff","--no-textconv","--no-color","--unified=3",item.base_sha,head,"--"],cwd:candidate.root,access:"readOnly",timeoutMs:15000});
      if(diffResult.exitCode!==0)throw new Error("Git diff inspection failed");
      const diff=diffResult.stdout.slice(0,24000);
      const dirty=!!await git(candidate,"status","--porcelain=v1","--untracked-files=all");
      return {...item,git:{head,changedPaths:changedPaths.slice(0,200),totalPaths:changedPaths.length,pathsTruncated:changedPaths.length>200,stats,diff,diffTruncated:!!diffResult.stdoutTruncated||diffResult.stdout.length>diff.length,dirty,committedOnly:true}};
    }
    tool("team.inspect","Read task brief, criteria, evidence, blockers and submission. Optionally inspect actual Git changes in the authorized worker workspace. workingTree:true compares the task base to current checkout, including non-ignored untracked files. Default remains committed HEAD. No merge or write.",obj({...teamField,taskId:ref,gitEvidence:z.boolean().default(false),file:z.string().min(1).max(4096).optional(),expectedHead:z.string().regex(/^[0-9a-f]{40,64}$/).optional(),workingTree:z.boolean().default(false)}),inspectTaskChanges,true,interactiveMeta);
    tool("team.scan","Explicitly inspect authorized team workspaces for potentially overlapping changes or logical/allocated storage. Bounded read-only scan; never performs a merge, copy or cleanup.",obj({...teamField,kind:z.enum(["conflicts","storage"])}),async(who,{teamId,kind})=>{
      const main=await authorizedTeam(who,teamId);
      const snapshot=teams.dashboard(who,teamId);
      if(snapshot.team.role!=="leader")throw new Error("Only the team leader can scan all workspaces");
      if(scans.has(teamId))throw new Error("A workspace scan is already running");
      scans.add(teamId);
      try{
        const tasks=snapshot.tasks.filter(t=>t.mode==="write"&&t.workspace&&["claimed","submitted"].includes(t.state));
        const items=[],paths=new Map(),deadline=Date.now()+25000;
        for(const t of tasks.slice(0,16)){
          if(Date.now()>deadline)break;
          const entry={taskId:t.id,title:t.title,owner:t.owner,workspace:t.workspace,branch:t.branch};
          try{
            if(t.workspace_kind==="files"&&managedWorkspaces&&kind==="conflicts"){
              const plan=await managedWorkspaces.plan(main,t);
              entry.changedCount=plan.changes.length;
              entry.sourceConflicts=plan.conflicts;
              for(const change of plan.changes){if(!paths.has(change.file))paths.set(change.file,[]);paths.get(change.file).push(t.id);}
              items.push(entry);continue;
            }
            const {candidate,branch}=t.workspace_kind==="files"?{candidate:await project(t.workspace),branch:null}:await worktree(main,t.workspace);
            if(branch!==t.branch)throw new Error("Workspace branch changed");
            if(kind==="conflicts"){
              const head=await git(candidate,"rev-parse","HEAD");
              await git(candidate,"merge-base","--is-ancestor",t.base_sha,head);
              const changed=await gitRaw(candidate,"diff","--name-only","-z",t.base_sha,"--");
              const untracked=await gitRaw(candidate,"ls-files","--others","--exclude-standard","-z");
              const files=[...new Set((changed+untracked).split("\0").filter(Boolean))];
              entry.head=head;entry.changedCount=files.length;entry.truncated=files.length>5000;
              for(const file of files.slice(0,5000)){
                if(!paths.has(file))paths.set(file,[]);
                paths.get(file).push(t.id);
              }
            }else{
              const script="import {inspectWorkspace} from "+JSON.stringify(new URL("./smart-workspace.mjs",import.meta.url).href)+"; console.log(JSON.stringify(await inspectWorkspace(process.cwd(),{maxEntries:20000})));";
              const result=await authorityExecutor.exec({command:[process.execPath,"--input-type=module","-e",script],cwd:candidate.root,access:"readOnly",timeoutMs:15000});
              if(result.exitCode!==0||result.stdoutTruncated)throw new Error("Storage inspection unavailable");
              const storage=JSON.parse(result.stdout);
              entry.storage={logicalBytes:storage.logicalBytes,allocatedBytes:storage.allocatedBytes,uniquePhysicalBytes:null,freeVolumeBytes:storage.freeVolumeBytes,truncated:storage.truncated};
            }
          }catch(error){entry.error=error.message;}
          items.push(entry);
        }
        const overlaps=[...paths].filter(([,ids])=>ids.length>1).map(([file,taskIds])=>({file,taskIds}));
        return {kind,at:Date.now(),items,overlaps:overlaps.slice(0,200),overlapCount:overlaps.length,
          incomplete:items.length<tasks.length||items.some(x=>x.error||x.truncated||x.storage?.truncated)||overlaps.length>200,modelTurnStarted:false};
      }finally{scans.delete(teamId);}
    },true,interactiveMeta);
    tool("team.control","Teams workflow and compatibility actions: request_resume (teamId; requires local CLI approval), resume (teamId, requestId), rename (teamId, name; coordinator only), join_claim (teamId, taskId, memberName, optional launchId for native invitations), search_batch (teamId, taskId, queries), publish_batch (teamId, notes, batchId), submit_bundle (teamId, taskId, result, evidence), performance (teamId), providers (teamId), provider_call (teamId, taskId, provider auto/codegraph/rtk, operation incl. symbol, query?), context_read (teamId, taskId, paths, queries, cursor?). Also mission_plan (objective, tasks with unique key, deps by key, priority, parallelism) on a new empty team; mission_status; mailbox_send (taskId, memberName, text, requestKey), mailbox_review (taskId, memberName, file, side, line, version, expectedHead for Git, text, requestKey), mailbox_list (taskId), mailbox_ack (taskId, instructionId); link_chat (current owner, user-supplied chat URL or null, confirmed); report_batch/verify_batch/reopen_batch, report, verify, reopen, blocker, transfer and exclude_future. No model turn or conversation launch.",z.discriminatedUnion("action",[
      obj({...teamField,action:z.literal("mission_plan"),objective:z.string().min(1).max(4000),parallelism:z.number().int().min(1).max(4).default(4),tasks:z.array(missionSpec).min(1).max(16)}),
      obj({...teamField,action:z.literal("mission_status")}),
      obj({...teamField,action:z.literal("thread_resume_prompt"),taskId:ref}),
      obj({...teamField,action:z.literal("mailbox_send"),taskId:ref,memberName:label,text:z.string().min(1).max(2000),requestKey:batchKey}),
      obj({...teamField,action:z.literal("mailbox_review"),taskId:ref,memberName:label,file:z.string().min(1).max(4096),side:z.enum(["original","proposed"]),line:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),version:versionHash,expectedHead:z.string().regex(/^[0-9a-f]{40,64}$/).optional(),workingTree:z.boolean().default(false),text:z.string().trim().min(1).max(1000),requestKey:batchKey}),
      obj({...teamField,action:z.literal("mailbox_list"),taskId:ref}),
      obj({...teamField,action:z.literal("mailbox_ack"),taskId:ref,instructionId:ref}),
      obj({...teamField,action:z.literal("link_chat"),taskId:ref,memberName:label,url:z.string().max(128).nullable(),confirmed:z.literal(true)}),
      obj({...teamField,action:z.literal("request_resume")}),
      obj({...teamField,action:z.literal("resume"),requestId:ref}),
      obj({...teamField,action:z.literal("rename"),name:label}),
      obj({...teamField,action:z.literal("join_claim"),taskId:ref,memberName:label,launchId:ref.optional()}),
      obj({...teamField,action:z.literal("search_batch"),taskId:ref,queries:z.array(searchSpec).min(1).max(5)}),
      obj({...teamField,action:z.literal("publish_batch"),notes:noteBatch,batchId:batchKey}),
      obj({...teamField,action:z.literal("submit_bundle"),taskId:ref,result:body,evidence:z.array(evidenceSpec).max(24).default([])}),
      obj({...teamField,action:z.literal("performance")}),
      obj({...teamField,action:z.literal("providers")}),
      obj({...teamField,action:z.literal("context_read"),taskId:ref,paths:z.array(z.string().min(1).max(512)).min(1).max(5),queries:z.array(z.string().trim().min(1).max(512)).min(1).max(5),cursor:z.string().max(2048).optional()}),
      obj({...teamField,action:z.literal("provider_call"),taskId:ref,provider:z.enum(["auto","rtk","codegraph"]),operation:z.enum(["status","diff_stat","log","symbol","context","impact","callers"]),query:z.string().min(1).max(240).optional()}),
      obj({...teamField,taskId:ref,action:z.enum(["report","verify","reopen"]),criterionId:ref,note:body}),
      obj({...teamField,taskId:ref,action:z.enum(["report_batch","verify_batch","reopen_batch"]),entries:evidenceBatch}),
      obj({...teamField,taskId:ref,action:z.literal("blocker"),reason:z.string().min(1).max(1000).nullable()}),
      obj({...teamField,taskId:ref,action:z.literal("transfer"),memberName:label,note:body}),
      obj({...teamField,taskId:ref,action:z.literal("exclude_future"),relative:z.string().min(1).max(4096),confirmed:z.literal(true)}),
    ]),async(who,args,ctx)=>{
      const currentAccess=await dashboardAccess(who,args.teamId);
      if(args.action==="mission_plan"){
        teams.createMission(who,args.teamId,args);
        return {...await dashboard(who,args.teamId),workflow:workflowFor()};
      }
      if(args.action==="mission_status")return {mission:teams.mission(who,args.teamId),modelTurnStarted:false};
      if(args.action==="mailbox_review"){
        if(teams.dashboard(who,args.teamId).team.role!=="leader")throw new Error("Only the coordinator can queue a diff review");
        const item=teams.inspectTask(who,args.teamId,args.taskId);
        if(item.state!=="claimed"||item.owner!==args.memberName||!item.workspace||item.mode!=="write")throw new Error("Task owner changed or is not active; refresh before sending");
        const inspected=await inspectTaskChanges(who,{teamId:args.teamId,taskId:args.taskId,gitEvidence:true,file:args.file,expectedHead:args.expectedHead,workingTree:args.workingTree});
        const text=reviewInstruction(inspected.gitFile??inspected.preview,args);
        const latestAccess=await dashboardAccess(who,args.teamId),latest=teams.inspectTask(who,args.teamId,args.taskId);
        if(!latestAccess.projectRefs.includes(item.workspace)||latest.workspace!==item.workspace||latest.base_sha!==item.base_sha||latest.owner!==item.owner||latest.state!=="claimed")throw new Error("Task or workspace changed; refresh before sending");
        return teams.sendInstruction(who,args.teamId,args.taskId,args.memberName,text,args.requestKey);
      }
      if(["mailbox_send","mailbox_list","mailbox_ack"].includes(args.action)){
        const item=teams.inspectTask(who,args.teamId,args.taskId);
        if(item.workspace&&!currentAccess.projectRefs.includes(item.workspace)&&teams.managedWorkspaceMeta(item.id)?.status!=="cleaned")throw new Error("Task workspace is no longer authorized");
        if(args.action==="mailbox_send")return teams.sendInstruction(who,args.teamId,args.taskId,args.memberName,args.text,args.requestKey);
        if(args.action==="mailbox_ack")return teams.acknowledgeInstruction(who,args.teamId,args.taskId,args.instructionId);
        return {instructions:teams.instructions(who,args.teamId,args.taskId),modelTurnStarted:false};
      }
      if(args.action==="thread_resume_prompt"){
        const active=teams.active(who);
        if(!active||active.team!==args.teamId||active.id!==args.taskId||active.state!=="claimed")throw new Error("This conversation does not own the active task");
        const snapshot=await dashboard(who,args.teamId,{taskId:args.taskId});
        if(!snapshot.detail||!snapshot.tasks.some(t=>t.id===args.taskId&&t.workspaceAuthorized!==false))throw new Error("Task workspace is no longer authorized");
        return {prompt:"Resume only your active Rootbound task "+args.taskId+" in team "+args.teamId+". Inspect the task, coordinator review and addressed instructions via team.control mailbox_list. Acknowledge actionable instructions with mailbox_ack before acting. Follow the existing permissions and report your progress. If ownership has changed, stop without acting. Do not claim another task.",modelTurnStarted:false};
      }
      if(args.action==="link_chat"){
        teams.assertLeader(who,args.teamId);
        const item=teams.inspectTask(who,args.teamId,args.taskId);
        if(item.workspace&&!currentAccess.projectRefs.includes(item.workspace)&&teams.managedWorkspaceMeta(item.id)?.status!=="cleaned")throw new Error("Task workspace is no longer authorized");
        return teams.linkChat(who,args.teamId,args.taskId,args.memberName,args.url);
      }
      if(args.action==="request_resume"){
        const request=teams.requestResume(who,args.teamId,currentAccess.connectionId);
        return {...request,...(request.requestId?{localApprovalCommand:"rootbound teams approve-resume "+request.requestId}:{})};
      }
      if(args.action==="resume"){
        if((coordinationCalls.get(args.teamId)||0)>1)throw new Error("A team coordination request is still in progress; retry after it completes");
        teams.resume(who,args.teamId,args.requestId,currentAccess.connectionId);
        return dashboard(who,args.teamId);
      }
      if(args.action==="rename"){teams.rename(who,args.teamId,args.name);return dashboard(who,args.teamId);}
      if(args.action==="join_claim"){
        if(args.launchId){
          teams.joinLaunch(who,args.teamId,args.taskId,args.launchId);
          const existing=teams.inspectTask(who,args.teamId,args.taskId);
          return {joined:true,task:["submitted","accepted"].includes(existing.state)?teams.detail(who,args.teamId,args.taskId):await claimTask(who,{teamId:args.teamId,taskId:args.taskId,expectedLaunchId:args.launchId},ctx),workflow:workflowFor()};
        }
        teams.join(who,args.teamId,args.memberName,args.taskId);
        return {joined:true,task:await claimTask(who,{teamId:args.teamId,taskId:args.taskId},ctx),workflow:workflowFor()};
      }
      if(args.action==="submit_bundle")return submitTask(who,args);
      if(args.action==="publish_batch")return teams.publishBatch(who,args.teamId,args.notes,args.batchId);
      if(args.action==="performance")return performanceSnapshot(who,args);
      if(args.action==="providers"){teams.status(who,args.teamId);return {...providerCatalogue(),contextCapture:captureReadiness()};}
      if(args.action==="context_read"){
        const current=teams.active(who);
        if(!current||current.team!==args.teamId||current.id!==args.taskId||current.state!=="claimed")throw new Error("Claim the exact task before context capture");
        const response=await guarded(who,"codex.context_read",{},ctx,async({cwd})=>typedToolResponse(async()=>runContextCapture({authorityExecutor,cwd,paths:args.paths,queries:args.queries,cursor:args.cursor,connectionId:(await access()).connectionId,statePaths,signal:ctx?.mcpReq?.signal??ctx?.signal}),{operation:"context_read"}));
        if(response.isError)throw Object.assign(new Error(response.structuredContent?.error??"Context capture failed"),{code:response.structuredContent?.errorCode??"CONTEXT_CAPTURE_FAILED"});
        return response.structuredContent;
      }
      if(args.action==="provider_call"){
        const current=teams.active(who);
        if(!current||current.team!==args.teamId||current.id!==args.taskId||current.state!=="claimed")throw new Error("Claim the exact task before using a context provider");
        const provider=resolveContextProvider(args.provider,args.operation);
        const response=await guarded(who,"codex.provider_"+provider,{},ctx,async({cwd})=>typedToolResponse(()=>runContextProvider({provider,operation:args.operation,query:args.query,cwd,mode:current.mode,authorityExecutor}),{operation:"context_provider"}));
        if(response.isError)throw Object.assign(new Error(response.structuredContent?.error??"Context provider failed"),{code:response.structuredContent?.errorCode??"CONTEXT_PROVIDER_FAILED",details:response.structuredContent});
        return {...response.structuredContent,routing:{requestedProvider:args.provider,selectedProvider:provider,revision:providerRouting.revision}};
      }
      if(args.action==="search_batch"){
        const current=teams.active(who);
        if(!current||current.team!==args.teamId||current.id!==args.taskId||current.state!=="claimed")throw new Error("Claim the exact task before batch search");
        const response=await guarded(who,"codex.search_many",{queries:args.queries},ctx,async({cwd,queries})=>typedToolResponse(async()=>{
          const searches=[];
          for(const spec of queries){
            const signal=ctx?.mcpReq?.signal??ctx?.signal;
            if(signal?.aborted)throw signal.reason??new Error("Request cancelled");
            const result=await searchPageAuthorized({authorityExecutor,cwd,...spec,includeSensitive:false});
            searches.push({query:spec.query,glob:spec.glob??null,count:result.count,results:result.results,hasMore:result.hasMore,nextCursor:result.nextCursor});
          }
          return {status:"ok",searches,logicalOperations:searches.length};
        },{operation:"search_many"}));
        if(response.isError)throw new Error(response.structuredContent?.error??"Batch search failed");
        return response.structuredContent;
      }
      if(args.action==="exclude_future"){
        teams.assertLeader(who,args.teamId);
        teams.inspectTask(who,args.teamId,args.taskId);
        if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
        const result=await managedWorkspaces.appendExclusion(await authorizedTeam(who,args.teamId),args.relative);
        teams.coordinationEvent(who,args.teamId,"future_exclusion_added",{taskId:args.taskId,relative:args.relative});
        return result;
      }
      if(args.action==="blocker")return teams.blocker(who,args.teamId,args.taskId,args.reason);
      if(args.action==="transfer")return exclusive(args.taskId,async()=>{
        const main=await authorizedTeam(who,args.teamId);
        const item=teams.detail(who,args.teamId,args.taskId);
        if(item.workspace_kind==="files"){
          await project(item.workspace);
          if(!managedWorkspaces||!await managedWorkspaces.enabled(main))throw new Error("Managed workspace permission disabled");
        }else if(item.mode==="write"){
          const {branch}=await worktree(main,item.workspace);
          if(branch!==item.branch)throw new Error("Workspace branch changed");
        }
        return teams.transfer(who,args.teamId,args.taskId,args.memberName,args.note);
      });
      if(args.action.endsWith("_batch"))return teams.criterionBatch(who,args.teamId,args.taskId,args.action.slice(0,-6),args.entries);
      return teams.criterion(who,args.teamId,args.taskId,args.criterionId,args.action,args.note);
    },false,interactiveMeta);
    tool("team.integrate","Leader integrates a reviewed managed file submission into the original project, after explicit user approval of the preview and digest. Backups and recovery journal are retained. Rollback is available before acceptance. Never auto-integrates.",z.discriminatedUnion("action",[
      obj({...teamField,taskId:ref,action:z.literal("apply"),digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}),
      obj({...teamField,taskId:ref,action:z.literal("rollback"),confirmed:z.literal(true)}),
    ]),async(who,args)=>{
      if(!managedWorkspaces)throw new Error("Managed workspace service unavailable");
      const main=await authorizedTeam(who,args.teamId);
      teams.assertLeader(who,args.teamId);
      return exclusive(args.taskId,async()=>{
        const item=args.action==="apply"?teams.assertReviewReady(who,args.teamId,args.taskId):teams.inspectTask(who,args.teamId,args.taskId);
        if(item.workspace_kind!=="files")throw new Error("This is not a managed file task");
        await project(item.workspace);
        const result=args.action==="apply"?await managedWorkspaces.integrate(main,item,args.digest):await managedWorkspaces.rollback(main,item);
        teams.coordinationEvent(who,args.teamId,args.action==="apply"?"integrated":"integration_rolled_back",{taskId:args.taskId});
        return result;
      });
    },false,interactiveMeta);
    for(const [name,kind] of [["team.memory","memory"],["team.messages","message"]]){
      tool(name,"Publish a concise project note or read the paginated team event log. For collective memory use notes and batchId, or team.control publish_batch. Does not wake inactive conversations.",obj({...teamField,text:body.optional(),to:label.optional(),after:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),...(kind==="memory"?{notes:noteBatch.optional(),batchId:batchKey.optional()}: {})}),async(who,{teamId,text,to,after,notes,batchId})=>{
        await dashboardAccess(who,teamId);
        if(notes!==undefined||batchId!==undefined){
          if(!notes||!batchId||text!==undefined||to!==undefined||after!==0)throw new Error("Use notes and batchId without text, recipient or cursor");
          return teams.publishBatch(who,teamId,notes,batchId);
        }
        return text===undefined?teams.events(who,teamId,after):teams.publish(who,teamId,kind,text,to??null);
      },false,interactiveMeta);
    }
  }
  return {register,invoke,isScopedCall:()=>scopedCall.getStore()===true};
}
