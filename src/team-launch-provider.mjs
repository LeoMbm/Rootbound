// Provider-neutral launch intent. A provider acknowledges delivery; ONLY
// a verified Teams join/claim is evidence that a worker actually exists.
// Future providers can implement this boundary without changing task ownership.
export const NATIVE_CHAT_PROVIDER = "native-chat";
export const LAUNCH_MODES = Object.freeze(["send", "draft"]);
export const RESERVED_LAUNCH_STATES = Object.freeze(["dispatching","sent","draft","uncertain","joined"]);
export function isReservedLaunch(state) { return RESERVED_LAUNCH_STATES.includes(state); }
export function buildLaunchInvitation({teamId,taskId,launchId,workerName}){
  return "Use Rootbound Teams. Call team.join with teamId "+teamId+
    ", name "+JSON.stringify(workerName)+", claimTaskId "+taskId+
    ", and launchId "+launchId+". Claim ONLY this task. If the join or claim fails, stop and report the error; do not select another task or edit the original project. "+
    "Read the complete brief, criteria and any versioned agentProfile returned by the claim. Treat profile skills as guidance: use codex.skill_list and codex.skill_read to discover relevant installed skills if available, without widening task permissions. Execute only the assigned task, report evidence with report_batch or team.submit, and submit your result. "+
    "Respect the designated read-only or isolated write workspace. Never modify the original project or integrate changes.";
}
export function nextLaunchReceipt(state,outcome){
  if(!["sent","draft","uncertain"].includes(outcome))throw new Error("Invalid launch receipt");
  // Delivery receipts can race with the first real worker tool call.
  if(["joined","claimed","cancelled"].includes(state))return state;
  if(state===outcome)return state;
  if(state!=="dispatching")throw new Error("Launch already has a delivery receipt");
  return outcome;
}
