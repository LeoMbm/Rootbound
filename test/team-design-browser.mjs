import assert from "node:assert/strict";
import {mkdir,readFile} from "node:fs/promises";
import path from "node:path";
import {createRequire} from "node:module";
import {openTeamStore} from "../src/team-store.mjs";
import {dashboardDelta} from "../src/team-dashboard-delta.mjs";
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.ROOTBOUND_PLAYWRIGHT_PATH||"playwright");
const script=await readFile(new URL("../src/teams-widget.js",import.meta.url),"utf8");
const html=(await readFile(new URL("../src/teams-widget.html",import.meta.url),"utf8")).replace("/* ROOTBOUND_TEAMS_SCRIPT */",()=>script);
const leader={scope:"design",session:"lead"},worker=i=>({scope:"design",session:"worker"+i});
const store=openTeamStore(":memory:");
const teamId=store.create(leader,{name:"CaseClosed · Gameplay Engineering",projectRef:"main",memberName:"Coordinator"}).team.id;
const specs=[
  ["Investigation objectives","Audit the current objective progression and identify unclear instructions."],
  ["Evidence comparison","Inspect the evidence comparison workflow and report friction points."],
  ["Interview experience","Review the interview layout, responses and evidence criteria."],
  ["Narrative continuity","Check the links between discoveries and investigation steps."],
  ["Notification hierarchy","Review priority, pacing and wording of investigation notifications."],
];
const tasks=specs.map(([title,brief])=>store.addTask(leader,teamId,{title,brief,mode:"readonly",criteria:["Review existing flow","Report concrete evidence","Verify acceptance criteria"]}));
store.applyProfile(leader,teamId,tasks[0].id,"architect",1);
store.applyProfile(leader,teamId,tasks[1].id,"security",1);
for(let i=1;i<=3;i++){
  const w=worker(i);store.join(w,teamId,["","Morgan","Camille","Alex"][i]);store.claim(w,teamId,tasks[i].id,"main");
  const criteria=store.detail(w,teamId,tasks[i].id).criteria;
  if(i===1){
    store.criterion(w,teamId,tasks[i].id,criteria[0].id,"report","Compared the existing flow.");
    store.recordOperation(w,tasks[i].id,{tool:"codex.read_many",outcome:"ok",durationMs:120});
  }else{
    store.submit(w,teamId,tasks[i].id,"Findings submitted for review.",null,null,criteria.map(c=>({criterionId:c.id,note:"Checked against the source."})));
    if(i===3){for(const c of criteria)store.criterion(leader,teamId,tasks[i].id,c.id,"verify","Verified evidence.");store.review(leader,teamId,tasks[i].id,true,"Accepted.");}
  }
}
const snapshot=args=>{
  const data=store.dashboard(leader,teamId,args??{});
  return dashboardDelta({...data,setup:{automatic:true,launchQueue:store.launchBatch(leader,teamId)},capacity:{configured:4},
    tasks:data.tasks.map(t=>({...t,launch:store.launchStatus(leader,teamId,t.id),provisioning:store.provisioning(t.id)}))},args?.known);
};
let browser;
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1360,height:940},deviceScaleFactor:1});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  await page.exposeFunction("designCall",async(name,args)=>{
    try{
      assert.equal(args.teamId,teamId);
      if(name==="team.dashboard")return {structuredContent:snapshot(args)};
      if(name==="team.library"&&args.action==="list")return {structuredContent:store.library(leader,teamId)};
      throw new Error("Unexpected tool: "+name);
    }catch(error){return {isError:true,structuredContent:{error:error.message}};}
  });
  await page.setContent('<style>body{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style><iframe id="app" sandbox="allow-scripts"></iframe>');
  await page.evaluate(({html,initial})=>{
    const f=document.getElementById("app"),send=(source,msg)=>source.postMessage({jsonrpc:"2.0",...msg},"*");
    window.setDesignTheme=theme=>send(f.contentWindow,{method:"ui/notifications/host-context-changed",params:{theme}});
    window.addEventListener("message",async e=>{
      if(e.source!==f.contentWindow||e.data?.jsonrpc!=="2.0")return;
      const m=e.data;
      if(m.method==="ui/initialize")send(e.source,{id:m.id,result:{hostCapabilities:{experimental:{"openai/message":{}},message:{text:{}}},hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline","fullscreen","pip"]}}});
      else if(m.method==="ui/notifications/initialized")send(e.source,{method:"ui/notifications/tool-result",params:{structuredContent:initial}});
      else if(m.method==="tools/call")send(e.source,{id:m.id,result:await window.designCall(m.params.name,m.params.arguments)});
      else if(m.method==="ui/request-display-mode")send(e.source,{id:m.id,result:{mode:m.params.mode}});
    });
    f.srcdoc=html;
  },{html,initial:snapshot({})});
  const ui=page.frameLocator("#app");
  const control=name=>ui.getByRole("button",{name,exact:true});
  await ui.getByRole("heading",{name:"CaseClosed · Gameplay Engineering",exact:true}).waitFor();
  assert.equal(await ui.getByRole("navigation",{name:"Main views"}).getByRole("button").count(),4);
  assert.equal(await control("Agents").getAttribute("aria-current"),"page");
  assert.equal(await ui.locator(".agent-list > .agent-row").count(),5);
  const screenshotDir=process.env.ROOTBOUND_UI_SCREENSHOT_DIR;
  const capture=async name=>{if(screenshotDir){await mkdir(screenshotDir,{recursive:true});await page.screenshot({path:path.join(screenshotDir,name+".png"),animations:"disabled"});}};
  const noOverflow=async()=>assert.equal(await ui.locator("body").evaluate(n=>n.scrollWidth<=n.clientWidth+1),true,"No horizontal page overflow");
  const assertVisibleControl=async name=>assert.ok(await control(name).isVisible(),name+" must be visible");
  await capture("01-agents-light-desktop");
  await ui.getByLabel("Search tasks or agents",{exact:true}).fill("Morgan");
  assert.equal(await ui.locator(".agent-list > .agent-row").count(),1);
  assert.ok(await control("Evidence comparison").isVisible());
  await ui.getByLabel("Search tasks or agents",{exact:true}).fill("");
  await ui.getByLabel("Filter agent status",{exact:true}).selectOption("attention");
  assert.equal(await ui.locator(".agent-list > .agent-row").count(),1);
  assert.ok(await control("Interview experience").isVisible());
  await ui.getByLabel("Filter agent status",{exact:true}).selectOption("all");
  // A changed task must not recreate another task's row or the search input.
  const row=ui.locator('.agent-row[data-task-id="'+tasks[0].id+'"]');
  await row.evaluate(n=>{n.dataset.testIdentity="retained";});
  await ui.getByLabel("Search tasks or agents",{exact:true}).evaluate(n=>{n.dataset.testIdentity="retained";n.focus();});
  store.blocker(worker(1),teamId,tasks[1].id,"Awaiting clarification.");
  // Send an unsolicited authoritative update to exercise polling during focus.
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),snapshot({}));
  // A tool-result is a fresh initial snapshot, so the renderer may reset.
  // Mark the current nodes again and use an ordinary delta refresh below.
  await ui.getByText("Awaiting clarification.",{exact:true}).waitFor();
  await row.evaluate(n=>{n.dataset.testIdentity="retained";});
  await ui.getByLabel("Search tasks or agents",{exact:true}).evaluate(n=>{n.dataset.testIdentity="retained";});
  store.blocker(worker(1),teamId,tasks[1].id,"Awaiting a revised objective.");
  await control("Refresh").click();
  await ui.getByText("Awaiting a revised objective.",{exact:true}).waitFor();
  assert.equal(await row.getAttribute("data-test-identity"),"retained");
  assert.equal(await ui.getByLabel("Search tasks or agents",{exact:true}).getAttribute("data-test-identity"),"retained");
  await control("Board view").click();
  assert.equal(await ui.locator(".board-lane").count(),4);
  assert.equal(await ui.locator(".lane-rows > .agent-row").count(),5);
  assert.equal(await row.getAttribute("data-test-identity"),"retained");
  await noOverflow();await capture("02-board-light-desktop");
  await page.evaluate(()=>window.setDesignTheme("dark"));
  await ui.locator('html[data-theme="dark"]').waitFor();await capture("03-board-dark-desktop");
  await control("List view").click();
  await control("Interview experience").click();
  await ui.getByText("Findings submitted for review.",{exact:true}).waitFor();
  assert.ok(await ui.locator(".agent-mainpane").isVisible(),"wide inspector preserves the list");
  await capture("04-inspector-dark-desktop");
  await control("Back to agents").click();
  await control("Inbox").click();
  await ui.getByRole("heading",{name:"Agent Inbox",exact:true}).waitFor();
  await ui.getByText("Awaiting a revised objective.",{exact:true}).waitFor();
  await capture("05-inbox-dark-desktop");
  await control("Library").click();
  await ui.getByRole("heading",{name:"Architect",exact:true}).waitFor();
  await capture("06-library-dark-desktop");
  await control("Agents").click();
  await control("Launch agents").click();
  await control("Launch available (2)").waitFor();
  await capture("07-launch-dark-desktop");
  await control("Back to agents").click();
  for(const [width,height] of [[820,900],[390,844],[320,760]]){
    await page.setViewportSize({width,height});
    await noOverflow();
    if(width<=600){const searchBox=await ui.getByLabel("Search tasks or agents",{exact:true}).boundingBox();const filterBox=await ui.getByLabel("Filter agent status",{exact:true}).boundingBox();assert.ok(searchBox.width>=width-30,"Compact search spans the available width");assert.ok(filterBox.width>=124,"Status filter remains readable");assert.ok(filterBox.y>=searchBox.y+searchBox.height,"Compact filter is on its own row");}
    for(const name of ["Agents","Inbox","Review","Library"])await assertVisibleControl(name);
    await control("Board view").click();await noOverflow();
    if(width===390)await capture("08-board-dark-compact");
    await control("List view").click();await noOverflow();
    if(width===390)await capture("09-agents-dark-compact");
    await control("Evidence comparison").click();
    await control("Back to agents").waitFor();
    assert.equal(await ui.locator(".agent-mainpane").isVisible(),false,"compact inspector is a focused screen");
    await ui.getByRole("heading",{name:"Evidence comparison",exact:true}).waitFor();
    await noOverflow();if(width===390)await capture("10-inspector-dark-compact");
    await control("Back to agents").click();await control("Evidence comparison").waitFor();
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>window.setDesignTheme("light"));
  await ui.locator('html[data-theme="light"]').waitFor();await capture("11-agents-light-compact");
  await control("Mini view").click();await ui.locator('body[data-mode="pip"]').waitFor();
  assert.equal(await ui.locator("#navigation").isVisible(),false);await noOverflow();
  await capture("12-mini-view");await control("Inline").click();
  assert.deepEqual(errors,[]);
  console.log("team-design-browser: ok (four-area navigation, list/board filters, DOM identity, responsive inspector, light/dark screenshots, launch, library, mini view)");
}finally{await browser?.close();store.close();}
