// Data layer for /listen, shaped to the LISTEN rules and storage.rules.
// files: {upload(path, blob, type, onProgress), download(path), remove(path)}.
import { ROOM_MS, randomId } from './sync-core.js';

export function createListenData({ db, fs, files, uid, device }) {
  const roomRef = (id) => fs.doc(db, `rooms/${id}`);
  const songRef = (id, song) => fs.doc(db, `rooms/${id}/songs/${song}`);
  const path = (id, song) => `rooms/${id}/${song.by}/${song.id}`;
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

    // Record first (it carries the limits), then the file, then ready.
    async addSong(id, { title, blob, type, seconds }, onProgress) {
      const songId = fs.doc(fs.collection(db, `rooms/${id}/songs`)).id;
      const by = uid();
      await fs.runTransaction(db, async (t) => {
        const room = (await t.get(roomRef(id))).data();
        const order = room.songsAdded + 1;
        if (order > 50) throw Object.assign(new Error('full'), { code: 'full' });
        t.set(songRef(id, songId), {
          title, by, bytes: blob.size, seconds, type, order, ready: false,
          addedAt: fs.serverTimestamp(), expiresAt: room.expiresAt,
        });
        t.update(roomRef(id), { songsAdded: order, lastSong: songId });
      });
      try {
        await files.upload(path(id, { by, id: songId }), blob, type, onProgress);
        await write((b) => b.update(songRef(id, songId), { ready: true }));
      } catch (e) {
        await write((b) => b.delete(songRef(id, songId)));
        throw e;
      }
    },

    download: (id, song) => files.download(path(id, song)),

    async removeSong(id, song) {
      await files.remove(path(id, song));
      await write((b) => b.delete(songRef(id, song.id)));
    },

    // Songs first: once the room is gone, nobody may delete them.
    async closeRoom(id, songs) {
      for (const s of songs) await this.removeSong(id, s);
      await write((b) => b.delete(roomRef(id)));
    },
  };
}
