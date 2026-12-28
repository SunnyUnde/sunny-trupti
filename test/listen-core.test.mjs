import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickOffset } from '../js/listen/sync-core.js';
import { createClock, firestorePing } from '../js/listen/clock.js';
import { createAudioClock } from '../js/listen/audio-clock.js';

test('pickOffset trusts the fastest round trip', () => {
  const s = [90, 40, 70, 80, 60].map((rtt) => ({ rtt, off: rtt * 10 }));
  assert.equal(pickOffset(s), 400);
});

test('pickOffset waits for five samples', () => {
  assert.equal(pickOffset([1, 2, 3, 4].map((rtt) => ({ rtt, off: 0 }))), null);
});

test('clock measures the offset at the middle of the trip and skips failed pings', async () => {
  let n = 0;
  const clock = createClock({
    ping: async () => {
      n += 1;
      if (n === 1) throw new Error('offline');
      return { t0: 100, server: 5000 + n, t1: 100 + 20 + n };
    },
    wait: async () => clock.stop(),
  });
  await clock.start();
  assert.equal(n, 12);
  assert.equal(clock.rtt(), 22);
  assert.equal(clock.offset(), 5002 - 111);
});

test('firestorePing times only the write', async () => {
  const times = [10, 30];
  const fs = {
    doc: (db, p) => p,
    writeBatch: () => ({ set: (p) => assert.equal(p, 'listen_clock/u1'), commit: async () => {} }),
    serverTimestamp: () => 'now',
    Timestamp: { fromMillis: (m) => m },
    getDoc: async () => ({ data: () => ({ at: { toMillis: () => 777 } }) }),
  };
  assert.deepEqual(await firestorePing({ fs, uid: 'u1', now: () => times.shift() })(), { t0: 10, server: 777, t1: 30 });
});

test('audio clock uses the largest difference and forgets it when audio stops', () => {
  const ctx = { state: 'running', currentTime: 0, outputLatency: 0.04 };
  let t = 0;
  const a = createAudioClock(ctx, () => t);
  for (let i = 0; i < 10; i++) { t = i * 7; ctx.currentTime = 2 + Math.floor(t / 10) / 100; a.sample(); }
  assert.ok(a.ready());
  assert.ok(Math.abs(a.toCtx(1000) - 3) < 1e-9);
  assert.equal(a.latencyMs(), 40);
  ctx.state = 'suspended'; a.sample();
  assert.equal(a.ready(), false);
});
