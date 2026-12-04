import {performance} from "node:perf_hooks";
// Fair admission across workspace keys. One explicitly reserved read lane
// keeps inspection responsive when all ordinary slots are occupied by long jobs.
export function createCommandScheduler({concurrency=1,queueLimit=0,reserveRead=0,onTiming=()=>{}}={}) {
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>4||
     !Number.isInteger(queueLimit)||queueLimit<0||queueLimit>64||
     ![0,1].includes(reserveRead)) throw new Error("Invalid command scheduler limits");
  let active=0,longActive=0,reserved=0,closed=false,lastKey=null;
  const queue=[];
  function lane(kind){
    if(active<concurrency)return "normal";
    if(kind==="read"&&longActive>0&&reserved<reserveRead)return "reserved";
    return null;
  }
  function timing(start){try{onTiming("queue",performance.now()-start);}catch{}}
  function lease(kind,which,key){
    if(which==="reserved")reserved++;else{active++;if(kind==="long")longActive++;}
    lastKey=key;
    let released=false;
    return ()=>{
      if(released)return;released=true;
      if(which==="reserved")reserved--;else{active--;if(kind==="long")longActive--;}
      dispatch();
    };
  }
  function dispatch(){
    while(!closed&&queue.length){
      const eligible=[];
      const seen=new Set();
      for(let i=0;i<queue.length;i++){
        const w=queue[i];if(seen.has(w.key))continue;seen.add(w.key);
        const which=lane(w.kind);if(which)eligible.push({i,which,w});
      }
      const next=eligible.find(e=>e.w.key!==lastKey)??eligible[0];
      if(!next)return;
      const {i,which,w}=next;queue.splice(i,1);w.detach();timing(w.start);
      w.resolve(lease(w.kind,which,w.key));
    }
  }
  function limitError(){
    const error=new Error("Rootbound execution queue is full ("+concurrency+" normal slots)");
    error.code="BRIDGE_CONCURRENCY_LIMIT";error.category="transient";error.retryable=true;
    error.nextActions=["Retry after an active operation finishes. Coordination and command polling remain available."];
    return error;
  }
  return {
    async acquire({signal,key=null,kind="short"}={}) {
      if(closed)throw new Error("Command scheduler is closed");
      if(signal?.aborted)throw signal.reason??new Error("Request cancelled");
      if(!["read","short","long"].includes(kind))throw new Error("Unknown execution lane");
      const start=performance.now(),which=lane(kind);
      if(!queue.length&&which){timing(start);return lease(kind,which,key);}
      if(queue.length>=queueLimit)throw limitError();
      return new Promise((resolve,reject)=>{
        const waiter={resolve,reject,key,kind,start,detach:()=>signal?.removeEventListener("abort",cancel)};
        function cancel(){
          const i=queue.indexOf(waiter);
          if(i>=0){queue.splice(i,1);waiter.detach();reject(signal.reason??new Error("Request cancelled"));dispatch();}
        }
        queue.push(waiter);
        signal?.addEventListener("abort",cancel,{once:true});dispatch();
      });
    },
    snapshot(){return {concurrency,active,queued:queue.length,queueLimit,...(reserveRead?{longActive,reservedReads:reserved,reserveRead}: {})};},
    close(){closed=true;for(const w of queue.splice(0)){w.detach();w.reject(new Error("Command scheduler is closed"));}},
  };
}
