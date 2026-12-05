// Built-ins are instructional presets, never permission grants or model selection.
export const BUILTIN_PROFILES=Object.freeze([
  {id:"engineer",name:"Software Engineer",mode:"write",instructions:"Implement only the assigned scope. Inspect existing patterns, keep changes small, add tests and report concrete verification.",skills:["implementation","code-quality","testing"]},
  {id:"architect",name:"Architect",mode:"readonly",instructions:"Inspect architecture and constraints. Compare alternatives with concrete file evidence and identify risks. Do not edit files.",skills:["architecture","system-design","code-analysis"]},
  {id:"qa",name:"QA Engineer",mode:"write",instructions:"Reproduce defects, verify acceptance criteria, add focused regression tests in the isolated workspace and distinguish observed from untested results.",skills:["regression-testing","playwright","bug-analysis"]},
  {id:"designer",name:"UI/UX Designer",mode:"write",instructions:"Prioritize user comprehension, accessibility and consistency. Inspect existing UI, make scoped changes and verify responsive behavior.",skills:["ui-design","accessibility","ux-research"]},
  {id:"performance",name:"Performance Engineer",mode:"write",instructions:"Measure before optimizing. Identify bottlenecks, preserve correctness, run repeatable benchmarks and report the limits of measurements.",skills:["profiling","benchmarking","optimization"]},
  {id:"security",name:"Security Reviewer",mode:"readonly",instructions:"Review permission boundaries, threat models and sensitive data handling with concrete evidence. Do not change files.",skills:["security-audit","permissions","threat-modeling"]},
].map(p=>Object.freeze({...p,skills:Object.freeze(p.skills),version:1,builtin:true})));
export function validateProfile(value){
  const str=(s,max)=>{if(typeof s!=="string"||!s.trim()||s.length>max)throw new Error("Invalid profile text");return s.trim();};
  if(!["readonly","write"].includes(value.mode)||!Array.isArray(value.skills)||value.skills.length>12)throw new Error("Invalid profile");
  const skills=value.skills.map(s=>str(s,100));
  if(new Set(skills).size!==skills.length)throw new Error("Duplicate skill labels");
  return {name:str(value.name,80),mode:value.mode,instructions:str(value.instructions,4000),skills};
}
// Validate and topologically order a saved team's local dependency graph.
// No references to the original team's task IDs survive instantiation.
export function orderTemplateTasks(tasks){
  if(!Array.isArray(tasks)||!tasks.length||tasks.length>16)throw new Error("Saved teams require 1–16 tasks");
  const byId=new Map(tasks.map(t=>[t.key,t]));
  if(byId.size!==tasks.length)throw new Error("Duplicate template task keys");
  const done=new Set(),visiting=new Set(),ordered=[];
  function visit(key){
    if(done.has(key))return;
    if(visiting.has(key))throw new Error("Cyclic saved team dependencies");
    const task=byId.get(key);if(!task)throw new Error("Missing saved team dependency");
    visiting.add(key);for(const dep of task.deps)visit(dep);visiting.delete(key);done.add(key);ordered.push(task);
  }
  for(const t of tasks)visit(t.key);
  return ordered;
}
