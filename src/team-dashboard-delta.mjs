import {createHash} from "node:crypto";
const sections=["team","members","setup","capacity","detail","modelTurnStarted"];
const hash=value=>createHash("sha256").update(JSON.stringify(value??null)).digest("hex");
// Client-supplied versions are hints only. Access is checked and authoritative
// state rebuilt before calculating a delta; no cross-session snapshot cache.
export function dashboardDelta(snapshot,known=null){
  const versions={sections:Object.fromEntries(sections.map(key=>[key,hash(snapshot[key])])),tasks:Object.fromEntries(snapshot.tasks.map(t=>[t.id,hash(t)]))};
  if(!known)return {...snapshot,versions};
  const patch={};
  for(const key of sections)if(known.sections?.[key]!==versions.sections[key])patch[key]=snapshot[key]??null;
  const upserts=snapshot.tasks.filter(t=>known.tasks?.[t.id]!==versions.tasks[t.id]);
  const removals=Object.keys(known.tasks??{}).filter(id=>!Object.hasOwn(versions.tasks,id));
  if(upserts.length||removals.length){patch.taskUpserts=upserts;patch.taskRemovals=removals;patch.taskOrder=snapshot.tasks.map(t=>t.id);}
  return {delta:true,teamId:snapshot.team.id,patch,versions,events:snapshot.events,nextCursor:snapshot.nextCursor,hasMore:snapshot.hasMore,at:snapshot.at};
}
