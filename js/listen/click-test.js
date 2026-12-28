// TEMPORARY gate page: a tick on every whole second of Firebase's clock.
import { auth, db, fs, authFns } from '../firebase-init.js';
import { createClock, firestorePing } from './clock.js';
import { createAudioClock } from './audio-clock.js';

const $ = (id) => document.getElementById(id);
const say = (en, mr) => { const n = $('status'); n.dataset.en = en; n.dataset.mr = mr; window.I18n.set(window.I18n.getLang()); };
let nudge = Number(localStorage.getItem('listen-nudge')) || 0;
const showNudge = () => { $('nudge').value = nudge; $('nudge-text').textContent = `${nudge > 0 ? '+' : ''}${nudge} ms`; };
$('nudge').oninput = (e) => { nudge = Number(e.target.value); localStorage.setItem('listen-nudge', nudge); showNudge(); };
showNudge();

$('start').onclick = async () => {
  $('start').disabled = true;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ctx.resume(); });
  navigator.wakeLock?.request('screen').catch(() => {});
  say('Matching clocks', 'वेळ जुळवत आहे');
  try {
    await auth.authStateReady();
    const user = auth.currentUser || (await authFns.signInAnonymously(auth)).user;
    const clock = createClock({ ping: firestorePing({ db, fs, uid: () => user.uid, device: Math.random().toString(36).slice(2) }) });
    const audio = createAudioClock(ctx);
    window.listenTest = { clock, audio, ctx, ticks: 0 };
    clock.start();
    let last = null;
    setInterval(() => {
      audio.sample();
      const off = clock.offset();
      if (off === null || !audio.ready()) return;
      say(`Playing. Trip to Firebase: ${Math.round(clock.rtt())} ms. Speaker delay: ${Math.round(audio.latencyMs())} ms.`,
        `वाजत आहे. Firebase पर्यंत: ${Math.round(clock.rtt())} ms. स्पीकर विलंब: ${Math.round(audio.latencyMs())} ms.`);
      const t = performance.now();
      for (let k = last === null ? Math.ceil((t + off) / 1000) : last + 1; ; k++) {
        const at = k * 1000 - off - audio.latencyMs() + nudge;
        if (at - t > 350) break;
        last = k;
        if (at - t < 15) continue;
        tick(ctx, audio.toCtx(at), k % 4 === 0);
        window.listenTest.ticks += 1;
      }
    }, 50);
  } catch (e) {
    console.error(e);
    $('start').disabled = false;
    say('Something went wrong. Please try again.', 'काहीतरी चुकले. कृपया पुन्हा प्रयत्न करा.');
  }
};

function tick(ctx, at, accent) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = accent ? 1760 : 880;
  g.gain.setValueAtTime(0.9, at);
  g.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
  o.connect(g).connect(ctx.destination);
  o.start(at); o.stop(at + 0.06);
}
