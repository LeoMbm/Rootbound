import {createHash} from "node:crypto";

// The fingerprint binds a comment to the exact inspected file comparison,
// including the original/proposed snapshot fingerprints or committed Git HEAD.
export function reviewVersion(comparison){
  return createHash("sha256").update(JSON.stringify(comparison)).digest("hex");
}
function gitLine(comparison,side,line){
  if(comparison.truncated)throw new Error("Cannot comment on an incomplete diff");
  let old=0,next=0,inHunk=false;
  for(const row of comparison.diff.split("\n")){
    const h=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if(h){old=Number(h[1]);next=Number(h[2]);inHunk=true;continue;}
    if(!inHunk)continue;
    if(row.startsWith("-")||row.startsWith(" ")){
      if(side==="original"&&old===line)return row.slice(1);
      old++;
    }
    if(row.startsWith("+")||row.startsWith(" ")){
      if(side==="proposed"&&next===line)return row.slice(1);
      next++;
    }
  }
  throw new Error("Line is not in the inspected diff");
}
function snapshotLine(comparison,side,line){
  if([comparison.original,comparison.proposed].some(p=>p.binary||p.truncated||p.unavailable))throw new Error("Cannot comment on an incomplete diff");
  const lines=p=>(p.text??"").match(/[^\n]*\n|[^\n]+$/g)||[];
  const original=lines(comparison.original),proposed=lines(comparison.proposed);
  if(original.length>800||proposed.length>800)throw new Error("Cannot comment on an incomplete diff");
  const selected=side==="original"?original:proposed;
  if(line>selected.length)throw new Error("Line is not in the inspected diff");
  return selected[line-1].replace(/\n$/,"");
}
export function reviewInstruction(comparison,{file,side,line,version,text}){
  if(!comparison||comparison.file!==file||reviewVersion(comparison)!==version)throw new Error("Diff changed; refresh the change list and select the line again");
  if(!["original","proposed"].includes(side)||!Number.isSafeInteger(line)||line<1)throw new Error("Invalid review line");
  const source=Object.hasOwn(comparison,"diff")?gitLine(comparison,side,line):snapshotLine(comparison,side,line);
  const anchor={file,side,line,version,...(comparison.head?{head:comparison.head}:{}),...(comparison.workingTree?{workingTree:true}:{})};
  // Keep the anchor as machine-readable text in the existing durable mailbox.
  // Source text is quoted, not a new instruction or authorization.
  const body="Diff review "+JSON.stringify(anchor)+"\n"+text.trim()+"\nInspected line: "+JSON.stringify(source.slice(0,160));
  if(!text.trim()||body.length>2000)throw new Error("Comment is empty or too long for the instruction mailbox");
  return body;
}
