import assert from "node:assert/strict";
import { mkdtemp,mkdir,rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTeamAuthorityPool } from "../src/team-authority-pool.mjs";
const dir=await mkdtemp(path.join(os.tmpdir(),"rootbound-pool-"));
try {
  const roots=await Promise.all(Array.from({length:8},async(_,i)=>{const p=path.join(dir,String(i));await mkdir(p);return p;}));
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
} finally {await rm(dir,{recursive:true,force:true});}
console.log("team-authority-pool: ok");
