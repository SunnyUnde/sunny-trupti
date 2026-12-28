// Songs travel straight from the phone that added them to the others (WebRTC).
// signals: {send(to, data), watch(cb({from, ...data}))} carries only the introductions.
const CONNECT_MS = 15000;
const STALL_MS = 10000;
const GATHER_MS = 2000;
const CHUNK = 16 * 1024;          // the size every browser accepts
const HIGH_WATER = 1024 * 1024;
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

export function createPeers({ signals, device, newConnection = () => new RTCPeerConnection(ICE), stallMs = STALL_MS }) {
  const own = new Map();       // songId -> File, on this phone only
  const calls = new Map();     // device -> {id, pc, ready, answered}: connections this phone opened
  const callers = new Map();   // device -> pc: connections other phones opened

  // One message each way: wait for the addresses, then send them all together.
  async function describe(pc, make) {
    await pc.setLocalDescription(await make());
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, GATHER_MS);
        pc.addEventListener('icegatheringstatechange', () => {
          if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
        });
      });
    }
    return pc.localDescription.sdp;
  }

  function connect(to) {
    const existing = calls.get(to);
    if (existing) return existing.ready;
    const pc = newConnection();
    const call = { id: `${device}-${Math.random().toString(36).slice(2)}`, pc };
    calls.set(to, call);
    const drop = () => { if (calls.get(to) === call) calls.delete(to); pc.close(); };
    call.ready = new Promise((resolve, reject) => {
      const fail = (why) => { clearTimeout(t); drop(); reject(new Error(why)); };
      const t = setTimeout(() => fail('peer unreachable'), CONNECT_MS);
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'connected') { clearTimeout(t); resolve(pc); }
        if (pc.connectionState === 'failed') fail('peer unreachable');
      });
      pc.createDataChannel('hello');   // an offer needs one channel to describe
      describe(pc, () => pc.createOffer())
        .then((sdp) => signals.send(to, { kind: 'offer', call: call.id, sdp }))
        .catch((e) => fail(e.message));
    });
    call.drop = drop;
    return call.ready;
  }

  async function onSignal({ from, kind, call: id, sdp }) {
    if (kind === 'answer') {
      const call = calls.get(from);
      if (call?.id === id && call.pc.signalingState === 'have-local-offer') await call.pc.setRemoteDescription({ type: 'answer', sdp });
      return;
    }
    callers.get(from)?.close();
    const pc = newConnection();
    callers.set(from, pc);
    pc.addEventListener('datachannel', ({ channel }) => { if (channel.label !== 'hello') serve(channel); });
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await signals.send(from, { kind: 'answer', call: id, sdp: await describe(pc, () => pc.createAnswer()) });
  }

  async function serve(channel) {
    const file = own.get(channel.label);
    try {
      if (channel.readyState !== 'open') await new Promise((r) => { channel.onopen = r; });
      if (!file) { channel.send('missing'); return; }
      channel.bufferedAmountLowThreshold = HIGH_WATER / 4;
      for (let at = 0; at < file.size; at += HIGH_WATER) {
        const part = await file.slice(at, at + HIGH_WATER).arrayBuffer();
        for (let i = 0; i < part.byteLength; i += CHUNK) {
          if (channel.readyState !== 'open') return;
          channel.send(part.slice(i, i + CHUNK));
        }
        if (channel.bufferedAmount > channel.bufferedAmountLowThreshold) {
          await new Promise((r) => { channel.onbufferedamountlow = r; channel.onclose = r; });
        }
      }
    } catch (e) { console.warn('could not send song', e.message); channel.close(); }
  }

  function receive(pc, song) {
    return new Promise((resolve, reject) => {
      const ch = pc.createDataChannel(song.id);
      ch.binaryType = 'arraybuffer';
      const bytes = new Uint8Array(song.bytes);
      let got = 0, t;
      const finish = (fn, v) => { clearTimeout(t); ch.onclose = null; ch.close(); fn(v); };
      const fail = (why) => finish(reject, new Error(why));
      const alive = () => { clearTimeout(t); t = setTimeout(() => fail('song stalled'), stallMs); };
      alive();
      ch.onclose = () => fail('song interrupted');
      ch.onmessage = ({ data }) => {
        if (typeof data === 'string') { fail('song missing'); return; }
        if (got + data.byteLength > bytes.length) { fail('song too large'); return; }
        bytes.set(new Uint8Array(data), got);
        got += data.byteLength;
        if (got === bytes.length) finish(resolve, bytes.buffer); else alive();
      };
    });
  }

  const stopWatching = signals.watch((s) => onSignal(s).catch((e) => console.warn('signal failed', e.message)));

  return {
    keep: (songId, file) => own.set(songId, file),
    forget: (songId) => own.delete(songId),
    async download(song) {
      if (own.has(song.id)) return own.get(song.id).arrayBuffer();
      const pc = await connect(song.device);
      try { return await receive(pc, song); } catch (e) {
        calls.get(song.device)?.drop();   // a fresh connection next time
        throw e;
      }
    },
    close() {
      stopWatching();
      calls.forEach((c) => c.pc.close()); callers.forEach((pc) => pc.close());
      calls.clear(); callers.clear(); own.clear();
    },
  };
}
