"use strict";
const {contextBridge,ipcRenderer}=require("electron");
const invoke=(name,...args)=>ipcRenderer.invoke("proof:"+name,...args);
const subscribe=(name,fn)=>{const handler=(_event,data)=>fn(data);ipcRenderer.on("proof:"+name,handler);return()=>ipcRenderer.removeListener("proof:"+name,handler);};
contextBridge.exposeInMainWorld("proof",Object.freeze({
  state:()=>invoke("state"),signIn:()=>invoke("signin"),models:()=>invoke("models"),disconnect:()=>invoke("disconnect"),
  create:(title,model)=>invoke("create",title,model),send:(id,text)=>invoke("send",id,text),stop:id=>invoke("stop",id),
  onState:fn=>subscribe("state",fn),onDelta:fn=>subscribe("delta",fn)
}));
