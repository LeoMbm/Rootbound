import path from "node:path";
import { resolveRootboundPaths,ensureRootboundStateDirs } from "../src/state-paths.mjs";
import { openStateStore } from "../src/state-store.mjs";
import { openTeamStore } from "../src/team-store.mjs";
import { resolveProjectRoot,projectRefForRoot } from "../src/project-registry.mjs";
import { createRuntimeProjectAccessProvider } from "../src/workspace-tools.mjs";
import { runtimeStatus,isProcessAlive } from "../src/runtime-state.mjs";
import { resolveConnectionPaths } from "../src/connection-paths.mjs";
import { loadConnectionRegistry,getConnection } from "../src/connection-registry.mjs";
import { revokeConnectionProjectAccess } from "../src/connection-project-access.mjs";
import { enableManagedPolicy,recoverManagedWorkspace } from "../src/team-managed-workspaces.mjs";
const [action="status",input=".",...flags]=process.argv.slice(2);
const paths=resolveRootboundPaths();
let store,teams;
try{
  await ensureRootboundStateDirs(paths);
  store=await openStateStore({paths});
  teams=openTeamStore(path.join(paths.stateDir,"teams.sqlite3"));
  const access=await createRuntimeProjectAccessProvider({store,paths})();
  if(!access.enforced||!access.connectionId)throw new Error("Select a saved scoped Rootbound connection first");
  if(action==="status")console.log(JSON.stringify({connection:access.connectionId,policies:teams.workspacePolicies(access.connectionId).map(p=>({...p,workspaces:teams.managedWorkspaces(access.connectionId,p.projectRef).map(r=>({taskId:r.taskId,root:r.root,status:r.status,mode:r.mode,integration:r.integration?.status??null}))}))},null,2));
  else if(action==="approve-resume"){
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input)||flags.length)throw new Error("Usage: rootbound teams approve-resume REQUEST_ID");
    if(!process.stdin.isTTY||!process.stdout.isTTY)throw new Error("Approve from your own interactive Terminal, not a buffered remote command");
    const trusted=new Set(store.listProjects().filter(p=>p.trusted).map(p=>p.projectRef));
    const result=teams.approveResume(input,{connectionId:access.connectionId,projectRefs:access.projectRefs.filter(ref=>trusted.has(ref))});
    console.log(JSON.stringify({...result,next:"Return to the requesting chat and complete the resume. No tasks or project grants were changed."},null,2));
  }
  else if(action==="enable"){
    const options={};
    const exclude=[];
    for(const flag of flags){
      if(flag==="--allow-copy")options.allowCopy=true;
      else if(flag==="--keep-workspaces")options.autoClean=false;
      else if(flag==="--auto-clean")options.autoClean=true;
      else if(flag==="--strict-cow")options.allowCopy=false;
      else if(flag==="--allow-ui-exclusions")options.allowUiExclusions=true;
      else if(flag==="--deny-ui-exclusions")options.allowUiExclusions=false;
      else if(flag.startsWith("--exclude="))exclude.push(flag.slice(10));
      else if(flag.startsWith("--max-gb="))options.maxBytes=Math.floor(Number(flag.slice(9))*1024**3);
      else if(flag.startsWith("--max-total-gb="))options.maxTotalBytes=Math.floor(Number(flag.slice(15))*1024**3);
      else if(flag.startsWith("--max-workspaces="))options.maxWorkspaces=Number(flag.slice(17));
      else throw new Error("Unknown flag: "+flag);
    }
    const result=await enableManagedPolicy({teams,store,access,source:input,exclude,...options});
    console.log(JSON.stringify({enabled:true,project:result.source,workspaceParent:result.parent,allowCopy:result.allowCopy,autoClean:result.autoClean,exclude:result.limits.exclude,allowUiExclusions:result.allowUiExclusions,next:"Restart Rootbound once, then refresh the ChatGPT connector. Automatic workspaces are now persistently authorized for this project and connection."},null,2));
  }else if(action==="recover"){
    const status=await runtimeStatus(paths);
    if(status.running||[status.state?.mcpPid,status.state?.tunnelPid].some(isProcessAlive))throw new Error("Stop Rootbound before local recovery");
    if(!/^[-a-f0-9]{36}$/.test(input)||flags.length!==1||!["--retry","--rollback","--rollback-accepted"].includes(flags[0]))throw new Error("Usage: rootbound teams recover TASK_ID --retry|--rollback|--rollback-accepted");
    console.log(JSON.stringify(await recoverManagedWorkspace({teams,store,access,taskId:input,paths,action:flags[0].slice(2)}),null,2));
  }else if(action==="disable"){
    const {root}=await resolveProjectRoot(input),ref=projectRefForRoot(root);
    const policy=teams.workspacePolicy(access.connectionId,ref);
    if(!policy)throw new Error("No managed workspace policy for project");
    teams.setWorkspacePolicy(access.connectionId,ref,{...policy,enabled:false});
    const connection=getConnection(await loadConnectionRegistry({paths}),access.connectionId);
    const cpaths=resolveConnectionPaths({paths,connection});
    for(const record of teams.managedWorkspaces(access.connectionId,ref))await revokeConnectionProjectAccess({paths:cpaths,projectRef:record.workspaceRef});
    console.log("Automatic provisioning and integration disabled; managed workspace connection grants revoked. Files, journals and local trust records are retained. Stop Rootbound to terminate any ongoing commands.");
  }else throw new Error("Usage: rootbound teams enable PROJECT [--allow-copy] [--keep-workspaces] | disable PROJECT | status | approve-resume REQUEST_ID | recover TASK_ID --retry|--rollback|--rollback-accepted");
}catch(e){console.error(e.message);process.exitCode=1;}
finally{teams?.close();store?.close();}
