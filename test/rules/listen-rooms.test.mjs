import { test, before, beforeEach, after } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc, collection, query, where, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';
import { setupEnv } from './helpers.mjs';

const ROOM = 'Room0123456789abcdefgh';
const HOUR = 3600000;
const at = (ms) => Timestamp.fromMillis(Date.now() + ms);
let env;

before(async () => { env = await setupEnv(); });
beforeEach(async () => { await env.clearFirestore(); });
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
  title: 'Song', by: 'amy', bytes: 4, seconds: 60, device: 'd1', order: 1,
  addedAt: serverTimestamp(), ...over,
}));
const roomRef = (ctx) => doc(ctx.firestore(), `rooms/${ROOM}`);

function add(ctx, uid, { count = 1, song = {}, id = 's1', bump = {}, extra } = {}) {
  const db = ctx.firestore();
  const b = writeBatch(db);
  b.set(doc(db, `rooms/${ROOM}/songs/${id}`), {
    title: 'Song', by: uid, bytes: 4, seconds: 60, device: 'd1', order: count,
    addedAt: serverTimestamp(), ...song,
  });
  if (extra) b.set(doc(db, `rooms/${ROOM}/songs/${extra}`), {
    title: 'Song', by: uid, bytes: 4, seconds: 60, device: 'd1', order: count,
    addedAt: serverTimestamp(),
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
  await seedRoom();
  const amy = google('amy');
  await assertFails(add(guest('g1'), 'g1', {}));
  await assertFails(add(amy, 'bob', {}));
  await assertFails(add(amy, 'amy', { bump: { songsAdded: 2 } }));
  await assertFails(add(amy, 'amy', { extra: 's2' }));
  await assertFails(add(amy, 'amy', { song: { bytes: 21 * 1024 * 1024 } }));
  await assertFails(add(amy, 'amy', { song: { seconds: 601 } }));
  await assertFails(add(amy, 'amy', { song: { device: 'x'.repeat(65) } }));
  await assertFails(add(amy, 'amy', { song: { junk: 1 } }));
  await assertFails(updateDoc(roomRef(amy), { songsAdded: 1, lastSong: 's1' }));
  await assertSucceeds(add(amy, 'amy', {}));
  await assertSucceeds(deleteDoc(doc(amy.firestore(), `rooms/${ROOM}/songs/s1`)));
  await assertFails(add(amy, 'amy', { count: 1, id: 's2' }));
  await assertSucceeds(add(amy, 'amy', { count: 2, id: 's2' }));
});

test('the 51st song is refused', async () => {
  await seedRoom({ songsAdded: 49 });
  await assertSucceeds(add(google('amy'), 'amy', { count: 50 }));
  await assertFails(add(google('amy'), 'amy', { count: 51, id: 's2' }));
});

test('songs never change, and leave by their adder or the creator', async () => {
  await seedRoom();
  await seedSong();
  const song = (ctx) => doc(ctx.firestore(), `rooms/${ROOM}/songs/s1`);
  await assertFails(updateDoc(song(google('amy')), { title: 'Other' }));
  await assertFails(deleteDoc(song(google('bob'))));
  await assertSucceeds(deleteDoc(song(google('host'))));
  await seedSong();
  await assertSucceeds(deleteDoc(song(google('amy'))));
});

test('signals pass between phones in a live room only', async () => {
  await seedRoom();
  const sig = (ctx, id = 'x1') => doc(ctx.firestore(), `rooms/${ROOM}/signals/${id}`);
  const offer = { to: 'd2', from: 'd1', kind: 'offer', call: 'c1', sdp: 'v=0' };
  const g = guest('g1');
  await assertSucceeds(setDoc(sig(g), offer));
  await assertFails(setDoc(sig(g), { ...offer, sdp: 'v=1' }));
  await assertFails(setDoc(sig(g, 'x2'), { ...offer, kind: 'shout' }));
  await assertFails(setDoc(sig(g, 'x2'), { ...offer, junk: 1 }));
  await assertFails(setDoc(sig(g, 'x2'), { ...offer, sdp: 'x'.repeat(20001) }));
  await assertFails(setDoc(sig(env.unauthenticatedContext(), 'x2'), offer));
  const mine = query(collection(guest('g2').firestore(), `rooms/${ROOM}/signals`), where('to', '==', 'd2'));
  await assertSucceeds(getDocs(mine));
  await assertSucceeds(deleteDoc(sig(guest('g2'))));
  await seedRoom({ expiresAt: at(-1000) });
  await assertFails(setDoc(sig(g, 'x3'), offer));
  await assertFails(getDocs(mine));
});

test('only the creator closes a room', async () => {
  await seedRoom();
  await assertFails(deleteDoc(roomRef(google('amy'))));
  await assertSucceeds(deleteDoc(roomRef(google('host'))));
});
