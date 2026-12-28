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
    writeBatch: () => ({ set: (p) => assert.equal(p, 'listen_clock/u1/phones/d1'), commit: async () => {} }),
    serverTimestamp: () => 'now',
    Timestamp: { fromMillis: (m) => m },
    getDoc: async () => ({ data: () => ({ at: { toMillis: () => 777 } }) }),
  };
  assert.deepEqual(await firestorePing({ fs, uid: () => 'u1', device: 'd1', now: () => times.shift() })(), { t0: 10, server: 777, t1: 30 });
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

const core = await import('../js/listen/sync-core.js');
const { createPlayer } = await import('../js/listen/player.js');
const { createListenData } = await import('../js/listen/listen-data.js');

test('positionAt follows the server clock only while playing', () => {
  const p = { status: 'playing', position: 10, startAt: 5000 };
  assert.equal(core.positionAt(p, 7000), 12);
  assert.equal(core.positionAt(p, 4000), 9);
  assert.equal(core.positionAt({ ...p, status: 'paused' }, 7000), 10);
});

test('driftAction: leave, bend, or restart', () => {
  assert.deepEqual(core.driftAction(4, false), { kind: 'ok', rate: 1 });
  assert.deepEqual(core.driftAction(6, false), { kind: 'rate', rate: 0.999 });
  assert.deepEqual(core.driftAction(-6, false), { kind: 'rate', rate: 1.001 });
  assert.equal(core.driftAction(3, true).kind, 'rate');
  assert.equal(core.driftAction(1, true).kind, 'ok');
  assert.equal(core.driftAction(-151, false).kind, 'restart');
});

test('the queue skips unready songs and survives a removed current song', () => {
  const songs = [{ id: 'c', order: 4, ready: true }, { id: 'a', order: 1, ready: true }, { id: 'b', order: 3, ready: false }];
  assert.equal(core.firstSong(songs).id, 'a');
  assert.equal(core.songAfter(songs, 1).id, 'c');
  assert.equal(core.songAfter(songs, 2).id, 'c');
  assert.equal(core.songAfter(songs, 4), null);
  assert.equal(core.firstSong([]), null);
});

test('checkFile, fileType and songTitle', () => {
  assert.equal(core.checkFile({ name: 'a.MP3', size: 5 }), null);
  assert.equal(core.checkFile({ name: 'a.flac', size: 5 }), 'type');
  assert.equal(core.checkFile({ name: 'mp3', size: 5 }), 'type');
  assert.equal(core.checkFile({ name: 'a.wav', size: 0 }), 'broken');
  assert.equal(core.checkFile({ name: 'a.m4a', size: core.MAX_BYTES + 1 }), 'size');
  assert.equal(core.fileType('x.m4a'), 'audio/mp4');
  assert.equal(core.songTitle('Zingaat_(DJ).v2.mp3'), 'Zingaat (DJ).v2');
  assert.equal(core.songTitle('.mp3'), 'Song');
});

test('clockText, randomId and roomFromUrl', () => {
  assert.equal(core.clockText(65.9), '1:05');
  assert.equal(core.clockText(-3), '0:00');
  assert.match(core.randomId(), /^[A-Za-z0-9]{24}$/);
  assert.equal(core.roomFromUrl(''), null);
  assert.equal(core.roomFromUrl('?room=abc').valid, false);
  assert.equal(core.roomFromUrl(`?room=${'a'.repeat(24)}`).valid, true);
});

// A stand-in for Web Audio: ctx time equals phone time, sources record their start.
function rig({ songs, seconds = 100 } = {}) {
  let t = 100000;
  const started = [], ended = [];
  const ctx = {
    state: 'running', destination: {},
    createGain: () => ({ gain: { value: 1 }, connect() {} }),
    createBufferSource: () => {
      const s = { playbackRate: { value: 1 }, connect() {}, disconnect() {}, stop() { s.stopped = true; },
        start(when, pos) { Object.assign(s, { when, pos }); started.push(s); } };
      return s;
    },
    decodeAudioData: async () => ({ duration: seconds }),
  };
  const audio = { skew: 0, sample() {}, ready: () => true, latencyMs: () => 40, toCtx: (ms) => ms / 1000 + audio.skew };
  const downloads = [];
  const player = createPlayer({
    ctx, audio, offset: () => 5000, now: () => t,
    download: async (s) => { downloads.push(s.id); return new ArrayBuffer(1); },
    onEnded: (p) => ended.push(p.rev),
  });
  const list = songs ?? [{ id: 'a', order: 1, seconds, ready: true }, { id: 'b', order: 2, seconds, ready: true }];
  const settle = async () => { for (let i = 0; i < 3; i++) { player.tick(); await new Promise((r) => setImmediate(r)); } };
  return { player, ctx, audio, list, started, ended, downloads, settle, go: (ms) => { t += ms; }, server: () => t + 5000 };
}
const playing = (startAt, over = {}) => ({ songId: 'a', status: 'playing', position: 0, startAt, rev: 1, ...over });

