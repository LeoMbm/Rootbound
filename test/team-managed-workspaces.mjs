import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm,lstat} from "node:fs/promises";
import {resolveRootboundPaths,ensureRootboundStateDirs} from "../src/state-paths.mjs";
import {openStateStore} from "../src/state-store.mjs";
import {openTeamStore} from "../src/team-store.mjs";
import {registerProject} from "../src/project-registry.mjs";
import {addConnection} from "../src/connection-registry.mjs";
import {resolveConnectionPaths} from "../src/connection-paths.mjs";
import {grantConnectionProjectAccess} from "../src/connection-project-access.mjs";
import {createRuntimeProjectAccessProvider} from "../src/workspace-tools.mjs";
import {enableManagedPolicy,createManagedWorkspaceService,recoverManagedWorkspace} from "../src/team-managed-workspaces.mjs";
import {createTeamsRuntime} from "../src/team-tools.mjs";
import {hasExactTrustedProject} from "../src/trust-config.mjs";
const require=createRequire(import.meta.url);
const {McpServer}=require("@modelcontextprotocol/server");
const {Client,InMemoryTransport}=require("@modelcontextprotocol/client");
const temp=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-managed-test-")));
const source=path.join(temp,"source"),env={ROOTBOUND_HOME:path.join(temp,"rootbound"),CODEX_HOME:path.join(temp,"codex")};
const paths=resolveRootboundPaths({env});await ensureRootboundStateDirs(paths);
const store=await openStateStore({paths}),teams=openTeamStore(path.join(paths.stateDir,"teams.sqlite3"));
let client,server;
try{
  await mkdir(source);await writeFile(path.join(source,"a.md"),"old");await writeFile(path.join(source,"b.md"),"old b");
  const main=await registerProject(store,source,{trusted:true});
  const {connection}=await addConnection({paths,name:"test",makeActive:true});
  await grantConnectionProjectAccess({paths:resolveConnectionPaths({paths,connection}),projectRef:main.projectRef});
  const access=createRuntimeProjectAccessProvider({store,env,paths});
  let unstable=false,attempts=0,captureGate=null,captureActive=0,capturePeak=0;
  const manager=createManagedWorkspaceService({teams,store,paths,projectAccessProvider:access,env,clone:async()=>{if(unstable)await writeFile(path.join(source,"a.md"),"unstable "+ ++attempts);
    if(captureGate){captureActive++;capturePeak=Math.max(captureActive,capturePeak);if(captureActive===2)captureGate.release();try{await captureGate.promise;}finally{captureActive--;}}
    throw new Error("force explicit copy fallback");}});
  const runtime=createTeamsRuntime({teams,store,projectAccessProvider:access,managedWorkspaces:manager,
    authorityExecutor:{async resolveAuthority({cwd}){return {trustedAncestor:cwd};},async exec(){throw new Error("Managed file workflow should not invoke Git or Codex commands");}}});
  server=new McpServer({name:"test",version:"1"});runtime.register(server);
  const [ct,st]=InMemoryTransport.createLinkedPair();client=new Client({name:"client",version:"1"});await server.connect(st);await client.connect(ct);
  const meta=session=>({"openai/session":session,"openai/subject":"subject"});
  const call=(session,name,args)=>client.callTool({name,arguments:args,_meta:meta(session)});
  async function ok(...args){const result=await call(...args);assert.equal(result.isError,false,JSON.stringify(result.structuredContent));return result.structuredContent;}
  async function bad(...args){const result=await call(...args);assert.equal(result.isError,true,JSON.stringify(result.structuredContent));return result.structuredContent;}
  const specs=["a","b"].map(x=>({title:"Task "+x,brief:"Edit "+x+".md only",mode:"write",criteria:["Document evidence"]}));
  const created=await ok("lead","team.create",{name:"Managed",projectRef:main.projectRef,memberName:"Lead",tasks:specs});
  const teamId=created.team.id;
  const tasks=specs.map(spec=>created.tasks.find(t=>t.title===spec.title));
  const retry=await ok("lead","team.create",{name:"Managed",projectRef:main.projectRef,memberName:"Lead",tasks:specs});
  assert.equal(retry.tasks.length,2);
  await ok("one","team.join",{teamId,name:"One"});await ok("two","team.join",{teamId,name:"Two"});
  await bad("one","team.claim",{teamId,taskId:tasks[0].id});
  await enableManagedPolicy({teams,store,access:await access(),source,allowCopy:true,autoClean:true});
  unstable=true;
  await bad("one","team.claim",{teamId,taskId:tasks[0].id});
  assert.equal(attempts,3);
  const blocked=(await ok("lead","team.dashboard",{teamId})).tasks.find(t=>t.id===tasks[0].id);
  assert.equal(blocked.state,"pending");assert.equal(blocked.provisioning.state,"failed");assert.deepEqual(blocked.provisioning.paths,["a.md"]);
  unstable=false;await writeFile(path.join(source,"a.md"),"old");
  let releaseCapture;
  const capturePromise=new Promise(r=>releaseCapture=r);
  captureGate={promise:capturePromise,release:releaseCapture};
  const timer=setTimeout(releaseCapture,5000);
  let claims;
  try{claims=await Promise.all([ok("one","team.claim",{teamId,taskId:tasks[0].id}),ok("two","team.claim",{teamId,taskId:tasks[1].id})]);}
  finally{clearTimeout(timer);captureGate=null;}
  assert.equal(capturePeak,2,"independent managed captures must overlap");
  const legacy=teams.managedWorkspace(tasks[0].id);delete legacy.snapshotLimits;teams.saveManagedWorkspace(legacy);
  await bad("lead","team.control",{teamId,taskId:tasks[0].id,action:"exclude_future",relative:"a.md",confirmed:true});
  await enableManagedPolicy({teams,store,access:await access(),source,allowUiExclusions:true,exclude:["qa-output"]});
  assert.equal(teams.workspacePolicy(connection.id,main.projectRef).allowCopy,true);
  await bad("one","team.control",{teamId,taskId:tasks[0].id,action:"exclude_future",relative:"a.md",confirmed:true});
  await ok("lead","team.control",{teamId,taskId:tasks[0].id,action:"exclude_future",relative:"a.md",confirmed:true});
  assert.deepEqual(teams.managedWorkspace(tasks[0].id).snapshotLimits.exclude,[]);
  assert.deepEqual(teams.workspacePolicy(connection.id,main.projectRef).limits.exclude,["qa-output","a.md"]);
  assert.equal(claims[0].workspace_kind,"files");assert.notEqual(claims[0].workspaceRoot,claims[1].workspaceRoot);
  assert.ok(hasExactTrustedProject(await readFile(path.join(env.CODEX_HOME,"config.toml"),"utf8"),claims[0].workspaceRoot));
  assert.ok((await access()).projectRefs.includes(claims[0].workspace));
  await assert.rejects(lstat(path.join(source,".git")),/ENOENT/);
  const workerArgs=await runtime.invoke("codex.read_many",{}, {mcpReq:{_meta:meta("one")}},async args=>({structuredContent:args}));
  assert.equal(workerArgs.structuredContent.cwd,claims[0].workspaceRoot);
  for(let i=0;i<2;i++){
    const session=i===0?"one":"two",taskId=tasks[i].id;
    const filename=i===0?"a.md":"b.md";
    await writeFile(path.join(claims[i].workspaceRoot,filename),"new "+filename);
    const detail=await ok(session,"team.inspect",{teamId,taskId});
    await ok(session,"team.control",{teamId,taskId,action:"report",criterionId:detail.criteria[0].id,note:"Changed "+filename});
    const submitted=await ok(session,"team.submit",{teamId,taskId,result:"Done"});
    assert.match(submitted.submission_digest,/^[a-f0-9]{64}$/);
    await bad("lead","team.integrate",{teamId,taskId,action:"apply",digest:submitted.submission_digest,confirmed:true});
    await ok("lead","team.control",{teamId,taskId,action:"verify",criterionId:detail.criteria[0].id,note:"Checked"});
    const preview=await ok("lead","team.inspect",{teamId,taskId,gitEvidence:true});
    assert.equal(preview.files.totalChanges,1);
    assert.deepEqual(preview.files.conflicts,[]);
    const content=await ok("lead","team.inspect",{teamId,taskId,file:filename});
    assert.equal(content.preview.original.text,i===0?"old":"old b");
    assert.equal(content.preview.proposed.text,"new "+filename);
    await bad("lead","team.inspect",{teamId,taskId,file:"../outside"});
    await bad(session,"team.integrate",{teamId,taskId,action:"apply",digest:submitted.submission_digest,confirmed:true});
    await bad("lead","team.review",{teamId,taskId,accept:true,note:"not integrated"});
    await ok("lead","team.integrate",{teamId,taskId,action:"apply",digest:submitted.submission_digest,confirmed:true});
    assert.equal(await readFile(path.join(source,filename),"utf8"),"new "+filename);
    if(i===0){
      await ok("lead","team.integrate",{teamId,taskId,action:"rollback",confirmed:true});
      assert.equal(await readFile(path.join(source,filename),"utf8"),"old");
      await ok("lead","team.integrate",{teamId,taskId,action:"apply",digest:submitted.submission_digest,confirmed:true});
    }
    const accepted=await ok("lead","team.review",{teamId,taskId,accept:true,note:"Integrated"});
    assert.equal(accepted.state,"accepted");assert.equal(accepted.cleanup?.cleaned,true,JSON.stringify(accepted.cleanup));
    assert.ok(!(await access()).projectRefs.includes(claims[i].workspace));
    await assert.rejects(lstat(claims[i].workspaceRoot),/ENOENT/);
  }
  assert.equal(await readFile(path.join(source,"a.md"),"utf8"),"new a.md");
  assert.equal(await readFile(path.join(source,"b.md"),"utf8"),"new b.md");
  assert.ok(teams.hasWorkspacePolicies());
  assert.equal(teams.managedWorkspace(tasks[0].id).status,"cleaned");
  await recoverManagedWorkspace({teams,store,access:await access(),taskId:tasks[0].id,paths,action:"rollback-accepted"});
  assert.equal(await readFile(path.join(source,"a.md"),"utf8"),"old");
  assert.equal(teams.localTask(tasks[0].id).state,"invalidated");
  assert.equal(await readFile(path.join(source,"b.md"),"utf8"),"new b.md");
  console.log("team-managed-workspaces: ok");
}finally{await client?.close();await server?.close();teams.close();store.close();await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
