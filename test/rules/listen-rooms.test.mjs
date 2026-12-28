import { readFileSync } from 'node:fs';
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';
import { ref, uploadBytes, getBytes, deleteObject, listAll } from 'firebase/storage';

// Shares the emulator project: Storage rules can only read its own Firestore.
const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const ROOM = 'Room0123456789abcdefgh';
const HOUR = 3600000;
const at = (ms) => Timestamp.fromMillis(Date.now() + ms);
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-wedding',
    firestore: { rules: read('firestore.rules'), host: '127.0.0.1', port: 8080 },
    storage: { rules: read('storage.rules'), host: '127.0.0.1', port: 9199 },
  });
});
beforeEach(async () => { await env.clearFirestore(); await env.clearStorage(); });
after(async () => { await env.cleanup(); });

const google = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, name: uid, firebase: { sign_in_provider: 'google.com' } });
const guest = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } });
const admin = (fn) => env.withSecurityRulesDisabled(fn);
const room = (over = {}) => ({
  name: 'Party', createdBy: 'host', createdAt: serverTimestamp(), expiresAt: at(24 * HOUR),
  songsAdded: 0, lastSong: null, solo: null, playback: null, ...over,
});
const play = (rev, over = {}) => ({ songId: 's1', status: 'playing', startAt: 1, position: 0, by: 'd1', rev, ...over });
const seedRoom = (over) => admin((c) => setDoc(doc(c.firestore(), `rooms/${ROOM}`), room(over)));
const seedMember = (uid) => admin((c) => setDoc(doc(c.firestore(), `members/${uid}`), { role: 'reader', side: null }));
const seedSong = (over = {}) => admin((c) => setDoc(doc(c.firestore(), `rooms/${ROOM}/songs/s1`), {
  title: 'Song', by: 'amy', bytes: 4, seconds: 60, type: 'audio/mpeg', order: 1, ready: false,
  addedAt: serverTimestamp(), expiresAt: at(24 * HOUR), ...over,
}));
const roomRef = (ctx) => doc(ctx.firestore(), `rooms/${ROOM}`);

function add(ctx, uid, { count = 1, song = {}, id = 's1', bump = {}, extra } = {}, expiresAt) {
  const db = ctx.firestore();
  const b = writeBatch(db);
  b.set(doc(db, `rooms/${ROOM}/songs/${id}`), {
    title: 'Song', by: uid, bytes: 4, seconds: 60, type: 'audio/mpeg', order: count, ready: false,
    addedAt: serverTimestamp(), expiresAt, ...song,
  });
  if (extra) b.set(doc(db, `rooms/${ROOM}/songs/${extra}`), {
    title: 'Song', by: uid, bytes: 4, seconds: 60, type: 'audio/mpeg', order: count, ready: false,
    addedAt: serverTimestamp(), expiresAt,
  });
  b.update(doc(db, `rooms/${ROOM}`), { songsAdded: count, lastSong: id, ...bump });
  return b.commit();
}

test('only planner members create rooms, with valid fields', async () => {
  await seedMember('host');
  await assertFails(setDoc(roomRef(google('stranger')), room({ createdBy: 'stranger' })));
  await assertFails(setDoc(roomRef(guest('g1')), room({ createdBy: 'g1' })));
  const host = google('host');
  await assertFails(setDoc(roomRef(host), room({ createdBy: 'other' })));
  await assertFails(setDoc(roomRef(host), room({ expiresAt: at(26 * HOUR) })));
  await assertFails(setDoc(roomRef(host), room({ songsAdded: -100 })));
  await assertFails(setDoc(roomRef(host), room({ name: '' })));
  await assertFails(setDoc(roomRef(host), room({ junk: 1 })));
  await assertFails(setDoc(doc(host.firestore(), 'rooms/short'), room()));
  await assertSucceeds(setDoc(roomRef(host), room()));
});

test('a room opens by link for guests, is never listed, and closes on expiry', async () => {
  await seedRoom();
  const g = guest('g1');
  await assertSucceeds(getDoc(roomRef(g)));
  await assertSucceeds(getDocs(collection(g.firestore(), `rooms/${ROOM}/songs`)));
  await assertFails(getDocs(collection(g.firestore(), 'rooms')));
  await assertFails(getDoc(roomRef(env.unauthenticatedContext())));
  await seedRoom({ expiresAt: at(-1000) });
  await assertFails(getDoc(roomRef(g)));
  await assertFails(getDocs(collection(g.firestore(), `rooms/${ROOM}/songs`)));
  await assertFails(updateDoc(roomRef(g), { playback: play(1) }));
});

test('guests control playback, one revision at a time', async () => {
  await seedRoom();
  const r = roomRef(guest('g1'));
  await assertFails(updateDoc(r, { playback: play(2) }));
  await assertSucceeds(updateDoc(r, { playback: play(1) }));
  await assertFails(updateDoc(r, { playback: play(1, { position: 5 }) }));
  await assertFails(updateDoc(r, { playback: play(3) }));
  await assertFails(updateDoc(r, { playback: play(2, { status: 'loud' }) }));
  await assertFails(updateDoc(r, { playback: play(2, { position: -1 }) }));
  await assertFails(updateDoc(r, { playback: play(2, { junk: 1 }) }));
  await assertSucceeds(updateDoc(r, { playback: play(2, { songId: null, status: 'paused' }) }));
});

