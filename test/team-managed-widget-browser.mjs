import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {mkdir,mkdtemp,realpath,writeFile,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {openTeamStore} from "../src/team-store.mjs";
import {reviewVersion,reviewInstruction} from "../src/team-review-anchor.mjs";
import {provisionFileWorkspace,inspectChangePlan,previewFileChange,applyChangePlan} from "../src/team-file-workspace.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.ROOTBOUND_PLAYWRIGHT_PATH||"playwright");
const script=await readFile(new URL("../src/teams-widget.js",import.meta.url),"utf8");
const html=(await readFile(new URL("../src/teams-widget.html",import.meta.url),"utf8")).replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>script);
const temp=await realpath(await mkdtemp(path.join(os.tmpdir(),"rootbound-managed-ui-")));
const source=path.join(temp,"source"),workspace=path.join(temp,"worker");
const store=openTeamStore(":memory:");
const leader={scope:"scope",session:"lead"},worker={scope:"scope",session:"worker"};
let browser;
try{
  await mkdir(source);await writeFile(path.join(source,"a.md"),"Original document");
  const baseline=(await provisionFileWorkspace({source,destination:workspace,allowCopy:true,clone:async()=>{throw new Error("copy fixture");}})).baseline;
  const team=store.create(leader,{name:"File research",projectRef:"main",memberName:"Lead",tasks:[{title:"Research",brief:"Edit a.md",mode:"write",criteria:["Check content"]}]}),teamId=team.team.id,taskId=team.tasks[0].id;
  let integrated=false,liveTaskId=null,liveCalls=0;
  const gitRoot=path.join(temp,"git-worker");
  const git=(...args)=>execFileSync("git",args,{cwd:gitRoot,stdio:["ignore","pipe","pipe"]}).toString();
  let gitBase=null;
  const liveComparison=(file,workingTree)=>{
    const head=git("rev-parse","HEAD").trim();
    const diff=git("diff","--no-color",gitBase,...(workingTree?[]:[head]),"--",file);
    return {file,head,diff,truncated:false,...(workingTree?{workingTree:true}:{})};
  };
  const snapshot=(args={})=>{
    const value=store.dashboard(leader,teamId,args);
    return {...value,setup:{automatic:true},tasks:value.tasks.map(t=>({...t,workspaceAuthorized:true,managed:t.workspace?{mode:"copy",status:"ready",integrated}:null}))};
  };
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1024,height:900}});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  await page.exposeFunction("managedCall",async(name,args)=>{
    try{
      assert.equal(args.teamId,teamId);
      if(name==="team.dashboard")return {structuredContent:snapshot(args)};
      if(liveTaskId&&args.taskId===liveTaskId&&name==="team.inspect"){
        const head=git("rev-parse","HEAD").trim(),workingTree=!!args.workingTree;
        if(args.file){
          assert.equal(args.expectedHead,head);
          const gitFile=liveComparison(args.file,workingTree);
          return {structuredContent:{id:liveTaskId,gitFile,reviewVersion:reviewVersion(gitFile)}};
        }
        liveCalls++;
        const changedPaths=git("diff","--name-only",gitBase,...(workingTree?[]:[head]),"--").trim().split("\n").filter(Boolean);
        return {structuredContent:{...store.detail(leader,teamId,liveTaskId),git:{head,changedPaths,totalPaths:changedPaths.length,workingTree,committedOnly:!workingTree,dirty:true,entries:changedPaths.map(file=>({file,kind:"modified"}))}}};
      }
      if(liveTaskId&&args.taskId===liveTaskId&&name==="team.control"&&args.action==="mailbox_review"){
        assert.equal(args.workingTree,true);
        const comparison=liveComparison(args.file,true);
        return {structuredContent:store.sendInstruction(leader,teamId,liveTaskId,args.memberName,reviewInstruction(comparison,args),args.requestKey)};
      }
      if(name==="team.inspect"&&args.file){
        const preview=await previewFileChange({source,workspace,baseline,relative:args.file});
        return {structuredContent:{id:taskId,preview,reviewVersion:reviewVersion(preview)}};
      }
      if(name==="team.control"&&args.action==="mailbox_review"){
        const preview=await previewFileChange({source,workspace,baseline,relative:args.file});
        return {structuredContent:store.sendInstruction(leader,teamId,taskId,args.memberName,reviewInstruction(preview,args),args.requestKey)};
      }
      if(name==="team.inspect"){
        const plan=await inspectChangePlan({source,workspace,baseline});
        return {structuredContent:{...store.detail(leader,teamId,taskId),files:{...plan,totalChanges:plan.changes.length,truncated:false}}};
      }
      if(name==="team.integrate"){
        assert.equal(args.confirmed,true);
        await applyChangePlan({source,workspace,baseline,expectedDigest:args.digest,journal:path.join(temp,"journal")});
        integrated=true;return {structuredContent:{integrated:true}};
      }
      if(name==="team.review"){
        assert.equal(integrated,true);
        return {structuredContent:store.review(leader,teamId,taskId,args.accept,args.note)};
      }
      throw new Error("Unexpected "+name);
    }catch(error){return {isError:true,structuredContent:{error:error.message}};}
  });
  await page.setContent('<iframe id="app" sandbox="allow-scripts" style="width:100%;height:800px;border:0"></iframe>');
  await page.evaluate(({html,initial})=>{
    const frame=document.getElementById("app"),send=(source,msg)=>source.postMessage({jsonrpc:"2.0",...msg},"*");
    window.addEventListener("message",async e=>{
      if(e.source!==frame.contentWindow||e.data?.jsonrpc!=="2.0")return;
      const m=e.data;
      if(m.method==="ui/initialize")send(e.source,{id:m.id,result:{hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline"]}}});
      else if(m.method==="ui/notifications/initialized")send(e.source,{method:"ui/notifications/tool-result",params:{structuredContent:initial}});
      else if(m.method==="tools/call")send(e.source,{id:m.id,result:await window.managedCall(m.params.name,m.params.arguments)});
    });
    frame.srcdoc=html;
  },{html,initial:snapshot()});
  const ui=page.frameLocator("#app");
  await ui.getByRole("button",{name:"Launch agents",exact:true}).click();
  const prompt=await ui.getByLabel("Invite prompt for Research").inputValue();
  assert.ok(prompt.includes(teamId)&&prompt.includes(taskId));
  await ui.getByRole("button",{name:"Back to tasks",exact:true}).click();
  store.join(worker,teamId,"Worker");store.claim(worker,teamId,taskId,"worker",{workspaceKind:"files",baseSha:baseline.digest});
  await writeFile(path.join(workspace,"a.md"),"Proposed document");
  const criterion=store.detail(worker,teamId,taskId).criteria[0].id;
  store.criterion(worker,teamId,taskId,criterion,"report","Compared sources");
  const plan=await inspectChangePlan({source,workspace,baseline});
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  // Inspect real fixture changes in the central editor before integration.
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{...snapshot(),studioHome:true,studioCatalog:[{id:teamId,name:"File research",projectRef:"main",projectName:"Fixture",role:"leader"}]});
  await ui.locator(".studio-workspace").waitFor();
  const taskViews=ui.getByRole("group",{name:"Task views",exact:true});
  await taskViews.getByRole("button",{name:"Session",exact:true}).click();
  await ui.locator(".studio-session").getByRole("heading",{name:"Task brief",exact:true}).waitFor();
  await ui.locator(".studio-session").getByRole("heading",{name:"Recent activity",exact:true}).waitFor();
  await taskViews.getByRole("button",{name:"Instructions",exact:true}).click();
  await ui.getByRole("region",{name:"Instruction history",exact:true}).getByText("No instructions for this task.",{exact:true}).waitFor();
  assert.equal(await ui.getByRole("button",{name:"Queue instruction",exact:true}).count(),1);
  await taskViews.getByRole("button",{name:"Result",exact:true}).click();
  await ui.getByRole("heading",{name:"Submitted result",exact:true}).waitFor();
  await taskViews.getByRole("button",{name:"Notes",exact:true}).click();
  await ui.getByRole("heading",{name:"Team notes",exact:true}).waitFor();
  const search=ui.getByRole("searchbox",{name:"Find a task",exact:true});
  await search.fill("no-match-123");
  await ui.getByText("No matching agents or tasks.",{exact:true}).waitFor();
  await search.fill("");
  await taskViews.getByRole("button",{name:"Changes",exact:true}).focus();
  await taskViews.getByRole("button",{name:"Changes",exact:true}).press("Enter");
  assert.equal(await taskViews.getByRole("button",{name:"Changes",exact:true}).evaluate(node=>node===document.activeElement),true);
  assert.equal(await ui.getByRole("button",{name:"Working tree",exact:true}).count(),0);
  await ui.getByRole("button",{name:"Load changes",exact:true}).click();
  const changedFiles=ui.getByRole("region",{name:"Changed files",exact:true});
  const comparison=ui.getByRole("region",{name:"File comparison",exact:true});
  await comparison.getByText("Select a file",{exact:true}).waitFor();
  await changedFiles.getByRole("button",{name:"View diff for a.md",exact:true}).click();
  await ui.getByLabel("Read-only line diff").waitFor();
  assert.match(await ui.locator(".studio-diff-line.diff-del").innerText(),/Original document/);
  assert.match(await ui.locator(".studio-diff-line.diff-add").innerText(),/Proposed document/);
  await ui.getByRole("button",{name:"Split",exact:true}).click();
  await ui.locator(".diff-split-row").waitFor();
  assert.match(await ui.locator(".diff-split-row").innerText(),/Original document[\s\S]*Proposed document/);
  assert.equal(await changedFiles.getByRole("button",{name:"View diff for a.md",exact:true}).getAttribute("aria-pressed"),"true");
  await comparison.getByRole("group",{name:"Diff layout",exact:true}).waitFor();
  await comparison.getByRole("group",{name:"Change navigation",exact:true}).waitFor();
  await page.setViewportSize({width:480,height:900});
  assert.equal(await comparison.evaluate(node=>{const grid=node.parentElement;return getComputedStyle(grid).gridTemplateColumns.split(" ").length;}),1);
  assert.ok(await comparison.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await page.setViewportSize({width:1440,height:900});
  assert.equal(await comparison.evaluate(node=>{const grid=node.parentElement;return getComputedStyle(grid).gridTemplateColumns.split(" ").length;}),2);
  await page.setViewportSize({width:1024,height:900});
  assert.equal(await ui.getByRole("button",{name:"Comment on original line 1",exact:true}).count(),1);
  await ui.getByRole("button",{name:"Next change",exact:true}).click();
  assert.equal(await ui.locator(".diff-current-change").count(),1);
  await ui.getByRole("button",{name:"Unified",exact:true}).click();
  await ui.getByRole("button",{name:"Comment on proposed line 1",exact:true}).click();
  await ui.getByLabel("Line comment",{exact:true}).fill("Clarify this wording");
  await ui.getByRole("button",{name:"Queue comment",exact:true}).click();
  await ui.locator(".diff-review-note").getByText("Clarify this wording",{exact:true}).waitFor();
  const instructions=store.instructions(worker,teamId,taskId);
  assert.equal(instructions.length,1);
  assert.match(instructions[0].text,/Clarify this wording/);
  assert.equal(instructions[0].status,"queued");
  store.acknowledgeInstruction(worker,teamId,taskId,instructions[0].id);
  store.submit(worker,teamId,taskId,"Ready",null,plan.digest);
  store.criterion(leader,teamId,taskId,criterion,"verify","Checked");
  await ui.getByRole("button",{name:"Refresh",exact:true}).click();
  await ui.getByRole("button",{name:"Review",exact:true}).click();
  await ui.getByRole("button",{name:"Research",exact:true}).click();
  await ui.getByRole("button",{name:"Inspect file changes",exact:true}).click();
  await ui.getByRole("button",{name:"a.md",exact:true}).click();
  await ui.getByText("Original document",{exact:true}).waitFor();
  await ui.getByText("Proposed document",{exact:true}).waitFor();
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),false);
  await ui.getByRole("button",{name:"Integrate reviewed files",exact:true}).click();
  await ui.getByRole("button",{name:"Confirm",exact:true}).click();
  await ui.getByRole("button",{name:"Accept",exact:true}).waitFor();
  // Wait for the authoritative dashboard refresh, not an optimistic UI state.
  await ui.getByRole("button",{name:"Rollback integration",exact:true}).waitFor();
  assert.equal(await readFile(path.join(source,"a.md"),"utf8"),"Proposed document");
  assert.equal(await ui.getByRole("button",{name:"Accept",exact:true}).isEnabled(),true);
  await ui.getByRole("button",{name:"Accept",exact:true}).click();
  await ui.locator("textarea").fill("Accepted");
  await ui.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await ui.getByText("Nothing to review.",{exact:true}).waitFor();
  assert.equal(store.detail(leader,teamId,taskId).state,"accepted");
  // Exercise the new Git editor against actual working tree and commit bytes.
  await mkdir(gitRoot);git("init");git("config","user.email","fixture@example.invalid");git("config","user.name","Fixture");
  await writeFile(path.join(gitRoot,"live.js"),"const value = 0;\n");git("add",".");git("commit","-m","base");gitBase=git("rev-parse","HEAD").trim();
  await writeFile(path.join(gitRoot,"live.js"),"const value = 1;\n");
  liveTaskId=store.addTask(leader,teamId,{title:"Live Git",brief:"Edit live.js",mode:"write",criteria:[]}).id;
  store.claim(worker,teamId,liveTaskId,"git-worker",{workspaceKind:"git",baseSha:gitBase,branch:"rootbound-teams/test/live"});
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{...snapshot(),studioHome:true,studioCatalog:[{id:teamId,name:"File research",projectRef:"main",projectName:"Fixture",role:"leader"}]});
  await ui.locator(".studio-workspace").waitFor();
  await ui.locator(".wb-list button").filter({hasText:"Live Git"}).click();
  const first=ui.locator(".wb-editors > .wb-cell");
  await first.getByRole("button",{name:"Changes",exact:true}).click();
  await first.getByRole("button",{name:"Load changes",exact:true}).click();
  await first.getByRole("button",{name:"View diff for live.js",exact:true}).click();
  await first.locator(".diff-add").getByText("const value = 1;",{exact:true}).waitFor();
  await first.getByRole("button",{name:"Split",exact:true}).click();
  await first.locator(".diff-split-row").waitFor();
  assert.match(await first.locator(".diff-split-row").innerText(),/const value = 0;[\s\S]*const value = 1;/);
  await first.getByRole("button",{name:"Comment on original line 1",exact:true}).click();
  await ui.getByLabel("Line comment",{exact:true}).fill("Review original");
  await ui.getByRole("button",{name:"Queue comment",exact:true}).click();
  await first.locator(".diff-review-note").getByText("Review original",{exact:true}).waitFor();
  const originalReview=store.instructions(worker,teamId,liveTaskId).find(m=>m.text.includes("Review original"));
  assert.equal(JSON.parse(originalReview.text.split("\n")[0].slice(12)).side,"original");
  await first.getByRole("button",{name:"Comment on proposed line 1",exact:true}).click();
  await ui.getByLabel("Line comment",{exact:true}).fill("Review live");
  await ui.getByRole("button",{name:"Queue comment",exact:true}).click();
  await first.locator(".diff-review-note").getByText("Review live",{exact:true}).waitFor();
  await first.getByRole("button",{name:"Commits",exact:true}).click();
  await first.getByText("No changes detected.",{exact:true}).waitFor();
  await first.getByRole("button",{name:"Working tree",exact:true}).click();
  await first.getByRole("button",{name:"View diff for live.js",exact:true}).click();
  await first.locator(".diff-add").getByText("const value = 1;",{exact:true}).waitFor();
  await writeFile(path.join(gitRoot,"live.js"),"const value = 2;\n");
  await first.getByRole("button",{name:"Auto refresh changes",exact:true}).click();
  await first.locator(".diff-add").getByText("const value = 2;",{exact:true}).waitFor();
  assert.equal(await first.locator(".diff-review-note").count(),0);
  const oldCalls=liveCalls;
  await writeFile(path.join(gitRoot,"live.js"),"const value = 3;\n");
  await first.locator(".diff-add").getByText("const value = 3;",{exact:true}).waitFor({timeout:30000});
  assert.ok(liveCalls>oldCalls);
  assert.equal(await first.getByRole("button",{name:"Split",exact:true}).getAttribute("aria-pressed"),"true");
  await first.getByRole("button",{name:"Previous change",exact:true}).click();
  assert.equal(await first.locator(".diff-current-change").count(),1);
  await first.getByRole("button",{name:"Auto refresh changes",exact:true}).click();
  assert.deepEqual(errors,[]);
  console.log("team-managed-widget-browser: ok");
}finally{await browser?.close();store.close();await rm(temp,{recursive:true,force:true});}
