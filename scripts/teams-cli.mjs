import path from "node:path";
import { resolveRootboundPaths,ensureRootboundStateDirs } from "../src/state-paths.mjs";
import { openStateStore } from "../src/state-store.mjs";
import { openTeamStore } from "../src/team-store.mjs";
import { resolveProjectRoot,projectRefForRoot } from "../src/project-registry.mjs";
import { createRuntimeProjectAccessProvider } from "../src/workspace-tools.mjs";
import { enableManagedPolicy } from "../src/team-managed-workspaces.mjs";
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
  else if(action==="enable"){
    if(flags.some(f=>!["--allow-copy","--keep-workspaces"].includes(f)))throw new Error("Unknown flag. Use --allow-copy or --keep-workspaces");
    const result=await enableManagedPolicy({teams,store,access,source:input,allowCopy:flags.includes("--allow-copy"),autoClean:!flags.includes("--keep-workspaces")});
    console.log(JSON.stringify({enabled:true,project:result.source,workspaceParent:result.parent,allowCopy:result.allowCopy,autoClean:result.autoClean,next:"Restart Rootbound once, then refresh the ChatGPT connector. Automatic workspaces are now persistently authorized for this project and connection."},null,2));
  }else if(action==="disable"){
    const {root}=await resolveProjectRoot(input),ref=projectRefForRoot(root);
    const policy=teams.workspacePolicy(access.connectionId,ref);
    if(!policy)throw new Error("No managed workspace policy for project");
    teams.setWorkspacePolicy(access.connectionId,ref,{...policy,enabled:false});
    console.log("Automatic provisioning and integration disabled. Existing workspaces and journals are retained. Restart Rootbound to refresh Teams availability.");
  }else throw new Error("Usage: rootbound teams enable PROJECT [--allow-copy] [--keep-workspaces] | disable PROJECT | status");
}catch(e){console.error(e.message);process.exitCode=1;}
finally{teams?.close();store?.close();}
