// Shared clock: how far this phone is from Firebase's server time.
import { pickOffset } from './sync-core.js';

// Phone clocks drift, so only the last few minutes count: 12 samples, 4 a minute.
const KEEP = 12;
const JOIN_SAMPLES = 12;
const BURST = 4;
const EVERY_MS = 60000;

// ping() resolves to {t0, server, t1}: this phone's clock before and after the
// write, and the server's stamp on it. A failed ping is simply not a sample.
export function createClock({ ping, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const samples = [];
  let running = false;
  async function sample() {
    try {
      const { t0, server, t1 } = await ping();
      samples.push({ rtt: t1 - t0, off: server - (t0 + t1) / 2 });
      if (samples.length > KEEP) samples.shift();
    } catch (e) { console.warn('clock sample failed', e.code || e.message); }
  }
  return {
    async start() {
      running = true;
      for (let i = 0; running && i < JOIN_SAMPLES; i++) await sample();
      while (running) {
        await wait(EVERY_MS);
        for (let i = 0; running && i < BURST; i++) await sample();
      }
    },
    stop() { running = false; },
    offset: () => pickOffset(samples),
    rtt: () => (samples.length ? Math.min(...samples.map((s) => s.rtt)) : null),
  };
}

// uid is a function: signing in to add songs changes it mid-session.
// The write is stamped at commit; reading it back afterwards is not timed.
export function firestorePing({ db, fs, uid, device, now = () => performance.now() }) {
  return async () => {
    const ref = fs.doc(db, `listen_clock/${uid()}/phones/${device}`);
    const batch = fs.writeBatch(db);
    batch.set(ref, { at: fs.serverTimestamp(), expiresAt: fs.Timestamp.fromMillis(Date.now() + 86400000) });
    const t0 = now();
    await batch.commit();
    const t1 = now();
    const snap = await fs.getDoc(ref);
    return { t0, server: snap.data().at.toMillis(), t1 };
  };
}
