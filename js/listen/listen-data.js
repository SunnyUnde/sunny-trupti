// Data layer for /listen, shaped to the LISTEN rules.
import { ROOM_MS, MAX_SONGS, randomId } from './sync-core.js';

export function createListenData({ db, fs, uid, device }) {
  const roomRef = (id) => fs.doc(db, `rooms/${id}`);
  const songRef = (id, song) => fs.doc(db, `rooms/${id}/songs/${song}`);
  const write = (fn) => { const b = fs.writeBatch(db); fn(b); return b.commit(); };

  return {
    isMember: async () => (await fs.getDoc(fs.doc(db, `members/${uid()}`))).exists(),

    async createRoom(name) {
      const id = randomId();
      await write((b) => b.set(roomRef(id), {
        name, createdBy: uid(), createdAt: fs.serverTimestamp(),
        expiresAt: fs.Timestamp.fromMillis(Date.now() + ROOM_MS),
        songsAdded: 0, lastSong: null, solo: null, playback: null,
      }));
      return id;
    },

    watchRoom: (id, cb, onError) =>
      fs.onSnapshot(roomRef(id), (s) => cb(s.exists() ? { id, ...s.data() } : null), onError),
    watchSongs: (id, cb, onError) => fs.onSnapshot(fs.collection(db, `rooms/${id}/songs`),
      (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.order - b.order)), onError),

    // Only if nobody else has changed playback since `rev`. True when it was applied.
    setPlayback: (id, rev, next) => fs.runTransaction(db, async (t) => {
      const old = (await t.get(roomRef(id))).data().playback;
      if ((old?.rev ?? 0) !== rev) return false;
      t.update(roomRef(id), { playback: { ...next, by: device, rev: rev + 1 } });
      return true;
    }),

    setSolo: (id, solo) => write((b) => b.update(roomRef(id), { solo })),

    // Resolves to the song's id. The music itself never leaves this phone from here.
    async addSong(id, { title, bytes, seconds }) {
      const songId = fs.doc(fs.collection(db, `rooms/${id}/songs`)).id;
      await fs.runTransaction(db, async (t) => {
        const order = (await t.get(roomRef(id))).data().songsAdded + 1;
        if (order > MAX_SONGS) throw Object.assign(new Error('full'), { code: 'full' });
        t.set(songRef(id, songId), { title, by: uid(), device, bytes, seconds, order, addedAt: fs.serverTimestamp() });
        t.update(roomRef(id), { songsAdded: order, lastSong: songId });
      });
      return songId;
    },

    removeSong: (id, song) => write((b) => b.delete(songRef(id, song.id))),

    // How phones in this room introduce themselves to each other.
    signals: (id) => ({
      send: (to, data) => write((b) => b.set(fs.doc(fs.collection(db, `rooms/${id}/signals`)), { to, from: device, ...data })),
      watch: (cb) => fs.onSnapshot(fs.query(fs.collection(db, `rooms/${id}/signals`), fs.where('to', '==', device)), (s) => {
        for (const c of s.docChanges()) {
          if (c.type !== 'added') continue;
          cb(c.doc.data());
          write((b) => b.delete(c.doc.ref)).catch((e) => console.warn('signal not cleared', e.code));
        }
      }, (e) => console.warn('signals stopped', e.code)),
    }),

    // Contents first: once the room is gone, nobody may delete them.
    async closeRoom(id, songs) {
      const signals = await fs.getDocs(fs.collection(db, `rooms/${id}/signals`));
      await write((b) => {
        songs.forEach((s) => b.delete(songRef(id, s.id)));
        signals.docs.forEach((d) => b.delete(d.ref));
      });
      await write((b) => b.delete(roomRef(id)));
    },
  };
}
