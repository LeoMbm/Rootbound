import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createSmartWorkspace, removeSmartWorkspace, inspectWorkspace, dependencyInstallArgs } from "../src/smart-workspace.mjs";
const dir=await mkdtemp(path.join(os.tmpdir(),"rootbound-workspace-"));
const source=path.join(dir,"source");
const git=(cwd,...args)=>execFileSync("git",["-C",cwd,...args],{stdio:["ignore","pipe","pipe"]}).toString().trim();
try {
  await mkdir(source); git(source,"init"); git(source,"config","user.email","test@example.invalid"); git(source,"config","user.name","Test");
  await mkdir(path.join(source,"src")); await mkdir(path.join(source,"assets"));
  await writeFile(path.join(source,"src","a.txt"),"original");
  await writeFile(path.join(source,"assets","large.txt"),"large");
  await writeFile(path.join(source,"README"),"readme");
  git(source,"add","."); git(source,"commit","-m","base");
  await writeFile(path.join(source,"untracked-secret"),"not copied");
  const base=git(source,"rev-parse","HEAD");
  const sparse=path.join(dir,"sparse");
  await createSmartWorkspace({source,destination:sparse,branch:"rootbound-teams/sparse",mode:"sparse",sparse:["src"]});
  assert.equal(await readFile(path.join(sparse,"src","a.txt"),"utf8"),"original");
  assert.equal((await inspectWorkspace(sparse)).logicalBytes, "original".length+"readme".length);
  assert.ok(dependencyInstallArgs().includes("--package-import-method=clone"));
  assert.ok(dependencyInstallArgs().includes("--ignore-scripts"));
  await assert.rejects(access(path.join(sparse,"assets","large.txt")));
  await assert.rejects(access(path.join(sparse,"untracked-secret")));
  await writeFile(path.join(sparse,"src","a.txt"),"changed");
  assert.equal(await readFile(path.join(source,"src","a.txt"),"utf8"),"original");
  await assert.rejects(removeSmartWorkspace({source,destination:sparse}));
  git(sparse,"restore","src/a.txt");
  await removeSmartWorkspace({source,destination:sparse});
  const full=path.join(dir,"full");
  await assert.rejects(createSmartWorkspace({source,destination:full,branch:"rootbound-teams/team/full",mode:"full",teamMaxBytes:1}),/Team logical storage budget/);
  await assert.rejects(createSmartWorkspace({source,destination:full,branch:"rootbound-teams/full",mode:"full",maxBytes:1}),/budget/);
  await createSmartWorkspace({source,destination:full,branch:"rootbound-teams/full",mode:"full"});
  assert.equal(await readFile(path.join(full,"assets","large.txt"),"utf8"),"large");
  await removeSmartWorkspace({source,destination:full});
  if(process.platform==="darwin") {
    const cow=path.join(dir,"cow");
    await createSmartWorkspace({source,destination:cow,branch:"rootbound-teams/cow",mode:"cow"});
    await writeFile(path.join(cow,"src","a.txt"),"changed");
    assert.equal(await readFile(path.join(source,"src","a.txt"),"utf8"),"original");
    assert.equal(git(cow,"rev-parse","HEAD"),base);
    git(cow,"restore","src/a.txt");
    await removeSmartWorkspace({source,destination:cow});
  }
  assert.equal(git(source,"rev-parse","HEAD"),base);
} finally { await rm(dir,{recursive:true,force:true}); }
console.log("smart-workspace: ok");
