// Bounded FIFO admission for buffered commands. Existing callers retain the
// fail-fast behavior unless explicitly configured to queue.
export function createCommandScheduler({ concurrency = 1, queueLimit = 0 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4 ||
      !Number.isInteger(queueLimit) || queueLimit < 0 || queueLimit > 64) throw new Error("Invalid command scheduler limits");
  let active = 0;
  const queue = [];
  function release() {
    const next = queue.shift();
    if (next) next(release);
    else active--;
  }
  return {
    async acquire() {
      if (active < concurrency) { active++; return release; }
      if (queue.length < queueLimit) return new Promise(resolve => queue.push(resolve));
      const error = new Error(`bridge concurrency limit reached (${concurrency})`);
      error.code = "BRIDGE_CONCURRENCY_LIMIT";
      error.category = "transient";
      error.retryable = true;
      error.nextActions = ["Retry after the active command finishes or use command_start for long-running work."];
      throw error;
    },
  };
}
