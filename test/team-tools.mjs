import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp,mkdir,writeFile,rm,realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createTeamsRuntime,TEAM_TOOL_NAMES } from "../src/team-tools.mjs";
import { openTeamStore } from "../src/team-store.mjs";
import { createSmartWorkspace } from "../src/smart-workspace.mjs";
const require=createRequire(import.meta.url);
const {McpServer}=require("@modelcontextprotocol/server");
const {Client,InMemoryTransport}=require("@modelcontextprotocol/client");
const temp=await mkdtemp(path.join(os.tmpdir(),"rootbound-teams-tools-"));
const dir=await realpath(temp);
const source=path.join(dir,"source"),work=path.join(dir,"work"),work2=path.join(dir,"work2");
const mainRef="project_"+"a".repeat(20),workRef="project_"+"b".repeat(20),workRef2="project_"+"c".repeat(20);
const git=(cwd,...args)=>execFileSync("git",["-C",cwd,...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
const teams=openTeamStore(path.join(dir,"teams.sqlite"));
const clients=[];
try{
  await mkdir(source);git(source,"init");git(source,"config","user.email","test@example.invalid");git(source,"config","user.name","Test");
  await writeFile(path.join(source,"a.txt"),"base");git(source,"add",".");git(source,"commit","-m","base");
  await createSmartWorkspace({source,destination:work,branch:"rootbound-teams/test/worker",mode:"full"});
  await createSmartWorkspace({source,destination:work2,branch:"rootbound-teams/test/worker2",mode:"full"});
  const projects=[{projectRef:mainRef,root:source,trusted:true},{projectRef:workRef,root:work,trusted:true},{projectRef:workRef2,root:work2,trusted:true}];
  let grants=[mainRef,workRef,workRef2], authorityCalls=0;
  const store={listProjects:()=>projects,getCommand:()=>null};
  const authority={
    async resolveAuthority({cwd}){authorityCalls++;return {trustedAncestor:cwd};},
    async exec({command,cwd,access}){
      assert.equal(access,"readOnly");
      try{return {exitCode:0,stdout:execFileSync(command[0],command.slice(1),{cwd,stdio:["ignore","pipe","pipe"]}).toString()};}
      catch(e){return {exitCode:e.status??1,stdout:""};}
    },
  };
  const runtime=createTeamsRuntime({teams,store,projectAccessProvider:async()=>({enforced:true,connectionId:"connection-test",projectRefs:grants}),authorityExecutor:authority});
  // Real SDK transport: the actual v2 handler context must retain custom _meta.
  const server=new McpServer({name:"teams-test",version:"1.0.0"});
  runtime.register(server);
  const [ct,st]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:"teams-test-client",version:"1.0.0"});
  await server.connect(st);await client.connect(ct);clients.push(client,server);
  const descriptors=(await client.listTools()).tools;
  const names=descriptors.map(t=>t.name);
  assert.deepEqual(descriptors.find(t=>t.name==="team.dashboard")._meta?.ui?.visibility,["app"]);
  const resource=await client.readResource({uri:"ui://rootbound/teams-v2.html"});
  assert.match(resource.contents[0].text,/ui\/initialize/);
  assert.doesNotMatch(resource.contents[0].text,/ROOTBOUND_TEAMS_SCRIPT/);
  assert.deepEqual(names.sort(),[...TEAM_TOOL_NAMES].sort());
  const ctx=(session,subject="user")=>({mcpReq:{_meta:{"openai/session":session,"openai/subject":subject}}});
  async function call(session,name,args,subject="user"){
    const response=await client.callTool({name,arguments:args,_meta:{"openai/session":session,"openai/subject":subject}});
    return response;
  }
  async function ok(...args){const r=await call(...args);assert.equal(r.isError??false,false,JSON.stringify(r.structuredContent));return r.structuredContent;}
  async function bad(...args){const r=await call(...args);assert.equal(r.isError,true,JSON.stringify(r.structuredContent));}
  const create=await ok("leader","team.create",{name:"Test",projectRef:mainRef,memberName:"Lead"});
  const teamId=create.team.id;
  for(let i=1;i<=8;i++)await ok("worker"+i,"team.join",{teamId,name:"Worker "+i});
  await bad("foreign","team.join",{teamId,name:"Foreign"},"different-user");
  const taskId=(await ok("leader","team.tasks",{teamId,action:"add",title:"Write",brief:"Change a.txt and commit",mode:"write"})).id;
  await bad("worker1","team.claim",{teamId,taskId,workspaceRef:mainRef});
  const attempts=await Promise.all(["worker1","worker2","worker3","worker4"].map(s=>call(s,"team.claim",{teamId,taskId,workspaceRef:workRef})));
  assert.equal(attempts.filter(r=>!r.isError).length,1);
  const winner="worker"+(attempts.findIndex(r=>!r.isError)+1);
  const passthrough=async args=>({structuredContent:args});
  assert.equal((await runtime.invoke("codex.read_many",{paths:["a.txt"]},ctx(winner),passthrough)).structuredContent.cwd,work);
  assert.equal((await runtime.invoke("codex.precise_edit",{cwd:source},ctx(winner),passthrough)).isError,true);
  assert.equal((await runtime.invoke("local_mcp.call_tool",{},ctx(winner),passthrough)).isError,true);
  assert.equal((await runtime.invoke("codex.command_exec",{cwd:work},ctx("worker8"),passthrough)).isError,true);
  await writeFile(path.join(work,"a.txt"),"changed");
  await bad(winner,"team.submit",{teamId,taskId,result:"Done"});
  git(work,"add",".");git(work,"commit","-m","worker change");
  const submitted=await ok(winner,"team.submit",{teamId,taskId,result:"Done"});
  assert.equal(submitted.commit_sha,git(work,"rev-parse","HEAD"));
  const gitEvidence=await ok("leader","team.inspect",{teamId,taskId,gitEvidence:true});
  assert.deepEqual(gitEvidence.git.changedPaths,["a.txt"]);
  assert.match(gitEvidence.git.diff,/changed/);
  const secondId=(await ok("leader","team.tasks",{teamId,action:"add",title:"Other write",brief:"Change a.txt independently",mode:"write"})).id;
  await ok("worker5","team.claim",{teamId,taskId:secondId,workspaceRef:workRef2});
  await writeFile(path.join(work2,"a.txt"),"other change");
  const radar=await ok("leader","team.scan",{teamId,kind:"conflicts"});
  assert.equal(radar.items.find(t=>t.taskId===taskId).changedCount,1);
  assert.equal(radar.incomplete,false);
  assert.deepEqual(radar.overlaps.map(o=>o.file),["a.txt"]);
  assert.deepEqual(radar.overlaps[0].taskIds.sort(),[taskId,secondId].sort());
  const storage=await ok("leader","team.scan",{teamId,kind:"storage"});
  assert.equal(storage.items.find(t=>t.taskId===taskId).storage.logicalBytes,"changed".length);
  assert.equal(storage.items.find(t=>t.taskId===taskId).storage.uniquePhysicalBytes,null);
  await bad("worker8","team.scan",{teamId,kind:"conflicts"});
  await bad("leader","team.review",{teamId,taskId,accept:true,note:"not merged"});
  git(source,"fetch","--no-tags",work,"refs/heads/rootbound-teams/test/worker:refs/heads/rootbound-teams/test/worker");
  git(source,"merge","--ff-only","rootbound-teams/test/worker");
  await ok("leader","team.review",{teamId,taskId,accept:true,note:"Verified"});
  const readonlyId=(await ok("leader","team.tasks",{teamId,action:"add",title:"Read",brief:"Inspect",mode:"readonly",deps:[taskId],criteria:["Document findings"]})).id;
  await ok("leader","team.tasks",{teamId,action:"assign",taskId:readonlyId,memberName:"Worker 8"});
  await bad("worker7","team.claim",{teamId,taskId:readonlyId});
  assert.equal((await ok("worker8","team.claim",{teamId})).id,readonlyId);
  assert.equal((await runtime.invoke("codex.apply_patch",{patch:"x"},ctx("worker8"),passthrough)).isError,true);
  assert.equal((await runtime.invoke("codex.command_exec",{access:"readOnly"},ctx("worker8"),passthrough)).structuredContent.cwd,source);
  await bad("foreign","team.dashboard",{teamId},"different-user");
  assert.equal((await client.callTool({name:"team.dashboard",arguments:{teamId}})).isError,true);
  const before=authorityCalls;
  const snapshot=await ok("leader","team.dashboard",{teamId,taskId:readonlyId});
  assert.equal(authorityCalls,before,"dashboard refresh must not launch authority resolution");
  const criterionId=snapshot.detail.criteria[0].id;
  await bad("worker7","team.control",{teamId,taskId:readonlyId,action:"report",criterionId,note:"wrong owner"});
  await ok("worker8","team.control",{teamId,taskId:readonlyId,action:"report",criterionId,note:"A finding"});
  await ok("leader","team.control",{teamId,taskId:readonlyId,action:"verify",criterionId,note:"Checked"});
  await ok("worker8","team.control",{teamId,taskId:readonlyId,action:"blocker",reason:"Need more input"});
  await ok("worker8","team.memory",{teamId,text:"Control plane only"});
  await ok("leader","team.inspect",{teamId,taskId:readonlyId});
  assert.equal(authorityCalls,before,"coordination does not invoke Codex");
  await ok("leader","team.control",{teamId,taskId:readonlyId,action:"transfer",memberName:"Worker 7",note:"Continue"});
  await bad("worker8","team.control",{teamId,taskId:readonlyId,action:"blocker",reason:null});
  await ok("worker7","team.control",{teamId,taskId:readonlyId,action:"blocker",reason:null});
  const delta=await ok("leader","team.dashboard",{teamId,after:snapshot.nextCursor});
  assert.ok(delta.events.some(e=>e.kind==="transferred"));
  assert.equal(delta.tasks.find(t=>t.id===readonlyId).owner,"Worker 7");
  await ok("worker8","team.memory",{teamId,text:"A finding"});
  assert.ok((await ok("leader","team.messages",{teamId})).events.some(e=>e.body.text==="A finding"));
  grants=[mainRef];
  await bad("worker1","team.claim",{teamId,taskId,workspaceRef:workRef});
  grants=[mainRef,workRef,workRef2];
  const batchTask=(await ok("leader","team.tasks",{teamId,action:"add",title:"Batch test",brief:"Read two things",mode:"readonly",criteria:["First","Second"]})).id;
  const joined=await ok("new-batch","team.join",{teamId,name:"Batch worker",claimTaskId:batchTask});
  assert.equal(joined.task.id,batchTask);assert.equal(joined.task.criteria.length,2);
  const [a,b]=joined.task.criteria;
  await bad("new-batch","team.control",{teamId,taskId:batchTask,action:"report_batch",entries:[{criterionId:a.id,note:"first"},{criterionId:"00000000-0000-4000-8000-000000000000",note:"invalid"}]});
  assert.equal((await ok("leader","team.inspect",{teamId,taskId:batchTask})).criteria[0].state,"pending");
  const batch=await ok("new-batch","team.control",{teamId,taskId:batchTask,action:"report_batch",entries:[{criterionId:a.id,note:"first"},{criterionId:b.id,note:"second"}]});
  assert.ok(batch.criteria.every(c=>c.state==="reported"));
  await ok("new-batch","team.submit",{teamId,taskId:batchTask,result:"Read both"});
  const checked=await ok("leader","team.control",{teamId,taskId:batchTask,action:"verify_batch",entries:[{criterionId:a.id,note:"checked"},{criterionId:b.id,note:"checked"}]});
  assert.ok(checked.criteria.every(c=>c.state==="verified"));
  await ok("leader","team.review",{teamId,taskId:batchTask,accept:true,note:"Verified"});
  const submitTask=(await ok("leader","team.tasks",{teamId,action:"add",title:"Atomic submit",brief:"Read",mode:"readonly",criteria:["Evidence"]})).id;
  const next=await ok("new-batch","team.claim",{teamId,taskId:submitTask});
  await ok("new-batch","team.submit",{teamId,taskId:submitTask,result:"Done",evidence:[{criterionId:next.criteria[0].id,note:"Reported in submit"}]});
  assert.equal((await ok("leader","team.inspect",{teamId,taskId:submitTask})).criteria[0].evidence,"Reported in submit");
  grants=[];
  await bad("leader","team.status",{teamId});
  await bad("leader","team.dashboard",{teamId});
  assert.deepEqual((await ok("leader","team.status",{})).teams,[]);
}finally{
  for(const client of clients)await client.close().catch(()=>{});
  teams.close();await rm(dir,{recursive:true,force:true});
}
console.log("team-tools: ok");
