import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {SessionJournal}=require("../labs/studio-session-proof/journal.cjs");
const dir=await mkdtemp(path.join(os.tmpdir(),"rootbound-proof-"));
const file=path.join(dir,"sessions.json");
try{
  let j=new SessionJournal(file);
  const a=j.create("profile-a","Alpha","model-a"),b=j.create("profile-a","Beta","model-a");
  const other=j.create("profile-b","Private","model-b");
  assert.deepEqual(j.list("profile-a").map(s=>s.id),[a.id,b.id]);
  assert.throws(()=>j.get("profile-a",other.id),/not available/);
  const a1=j.begin("profile-a",a.id,"Remember ALPHA");
  assert.throws(()=>j.begin("profile-a",b.id,"Remember BETA"),/pending/);
  assert.throws(()=>j.settle("profile-a",b.id,a1.turnId,{status:"complete",text:"Wrong"}),/no longer pending/);
  j.settle("profile-a",a.id,a1.turnId,{status:"complete",text:"ALPHA",chunks:3});
  const b1=j.begin("profile-a",b.id,"Remember BETA");
  assert.deepEqual(b1.input,[{role:"user",content:"Remember BETA"}]);
  j.settle("profile-a",b.id,b1.turnId,{status:"complete",text:"BETA",chunks:2});
  // New process can target the same ID with exactly the completed history.
  j=new SessionJournal(file);
  const a2=j.begin("profile-a",a.id,"What did I say?");
  assert.deepEqual(a2.input,[{role:"user",content:"Remember ALPHA"},{role:"assistant",content:"ALPHA"},{role:"user",content:"What did I say?"}]);
  j.settle("profile-a",a.id,a2.turnId,{status:"complete",text:"ALPHA",chunks:1});
  const b2=j.begin("profile-a",b.id,"Interrupted question");
  // No automatic resend after process failure, no partial result considered complete.
  j=new SessionJournal(file);
  assert.equal(j.get("profile-a",b.id).turns.at(-1).status,"interrupted");
  assert.throws(()=>j.settle("profile-a",b.id,b2.turnId,{status:"complete",text:"Late"}),/no longer pending/);
  const b3=j.begin("profile-a",b.id,"What was the word?");
  assert.deepEqual(b3.input,[{role:"user",content:"Remember BETA"},{role:"assistant",content:"BETA"},{role:"user",content:"What was the word?"}]);
  j.settle("profile-a",b.id,b3.turnId,{status:"failed",error:"provider_failed",chunks:2,text:"Partial"});
  assert.equal(j.get("profile-a",b.id).turns.at(-1).assistant,"");
  assert.equal(j.get("profile-a",b.id).turns.at(-1).status,"failed");
  assert.ok(!(await readFile(file,"utf8")).includes("Partial"));
  console.log("studio-session-proof: ok (exact session targeting, profile scope, completed history, restart, no automatic replay)");
}finally{await rm(dir,{recursive:true,force:true});}
