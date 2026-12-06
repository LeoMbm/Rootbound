import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { createEditMutationJournal } from "./edit-mutations.mjs";
import { decodeCursor, encodeCursor } from "./pagination.mjs";
import { projectRefForRoot } from "./project-registry.mjs";
import { isSensitivePath } from "./secret-boundaries.mjs";
import { typedToolResponse } from "./tool-errors.mjs";
import { withAuthorityLease } from "./authority-lease.mjs";

const require = createRequire(import.meta.url);
const z = require("zod/v4");
const DEFAULT_PER_FILE_CHARS = 50_000;
const MAX_PER_FILE_CHARS = 200_000;
const DEFAULT_TOTAL_CHARS = 200_000;
const MAX_TOTAL_CHARS = 500_000;
const MAX_PRECISE_EDIT_CHARS = 64_000;
const READ_BATCH_MAX_FILES = 8;
const READ_BATCH_MAX_SOURCE_BYTES = 256 * 1024;
const bindingRefSchema = z.string().regex(/^binding_[0-9a-f-]{36}$/i).optional();
const rescueRefSchema = z.string().regex(/^rescue_[0-9a-f-]{36}$/i).optional();
const mutationIdSchema = z.string().regex(/^mutation_[0-9a-f-]{36}$/i);
const READ_FILE_SCRIPT = "const fs=require('node:fs');process.stdout.write(fs.readFileSync(process.argv[1]));";
const READ_FILES_BATCH_SCRIPT = "const fs=require('node:fs');const paths=JSON.parse(Buffer.from(process.argv[1],'base64').toString('utf8'));process.stdout.write(JSON.stringify({texts:paths.map((p)=>fs.readFileSync(p,'utf8'))}));";
const PRECISE_EDIT_SCRIPT = `
const fs=require('node:fs');
const crypto=require('node:crypto');
const p=process.argv[1];
const expectedSha=process.argv[2];
const expectedCount=Number(process.argv[3]);
const oldText=Buffer.from(process.argv[4],'base64').toString('utf8');
const newText=Buffer.from(process.argv[5],'base64').toString('utf8');
const before=fs.readFileSync(p);
const beforeSha=crypto.createHash('sha256').update(before).digest('hex');
if(beforeSha!==expectedSha){console.error('precise edit refused: file changed after validation and before write');process.exit(12);}
const text=before.toString('utf8');
let count=0, offset=0;
while(true){const i=text.indexOf(oldText,offset);if(i<0)break;count++;offset=i+oldText.length;}
if(count!==expectedCount){console.error('precise edit refused: expectedText occurrence count changed before write');process.exit(13);}
const next=text.split(oldText).join(newText);
fs.writeFileSync(p,next,'utf8');
`;

