import {performance,monitorEventLoopDelay} from "node:perf_hooks";
// In-memory bounded telemetry; no raw commands, file paths, content or identities.
export function createTeamPerformance({sampleLimit=256,monitor=true}={}){
  if(!Number.isInteger(sampleLimit)||sampleLimit<16||sampleLimit>4096)throw new Error("Invalid performance sample limit");
  const metrics=new Map(),allowed=new Set(["control","guard","execution","queue","poolWait","poolCreate","poolClose","dashboard","provision","poll","authority","authorityResolve","appServerStart","appServerClose","sandboxExec","workspaceCapture","workspaceQueue","telemetryFailure"]);
  const lag=monitor?monitorEventLoopDelay({resolution:20}):null;
  lag?.enable();
  const cpuStart=process.cpuUsage(),started=performance.now();
  function record(stage,ms){
    if(!allowed.has(stage)||!Number.isFinite(ms)||ms<0)return;
    let m=metrics.get(stage);
    if(!m){m={samples:[],count:0,sum:0,max:0};metrics.set(stage,m);}
    m.count++;m.sum+=ms;m.max=Math.max(m.max,ms);
    m.samples[(m.count-1)%sampleLimit]=ms;
  }
  function round(n){return Math.round(n*100)/100;}
  return {
    record,
    async measure(stage,fn){const t=performance.now();try{return await fn();}finally{record(stage,performance.now()-t);}},
    snapshot(){
      const stages={};
      for(const [key,m] of metrics){
        const sorted=[...m.samples].sort((a,b)=>a-b),p=q=>round(sorted[Math.max(0,Math.ceil(sorted.length*q)-1)]);
        stages[key]={count:m.count,sampleCount:sorted.length,p50:p(.5),p95:p(.95),p99:p(.99),max:round(m.max),mean:round(m.sum/m.count)};
      }
      const mem=process.memoryUsage(),cpu=process.cpuUsage(cpuStart),elapsed=performance.now()-started;
      return {stages,process:{rssBytes:mem.rss,heapUsedBytes:mem.heapUsed,cpuMeanPercent:elapsed>0?round((cpu.user+cpu.system)/1000/elapsed*100):0,eventLoopP95Ms:lag&&lag.count?round(lag.percentile(95)/1e6):null,uptimeMs:Math.round(elapsed)},scope:"Rootbound process only; excludes ChatGPT, browser, tunnel and child-process resource usage"};
    },
    close(){lag?.disable();},
  };
}