test('player starts at the shared moment, early by the speaker delay', async () => {
  const r = rig();
  r.player.set(playing(r.server() + 1500), r.list);
  await r.settle();
  assert.equal(r.started.length, 1);
  assert.equal(r.started[0].pos, 0);
  assert.ok(Math.abs(r.started[0].when - (100 + 1.5 - 0.04)) < 1e-9);
});

test('player joins a song midway at the right place', async () => {
  const r = rig();
  r.player.set(playing(r.server() - 30000), r.list);
  await r.settle();
  assert.ok(Math.abs(r.started[0].pos - 30.19) < 1e-6);
  assert.ok(Math.abs(r.started[0].when - 100.15) < 1e-9);
});

test('a later nudge delays this phone', async () => {
  const r = rig();
  r.player.setNudge(100);
  r.player.set(playing(r.server() + 1500), r.list);
  await r.settle();
  assert.ok(Math.abs(r.started[0].when - (100 + 1.5 - 0.04 + 0.1)) < 1e-9);
});

test('player bends speed for small drift and restarts for large', async () => {
  const r = rig();
  r.player.set(playing(r.server() - 10000), r.list);
  await r.settle();
  r.go(2000); r.player.tick();
  assert.equal(r.started[0].playbackRate.value, 1);
  r.audio.skew = 0.02; r.go(1100); r.player.tick();
  assert.equal(r.started[0].playbackRate.value, 0.999);
  r.audio.skew = 0.5; r.go(1100); r.player.tick();
  assert.equal(r.started[0].stopped, true);
  assert.equal(r.started.length, 2);
});

test('a phone that was locked rejoins at the right place', async () => {
  const r = rig();
  r.player.set(playing(r.server()), r.list);
  await r.settle();
  r.ctx.state = 'suspended'; r.go(40000);
  assert.equal(r.player.tick().state, 'blocked');
  r.ctx.state = 'running';
  assert.equal(r.player.tick().state, 'playing');
  assert.ok(Math.abs(r.started.at(-1).pos - 40.19) < 1e-6);
});

test('end of song is reported once, and so is a removed song', async () => {
  const r = rig();
  r.player.set(playing(r.server()), r.list);
  await r.settle();
  r.go(100001); r.player.tick(); r.player.tick();
  assert.deepEqual(r.ended, [1]);
  r.player.set(playing(r.server(), { rev: 2 }), r.list); r.player.tick();
  r.player.set(playing(r.server(), { rev: 2 }), r.list.slice(1)); r.player.tick();
  assert.deepEqual(r.ended, [1, 2]);
  assert.equal(r.player.lastOrder(), 1);
});

test('pause stops sound; the next song downloads early', async () => {
  const r = rig();
  r.player.set(playing(r.server()), r.list);
  await r.settle();
  assert.deepEqual(r.downloads, ['a', 'b']);
  r.player.set(playing(0, { status: 'paused', position: 12, rev: 2 }), r.list);
  assert.deepEqual([r.player.tick().state, r.player.tick().position], ['paused', 12]);
  assert.equal(r.started[0].stopped, true);
});

test('setPlayback applies only to the revision it was based on', async () => {
  const room = { playback: { rev: 4 } };
  const writes = [];
  const fs = {
    doc: (db, p) => p,
    runTransaction: (db, fn) => fn({ get: async () => ({ data: () => room }), update: (p, d) => writes.push(d) }),
  };
  const data = createListenData({ fs, uid: () => 'u', device: 'd1' });
  assert.equal(await data.setPlayback('r', 3, { songId: 'a' }), false);
  assert.equal(writes.length, 0);
  assert.equal(await data.setPlayback('r', 4, { songId: 'a' }), true);
  assert.deepEqual(writes[0].playback, { songId: 'a', by: 'd1', rev: 5 });
});

test('a failed upload removes its song record', async () => {
  const log = [];
  const fs = {
    doc: (x, p) => p ?? { id: 's9' }, collection: () => ({}), serverTimestamp: () => 0,
    runTransaction: (db, fn) => fn({ get: async () => ({ data: () => ({ songsAdded: 1 }) }), set: (p) => log.push(`set ${p}`), update() {} }),
    writeBatch: () => ({ delete: (p) => log.push(`delete ${p}`), commit: async () => {} }),
  };
  const files = { upload: async () => { throw new Error('offline'); } };
  const data = createListenData({ fs, files, uid: () => 'u', device: 'd' });
  await assert.rejects(data.addSong('r', { title: 't', blob: { size: 1 }, type: 'x', seconds: 1 }, () => {}));
  assert.deepEqual(log, ['set rooms/r/songs/s9', 'delete rooms/r/songs/s9']);
});
