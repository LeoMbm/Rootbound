import assert from "node:assert/strict";
import { mkdtemp,mkdir,rm,realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTeamAuthorityPool } from "../src/team-authority-pool.mjs";
const dir=await mkdtemp(path.join(os.tmpdir(),"rootbound-pool-"));
try {
  const roots=await Promise.all(Array.from({length:8},async(_,i)=>{const p=path.join(dir,String(i));await mkdir(p);return await realpath(p);}));
  let active=0,peak=0,created=0,closed=0;
  let unblock; const gate=new Promise(resolve=>{unblock=resolve;});
  let reached; const four=new Promise(resolve=>{reached=resolve;});
  const pool=createTeamAuthorityPool({base:{defaultCwd:roots[0]},limit:4,create:async()=>{created++;return {
    async exec(){active++;peak=Math.max(active,peak);if(active===4)reached();await gate;active--;return {ok:true};},
    async close(){closed++;},
  };}});
  const calls=roots.map(cwd=>pool.exec({cwd}));
  await Promise.race([four,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error("Four independent roots did not overlap")),3000);timer.unref();})]);
  assert.equal(peak,4);unblock();
  assert.equal((await Promise.all(calls)).length,8);
  assert.equal(created,8);
  assert.ok(closed>=4);
  await pool.close();
  assert.equal(closed,created);
  await assert.rejects(pool.exec({cwd:roots[0]}),/closed/);
  // Four workers plus the coordinator do not churn the pool.
  let count=0;
  const stable=createTeamAuthorityPool({base:{defaultCwd:roots[0]},limit:6,create:async()=>{count++;return {async exec(){return{};},async close(){}};}});
  for(let i=0;i<10;i++)for(const cwd of roots.slice(1,5)){await stable.exec({cwd:roots[0]});await stable.exec({cwd});}
  assert.equal(count,5);assert.equal(stable.snapshot().evictions,0);
  await stable.close();
  // An unrelated blocked close must not prevent a hot executor from running.
  let releaseClose,enterClose;
  const closingGate=new Promise(r=>releaseClose=r),enteredClose=new Promise(r=>enterClose=r);
  const hot=createTeamAuthorityPool({base:{defaultCwd:roots[0]},limit:2,create:async cwd=>({
    async exec(){return cwd;},async close(){if(cwd===roots[0]){enterClose();await closingGate;}},
  })});
  await hot.exec({cwd:roots[0]});await hot.exec({cwd:roots[1]});
  const replacement=hot.exec({cwd:roots[2]});await boundedWait(enteredClose,"Eviction did not begin");
  try{
    assert.equal(await Promise.race([hot.exec({cwd:roots[1]}),new Promise((_,reject)=>{const t=setTimeout(()=>reject(new Error("Hot root blocked by unrelated eviction")),1000);t.unref();})]),roots[1]);
  }finally{releaseClose();await replacement;await hot.close();}
  // Concurrent cold requests for the same root share one creation.
  let starts=0,releaseStart,enterStart;
  const gateStart=new Promise(r=>releaseStart=r),enteredStart=new Promise(r=>enterStart=r);
  const cold=createTeamAuthorityPool({base:{defaultCwd:roots[0]},limit:2,create:async cwd=>{
    starts++;if(cwd===roots[1]){enterStart();await gateStart;}return {async exec(){return cwd;},async close(){}};
  }});
  await cold.exec({cwd:roots[0]});
  const c1=cold.exec({cwd:roots[1]}),c2=cold.exec({cwd:roots[1]});await boundedWait(enteredStart,"Cold start did not begin");
  try{assert.equal(await boundedWait(cold.exec({cwd:roots[0]}),"Hot root blocked by cold start"),roots[0]);}
  finally{releaseStart();await Promise.all([c1,c2]);await cold.close();}
  assert.equal(starts,2);
} finally {await rm(dir,{recursive:true,force:true});}
console.log("team-authority-pool: ok");

async function boundedWait(promise,message){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),3000);})]);}finally{clearTimeout(timer);}}
