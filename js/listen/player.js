// Plays the room's song in step with the shared clock. Call tick() about 20 times a second.
import { positionAt, driftAction, upcoming } from './sync-core.js';

const DECODE_AHEAD_S = 30;   // decoded audio is about 23 MB a minute
const CHECK_MS = 1000;
const RETRY_MS = 5000;

export function createPlayer({ ctx, audio, offset, download, onEnded, now = () => performance.now() }) {
  const out = ctx.createGain();
  out.connect(ctx.destination);
  const cache = new Map();   // songId -> {bytes, buffer, failedAt, busy}
  let playback = null, songs = [], nudge = 0;
  let src = null, anchor = null, correcting = false, checkedAt = 0, endedRev = null, lastOrder = 0;

  function stop() {
    if (!src) return;
    src.onended = null;
    src.stop(); src.disconnect();
    src = null; anchor = null; correcting = false;
  }

  const waiting = (song) => { const f = cache.get(song.id)?.failedAt; return f != null && now() - f < RETRY_MS; };

  // Downloads, and decodes once wanted. Failures wait a moment and try again.
  function load(song, decode) {
    let c = cache.get(song.id);
    if (!c) cache.set(song.id, c = {});
    if (c.busy || c.buffer || (c.bytes && !decode)) return;
    if (waiting(song)) return;
    c.busy = true;
    (async () => {
      try {
        c.bytes ??= await download(song);
        // decodeAudioData empties what it is given, so hand it the only copy.
        if (decode) { const b = c.bytes; c.bytes = null; c.buffer = await ctx.decodeAudioData(b); }
        c.failedAt = null;
      } catch (e) { console.warn('song load failed', e.code || e.message); c.failedAt = now(); }
      c.busy = false;
    })();
  }

  // Sound scheduled now is heard after the speaker delay; nudge is this phone's correction.
  const heardShift = () => audio.latencyMs() - nudge;

  function start(buffer, off) {
    const t = now();
    const at = Math.max(playback.startAt - off, t + 150 + Math.max(0, heardShift()));
    const pos = positionAt(playback, at + off);
    if (pos >= buffer.duration) return;
    const when = audio.toCtx(at - heardShift());
    src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(out);
    src.start(when, pos);
    anchor = { when, pos, rate: 1 };
    correcting = false;
    checkedAt = t;
  }

  function checkDrift(off) {
    const t = now();
    if (t - checkedAt < CHECK_MS) return;
    checkedAt = t;
    const c = audio.toCtx(t);
    if (c <= anchor.when) return;
    const actual = anchor.pos + (c - anchor.when) * anchor.rate;
    const err = (actual - positionAt(playback, t + heardShift() + off)) * 1000;
    const act = driftAction(err, correcting);
    api.driftMs = err;
    if (act.kind === 'restart') { stop(); return; }
    correcting = act.kind === 'rate';
    if (act.rate !== anchor.rate) {
      src.playbackRate.value = act.rate;
      anchor = { when: c, pos: actual, rate: act.rate };
    }
  }

  const api = {
    driftMs: null,
    set(nextPlayback, nextSongs) {
      const changed = nextPlayback?.rev !== playback?.rev;
      playback = nextPlayback; songs = nextSongs;
      if (changed) stop();
    },
    setNudge(ms) { nudge = ms; stop(); },
    setAudible(on) { out.gain.value = on ? 1 : 0; },
    lastOrder: () => lastOrder,
    // idle | paused | loading | failed | playing | blocked | clock
    tick() {
      audio.sample();
      const song = songs.find((s) => s.id === playback?.songId);
      if (song) lastOrder = song.order;
      const ahead = song ? upcoming(songs, song.order) : [];
      const wanted = new Set([song, ...ahead].map((s) => s?.id));
      for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id);
      if (!playback?.songId) { stop(); return { state: 'idle', position: 0 }; }
      const off = offset();
      const position = off === null ? 0 : Math.max(0, positionAt(playback, now() + off));
      const at = { song, position: Math.min(position, song?.seconds ?? 0) };
      if (playback.status === 'playing' && off !== null && (!song || position >= song.seconds)) {
        stop();
        if (endedRev !== playback.rev) { endedRev = playback.rev; onEnded(playback); }
        return { state: 'loading', ...at };
      }
      if (!song) return { state: 'loading', ...at };
      load(song, true);
      const mine = cache.get(song.id);
      if (mine.buffer) {
        if (ahead[0] && song.seconds - position < DECODE_AHEAD_S) load(ahead[0], true);
        // One at a time, nearest first, so copies do not crowd each other.
        const missing = ahead.filter((s) => !cache.get(s.id)?.bytes && !cache.get(s.id)?.buffer);
        if (missing[0] && !missing.some((s) => cache.get(s.id)?.busy)) {
          load(missing.find((s) => !waiting(s)) ?? missing[0], false);
        }
      }
      if (playback.status === 'paused') { stop(); return { state: 'paused', ...at }; }
      if (ctx.state !== 'running') { stop(); return { state: 'blocked', ...at }; }
      if (off === null || !audio.ready()) return { state: 'clock', ...at };
      if (!mine.buffer) return { state: mine.failedAt ? 'failed' : 'loading', ...at };
      if (src) checkDrift(off);
      if (!src) start(mine.buffer, off);
      return { state: 'playing', ...at };
    },
  };
  return api;
}
