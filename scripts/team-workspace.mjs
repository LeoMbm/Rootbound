import path from "node:path";
import { realpath,access } from "node:fs/promises";
import { resolveRootboundPaths } from "../src/state-paths.mjs";
import { projectRefForRoot } from "../src/project-registry.mjs";
import { openTeamStore } from "../src/team-store.mjs";
import { createSmartWorkspace, planWorkspace, removeSmartWorkspace, inspectWorkspace, installWorkspaceDependencies } from "../src/smart-workspace.mjs";

const [action,source,destination,branch,mode,...directories]=process.argv.slice(2);
try {
  if (!source) throw new Error("Usage: rootbound team-workspace plan SOURCE [MODE] [DIR ...] | create SOURCE DEST BRANCH MODE [DIR ...] | remove SOURCE DEST | inspect DEST | deps DEST [clone|auto]");
  let result;
  if (action==="plan") result=await planWorkspace({source,mode:destination??"auto",sparse:[branch,mode,...directories].filter(Boolean)});
  else if(action==="create") {
    const maxBytes=process.env.ROOTBOUND_TEAM_WORKSPACE_MAX_BYTES===undefined?null:Number(process.env.ROOTBOUND_TEAM_WORKSPACE_MAX_BYTES);
    const teamMaxBytes=process.env.ROOTBOUND_TEAM_STORAGE_MAX_BYTES===undefined?null:Number(process.env.ROOTBOUND_TEAM_STORAGE_MAX_BYTES);
    result=await createSmartWorkspace({source,destination,branch,mode:mode??"auto",sparse:directories,maxBytes,teamMaxBytes,layout:process.env.ROOTBOUND_TEAM_GIT_LAYOUT??"isolated"});
  } else if(action==="inspect"&&!destination)result=await inspectWorkspace(source);
  else if(action==="deps"&&!branch)result=await installWorkspaceDependencies(source,destination??"clone");
  else if(action==="remove" && destination && !branch) {
    const filename=path.join(resolveRootboundPaths().stateDir,"teams.sqlite3");
    let store=null,reserved=false;
    const ref=projectRefForRoot(await realpath(destination));
    try {
      let exists=true;
      try{await access(filename);}catch(error){if(error.code!=="ENOENT")throw error;exists=false;}
      if(exists){store=openTeamStore(filename);store.reserveCleanup(ref);reserved=true;}
      result=await removeSmartWorkspace({source,destination});
    }finally{
      try{if(reserved)store.releaseCleanup(ref);}finally{store?.close();}
    }
  }
  else throw new Error("Invalid team-workspace command");
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  console.error(error instanceof Error?error.message:String(error)); process.exitCode=1;
}
