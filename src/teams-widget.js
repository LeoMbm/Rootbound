(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag,text,cls) => {const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;};
  const btn = (label,fn,cls) => {const n=el("button",label,cls);n.type="button";n.addEventListener("click",fn);return n;};
  const box=(cls,...children)=>{const n=el("div",null,cls);n.append(...children);return n;};
  const row=(...n)=>box("row",...n),group=(...n)=>box("grow",...n),item=(...n)=>box("item",...n);
  const panel=(title,...n)=>box("panel",el("h2",title),...n);
  const muted=text=>el("p",text,"muted"),empty=text=>el("p",text,"empty");
  const time=t=>t?new Date(t).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"—";
  let data=null,events=[],cursor=0,selected=null,detail=null,gitInfo=null,filePreview=null,scanInfo=null,performanceInfo=null,tab="overview",form=null,activityFilter="all",newEvents=0;
  let ready=false,legacy=false,closed=false,paused=false,busy=false,writing=false,refreshQueued=false,intersecting=true,timer=null,failures=0,errorText="",mode="inline",modes=[],sequence=0;
  const pending=new Map(),active=new Set(["starting","running","stopping"]);
  // Correlate requests to this widget instance, not just its local sequence.
  const requestPrefix="teams-"+Array.from(crypto.getRandomValues(new Uint32Array(2)),n=>n.toString(16)).join("-")+"-";
  let threadTaskId=null,threadTeamId=null,threadDraftBusy=false;
  let studioMode=false,studioCatalog=[],studioSwitching=false,studioSidebarOpen=null;
  let nativeMessage=false,launching=false,launchSelection=new Set(),cancelSelection=null,launchNote="",launchRecovery=null,pauseLaunch=false,stopQueueConfirm=false,labBusy=false;
  let libraryData=null,libraryForm=null,libraryBusy=false,libraryError="",libraryProfile=null;
  const reservationStates=new Set(["dispatching","sent","draft","uncertain","joined"]);
  // Primary navigation represents user goals, not the underlying MCP tools.
  const primaryViews=[["overview","Tasks","list"],["inbox","Inbox","inbox"],["review","Review","review"],["library","Library","library"]];
  const secondaryViews=[["members","Agents","agents"],["activity","Activity","activity"],["dependencies","Dependencies","graph"],["resources","Resources","settings"],["lab","Launcher Lab","lab"]];
  let agentLayout="list",agentFilter="all",agentQuery="",agentUi=null,renderedView=null,renderedTeam=null,navRole=null,viewSignature=null,deferredRender=false;
  let workbench=null,wbTabs=[],wbDrafts=new Map(),wbViews=new Map(),wbScroll=new Map(),wbSplit=false,wbInspector=false,wbSide="overview",wbQuery="",wbSecond=null,wbSecondary=null,wbSecondaryRequest=null,wbEpoch=0;
  const iconPaths={
    folder:"M3 7V5h6l2 2h10v13H3z",
    file:"M6 3h8l4 4v14H6z M14 3v5h5",
    agents:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
    inbox:"M4 4h16l2 11v5H2v-5L4 4 M2 15h6l2 3h4l2-3h6",
    review:"M9 12l2 2 4-4 M5 3h14v18H5z M8 17h8",
    library:"M4 4h5v16H4z M10 4h5v16h-5z M16 5l4-1 4 15-4 1z",
    activity:"M2 12h5l3-7 4 14 3-7h5",
    graph:"M12 5v5M5 19v-5h14v5M12 10v4 M9 2h6v5H9z M2 19h6v3H2z M16 19h6v3h-6z",
    settings:"M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10",
    lab:"M9 3h6 M10 3v7l-6 10h16l-6-10V3 M7 15h10",
    search:"M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M15 15l6 6",
    list:"M4 5h16M4 12h16M4 19h16",
    board:"M3 4h5v16H3z M10 4h5v10h-5z M17 4h4v13h-4z",
    back:"M19 12H5m7-7-7 7 7 7",
    bot:"M12 3v3 M5 7h14v13H5z M8 12h1m6 0h1 M9 16h6 M2 12v4m20-4v4",
  };
  function glyph(name){
    const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),p=document.createElementNS(ns,"path");
    for(const [k,v] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.7","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true",class:"nav-icon"}))svg.setAttribute(k,v);
    p.setAttribute("d",iconPaths[name]||iconPaths.bot);svg.append(p);return svg;
  }
  function textOf(node,value){value=String(value??"");if(node.textContent!==value)node.textContent=value;}
  function show(node,visible){if(node.hidden===visible)node.hidden=!visible;}
  function go(view,taskId=null){
    if(tab==="workbench"&&workbench){for(const cell of [workbench.first,workbench.second])if(cell.scrollKey)wbScroll.set(cell.scrollKey,cell.body.scrollTop);}
    tab=view;form=null;libraryForm=null;selected=view==="workbench"&&data?.tasks.some(t=>t.id===taskId)?taskId:null;detail=null;gitInfo=null;filePreview=null;
    if(view==="activity")newEvents=0;
    render(true);
    if(view==="library"&&!libraryData&&!libraryBusy)void loadLibrary();
    if(view==="workbench"&&selected&&taskId)void refresh(true);
  }
  function updateNavigation(view){
    const leader=data.team.role==="leader",role=data.team.role;
    if(navRole!==role||!$("tabs").childNodes.length){
      navRole=role;$("tabs").replaceChildren();$("secondary").replaceChildren();
      for(const [views,container] of [[primaryViews,$("tabs")],[secondaryViews,$("secondary")]]){
        for(const [key,label,icon] of views){
          if(!leader&&["library","lab"].includes(key))continue;
          const b=btn("",()=>go(key));b.dataset.view=key;b.setAttribute("aria-label",label);b.append(glyph(icon),el("span",label,"nav-label"),el("span","","nav-count"));container.append(b);
        }
      }
    }
    const current=["invites","workbench"].includes(view)?"overview":view;
    const counts={inbox:inboxEntries().length,review:data.tasks.filter(t=>t.state==="submitted").length,activity:newEvents};
    for(const b of [...$("tabs").children,...$("secondary").children]){
      const key=b.dataset.view,isCurrent=key===current;
      if(isCurrent)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");
      textOf(b.lastChild,counts[key]||"");
    }
    if(renderedView!==view&&secondaryViews.some(([k])=>k===view))$("more").open=true;
  }
  function updateMetrics(){
    const values=[[data.tasks.length,"Tasks"],[data.tasks.filter(t=>t.state==="claimed").length,"Assigned"],[inboxEntries().length,"Need attention"],[data.tasks.filter(t=>t.state==="accepted").length+"/"+data.tasks.length,"Accepted"]];
    const n=$("metrics");if(n.children.length!==values.length){n.replaceChildren(...values.map(([,label])=>box("metric"+(label==="Need attention"?" attention":""),el("b",""),muted(label))));}
    values.forEach(([value,label],i)=>{textOf(n.children[i].firstChild,value);n.children[i].classList.toggle("attention",label==="Need attention"&&Number(value)>0);});
  }
  function request(method,params,timeout=30000){
    return new Promise((resolve,reject)=>{
      if(closed)return reject(new Error("Widget closed"));
      const id=requestPrefix+ ++sequence;
      const deadline=setTimeout(()=>{pending.delete(id);reject(new Error("Host request timed out"));},timeout);
      pending.set(id,{resolve,reject,deadline});
      window.parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
    });
  }
  function unpack(result){const value=result?.structuredContent??result;if(result?.isError||value?.error)throw new Error(value?.error||"Tool call failed");if(!value||typeof value!=="object")throw new Error("Missing structured response");return value;}
  async function call(name,args){
    if(ready)return unpack(await request("tools/call",{name,arguments:args},name==="team.scan"?120000:30000));
    if(legacy&&window.openai?.callTool)return unpack(await window.openai.callTool(name,args));
    throw new Error("Direct calls unavailable. Ask ChatGPT to show team status.");
  }
  function notice(text=""){errorText=text;$("notice").hidden=!text;$("notice").className="notice";$("notice").textContent=text;}
  function connection(){
    textOf($("connection"),data?.team?(errorText?"Connection needs attention":paused?"Updates paused":busy?"Updating…":"Updated "+time(data.at))+" · "+(data.team.role==="leader"?"Coordinator":"Worker"):"Choose a team");
    $("connection").dataset.state=errorText?"warning":data?.team&&!paused?"connected":"idle";
    $("refresh").disabled=busy||!data?.team||!(ready||legacy);
    $("teams").disabled=writing||launching||busy||!(ready||legacy);
    $("pause").disabled=!data?.team||!(ready||legacy);$("pause").textContent=paused?"Resume":"Pause";
  }
  function hostContext(ctx={}){
    if(["light","dark"].includes(ctx.theme))document.documentElement.dataset.theme=ctx.theme;
    if(Array.isArray(ctx.availableDisplayModes))modes=ctx.availableDisplayModes;
    if(ctx.displayMode)mode=ctx.displayMode;
    document.body.dataset.mode=mode;
    $("expand").hidden=!modes.includes(mode==="fullscreen"?"inline":"fullscreen");
    $("expand").textContent=mode==="fullscreen"?"Inline":"Expand";
    $("pip").hidden=!modes.includes(mode==="pip"?"inline":"pip");$("pip").textContent=mode==="pip"?"Inline":"Mini view";
    render(true);
  }
  async function display(next){try{const result=ready?await request("ui/request-display-mode",{mode:next}):await window.openai?.requestDisplayMode?.({mode:next});if(result?.mode)hostContext({displayMode:result.mode});}catch(e){notice(e.message);}}
  function schedule(){
    clearTimeout(timer);
    if(closed||paused||document.hidden||!intersecting||!data?.team||!(ready||legacy))return;
    const working=data.tasks.some(t=>t.state==="claimed"||reservationStates.has(t.launch?.state)||["queued","provisioning","retrying"].includes(t.provisioning?.state)||t.operation||t.commands?.some(c=>active.has(c.status)));
    timer=setTimeout(()=>refresh(),failures?Math.min(60000,5000*2**failures):working?5000:15000);
  }
  function ingest(payload,reset=false){
    if(payload?.delta){
      if(!data?.team||data.team.id!==payload.teamId){if(data)data.versions=null;throw new Error("Dashboard delta has no matching initial state");}
      const p=payload.patch||{};
      const changes=Object.keys(p).length>0;
      const tasks=new Map(data.tasks.map(t=>[t.id,t]));
      for(const id of p.taskRemovals||[])tasks.delete(id);
      for(const task of p.taskUpserts||[])tasks.set(task.id,task);
      const {taskUpserts,taskRemovals,taskOrder,...sections}=p;
      payload={...data,...sections,tasks:taskOrder?taskOrder.map(id=>tasks.get(id)).filter(Boolean):[...tasks.values()],versions:payload.versions,events:payload.events,nextCursor:payload.nextCursor,hasMore:payload.hasMore,at:payload.at};
      if(!changes&&!payload.events?.length){data=payload;connection();if(deferredRender)render(false);return;}
    }
    if(reset&&payload?.studioHome===true){
      studioMode=true;studioCatalog=payload.studioCatalog||payload.teams||[];
      if(payload.team)tab="workbench";
    }
    if(!payload?.team){threadTaskId=null;threadTeamId=null;resetWorkbench();agentQuery="";agentFilter="all";agentUi=null;renderedView=null;renderedTeam=null;data=payload;events=[];cursor=0;selected=null;detail=null;libraryData=null;libraryForm=null;libraryProfile=null;libraryError="";launchSelection.clear();launchRecovery=null;launchNote="";cancelSelection=null;stopQueueConfirm=false;render(true);return;}
    const changed=data?.team?.id!==payload.team.id;
    if(changed){resetWorkbench();}
    if(changed||reset){agentQuery="";agentFilter="all";agentUi=null;renderedView=null;renderedTeam=null;launchSelection.clear();cancelSelection=null;launchNote="";launchRecovery=null;pauseLaunch=false;stopQueueConfirm=false;libraryData=null;libraryForm=null;libraryProfile=null;libraryError="";events=[];cursor=0;selected=null;detail=null;gitInfo=null;filePreview=null;scanInfo=null;performanceInfo=null;form=null;newEvents=0;}
    data={...payload,tasks:payload.tasks||[],members:payload.members||[]};
    if(changed||reset){
      threadTaskId=null;threadTeamId=null;
      const self=data.members.find(m=>m.self);
      const target=data.tasks.find(t=>t.id===payload.threadTaskId&&t.owner===self?.name&&t.workspaceAuthorized!==false);
      if(target){threadTaskId=target.id;threadTeamId=data.team.id;selected=target.id;tab="workbench";wbTabs=[target.id];wbViews.set(target.id,"session");}
    }
    const known=new Set(events.map(e=>e.seq));
    for(const e of payload.events||[])if(!known.has(e.seq)){events.push(e);known.add(e.seq);if(!changed&&!reset&&tab!=="activity"&&["joined","blocked","submitted","transferred","changes_requested","provisioning_failed","provisioning_ready","launch_joined","launch_claimed","launch_uncertain"].includes(e.kind))newEvents++;}
    events.sort((a,b)=>a.seq-b.seq);events=events.slice(-250);cursor=Math.max(cursor,payload.nextCursor||0);
    if(payload.detail?.id===selected)detail=payload.detail;
    else if(payload.detail===null)detail=null;
    if(selected&&!data.tasks.some(t=>t.id===selected&&(tab!=="review"||t.state==="submitted"))){selected=null;detail=null;gitInfo=null;filePreview=null;form=null;}
    if(selected&&data.tasks.find(t=>t.id===selected)?.workspaceAuthorized===false){detail=null;gitInfo=null;filePreview=null;form=null;}
    render(changed||reset);
  }
  async function refresh(force=false){
    if(closed||!data?.team||(!force&&(paused||document.hidden||!intersecting)))return;
    if(busy||writing){if(force)refreshQueued=true;return;}
    const teamId=data.team.id;busy=true;connection();
    try{
      let more=true;
      for(let i=0;more&&i<4;i++){
        const result=await call("team.dashboard",{teamId,after:cursor,...(selected?{taskId:selected}:{}),...(data.versions?{known:data.versions}:{})});
        if(closed||data?.team?.id!==teamId)return;
        ingest(result);more=result.hasMore;
      }
      failures=0;notice();
      const task=wbTask(selected);
      if(studioLiveAuto&&studioMode&&tab==="workbench"&&wbViews.get(selected)==="files"&&task?.state==="claimed"&&wbAllowed(selected)&&!paused&&!document.hidden&&intersecting&&!form&&!writing&&!studioDiffBusy&&Date.now()-studioDiffAt>=10000)await loadStudioDiff(task,null,true,true);
    }catch(e){failures++;notice("Refresh failed: "+e.message+". Last successful snapshot retained.");if(/session|metadata|authoriz|join the team/i.test(e.message)){paused=true;detail=null;gitInfo=null;scanInfo=null;performanceInfo=null;if(/authoriz|join the team/i.test(e.message)){resetWorkbench();data=null;events=[];cursor=0;selected=null;detail=null;form=null;libraryData=null;libraryForm=null;filePreview=null;agentUi=null;renderedView=null;renderedTeam=null;$("body").replaceChildren(empty("Team access unavailable. Reopen from ChatGPT."));$("metrics").hidden=true;$("navigation").hidden=true;$("shell").dataset.noTeam="true";delete $("shell").dataset.view;}}}
    finally{busy=false;connection();if(refreshQueued){refreshQueued=false;queueMicrotask(()=>refresh(true));}else schedule();}
  }
  const provisioning=t=>t.state==="pending"?t.provisioning:null;
  const liveDispatch=t=>launching&&t.launch?.state==="dispatching"&&data?.setup?.launchQueue?.items.some(e=>e.taskId===t.id&&e.state==="dispatching");
  const attentionNeeded=t=>!!(t.state==="pending"&&["uncertain","dispatching"].includes(t.launch?.state)&&!liveDispatch(t)||t.blocker||t.state==="submitted"||t.state==="invalidated"||t.workspaceAuthorized===false||provisioning(t)?.state==="failed");
  const taskStatus=t=>provisioning(t)?.state==="failed"?["Provisioning failed","amber"]:provisioning(t)?.state==="retrying"?["Retrying snapshot","amber"]:provisioning(t)?.state==="provisioning"?["Preparing workspace","blue"]:provisioning(t)?.state==="queued"?["Workspace queued","muted"]:t.state==="invalidated"?["Rolled back","amber"]:t.workspaceAuthorized===false?["Access revoked","amber"]:t.blocker?["Blocked","amber"]:t.state==="submitted"?["Needs review","amber"]:t.state==="accepted"?["Accepted","green"]:t.waitingFor?.length?["Waiting on dependency","muted"]:t.state==="claimed"?["Claimed","blue"]:t.launch?.state==="uncertain"?["Delivery uncertain","amber"]:t.launch?.state==="dispatching"?["Delivery unconfirmed","amber"]:t.launch?.state==="draft"?["Draft prepared","muted"]:t.launch?.state==="sent"?["Waiting for worker","blue"]:t.launch?.state==="joined"?["Worker joined","blue"]:data?.setup?.launchQueue?.state!=="stopped"&&data?.setup?.launchQueue?.items.some(i=>i.taskId===t.id&&i.state==="queued")?["Queued to launch","muted"]:["Available","muted"];
  const status=t=>{const [label,color]=taskStatus(t);return el("span",label,"status "+color);};
  function progress(t){
    const p=t.progress;if(!p?.total)return muted("No explicit criteria");
    const bar=el("div",null,"bar");bar.setAttribute("role","img");bar.setAttribute("aria-label",p.verified+" verified, "+p.reported+" reported, "+p.total+" total");
    for(const [count,cls] of [[p.verified,"verified"],[p.reported,"reported"]]){const n=el("span",null,cls);n.style.width=count/p.total*100+"%";bar.append(n);}
    return box("",bar,muted(p.verified+"/"+p.total+" verified · "+p.reported+" awaiting verification"));
  }
  function choose(id){
    if(mode==="pip")return;
    if(selected!==id){selected=id;detail=null;gitInfo=null;filePreview=null;form=null;}
    if(tab!=="review")tab="overview";render(true);void refresh(true);
    if(matchMedia("(max-width:1039px)").matches)queueMicrotask(()=>agentUi?.rail.querySelector("button")?.focus());
  }
  function closeInspector(){
    const previous=selected;selected=null;detail=null;gitInfo=null;filePreview=null;form=null;render(true);void refresh(true);
    queueMicrotask(()=>agentUi?.nodes.get(previous)?.button.focus({preventScroll:true}));
  }
  function activityLabel(a){
    return a.label||({task_created:"Task created",profile_applied:"Profile assigned",launch_requested:"Invitation prepared",launch_sent:"Host acknowledged",launch_draft:"Draft requested",launch_joined:"Worker joined",launch_claimed:"Task claimed",claimed:"Task claimed",operation:"Tool operation",criterion_report:"Evidence reported",criterion_verify:"Evidence verified",submitted:"Submitted",accepted:"Accepted",blocked:"Blocker raised",provisioning_failed:"Workspace preparation failed",released:"Released",transferred:"Transferred"})[a.kind]||a.kind.replaceAll("_"," ");
  }
  function inboxEntries(){
    const entries=[];
    for(const t of data.tasks){
      if(t.workspaceAuthorized===false)entries.push({t,kind:"access",title:"Workspace access revoked",description:"Verify local project permissions before continuing.",priority:0});
      if(t.blocker)entries.push({t,kind:"blocker",title:"Worker needs help",description:t.blocker,priority:0});
      if(provisioning(t)?.state==="failed")entries.push({t,kind:"provisioning",title:"Workspace preparation failed",description:provisioning(t).message||"Inspect the provisioning error.",priority:0});
      if(t.state==="pending"&&["uncertain","dispatching"].includes(t.launch?.state)&&!liveDispatch(t))entries.push({t,kind:"launch",title:"Launch needs reconciliation",description:"Verify the original conversation before invalidating or resuming.",priority:1});
      if(t.state==="submitted")entries.push({t,kind:"review",title:"Ready for review",description:"Inspect the submitted result and verify its criteria.",priority:1});
      if(t.state==="invalidated")entries.push({t,kind:"rollback",title:"Integrated result rolled back",description:"Inspect the task and downstream dependencies.",priority:0});
    }
    return entries.sort((a,b)=>a.priority-b.priority||(b.t.lastActivity?.at??0)-(a.t.lastActivity?.at??0));
  }
  function inboxView(compact=false){
    const entries=inboxEntries(),n=panel(compact?"Needs attention":"Inbox",muted(entries.length+" items to check"));
    for(const e of (compact?entries.slice(0,4):entries)){
      const action=btn(e.kind==="review"?"Review submission":e.kind==="launch"?"Resolve launch":"Inspect task",()=>{
        if(e.kind==="launch"){go("invites");}else{tab=e.kind==="review"?"review":"overview";choose(e.t.id);}
      });
      const line=item(row(group(el("h3",e.title),muted(e.t.title+" · "+(e.t.owner||e.t.launch?.workerName||"Unassigned"))),el("span",e.priority===0?"Action needed":"To review","status amber")),el("p",e.description),action);line.classList.add("inbox-item");n.append(line);
    }
    if(!entries.length)n.append(empty("You're caught up. No blockers, failed workspaces or submissions to review."));
    if(compact&&entries.length>4)n.append(btn("Open inbox",()=>{tab="inbox";render(true);}));
    return n;
  }
  function laneFor(t){
    if(attentionNeeded(t))return "attention";
    if(t.state==="accepted")return "done";
    if(t.state==="claimed"||t.operation||liveDispatch(t)||["queued","provisioning","retrying"].includes(provisioning(t)?.state)||["sent","joined"].includes(t.launch?.state))return "working";
    return "ready";
  }
  const laneNames={ready:"Ready / waiting",working:"Assigned / starting",attention:"Needs attention",done:"Accepted"};
  function compactState(t){
    const p=provisioning(t);
    if(t.workspaceAuthorized===false)return ["Access revoked","amber"];
    if(p?.state==="failed")return ["Workspace setup failed","amber"];
    if(t.blocker)return ["Blocked","amber"];
    if(t.state==="invalidated")return ["Rolled back","amber"];
    if(t.state==="submitted")return ["Ready for review","amber"];
    if(t.state==="accepted")return ["Accepted","green"];
    if(t.operation)return [t.operation.phase==="queued"?"Tool queued":"Tool executing","blue"];
    if(t.state==="claimed")return ["Assigned","blue"];
    if(["queued","provisioning","retrying"].includes(p?.state))return ["Preparing workspace","blue"];
    if(t.waitingFor?.length)return ["Waiting for dependency","muted"];
    if(t.launch?.state==="sent")return ["Waiting for agent","blue"];
    if(t.launch?.state==="joined")return ["Agent joined","blue"];
    if(t.launch?.state==="draft")return ["Draft ready","muted"];
    if(liveDispatch(t))return ["Sending invitation","blue"];
    if(["dispatching","uncertain"].includes(t.launch?.state))return ["Check launch","amber"];
    return taskStatus(t);
  }
  function makeAgentNode(t){
    const root=box("agent-row"),avatar=box("avatar",glyph("bot"));
    root.dataset.taskId=t.id;
    const title=btn(t.title,()=>choose(t.id),"link agent-title"),state=el("span","","status"),meta=el("p","","agent-meta"),last=el("p","","agent-meta"),alert=el("p","","agent-alert");
    const verified=el("span",null,"verified"),reported=el("span",null,"reported"),bar=box("bar",verified,reported),criterion=muted("");
    bar.setAttribute("role","img");
    root.append(avatar,box("agent-main",box("agent-top",title,state),meta,last,box("agent-bottom",bar,criterion),alert));
    root.addEventListener("click",event=>{if(!event.target.closest("button")&&mode!=="pip"&&!window.getSelection()?.toString())choose(t.id);});
    return {root,button:title,state,meta,last,alert,verified,reported,bar,criterion};
  }
  function updateAgentNode(n,t){
    const [label,color]=compactState(t),isSelected=selected===t.id,progress=t.progress;
    n.root.dataset.selected=String(isSelected);n.button.setAttribute("aria-pressed",String(isSelected));
    textOf(n.button,t.title);n.button.disabled=mode==="pip";
    textOf(n.state,label);n.state.className="status "+color;
    const worker=t.owner||t.assignee||t.launch?.workerName||provisioning(t)?.worker||"Unassigned";
    textOf(n.meta,[t.agentProfile?.name,worker,t.mode==="readonly"?"Read-only":"Isolated workspace"].filter(Boolean).join(" · "));
    const last=t.lastActivity;
    const observed=t.operation?(t.operation.label||t.operation.tool):last?activityLabel(last)+" · "+time(last.at):"";
    textOf(n.last,observed);show(n.last,!!observed);
    const warning=t.blocker||(provisioning(t)?.state==="failed"?provisioning(t).message:"")||"";
    textOf(n.alert,warning);show(n.alert,!!warning);
    const total=progress?.total||0,v=Math.min(total,progress?.verified||0),reported=Math.min(total-v,progress?.reported||0);
    n.verified.style.width=(total?100*v/total:0)+"%";n.reported.style.width=(total?100*reported/total:0)+"%";
    n.bar.setAttribute("aria-label",v+" verified, "+reported+" reported, "+total+" total");show(n.bar,!!total);
    textOf(n.criterion,total?v+"/"+total+" verified"+(reported?" · "+reported+" reported":""):"No criteria");
  }
  // Move only changed positions; preserve existing nodes, focus and handlers.
  function reconcileChildren(parent,nodes){
    const keep=new Set(nodes);
    for(const child of [...parent.children])if(!keep.has(child))child.remove();
    nodes.forEach((node,i)=>{if(parent.children[i]!==node)parent.insertBefore(node,parent.children[i]||null);});
  }
  function visibleAgents(review){
    const q=agentQuery.trim().toLocaleLowerCase();
    return data.tasks.filter(t=>(!review||t.state==="submitted")&&(review||agentFilter==="all"||laneFor(t)===agentFilter)&&
      (!q||review||[t.title,t.owner,t.assignee,t.launch?.workerName,t.agentProfile?.name].filter(Boolean).join(" ").toLocaleLowerCase().includes(q)));
  }
  function makeAgentScreen(review){
    const header=box("page-head"),copy=group(el("h2",review?"Review":"Tasks"),muted(review?"Check results before approving.":"Select a task to see its brief, progress and result."));
    header.append(copy);
    let launch=null;
    if(!review){header.append(btn("Task view",()=>go("workbench",selected)));if(data.team.role==="leader"){launch=btn("Launch agents",()=>go("invites"),"primary");header.append(launch);}}
    const mainpane=box("agent-mainpane",header),toolsBar=box("agent-tools");
    const search=el("input");search.type="search";search.placeholder="Search tasks or agents";search.value=agentQuery;search.setAttribute("aria-label","Search tasks or agents");
    search.addEventListener("input",()=>{agentQuery=search.value;paintAgentRows();});
    const filter=el("select");filter.setAttribute("aria-label","Filter agent status");
    for(const [value,name] of [["all","All states"],...Object.entries(laneNames)]){const o=el("option",name);o.value=value;filter.append(o);}
    filter.value=agentFilter;filter.addEventListener("change",()=>{agentFilter=filter.value;paintAgentRows();});
    const list=btn("List",()=>{agentLayout="list";paintAgentRows();}),board=btn("Board",()=>{agentLayout="board";paintAgentRows();});
    list.setAttribute("aria-label","List view");board.setAttribute("aria-label","Board view");list.prepend(glyph("list"));board.prepend(glyph("board"));
    const segment=box("segment",list,board);segment.setAttribute("aria-label","Agent layout");
    toolsBar.append(box("search-wrap",glyph("search"),search),filter,segment);
    if(!review)mainpane.append(toolsBar);
    const setup=el("p","Automatic workspaces are not enabled. Use local Teams settings before launching write tasks.","notice");mainpane.append(setup);
    const count=el("p","","muted");count.style.marginBottom="6px";mainpane.append(count);
    const rows=box("agent-list"),lanes=box("board"),laneMap=new Map();
    for(const [key,label] of Object.entries(laneNames)){
      const heading=el("h3",label),number=muted("0"),items=box("lane-rows"),emptyLane=empty("No tasks");lanes.append(box("board-lane",box("lane-title",heading,number),items));laneMap.set(key,{number,items,emptyLane});
    }
    const nothing=empty(review?"Nothing to review.":"No matching tasks.");
    mainpane.append(rows,lanes,nothing);
    if(!review&&data.team.role==="leader"){
      const advanced=el("details");advanced.append(el("summary","Task tools"),btn("Add workflow template",()=>openForm({kind:"template",options:["research","delivery","audit"]})));mainpane.append(advanced);
      const templateHost=box("");advanced.append(templateHost);
      agentUi={review,mainpane,launch,search,filter,list,board,count,setup,rows,lanes,laneMap,nothing,nodes:new Map(),templateHost,templateKey:null};
    }else agentUi={review,mainpane,launch,search,filter,list,board,count,setup,rows,lanes,laneMap,nothing,nodes:new Map()};
    const rail=box("inspector-rail"),layout=box("agent-layout",mainpane,rail);
    rail.setAttribute("aria-label","Task inspector");
    agentUi.rail=rail;agentUi.layout=layout;agentUi.inspectorKey=null;
    return layout;
  }
  function paintAgentRows(){
    const ui=agentUi;if(!ui)return;
    const focused=document.activeElement,wasFocused=ui.mainpane.contains(focused);
    const tasks=visibleAgents(ui.review),allIds=new Set(data.tasks.map(t=>t.id));
    for(const [id,n] of ui.nodes)if(!allIds.has(id)){n.root.remove();ui.nodes.delete(id);}
    for(const t of tasks){let n=ui.nodes.get(t.id);if(!n){n=makeAgentNode(t);ui.nodes.set(t.id,n);}updateAgentNode(n,t);}
    const boardMode=!ui.review&&agentLayout==="board"&&mode!=="pip";
    ui.list.setAttribute("aria-pressed",String(!boardMode));ui.board.setAttribute("aria-pressed",String(boardMode));
    if(ui.search.value!==agentQuery)ui.search.value=agentQuery;if(ui.filter.value!==agentFilter)ui.filter.value=agentFilter;
    textOf(ui.count,tasks.length+" "+(ui.review?"submission": "task")+(tasks.length===1?"":"s"));
    show(ui.setup,!ui.review&&data.team.role==="leader"&&data.tasks.some(t=>t.mode==="write"&&t.state==="pending")&&data.setup?.automatic===false);
    if(ui.launch){const eligible=data.tasks.filter(launchEligible).length;const queue=data.setup?.launchQueue;const pending=data.tasks.some(t=>t.state==="pending");
      ui.launch.disabled=writing||launching||(!pending&&!data.tasks.some(t=>t.launch)&&!["ready","reconcile"].includes(queue?.state));ui.launch.title=eligible?Math.min(4,eligible)+" tasks available":"Manage pending invitations";
    }
    show(ui.rows,!!tasks.length&&!boardMode);show(ui.lanes,!!tasks.length&&boardMode);show(ui.nothing,!tasks.length);
    if(boardMode){
      reconcileChildren(ui.rows,[]);
      for(const [key,lane] of ui.laneMap){const matching=tasks.filter(t=>laneFor(t)===key);textOf(lane.number,matching.length);reconcileChildren(lane.items,matching.length?matching.map(t=>ui.nodes.get(t.id).root):[lane.emptyLane]);}
    }else{
      for(const lane of ui.laneMap.values())reconcileChildren(lane.items,[]);
      reconcileChildren(ui.rows,tasks.map(t=>ui.nodes.get(t.id).root));
    }
    if(wasFocused&&focused?.isConnected&&!focused.disabled&&focused!==document.activeElement&&focused.closest(".agent-row"))focused.focus({preventScroll:true});
  }
  function paintInspector(force=false){
    const ui=agentUi;if(!ui)return;
    const t=data.tasks.find(t=>t.id===selected),shown=!!t&&mode!=="pip";
    ui.layout.dataset.inspecting=String(shown);show(ui.rail,shown);
    if(!shown){if(ui.rail.children.length)ui.rail.replaceChildren();ui.inspectorKey=null;return;}
    // Open evidence forms remain mounted across polling, except revoked access.
    if(!force&&form?.taskId===selected&&t.workspaceAuthorized!==false)return;
    const {lastActivity,operation,launch,...inspectable}=t;
    const key=JSON.stringify([selected,inspectable,detail,gitInfo,filePreview,form,data.team.role,data.members.map(({name,self,leader})=>({name,self,leader})),data.tasks.filter(x=>["claimed","submitted"].includes(x.state)).map(x=>x.owner),data.setup?.allowUiExclusions]);
    if(!force&&ui.inspectorKey===key)return;
    ui.inspectorKey=key;
    const back=btn(ui.review?"Back to review":"Back to tasks",closeInspector,"ghost");back.prepend(glyph("back"));
    const head=box("inspector-header",el("span","Task details","eyebrow"),back);
    ui.rail.replaceChildren(head,inspector());
  }
  function paintAgentScreen(force=false){
    paintAgentRows();paintInspector(force);
    if(agentUi.templateHost){
      const key=form?.kind==="template"?form:null;
      if(agentUi.templateKey!==key){agentUi.templateKey=key;agentUi.templateHost.replaceChildren(...(key?[formView()]:[]));}
    }
  }
  // Live Workbench: uses the same authoritative dashboard, task detail,
  // review actions and message transport as the existing Control Center.
  function resetWorkbench(){
    studioDiffRequest=null;studioDiffBusy=false;studioDiffError="";studioLiveAuto=false;studioDiffAt=0;studioDiffMode=null;
    wbEpoch++;workbench=null;wbTabs=[];wbDrafts.clear();wbViews.clear();wbScroll.clear();wbSplit=false;wbInspector=false;wbSide="overview";wbQuery="";wbSecond=null;wbSecondary=null;wbSecondaryRequest=null;
  }
  function wbTask(id){return data?.tasks.find(t=>t.id===id);}
  function wbAllowed(id){const t=wbTask(id);return !!t&&t.workspaceAuthorized!==false;}
  function wbOpen(id){
    if(!wbTask(id))return;
    if(!wbTabs.includes(id))wbTabs.push(id);
    if(studioMode&&matchMedia("(max-width:519px)").matches&&workbench){studioSidebarOpen=false;workbench.root.dataset.sidebar="closed";workbench.root.querySelector(".studio-sidebar-toggle")?.setAttribute("aria-expanded","false");}
    if(selected!==id){studioDiffRequest=null;studioDiffBusy=false;studioDiffError="";studioLiveAuto=false;studioDiffAt=0;studioDiffMode=null;selected=id;detail=null;gitInfo=null;filePreview=null;form=null;wbSide="overview";}
    paintWorkbench(true);void refresh(true);
  }
  function wbClose(id){
    wbTabs=wbTabs.filter(x=>x!==id);
    if(wbSecond===id){wbSecond=null;wbSecondary=null;}
    if(selected===id){selected=null;detail=null;gitInfo=null;filePreview=null;form=null;if(wbTabs.length){wbOpen(wbTabs.at(-1));return;}}
    paintWorkbench(true);
  }
  function wbView(id,view){wbViews.set(id,view);paintWorkbench(true);}
  const operationNames={"codex.read_many":"Read files","codex.search_many":"Search files","codex.repo_search":"Search project","codex.precise_edit":"Edit file","codex.apply_patch":"Apply patch","codex.git_diff":"Inspect diff","codex.git_status":"Inspect Git status","codex.command_exec":"Run command","codex.command_start":"Start command"};
  function wbEvent(e){
    const b=e.body||{},isOperation=e.kind==="operation",label=isOperation?(b.label||operationNames[b.tool]||b.tool||"Tool operation"):e.kind==="command_state"?"Command "+b.status:activityLabel(e);
    const outcome=isOperation?b.outcome:null;
    const line=box("wb-event studio-event",el("time",time(e.created),"muted mono"),group(el("strong",label),muted([e.name,b.file,b.durationMs!=null?b.durationMs+" ms":null,b.exitCode!=null?"exit "+b.exitCode:null,b.note,b.message].filter(Boolean).join(" · "))));
    if(outcome)line.append(el("span",outcome==="ok"?"Done":outcome==="failed"?"Failed":"Started","studio-outcome "+(outcome==="failed"?"studio-failed":"")));
    return line;
  }
  async function openLinkedChat(t){
    if(!wbAllowed(t.id)||!t.chatLink?.url)return;
    const url=t.chatLink.url;
    if(!/^https:\/\/chatgpt\.com\/c\/[0-9a-f-]{36}$/i.test(url))return notice("Invalid conversation link");
    try{
      if(ready)await request("ui/open-link",{url});
      else if(window.openai?.openExternal)await window.openai.openExternal({href:url});
      else throw new Error("Host does not support opening links");
    }catch{notice("Chat could not be opened by this host. Copy the saved URL from Edit chat link.");}
  }
  function wbChatActions(t){
    const controls=box("studio-chat-actions");
    if(data.team.role!=="leader"||!t.owner||!wbAllowed(t.id))return controls;
    if(t.chatLink?.url)controls.append(btn("Open chat",()=>openLinkedChat(t)));
    controls.append(btn(t.chatLink?.url?"Edit chat link":"Link chat",()=>openForm({kind:"link_chat",taskId:t.id,owner:t.owner,draftNote:t.chatLink?.url||"",summary:"Link the actual ChatGPT conversation for "+t.owner+". Paste its private conversation URL once. A link does not give Rootbound chat history or send permission."}),"ghost"));
    return controls;
  }
  async function draftThreadResume(t,button){
    if(threadDraftBusy||!nativeMessage||!ready||threadTaskId!==t.id||threadTeamId!==data?.team?.id)return;
    const teamId=threadTeamId,taskId=t.id;
    threadDraftBusy=true;button.disabled=true;
    try{
      const answer=await call("team.control",{teamId,taskId,action:"thread_resume_prompt"});
      if(threadTaskId!==taskId||threadTeamId!==teamId||data?.team?.id!==teamId||!wbAllowed(taskId)||!answer?.prompt)throw new Error("Thread context changed; reopen the panel.");
      // Explicit editable draft: the user verifies the conversation before Send.
      const receipt=await request("ui/message",{role:"user",content:[{type:"text",text:answer.prompt}],_meta:{"openai/message":{target:"active",send:false}}});
      if(receipt?.isError)throw new Error("Host refused the draft");
      notice("Draft request acknowledged. Verify the active ChatGPT composer and send it yourself. No model turn started by Rootbound.");
    }catch(error){notice("Draft not confirmed: "+error.message+". Check the composer before retrying.");}
    finally{threadDraftBusy=false;button.disabled=false;}
  }
  function studioSection(title,detail){return box("studio-section-heading",el("h3",title),...(detail?[el("span",detail,"muted")]:[]));}
  function wbMailbox(t,d,secondary){
    const reading=box("wb-reading studio-mailbox");
    const messages=d.instructions||[],self=data.members.find(m=>m.self)?.name;
    const header=box("studio-mailbox-head",group(el("h3","Instructions"),muted("Messages are saved. They do not restart the agent.")),el("span",messages.filter(m=>m.status==="queued").length+" queued","muted"));
    reading.append(header);
    const list=box("studio-mail-list");list.setAttribute("role","region");list.setAttribute("aria-label","Instruction history");
    if(!messages.length)list.append(empty("No instructions for this task."));
    for(const m of messages){
      const receipt=m.status==="acknowledged"?"Acknowledged":m.status==="closed"?"Closed · not acknowledged":"Queued · not acknowledged";
      const card=box("studio-mail",row(group(el("strong",studioAgentLabel(m.sender)+" → "+studioAgentLabel(m.recipient)),muted(time(m.created))),el("span",receipt,"studio-mail-state "+(m.status==="queued"?"amber":"muted"))));
      if(m.text!==null)card.append(markdown(m.text));
      if(m.acknowledgedAt!==null)card.append(muted("Receipt at "+time(m.acknowledgedAt)+" · not proof of completion"));
      if(m.actionable&&m.recipient===self&&!secondary)card.append(btn("Acknowledge receipt",async()=>{try{await mutate("team.control",{action:"mailbox_ack",taskId:t.id,instructionId:m.id});}catch{}}));
      list.append(card);
    }
    if(!secondary&&data.team.role==="leader"&&t.state==="claimed"&&t.owner){
      const actions=box("studio-mail-actions");actions.append(btn("Queue instruction",()=>openForm({kind:"mailbox_send",taskId:t.id,owner:t.owner,requestKey:"instruction-"+Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,"0")).join(""),summary:"Queue an instruction for "+studioAgentLabel(t.owner)+". This does not open or wake their chat."}),"primary"));
      if(t.chatLink?.url)actions.append(btn("Open native chat",()=>openLinkedChat(t),"ghost"));
      reading.append(actions);
    }
    reading.append(list);
    return reading;
  }
  function wbSession(t,d,secondary){
    const reading=box("wb-reading studio-session");
    reading.append(muted("Task session · the full conversation stays in ChatGPT."));
    if(t.blocker)reading.append(box("wb-attention",el("strong","Blocked"),el("p",t.blocker)));
    const brief=box("studio-prompt",studioSection("Task brief","From coordinator"),markdown(d.brief));reading.append(brief);
    const waiting=(d.instructions||[]).filter(m=>m.status==="queued").length;
    if(waiting)reading.append(box("studio-mail-summary",row(group(el("strong",waiting+" queued instruction"+(waiting===1?"":"s")),muted("Awaiting explicit receipt")),btn("Instructions",()=>wbView(t.id,"mailbox"),"ghost"))));
    const taskEvents=events.filter(e=>e.body?.taskId===t.id).slice(-60);
    if(d.review)reading.append(box("wb-review",studioSection("Coordinator review"),markdown(d.review)));
    if(d.result)reading.append(box("wb-report",studioSection("Latest submitted report"),markdown(d.result,{legacy:true})));
    if(t.state==="submitted"&&data.team.role==="leader")reading.append(wbReviewActions(t,d,secondary));
    const journal=box("studio-journal",studioSection("Recent activity",taskEvents.length+" events"));
    if(t.operation)journal.append(box("studio-live",el("strong",t.operation.label||operationNames[t.operation.tool]||t.operation.tool),muted(t.operation.phase==="queued"?"Tool queued":"Tool executing")));
    for(const e of taskEvents)journal.append(wbEvent(e));
    if(!taskEvents.length)journal.append(empty("No recent task events."));
    reading.append(journal);
    if(!secondary&&threadTaskId===t.id&&threadTeamId===data.team.id&&t.owner===data.members.find(m=>m.self)?.name&&t.state==="claimed"){
      const draft=btn("Prepare resume in this chat",()=>draftThreadResume(t,draft),"primary");
      draft.disabled=!nativeMessage||!ready||threadDraftBusy;
      reading.append(box("studio-followup",muted(nativeMessage?"Prepare an editable instruction in this native chat. You confirm the recipient and send.":"This host has not advertised native message support."),draft));
    }
    if(t.owner&&data.team.role==="leader"&&!secondary&&["claimed","submitted"].includes(t.state)){
      const prompt="Reprends ta tâche Rootbound dans l’équipe "+data.team.name+" ("+data.team.id+"). Tâche "+t.title+" ("+t.id+"). Inspecte la tâche, les instructions du coordinateur via team.control mailbox_list et le contexte existant. Accuse réception des instructions actives avec mailbox_ack. Ne réclame pas une nouvelle tâche. Respecte les permissions de la tâche.";
      const area=el("textarea");area.readOnly=true;area.rows=3;area.value=prompt;area.setAttribute("aria-label","Resume instruction");
      const copy=btn("Copy resume instruction",async()=>{try{await navigator.clipboard.writeText(prompt);copy.textContent="Copied";}catch{area.hidden=false;area.focus();area.select();copy.textContent="Selected · copy manually";}});
      area.hidden=true;
      reading.append(box("studio-followup",muted("Native Chat needs a manual new turn. Copy this instruction, then paste it in the linked agent chat."),row(copy,...(t.chatLink?.url?[btn("Open linked chat",()=>openLinkedChat(t))]:[])),area));
    }
    return reading;
  }
  function mdInline(parent,value){
  const source=String(value??"");
  const pattern=/(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|\[[^\]\n]+\]\([^\s)\n]+\))/g;
  let at=0;
  for(const match of source.matchAll(pattern)){
    parent.append(document.createTextNode(source.slice(at,match.index)));
    const token=match[0];
    if(token.startsWith("`"))parent.append(el("code",token.slice(1,-1)));
    else if(token.startsWith("**")||token.startsWith("__"))parent.append(el("strong",token.slice(2,-2)));
    else if(token.startsWith("*"))parent.append(el("em",token.slice(1,-1)));
    else{
      const parts=/^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      let url=null;
      try{const parsed=new URL(parts[2]);if(["https:","http:"].includes(parsed.protocol)&&!parsed.username&&!parsed.password)url=parsed.href;}catch{}
      if(url){const link=el("a",parts[1]);link.href=url;link.target="_blank";link.rel="noopener noreferrer";parent.append(link);}
      else parent.append(document.createTextNode(token));
    }
    at=match.index+token.length;
  }
  parent.append(document.createTextNode(source.slice(at)));return parent;
}
  function markdown(value,{legacy=false}={}){
  const root=box("markdown"),source=String(value??"").replace(/\r\n?/g,"\n");
  // Legacy report formatting changes whitespace only, never invents findings.
  const normalized=legacy&&!source.includes("\n")?source.replace(/([;:.])(\s+)(P[0-9](?=\s*:|\s+\S))/g,"$1\n\n$3"):source;
  const lines=normalized.split("\n");let i=0;
  const cells=s=>s.trim().replace(/^\||\|$/g,"").split(/(?<!\\)\|/).map(x=>x.trim().replace(/\\\|/g,"|"));
  const separator=s=>/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(s||"");
  const isList=s=>/^\s*(?:[-+*]|\d+[.)])\s+/.test(s);
  const isBlock=s=>/^\s*(?:#{1,6}\s+|`{3,}|~{3,}|>\s?|(?:-{3,}|\*{3,})\s*$)/.test(s)||isList(s);
  while(i<lines.length){
    const line=lines[i];if(!line.trim()){i++;continue;}
    const fence=/^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      const code=[],mark=fence[1][0],size=fence[1].length;
      i++;while(i<lines.length&&!new RegExp("^\\s*"+mark+"{"+size+",}\\s*$").test(lines[i]))code.push(lines[i++]);
      if(i<lines.length)i++;const pre=el("pre"),label=fence[2].trim();
      if(label)root.append(el("div",label,"md-code-label"));
      pre.append(el("code",code.join("\n")));root.append(pre);continue;
    }
    const heading=/^\s*(#{1,6})\s+(.+)$/.exec(line);
    if(heading){root.append(mdInline(el("h"+Math.min(6,heading[1].length+1)),heading[2].replace(/\s+#+\s*$/,"")));i++;continue;}
    if(/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)){root.append(el("hr"));i++;continue;}
    if(line.includes("|")&&separator(lines[i+1])){
      const table=el("table"),thead=el("thead"),tbody=el("tbody"),tr=el("tr");
      for(const h of cells(line)){const th=mdInline(el("th"),h);th.scope="col";tr.append(th);}
      thead.append(tr);table.append(thead,tbody);i+=2;
      while(i<lines.length&&lines[i].trim()&&lines[i].includes("|")&&!isBlock(lines[i])){
        const r=el("tr");for(const v of cells(lines[i++]))r.append(mdInline(el("td"),v));tbody.append(r);
      }
      root.append(box("md-table",table));continue;
    }
    if(isList(line)){
      const ordered=/^\s*\d+[.)]\s+/.test(line),list=el(ordered?"ol":"ul");
      if(ordered)list.start=Number(/^\s*(\d+)/.exec(line)[1]);
      while(i<lines.length&&isList(lines[i])&&/^\s*\d+[.)]\s+/.test(lines[i])===ordered){
        const entry=lines[i++].replace(/^\s*(?:[-+*]|\d+[.)])\s+/,""),li=el("li"),check=/^\[([ xX])\]\s+(.*)$/.exec(entry);
        if(check){li.append(el("span",check[1]===" "?"☐ ":"☑ ","md-check"));mdInline(li,check[2]);}else mdInline(li,entry);list.append(li);
      }
      root.append(list);continue;
    }
    if(/^\s*>/.test(line)){const quote=[];while(i<lines.length&&/^\s*>/.test(lines[i]))quote.push(lines[i++].replace(/^\s*>\s?/,""));root.append(mdInline(el("blockquote"),quote.join("\n")));continue;}
    const para=[line];i++;
    while(i<lines.length&&lines[i].trim()&&!isBlock(lines[i])&&!(lines[i].includes("|")&&separator(lines[i+1])))para.push(lines[i++]);
    const p=el("p");if(legacy&&/^P[0-9](?:\s*:|\s)/.test(para[0])){p.className="md-priority";const label=/^P[0-9](?:\s*:)?/.exec(para[0])[0];p.append(el("strong",label));mdInline(p,para.join("\n").slice(label.length));}else mdInline(p,para.join("\n"));root.append(p);
  }
  return root;
}
  function canAccept(t,d){
    return t.state==="submitted"&&data.team.role==="leader"&&t.workspaceAuthorized!==false&&
      !!d&&d.id===t.id&&!d.criteria?.some(c=>c.state!=="verified")&&
      (t.workspace_kind!=="files"||!!t.managed?.integrated);
  }
  function wbReviewActions(t,d,secondary){
    const showReview=()=>{wbOpen(t.id);wbInspector=true;wbSide="overview";paintWorkbench(true);
      queueMicrotask(()=>{workbench?.rail.scrollIntoView({block:"nearest"});workbench?.rail.querySelector("button")?.focus({preventScroll:true});});};
    const remaining=(d.criteria||[]).filter(c=>c.state!=="verified").length;
    const needsFiles=t.workspace_kind==="files"&&!t.managed?.integrated;
    const description=remaining?remaining+" checks left to verify.":needsFiles?"Review and integrate file changes first.":t.mode==="write"&&t.workspace_kind!=="files"?"Confirm that the submitted commit is merged before accepting.":"All required checks are verified.";
    const review=btn("Review evidence",showReview,remaining||needsFiles?"primary":undefined);
    const actions=box("actions");
    if(!secondary){
      const accept=btn("Approve",()=>openForm({kind:"review",taskId:t.id,accept:true}),"primary");
      accept.disabled=!canAccept(t,d);
      actions.append(accept,btn("Request changes",()=>openForm({kind:"review",taskId:t.id,accept:false})));
    }
    actions.append(review);
    const checks=box("wb-checks");
    for(const c of d.criteria||[]){
      const state=({pending:"Not reported",reported:"Reported",verified:"Verified"})[c.state]||c.state;
      const line=box("wb-check",row(el("span",c.state==="verified"?"✓":c.state==="reported"?"●":"○","criterion-mark"+(c.state==="verified"?" verified-mark":"")),group(el("strong",c.title),muted(state))));
      if(c.evidence)line.append(markdown(c.evidence));
      if(!secondary&&c.state==="reported")line.append(btn("Verify criterion",()=>openForm({kind:"verify",taskId:t.id,criterionId:c.id}),"ghost"));
      checks.append(line);
    }
    return box("wb-review-actions",row(group(el("h3","Review"),muted(description)),el("span",(d.criteria||[]).filter(c=>c.state==="verified").length+"/"+(d.criteria||[]).length,"muted")),checks,actions);
  }
  // Read-only, bounded text renderer. Source contents are always text nodes.
  let studioDiffRequest=null,studioDiffError="",studioDiffBusy=false,studioLiveAuto=false,studioDiffAt=0,studioDiffMode=null;
  function diffRow(kind,oldNo,newNo,text){return {kind,oldNo,newNo,text};}
  function gitRows(patch){
    const rows=[];let oldNo=0,newNo=0,inHunk=false;
    for(const line of patch.split("\n")){
      const m=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if(m){oldNo=Number(m[1]);newNo=Number(m[2]);inHunk=true;rows.push(diffRow("meta",null,null,line));continue;}
      if(inHunk&&line.startsWith("+"))rows.push(diffRow("add",null,newNo++,line.slice(1)));
      else if(inHunk&&line.startsWith("-"))rows.push(diffRow("del",oldNo++,null,line.slice(1)));
      else if(inHunk&&line.startsWith(" "))rows.push(diffRow("same",oldNo++,newNo++,line.slice(1)));
      else if(line)rows.push(diffRow("meta",null,null,line));
    }
    return rows;
  }
  function snapshotRows(preview){
    const a=preview.original,b=preview.proposed;
    if(a.binary||b.binary||a.truncated||b.truncated||a.unavailable||b.unavailable)return null;
    const lines=v=>(v??"").match(/[^\n]*\n|[^\n]+$/g)||[];
    const x=lines(a.text),y=lines(b.text);
    if(x.length>800||y.length>800)return null;
    const stride=y.length+1,dp=new Uint16Array((x.length+1)*stride);
    for(let i=x.length-1;i>=0;i--)for(let j=y.length-1;j>=0;j--)
      dp[i*stride+j]=x[i]===y[j]?1+dp[(i+1)*stride+j+1]:Math.max(dp[(i+1)*stride+j],dp[i*stride+j+1]);
    let i=0,j=0;const rows=[];
    const visible=s=>s.replace(/\r\n$/," ␍").replace(/\n$/,"")+(!s.endsWith("\n")?" [no newline at EOF]":"");
    while(i<x.length||j<y.length){
      if(i<x.length&&j<y.length&&x[i]===y[j]){rows.push(diffRow("same",i+1,j+1,visible(x[i])));i++;j++;}
      else if(i<x.length&&(j===y.length||dp[(i+1)*stride+j]>=dp[i*stride+j+1])){rows.push(diffRow("del",i+1,null,visible(x[i])));i++;}
      else{rows.push(diffRow("add",null,j+1,visible(y[j])));j++;}
    }
    return rows;
  }
  // Pair adjacent deletions/additions without changing either source line number.
  // Context and hunk boundaries always flush the current change block.
  let studioDiffLayout="unified";
  function splitDiffRows(rows){
    const paired=[];let before=[],after=[];
    const flush=()=>{
      for(let i=0;i<Math.max(before.length,after.length);i++)
        paired.push({left:before[i]??null,right:after[i]??null,changed:true});
      before=[];after=[];
    };
    for(const r of rows){
      if(r.kind==="del")before.push(r);
      else if(r.kind==="add")after.push(r);
      else{flush();paired.push(r.kind==="meta"?{meta:r}:{left:r,right:r,changed:false});}
    }
    flush();return paired;
  }
  function studioDiffRows(rows,{truncated=false,review=null}={}){
    const wrap=box("studio-diff-output");
    if(!rows.length){wrap.append(empty("No text changes in this preview."));return wrap;}
    const shown=rows.slice(0,1800);
    const summary=box("studio-diff-summary",el("span",truncated||shown.length<rows.length?"Excerpt":"Text diff","muted"),el("span","+"+shown.filter(r=>r.kind==="add").length,"diff-add-count"),el("span","−"+shown.filter(r=>r.kind==="del").length,"diff-del-count"));
    summary.setAttribute("aria-label","Visible diff line counts");
    const toolbar=box("studio-diff-toolbar");
    const layouts=box("studio-diff-layout");layouts.setAttribute("role","group");layouts.setAttribute("aria-label","Diff layout");
    for(const [layout,label] of [["unified","Unified"],["split","Split"]]){
      const b=btn(label,()=>{studioDiffLayout=layout;paintWorkbench(true);},"ghost");
      b.setAttribute("aria-pressed",String(studioDiffLayout===layout));layouts.append(b);
    }
    const split=studioDiffLayout==="split";
    const code=box("studio-diff-code"+(split?" studio-diff-split":""));code.setAttribute("aria-label","Read-only line diff");code.tabIndex=0;
    const commentable=review?.canSend&&!truncated&&rows.length<=1800;
    const comments=(review?.instructions||[]).flatMap(m=>{
      if(!m.text?.startsWith("Diff review "))return [];
      try{
        const end=m.text.indexOf("\n"),anchor=JSON.parse(m.text.slice(12,end));
        return anchor.file===review.file&&anchor.version===review.version?[{anchor,message:m}]:[];
      }catch{return [];}
    });
    function gutterFor(side,line){
      const gutter=box("diff-comment-gutter");
      if(commentable&&line!==null){
        const label="Comment on "+side+" line "+line;
        const b=btn("+",()=>openForm({kind:"mailbox_review",taskId:review.task.id,owner:review.task.owner,file:review.file,side,line,version:review.version,expectedHead:review.head,workingTree:review.workingTree,requestKey:"diff-review-"+Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,"0")).join(""),summary:"To "+studioAgentLabel(review.task.owner)+" · "+review.file+" · "+side+" line "+line+". Queues an instruction; does not wake the chat."}),"diff-comment-button");
        b.title=label;b.setAttribute("aria-label",label);gutter.append(b);
      }
      return gutter;
    }
    function notesFor(side,line){
      if(line===null)return [];
      return comments.filter(c=>c.anchor.side===side&&c.anchor.line===line).map(({message:m})=>{
        const body=m.text.slice(m.text.indexOf("\n")+1).split("\nInspected line: ")[0];
        return box("diff-review-note",el("strong",m.sender+" → "+m.recipient),el("span",m.status==="acknowledged"?"Acknowledged":m.status==="closed"?"Closed":"Queued","muted"),el("p",body));
      });
    }
    const changes=[];let inChange=false;
    function appendChange(node,changed){
      if(changed&&!inChange){node.classList.add("diff-change-start");changes.push(node);}
      inChange=changed;code.append(node);
    }
    function splitCell(r,side){
      if(!r)return box("diff-split-cell diff-placeholder");
      const line=side==="original"?r.oldNo:r.newNo;
      const content=box("studio-diff-line diff-"+r.kind,gutterFor(side,line),el("span",line??"","diff-number"),el("span",r.kind==="add"?"+":r.kind==="del"?"−":"","diff-sign"),el("code",r.text));
      return box("diff-split-cell",content,...notesFor(side,line));
    }
    if(split){
      code.append(box("diff-split-header",el("span","Original"),el("span","Proposed")));
      for(const pair of splitDiffRows(shown)){
        if(pair.meta){appendChange(box("diff-split-meta diff-meta",el("code",pair.meta.text)),false);continue;}
        appendChange(box("diff-split-row",splitCell(pair.left,"original"),splitCell(pair.right,"proposed")),pair.changed);
      }
    }else{
      for(const r of shown){
        const side=r.newNo!==null?"proposed":"original",line=r.newNo??r.oldNo;
        appendChange(box("studio-diff-line diff-"+r.kind,gutterFor(side,line),el("span",r.oldNo??"","diff-number"),el("span",r.newNo??"","diff-number"),el("span",r.kind==="add"?"+":r.kind==="del"?"−":"","diff-sign"),el("code",r.text)),r.kind==="add"||r.kind==="del");
        if(r.oldNo!==null)code.append(...notesFor("original",r.oldNo));
        if(r.newNo!==null)code.append(...notesFor("proposed",r.newNo));
      }
    }
    let current=-1;
    const position=el("span",changes.length?changes.length+(changes.length===1?" change":" changes"):"0 changes","muted");
    position.setAttribute("aria-live","polite");
    function navigate(step){
      if(!changes.length)return;
      changes[current]?.classList.remove("diff-current-change");
      current=current<0?(step>0?0:changes.length-1):(current+step+changes.length)%changes.length;
      const target=changes[current];target.classList.add("diff-current-change");
      const header=code.querySelector(".diff-split-header");
      code.scrollTop+=target.getBoundingClientRect().top-code.getBoundingClientRect().top-(header?.offsetHeight??0)-2;
      position.textContent=(current+1)+" / "+changes.length;
    }
    const prev=btn("↑",()=>navigate(-1),"ghost"),next=btn("↓",()=>navigate(1),"ghost");
    for(const [button,label] of [[prev,"Previous change"],[next,"Next change"]]){
      button.setAttribute("aria-label",label);button.title=label;button.disabled=!changes.length;
    }
    code.addEventListener("keydown",event=>{
      if(event.key==="F7"){event.preventDefault();navigate(event.shiftKey?-1:1);}
    });
    const navigation=box("studio-diff-navigation",position,prev,next);navigation.setAttribute("role","group");navigation.setAttribute("aria-label","Change navigation");
    toolbar.append(summary,layouts,navigation);wrap.append(toolbar);
    wrap.append(code);
    if(truncated||rows.length>1800)wrap.append(muted("Preview truncated. Counts describe visible lines only."));
    return wrap;
  }
  async function loadStudioDiff(t,file=null,workingTree=studioDiffMode??(t.workspace_kind!=="files"&&t.state==="claimed"),retain=false){
    if(!wbAllowed(t.id)||selected!==t.id||studioDiffBusy||closed)return;
    const token={},teamId=data.team.id,epoch=wbEpoch,id=t.id;
    const valid=()=>!closed&&studioDiffRequest===token&&data?.team?.id===teamId&&wbEpoch===epoch&&selected===id&&wbAllowed(id)&&wbTask(id)?.workspace===t.workspace&&wbTask(id)?.owner===t.owner;
    const previousFile=retain?filePreview?.file:null;
    studioDiffRequest=token;studioDiffBusy=true;studioDiffError="";studioDiffMode=workingTree;filePreview=null;
    if(!file)gitInfo=null;
    paintWorkbench(true);
    try{
      if(!file){
        const answer=await call("team.inspect",{teamId,taskId:id,gitEvidence:true,...(workingTree?{workingTree:true}:{})});
        if(!valid())return;
        if(answer?.id!==id||(!answer.files&&!answer.git))throw new Error("No inspectable changes in this workspace");
        if(answer.git&&!!answer.git.workingTree!==workingTree)throw new Error("Unexpected comparison mode");
        gitInfo=answer;
        const paths=answer.git?.changedPaths??answer.files?.changes.map(c=>c.file)??[];
        if(previousFile&&paths.includes(previousFile))file=previousFile;
      }
      if(file){
        const plan=gitInfo;
        if(!plan||plan.id!==id)throw new Error("Change list changed");
        const answer=await call("team.inspect",{teamId,taskId:id,file,...(plan.git?{gitEvidence:true,expectedHead:plan.git.head,...(workingTree?{workingTree:true}:{})}:{})});
        if(!valid())return;
        if(answer?.id!==id||plan!==gitInfo)throw new Error("Change list changed");
        if(plan.git){
          if(answer.gitFile?.file!==file||answer.gitFile.head!==plan.git.head||!!answer.gitFile.workingTree!==workingTree)throw new Error("File comparison changed");
          filePreview={file,gitFile:answer.gitFile,reviewVersion:answer.reviewVersion};
        }else{
          const entry=plan.files.changes.find(c=>c.file===file);
          if(answer.preview?.file!==file||!entry||JSON.stringify(answer.preview.before)!==JSON.stringify(entry.before)||JSON.stringify(answer.preview.after)!==JSON.stringify(entry.after))throw new Error("File changed; refresh the list");
          filePreview={...answer.preview,reviewVersion:answer.reviewVersion};
        }
      }
      studioDiffAt=Date.now();
    }catch(error){if(valid()){studioDiffError=error.message;studioLiveAuto=false;filePreview=null;if(!file)gitInfo=null;}}
    finally{if(studioDiffRequest===token){studioDiffBusy=false;studioDiffRequest=null;if(workbench?.root.isConnected)paintWorkbench(true);}}
  }
  function studioFileView(t,d,secondary){
    const root=box("wb-reading studio-files");
    if(secondary){root.append(btn("Open as active",()=>wbOpen(t.id)));return root;}
    if(t.mode==="readonly"||!t.workspace||t.managed?.status==="cleaned"){root.append(empty("No isolated editable workspace to inspect."));return root;}
    const info=gitInfo?.id===t.id?gitInfo:null;
    const isGit=t.workspace_kind!=="files"&&!info?.files;
    const live=isGit&&(info?.git?!!info.git.workingTree:studioDiffMode??(t.state==="claimed"));
    const refresh=btn(info?"Refresh changes":"Load changes",()=>loadStudioDiff(t,null,live,true),"ghost");refresh.disabled=studioDiffBusy;
    root.append(box("studio-changes-header",group(el("h3",isGit?(live?"Live changes":"Committed changes"):"Snapshot changes"),muted("Read-only comparison")),refresh));
    if(isGit){
      const modes=box("studio-change-modes");modes.setAttribute("role","group");modes.setAttribute("aria-label","Comparison source");
      const controls=box("studio-change-controls",modes);
      for(const [mode,label] of [[true,"Working tree"],[false,"Commits"]]){
        const b=btn(label,()=>{studioLiveAuto=false;void loadStudioDiff(t,null,mode,true);},"ghost");
        b.setAttribute("aria-pressed",String(live===mode));b.disabled=studioDiffBusy;modes.append(b);
      }
      if(live&&t.state==="claimed"){
        const b=btn(studioLiveAuto?"Auto refresh on":"Auto refresh off",()=>{studioLiveAuto=!studioLiveAuto;paintWorkbench(true);if(studioLiveAuto&&!form)void loadStudioDiff(t,null,true,true);},"ghost");
        b.classList.add("studio-auto-refresh");b.setAttribute("aria-label","Auto refresh changes");b.setAttribute("aria-pressed",String(studioLiveAuto));b.disabled=studioDiffBusy;controls.append(b);
      }
      root.append(controls);
    }
    if(studioDiffBusy){const status=muted("Inspecting workspace…");status.setAttribute("role","status");root.append(status);}
    if(studioDiffError)root.append(el("p",studioDiffError,"amber"));
    if(!info)return root;
    const list=box("studio-change-list"),entries=info.files?info.files.changes:info.git.entries??info.git.changedPaths.map(file=>({file,kind:info.git.untrackedPaths?.includes(file)?"added":null}));
    const total=info.files?.totalChanges??info.git?.totalPaths??entries.length;
    const context=box("studio-change-context");
    if(info.git){
      context.append(muted(info.git.workingTree?"Includes uncommitted changes":"Committed HEAD "+info.git.head.slice(0,12)));
      if(studioDiffAt)context.append(muted("Last inspected "+time(studioDiffAt)+(studioLiveAuto?" · auto refresh ~10s while visible":"")));
      root.append(context);
      if(!info.git.workingTree&&info.git.dirty)root.append(el("p","Uncommitted changes exist and are not included.","amber"));
    }
    if(info.files?.conflicts?.length)root.append(el("p","Original changed: "+info.files.conflicts.join(", "),"amber"));
    if(info.files?.truncated||info.git?.pathsTruncated)root.append(muted("File list truncated at 200 entries."));
    for(const entry of entries){
      const parts=entry.file.split("/"),name=parts.pop(),parent=parts.join("/");
      const b=btn("",()=>loadStudioDiff(t,entry.file,!!info.git?.workingTree),"studio-change-row");
      b.append(glyph("file"),box("studio-change-name",el("strong",name),...(parent?[el("span",parent,"muted")]:[])),el("span",entry.kind==="added"?"A":entry.kind==="deleted"?"D":entry.kind==="modified"?"M":entry.kind==="conflict"?"!":"", "diff-file-status "+(entry.kind||"")));
      b.setAttribute("aria-label","View diff for "+entry.file);b.setAttribute("aria-pressed",String(filePreview?.file===entry.file));b.title=entry.file;b.disabled=studioDiffBusy;
      list.append(b);
    }
    if(!entries.length)list.append(empty("No changes detected."));
    const browser=box("studio-change-browser",box("studio-change-browser-head",el("h3","Files changed"),el("span",total,"muted")),list);browser.setAttribute("role","region");browser.setAttribute("aria-label","Changed files");
    const pane=box("studio-diff-pane");pane.setAttribute("role","region");pane.setAttribute("aria-label","File comparison");
    root.append(box("studio-change-workspace",browser,pane));
    if(filePreview&&entries.some(e=>e.file===filePreview.file)){
      pane.append(box("studio-diff-file-heading",glyph("file"),el("h3",filePreview.file,"studio-diff-path")));
      const review={task:t,file:filePreview.file,version:filePreview.reviewVersion,head:filePreview.gitFile?.head,workingTree:filePreview.gitFile?.workingTree,instructions:d.instructions||[],canSend:data.team.role==="leader"&&t.state==="claimed"&&!!t.owner&&!!filePreview.reviewVersion&&!studioDiffBusy};
      if(data.team.role==="leader"&&t.state!=="claimed")pane.append(muted("Line instructions require an active assigned task."));
      if(filePreview.gitFile)pane.append(studioDiffRows(gitRows(filePreview.gitFile.diff),{truncated:filePreview.gitFile.truncated,review}));
      else{
        const rows=snapshotRows(filePreview);
        if(rows)pane.append(studioDiffRows(rows,{review}));
        else{
          pane.append(muted("Complete text diff unavailable (large, binary, truncated or changed original). Showing available excerpts only."));
          for(const [label,part] of [["Original",filePreview.original],["Proposed",filePreview.proposed]])pane.append(el("h3",label),el("pre",part.text??part.unavailable??(part.binary?"Binary file":"Not present"),"scrolltext"));
        }
      }
    }else if(entries.length){pane.append(box("studio-diff-empty",el("strong",studioDiffBusy?"Loading comparison…":"Select a file"),muted(studioDiffBusy?"":"Choose a changed file to review its diff.")));}
    if(info.files)root.append(btn("Review integration",()=>{wbInspector=true;wbSide="changes";paintWorkbench(true);},"ghost"));
    return root;
  }
  function wbReading(t,d,view,secondary=false){
    const reading=box("wb-reading");
    if(t.workspaceAuthorized===false){reading.append(empty("Workspace access revoked."));return reading;}
    if(view==="notes")return wbNotes(t);
    if(!d||d.id!==t.id){reading.append(empty(secondary&&wbSecondary?.error?wbSecondary.error:"Loading task details…"));if(secondary&&wbSecondary?.error)reading.append(btn("Retry comparison",()=>{wbSecondary=null;paintWorkbench(true);}));return reading;}
    if(view==="session")return wbSession(t,d,secondary);
    if(view==="mailbox")return wbMailbox(t,d,secondary);
    const report=box("wb-report");
    if(d.result)report.append(markdown(d.result,{legacy:true}));else report.append(empty("No result yet."));
    if(view==="result"){if(studioMode)reading.append(studioSection("Submitted result"));reading.append(report);if(d.review)reading.append(box("wb-review",el("h3","Review note"),markdown(d.review)));if(t.state==="submitted"&&data.team.role==="leader")reading.append(wbReviewActions(t,d,secondary));return reading;}
    if(view==="files"&&studioMode)return studioFileView(t,d,secondary);
    if(view==="files"){
      reading.append(el("h3","Files"),muted("View file changes for this task, if available."));
      if(secondary)reading.append(btn("Open as active",()=>wbOpen(t.id)));
      else reading.append(btn("Inspect changes",()=>{wbInspector=true;wbSide="changes";paintWorkbench(true);if(matchMedia("(max-width:760px)").matches)workbench.rail.scrollIntoView({block:"start"});}));
      return reading;
    }
    reading.append(box("wb-brief",el("h3","Task brief"),markdown(d.brief)));
    if(t.blocker)reading.append(box("wb-attention",el("strong","Needs clarification"),el("p",t.blocker)));

    const taskEvents=events.filter(e=>e.body?.taskId===t.id).slice(-40);
    const disclosure=el("details",null,"wb-events");disclosure.append(el("summary",taskEvents.length+" task events"),muted("Recorded tool activity, not the agent’s chat."));
    for(const e of taskEvents)disclosure.append(wbEvent(e));
    if(!taskEvents.length)disclosure.append(empty("No recent task events."));
    disclosure.open=wbViews.get(t.id+":events")!==false;disclosure.addEventListener("toggle",()=>wbViews.set(t.id+":events",disclosure.open));
    reading.append(disclosure);
    return reading;
  }
  function wbNotes(t){
    const reading=box("wb-reading");
    const messages=events.filter(e=>["message","memory"].includes(e.kind)).slice(-40);
    const shared=box("wb-notes",...(studioMode?[studioSection("Team notes")]:[]),muted("Team-wide notes. Posting does not start an agent."));
    for(const e of messages)shared.append(box("wb-note",row(el("strong",e.name),muted(time(e.created))),markdown(e.body?.text||e.body?.note||"")));
    if(!messages.length)shared.append(empty("No recent team messages."));
    reading.append(shared);
    return reading;
  }
  function wbSecondaryLoad(t){
    if(!t||!wbAllowed(t.id)||!data?.team||!(ready||legacy))return;
    const teamId=data.team.id,epoch=wbEpoch,id=t.id;
    const key=JSON.stringify([id,t.state,t.progress,t.lastActivity,t.blocker,t.workspaceAuthorized]);
    if(wbSecondary?.key===key||wbSecondaryRequest?.key===key)return;
    const token={key,id};wbSecondaryRequest=token;wbSecondary=null;
    call("team.inspect",{teamId,taskId:id}).then(d=>{
      if(wbSecondaryRequest!==token||wbEpoch!==epoch||data?.team?.id!==teamId||wbSecond!==id||!wbAllowed(id))return;
      wbSecondary=d?.id===id?{key,id,detail:d}:{key,id,error:"Task detail was unavailable."};
    }).catch(e=>{if(wbSecondaryRequest===token&&wbEpoch===epoch&&data?.team?.id===teamId&&wbSecond===id&&wbAllowed(id))wbSecondary={key,id,error:"Cannot load comparison: "+e.message};}).finally(()=>{
      if(wbSecondaryRequest===token){wbSecondaryRequest=null;if(tab==="workbench"&&workbench?.root.isConnected)paintWorkbench();}
    });
  }
  function wbCell(secondary=false){
    const root=box("wb-cell"),head=box("wb-cell-head"),tabs=box("wb-cell-tabs"),body=box("wb-cell-body");
    if(studioMode){tabs.setAttribute("role","group");tabs.setAttribute("aria-label",secondary?"Comparison task views":"Task views");}
    const composer=box("wb-composer"),input=el("textarea");input.rows=2;input.maxLength=7600;input.placeholder="Add a team note…";input.setAttribute("aria-label",secondary?"Comparison team note":"Team note");
    const send=btn("Post note",async()=>{
      const id=cell.id,teamId=data?.team?.id,epoch=wbEpoch,draft=input.value,task=wbTask(id);
      if(!task||!wbAllowed(id)||!draft.trim()||writing||cell.sending||!(ready||legacy))return;
      cell.sending=true;send.disabled=true;
      try{
        const receipt=await call("team.messages",{teamId,text:"["+task.title+"] "+draft.trim()});
        if(receipt?.published!==true)throw new Error("Missing publication acknowledgement");
        if(wbEpoch!==epoch||data?.team?.id!==teamId||!wbAllowed(id))return;
        if(wbDrafts.get(id)===draft)wbDrafts.delete(id);
        if(cell.id===id&&input.value===draft)input.value="";
        notice();void refresh(true);
      }catch(e){if(wbEpoch===epoch&&data?.team?.id===teamId)notice("Note not confirmed: "+e.message);}
      finally{cell.sending=false;if(workbench?.root.isConnected)paintWorkbench();}
    },"primary");
    const cell={root,head,tabs,body,composer,input,send,id:null,key:null,sending:false};
    input.addEventListener("input",()=>{if(cell.id)wbDrafts.set(cell.id,input.value);send.disabled=!input.value.trim()||cell.sending||writing||!wbAllowed(cell.id);});
    input.addEventListener("keydown",e=>{if(e.key==="Enter"&&(e.metaKey||e.ctrlKey)){e.preventDefault();send.click();}});
    composer.append(input,box("wb-composer-actions",muted("Shared with the team. Does not restart agents."),send));
    root.append(head,tabs,body,composer);return cell;
  }
  function wbPaintCell(cell,t,d,secondary=false){
    if(!t){if(cell.id&&cell.scrollKey)wbScroll.set(cell.scrollKey,cell.body.scrollTop);cell.id=null;cell.key=null;cell.headKey=null;cell.tabKey=null;cell.input.value="";cell.head.replaceChildren();cell.tabs.replaceChildren();cell.body.replaceChildren(empty("Select a task."));show(cell.composer,false);return;}
    const id=t.id,view=wbViews.get(id)||(studioMode||data.setup?.mission?"session":["submitted","accepted"].includes(t.state)?"result":"activity"),scrollKey=id+":"+view+(secondary?":comparison":"");
    if(cell.scrollKey!==scrollKey&&cell.scrollKey)wbScroll.set(cell.scrollKey,cell.body.scrollTop);
    if(cell.id!==id){cell.id=id;cell.input.value=wbDrafts.get(id)||"";cell.key=null;}
    const headKey=JSON.stringify([id,t.title,t.owner,t.assignee,t.mode,compactState(t),t.chatLink,t.workspaceAuthorized,data.team.role]);
    if(cell.headKey!==headKey){cell.headKey=headKey;cell.head.replaceChildren(group(el("h2",t.title),muted([t.owner&&t.owner!==t.title&&!t.owner.startsWith(t.title+" ")?(studioMode?studioAgentLabel(t.owner):t.owner):t.assignee&&t.assignee!==t.title&&!t.assignee.startsWith(t.title+" ")?(studioMode?studioAgentLabel(t.assignee):t.assignee):null,t.mode==="readonly"?"Read-only task":"Isolated workspace"].filter(Boolean).join(" · "))),box("studio-head-actions",el("span",compactState(t)[0],"status "+compactState(t)[1]),wbChatActions(t)));}
    if(cell.tabKey!==id+":"+view){const restoreFocus=studioMode&&cell.tabs.contains(document.activeElement);cell.tabKey=id+":"+view;cell.tabs.replaceChildren(...[["session","Session"],["mailbox","Instructions"],["result","Result"],["activity","Activity"],["files",studioMode?"Changes":"Files"],["notes","Notes"]].map(([key,label])=>{const b=btn(label,()=>wbView(id,key),"ghost");b.setAttribute("aria-pressed",String(key===view));return b;}));if(restoreFocus)cell.tabs.querySelector("[aria-pressed=true]")?.focus({preventScroll:true});}
    const relevant=events.filter(e=>e.body?.taskId===id||["message","memory"].includes(e.kind)).map(e=>e.seq);
    const key=JSON.stringify([id,view,d,t.state,t.blocker,t.workspaceAuthorized,t.managed?.integrated,t.operation,t.chatLink,data.team.role,threadTaskId,nativeMessage,view==="files"?[gitInfo,filePreview,studioDiffBusy,studioDiffError,studioDiffMode,studioLiveAuto,studioDiffAt,studioDiffLayout,t.owner,t.workspace_kind]:null,relevant,secondary?wbSecondary?.error:null]);
    if(cell.key!==key){const same=cell.scrollKey===scrollKey;const top=same?cell.body.scrollTop:(wbScroll.get(scrollKey)||0);cell.body.replaceChildren(wbReading(t,d,view,secondary));cell.body.scrollTop=top;cell.key=key;cell.scrollKey=scrollKey;}
    if(!wbAllowed(id))cell.input.value="";
    show(cell.composer,wbAllowed(id)&&view==="notes");cell.input.disabled=!wbAllowed(id);cell.send.disabled=!cell.input.value.trim()||cell.sending||writing||!(ready||legacy)||!wbAllowed(id);
  }
  function uiFirstWorkspace(){workbench?.list.querySelector("button")?.click();}
  async function switchStudioMission(teamId){
    if(studioSwitching||writing||busy||launching||teamId===data?.team?.id)return;
    const candidate=studioCatalog.find(t=>t.id===teamId&&t.role);
    if(!candidate)return;
    studioSwitching=true;writing=true;clearTimeout(timer);
    try{
      const snapshot=await call("team.dashboard",{teamId});
      if(!snapshot?.team||snapshot.team.id!==teamId)throw new Error("Mission could not be opened.");
      tab="workbench";ingest({...snapshot,studioHome:true,studioCatalog},true);notice();
    }catch(error){notice(error.message);}
    finally{studioSwitching=false;writing=false;connection();schedule();}
  }
  function studioAgentLabel(name){return String(name||"").replace(/\s*·\s*[a-f0-9]{6,12}$/i,"");}
  function studioMissionLabel(mission){const name=mission.name||"",project=mission.projectName||"";return project&&name.toLowerCase().startsWith(project.toLowerCase()+" — ")?name.slice(project.length+3):name;}
  function studioMissionTree(){
    const tree=box("studio-mission-tree");
    const groups=new Map();
    const available=studioCatalog.filter(t=>t.role);
    if(!available.some(t=>t.id===data.team.id))available.push({...data.team,projectName:"Current project"});
    for(const entry of available){
      if(!groups.has(entry.projectRef))groups.set(entry.projectRef,[]);
      groups.get(entry.projectRef).push(entry);
    }
    for(const entries of groups.values()){
      const section=box("studio-project-group");
      section.append(row(glyph("folder"),el("strong",entries[0].projectName||"Project")));
      for(const mission of entries){
        const active=mission.id===data.team.id;
        const b=btn(studioMissionLabel(mission),()=>switchStudioMission(mission.id),"studio-mission-row");b.title=mission.name;
        b.setAttribute("aria-current",active?"true":"false");b.disabled=active;
        section.append(b);
      }
      tree.append(section);
    }
    return tree;
  }
  function makeWorkbench(){
    const root=box("wb-layout"),shelf=box("wb-shelf"),search=el("input"),list=box("wb-list"),center=box("wb-center"),tabbar=box("wb-tabbar"),editors=box("wb-editors"),rail=box("wb-rail");
    search.type="search";search.placeholder="Find a task";search.setAttribute("aria-label","Find a task");search.value=wbQuery;search.addEventListener("input",()=>{wbQuery=search.value;paintWorkbench();});search.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();uiFirstWorkspace();}});
    if(studioMode){
      root.classList.add("studio-workspace");
      shelf.setAttribute("role","region");shelf.setAttribute("aria-label","Projects, missions and agents");
      search.placeholder="Find an agent or task";
      shelf.append(box("wb-shelf-heading",el("h3","Projects")),
        studioMissionTree(),box("studio-agent-heading",el("h3","Agents")),
        box("search-wrap",glyph("search"),search),list);
    }else shelf.append(box("wb-shelf-heading",el("h3","Tasks"),btn("List view",()=>go("overview"),"ghost")),box("studio-project",muted("CURRENT MISSION"),el("strong",data.team.name)),box("search-wrap",glyph("search"),search),list);
    const split=btn("Split view",()=>{wbSplit=!wbSplit;paintWorkbench(true);},"ghost"),inspect=btn("Details",()=>{wbInspector=!wbInspector;paintWorkbench(true);},"ghost");
    split.title="Compare two task workspaces";inspect.title="Open task details and review";
    const sidebarToggle=btn("Projects",()=>{
      const open=root.dataset.sidebar==="open"||(root.dataset.sidebar==="auto"&&matchMedia("(min-width:520px)").matches);
      studioSidebarOpen=!open;root.dataset.sidebar=studioSidebarOpen?"open":"closed";sidebarToggle.setAttribute("aria-expanded",String(studioSidebarOpen));
    },"ghost studio-sidebar-toggle");
    sidebarToggle.prepend(glyph("list"));sidebarToggle.setAttribute("aria-label","Toggle projects and agents");
    if(studioMode){root.dataset.sidebar=studioSidebarOpen===null?"auto":studioSidebarOpen?"open":"closed";sidebarToggle.setAttribute("aria-expanded",String(studioSidebarOpen??matchMedia("(min-width:520px)").matches));}
    const actions=box("wb-toolbar",studioMode?sidebarToggle:box("grow"),...(studioMode?[box("grow")]:[]),split,inspect);
    if(data.team.role==="leader")actions.append(btn("Launch agents",()=>go("invites"),"primary"));
    const first=wbCell(),second=wbCell(true),secondSelect=el("select");secondSelect.setAttribute("aria-label","Comparison workspace");secondSelect.addEventListener("change",()=>{wbSecond=secondSelect.value||null;wbSecondary=null;wbSecondaryRequest=null;paintWorkbench(true);});
    const secondWrap=box("wb-comparison",secondSelect,second.root);editors.append(first.root,secondWrap);center.append(actions,tabbar,editors);
    rail.setAttribute("aria-label","Workbench inspector");root.append(shelf,center,rail);
    workbench={root,shelf,search,list,center,tabbar,editors,rail,first,second,secondSelect,secondWrap,split,inspect,rows:new Map(),tabKey:null,railKey:null};
    return root;
  }
  function paintWorkbench(force=false){
    const ui=workbench;if(!ui||!data?.team||!ui.root.isConnected)return;
    const tasks=data.tasks,ids=new Set(tasks.map(t=>t.id));wbTabs=wbTabs.filter(id=>ids.has(id));
    for(const id of [...wbDrafts.keys()])if(!wbAllowed(id))wbDrafts.delete(id);
    if(wbSecond&&!wbAllowed(wbSecond)){wbSecondary=null;wbSecondaryRequest=null;if(ui.second.id===wbSecond){ui.second.input.value="";ui.second.body.replaceChildren(empty("Workspace access revoked."));ui.second.key=null;}}
    for(const id of [...ui.rows.keys()])if(!ids.has(id)){ui.rows.get(id).remove();ui.rows.delete(id);}
    if(!selected&&wbTabs.length){selected=wbTabs.at(-1);detail=null;queueMicrotask(()=>refresh(true));}
    if(selected&&!ids.has(selected)){selected=null;detail=null;gitInfo=null;filePreview=null;form=null;}
    if(!selected&&!wbTabs.length&&!ui.initialized&&tasks.length){selected=tasks[0].id;wbTabs=[selected];queueMicrotask(()=>refresh(true));}
    ui.initialized=true;
    if(selected&&!wbTabs.includes(selected))wbTabs.push(selected);
    if(selected&&!wbAllowed(selected)){detail=null;gitInfo=null;filePreview=null;form=null;}
    const q=wbQuery.trim().toLocaleLowerCase(),visible=tasks.filter(t=>[t.title,t.owner,t.assignee,t.agentProfile?.name].filter(Boolean).join(" ").toLocaleLowerCase().includes(q));
    for(const t of visible){
      let b=ui.rows.get(t.id);if(!b){b=btn("",()=>wbOpen(t.id),"wb-row");b.append(el("span","","status"),group(el("span","","wb-row-title"),el("span","","wb-row-state")));ui.rows.set(t.id,b);}
      const worker=t.owner||t.assignee||t.launch?.workerName;
      textOf(b.lastChild.firstChild,t.title);const [label,color]=compactState(t);textOf(b.lastChild.lastChild,label);b.title=t.title;b.firstChild.className="status "+color;b.setAttribute("aria-label",t.title+" · "+label);b.setAttribute("aria-pressed",String(t.id===selected));
    }
    if(studioMode){
      const buckets=new Map();
      for(const task of visible){
        const owner=task.owner||task.assignee||task.launch?.workerName||null;
        const key=owner?"agent:"+owner:"unassigned";
        if(!buckets.has(key))buckets.set(key,{owner,tasks:[]});
        buckets.get(key).tasks.push(task);
      }
      const signature=JSON.stringify([...buckets].map(([key,b])=>[key,b.tasks.map(t=>t.id)]));
      if(ui.groupSignature!==signature){
        ui.groupSignature=signature;
        const sections=[];
        for(const [key,bucket] of buckets){
          const section=box("studio-agent-group");section.dataset.agentKey=key;
          const name=el("span",bucket.owner?studioAgentLabel(bucket.owner):"Unassigned","studio-agent-name");
          if(bucket.owner)name.title=studioAgentLabel(bucket.owner);
          section.append(box("studio-agent-label",glyph(bucket.owner?"bot":"list"),name,el("span",bucket.tasks.length,"muted")));
          const children=box("studio-agent-tasks");children.append(...bucket.tasks.map(t=>ui.rows.get(t.id)));section.append(children);sections.push(section);
        }
        ui.list.replaceChildren(...(sections.length?sections:[empty(q?"No matching agents or tasks.":"No tasks yet.")]));
      }
    }else reconcileChildren(ui.list,visible.map(t=>ui.rows.get(t.id)));
    const tabKey=JSON.stringify(wbTabs.map(id=>[id,wbTask(id)?.title,compactState(wbTask(id)),id===selected]));
    if(ui.tabKey!==tabKey){ui.tabKey=tabKey;ui.tabbar.replaceChildren(...wbTabs.map(id=>{const t=wbTask(id),open=btn(t.title,()=>wbOpen(id),"ghost"),close=btn("×",()=>wbClose(id),"ghost");open.setAttribute("aria-pressed",String(id===selected));close.setAttribute("aria-label","Close "+t.title);return box("wb-tab",open,close);}));}
    ui.split.setAttribute("aria-pressed",String(wbSplit));ui.inspect.setAttribute("aria-pressed",String(wbInspector));
    show(ui.secondWrap,wbSplit);show(ui.tabbar,studioMode||wbSplit);ui.editors.dataset.split=String(wbSplit);
    const t=wbTask(selected);wbPaintCell(ui.first,t,detail);
    if(wbSplit){
      const candidates=tasks.filter(x=>x.id!==selected);
      if(!candidates.some(x=>x.id===wbSecond)){wbSecond=candidates[0]?.id||null;wbSecondary=null;wbSecondaryRequest=null;}
      const optionsKey=JSON.stringify(candidates.map(x=>[x.id,x.title]));if(ui.optionsKey!==optionsKey){ui.optionsKey=optionsKey;ui.secondSelect.replaceChildren(...candidates.map(x=>{const o=el("option",x.title);o.value=x.id;return o;}));}
      ui.secondSelect.value=wbSecond||"";const other=wbTask(wbSecond);if(other&&!wbAllowed(other.id)){wbSecondary=null;wbSecondaryRequest=null;}else wbSecondaryLoad(other);
      wbPaintCell(ui.second,other,wbSecondary?.id===wbSecond?wbSecondary.detail:null,true);
    }
    show(ui.rail,wbInspector&&!!t);ui.root.dataset.inspector=String(wbInspector&&!!t);
    if(!wbInspector||!t){ui.rail.replaceChildren();ui.railKey=null;return;}
    const railKey=JSON.stringify([selected,t,detail,gitInfo,filePreview,form?.kind,wbSide,data.team.role,data.members,data.setup?.allowUiExclusions]);
    if(!force&&form?.taskId===selected&&wbAllowed(selected))return;
    if(force||ui.railKey!==railKey){
      ui.railKey=railKey;const scroll=ui.rail.scrollTop,nav=box("wb-inspect-tabs");
      for(const [key,label] of [["overview","Review & details"],["changes","Changes"]]){const b=btn(label,()=>{wbSide=key;paintWorkbench(true);},"ghost");b.setAttribute("aria-pressed",String(wbSide===key));nav.append(b);}
      ui.rail.replaceChildren(nav,inspector(wbSide));ui.rail.scrollTop=scroll;
    }
  }
  function membersView(){
    const n=panel("Members",muted("Team membership and last observed contact. This is not a model activity indicator."));
    for(const m of data.members){
      const count=data.tasks.filter(t=>t.owner===m.name&&["claimed","submitted"].includes(t.state)).length;
      n.append(item(row(group(el("h3",m.name+(m.self?" (you)":"")),muted((m.leader?"Coordinator":"Worker")+" · "+time(m.seen))),muted(count?count+" assigned":m.leader?"Coordinator":"No active task"))));
    }
    return n;
  }
  function timeline(){
    const n=panel("Activity",muted("Latest 250 observed events · not model-thinking telemetry"));
    const filters=box("actions");for(const [key,label] of [["all","All"],["messages","Messages & memory"],["work","Work events"]]){const b=btn(label,()=>{activityFilter=key;render(true);});b.setAttribute("aria-pressed",String(key===activityFilter));filters.append(b);}n.append(filters);
    if(!events.length)n.append(empty("No events observed."));
    const names={joined:"Member joined",left:"Member left",created:"Team created",task_created:"Task created",assigned:"Task assigned",claimed:"Task claimed",submitted:"Submitted",accepted:"Accepted",changes_requested:"Changes requested",blocked:"Blocker raised",blocker_resolved:"Blocker resolved",transferred:"Task transferred",criterion_report:"Evidence reported",criterion_verify:"Criterion verified",criterion_reopen:"Criterion reopened",released:"Task released",provisioning_queued:"Workspace queued",provisioning_retrying:"Snapshot retry",provisioning_failed:"Provisioning failed",provisioning_ready:"Workspace ready",future_exclusion_added:"Future exclusion approved",launch_requested:"Launch requested",launch_sent:"Host acknowledged send",launch_draft:"Host acknowledged draft",launch_uncertain:"Launch outcome uncertain",launch_joined:"Worker joined",launch_claimed:"Worker claimed exact task",launch_cancelled:"Invitation invalidated"};
    for(const e of [...events].reverse().filter(e=>activityFilter==="all"||(activityFilter==="messages")===["message","memory"].includes(e.kind))){
      const b=e.body||{},t=data.tasks.find(x=>x.id===b.taskId),title=e.kind==="operation"?(b.label||b.tool)+" · "+b.outcome:e.kind==="command_state"?"Command "+b.status:names[e.kind]||e.kind;
      n.append(box("event",el("span",time(e.created),"muted mono"),group(el("h3",e.name+" · "+title),muted([t?.title,b.to,b.text,b.note,b.message,b.relative,b.file,b.paths?.join(", "),b.commitSha?.slice(0,12),b.durationMs!=null?b.durationMs+" ms":null,b.exitCode!=null?"exit "+b.exitCode:null].filter(Boolean).join(" · ")))));
    }
    n.append(btn("Write team message",()=>openForm({kind:"message",options:["",...data.members.filter(m=>!m.self).map(m=>m.name)]})));if(form?.kind==="message")n.append(formView());return n;
  }
  function openForm(config){form=config;if(tab==="workbench"){wbInspector=true;if(!["integrate","rollback"].includes(config.kind))wbSide="overview";}render(true);}
  async function mutate(name,args){
    if(writing)throw new Error("Another action is running");
    writing=true;clearTimeout(timer);let success=false;
    try{
      const response=await call(name,{teamId:data.team.id,...args});
      if(args.action==="mailbox_review"&&(response.queued!==true||!response.instructionId))throw new Error("Comment queue receipt missing");
      if(response.id===selected&&Array.isArray(response.criteria))detail=response;
      form=null;notice();success=true;render(true);
    }catch(e){notice("Action failed: "+e.message);throw e;}
    finally{
      writing=false;
      if(success){await refresh(true);if(!form)render(true);}
      else schedule();
    }
  }
  function formView(){
    const config=form,f=el("form",null,"form");let select=null;
    if(config.summary)f.append(el("p",config.summary));
    if(config.options){const l=el("label",config.kind==="message"?"Address to (visible to team)":config.kind==="template"?"Workflow template":"Choose a worker");select=el("select");for(const value of config.options){const o=el("option",value||(config.kind==="message"?"Everyone":"Unassigned"));o.value=value;select.append(o);}l.append(select);f.append(l);}
    const label=el("label",config.kind==="mailbox_review"?"Line comment":config.kind==="mailbox_send"?"Instruction":config.kind==="link_chat"?"ChatGPT conversation URL (empty removes link)":config.kind==="blocker"?"Blocker reason":config.kind==="message"?"Team message":config.kind==="template"?"Scope and context for the workflow":config.kind==="exclude_future"?"Relative file or folder to exclude":"Evidence or decision note"),note=el("textarea");
    note.required=!["assign","integrate","rollback","link_chat"].includes(config.kind);note.maxLength=config.kind==="mailbox_review"?1000:config.kind==="mailbox_send"?2000:config.kind==="link_chat"?128:config.kind==="blocker"?1000:config.kind==="template"?6000:8000;note.value=config.draftNote??(config.kind==="exclude_future"?config.relative||"":"");note.addEventListener("input",()=>{config.draftNote=note.value;});if(select){if(config.draftChoice!==undefined)select.value=config.draftChoice;select.addEventListener("change",()=>{config.draftChoice=select.value;});}label.append(note);if(!["assign","integrate","rollback"].includes(config.kind))f.append(label);
    const submit=el("button",config.kind==="mailbox_review"?"Queue comment":config.kind==="review"&&config.accept?"Confirm acceptance":"Confirm","primary");submit.type="button";
    f.append(row(submit,btn("Cancel",()=>{form=null;render(true);})));
    const submitAction=async e=>{
      e.preventDefault();
      if(submit.disabled||writing||!f.reportValidity())return;
      submit.disabled=true;
      const args=config.taskId?{taskId:config.taskId}:{},value=note.value.trim();let name;
      switch(config.kind){
        case "mailbox_review":name="team.control";Object.assign(args,{action:"mailbox_review",memberName:config.owner,file:config.file,side:config.side,line:config.line,version:config.version,...(config.expectedHead?{expectedHead:config.expectedHead}:{}),...(config.workingTree?{workingTree:true}:{}),text:value,requestKey:config.requestKey});break;
        case "mailbox_send":name="team.control";Object.assign(args,{action:"mailbox_send",memberName:config.owner,text:value,requestKey:config.requestKey});break;
        case "link_chat":name="team.control";Object.assign(args,{action:"link_chat",memberName:config.owner,url:value||null,confirmed:true});break;
        case "message":name="team.messages";args.text=value;if(select.value)args.to=select.value;break;
        case "template":name="team.tasks";Object.assign(args,{action:"template",template:select.value,brief:value});break;
        case "review":name="team.review";Object.assign(args,{accept:config.accept,note:value});break;
        case "assign":name="team.tasks";Object.assign(args,{action:"assign",memberName:select.value||null});break;
        case "integrate":name="team.integrate";Object.assign(args,{action:"apply",digest:config.digest,confirmed:true});break;
        case "rollback":name="team.integrate";Object.assign(args,{action:"rollback",confirmed:true});break;
        case "exclude_future":name="team.control";Object.assign(args,{action:"exclude_future",relative:value,confirmed:true});break;
        case "release":name="team.tasks";Object.assign(args,{action:"release",note:value});break;
        case "transfer":name="team.control";Object.assign(args,{action:"transfer",memberName:select.value,note:value});break;
        case "blocker":name="team.control";Object.assign(args,{action:"blocker",reason:value});break;
        default:name="team.control";Object.assign(args,{action:config.kind,criterionId:config.criterionId,note:value});
      }
      try{await mutate(name,args);}catch{submit.disabled=false;}
    };
    // MCP hosts can sandbox native form submission. Explicit button handling
    // also works in an allow-scripts-only iframe and never navigates the frame.
    submit.addEventListener("click",submitAction);
    f.addEventListener("submit",submitAction);
    return f;
  }
  function inspector(section="all"){
    const t=data.tasks.find(x=>x.id===selected);if(!t)return panel("Task inspector",empty("Select a task to inspect its brief and evidence."));
    const [stateLabel,stateColor]=compactState(t);
    const n=panel(t.title,row(el("span",stateLabel,"status "+stateColor),muted(t.mode==="readonly"?"Read-only":"Isolated workspace")));
    if(t.workspaceAuthorized===false){n.append(empty("Workspace access revoked."));return n;}
    if(!detail||detail.id!==t.id){n.append(empty("Loading task details…"));return n;}
    const d=detail,leader=data.team.role==="leader",owner=data.members.find(m=>m.self)?.name===t.owner;
    const p=provisioning(t);
    if(p){
      const diagnostic=item(el("h3","Workspace setup"),muted([p.worker,p.phase,p.attempt?"Attempt "+p.attempt+"/"+(p.maxAttempts||3):null,time(p.updated)].filter(Boolean).join(" · ")));
      if(p.message)diagnostic.append(el("p",p.message,"amber"));
      for(const file of p.paths||[])diagnostic.append(el("p",file,"mono"));
      if(p.state==="failed"){
        diagnostic.append(muted("No task ownership was granted by this failure. Ask the same worker conversation to claim the exact task again."));
        const retry="Retry claiming ONLY task "+t.id+" in team "+data.team.id+" using Rootbound Teams. Do not select another task or edit the original project.";
        const area=el("textarea");area.value=retry;area.readOnly=true;area.setAttribute("aria-label","Retry invitation");
        const copy=btn("Copy retry prompt",async()=>{try{await navigator.clipboard.writeText(retry);copy.textContent="Copied";}catch{area.focus();area.select();copy.textContent="Selected · copy manually";}});
        diagnostic.append(area,copy);
        if(leader){
          if(data.setup?.allowUiExclusions)diagnostic.append(btn("Exclude from future snapshots",()=>openForm({kind:"exclude_future",taskId:t.id,relative:p.paths?.[0]||"",summary:"Only future snapshots will use this exclusion. Existing workspaces and their reviews keep their original rules. Confirm that the path is an artifact, not project content."})));
          else diagnostic.append(muted("To change exclusions, use the local Teams settings. UI changes require explicit local --allow-ui-exclusions consent."));
        }
      }
      n.append(diagnostic);
    }
    if(section==="all")n.append(item(el("h3","Task brief"),markdown(d.brief)));
    if(section!=="changes"&&d.agentProfile)n.append(item(el("h3","Agent profile"),muted(d.agentProfile.name+" · v"+d.agentProfile.version),el("p",d.agentProfile.instructions,"scrolltext")));
    const criteria=item(el("h3","Acceptance criteria"));
    if(!d.criteria?.length)criteria.append(empty("No explicit criteria."));
    for(const c of d.criteria||[]){
      const line=item(row(group(el("h3",c.title),muted(({pending:"Not reported",reported:"Reported · awaiting review",verified:"Verified"})[c.state]||c.state)),el("span",c.state==="verified"?"✓":c.state==="reported"?"●":"○","criterion-mark"+(c.state==="verified"?" verified-mark":""))));
      if(c.evidence)line.append(markdown(c.evidence));if(c.review)line.append(muted("Review: "+c.review));
      const actions=box("actions"),add=(label,kind)=>actions.append(btn(label,()=>openForm({kind,taskId:t.id,criterionId:c.id})));
      if(owner&&t.state==="claimed"&&c.state!=="verified")add("Report evidence","report");
      if(leader&&["claimed","submitted"].includes(t.state)){if(c.state==="reported")add("Verify","verify");if(c.state!=="pending")add("Reopen","reopen");}
      if(actions.childNodes.length)line.append(actions);criteria.append(line);
    }
    if(section!=="changes")n.append(criteria);
    if(section==="all"&&d.result)n.append(item(el("h3","Submission"),markdown(d.result,{legacy:true})));
    if(section!=="changes"&&d.review)n.append(item(el("h3","Review note"),markdown(d.review)));
    if(section!=="overview"&&t.workspace_kind==="files"&&t.managed?.status!=="cleaned")n.append(item(el("h3","File evidence"),muted("Managed "+(t.managed?.mode||"snapshot")+" · no Git commit required"),btn("Inspect file changes",async()=>{
      try{const id=t.id,teamId=data.team.id,result=await call("team.inspect",{teamId,taskId:id,gitEvidence:true});if(data?.team?.id===teamId&&selected===id&&data.tasks.find(x=>x.id===id)?.workspaceAuthorized!==false){gitInfo=result;render(true);}}catch(e){notice(e.message);}
    })));
    if(section!=="overview"&&gitInfo?.id===t.id&&gitInfo.files){const plan=gitInfo.files;const review=item(el("h3","File integration preview"),muted(plan.totalChanges+" changed files · "+plan.conflicts.length+" conflicts"));
      for(const change of plan.changes)review.append(row(group(btn(change.file,async()=>{
        try{const id=t.id,teamId=data.team.id,result=await call("team.inspect",{teamId,taskId:id,file:change.file});if(data?.team?.id===teamId&&selected===id&&data.tasks.find(x=>x.id===id)?.workspaceAuthorized!==false){filePreview=result.preview;render(true);}}catch(e){notice(e.message);}
      },"link mono")),el("span",change.kind,"status "+(change.kind==="deleted"?"amber":"blue"))));
      if(filePreview?.original&&filePreview?.proposed&&plan.changes.some(c=>c.file===filePreview.file)){
        const view=panel(filePreview.file);
        for(const [label,part] of [["Original",filePreview.original],["Proposed",filePreview.proposed]]){
          view.append(el("h3",label),el("pre",part.text??part.unavailable??(part.binary?"Binary file · "+part.size+" bytes":"Not present"),"scrolltext"));
          if(part.truncated)view.append(muted("Text preview truncated at 16 KB"));
        }
        view.append(btn("Close file preview",()=>{filePreview=null;render(true);}));
        review.append(view);
      }
      if(plan.conflicts.length)review.append(el("p","Original changed: "+plan.conflicts.join(", "),"amber"));
      if(plan.truncated)review.append(muted("Preview truncated; inspect remaining files in ChatGPT before integrating."));
      if(plan.baselineSkipped?.length)review.append(muted("Excluded paths at provisioning: "+plan.baselineSkipped.slice(0,12).join(", ")));
      if(plan.skipped?.length)review.append(muted("Excluded workspace paths are not integrated: "+plan.skipped.slice(0,12).join(", ")));
      if(leader&&t.state==="submitted"&&!t.managed?.integrated&&!plan.conflicts.length&&!plan.truncated&&plan.digest===d.submission_digest&&!d.criteria?.some(c=>c.state!=="verified"))review.append(btn("Integrate reviewed files",()=>openForm({kind:"integrate",taskId:t.id,digest:plan.digest,summary:plan.totalChanges+" files will be applied to the original project. Backups are retained."}),"primary"));
      n.append(review);
    }
    if(section!=="overview"&&t.branch)n.append(item(el("h3","Git evidence"),el("p",t.branch,"mono"),muted(d.commit_sha||"No submitted commit"),btn("Inspect committed changes",async()=>{
      try{const id=t.id,teamId=data.team.id,result=await call("team.inspect",{teamId,taskId:id,gitEvidence:true});if(data?.team?.id===teamId&&selected===id&&data.tasks.find(x=>x.id===id)?.workspaceAuthorized!==false){gitInfo=result;render(true);}}catch(e){notice(e.message);}
    })));
    if(section!=="overview"&&gitInfo?.id===t.id&&gitInfo.git&&!gitInfo.git.workingTree)n.append(item(muted("Observed HEAD · "+gitInfo.git.head),muted(gitInfo.git.dirty?"Uncommitted changes present":"Clean at inspection"),el("pre",gitInfo.git.stats||"No committed changes","scrolltext"),el("pre",gitInfo.git.diff||"No committed diff","scrolltext"),...(gitInfo.git.diffTruncated?[muted("Diff preview truncated; inspect full diff in ChatGPT.")]:[])));
    const controls=box("actions"),workers=data.members.filter(m=>!m.leader).map(m=>m.name);
    if(leader&&t.state==="pending")controls.append(btn("Assign",()=>openForm({kind:"assign",taskId:t.id,options:["",...workers]})));
    if(t.state==="claimed"&&(leader||owner)){
      controls.append(btn(t.blocker?"Update blocker":"Report blocker",()=>openForm({kind:"blocker",taskId:t.id})));
      if(t.blocker)controls.append(btn("Resolve blocker",()=>mutate("team.control",{action:"blocker",taskId:t.id,reason:null}).catch(()=>{})));
      controls.append(btn("Release task",()=>openForm({kind:"release",taskId:t.id})));
      const eligible=workers.filter(name=>name!==t.owner&&!data.tasks.some(x=>x.owner===name&&["claimed","submitted"].includes(x.state)));
      if(leader&&eligible.length)controls.append(btn("Transfer task",()=>openForm({kind:"transfer",taskId:t.id,options:eligible})));
    }
    if(leader&&t.state==="submitted"){
      const accept=btn("Accept",()=>openForm({kind:"review",taskId:t.id,accept:true}),"primary");accept.disabled=!canAccept(t,d);
      controls.append(accept,btn("Request changes",()=>openForm({kind:"review",taskId:t.id,accept:false})));
      if(t.workspace_kind==="files"){
        n.append(muted("Inspect and integrate the reviewed files before accepting. Backups are retained."));
        if(t.managed?.integrated)controls.append(btn("Rollback integration",()=>openForm({kind:"rollback",taskId:t.id,summary:"Restore original file versions if they still match the integrated submission."})));
      }else if(t.mode==="write")n.append(muted("Acceptance requires the submitted commit already merged. No automatic merge."));
    }
    if(section==="changes"&&!t.branch&&t.workspace_kind!=="files")n.append(empty("No file change evidence is available for this task."));
    if(section!=="changes"&&controls.childNodes.length)n.append(controls);if(form?.taskId===t.id)n.append(formView());return n;
  }
  function launchLabel(state){
    return ({dispatching:"Request prepared · delivery unconfirmed",sent:"Host acknowledged · waiting for worker",draft:"Draft requested · choose model and send",uncertain:"Delivery uncertain · reconcile before retry",joined:"Worker joined · claim not yet confirmed",claimed:"Worker claimed task",cancelled:"Invitation invalidated"})[state]||state;
  }
  function launchEligible(t){return t.state==="pending"&&!t.assignee&&!t.waitingFor?.length&&!reservationStates.has(t.launch?.state);}
  function copyPrompt(prompt,title){
    const area=el("textarea");area.value=prompt;area.readOnly=true;area.setAttribute("aria-label",title);
    const copy=btn("Copy prompt",async()=>{try{await navigator.clipboard.writeText(prompt);copy.textContent="Copied";}catch{area.focus();area.select();copy.textContent="Selected · copy manually";}});
    return box("stack",area,copy);
  }
  function manualInvite(task){
    return "Use Rootbound Teams. Join team "+data.team.id+" as "+(task.assignee||task.title.slice(0,60)+" "+task.id.slice(0,6))+". Use team.join with claimTaskId "+task.id+" to claim that exact task together. Read the brief, criteria and any agentProfile returned by the claim. If a profile names skills, check the available skills with the authorized skill tools and use only relevant installed skills. If the connector lacks claimTaskId, use team.control join_claim with teamId, taskId and memberName. Group independent searches with team.control search_batch and known file reads with codex.read_many. Publish separate notes with team.control publish_batch (notes, batchId). Submit evidence in team.submit or team.control submit_bundle. Write the result in Markdown with short headings, concrete findings, evidence and checks performed; state what was not tested. Do not invent evidence. For managed file work, do not initialize Git or commit. Execute only the assigned task; never modify the original project or integrate changes.";
  }
  function setQueue(queue){if(data?.setup)data.setup={...data.setup,launchQueue:queue};}
  function updateLaunch(taskId,launch){
    const task=data?.tasks.find(t=>t.id===taskId);if(task)task.launch=launch;
  }
  async function launchBatch(taskIds,launchMode,resume=null,mission=false){
    if(launching||writing||closed||!ready||!nativeMessage||data?.team?.role!=="leader")return;
    if(!resume&&!mission&&(!taskIds.length||taskIds.length>4||(launchMode==="draft"&&taskIds.length!==1)))return;
    const teamId=data.team.id;launching=true;writing=true;pauseLaunch=false;clearTimeout(timer);
    let queue=resume;
    launchNote="Preparing launch queue…";render(true);
    try{
      if(!queue)queue=await call("team.launch",mission?{teamId,action:"mission_batch_start",confirmed:true}:{teamId,action:"batch_start",taskIds,mode:launchMode,confirmed:true});
      if(closed||data?.team?.id!==teamId)return;
      setQueue(queue);render(true);
      while(queue.state==="ready"&&!pauseLaunch&&!closed&&data?.team?.id===teamId){
        const position=queue.nextIndex;
        const next=await call("team.launch",{teamId,action:"batch_next",batchId:queue.id,index:position,confirmed:true});
        if(closed||data?.team?.id!==teamId)break;
        queue=next.batch;setQueue(queue);
        const taskId=next.taskId,prepared=next.prepared;
        if(!prepared){launchNote="A task became unavailable and was skipped.";render(true);continue;}
        const launchId=prepared.launch.id;
        updateLaunch(taskId,prepared.launch);
        launchNote="Sending "+(position+1)+" of "+queue.items.length+"…";render(true);
        let outcome="uncertain",diagnostic=null;
        try{
          if(closed||data?.team?.id!==teamId){diagnostic="interrupted";throw new Error("Launcher context changed");}
          const result=await request("ui/message",{role:"user",content:[{type:"text",text:prepared.prompt}],_meta:{"openai/message":{target:"new",send:queue.mode==="send"}}},30000);
          if(!result||typeof result!=="object"||result.isError||result.error){diagnostic="invalid_response";throw new Error("Host did not acknowledge the request");}
          outcome=queue.mode==="send"?"sent":"draft";
        }catch(error){
          diagnostic=diagnostic||(/timed out/i.test(error.message)?"timeout":/closed/i.test(error.message)?"interrupted":"rejected");
        }
        let receipt;
        try{receipt=await call("team.launch",{teamId,action:"receipt",taskId,launchId,outcome,...(diagnostic?{diagnostic}:{})});}
        catch{launchNote="Receipt not recorded. The reservation remains; refresh and reconcile before retrying.";break;}
        if(closed||data?.team?.id!==teamId)break;
        updateLaunch(taskId,receipt);queue={...queue,items:queue.items.map((entry,i)=>i===position?{...entry,state:receipt.state}:entry),
          state:["dispatching","uncertain"].includes(receipt.state)?"reconcile":queue.nextIndex>=queue.items.length?"complete":"ready"};
        setQueue(queue);
        if(outcome==="uncertain"&&queue.state==="reconcile"){
          launchNote="Delivery uncertain. Remaining tasks were not launched. Refresh and reconcile before retrying.";render(true);break;
        }
        const acknowledged=queue.items.filter(item=>["sent","draft","joined","claimed"].includes(item.state)).length;
        launchSelection.delete(taskId);
        launchNote=acknowledged+"/"+queue.items.length+" host requests acknowledged. Waiting for actual worker claims.";render(true);
        if(queue.mode==="draft")break;
      }
      if(pauseLaunch&&queue?.state==="ready")launchNote="Queue paused. Remaining tasks are saved; resume when ready.";
    }catch(error){launchNote="Launch stopped: "+error.message+". Refresh before retrying.";}
    finally{
      launching=false;writing=false;
      if(!closed&&data?.team?.id===teamId){await refresh(true);render(true);schedule();}
    }
  }
  async function stopQueue(queue){
    if(launching||writing)return;
    const teamId=data.team.id;writing=true;
    try{const result=await call("team.launch",{teamId,action:"batch_stop",batchId:queue.id,confirmed:true});
      if(data?.team?.id===teamId){setQueue(result);stopQueueConfirm=false;launchNote="Remaining launches discarded. Existing invitations and workers were not stopped.";}
    }catch(error){notice(error.message);}
    finally{writing=false;if(data?.team?.id===teamId){await refresh(true);render(true);}}
  }
  function queueView(queue){
    const prepared=queue.items.filter(e=>e.launchId).length,claimed=queue.items.filter(e=>e.state==="claimed").length;
    const n=panel("Launch queue",box("launch-summary",group(el("strong",claimed+" / "+queue.items.length+" agents confirmed"),muted(prepared+" invitations prepared")),el("span",({ready:"Ready to resume",reconcile:"Check invitation",complete:"Requests processed",stopped:"Stopped"})[queue.state],"status "+(queue.state==="reconcile"?"amber":"muted"))));
    const entries=el("details");entries.append(el("summary","Invitation details"));entries.open=queue.state==="reconcile";
    for(const entry of queue.items){
      const title=data.tasks.find(t=>t.id===entry.taskId)?.title||"Task";
      entries.append(item(row(group(el("strong",title),muted(entry.skipped||"")),el("span",entry.state==="queued"?(queue.state==="stopped"?"Discarded":"Not sent"):entry.state==="skipped"?"Skipped":entry.state==="superseded"?"Invitation replaced":launchLabel(entry.state),"status "+(entry.state==="claimed"?"green":entry.state==="uncertain"?"amber":"muted")))));
    }
    n.append(entries);
    if(launching){
      const pause=btn(pauseLaunch?"Pausing after this request…":"Pause after current request",()=>{pauseLaunch=true;render(true);});pause.disabled=pauseLaunch;n.append(pause);
    }else if(["ready","reconcile"].includes(queue.state)){
      if(queue.state==="ready"){
        const resume=btn("Resume remaining agents",()=>launchBatch([],queue.mode,queue),"primary");resume.disabled=writing||!ready||!nativeMessage;n.append(resume);
      }else n.append(el("p","Resolve the uncertain invitation below before resuming. No automatic resend.","amber"));
      if(stopQueueConfirm)n.append(muted("Discard only the unsent portion of this queue?"),row(btn("Confirm discard",()=>stopQueue(queue)),btn("Keep queue",()=>{stopQueueConfirm=false;render(true);})));
      else n.append(btn("Discard remaining queue",()=>{stopQueueConfirm=true;render(true);}));
    }
    return n;
  }
  async function createLab(size){
    if(labBusy||writing||launching||data?.team?.role!=="leader")return;
    const teamId=data.team.id;labBusy=true;writing=true;render(true);
    try{
      const result=await call("team.launch",{teamId,action:"lab_create",size,confirmed:true});
      if(!closed&&data?.team?.id===teamId){tab="lab";ingest(result,true);}
    }catch(error){notice(error.message);}
    finally{labBusy=false;writing=false;render(true);schedule();}
  }
  function labView(){
    const n=panel("Native Launcher Lab",muted("Verify the real host, not only the local transport. No code changes, commands or workspace copies in a diagnostic team."));
    const leader=data.team.role==="leader",lab=data.setup?.lab,tasks=lab?data.tasks:[];
    const joined=tasks.filter(t=>t.launch?.joinedAt!=null||["joined","claimed"].includes(t.launch?.state));
    const claimed=tasks.filter(t=>t.launch?.claimedAt!=null||t.launch?.state==="claimed");
    const submitted=tasks.filter(t=>["submitted","accepted"].includes(t.state));
    for(const [name,value] of [
      ["MCP widget transport",ready?"Connected":legacy?"Legacy bridge":"Not established"],
      ["Session identity and project access",data.team?"Verified by team snapshot":"Unverified"],
      ["Native message capability",ready&&nativeMessage?"Advertised by host":"Not advertised"],
      ["Separate worker handshakes",lab?joined.length+"/"+lab.expected:"Not tested"],
      ["Exact native task claims",lab?claimed.length+"/"+lab.expected:"Not tested"],
      ["Diagnostic submissions",lab?submitted.length+"/"+lab.expected:"Not tested"],
    ])n.append(row(group(el("strong",name)),muted(value)));
    if(lab){
      const elapsed=claimed.map(t=>t.launch?.claimedAt!=null?t.launch.claimedAt-t.launch.created:null).filter(v=>v!=null);
      if(elapsed.length)n.append(muted("Observed launch-to-claim: "+elapsed.map(ms=>(ms/1000).toFixed(1)+" s").join(" · ")));
      n.append(muted("Distinct claims establish separate workers; they do not prove simultaneous model generation. Inspect ChatGPT activity separately."));
      n.append(btn("Open diagnostic launcher",()=>{tab="invites";render(true);},"primary"));
    }
    if(leader){
      const one=btn("Create 1-agent lab",()=>createLab(1)),four=btn("Create 4-agent lab",()=>createLab(4));
      one.disabled=four.disabled=writing||launching||labBusy;n.append(row(one,four),muted("Creates a separate read-only team on this authorized project. Launch requires a second explicit click."));
    }
    return n;
  }
  async function recoverInvite(task){
    if(writing||launching)return;
    const teamId=data.team.id;
    try{
      const response=await call("team.launch",{teamId,action:"invitation",taskId:task.id,launchId:task.launch.id});
      if(data?.team?.id!==teamId)return;
      launchRecovery={taskId:task.id,id:task.launch.id,prompt:response.prompt};render(true);
    }catch(error){notice(error.message);}
  }
  async function cancelInvitation(task){
    if(writing||launching)return;
    const teamId=data.team.id;writing=true;
    try{
      await call("team.launch",{teamId,action:"cancel",taskId:task.id,launchId:task.launch.id,confirmed:true});
      cancelSelection=null;launchRecovery=null;launchNote="Invitation invalidated. An old prompt cannot claim this task.";
    }catch(error){notice(error.message);}
    finally{writing=false;await refresh(true);render(true);}
  }
  function invites(){
    const n=panel("Launch agents",muted("Create separate ChatGPT conversations for selected tasks. Agents appear as assigned only after they join and claim a task."));
    if(data.team.role!=="leader"){n.append(empty("Only the coordinator can launch agents. Return to the original leader conversation."));return n;}
    const guidance=el("details");guidance.append(el("summary","Model selection and launch behavior"),muted("Direct launch uses the client’s available default model. Choose model in draft lets you select any available model and reasoning level before sending. Acknowledgement does not prove that the agent is running."));n.append(guidance);
    const capable=ready&&nativeMessage;
    if(!capable)n.append(el("p","This client has not advertised native messaging. Manual invitations remain available; no automatic sending will be attempted.","amber"));
    if(launchNote){const note=el("p",launchNote,"notice");note.setAttribute("role","status");n.append(note);}
    const queue=data.setup?.launchQueue;
    if(queue)n.append(queueView(queue));
    const queueOpen=queue&&["ready","reconcile"].includes(queue.state);
    const mission=data.setup?.mission;
    if(mission){
      const summary=panel("Mission",el("p",mission.objective),muted(mission.counts.accepted+"/"+mission.tasks.length+" accepted · "+mission.counts.review+" to review · "+mission.counts.waiting+" waiting for dependencies"));
      const taskById=new Map(mission.tasks.map(t=>[t.id,t]));
      const labels={ready:"Ready",waiting:"Waiting for dependencies",invited:"Invitation reserved",assigned:"Assigned",claimed:"Claimed",blocked:"Blocked",review:"Review required",accepted:"Accepted",invalidated:"Invalidated"};
      for(const task of mission.tasks)summary.append(item(row(group(el("strong",task.title),muted(task.waitingFor.map(id=>taskById.get(id)?.title||id).join(", "))),muted(labels[task.state]||task.state))));
      if(mission.state==="ready"&&capable&&!queueOpen){
        const next=btn("Launch next wave ("+mission.nextTaskIds.length+")",()=>launchBatch([],"send",null,true),"primary");
        next.disabled=writing||launching;summary.append(next);
      }else if(mission.state==="complete")summary.append(muted("All mission tasks accepted."));
      else if(mission.state==="needs_repair")summary.append(muted("An accepted prerequisite was invalidated. Resolve it before continuing the mission."));
      else if(mission.state==="review")summary.append(btn("Review results",()=>go("review"),"primary"));
      summary.append(muted("Next tasks are calculated on the server. Launching requires your click; submitted reports require review."));
      n.append(summary);
    }
    const eligible=data.tasks.filter(launchEligible);
    for(const id of [...launchSelection])if(!eligible.some(t=>t.id===id))launchSelection.delete(id);
    if(capable&&eligible.length&&!queueOpen){
      const chosen=[...launchSelection],count=chosen.length;
      const all=btn("Select up to 4 available",()=>{launchSelection=new Set(eligible.slice(0,4).map(t=>t.id));render(true);});
      const launch=btn("Launch selected ("+count+")",()=>launchBatch([...launchSelection],"send"),"primary");
      launch.disabled=launching||writing||!count||count>4;all.disabled=launching||writing;
      const quick=btn("Launch available ("+Math.min(4,eligible.length)+")",()=>launchBatch(eligible.slice(0,4).map(t=>t.id),"send"),"primary");quick.disabled=launching||writing;
      n.append(box("row launch-actions",count?launch:quick,all),muted("Up to four new conversations per click. First validate a single agent on this client; if the host rejects or times out, the batch stops."));
    }
    const availableTasks=data.tasks.filter(t=>t.state==="pending"),history=data.tasks.filter(t=>t.state!=="pending"&&t.launch);
    const launchCards=box("launch-cards");
    for(const task of availableTasks){
      const l=task.launch,available=launchEligible(task);
      const card=item(row(group(el("h3",task.title),muted(task.mode==="write"?"Isolated workspace":"Read-only")),status(task)));card.classList.add("launch-card");
      if(l){card.append(muted(launchLabel(l.state)+" · attempt "+l.attempt+" · "+time(l.updated)));if(l.diagnostic)card.append(el("p",({timeout:"Host request timed out; delivery is unknown.",rejected:"Host rejected the request. This client may not support new-chat sending.",invalid_response:"Host returned an unexpected response.",interrupted:"Widget was interrupted before acknowledgement."})[l.diagnostic]||"Delivery unknown","amber"));}
      if(task.state==="pending"&&reservationStates.has(l?.state)){
        if(l.state==="joined"){
          card.append(muted("Worker "+l.workerName+" has joined. Retry the claim in that same conversation if provisioning failed. If the conversation is lost, explicitly invalidate its unclaimed reservation."));
        }else{
          card.append(muted("An invitation is reserved. Check whether ChatGPT opened or sent it; do not launch a duplicate."));
        }
          const recover=btn("Recover exact invitation",()=>recoverInvite(task));recover.disabled=launching||writing;card.append(recover);
          if(launchRecovery?.id===l.id)card.append(copyPrompt(launchRecovery.prompt,"Reserved invitation for "+task.title));
          if(cancelSelection===l.id){
            card.append(el("p",l.state==="joined"?"Confirm only if this worker cannot resume. Its unclaimed assignment is released; any workspace is retained. The original conversation is not stopped or deleted.":"Confirm only after checking the original chat or draft. This invalidates the invitation, not the ChatGPT conversation.","amber"));
            const confirm=btn("Confirm invalidation",()=>cancelInvitation(task));confirm.disabled=launching||writing;
            card.append(row(confirm,btn("Keep reservation",()=>{cancelSelection=null;render(true);})));
          }else{
            const cancel=btn("Invalidate invitation",()=>{cancelSelection=l.id;render(true);});cancel.disabled=launching||writing;card.append(cancel);
          }
      }else if(task.state==="pending"){
        if(capable&&available&&!queueOpen){
          const label=el("label","Select for batch"),check=el("input");check.type="checkbox";check.checked=launchSelection.has(task.id);check.disabled=launching||writing||(!check.checked&&launchSelection.size>=4);
          check.addEventListener("change",()=>{if(check.checked&&launchSelection.size<4)launchSelection.add(task.id);else launchSelection.delete(task.id);render(true);});label.prepend(check);
          const send=btn("Launch agent",()=>launchBatch([task.id],"send"));
          const draft=btn("Choose model in draft",()=>launchBatch([task.id],"draft"));
          send.disabled=draft.disabled=launching||writing;
          card.append(label,row(send,draft));
        }else if(task.waitingFor?.length)card.append(muted("Dependencies must be accepted before launch."));
        else if(task.assignee)card.append(muted("Already assigned to "+task.assignee+". Use that worker conversation."));
        if(!task.waitingFor?.length&&!task.assignee){const fallback=el("details");fallback.append(el("summary","Manual invitation"),copyPrompt(manualInvite(task),"Invite prompt for "+task.title));if(!capable)fallback.open=true;card.append(fallback);}
      }
      launchCards.append(card);
    }
    if(availableTasks.length)n.append(el("h2","Available and pending tasks"),launchCards);
    else n.append(empty("No tasks to launch."));
    if(history.length){const recent=panel("Recent launches");for(const task of history){recent.append(item(row(group(el("h3",task.title),muted(launchLabel(task.launch.state)+" · attempt "+task.launch.attempt)),status(task))));}n.append(recent);}
    n.append(btn("Back to tasks",()=>go("overview")));return n;
  }
  async function loadLibrary(){
    if(libraryBusy||!data?.team||data.team.role!=="leader")return;
    const teamId=data.team.id;libraryBusy=true;libraryError="";render(true);
    try{const result=await call("team.library",{teamId,action:"list"});if(!closed&&data?.team?.id===teamId)libraryData=result;}
    catch(error){libraryError=error.message;}
    finally{libraryBusy=false;render(true);}
  }
  async function libraryAction(args){
    if(writing||libraryBusy||launching||data?.team?.role!=="leader")return;
    const teamId=data.team.id;writing=true;libraryError="";clearTimeout(timer);
    try{
      const response=await call("team.library",{teamId,...args,confirmed:true});
      if(closed||data?.team?.id!==teamId)return;
      libraryForm=null;libraryData=null;
      if(response.team&&typeof response.team==="object"&&Array.isArray(response.tasks)){tab="overview";ingest(response,true);}
      else{writing=false;await refresh(true);await loadLibrary();}
    }catch(error){libraryError=error.message;}
    finally{writing=false;render(true);schedule();if(!libraryData&&tab==="library"&&!libraryError)void loadLibrary();}
  }
  function field(label,control){const n=el("label",label);n.append(control);return n;}
  function textInput(value="",max=120){const n=el("input");n.type="text";n.value=value;n.maxLength=max;return n;}
  function libraryEditor(){
    const f=libraryForm,n=box("form library-editor");
    if(f.kind==="profile"){
      const name=textInput(f.name,80),modeSelect=el("select"),instructions=el("textarea"),skills=textInput(f.skills?.join(", ")||"",1200);
      for(const value of ["readonly","write"]){const opt=el("option",value==="readonly"?"Read-only":"Isolated write");opt.value=value;modeSelect.append(opt);}
      modeSelect.value=f.mode||"readonly";instructions.value=f.instructions||"";instructions.maxLength=4000;
      name.addEventListener("input",()=>{f.name=name.value;});modeSelect.addEventListener("change",()=>{f.mode=modeSelect.value;});instructions.addEventListener("input",()=>{f.instructions=instructions.value;});skills.addEventListener("input",()=>{f.skillText=skills.value;f.skills=skills.value.split(",").map(s=>s.trim()).filter(Boolean);});if(f.skillText!==undefined)skills.value=f.skillText;
      n.append(el("h3",f.id?"Edit profile":"New custom profile"),field("Name",name),field("Task permission mode",modeSelect),field("Instructions",instructions),field("Skill labels (comma-separated)",skills),
        muted("Skill names guide the worker toward available Rootbound skills; they do not install tools or grant permissions. Existing tasks keep their snapshot."),
        btn("Save profile",()=>libraryAction({action:"save_profile",...(f.id?{profileId:f.id,expectedVersion:f.version}:{}),name:name.value,mode:modeSelect.value,instructions:instructions.value,skills:skills.value.split(",").map(s=>s.trim()).filter(Boolean)}),"primary"));
    }else if(f.kind==="save"){
      const name=textInput(f.name??data.team.name,120);name.addEventListener("input",()=>{f.name=name.value;});n.append(el("h3","Save this team"),muted("Stores all current task titles, briefs, criteria, profile snapshots and dependencies for reuse within this connection. No results or workspace files are copied."),field("Saved team name",name),btn("Save team template",()=>libraryAction({action:"save_team",name:name.value}),"primary"));
    }else if(f.kind==="instantiate"){
      const name=textInput(f.name??f.template.name+" — new run",120);name.addEventListener("input",()=>{f.name=name.value;});
      n.append(el("h3","Create from "+f.template.name),muted("Creates a new team on the current authorized project, with fresh task IDs and no old results. Recheck project-specific instructions before launch."),field("New team name",name),btn("Create team",()=>libraryAction({action:"instantiate",templateId:f.template.id,name:name.value}),"primary"));
    }
    n.append(btn("Cancel",()=>{libraryForm=null;render(true);}));return n;
  }
  function focusLibraryEditor(){queueMicrotask(()=>$("body").querySelector(".library-editor input")?.focus());}
  function libraryView(){
    const n=panel("Agent Library",muted("Reusable roles and teams. Choose models and reasoning levels in ChatGPT."));
    if(data.team.role!=="leader"){n.append(empty("Only the coordinator manages the library."));return n;}
    if(libraryError)n.append(el("p",libraryError,"amber"));
    if(!libraryData){n.append(btn(libraryBusy?"Loading…":"Load agent library",loadLibrary));return n;}
    const top=row(btn("New profile",()=>{libraryForm={kind:"profile",mode:"readonly",skills:[]};render(true);focusLibraryEditor();},"primary"),btn("Save current team",()=>{libraryForm={kind:"save"};render(true);focusLibraryEditor();}));
    n.append(top);
    if(libraryForm)n.append(libraryEditor());
    const profiles=panel("Profiles");
    for(const p of libraryData.profiles){
      const card=item(row(box("avatar",glyph(({architect:"graph",engineer:"bot",qa:"review",designer:"library",performance:"activity",security:"settings"})[p.id]||"bot")),group(el("h3",p.name),muted((p.mode==="readonly"?"Read-only":"Isolated write")+" · "+(p.builtin?"Built-in":"Custom")+" · v"+p.version)),btn(libraryProfile===p.id?"Hide details":"Details",()=>{libraryProfile=libraryProfile===p.id?null:p.id;render(true);})));card.classList.add("profile-card");
      if(libraryProfile===p.id){
        card.append(el("p",p.instructions),muted("Skill labels: "+(p.skills.join(" · ")||"None")));
        const eligible=data.tasks.filter(t=>t.state==="pending"&&!reservationStates.has(t.launch?.state)&&t.mode===p.mode);
        if(eligible.length){
          const pick=el("select");for(const t of eligible){const o=el("option",t.title);o.value=t.id;pick.append(o);}
          card.append(field("Apply to pending task",pick),btn("Apply profile",()=>libraryAction({action:"apply_profile",profileId:p.id,expectedVersion:p.version,taskId:pick.value}),"primary"));
        }else card.append(muted("No pending tasks with matching permissions."));
        card.append(btn(p.builtin?"Customize a copy":"Edit profile",()=>{libraryForm={kind:"profile",...p,...(p.builtin?{id:undefined,name:p.name+" copy"}:{})};render(true);focusLibraryEditor();}));
      }
      profiles.append(card);
    }
    const saved=panel("Saved teams",muted("Reusable task graphs, scoped to this Rootbound connection."));
    for(const t of libraryData.templates)saved.append(item(row(group(el("h3",t.name),muted(t.taskCount+" tasks")),btn("Use template",()=>{libraryForm={kind:"instantiate",template:t};render(true);focusLibraryEditor();}))));
    if(!libraryData.templates.length)saved.append(empty("Save an existing team to reuse its workflow."));
    n.append(box("columns library-columns",profiles,saved));return n;
  }
  function dependencies(){
    const n=panel("Dependency lanes",muted("Tasks are grouped by prerequisite depth. Select a task or its prerequisite to inspect it."));
    const byId=new Map(data.tasks.map(t=>[t.id,t])),depths=new Map();
    function depth(t){if(depths.has(t.id))return depths.get(t.id);const d=t.deps?.length?1+Math.max(...t.deps.filter(id=>byId.has(id)).map(id=>depth(byId.get(id))),0):0;depths.set(t.id,d);return d;}
    const lanes=new Map();for(const t of data.tasks){const d=depth(t);if(!lanes.has(d))lanes.set(d,[]);lanes.get(d).push(t);}
    const graph=box("lanes");
    for(const [d,tasks] of [...lanes].sort((a,b)=>a[0]-b[0])){const lane=panel(d===0?"Independent":"Stage "+(d+1));for(const t of tasks){const node=item(row(group(btn(t.title,()=>choose(t.id),"link")),status(t)));for(const dep of t.deps||[]){const parent=byId.get(dep);if(parent)node.append(row(muted("←"),btn(parent.title,()=>choose(parent.id),"link")));}lane.append(node);}graph.append(lane);}
    if(!lanes.size)n.append(empty("No tasks yet."));else n.append(graph);return n;
  }
  function resources(){
    const n=panel("Workspace & execution",muted("Configured capacity: "+(data.capacity?.configured??"—")+" · tracked active long commands: "+(data.capacity?.activeTeamCommands??"—")));
    if(data.setup?.exclude?.length)n.append(item(el("h3","Future snapshot exclusions"),...data.setup.exclude.map(p=>el("p",p,"mono")),muted("Existing workspaces retain their original rules.")));
    if(data.team.role==="leader"&&data.tasks.length&&data.setup?.allowUiExclusions){
      n.append(btn("Add future exclusion",()=>openForm({kind:"exclude_future",taskId:data.tasks[0].id,summary:"This only changes future snapshots. Confirm the relative artifact path."})));
      if(form?.kind==="exclude_future")n.append(formView());
    }
    const providers=data.setup?.contextProviders;
    if(providers){
      const pane=panel("Context engines",muted("Selected by operation · configuration is not proof of readiness. No extra model."));
      const configured=p=>p?.status==="configured_not_verified"?"Configured · checked on use":p?.status==="disabled"?"Disabled":String(p?.status||"Unavailable").replaceAll("_"," ");
      for(const [name,state,description] of [["Native","Available","Exact source and small reads"],["Context Mode",configured(providers.contextMode),"Selective long-file context"],["CodeGraph",configured(providers.codegraph),"Symbols, relationships and impact · strict freshness"],["RTK",configured(providers.rtk),"Optional lossy Git summaries"],["Serena","Local only","Remote LSP confinement pending"]])pane.append(row(group(el("b",name),muted(description)),muted(state)));
      n.append(pane);
    }
    if(data.capacity?.buffered){const b=data.capacity.buffered;n.append(muted("Execution: "+b.active+"/"+b.concurrency+" active · "+b.queued+"/"+b.queueLimit+" queued"+(b.longActive!=null?" · "+b.longActive+" long · "+b.reservedReads+" reserved reads":"")));}
    if(data.capacity?.provisioning){const p=data.capacity.provisioning;n.append(muted("Snapshot captures: "+p.active+"/"+p.concurrency+" · "+p.queued+" queued"));}
    for(const t of data.tasks.filter(t=>t.workspace)){
      const line=item(row(group(el("h3",t.title),muted(t.mode==="readonly"?"Original checkout · read-only":t.managed?"Managed "+(t.managed.mode||"snapshot")+" · "+t.managed.status:t.branch||t.workspace)),status(t)));
      for(const c of t.commands||[])line.append(muted(c.id+" · "+c.status+(c.exitCode!=null?" · exit "+c.exitCode:"")));n.append(line);
    }
    if(data.team.role==="leader"){
      n.append(btn("Performance inspector",async()=>{try{const id=data.team.id;const result=await call("team.performance",{teamId:id});if(data?.team?.id===id){performanceInfo=result;render(true);}}catch(e){notice(e.message);}}));
      if(performanceInfo){
        const p=performanceInfo.performance,pool=performanceInfo.pool;
        const pane=panel("Performance · local runtime",muted(p?.scope||"No profiling data available"));
        if(pool)pane.append(muted("Executor roots "+pool.roots+"/"+pool.limit+" · created "+pool.created+" · evictions "+pool.evictions+" · waiting "+pool.waiting));
        if(p?.process)pane.append(muted("Node RSS "+(p.process.rssBytes/1048576).toFixed(1)+" MiB · mean CPU "+p.process.cpuMeanPercent+"% · event loop p95 "+(p.process.eventLoopP95Ms??"—")+" ms"));
        for(const [stage,m] of Object.entries(p?.stages||{}))pane.append(row(group(el("b",stage),muted(m.count+" observations · "+m.sampleCount+" recent samples")),muted("p50 "+m.p50+" · p95 "+m.p95+" · p99 "+m.p99+" ms")));
        const teamOps=performanceInfo.teamOperations;
        if(teamOps){
          pane.append(el("h3","Current team · recorded operations"),muted(teamOps.scope+(teamOps.truncated?" · truncated":"")));
          if(teamOps.byTool?.length){pane.append(el("h3","By operation"),...teamOps.byTool.map(x=>row(group(el("b",x.tool),muted(x.count+" calls · "+x.failed+" failed")),muted(Math.round(x.totalDurationMs/Math.max(1,x.count))+" ms avg"))));}
          for(const a of teamOps.agents)pane.append(row(group(el("b",a.agent),muted((data.tasks.find(t=>t.id===a.taskId)?.title??a.taskId)+" · "+a.count+" calls · "+a.failed+" failed")),muted((a.totalDurationMs/1000).toFixed(2)+" s server time")));
        }
        pane.append(muted("Stages can overlap. Values do not sum to end-to-end ChatGPT latency."));
        n.append(pane);
      }
      const scan=async kind=>{
        try{const teamId=data.team.id;const result=await call("team.scan",{teamId,kind});if(data?.team?.id===teamId){scanInfo=result;render(true);}}
        catch(e){notice(e.message);}
      };
      n.append(box("actions",btn("Check overlapping changes",()=>scan("conflicts")),btn("Inspect storage",()=>scan("storage"))));
      if(scanInfo){
        const result=panel(scanInfo.kind==="conflicts"?"Conflict radar":"Storage inspection",muted("Observed "+time(scanInfo.at)+(scanInfo.incomplete?" · Partial scan":"")));
        if(scanInfo.kind==="conflicts"){
          result.append(muted("Overlapping changed paths are a risk signal, not proof of a Git merge conflict."));
          if(!scanInfo.overlaps.length)result.append(empty("No overlapping paths found in scanned workspaces."));
          for(const overlap of scanInfo.overlaps)result.append(item(el("p",overlap.file,"mono"),muted(overlap.taskIds.map(id=>data.tasks.find(t=>t.id===id)?.title||id).join(" · "))));
        }
        const bytes=value=>Number.isFinite(value)?(value/1048576).toFixed(1)+" MiB":"Unknown";
        for(const x of scanInfo.items){
          const line=item(el("h3",x.title));
          if(x.error)line.append(muted(x.error));
          else if(x.storage)line.append(muted("Logical "+bytes(x.storage.logicalBytes)+" · allocated "+bytes(x.storage.allocatedBytes)+(x.storage.truncated?" · truncated":"")));
          else line.append(muted(x.changedCount+" observed changed paths"));
          result.append(line);
        }
        n.append(result);
      }
    }
    n.append(muted("Read-only tasks create no extra checkout. Allocated blocks may be shared on APFS; unique physical usage is unknown."));return n;
  }
  function render(force=false){
    connection();if(!data)return;
    textOf($("heading"),data.team?.name||"Rootbound Teams");
    show($("metrics"),!!data.team&&tab!=="workbench");show($("navigation"),!!data.team);
    $("shell").dataset.noTeam=String(!data.team);if(!data.team)delete $("shell").dataset.view;
    const body=$("body");
    document.body.dataset.studio=String(studioMode&&!!data.team&&tab==="workbench"&&mode!=="pip");
    if(!data.team){
      agentUi=null;renderedView=null;renderedTeam=null;body.replaceChildren();
      const n=panel(studioMode?"Projects & missions":"Your teams",muted("Open by name or resume coordination in this conversation with local approval."));
      const search=el("input");search.type="search";search.placeholder="Find a team";search.setAttribute("aria-label","Find a team");
      const list=box("stack");n.append(search,list);
      const draw=()=>{
        list.replaceChildren();
        const q=search.value.trim().toLocaleLowerCase();
        for(const t of (data.teams||[]).filter(t=>t.name.toLocaleLowerCase().includes(q))){
          const entry=item(row(group(el("h3",t.name),muted((t.projectName?t.projectName+" · ":"")+(t.role==="leader"?"Coordinator":t.role==="worker"?"Worker":"Resume requires approval"))),btn(t.role?"Open":"Resume",async()=>{
            if(writing)return;writing=true;connection();
            try{
              if(t.role){
                const result=await call("team.dashboard",{teamId:t.id});
                if(studioMode){tab="workbench";ingest({...result,studioHome:true,studioCatalog},true);}
                else ingest(result,true);
                schedule();return;
              }
              const req=await call("team.control",{teamId:t.id,action:"request_resume"});
              if(req.alreadyCoordinator){ingest(await call("team.dashboard",{teamId:t.id}),true);schedule();return;}
              const approval=box("form",el("strong","Approve this exact conversation on your Mac"),muted("Run this command in your own Terminal. It transfers coordination only after you confirm below; worker tasks remain unchanged."),el("pre",req.localApprovalCommand,"scrolltext"),muted("Request expires "+new Date(req.expiresAt).toLocaleTimeString()));
              const finish=btn("Open after approval",async()=>{
                if(writing)return;writing=true;finish.disabled=true;connection();
                try{const result=await call("team.control",{teamId:t.id,action:"resume",requestId:req.requestId});ingest(result,true);schedule();}
                catch(e){notice(e.message);}
                finally{writing=false;finish.disabled=false;connection();}
              },"primary");
              approval.append(finish);entry.querySelector(".form")?.remove();entry.append(approval);
            }catch(e){notice(e.message);}
            finally{writing=false;connection();}
          })));
          list.append(entry);
        }
      };
      search.addEventListener("input",draw);draw();
      if(!(data.teams||[]).length)n.append(empty("No teams. Ask ChatGPT to create one."));body.append(n);return;
    }
    if(tab==="tasks")tab="overview";
    const view=mode==="pip"?"overview":tab,teamId=data.team.id,isAgent=view==="overview"||view==="review";
    $("shell").dataset.view=view;updateMetrics();updateNavigation(view);
    const changed=renderedView!==view||renderedTeam!==teamId;
    if(view==="workbench"){
      if(changed||!workbench||!workbench.root.isConnected){body.replaceChildren(makeWorkbench());}
      agentUi=null;renderedView=view;renderedTeam=teamId;viewSignature=null;paintWorkbench(force);return;
    }
    if(isAgent){
      if(changed||!agentUi){body.replaceChildren(makeAgentScreen(view==="review"));}
      renderedView=view;renderedTeam=teamId;viewSignature=null;
      paintAgentScreen(force);return;
    }
    // Preserve form editors and focused fields during refresh; update nav counters
    // above even when deferring the content. Explicit actions always render.
    const focused=body.contains(document.activeElement)&&["INPUT","TEXTAREA","SELECT"].includes(document.activeElement?.tagName);
    if(!force&&!changed&&(form||libraryForm||focused)){deferredRender=true;return;}
    const signature=JSON.stringify([view,data.tasks,data.members,data.setup,data.capacity,data.detail,view==="activity"?events:null,view==="library"?libraryData:null]);
    if(!force&&!changed&&signature===viewSignature)return;
    deferredRender=false;agentUi=null;renderedView=view;renderedTeam=teamId;viewSignature=signature;
    const oldFocus=body.contains(document.activeElement)?document.activeElement:null;
    const focusText=oldFocus?.tagName==="BUTTON"?oldFocus.textContent:null;
    const content=view==="activity"?timeline():view==="inbox"?inboxView():view==="library"?libraryView():view==="invites"?invites():view==="lab"?labView():view==="members"?membersView():view==="dependencies"?dependencies():resources();
    body.replaceChildren(content);
    if(focusText&&!changed){const same=[...body.querySelectorAll("button")].find(b=>b.textContent===focusText&&!b.disabled);same?.focus({preventScroll:true});}
  }
  $("body").addEventListener("focusout",()=>{if(deferredRender&&!form&&!libraryForm)queueMicrotask(()=>render(false));});
  document.addEventListener("keydown",e=>{if(tab==="workbench"&&workbench?.root.isConnected&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();workbench.search.focus();}});
  $("teams").addEventListener("click",async()=>{
    if(writing||launching||busy)return;
    const previous=data;writing=true;clearTimeout(timer);connection();
    try{const result=await call("team.status",{});if(!closed&&data===previous){tab="overview";ingest(result,true);}}
    catch(error){notice(error.message);}
    finally{writing=false;connection();schedule();}
  });
  $("refresh").addEventListener("click",()=>refresh(true));$("pause").addEventListener("click",()=>{paused=!paused;connection();if(paused)clearTimeout(timer);else refresh(true);});
  $("expand").addEventListener("click",()=>display(mode==="fullscreen"?"inline":"fullscreen"));$("pip").addEventListener("click",()=>display(mode==="pip"?"inline":"pip"));
  document.addEventListener("visibilitychange",()=>{if(document.hidden)clearTimeout(timer);else refresh();});
  if(typeof IntersectionObserver==="function"){const observer=new IntersectionObserver(entries=>{intersecting=entries.some(e=>e.isIntersecting);if(!intersecting)clearTimeout(timer);else schedule();});observer.observe(document.querySelector("main"));window.addEventListener("pagehide",()=>observer.disconnect(),{once:true});}
  function teardown(){closed=true;clearTimeout(timer);for(const p of pending.values()){clearTimeout(p.deadline);p.reject(new Error("Widget closed"));}pending.clear();}
  window.addEventListener("pagehide",teardown);
  window.addEventListener("message",e=>{
    if(e.source!==window.parent||e.data?.jsonrpc!=="2.0")return;const m=e.data;
    if(pending.has(m.id)&&!m.method){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.deadline);if(m.error)p.reject(new Error(m.error.message||"Host request failed"));else p.resolve(m.result);return;}
    if(m.method==="ui/notifications/tool-result"){try{const payload=unpack(m.params);if(payload.team||payload.teams){ingest(payload,true);schedule();}}catch(e){notice(e.message);}}
    else if(m.method==="ui/notifications/host-context-changed")hostContext(m.params);
    else if(m.method==="ui/resource-teardown"){teardown();window.parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");}
  });
  function legacyInit(){
    if(ready||!window.openai?.callTool)return;legacy=true;
    hostContext({theme:window.openai.theme,displayMode:window.openai.displayMode,availableDisplayModes:window.openai.requestDisplayMode?["inline","fullscreen","pip"]:[]});
    if(!data&&window.openai.toolOutput)ingest(window.openai.toolOutput,true);schedule();
  }
  window.addEventListener("openai:set_globals",legacyInit);
  if(window.parent!==window)request("ui/initialize",{appInfo:{name:"Rootbound Teams",version:"2.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"},5000).then(result=>{
    ready=true;legacy=false;nativeMessage=Object.hasOwn(result?.hostCapabilities?.experimental??{},"openai/message")&&!!result?.hostCapabilities?.message?.text;window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"},"*");hostContext(result?.hostContext);schedule();
  }).catch(()=>{legacyInit();if(!legacy)notice("Direct calls unavailable. Ask ChatGPT to show team status.");});
  legacyInit();
})();