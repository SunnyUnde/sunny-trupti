// Maps this phone's performance.now() to its audio hardware clock.
const KEEP = 60;
const MIN = 10;

export function createAudioClock(ctx, now = () => performance.now()) {
  let diffs = [];
  return {
    // Call often. currentTime moves in steps, so the largest recent difference is the truest.
    sample() {
      if (ctx.state !== 'running') { diffs = []; return; }
      diffs.push(ctx.currentTime - now() / 1000);
      if (diffs.length > KEEP) diffs.shift();
    },
    ready: () => diffs.length >= MIN,
    toCtx: (perfMs) => perfMs / 1000 + Math.max(...diffs),
    latencyMs: () => (ctx.outputLatency || ctx.baseLatency || 0) * 1000,
  };
}
