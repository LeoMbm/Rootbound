import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {openTeamStore} from "../src/team-store.mjs";
const dir=await mkdtemp(path.join(os.tmpdir(),"rootbound-meta-migration-"));
const file=path.join(dir,"teams.sqlite");
let store;
try{
  store=openTeamStore(file);const leader={scope:"scope",session:"leader"};
  const team=store.create(leader,{name:"Migration",projectRef:"main",memberName:"Lead",tasks:[{title:"Task",brief:"Test",mode:"write",criteria:[]}]});
  const taskId=team.tasks[0].id;
  const entries=Object.fromEntries(Array.from({length:20000},(_,i)=>["doc/"+i+".md",{sha:"a".repeat(64),size:10,mode:420}]));
  const record={taskId,connection:"connection",projectRef:"main",workspaceRef:"worker",source:"source",root:"workspace",rootIdentity:{dev:"1",ino:"2"},mode:"cow",status:"ready",baseline:{entries,bytes:200000,skipped:["node_modules"]},snapshotLimits:{maxBytes:400000}};
  store.saveManagedWorkspace(record);store.close();store=null;
  // Simulate the old schema: only the full workspace row exists.
  const legacy=new DatabaseSync(file);legacy.exec("DROP TABLE team_managed_workspace_meta");legacy.close();
  store=openTeamStore(file);
  const meta=store.managedWorkspaceMeta(taskId);
  assert.equal(meta.status,"ready");assert.equal(meta.baselineBytes,200000);assert.equal(meta.skipped,1);
  assert.deepEqual(meta.rootIdentity,{dev:"1",ino:"2"});
  assert.ok(!Object.hasOwn(meta,"baseline"));assert.ok(JSON.stringify(meta).length<500);
  assert.equal(Object.keys(store.managedWorkspace(taskId).baseline.entries).length,20000);
  store.saveManagedWorkspace({...record,status:"provisioning",baseline:undefined});
  assert.equal(store.managedWorkspaceMeta(taskId).reservationBytes,400000);
  store.forgetManagedReservation(taskId,"worker");
  assert.equal(store.managedWorkspaceMeta(taskId),null);assert.equal(store.managedWorkspace(taskId),null);
  console.log("team-metadata-migration: ok");
}finally{store?.close();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
