import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { teamIdentity } from "./team-sessions.mjs";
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
export const TEAM_TOOL_NAMES=Object.freeze(["team.create","team.join","team.status","team.tasks","team.claim","team.submit","team.review","team.memory","team.messages"]);
const uri="ui://rootbound/teams-v1.html";
const readonlyTools=new Set(["codex.repo_search","codex.read_many","codex.git_status","codex.git_diff","codex.project_context","codex.skill_list","codex.skill_read"]);
const commandControls=new Set(["codex.command_poll","codex.command_write","codex.command_terminate"]);
const writeTools=new Set(["codex.apply_patch","codex.precise_edit","codex.command_start","codex.command_exec"]);
const activeStatuses=new Set(["starting","running","stopping"]);
const samePath=(left,right)=>process.platform==="win32"?left.toLowerCase()===right.toLowerCase():left===right;

export function createTeamsRuntime({teams,store,projectAccessProvider,authorityExecutor,maxConcurrent=4}) {
  const scopedCall=new AsyncLocalStorage();
  const busy=new Set();
  const starting=new Set();
  async function access() {
    const current=await projectAccessProvider();
    if (!current?.enforced || !current.connectionId) throw new Error("Teams requires a saved, scoped Rootbound connection");
    return current;
  }
  async function identity(ctx) { return teamIdentity(ctx,(await access()).connectionId); }
  async function project(ref) {
    const current=await access();
    const scope=resolveProjectScope({projects:store.listProjects(),allowedProjectRefs:current.projectRefs,projectRef:ref});
    if (!scope.project.trusted) throw new Error("Workspace is not locally trusted");
    const root=await realpath(scope.projectRoot);
    const auth=await authorityExecutor.resolveAuthority({cwd:root,access:"readOnly",timeoutMs:10000});
    if (!auth.trustedAncestor || !samePath(await realpath(auth.trustedAncestor),root)) throw new Error("Workspace requires exact-root trust");
    return {...scope.project,root};
  }
  async function authorizedTeam(who,teamId) {
    return project(teams.lookup(who,teamId).projectRef);
  }
  async function git(workspace,...args) {
    const result=await authorityExecutor.exec({command:[await resolveGitExecutable(),"--no-optional-locks",...args],cwd:workspace.root,access:"readOnly",timeoutMs:15000});
    if(result.exitCode!==0 || result.stdoutTruncated || result.stderrTruncated) throw new Error("Git validation failed: "+args[0]);
    return result.stdout.trim();
  }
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
    return teams.commands(taskId).some(id=>activeStatuses.has(store.getCommand(id)?.status));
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
      if(!owner && task) return typedToolResponse(()=>{throw new Error("Command does not belong to the active task");},{operation:name});
      if(owner) {
        try {
          if(!task || task.id!==owner.task) throw new Error("Command is no longer associated with an active task");
          await authorizedTeam(who,task.team); await project(task.workspace);
        } catch(error) { return typedToolResponse(()=>{throw error;},{operation:name}); }
      }
      return handler(args,ctx);
    }
    if(!task) {
      if(teams.isWorker(who)&&name!=="codex.workspace_list")return typedToolResponse(()=>{throw new Error("Claim a Teams task or leave the team before using project tools");},{operation:name});
      return handler(args,ctx);
    }
    let acquired=false;
    try {
      if(!readonlyTools.has(name)&&!writeTools.has(name)) throw new Error("This tool is unavailable during an active Teams task; use the assigned workspace tools");
      if(args.bindingRef||args.rescueRef) throw new Error("Continuity bindings cannot be combined with a Teams task");
      if(busy.has(task.id)||hasCommands(task.id)) throw new Error("Another operation is active for this task");
      if((task.mode==="readonly"||task.state==="submitted")&&writeTools.has(name)&&!(name==="codex.command_exec"&&args.access==="readOnly")) throw new Error("Task is read-only");
      busy.add(task.id); acquired=true;
      await authorizedTeam(who,task.team);
      const workspace=await project(task.workspace);
      teams.touch(who,task.team);
      if(args.cwd) {
        const requested=await realpath(path.resolve(workspace.root,args.cwd));
        if(!samePath(requested,workspace.root)) throw new Error("Use the assigned workspace root as cwd");
      }
      if(name==="codex.command_start") {
        const active=teams.commandIds().filter(id=>activeStatuses.has(store.getCommand(id)?.status)).length;
        if(active+starting.size>=maxConcurrent) throw new Error("Teams long-command capacity reached");
        starting.add(task.id);
      }
      const result=await scopedCall.run(true,()=>handler({...args,cwd:workspace.root},ctx));
      if(name==="codex.command_start" && !result?.isError && result?.structuredContent?.commandId) {
        teams.recordCommand(who,task.id,result.structuredContent.commandId);
      }
      return result;
    } catch(error) { return typedToolResponse(()=>{throw error;},{operation:name}); }
    finally { if(acquired){busy.delete(task.id);starting.delete(task.id);} }
  }
  function register(server) {
    function tool(name,description,schema,fn,readOnly=false,meta=null) {
      server.registerTool(name,{description,inputSchema:schema,annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:false,openWorldHint:false},...(meta?{_meta:meta}:{})},
        (args,ctx)=>typedToolResponse(async()=>fn(await identity(ctx),args),{operation:name}));
    }
    const obj=fields=>z.object(fields).strict();
    tool("team.create","Create a persistent model-free team for an already authorized project.",obj({name:label,projectRef,memberName:label}),async(who,args)=>{
      await project(args.projectRef);return teams.create(who,args);
    });
    tool("team.join","Join an existing team from a separate ChatGPT conversation.",obj({...teamField,name:label.optional(),leave:z.boolean().default(false)}),async(who,{teamId,name,leave})=>{
      await authorizedTeam(who,teamId);if(leave)return teams.leave(who,teamId);if(!name)throw new Error("Joining requires a member name");return teams.join(who,teamId,name);
    });
    server.registerResource("Rootbound Teams",uri,{title:"Rootbound Teams",mimeType:"text/html;profile=mcp-app"},async()=>({contents:[{uri,mimeType:"text/html;profile=mcp-app",text:readFileSync(new URL("./teams-widget.html",import.meta.url),"utf8")}]}));
    tool("team.status","Discover teams or inspect a joined team's task board and members. Last seen is not model activity.",obj({teamId:ref.optional()}),async(who,{teamId})=>{
      if(!teamId) {
        const current=await access();
        return {teams:teams.list(who).filter(t=>current.projectRefs.includes(t.projectRef))};
      }
      await authorizedTeam(who,teamId);return teams.status(who,teamId);
    },true,{ui:{resourceUri:uri,visibility:["model","app"]},"openai/outputTemplate":uri});
    tool("team.tasks","Leader creates or assigns tasks; owner/leader releases a claimed task without deleting files.",z.discriminatedUnion("action",[
      obj({...teamField,action:z.literal("add"),title:label,brief:body,mode:z.enum(["readonly","write"]),deps:z.array(ref).max(32).default([])}),
      obj({...teamField,action:z.literal("release"),taskId:ref,note:body}),
      obj({...teamField,action:z.literal("assign"),taskId:ref,memberName:label.nullable()}),
    ]),async(who,args)=>{
      await authorizedTeam(who,args.teamId);
      if(args.action==="add") return teams.addTask(who,args.teamId,args);
      if(args.action==="assign") return teams.assign(who,args.teamId,args.taskId,args.memberName);
      return exclusive(args.taskId,()=>teams.release(who,args.teamId,args.taskId,args.note));
    });
    tool("team.claim","Atomically claim an available task, optionally choosing the next eligible task and an authorized clean workspace automatically. Read-only tasks use the original project.",obj({...teamField,taskId:ref.optional(),workspaceRef:projectRef.optional()}),async(who,{teamId,taskId,workspaceRef})=>{
      const main=await authorizedTeam(who,teamId);
      const current=teams.active(who);
      taskId=taskId??(current?.team===teamId?current.id:teams.available(who,teamId)[0]?.id);
      if(!taskId)throw new Error("No eligible tasks available");
      const item=teams.inspectTask(who,teamId,taskId);
      if(current?.id===taskId && current.state==="claimed" && (item.mode==="readonly"||!workspaceRef||workspaceRef===current.workspace)) return item;
      if(item.mode==="readonly") return teams.claim(who,teamId,taskId,main.projectRef);
      return exclusive(taskId,async()=>{
        const validate=async(ref)=>{
          const {candidate,branch}=await worktree(main,ref);
          if(await git(candidate,"status","--porcelain=v1","--untracked-files=all")) throw new Error("Workspace must be clean at claim");
          const baseSha=await git(candidate,"rev-parse","HEAD");
          await git(main,"merge-base","--is-ancestor",baseSha,"HEAD");
          return {baseSha,branch};
        };
        if(workspaceRef)return teams.claim(who,teamId,taskId,workspaceRef,await validate(workspaceRef));
        for(const candidate of (await access()).projectRefs){
          if(candidate===main.projectRef)continue;
          let info;
          try{info=await validate(candidate);}catch{continue;}
          try{return teams.claim(who,teamId,taskId,candidate,info);}
          catch(error){if(!String(error.message).includes("Workspace already reserved"))throw error;}
        }
        throw new Error("No eligible clean Teams workspace available. Create and connect one locally.");
      });
    });
    tool("team.submit","Submit evidence and test results. For a write task the server independently verifies a clean worktree and records its HEAD commit.",obj({...teamField,taskId:ref,result:body}),async(who,{teamId,taskId,result})=>{
      const main=await authorizedTeam(who,teamId);
      return exclusive(taskId,async()=>{
        const current=teams.active(who);
        if(!current||current.id!==taskId||current.team!==teamId) throw new Error("Task is not claimed by this session");
        if(current.state==="submitted"&&current.result===result.trim())return teams.inspectTask(who,teamId,taskId);
        if(current.state!=="claimed")throw new Error("Task is already submitted");
        let commit=null;
        if(current.mode==="write"){
          const {candidate,branch}=await worktree(main,current.workspace);
          if(branch!==current.branch||await git(candidate,"status","--porcelain=v1","--untracked-files=all")) throw new Error("Workspace branch changed or has uncommitted changes");
          commit=await git(candidate,"rev-parse","HEAD");
          if(commit===current.base_sha) throw new Error("No new commit to submit");
          await git(candidate,"merge-base","--is-ancestor",current.base_sha,commit);
        }
        return teams.submit(who,teamId,taskId,result,commit);
      });
    });
    tool("team.review","Leader requests changes or accepts work. Acceptance of write tasks requires its submitted commit already merged into the team project.",obj({...teamField,taskId:ref,accept:z.boolean(),note:body}),async(who,{teamId,taskId,accept,note})=>{
      const main=await authorizedTeam(who,teamId);
      return exclusive(taskId,async()=>{
        const item=teams.inspectTask(who,teamId,taskId);
        if(accept&&item.mode==="write"){
          if(!item.commit_sha) throw new Error("No submitted commit");
          await git(main,"merge-base","--is-ancestor",item.commit_sha,"HEAD");
        }
        return teams.review(who,teamId,taskId,accept,note);
      });
    });
    for(const [name,kind] of [["team.memory","memory"],["team.messages","message"]]){
      tool(name,"Publish a concise project note or read the paginated team event log. Does not wake inactive conversations.",obj({...teamField,text:body.optional(),after:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0)}),async(who,{teamId,text,after})=>{
        await authorizedTeam(who,teamId);
        return text===undefined?teams.events(who,teamId,after):teams.publish(who,teamId,kind,text);
      });
    }
  }
  return {register,invoke,isScopedCall:()=>scopedCall.getStore()===true};
}