test('anyone sets or clears the single speaker, but nothing else on the room', async () => {
  await seedRoom();
  const r = roomRef(guest('g1'));
  await assertSucceeds(updateDoc(r, { solo: 'd1' }));
  await assertSucceeds(updateDoc(roomRef(guest('g2')), { solo: null }));
  await assertFails(updateDoc(r, { solo: 'x'.repeat(65) }));
  await assertFails(updateDoc(r, { name: 'Mine' }));
  await assertFails(updateDoc(r, { expiresAt: at(100 * HOUR) }));
  await assertFails(updateDoc(r, { songsAdded: 0, createdBy: 'g1' }));
});

test('adding a song needs Google and one counted place each', async () => {
  const expiresAt = at(24 * HOUR);
  await seedRoom({ expiresAt });
  const amy = google('amy');
  await assertFails(add(guest('g1'), 'g1', {}, expiresAt));
  await assertFails(add(amy, 'bob', {}, expiresAt));
  await assertFails(add(amy, 'amy', { bump: { songsAdded: 2 } }, expiresAt));
  await assertFails(add(amy, 'amy', { extra: 's2' }, expiresAt));
  await assertFails(add(amy, 'amy', { song: { bytes: 21 * 1024 * 1024 } }, expiresAt));
  await assertFails(add(amy, 'amy', { song: { seconds: 601 } }, expiresAt));
  await assertFails(add(amy, 'amy', { song: { type: 'text/html' } }, expiresAt));
  await assertFails(add(amy, 'amy', { song: { ready: true } }, expiresAt));
  await assertFails(add(amy, 'amy', {}, at(48 * HOUR)));
  await assertFails(updateDoc(roomRef(amy), { songsAdded: 1, lastSong: 's1' }));
  await assertSucceeds(add(amy, 'amy', {}, expiresAt));
  await assertSucceeds(deleteDoc(doc(amy.firestore(), `rooms/${ROOM}/songs/s1`)));
  await assertFails(add(amy, 'amy', { count: 1, id: 's2' }, expiresAt));
  await assertSucceeds(add(amy, 'amy', { count: 2, id: 's2' }, expiresAt));
});

test('the 51st song is refused', async () => {
  const expiresAt = at(24 * HOUR);
  await seedRoom({ expiresAt, songsAdded: 49 });
  await assertSucceeds(add(google('amy'), 'amy', { count: 50 }, expiresAt));
  await assertFails(add(google('amy'), 'amy', { count: 51, id: 's2' }, expiresAt));
});

test('songs change only to ready, and leave by their adder or the creator', async () => {
  await seedRoom();
  await seedSong();
  const song = (ctx) => doc(ctx.firestore(), `rooms/${ROOM}/songs/s1`);
  await assertFails(updateDoc(song(google('bob')), { ready: true }));
  await assertFails(updateDoc(song(google('amy')), { ready: true, bytes: 9 }));
  await assertSucceeds(updateDoc(song(google('amy')), { ready: true }));
  await assertFails(deleteDoc(song(google('bob'))));
  await assertSucceeds(deleteDoc(song(google('host'))));
});

test('only the creator closes a room', async () => {
  await seedRoom();
  await assertFails(deleteDoc(roomRef(google('amy'))));
  await assertSucceeds(deleteDoc(roomRef(google('host'))));
});

const FILE = `rooms/${ROOM}/amy/s1`;
const mp3 = { contentType: 'audio/mpeg' };
const four = new Uint8Array([1, 2, 3, 4]);

test('a file must match its song record and is never overwritten', async () => {
  await seedRoom();
  const amy = ref(google('amy').storage(), FILE);
  await assertFails(uploadBytes(amy, four, mp3));
  await seedSong();
  await assertFails(uploadBytes(amy, new Uint8Array(5), mp3));
  await assertFails(uploadBytes(amy, four, { contentType: 'text/html' }));
  await assertFails(uploadBytes(ref(google('bob').storage(), FILE), four, mp3));
  await assertFails(uploadBytes(ref(google('amy').storage(), `rooms/${ROOM}/bob/s1`), four, mp3));
  await assertFails(uploadBytes(ref(google('amy').storage(), 'elsewhere/x'), four, mp3));
  await assertSucceeds(uploadBytes(amy, four, mp3));
  await assertFails(uploadBytes(amy, four, mp3));
});

test('files are read by people in a live room and deleted by adder or creator', async () => {
  await seedRoom();
  await seedSong();
  const put = () => admin((c) => uploadBytes(ref(c.storage(), FILE), four, mp3));
  await put();
  const g = guest('g1').storage();
  assert.equal((await assertSucceeds(getBytes(ref(g, FILE)))).byteLength, 4);
  await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), FILE)));
  await assertFails(listAll(ref(g, `rooms/${ROOM}`)));
  await assertFails(deleteObject(ref(google('bob').storage(), FILE)));
  await assertSucceeds(deleteObject(ref(google('host').storage(), FILE)));
  await put();
  await assertSucceeds(deleteObject(ref(google('amy').storage(), FILE)));
  await put();
  await seedRoom({ expiresAt: at(-1000) });
  await assertFails(getBytes(ref(g, FILE)));
});
