"use strict";
const $=id=>document.getElementById(id),api=window.proof;
let state=null,selected=null,localBusy=false,lastStateRequest=0;
const drafts=new Map();
function make(tag,text,cls){const node=document.createElement(tag);if(text!=null)node.textContent=String(text);if(cls)node.className=cls;return node;}
function notice(text){$("notice").textContent=text||"";$("notice").hidden=!text;}
function current(){return state?.sessions.find(s=>s.id===selected);}
function available(){return !!state?.connection.sharing&&!state.changing&&!state.active&&!localBusy;}
function select(id){
  if(selected)drafts.set(selected,$("message").value);
  selected=id;$("message").value=drafts.get(id)||"";render(true);
}
function render(follow=false){
  if(!state)return;
  const modelSelect=$("model"),prev=modelSelect.value;
  const modelOptions=state.models.map(m=>{const o=make("option",m.displayName);o.value=m.slug;return o;});
  modelSelect.replaceChildren(...modelOptions);
  if(state.models.some(m=>m.slug===prev))modelSelect.value=prev;
  $("connection").textContent=state.connection.sharing?"ChatGPT plan connected":state.connection.status==="connected"?"Plan usage not granted":state.connection.status==="reauth_required"?"Reconnect required":"Not connected";
  $("signin").disabled=!!state.active||state.changing||localBusy;
  $("models").disabled=!available();
  $("disconnect").disabled=state.connection.status!=="connected"||!!state.active||state.changing||localBusy;
  $("create").disabled=!available()||!state.models.length||!$("title").value.trim();
  const list=$("sessions");
  list.replaceChildren(...state.sessions.map(s=>{
    const button=make("button");button.append(make("span",s.title),make("small",s.model+" · "+s.turns.length+" turns"+(state.active?.sessionId===s.id?" · receiving":"")));
    button.setAttribute("aria-current",String(s.id===selected));button.addEventListener("click",()=>select(s.id));return button;
  }));
  const s=current(),log=$("transcript");
  $("heading").textContent=s?.title||"Select a session";
  $("meta").textContent=s?s.model+" · Local conversation · "+s.id.slice(0,8):"Text-only capability test";
  const pinned=log.scrollHeight-log.scrollTop-log.clientHeight<80;
  log.replaceChildren();
  if(!s)log.append(make("p","Connect your plan and create a session to test streaming and follow-up.","empty"));
  else if(!s.turns.length)log.append(make("p","No messages yet. Send a short test instruction.","empty"));
  else for(const t of s.turns){
    const turn=make("article",null,"turn");
    turn.append(make("div",t.user,"user"));
    const live=state.active?.sessionId===s.id&&state.active.turnId===t.id;
    if(t.status==="complete")turn.append(make("div",t.assistant,"assistant"),make("div","Completed · "+t.chunks+" streaming chunks","receipt complete"));
    else if(live)turn.append(make("div",state.active.partial||"Receiving response…","assistant"),make("div","Streaming · "+state.active.chunks+" chunks","receipt"));
    else turn.append(make("div",t.status==="pending"?"Awaiting receipt":t.status+" · "+(t.error||"no completed response"),"receipt"));
    log.append(turn);
  }
  if(follow||pinned)log.scrollTop=log.scrollHeight;
  $("message").disabled=!s||!state.connection.sharing;
  const modelReady=s&&state.models.some(m=>m.slug===s.model);
  $("send").disabled=!available()||!modelReady||!$("message").value.trim();
  $("stop").hidden=!(s&&state.active?.sessionId===s.id);
  $("delivery").textContent=state.active?(state.active.sessionId===selected?"Receiving in this session":"Another session is receiving"):"Uses your connected ChatGPT plan.";
}
function ingest(next){
  if(!next)return;
  state=next;
  if(!current()){selected=state.sessions.at(-1)?.id||null;$("message").value=drafts.get(selected)||"";}
  render();
}
async function action(fn,{after}={}){
  if(localBusy)return;
  localBusy=true;notice();render();
  try{
    const r=await fn();if(!r?.ok)throw new Error(r?.error||"Request not completed");
    if(after)after(r.value);
  }catch(error){notice(error.message);}
  finally{
    localBusy=false;
    const seq=++lastStateRequest;
    const result=await api.state();
    if(result?.ok&&seq===lastStateRequest)ingest(result.value);
    else render();
  }
}
api.onState(ingest);
api.onDelta(event=>{
  const active=state?.active;
  if(!active||active.sessionId!==event.sessionId||active.turnId!==event.turnId||event.chunks!==active.chunks+1)return;
  active.partial+=event.delta;active.chunks=event.chunks;
  if(selected===event.sessionId)render();
});
$("signin").addEventListener("click",()=>action(api.signIn));
$("models").addEventListener("click",()=>action(api.models));
$("disconnect").addEventListener("click",()=>{if(confirm("Disconnect this proof app from ChatGPT? Local conversation history is retained."))action(api.disconnect);});
$("title").addEventListener("input",()=>render());
$("message").addEventListener("input",()=>{if(selected)drafts.set(selected,$("message").value);render();});
$("create").addEventListener("click",()=>{
  const title=$("title").value.trim(),model=$("model").value;
  action(()=>api.create(title,model),{after:id=>{$("title").value="";select(id);}});
});
$("send").addEventListener("click",()=>{
  const id=selected,text=$("message").value.trim();if(!id||!text)return;
  drafts.delete(id);$("message").value="";
  action(()=>api.send(id,text));
});
$("stop").addEventListener("click",async()=>{const r=await api.stop(selected);if(!r?.ok)notice(r?.error||"Stop not confirmed");});
$("message").addEventListener("keydown",event=>{if(event.key==="Enter"&&(event.metaKey||event.ctrlKey)){event.preventDefault();$("send").click();}});
api.state().then(r=>{if(r?.ok)ingest(r.value);else notice(r?.error||"Cannot load state");}).catch(()=>notice("Cannot load state"));
