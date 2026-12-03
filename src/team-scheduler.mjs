// Runtime-global FIFO admission. Legacy mode keeps the original fail-fast limit.
export function createCommandScheduler({concurrency=1,queueLimit=0}={}) {
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>4||
     !Number.isInteger(queueLimit)||queueLimit<0||queueLimit>64) throw new Error("Invalid command scheduler limits");
  let active=0,closed=false;
  const queue=[];
  function lease() {
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      const next=queue.shift();
      if(next){next.detach();next.resolve(lease());}
      else active--;
    };
  }
  function limitError() {
    const error=new Error(`bridge concurrency limit reached (${concurrency})`);
    error.code="BRIDGE_CONCURRENCY_LIMIT";
    error.category="transient";
    error.retryable=true;
    error.nextActions=["Retry after the active command finishes or use command_start for long-running work."];
    return error;
  }
  return {
    async acquire({signal}={}) {
      if(closed)throw new Error("Command scheduler is closed");
      if(signal?.aborted)throw signal.reason??new Error("Request cancelled");
      if(active<concurrency){active++;return lease();}
      if(queue.length>=queueLimit)throw limitError();
      return new Promise((resolve,reject)=>{
        const waiter={resolve,reject,detach:()=>signal?.removeEventListener("abort",cancel)};
        function cancel(){
          const index=queue.indexOf(waiter);
          if(index>=0){queue.splice(index,1);waiter.detach();reject(signal.reason??new Error("Request cancelled"));}
        }
        queue.push(waiter);
        signal?.addEventListener("abort",cancel,{once:true});
      });
    },
    snapshot(){return {concurrency,active,queued:queue.length,queueLimit};},
    close(){
      closed=true;
      for(const waiter of queue.splice(0)){waiter.detach();waiter.reject(new Error("Command scheduler is closed"));}
    },
  };
}