export function registerConstructionTools(server, { authorityExecutor, continuityState = null, stateStore = null, rescueManager = null, getSessionKey = null }) {
  if (!authorityExecutor) return;
  const mutationJournal = stateStore ? createEditMutationJournal({ store: stateStore, authorityExecutor }) : null;

  server.registerTool("codex.read_many", {
    title: "Read Multiple Authorized Project Files",
    description: "Read UTF-8 files inside the requested effective cwd through the authorized Codex sandbox with request-bound pagination. Sensitive files such as .env/private keys/credentials require allowSensitive=true. If a page ends inside a file, nextCursor resumes at the exact character offset and refuses to continue if that file changed in between. No Codex model turn is started.",
    inputSchema: z.object({
      paths: z.array(z.string().min(1).max(32_768)).min(1).max(20),
      cwd: z.string().min(1).max(32_768).optional(),
      maxCharsPerFile: z.number().int().min(1_000).max(MAX_PER_FILE_CHARS).default(DEFAULT_PER_FILE_CHARS),
      maxTotalChars: z.number().int().min(1_000).max(MAX_TOTAL_CHARS).default(DEFAULT_TOTAL_CHARS),
      cursor: z.string().max(2_048).optional(),
      allowSensitive: z.boolean().default(false),
      rescueRef: rescueRefSchema,
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input, ctx) => typedToolResponse(async () => {
    const resolved = rescueManager && getSessionKey
      ? rescueManager.resolveBinding({ sessionKey: getSessionKey(ctx), cwd: input.cwd, rescueRef: input.rescueRef })
      : { bindingRef: null, rescue: null, implicit: false };
    const scoped = resolved.bindingRef && continuityState ? continuityState.assertCwd(resolved.bindingRef, input.cwd) : null;
    const { rescueRef: _rescueRef, ...readInput } = input;
    return readManyAuthorized({ authorityExecutor, ...readInput, cwd: scoped?.targetCwd ?? input.cwd });
  }, { operation: "read_many" }));

  server.registerTool("codex.precise_edit", {
    title: "Guarded Precise Project Edit",
    description: "Apply one guarded exact-text edit through official Codex command/exec under the resolved write permission profile. Successful non-sensitive edits return a mutationId that can be safely undone/redone while hashes still match. Sensitive canonical paths such as .env/private keys are never snapshotted into the undo journal and do not return surrounding preview excerpts. No Codex model turn is started.",
    inputSchema: z.object({
      path: z.string().min(1).max(32_768),
      expectedText: z.string().min(1).max(MAX_PRECISE_EDIT_CHARS),
      replacementText: z.string().max(MAX_PRECISE_EDIT_CHARS),
      expectedOccurrences: z.number().int().min(1).max(100).default(1),
      expectedSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
      cwd: z.string().min(1).max(32_768).optional(),
      previewOnly: z.boolean().default(false),
      rescueRef: rescueRefSchema,
      bindingRef: bindingRefSchema,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ bindingRef, rescueRef, ...input }, ctx) => typedToolResponse(async () => {
    const resolved = rescueManager && getSessionKey
      ? rescueManager.resolveBinding({ sessionKey: getSessionKey(ctx), cwd: input.cwd, explicitBindingRef: bindingRef, rescueRef })
      : { bindingRef: bindingRef ?? null, rescue: null, implicit: false };
    const effectiveBindingRef = resolved.bindingRef;
    if (resolved.rescue && !input.previewOnly) await rescueManager.assertNoDrift(resolved.rescue);
    const scoped = effectiveBindingRef && continuityState ? continuityState.assertCwd(effectiveBindingRef, input.cwd) : null;
    const effectiveCwd = scoped?.targetCwd ?? input.cwd ?? resolved.rescue?.projectRoot;
    const rescueBefore = resolved.rescue && !input.previewOnly
      ? await rescueManager.captureSnapshots(resolved.rescue, [path.resolve(effectiveCwd ?? resolved.rescue.projectRoot, input.path)])
      : null;
    const requestedSensitive = isSensitivePath(input.path);
    let result;
    try {
      result = await preciseEditAuthorized({
        authorityExecutor,
        ...input,
        cwd: effectiveCwd,
        captureSnapshot: Boolean(mutationJournal && !input.previewOnly && !requestedSensitive),
      });
    } catch (error) {
      if (resolved.rescue && rescueBefore) {
        try { await rescueManager.recordSnapshotsAfter(resolved.rescue, { operation: "precise_edit_failed", before: rescueBefore }); }
        catch { rescueManager.markRollbackPartial(resolved.rescue, "precise_edit_failed_snapshot_unknown"); }
      }
      throw error;
    }
    const { mutationSnapshot, ...publicResult } = result;
    const sensitive = requestedSensitive || isSensitivePath(publicResult.path);
    let mutationId = null;
    if (mutationJournal && mutationSnapshot && publicResult.changed && !sensitive) {
      const root = publicResult.cwd;
      let project = stateStore.getProjectByRoot(root);
      if (!project) {
        const at = Date.now();
        project = stateStore.upsertProject({ projectRef: projectRefForRoot(root), root, gitRoot: null, name: path.basename(root), trusted: true, createdAt: at, updatedAt: at, lastConnectedAt: at });
      }
      const mutation = mutationJournal.record({ projectRef: project.projectRef, bindingRef: effectiveBindingRef, cwd: publicResult.cwd, path: publicResult.path, beforeSha256: publicResult.beforeSha256, afterSha256: publicResult.afterSha256, beforeText: mutationSnapshot.beforeText, afterText: mutationSnapshot.afterText });
      mutationId = mutation.mutationId;
      stateStore.recordEvent({ projectRef: project.projectRef, bindingRef: effectiveBindingRef, kind: "edit.recorded", payload: { mutationId, path: publicResult.path }, createdAt: Date.now() });
    }
    if (effectiveBindingRef && continuityState && !publicResult.previewOnly) continuityState.record(effectiveBindingRef, { kind: "edit", path: publicResult.path, cwd: publicResult.cwd, status: "applied", changed: publicResult.changed, previewOnly: false });
    const updatedRescue = resolved.rescue && rescueBefore
      ? await rescueManager.recordSnapshotsAfter(resolved.rescue, { operation: "precise_edit", before: rescueBefore })
      : resolved.rescue;
    return {
      ...publicResult,
      ...(mutationId ? { mutationId, undoAvailable: true } : {}),
      ...(!mutationId && sensitive && !publicResult.previewOnly ? { undoAvailable: false, undoUnavailableReason: "sensitive_path" } : {}),
      ...(effectiveBindingRef ? { continuityJournaled: !publicResult.previewOnly } : {}),
      ...(resolved.implicit && updatedRescue ? { rescueSession: rescueManager.publicSession(updatedRescue) } : {}),
    };
  }, { operation: "precise_edit" }));

  if (mutationJournal) {
    server.registerTool("codex.edit_undo", {
      title: "Undo Guarded Precise Edit",
      description: "Undo one recorded precise_edit by mutationId. Rootbound verifies the current file SHA still equals the recorded after-hash before restoring the exact previous UTF-8 content through the authorized sandbox. Refuses on conflicts; does not use git reset or start a model turn.",
      inputSchema: z.object({ mutationId: mutationIdSchema }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async ({ mutationId }) => typedToolResponse(async () => {
      const before = mutationJournal.get(mutationId);
      const rescue = before?.bindingRef && rescueManager ? rescueManager.activeByBinding(before.bindingRef) : null;
      if (rescue) await rescueManager.assertNoDrift(rescue);
      const result = await mutationJournal.undo(mutationId);
      const updatedRescue = rescue
        ? await rescueManager.refreshExpected(rescueManager.markRollbackPartial(rescue, "edit_undo_redo_used"), { rollbackSafe: false, reason: "edit_undo_redo_used" })
        : null;
      return { ...publicMutation(result), ...(updatedRescue ? { rescueSession: rescueManager.publicSession(updatedRescue) } : {}) };
    }, { operation: "edit_undo" }));
    server.registerTool("codex.edit_redo", {
      title: "Redo Guarded Precise Edit",
      description: "Redo one previously undone precise_edit by mutationId. Rootbound verifies the current file SHA still equals the recorded before-hash before restoring the exact after-content through the authorized sandbox.",
      inputSchema: z.object({ mutationId: mutationIdSchema }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async ({ mutationId }) => typedToolResponse(async () => {
      const before = mutationJournal.get(mutationId);
      const rescue = before?.bindingRef && rescueManager ? rescueManager.activeByBinding(before.bindingRef) : null;
      if (rescue) await rescueManager.assertNoDrift(rescue);
      const result = await mutationJournal.redo(mutationId);
      const updatedRescue = rescue
        ? await rescueManager.refreshExpected(rescueManager.markRollbackPartial(rescue, "edit_undo_redo_used"), { rollbackSafe: false, reason: "edit_undo_redo_used" })
        : null;
      return { ...publicMutation(result), ...(updatedRescue ? { rescueSession: rescueManager.publicSession(updatedRescue) } : {}) };
    }, { operation: "edit_redo" }));
  }
}

export async function readManyAuthorized({ authorityExecutor, paths, cwd, maxCharsPerFile = DEFAULT_PER_FILE_CHARS, maxTotalChars = DEFAULT_TOTAL_CHARS, cursor = null, allowSensitive = false }) {
  return withAuthorityLease(authorityExecutor, { cwd, access: "readOnly" }, async (authority) => {
    const effectiveCwd = await realpath(authority.effectiveCwd);
    const root = await canonicalRoot(authority);
    const signatureInput = { paths, cwd: effectiveCwd, maxCharsPerFile, allowSensitive };
    const state = decodeCursor(cursor, "read_many", signatureInput) ?? { pathIndex: 0, charOffset: 0, fileSha: null };
    if (!Number.isInteger(state.pathIndex) || state.pathIndex < 0 || state.pathIndex >= paths.length || !Number.isInteger(state.charOffset) || state.charOffset < 0) throw paginationError("Pagination cursor contains an invalid file position.", "PAGINATION_CURSOR_INVALID");

    let remaining = maxTotalChars;
    const files = [];
    let nextCursor = null;
    let index = state.pathIndex;
    outer: while (index < paths.length && remaining > 0) {
      const batch = [];
      let estimatedRemaining = remaining;
      let sourceBytes = 0;
      for (let candidateIndex = index; candidateIndex < paths.length; candidateIndex += 1) {
        const requestedPath = paths[candidateIndex];
        if (!allowSensitive && isSensitivePath(requestedPath)) throw sensitiveReadError(requestedPath);
        const target = await canonicalExistingFile({ requestedPath, cwd: effectiveCwd, root: effectiveCwd });
        if (!allowSensitive && isSensitivePath(target)) throw sensitiveReadError(target);
        const info = await stat(target);
        if (batch.length > 0 && (batch.length >= READ_BATCH_MAX_FILES || sourceBytes + info.size > READ_BATCH_MAX_SOURCE_BYTES)) break;
        batch.push({ index: candidateIndex, requestedPath, target });
        sourceBytes += info.size;
        const mayEndPage = info.size >= maxCharsPerFile || info.size >= estimatedRemaining;
        if (mayEndPage) break;
        estimatedRemaining -= info.size;
      }
      if (!batch.length) throw new Error("read_many could not build a readable file batch");
      const texts = authority.nativeLease === true && batch.length > 1
        ? await readTextsViaLeaseBatch({ authority, targets: batch.map((entry) => entry.target) })
        : await readTextsViaLeaseSequential({ authority, targets: batch.map((entry) => entry.target) });

      for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
        const entry = batch[batchIndex];
        const text = texts[batchIndex];
        const buffer = Buffer.from(text, "utf8");
        const fileSha = sha256(buffer);
        const start = entry.index === state.pathIndex ? state.charOffset : 0;
        if (entry.index === state.pathIndex && state.fileSha && state.fileSha !== fileSha) throw paginationError(`Cannot continue read_many because ${entry.target} changed after the previous page.`, "PAGINATION_SOURCE_CHANGED");
        if (start > text.length) throw paginationError(`Pagination offset exceeds current file length: ${entry.target}`, "PAGINATION_SOURCE_CHANGED");
        const allowed = Math.max(0, Math.min(maxCharsPerFile, remaining, text.length - start));
        const returnedText = text.slice(start, start + allowed);
        const nextOffset = start + returnedText.length;
        files.push({ requestedPath: entry.requestedPath, path: entry.target, text: returnedText, chars: text.length, offset: start, returnedChars: returnedText.length, truncated: nextOffset < text.length, byteLength: buffer.length, sha256: fileSha });
        remaining -= returnedText.length;
        index = entry.index + 1;
        if (nextOffset < text.length) {
          nextCursor = encodeCursor("read_many", signatureInput, { pathIndex: entry.index, charOffset: nextOffset, fileSha });
          break outer;
        }
        if (remaining === 0 && index < paths.length) {
          nextCursor = encodeCursor("read_many", signatureInput, { pathIndex: index, charOffset: 0, fileSha: null });
          break outer;
        }
      }
    }
    return { status: "ok", cwd: effectiveCwd, trustedAncestor: root, permissionProfile: ":read-only", allowSensitive, count: files.length, returnedChars: maxTotalChars - remaining, totalCharsLimit: maxTotalChars, files, hasMore: Boolean(nextCursor), nextCursor, modelTurnStarted: false };
  });
}

// Separate pagination contract for selective context retrieval. Unlike read_many,
// a partially covered file cannot starve the later requested files.
const BALANCED_FILE_BYTES=256*1024;
export function allocateBalancedChars(needs,total,maxPerFile){
  const caps=needs.map(n=>Math.min(n,maxPerFile)),out=caps.map(()=>0);
  let remaining=total,active=caps.map((_,i)=>i).filter(i=>caps[i]>0);
  while(remaining>0&&active.length){
    const share=Math.max(1,Math.floor(remaining/active.length));
    for(const i of active){
      const amount=Math.min(remaining,share,caps[i]-out[i]);
      out[i]+=amount;remaining-=amount;
      if(!remaining)break;
    }
    active=active.filter(i=>out[i]<caps[i]);
  }
  return out;
}
export async function readBalancedAuthorized({authorityExecutor,paths,cwd,maxCharsPerFile=20000,maxTotalChars=60000,cursor=null,signal}){
  if(!Array.isArray(paths)||paths.length<1||paths.length>5||!Number.isInteger(maxCharsPerFile)||maxCharsPerFile<1||maxCharsPerFile>20000||!Number.isInteger(maxTotalChars)||maxTotalChars<paths.length||maxTotalChars>60000)throw new Error("Invalid balanced read budget");
  return withAuthorityLease(authorityExecutor,{cwd,access:"readOnly"},async authority=>{
    const effectiveCwd=await realpath(authority.effectiveCwd),root=await canonicalRoot(authority);
    const signatureInput={paths,cwd:effectiveCwd,maxCharsPerFile,maxTotalChars};
    const state=decodeCursor(cursor,"context_read_v2",signatureInput);
    if(state&&(!Array.isArray(state.files)||state.files.length!==paths.length||state.files.some(row=>!row||!Number.isSafeInteger(row.offset)||row.offset<0||!/^[a-f0-9]{64}$/.test(row.sha256))))throw paginationError("Invalid balanced context cursor; restart context_read without it.","PAGINATION_CURSOR_INVALID");
    const targets=[],seen=new Set();
    for(const requestedPath of paths){
      signal?.throwIfAborted();
      if(isSensitivePath(requestedPath))throw sensitiveReadError(requestedPath);
      const target=await canonicalExistingFile({requestedPath,cwd:effectiveCwd,root:effectiveCwd});
      if(isSensitivePath(target))throw sensitiveReadError(target);
      if(seen.has(target))throw new Error("Context capture requires distinct file paths");
      seen.add(target);
      const info=await stat(target);
      if(info.size>BALANCED_FILE_BYTES)throw paginationError("Context capture file exceeds 256 KiB source cap: "+requestedPath+". Use a narrower native read.","CONTEXT_CAPTURE_SOURCE_LIMIT");
      targets.push({target,requestedPath,size:info.size});
    }
    // Read through the existing authorized lease. Bound each native batch's size,
    // keeping the exact full-file hash used to validate subsequent pages.
    const all=[];
    for(let i=0;i<targets.length;){
      signal?.throwIfAborted();
      const batch=[];let size=0;
      while(i<targets.length&&(batch.length===0||size+targets[i].size<=READ_BATCH_MAX_SOURCE_BYTES)){
        batch.push(targets[i]);size+=targets[i].size;i++;
      }
      const texts=authority.nativeLease===true&&batch.length>1
        ?await readTextsViaLeaseBatch({authority,targets:batch.map(x=>x.target)})
        :await readTextsViaLeaseSequential({authority,targets:batch.map(x=>x.target)});
      for(const [j,text] of texts.entries()){
        const entry=batch[j],buffer=Buffer.from(text,"utf8");
        if(buffer.length>BALANCED_FILE_BYTES)throw paginationError("Context capture source grew beyond its cap.","CONTEXT_CAPTURE_SOURCE_LIMIT");
        const hash=sha256(buffer),prior=state?.files[all.length],offset=prior?.offset??0;
        if(prior&&(prior.sha256!==hash||offset>text.length))throw paginationError("Context capture source changed: "+entry.requestedPath+". Restart without a cursor.","PAGINATION_SOURCE_CHANGED");
        all.push({...entry,text,hash,offset,byteLength:buffer.length});
      }
    }
    signal?.throwIfAborted();
    const allocations=allocateBalancedChars(all.map(x=>x.text.length-x.offset),maxTotalChars,maxCharsPerFile);
    const files=[],next=[];
    for(const [i,row] of all.entries()){
      // Do not split a Unicode surrogate pair between pages.
      let end=row.offset+allocations[i];
      if(end>row.offset&&end<row.text.length&&/[\uD800-\uDBFF]/.test(row.text[end-1])&&/[\uDC00-\uDFFF]/.test(row.text[end])){
        if(end-row.offset>1)end--;else if(allocations[i]===1)end=row.offset;
      }
      const text=row.text.slice(row.offset,end);
      files.push({requestedPath:row.requestedPath,path:row.target,text,chars:row.text.length,offset:row.offset,returnedChars:text.length,truncated:end<row.text.length,byteLength:row.byteLength,sha256:row.hash});
      next.push({offset:end,sha256:row.hash});
    }
    const hasMore=files.some(x=>x.truncated);
    if(hasMore&&files.every(x=>x.returnedChars===0))throw paginationError("Context capture budget cannot advance Unicode text.","CONTEXT_CAPTURE_INPUT_LIMIT");
    return {status:"ok",cwd:effectiveCwd,trustedAncestor:root,permissionProfile:":read-only",allowSensitive:false,count:files.length,returnedChars:files.reduce((n,x)=>n+x.returnedChars,0),totalCharsLimit:maxTotalChars,files,hasMore,nextCursor:hasMore?encodeCursor("context_read_v2",signatureInput,{files:next}):null,pagination:"balanced-v2",modelTurnStarted:false};
  });
}

export async function preciseEditAuthorized({ authorityExecutor, path: requestedPath, expectedText, replacementText, expectedOccurrences = 1, expectedSha256, cwd, previewOnly = false, captureSnapshot = false }) {
  return withAuthorityLease(authorityExecutor, { cwd, access: "inherit" }, async (authority) => {
    const effectiveCwd = await realpath(authority.effectiveCwd);
    const root = await canonicalRoot(authority);
    const target = await canonicalExistingFile({ requestedPath, cwd: effectiveCwd, root });
    assertWithinEffectiveCwd(effectiveCwd, target);
    const sensitiveTarget = isSensitivePath(target);
    const initial = await readTextViaLease({ authority, target, access: "readOnly" });
    const initialBuffer = Buffer.from(initial.text, "utf8");
    const beforeSha256 = sha256(initialBuffer);
    if (expectedSha256 && beforeSha256.toLowerCase() !== expectedSha256.toLowerCase()) throw new Error(`precise edit refused: expectedSha256 does not match current file ${target}`);
    const occurrenceCount = countOccurrences(initial.text, expectedText);
    if (occurrenceCount !== expectedOccurrences) throw new Error(`precise edit refused: expectedText occurs ${occurrenceCount} times, expected exactly ${expectedOccurrences}`);
    const nextText = replaceExactOccurrences(initial.text, expectedText, replacementText, expectedOccurrences);
    const afterBuffer = Buffer.from(nextText, "utf8");
    const afterSha256 = sha256(afterBuffer);
    const preview = sensitiveTarget ? { suppressed: true, reason: "sensitive_path" } : buildPreview(initial.text, nextText, expectedText);
    if (!previewOnly) {
      const edit = await authority.exec({ command: [process.execPath, "-e", PRECISE_EDIT_SCRIPT, target, beforeSha256, String(expectedOccurrences), Buffer.from(expectedText, "utf8").toString("base64"), Buffer.from(replacementText, "utf8").toString("base64")], access: "inherit", timeoutMs: 15_000 });
      if (edit.exitCode !== 0) throw new Error(`precise edit sandbox write failed: ${edit.stderr || `exit ${edit.exitCode}`}`);
      const written = await readTextViaLease({ authority, target, access: "readOnly" });
      const writtenSha256 = sha256(Buffer.from(written.text, "utf8"));
      if (writtenSha256 !== afterSha256) throw new Error("precise edit verification failed: written file hash does not match intended output");
    }
    const snapshotAllowed = captureSnapshot && !previewOnly && !sensitiveTarget;
    return { status: previewOnly ? "preview" : "applied", path: target, cwd: effectiveCwd, trustedAncestor: root, permissionProfile: authority.permissionProfile, occurrenceCount, beforeSha256, afterSha256, beforeBytes: initialBuffer.length, afterBytes: afterBuffer.length, changed: beforeSha256 !== afterSha256, previewOnly, preview, modelTurnStarted: false, ...(snapshotAllowed ? { mutationSnapshot: { beforeText: initial.text, afterText: nextText } } : {}) };
  });
}

function publicMutation(row) { return { mutationId: row.mutationId, projectRef: row.projectRef, path: row.path, cwd: row.cwd, beforeSha256: row.beforeSha256, afterSha256: row.afterSha256, status: row.status, action: row.action, modelTurnStarted: false }; }
async function readTextViaLease({ authority, target, access }) {
  const result = await authority.exec({ command: [process.execPath, "-e", READ_FILE_SCRIPT, target], access, timeoutMs: 10_000 });
  if (result.exitCode !== 0) throw new Error(`authorized file read failed: ${result.stderr || `exit ${result.exitCode}`}`);
  if (result.stdoutTruncated) throw new Error(`authorized file read exceeded command output cap: ${target}`);
  return { text: result.stdout };
}
async function readTextsViaLeaseBatch({ authority, targets }) {
  const payload = Buffer.from(JSON.stringify(targets), "utf8").toString("base64");
  const result = await authority.exec({
    command: [process.execPath, "-e", READ_FILES_BATCH_SCRIPT, payload],
    access: "readOnly",
    timeoutMs: 10_000,
  });
  if (result.exitCode === 0 && !result.stdoutTruncated) {
    try {
      const parsed = JSON.parse(result.stdout);
      if (Array.isArray(parsed?.texts) && parsed.texts.length === targets.length && parsed.texts.every((text) => typeof text === "string")) {
        return parsed.texts;
      }
    } catch {}
  }
  return readTextsViaLeaseSequential({ authority, targets });
}
async function readTextsViaLeaseSequential({ authority, targets }) {
  const texts = [];
  for (const target of targets) texts.push((await readTextViaLease({ authority, target, access: "readOnly" })).text);
  return texts;
}
async function canonicalRoot(authority) { const candidate = authority?.trustedAncestor ?? authority?.effectiveCwd; if (!candidate) throw new Error("authorized construction tool requires a trusted Codex root"); return realpath(candidate); }
async function canonicalExistingFile({ requestedPath, cwd, root }) { const canonicalCwd = await realpath(cwd); const canonicalScope = await realpath(root); const resolved = path.resolve(canonicalCwd, requestedPath); const target = await realpath(resolved); const relative = path.relative(canonicalScope, target); if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`authorized construction tool refused path outside scope: ${target}`); const info = await stat(target); if (!info.isFile()) throw new Error(`target is not a regular file: ${target}`); return target; }
function assertWithinEffectiveCwd(cwd, target) { const relative = path.relative(cwd, target); if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`precise edit refused path outside effective cwd: ${target}`); }
function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function countOccurrences(text, needle) { let count = 0; let offset = 0; while (true) { const index = text.indexOf(needle, offset); if (index < 0) return count; count += 1; offset = index + needle.length; } }
function replaceExactOccurrences(text, needle, replacement, count) { let output = ""; let offset = 0; for (let i = 0; i < count; i += 1) { const index = text.indexOf(needle, offset); output += text.slice(offset, index) + replacement; offset = index + needle.length; } return output + text.slice(offset); }
function buildPreview(before, after, needle) { const index = before.indexOf(needle); const radius = 240; const beforeStart = Math.max(0, index - radius); const beforeEnd = Math.min(before.length, index + needle.length + radius); const afterIndex = Math.max(0, Math.min(after.length, index)); const afterEnd = Math.min(after.length, afterIndex + Math.max(needle.length, 1) + radius * 2); return { beforeExcerpt: before.slice(beforeStart, beforeEnd), afterExcerpt: after.slice(Math.max(0, afterIndex - radius), afterEnd) }; }
function paginationError(message, code) { const error = new Error(message); error.code = code; error.category = "state"; error.retryable = false; error.nextActions = ["Restart read_many without a cursor to read the current file version."]; return error; }
function sensitiveReadError(target) { const error = new Error(`Reading sensitive file requires explicit allowSensitive=true: ${target}`); error.code = "SENSITIVE_READ_REQUIRES_OPT_IN"; error.category = "safety"; error.retryable = false; error.nextActions = ["Retry with allowSensitive=true only if the sensitive contents are intentionally needed in the ChatGPT context."]; return error; }
