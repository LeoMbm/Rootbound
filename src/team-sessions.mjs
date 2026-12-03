import { createHash } from "node:crypto";

// The host metadata correlates conversations; it is not an authorization grant.
export function teamIdentity(ctx, connectionId) {
  const meta = ctx?._meta ?? ctx?.request?.params?._meta ?? ctx?.requestInfo?.params?._meta;
  const valid = value => typeof value === "string" && value.trim() && value.length <= 2048;
  if (!valid(connectionId) || !valid(meta?.["openai/session"]) || !valid(meta?.["openai/subject"])) {
    throw new Error("Teams requires a scoped connection and ChatGPT session/subject metadata");
  }
  const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return { scope: hash(connectionId, meta["openai/subject"]), session: hash(connectionId, meta["openai/subject"], meta["openai/session"]) };
}
