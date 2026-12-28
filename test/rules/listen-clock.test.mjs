import { test, before, beforeEach, after } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, collection, serverTimestamp, Timestamp } from 'firebase/firestore';
import { setupEnv, seed, asAnon, asAnonymous } from './helpers.mjs';

let env;
before(async () => { env = await setupEnv(); });
beforeEach(async () => { await env.clearFirestore(); });
after(async () => { await env.cleanup(); });
const later = () => Timestamp.fromMillis(Date.now() + 86400000);

test('a guest stamps and reads back only their own clock', async () => {
  const db = asAnonymous(env, 'g1');
  const mine = doc(db, 'listen_clock/g1/phones/d1');
  await assertSucceeds(setDoc(mine, { at: serverTimestamp(), expiresAt: later() }));
  await assertSucceeds(setDoc(mine, { at: serverTimestamp(), expiresAt: later() }));
  await assertSucceeds(getDoc(mine));
  await assertFails(setDoc(doc(db, 'listen_clock/g2/phones/d1'), { at: serverTimestamp(), expiresAt: later() }));
  await assertFails(getDoc(doc(db, 'listen_clock/g2/phones/d1')));
  await assertFails(getDocs(collection(db, 'listen_clock/g1/phones')));
});

test('a clock record must be server time and nothing more', async () => {
  const mine = doc(asAnonymous(env, 'g1'), 'listen_clock/g1/phones/d1');
  await assertFails(setDoc(mine, { at: Timestamp.fromMillis(0), expiresAt: later() }));
  await assertFails(setDoc(mine, { at: serverTimestamp(), expiresAt: later(), junk: 'x' }));
  await assertFails(setDoc(mine, { at: serverTimestamp() }));
});

test('signed out cannot use the clock', async () => {
  await assertFails(setDoc(doc(asAnon(env), 'listen_clock/g1/phones/d1'), { at: serverTimestamp(), expiresAt: later() }));
});

test('an anonymous guest gains nothing in the planner', async () => {
  const db = asAnonymous(env, 'g1');
  for (const c of ['members', 'access_requests', 'tasks', 'events', 'labels', 'vendors', 'settings', 'prefs', 'registry']) {
    const id = c === 'settings' ? 'budget' : 'x1';
    await seed(env, `${c}/${id}`, { visibility: 'everyone', role: 'owner' });
    await assertFails(getDoc(doc(db, `${c}/${id}`)));
    await assertFails(getDocs(collection(db, c)));
    await assertFails(setDoc(doc(db, `${c}/${id}`), { visibility: 'everyone', mode: 'simple' }));
  }
  await assertFails(setDoc(doc(db, 'access_requests/g1'),
    { email: 'g@example.com', name: '', photoURL: null, requestedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, 'prefs/g1'), { mode: 'simple' }));
});
