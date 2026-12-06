"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const LIMITS=Object.freeze({sessions:12,turns:40,user:8000,assistant:32000,bytes:24*1024*1024});
const statuses=new Set(["pending","complete","failed","interrupted"]);
const errors=new Set(["provider_failed","cancelled","output_limit","process_interrupted"]);
const nonblank=(v,max)=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
function check(ok,msg){if(!ok)throw new Error(msg);}
function validate(data){
  check(data?.version===1&&Array.isArray(data.sessions)&&data.sessions.length<=LIMITS.sessions,"Invalid session journal");
  const sessionIds=new Set(),turnIds=new Set();let pending=0;
  for(const s of data.sessions){
    check(uuid(s.id)&&!sessionIds.has(s.id)&&nonblank(s.profileId,256)&&nonblank(s.title,100)&&nonblank(s.model,200)&&Number.isSafeInteger(s.created)&&Array.isArray(s.turns)&&s.turns.length<=LIMITS.turns,"Invalid session entry");sessionIds.add(s.id);
    for(const t of s.turns){
      check(uuid(t.id)&&!turnIds.has(t.id)&&nonblank(t.user,LIMITS.user)&&statuses.has(t.status)&&typeof t.assistant==="string"&&t.assistant.length<=LIMITS.assistant&&Number.isSafeInteger(t.started)&&Number.isSafeInteger(t.chunks)&&t.chunks>=0,"Invalid turn entry");turnIds.add(t.id);
      if(t.status==="pending"){pending++;check(t.assistant===""&&t.finished===null&&t.error===null,"Invalid pending turn");}
      else{
        check(Number.isSafeInteger(t.finished)&&t.finished>=t.started,"Invalid turn receipt");
        if(t.status==="complete")check(nonblank(t.assistant,LIMITS.assistant)&&t.error===null,"Invalid completed response");
        else check(t.assistant===""&&errors.has(t.error),"Invalid incomplete response");
      }
    }
  }
  check(pending<=1,"Multiple pending turns in single-run proof");
}
function atomicWrite(file,data){
  const payload=JSON.stringify(data,null,2);
  check(Buffer.byteLength(payload)<=LIMITS.bytes,"Session journal limit reached");
  const tmp=file+"."+randomUUID()+".tmp";
  let fd;
  try{
    fd=fs.openSync(tmp,"wx",0o600);
    fs.writeFileSync(fd,payload,"utf8");fs.fsyncSync(fd);
    fs.closeSync(fd);fd=undefined;
    fs.renameSync(tmp,file);
  }finally{
    if(fd!==undefined)fs.closeSync(fd);
    try{fs.unlinkSync(tmp);}catch(e){if(e.code!=="ENOENT")throw e;}
  }
}
class SessionJournal{
  #file;#data;
  constructor(file){
    this.#file=file;
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    try{
      check(fs.statSync(file).size<=LIMITS.bytes,"Oversized session journal");
      this.#data=JSON.parse(fs.readFileSync(file,"utf8"));
    }catch(error){if(error.code!=="ENOENT")throw error;this.#data={version:1,sessions:[]};}
    validate(this.#data);
    // A previous process may have sent a request. Preserve its identity,
    // never replay it or claim a response was completed after a crash.
    if(this.#data.sessions.some(s=>s.turns.some(t=>t.status==="pending")))this.#mutate(data=>{
      for(const s of data.sessions)for(const t of s.turns)if(t.status==="pending"){
        t.status="interrupted";t.error="process_interrupted";t.finished=Math.max(Date.now(),t.started);
      }
    });
  }
  #mutate(fn){const next=structuredClone(this.#data);const value=fn(next);validate(next);atomicWrite(this.#file,next);this.#data=next;return structuredClone(value);}
  #session(data,profile,id){
    const s=data.sessions.find(s=>s.id===id&&s.profileId===profile);
    check(s,"Session not available for selected profile");return s;
  }
  list(profile){return structuredClone(this.#data.sessions.filter(s=>s.profileId===profile));}
  get(profile,id){return structuredClone(this.#session(this.#data,profile,id));}
  create(profile,title,model){
    check(nonblank(profile,256)&&nonblank(title,100)&&nonblank(model,200),"Invalid session details");
    return this.#mutate(data=>{
      check(data.sessions.length<LIMITS.sessions,"Session limit reached");
      const s={id:randomUUID(),profileId:profile,title:title.trim(),model,created:Date.now(),turns:[]};
      data.sessions.push(s);return s;
    });
  }
  begin(profile,id,user){
    check(nonblank(user,LIMITS.user),"Invalid message");
    return this.#mutate(data=>{
      check(!data.sessions.some(s=>s.turns.some(t=>t.status==="pending")),"A turn is already pending");
      const s=this.#session(data,profile,id);check(s.turns.length<LIMITS.turns,"Session turn limit reached");
      const t={id:randomUUID(),user:user.trim(),assistant:"",status:"pending",started:Date.now(),finished:null,chunks:0,error:null};
      const input=s.turns.filter(t=>t.status==="complete").flatMap(t=>[{role:"user",content:t.user},{role:"assistant",content:t.assistant}]);
      input.push({role:"user",content:t.user});
      s.turns.push(t);return {sessionId:s.id,turnId:t.id,model:s.model,input};
    });
  }
  settle(profile,id,turnId,{status,text="",chunks=0,error=null}){
    check(["complete","failed","interrupted"].includes(status),"Invalid settlement");
    check(Number.isSafeInteger(chunks)&&chunks>=0,"Invalid chunk count");
    return this.#mutate(data=>{
      const s=this.#session(data,profile,id),t=s.turns.find(t=>t.id===turnId);
      check(t?.status==="pending","Turn is no longer pending");
      if(status==="complete"){check(nonblank(text,LIMITS.assistant),"Missing or oversized response");check(error===null,"Invalid success receipt");}
      else{check(errors.has(error),"Invalid error category");text="";}
      Object.assign(t,{status,assistant:text,chunks,error,finished:Math.max(Date.now(),t.started)});return t;
    });
  }
}
module.exports={SessionJournal,LIMITS};
