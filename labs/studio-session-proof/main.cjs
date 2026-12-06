"use strict";
// Local-only proof. Not loaded by the Rootbound service or MCP runtime.
const {app,BrowserWindow,ipcMain,shell,safeStorage}=require("electron");
const fs=require("node:fs");
const path=require("node:path");
const {pathToFileURL}=require("node:url");
const {SessionJournal,LIMITS}=require("./journal.cjs");
app.setName("Rootbound Studio Session Proof");
const userData=path.join(app.getPath("appData"),"Rootbound Studio Session Proof");
fs.mkdirSync(userData,{recursive:true,mode:0o700});
app.setPath("userData",userData);
const single=app.requestSingleInstanceLock();
let win,client,journal,active=null,changing=false,models=[],modelsProfile=null;
const page=path.join(__dirname,"index.html"),pageUrl=pathToFileURL(page).href;
class UserError extends Error{}
const refuse=message=>{throw new UserError(message);};
function safeError(error){
  if(error instanceof UserError)return error.message;
  const code=typeof error?.code==="string"&&/^[a-z0-9_-]{1,60}$/.test(error.code)?error.code:"operation_failed";
  return "Request not completed ("+code+"). Check the selected account and usage, then retry explicitly.";
}
function emit(name,data){if(win&&!win.isDestroyed())win.webContents.send("proof:"+name,data);}
async function session(){return client.getSession();}
async function snapshot(){
  const s=await session(),profile=s.profileId;
  return {connection:{status:s.status,sharing:s.sharing===true,profileLabel:s.profileLabel??null},
    models:profile&&profile===modelsProfile?models:[],
    sessions:profile?journal.list(profile).map(({profileId,...rest})=>rest):[],
    active:active&&active.profile===profile?{sessionId:active.sessionId,turnId:active.turnId,partial:active.partial,chunks:active.chunks}:null,
    changing};
}
async function broadcast(){try{emit("state",await snapshot());}catch{}}
async function requireSharing(){
  const s=await session();
  if(s.status!=="connected"||s.sharing!==true||!s.profileId)refuse("Connect an eligible ChatGPT plan and grant plan usage first.");
  return s.profileId;
}
function idle(){if(active||changing)refuse("Finish or stop the active operation first.");}
async function loadModels(){
  const profile=await requireSharing();
  const found=await client.listModels();
  const selected=await requireSharing();
  if(selected!==profile)refuse("Account changed during model discovery.");
  models=found.filter(m=>typeof m.slug==="string"&&m.slug.length<=200&&typeof m.displayName==="string").slice(0,200).map(m=>({slug:m.slug,displayName:m.displayName.slice(0,200)}));
  modelsProfile=profile;
  return models;
}
function register(name,fn){
  ipcMain.handle("proof:"+name,async(event,...args)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==pageUrl)return {ok:false,error:"Untrusted caller."};
    try{return {ok:true,value:await fn(...args)};}catch(error){return {ok:false,error:safeError(error)};}
  });
}
async function accountOperation(fn){
  idle();changing=true;
  await broadcast();
  try{return await fn();}
  finally{changing=false;await broadcast();}
}
function installHandlers(){
  register("state",snapshot);
  register("signin",()=>accountOperation(async()=>{
    models=[];modelsProfile=null;
    const s=await client.signIn();
    if(s.sharing!==true)refuse("Sign-in completed but ChatGPT plan usage was not granted.");
    await loadModels();
  }));
  register("models",()=>accountOperation(loadModels));
  register("disconnect",()=>accountOperation(async()=>{await client.disconnect();models=[];modelsProfile=null;}));
  register("create",async(title,model)=>{
    idle();const profile=await requireSharing();idle();
    if(modelsProfile!==profile||!models.some(m=>m.slug===model))refuse("Refresh the model list and select a model.");
    if(typeof title!=="string"||!title.trim()||title.length>100)refuse("Enter a session name (1–100 characters).");
    const s=journal.create(profile,title,model);
    await broadcast();return s.id;
  });
  register("send",async(id,text)=>{
    idle();const profile=await requireSharing();idle();
    if(typeof id!=="string"||typeof text!=="string"||!text.trim()||text.length>LIMITS.user)refuse("Enter a nonempty message of at most 8,000 characters.");
    const s=journal.get(profile,id);
    if(modelsProfile!==profile||!models.some(m=>m.slug===s.model))refuse("Refresh the model list. This session's model must still be available.");
    const started=journal.begin(profile,id,text);
    const run={profile,sessionId:id,turnId:started.turnId,controller:new AbortController(),partial:"",chunks:0,limit:false};
    active=run;
    await broadcast();
    try{
      const result=await client.streamResponse({
        model:started.model,input:started.input,signal:run.controller.signal,
        // Plain text proof only. No shell, project tools, or background tasks.
        onDelta(delta){
          if(active!==run||run.controller.signal.aborted)return;
          if(typeof delta!=="string"||run.partial.length+delta.length>LIMITS.assistant){
            run.limit=true;run.controller.abort();return;
          }
          run.partial+=delta;run.chunks++;
          emit("delta",{sessionId:id,turnId:run.turnId,delta,chunks:run.chunks});
        }
      });
      if(run.controller.signal.aborted)throw new Error("Interrupted");
      if(typeof result?.text!=="string"||!result.text.trim())throw new Error("Missing completed response");
      if(result.text.length>LIMITS.assistant){run.limit=true;throw new Error("Output limit");}
      journal.settle(profile,id,run.turnId,{status:"complete",text:result.text,chunks:run.chunks});
      return {sessionId:id,turnId:run.turnId,chunks:run.chunks};
    }catch(error){
      const cancelled=run.controller.signal.aborted&&!run.limit;
      // Never retain an incomplete assistant result as a completed message.
      journal.settle(profile,id,run.turnId,{status:cancelled?"interrupted":"failed",chunks:run.chunks,error:run.limit?"output_limit":cancelled?"cancelled":"provider_failed"});
      if(run.limit)refuse("The proof's output bound was reached. No completed response saved.");
      if(cancelled)return {sessionId:id,turnId:run.turnId,interrupted:true};
      throw error;
    }finally{if(active===run)active=null;await broadcast();}
  });
  register("stop",id=>{
    if(!active||active.sessionId!==id)refuse("No active turn in this session.");
    active.controller.abort();return true;
  });
}
async function main(){
  if(!single){app.quit();return;}
  if(process.platform!=="darwin")throw new UserError("This isolated proof is currently macOS-only.");
  const sdkRoot=process.env.ROOTBOUND_SIWC_DEVKIT;
  if(!sdkRoot||!path.isAbsolute(sdkRoot))throw new UserError("Set ROOTBOUND_SIWC_DEVKIT to the reviewed local DevKit checkout.");
  const sdk=await import(pathToFileURL(path.join(sdkRoot,"packages","local","dist","index.js")).href);
  await app.whenReady();
  if(!safeStorage.isEncryptionAvailable())throw new UserError("OS-encrypted credential storage is unavailable.");
  client=sdk.createChatGPT({
    appName:"Rootbound Studio Session Proof",appId:"rootbound-studio-session-proof",
    redirectPort:0,sendHostId:true,storageDir:path.join(userData,"chatgpt"),
    credentialEncryption:{
      id:"electron-safe-storage-v1",
      isAvailable:()=>safeStorage.isEncryptionAvailable(),
      encrypt:plaintext=>safeStorage.encryptString(plaintext),
      decrypt:bytes=>safeStorage.decryptString(Buffer.from(bytes))
    },
    async openBrowser(url){
      const parsed=new URL(url);
      if(parsed.origin!=="https://auth.openai.com"||parsed.username||parsed.password)refuse("Unexpected authorization destination.");
      await shell.openExternal(parsed.href);
    }
  });
  journal=new SessionJournal(path.join(userData,"sessions.json"));
  win=new BrowserWindow({width:1060,height:760,minWidth:640,minHeight:500,title:"Rootbound Studio — Session Proof",
    webPreferences:{preload:path.join(__dirname,"preload.cjs"),contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true}});
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate",e=>e.preventDefault());
  installHandlers();
  await win.loadFile(page);
}
app.on("second-instance",()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}});
app.on("before-quit",()=>{active?.controller.abort();client?.cancelSignIn();});
app.on("window-all-closed",()=>app.quit());
if(single)main().catch(error=>{console.error(error instanceof UserError?error.message:"Session proof could not initialize. Check the DevKit build and OS storage.");app.exit(1);});
else app.quit();
