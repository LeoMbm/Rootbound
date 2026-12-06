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
    store.submit(w,teamId,tasks[i].id,"Findings submitted for review.\n\n## Findings\n\n- **Clearer instructions**\n- `src/example.js`\n\n| Check | Result |\n| --- | --- |\n| Static | Done |\n\n```js\nconst safe = true;\n```\n\n[Reference](https://example.com)\n\n<img src=x onerror=alert(1)>\n\n[Unsafe](javascript:alert(1))",null,null,criteria.map(c=>({criterionId:c.id,note:"Checked against the source."})));
    if(i===3){for(const c of criteria)store.criterion(leader,teamId,tasks[i].id,c.id,"verify","Verified evidence.");store.review(leader,teamId,tasks[i].id,true,"Accepted.");}
  }
}
store.linkChat(leader,teamId,tasks[1].id,"Morgan","https://chatgpt.com/c/11111111-1111-4111-8111-111111111111");
let revoked=new Set(),viewer=leader,resumeRequest=null;
const snapshot=args=>{
  const data=store.dashboard(viewer,teamId,args??{});
  return dashboardDelta({...data,setup:{automatic:true,launchQueue:data.team.role==="leader"?store.launchBatch(viewer,teamId):null},capacity:{configured:4},
    detail:revoked.has(data.detail?.id)?null:data.detail,tasks:data.tasks.map(t=>({...t,workspaceAuthorized:!revoked.has(t.id),launch:data.team.role==="leader"?store.launchStatus(viewer,teamId,t.id):null,provisioning:store.provisioning(t.id)}))},args?.known);
};
let browser;
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1360,height:940},deviceScaleFactor:1});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  await page.exposeFunction("designCall",async(name,args)=>{
    try{
      if(name==="team.status")return {structuredContent:{teams:store.list(viewer)}};
      assert.equal(args.teamId,teamId);
      if(name==="team.control"&&args.action==="request_resume"){
        resumeRequest=store.requestResume(viewer,teamId,"design-connection");
        return {structuredContent:{...resumeRequest,localApprovalCommand:"rootbound teams approve-resume "+resumeRequest.requestId}};
      }
      if(name==="team.control"&&args.action==="resume"){
        store.resume(viewer,teamId,args.requestId,"design-connection");
        return {structuredContent:snapshot({})};
      }
      if(name==="team.control"&&args.action==="thread_resume_prompt"){
        const current=store.active(viewer);
        if(!current||current.team!==args.teamId||current.id!==args.taskId||current.state!=="claimed"||revoked.has(current.id))throw new Error("This conversation does not own the active task");
        return {structuredContent:{prompt:"Resume only task "+current.id,modelTurnStarted:false}};
      }
      if(name==="team.control"&&args.action==="mailbox_send")return {structuredContent:store.sendInstruction(viewer,teamId,args.taskId,args.memberName,args.text,args.requestKey)};
      if(name==="team.control"&&args.action==="mailbox_ack")return {structuredContent:store.acknowledgeInstruction(viewer,teamId,args.taskId,args.instructionId)};
      if(name==="team.dashboard")return {structuredContent:snapshot(args)};
      if(name==="team.inspect"){if(revoked.has(args.taskId))throw new Error("Workspace access revoked");return {structuredContent:store.detail(viewer,teamId,args.taskId)};}
      if(name==="team.messages")return {structuredContent:store.publish(leader,teamId,"message",args.text,args.to??null)};
      if(name==="team.control"&&args.action==="verify")return {structuredContent:store.criterion(leader,teamId,args.taskId,args.criterionId,"verify",args.note)};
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
      else if(m.method==="ui/message"){window.lastNativeDraft=m.params;send(e.source,{id:m.id,result:{}});}
      else if(m.method==="ui/open-link"){window.lastOpenedChat=m.params.url;send(e.source,{id:m.id,result:{}});}
      else if(m.method==="ui/request-display-mode")send(e.source,{id:m.id,result:{mode:m.params.mode}});
    });
    f.srcdoc=html;
  },{html,initial:snapshot({})});
  const ui=page.frameLocator("#app");
  const control=name=>ui.getByRole("button",{name,exact:true});
  await ui.getByRole("heading",{name:"CaseClosed · Gameplay Engineering",exact:true}).waitFor();
  assert.equal(await ui.getByRole("navigation",{name:"Main views"}).getByRole("button").count(),4);
  assert.equal(await control("Tasks").getAttribute("aria-current"),"page");
  assert.equal(await ui.locator(".agent-list > .agent-row").count(),5);
  const screenshotDir=process.env.ROOTBOUND_UI_SCREENSHOT_DIR;
  const capture=async name=>{if(screenshotDir){await mkdir(screenshotDir,{recursive:true});await page.screenshot({path:path.join(screenshotDir,name+".png"),animations:"disabled"});}};
  const noOverflow=async()=>assert.equal(await ui.locator("body").evaluate(n=>n.scrollWidth<=n.clientWidth+1),true,"No horizontal page overflow");
  const assertVisibleControl=async name=>assert.ok(await control(name).isVisible(),name+" must be visible");
  await capture("01-agents-light-desktop");
  // Live Workbench uses actual SQLite state through the existing MCP host bridge.
  await control("Task view").click();
  const wb=ui.locator(".wb-layout"),first=ui.locator(".wb-editors > .wb-cell"),second=ui.locator(".wb-comparison .wb-cell");
  await wb.locator(".wb-list button").filter({hasText:specs[0][0]}).click();
  await first.getByText(specs[0][1],{exact:true}).waitFor();
  await capture("13-workbench-light-desktop");
  const search=ui.getByLabel("Find a task",{exact:true});
  await search.fill("Evidence");
  assert.equal(await wb.locator(".wb-list button").count(),1);
  await wb.locator(".wb-list button").click();
  await first.getByText(specs[1][1],{exact:true}).waitFor();
  await first.getByRole("button",{name:"Open chat",exact:true}).click();
  await page.waitForFunction(()=>window.lastOpenedChat==="https://chatgpt.com/c/11111111-1111-4111-8111-111111111111");
  await first.getByRole("button",{name:"Session",exact:true}).click();
  await first.getByText("Read files",{exact:true}).waitFor();
  await first.getByRole("button",{name:"Copy resume instruction",exact:true}).waitFor();
  await capture("15-studio-session");
  await search.fill("");
  await first.getByRole("button",{name:"Notes",exact:true}).click();
  const draft=ui.getByLabel("Team note",{exact:true});
  await draft.fill("Evidence draft");
  await wb.locator(".wb-list button").filter({hasText:"Interview experience"}).click();
  await first.getByText("Findings submitted for review.",{exact:true}).waitFor();
  assert.ok(await first.getByRole("heading",{name:"Findings",exact:true}).isVisible());
  assert.equal(await first.locator(".markdown table").count(),1);
  assert.equal(await first.locator(".markdown pre code").textContent(),"const safe = true;");
  assert.equal(await first.locator(".markdown img").count(),0);
  assert.equal(await first.locator(".markdown a").count(),1);
  assert.ok(await first.getByRole("button",{name:"Review evidence",exact:true}).isVisible());
  assert.ok(await first.getByRole("button",{name:"Approve",exact:true}).isDisabled());
  assert.equal(await ui.locator(".wb-rail").isVisible(),false);
  assert.equal(await ui.locator("#metrics").isVisible(),false);
  await first.getByRole("button",{name:"Notes",exact:true}).click();
  assert.equal(await draft.inputValue(),"");
  await draft.fill("Interview draft");
  await wb.locator(".wb-list button").filter({hasText:"Evidence comparison"}).click();
  assert.equal(await draft.inputValue(),"Evidence draft");
  await control("Refresh").click();
  assert.equal(await draft.inputValue(),"Evidence draft");
  await draft.press("Control+Enter");
  await draft.evaluate(el=>new Promise((resolve,reject)=>{const deadline=Date.now()+10000;const check=()=>{if(!el.value)return resolve();if(Date.now()>deadline)return reject(new Error("Note publication was not acknowledged"));setTimeout(check,20);};check();}));
  assert.ok(await first.getByRole("button",{name:"Post note",exact:true}).isDisabled());
  assert.ok(store.events(leader,teamId).events.some(e=>e.kind==="message"&&e.body.text==="[Evidence comparison] Evidence draft"));
  await control("Split view").click();
  await ui.getByLabel("Comparison workspace",{exact:true}).selectOption(tasks[2].id);
  await second.getByRole("button",{name:"Notes",exact:true}).click();
  assert.equal(await ui.getByLabel("Comparison team note").inputValue(),"Interview draft");
  await first.getByRole("button",{name:"Result",exact:true}).click();
  await first.getByText("No result yet.",{exact:true}).waitFor();
  await second.getByRole("button",{name:"Activity",exact:true}).click();
  await second.getByText(specs[2][1],{exact:true}).waitFor();
  await capture("14-workbench-split");
  await noOverflow();
  await control("Split view").click();
  await wb.locator(".wb-list button").filter({hasText:"Interview experience"}).click();
  await first.getByRole("button",{name:"Result",exact:true}).click();
  await first.getByRole("button",{name:"Review evidence",exact:true}).click();
  await ui.locator(".wb-rail").getByRole("button",{name:"Verify",exact:true}).first().click();
  await ui.getByLabel("Evidence or decision note").fill("Verified from Workbench");
  await control("Confirm").click();
  await ui.getByText("Review: Verified from Workbench",{exact:true}).waitFor();
  assert.equal(store.detail(leader,teamId,tasks[2].id).criteria[0].state,"verified");
  await first.getByRole("button",{name:"Notes",exact:true}).click();
  assert.equal(await draft.inputValue(),"Interview draft");
  revoked.add(tasks[2].id);await control("Refresh").click();
  await first.getByText("Workspace access revoked.",{exact:true}).waitFor();
  assert.equal(await draft.isVisible(),false);
  revoked.clear();await control("Refresh").click();
  await first.getByRole("button",{name:"Result",exact:true}).click();
  await first.getByText("Findings submitted for review.",{exact:true}).waitFor();
  assert.ok(await first.getByRole("button",{name:"Review evidence",exact:true}).isVisible());
  assert.ok(await first.getByRole("button",{name:"Approve",exact:true}).isDisabled());

  assert.equal(await ui.locator("#metrics").isVisible(),false);
  await first.getByRole("button",{name:"Notes",exact:true}).click();
  assert.equal(await draft.inputValue(),"");
  await first.getByRole("button",{name:"Result",exact:true}).click();
  await page.evaluate(()=>window.setDesignTheme("dark"));
  await ui.locator('html[data-theme="dark"]').waitFor();await capture("15-workbench-dark-desktop");
  await page.setViewportSize({width:390,height:844});await noOverflow();await capture("16-workbench-dark-compact");
  await page.setViewportSize({width:1360,height:940});
  await page.evaluate(()=>window.setDesignTheme("light"));
  await ui.locator(".wb-shelf").getByRole("button",{name:"List view",exact:true}).click();
  await ui.locator(".agent-list > .agent-row").first().waitFor();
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
  await control("Back to tasks").click();
  await control("Inbox").click();
  await ui.getByRole("heading",{name:"Inbox",exact:true}).waitFor();
  await ui.getByText("Awaiting a revised objective.",{exact:true}).waitFor();
  await capture("05-inbox-dark-desktop");
  await control("Library").click();
  await ui.getByRole("heading",{name:"Architect",exact:true}).waitFor();
  await capture("06-library-dark-desktop");
  await control("Tasks").click();
  await control("Launch agents").click();
  await control("Launch available (2)").waitFor();
  await capture("07-launch-dark-desktop");
  await control("Back to tasks").click();
  for(const [width,height] of [[820,900],[390,844],[320,760]]){
    await page.setViewportSize({width,height});
    await noOverflow();
    if(width<=600){const searchBox=await ui.getByLabel("Search tasks or agents",{exact:true}).boundingBox();const filterBox=await ui.getByLabel("Filter agent status",{exact:true}).boundingBox();assert.ok(searchBox.width>=width-30,"Compact search spans the available width");assert.ok(filterBox.width>=124,"Status filter remains readable");assert.ok(filterBox.y>=searchBox.y+searchBox.height,"Compact filter is on its own row");}
    for(const name of ["Tasks","Inbox","Review","Library"])await assertVisibleControl(name);
    await control("Board view").click();await noOverflow();
    if(width===390)await capture("08-board-dark-compact");
    await control("List view").click();await noOverflow();
    if(width===390)await capture("09-agents-dark-compact");
    await control("Evidence comparison").click();
    await control("Back to tasks").waitFor();
    assert.equal(await ui.locator(".agent-mainpane").isVisible(),false,"compact inspector is a focused screen");
    await ui.getByRole("heading",{name:"Evidence comparison",exact:true}).waitFor();
    await noOverflow();if(width===390)await capture("10-inspector-dark-compact");
    await control("Back to tasks").click();await control("Evidence comparison").waitFor();
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>window.setDesignTheme("light"));
  await ui.locator('html[data-theme="light"]').waitFor();await capture("11-agents-light-compact");
  await control("Mini view").click();await ui.locator('body[data-mode="pip"]').waitFor();
  assert.equal(await ui.locator("#navigation").isVisible(),false);await noOverflow();
  await capture("12-mini-view");await control("Inline").click();
  // A new conversation can discover the name but cannot read the team until
  // the exact request is approved locally. Use real SQLite state, not mocks.
  viewer={scope:"design",session:"new-coordinator"};
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{teams:store.list(viewer)});
  await ui.getByLabel("Find a team").fill("caseclosed");
  await control("Resume").click();
  await control("Open after approval").waitFor();
  assert.ok(resumeRequest?.requestId);
  await control("Open after approval").click();
  await ui.getByRole("alert").filter({hasText:"Resume requires local approval of this exact request"}).waitFor();
  store.approveResume(resumeRequest.requestId,{connectionId:"design-connection",projectRefs:["main"]});
  await control("Open after approval").click();
  await ui.getByRole("heading",{name:"CaseClosed · Gameplay Engineering",exact:true}).waitFor();
  await control("Task view").waitFor();
  assert.equal(store.status(viewer,teamId).team.role,"leader");
  assert.throws(()=>store.status(leader,teamId),/Join/);
  await capture("17-team-resumed");
  // The host gives the panel a server-resolved active worker task. No join or
  // claim is issued by the UI. Draft target must be active, never new or send.
  viewer=worker(1);
  const own=store.active(viewer);
  assert.equal(own.id,tasks[1].id);
  await page.setViewportSize({width:1360,height:940});
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{...snapshot({taskId:own.id}),threadTaskId:own.id});
  const resume=first.getByRole("button",{name:"Prepare resume in this chat",exact:true});
  await resume.waitFor();
  await resume.click();
  await page.waitForFunction(()=>!!window.lastNativeDraft);
  const receipt=await page.evaluate(()=>window.lastNativeDraft);
  assert.deepEqual(receipt._meta["openai/message"],{target:"active",send:false});
  assert.ok(receipt.content[0].text.includes(own.id));
  assert.equal(store.active(viewer).id,own.id);
  await capture("18-native-thread-draft");
  await wb.locator(".wb-list button").filter({hasText:specs[2][0]}).click();
  await first.getByRole("button",{name:"Session",exact:true}).click();
  assert.equal(await first.getByRole("button",{name:"Prepare resume in this chat",exact:true}).count(),0);
  // Exercise the new global workspace entrypoint with actual store data.
  viewer={scope:"design",session:"new-coordinator"};
  await page.evaluate(state=>document.getElementById("app").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:state}},"*"),{...snapshot({}),studioHome:true,studioCatalog:store.list(viewer).map(t=>({...t,projectName:"CaseClosed"}))});
  await ui.locator(".studio-workspace").waitFor();
  await ui.getByLabel("Projects, missions and agents").getByText("CaseClosed",{exact:true}).waitFor();
  await ui.locator(".studio-workspace .wb-list button").filter({hasText:"Evidence comparison"}).click();
  await first.getByRole("button",{name:"Session",exact:true}).waitFor();
  await first.getByText(specs[1][1],{exact:true}).waitFor();
  assert.ok(await ui.locator(".wb-tabbar").isVisible());
  await capture("19-native-studio-workspace");
  await first.getByRole("button",{name:"Instructions",exact:true}).click();
  await first.getByRole("button",{name:"Queue instruction",exact:true}).click();
  await ui.getByLabel("Instruction",{exact:true}).fill("Review the evidence carefully.");
  await ui.getByRole("button",{name:"Confirm",exact:true}).click();
  await first.getByText("Review the evidence carefully.",{exact:true}).waitFor();
  await first.getByText("Queued · not acknowledged",{exact:true}).waitFor();
  assert.equal(store.instructions(viewer,teamId,tasks[1].id).length,1);
  await first.getByRole("button",{name:"Session",exact:true}).click();
  await capture("21-mailbox-queued");
  // A real host iframe can be only 520–760 CSS pixels wide on a desktop.
  // Verify geometry, not only screenshot existence or lack of horizontal scroll.
  for(const width of [1360,820,700,600,520]){
    await page.setViewportSize({width,height:844});await noOverflow();
    const shelfBox=await ui.locator(".studio-workspace .wb-shelf").boundingBox(),centerBox=await ui.locator(".studio-workspace .wb-center").boundingBox();
    assert.ok(shelfBox&&centerBox&&centerBox.x>=shelfBox.x+shelfBox.width-1,"Sidebar must stay left at "+width);
    assert.ok(Math.abs(centerBox.y-shelfBox.y)<=2,"Workspace must not appear below sidebar at "+width);
    assert.ok(shelfBox.width<=width*.35+1,"Sidebar must not dominate "+width);
    assert.ok(centerBox.y<170,"Workspace starts above fold "+width);
    await capture("studio-layout-"+width);
  }
  // Reuse a worker for a second task: one agent group, two distinct tasks.
  const secondTask=store.addTask(viewer,teamId,{title:"Second Morgan task",brief:"Another task",mode:"readonly"});
  store.assign(viewer,teamId,secondTask.id,"Morgan");
  await control("Refresh").click();
  const group=ui.locator('.studio-agent-group[data-agent-key="agent:Morgan"]');
  await group.getByRole("button",{name:/Second Morgan task/}).waitFor();
  assert.equal(await group.count(),1);
  assert.equal(await group.locator(".studio-agent-tasks button").count(),2);
  await page.setViewportSize({width:390,height:844});await noOverflow();
  assert.equal(await ui.locator(".studio-workspace .wb-shelf").isVisible(),false);
  await ui.getByRole("button",{name:"Toggle projects and agents"}).click();
  await ui.locator(".studio-workspace .wb-shelf").waitFor();
  await group.getByRole("button",{name:/Evidence comparison/}).click();
  assert.equal(await ui.locator(".studio-workspace .wb-shelf").isVisible(),false);
  await capture("20-native-studio-compact");
  assert.deepEqual(errors,[]);
  console.log("team-design-browser: ok (four-area navigation, list/board filters, DOM identity, responsive inspector, light/dark screenshots, launch, library, mini view)");
}finally{await browser?.close();store.close();}
