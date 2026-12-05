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
    async resolveAuthority({cwd}){authorityCalls++;return {trustedAncestor:cwd,effectiveCwd:cwd};},
    async exec({command,cwd,access}){
      assert.equal(access,"readOnly");
      if(command[0]==="/usr/bin/env"){assert.equal(cwd,source);assert.deepEqual(command.slice(-3),["git","status","--short"]);return {exitCode:0,stdout:"RTK fixture",stderr:""};}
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
  const unchanged=await ok("leader","team.dashboard",{teamId,taskId:readonlyId,after:snapshot.nextCursor,known:snapshot.versions});
  assert.equal(unchanged.delta,true);assert.deepEqual(unchanged.patch,{});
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
  const compatTask=(await ok("leader","team.tasks",{teamId,action:"add",title:"Compatibility",brief:"Read",mode:"readonly",criteria:["Proof"]})).id;
  const compat=await ok("compat-worker","team.control",{teamId,taskId:compatTask,action:"join_claim",memberName:"Compatibility worker"});
  assert.equal(compat.task.id,compatTask);
  assert.equal(compat.workflow.revision,"teams-workflow-3");
  await bad("worker8","team.control",{teamId,taskId:compatTask,action:"search_batch",queries:[{query:"base"}]});
  const found=await ok("compat-worker","team.control",{teamId,taskId:compatTask,action:"search_batch",queries:[{query:"changed",glob:"a.txt"},{query:"not-present",glob:"a.txt"}]});
  assert.equal(found.logicalOperations,2);assert.equal(found.searches[0].count,1);assert.equal(found.searches[1].count,0);
  const rejected=await runtime.invoke("codex.apply_patch",{patch:"no"},ctx("compat-worker"),passthrough);
  assert.equal(rejected.isError,true);
  await runtime.invoke("codex.command_exec",{access:"readOnly"},ctx("compat-worker"),async()=>({structuredContent:{exitCode:7}}));
  const memory={teamId,action:"publish_batch",notes:["Unique note 1","Unique note 2"],batchId:"compat-memory"};
  assert.equal((await ok("compat-worker","team.control",memory)).count,2);
  assert.equal((await ok("compat-worker","team.control",memory)).replayed,true);
  await bad("compat-worker","team.control",{...memory,notes:["Different content"]});
  const log=(await ok("leader","team.memory",{teamId})).events;
  assert.equal(log.filter(e=>e.body.batchId==="compat-memory").length,2);
  await bad("compat-worker","team.control",{teamId,action:"performance"});
  const metrics=await ok("leader","team.control",{teamId,action:"performance"});
  assert.ok(metrics.teamOperations.agents.some(a=>a.taskId===compatTask&&a.count===3&&a.failed===2&&a.stageSamples===3));
  const batchOp=log.find(e=>e.kind==="operation"&&e.body.taskId===compatTask&&e.body.tool==="codex.search_many");
  assert.equal(batchOp.body.requestedOperations,2);assert.ok(batchOp.body.requestId);assert.ok(batchOp.body.executionMs>=0);
  const catalog=await ok("compat-worker","team.control",{teamId,action:"providers"});
  assert.equal(catalog.revision,"context-providers-1");
  assert.ok(catalog.contextCapture);
  const captureRequest={teamId,taskId:compatTask,action:"context_read",paths:["a.txt"],queries:["base"]};
  await bad("leader","team.control",captureRequest);
  await bad("worker8","team.control",captureRequest);
  await bad("foreign","team.control",{teamId,action:"providers"},"different-user");
  const providerRequest={teamId,taskId:compatTask,action:"provider_call",provider:"rtk",operation:"status"};
  await bad("leader","team.control",providerRequest);
  await bad("worker8","team.control",providerRequest);
  const oldRtk=process.env.ROOTBOUND_RTK_BIN,oldGraph=process.env.ROOTBOUND_CODEGRAPH_BIN;
  try{
    delete process.env.ROOTBOUND_RTK_BIN;
    await bad("compat-worker","team.control",providerRequest);
    if(process.platform==="darwin"){
      // Only the fake authority above handles this argv; no external provider runs in CI.
      process.env.ROOTBOUND_RTK_BIN=process.execPath;
      process.env.ROOTBOUND_CODEGRAPH_BIN=process.execPath;
      const compact=await ok("compat-worker","team.control",providerRequest);
      assert.equal(compact.stdout,"RTK fixture");assert.equal(compact.lossy,true);
      await bad("compat-worker","team.control",{...providerRequest,cwd:work});
      await bad("compat-worker","team.control",{...providerRequest,provider:"codegraph",operation:"context",query:"foo"});
      const providerMetrics=await ok("leader","team.control",{teamId,action:"performance"});
      assert.ok(providerMetrics.teamOperations.agents.some(a=>a.taskId===compatTask&&a.count===6&&a.failed===4));
    }
  }finally{
    if(oldRtk===undefined)delete process.env.ROOTBOUND_RTK_BIN;else process.env.ROOTBOUND_RTK_BIN=oldRtk;
    if(oldGraph===undefined)delete process.env.ROOTBOUND_CODEGRAPH_BIN;else process.env.ROOTBOUND_CODEGRAPH_BIN=oldGraph;
  }
  const bundle={teamId,taskId:compatTask,action:"submit_bundle",result:"Finished",evidence:[{criterionId:compat.task.criteria[0].id,note:"Read source"}]};
  assert.equal((await ok("compat-worker","team.control",bundle)).state,"submitted");
  assert.equal((await ok("compat-worker","team.control",bundle)).state,"submitted");
  grants=[];
  await bad("leader","team.status",{teamId});
  await bad("leader","team.dashboard",{teamId});
  await bad("leader","team.dashboard",{teamId,known:snapshot.versions});
  assert.deepEqual((await ok("leader","team.status",{})).teams,[]);
}finally{
  for(const client of clients)await client.close().catch(()=>{});
  teams.close();await rm(dir,{recursive:true,force:true});
}
console.log("team-tools: ok");
