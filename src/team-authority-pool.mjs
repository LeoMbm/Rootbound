import { realpath } from "node:fs/promises";
import { performance } from "node:perf_hooks";

// Capacity counts reserved roots (including a replacement whose victim is
// closing). No asynchronous lifecycle work runs under a global pool lock.
export function createTeamAuthorityPool({base,create,limit=5,onTiming=()=>{}}) {
  if(!base||typeof create!=="function"||!Number.isInteger(limit)||limit<1||limit>16)throw new Error("Invalid authority pool");
  const entries=new Map(),waiters=new Set(),retiring=new Map();
  let closed=false,closing=null,created=0,evictions=0,hits=0,misses=0,failed=0;
  function notify(){for(const wake of waiters)wake();waiters.clear();}
  function timing(stage,start){try{onTiming(stage,performance.now()-start);}catch{}}
  function reserve(root,victim){
    const entry={active:0,state:"starting",executor:null,ready:null};
    if(victim){entries.delete(victim[0]);evictions++;}
    entries.set(root,entry);
    entry.ready=Promise.resolve().then(async()=>{
      try{
        if(victim){const start=performance.now();try{await victim[1].executor.close();}finally{retiring.delete(victim[0]);timing("poolClose",start);notify();}}
        if(closed)throw new Error("Authority pool is closed");
        const start=performance.now();
        try{entry.executor=await create(root);created++;}finally{timing("poolCreate",start);}
        entry.state="ready";
        return entry.executor;
      }catch(error){
        failed++;
        if(entries.get(root)===entry)entries.delete(root);
        throw error;
      }finally{notify();}
    });
    if(victim)retiring.set(victim[0],entry.ready);
    // Reservation failures are observed by all interested callers; avoid an
    // unhandled rejection if shutdown wins before a caller awaits the entry.
    entry.ready.catch(()=>{});
    return entry;
  }
  async function acquire(cwd){
    const root=await realpath(cwd??base.defaultCwd);
    for(;;){
      if(closed)throw new Error("Authority pool is closed");
      const retirement=retiring.get(root);
      if(retirement){await retirement.catch(()=>{});continue;}
      let entry=entries.get(root);
      if(entry)hits++;
      else{
        let victim=null;
        if(entries.size>=limit){
          victim=[...entries].find(([,e])=>e.active===0&&e.state==="ready");
          if(!victim){await new Promise(resolve=>waiters.add(resolve));continue;}
        }
        misses++;entry=reserve(root,victim);
      }
      entry.active++;
      entries.delete(root);entries.set(root,entry);
      try{
        await entry.ready;
        if(closed)throw new Error("Authority pool is closed");
        return entry;
      }catch(error){entry.active--;notify();throw error;}
    }
  }
  async function invoke(method,input={},callback){
    const start=performance.now(),entry=await acquire(input.cwd);
    timing("poolWait",start);
    try{return await entry.executor[method](input,...(callback?[callback]:[]));}
    finally{entry.active--;notify();}
  }
  return {
    get codexVersion(){return base.codexVersion;},
    get defaultCwd(){return base.defaultCwd;},
    get profileOverride(){return base.profileOverride;},
    validate(...args){return base.validate(...args);},
    resolveAuthority(input){return invoke("resolveAuthority",input);},
    exec(input){return invoke("exec",input);},
    withAuthority(input,callback){return invoke("withAuthority",input,callback);},
    snapshot(){return {limit,roots:entries.size,starting:[...entries.values()].filter(e=>e.state==="starting").length,active:[...entries.values()].reduce((n,e)=>n+e.active,0),waiting:waiters.size,created,evictions,hits,misses,failed};},
    close(){
      if(closing)return closing;
      closed=true;notify();
      closing=Promise.allSettled([...entries.values()].map(async e=>{
        try{const executor=await e.ready;await executor.close();}catch{}
      })).then(()=>{entries.clear();});
      return closing;
    },
  };
}
