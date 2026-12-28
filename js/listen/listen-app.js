// /listen: create a room, join one, and the room screen itself.
import { auth, db, fs, authFns } from '../firebase-init.js';
import { isInAppBrowser } from '../planner/planner-core.js';
import { toast } from '../planner/planner-ui.js';
import { googleUser } from '../planner/planner-gate.js';
import { createClock, firestorePing } from './clock.js';
import { createAudioClock } from './audio-clock.js';
import { createPlayer } from './player.js';
import { createListenData } from './listen-data.js';
import { createPeers } from './peers.js';
import {
  LEAD_MS, MAX_SECONDS, checkFile, songTitle, clockText, randomId, roomFromUrl, firstSong, songAfter,
} from './sync-core.js';

const $ = (id) => document.getElementById(id);
const T = {
  loading: ['Loading', 'लोड होत आहे'],
  wrong: ['Something went wrong. Please try again.', 'काहीतरी चुकले. कृपया पुन्हा प्रयत्न करा.'],
  gone: ['This room has ended, or the link is not right.', 'ही खोली बंद झाली आहे किंवा लिंक बरोबर नाही.'],
  createIntro: ['Sign in to create a room.', 'खोली तयार करण्यासाठी साइन इन करा.'],
  signIn: ['Sign in with Google', 'Google ने साइन इन करा'],
  notMember: ['Rooms are created by people approved in our planner. To join a room, open its link.', 'आमच्या प्लॅनरमध्ये मान्यता असलेले लोक खोली तयार करतात. सामील होण्यासाठी खोलीची लिंक उघडा.'],
  createMsg: ['Create a room, then share its link.', 'खोली तयार करा आणि तिची लिंक शेअर करा.'],
  inApp: ['Please open this page in Chrome or Safari to sign in.', 'साइन इन करण्यासाठी हे पान Chrome किंवा Safari मध्ये उघडा.'],
  joinMsg: ['Everyone in this room hears the same song at the same moment.', 'या खोलीत सगळ्यांना एकाच वेळी एकच गाणे ऐकू येते.'],
  join: ['Join and play', 'सामील व्हा आणि ऐका'],
  play: ['Play', 'वाजवा'], pause: ['Pause', 'थांबवा'],
  nothing: ['Nothing is playing.', 'काहीही वाजत नाही.'],
  s_loading: ['Copying the song to this phone', 'गाणे या फोनवर येत आहे'], s_clock: ['Matching clocks', 'वेळ जुळवत आहे'],
  s_failed: ['Cannot reach the phone that added this song. Check that both are on the same Wi-Fi and its page is open, or press Next.', 'हे गाणे जोडलेल्या फोनशी संपर्क होत नाही. दोन्ही फोन एकाच Wi-Fi वर आणि ते पान उघडे असल्याची खात्री करा, किंवा पुढचे दाबा.'],
  s_blocked: ['The sound stopped on this phone.', 'या फोनवरचा आवाज थांबला.'],
  s_paused: ['Paused', 'थांबवले आहे'], s_playing: ['', ''], s_idle: ['', ''],
  add: ['Add songs', 'गाणी जोडा'], addSignIn: ['Sign in to add songs', 'गाणी जोडण्यासाठी साइन इन करा'],
  remove: ['Remove', 'काढा'],
  soundOn: ['Sound is on', 'आवाज चालू आहे'], soundOff: ['Sound is off', 'आवाज बंद आहे'],
  soloOn: ['Play only on this phone', 'फक्त या फोनवर वाजवा'], soloOff: ['Play on all phones', 'सगळ्या फोनवर वाजवा'],
  soloMine: ['Playing only on this phone.', 'फक्त या फोनवर वाजत आहे.'], soloOther: ['Playing only on another phone.', 'फक्त दुसऱ्या फोनवर वाजत आहे.'],
  copied: ['Link copied.', 'लिंक कॉपी झाली.'],
  type: ['is not an MP3, M4A or WAV file.', 'ही MP3, M4A किंवा WAV फाइल नाही.'],
  size: ['is larger than 20 MB.', '20 MB पेक्षा मोठी आहे.'],
  long: ['is longer than 10 minutes.', '10 मिनिटांपेक्षा मोठे आहे.'],
  broken: ['could not be read as music.', 'संगीत म्हणून वाचता आली नाही.'],
  full: ['The room already has its 50 songs.', 'खोलीत आधीच 50 गाणी झाली आहेत.'],
  addFailed: ['could not be added.', 'जोडता आली नाही.'],
};
function say(node, [en, mr]) {
  if (node.dataset.en === en) return;
  node.dataset.en = en; node.dataset.mr = mr;
  node.textContent = document.documentElement.lang === 'mr' ? mr : en;
}
const oops = (e) => { console.error(e); toast(...T.wrong); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// One id per open page, so one person on two phones is still two speakers.
const device = randomId();
const uid = () => auth.currentUser.uid;
const data = createListenData({ db, fs, uid, device });
const link = roomFromUrl(location.search);

async function signIn() {
  if (isInAppBrowser(navigator.userAgent)) { toast(...T.inApp); return false; }
  try {
    await authFns.signInWithPopup(auth, new authFns.GoogleAuthProvider());
    return true;
  } catch (e) {
    if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) oops(e);
    return false;
  }
}

function gate(msg, button, onClick) {
  say($('gate-msg'), msg);
  $('gate-go').hidden = !button;
  if (button) { say($('gate-go'), button); $('gate-go').disabled = false; $('gate-go').onclick = onClick; }
}
const gateFail = (e) => { console.error(e); say($('gate-error'), T.wrong); $('gate-go').disabled = false; };

// ===== CREATE =====
async function showCreate() {
  $('create').hidden = true; $('gate-switch').hidden = true;
  if (!googleUser(auth.currentUser)) { gate(T.createIntro, T.signIn, async () => { if (await signIn()) showCreate(); }); return; }
  gate(T.loading);
  try {
    if (!(await data.isMember())) {
      gate(T.notMember);
      $('gate-switch').hidden = false;
      $('gate-switch').onclick = async () => { if (await signIn()) showCreate(); };
      return;
    }
  } catch (e) { gateFail(e); return; }
  gate(T.createMsg);
  $('create').hidden = false;
  $('create').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('name').value.trim();
    if (!name) return;
    const b = $('create').querySelector('button');
    b.disabled = true;
    try { location.href = `/listen?room=${await data.createRoom(name)}`; }
    catch (err) { b.disabled = false; gateFail(err); }
  };
}

// ===== JOIN =====
function showJoin() {
  if (!link.valid) { gate(T.gone); return; }
  gate(T.joinMsg, T.join, () => {
    $('gate-go').disabled = true;
    // Audio must be created inside the tap, before anything is awaited.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume();
    enter(ctx).catch(gateFail);
  });
}

// ===== ROOM =====
async function enter(ctx) {
  if (!auth.currentUser) await authFns.signInAnonymously(auth);
  let room = null, songs = [], soundOn = true, ended = false;
  let view = { state: 'idle', position: 0 };
  const audio = createAudioClock(ctx);
  const clock = createClock({ ping: firestorePing({ db, fs, uid, device }) });
  const peers = createPeers({ signals: data.signals(link.id), device });
  const serverNow = () => performance.now() + clock.offset();

  const control = async (next) => {
    try { await data.setPlayback(link.id, room.playback?.rev ?? 0, next); } catch (e) { oops(e); }
  };
  const playSong = (song) => control({ songId: song.id, status: 'playing', position: 0, startAt: serverNow() + LEAD_MS });
  const goNext = () => {
    const next = songAfter(songs, player.lastOrder());
    return next ? playSong(next) : control({ songId: null, status: 'paused', position: 0, startAt: 0 });
  };

  const player = createPlayer({
    ctx, audio, offset: clock.offset, download: peers.download,
    // Whoever pressed Play moves the room on; the others step in if that phone has gone.
    async onEnded(p) {
      if (p.by !== device) await wait(1000 + Math.random() * 2000);
      if (!ended && room.playback?.rev === p.rev) goNext();
    },
  });

  function end() {
    if (ended) return;
    ended = true;
    clock.stop(); clearInterval(timer); ctx.close(); peers.close(); stopWatching.forEach((f) => f());
    $('room').hidden = true; $('gate').hidden = false; $('room-name').textContent = '';
    gate(T.gone);
  }

  // ----- drawing -----
  function drawRoom() {
    if (!room) return;
    $('gate').hidden = true; $('room').hidden = false;
    $('room-name').textContent = room.name;
    const playing = room.playback?.status === 'playing';
    say($('play'), playing ? T.pause : T.play);
    $('play').disabled = !room.playback?.songId && !firstSong(songs);
    $('next').disabled = !room.playback?.songId;
    const mine = room.solo === device;
    player.setAudible(soundOn && (!room.solo || mine));
    say($('sound'), soundOn ? T.soundOn : T.soundOff);
    $('sound').setAttribute('aria-pressed', soundOn);
    say($('solo'), room.solo ? T.soloOff : T.soloOn);
    say($('solo-note'), !room.solo ? ['', ''] : mine ? T.soloMine : T.soloOther);
    say($('add'), googleUser(auth.currentUser) ? T.add : T.addSignIn);
    $('closer').hidden = room.createdBy !== uid();
    drawSongs();
  }

  function drawSongs() {
    $('no-songs').hidden = songs.length > 0;
    $('songs').replaceChildren(...songs.map((s) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ls-song';
      b.textContent = s.title;
      b.setAttribute('aria-current', s.id === room.playback?.songId);
      b.onclick = () => clock.offset() !== null && playSong(s);
      const t = document.createElement('span');
      t.className = 'ls-time';
      t.textContent = clockText(s.seconds);
      li.append(b, t);
      if (s.by === uid() || room.createdBy === uid()) {
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'btn-quiet';
        say(x, T.remove);
        x.onclick = async () => {
          x.disabled = true;
          try {
            if (s.id === room.playback?.songId) await goNext();
            await data.removeSong(link.id, s);
            peers.forget(s.id);
          } catch (e) { x.disabled = false; oops(e); }
        };
        li.append(x);
      }
      return li;
    }));
  }

  function drawTick() {
    view = player.tick();
    const { song, position, state } = view;
    if (song) { $('now-title').textContent = song.title; delete $('now-title').dataset.en; delete $('now-title').dataset.mr; }
    else say($('now-title'), T.nothing);
    $('now-bar').value = song ? position / song.seconds : 0;
    $('now-time').textContent = song ? `${clockText(position)} / ${clockText(song.seconds)}` : '';
    say($('now-state'), T[`s_${state}`]);
    $('rejoin').hidden = state !== 'blocked';
    if (room && room.expiresAt.toMillis() < Date.now()) end();
  }

  // ----- buttons -----
  $('play').onclick = () => {
    if (clock.offset() === null) return;
    const p = room.playback;
    if (!p?.songId) { playSong(firstSong(songs)); return; }
    if (p.status === 'playing') control({ songId: p.songId, status: 'paused', position: view.position, startAt: 0 });
    else control({ songId: p.songId, status: 'playing', position: p.position, startAt: serverNow() + LEAD_MS });
  };
  $('next').onclick = () => { if (clock.offset() !== null) goNext(); };
  $('rejoin').onclick = () => ctx.resume();
  $('sound').onclick = () => { soundOn = !soundOn; drawRoom(); };
  $('solo').onclick = () => data.setSolo(link.id, room.solo ? null : device).catch(oops);
  $('share').onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title: room.name, url: location.href });
      else { await navigator.clipboard.writeText(location.href); toast(...T.copied); }
    } catch (e) { if (e.name !== 'AbortError') oops(e); }
  };
  $('close').onclick = () => { $('close').hidden = true; $('close-ask').hidden = false; $('close-no').focus(); };
  $('close-no').onclick = () => { $('close').hidden = false; $('close-ask').hidden = true; $('close').focus(); };
  $('close-yes').onclick = async () => {
    $('close-yes').disabled = true;
    try { await data.closeRoom(link.id, songs); } catch (e) { $('close-yes').disabled = false; oops(e); }
  };

  let nudge = Number(localStorage.getItem('listen-nudge')) || 0;
  const showNudge = () => { $('nudge').value = nudge; $('nudge-text').textContent = `${nudge > 0 ? '+' : ''}${nudge} ms`; };
  $('nudge').oninput = (e) => { nudge = Number(e.target.value); showNudge(); };
  $('nudge').onchange = () => { localStorage.setItem('listen-nudge', nudge); player.setNudge(nudge); };
  showNudge();
  player.setNudge(nudge);

  // ----- adding songs -----
  $('add').onclick = async () => {
    if (googleUser(auth.currentUser)) $('files').click();
    else if (await signIn()) drawRoom();
  };
  $('files').onchange = async () => {
    const picked = [...$('files').files];
    $('files').value = '';
    $('add').disabled = true;
    for (const f of picked) {
      const bad = (k) => toast(`${f.name} ${T[k][0]}`, `${f.name} ${T[k][1]}`);
      const reason = checkFile(f);
      if (reason) { bad(reason); continue; }
      $('add-state').textContent = f.name;
      try {
        // Decoding here proves every phone gets real music, and gives the length.
        const seconds = await f.arrayBuffer().then((b) => ctx.decodeAudioData(b)).then((b) => b.duration, () => null);
        if (!seconds) { bad('broken'); continue; }
        if (seconds > MAX_SECONDS) { bad('long'); continue; }
        const id = await data.addSong(link.id, { title: songTitle(f.name), bytes: f.size, seconds });
        peers.keep(id, f);
      } catch (e) {
        console.error(e);
        if (e.code === 'full') { toast(...T.full); break; }
        bad('addFailed');
      }
    }
    $('add-state').textContent = '';
    $('add').disabled = false;
  };

  // ----- keep going -----
  const awake = () => {
    if (document.hidden || ended) return;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});   // Safari may insist on a tap: Rejoin covers it.
    navigator.wakeLock?.request('screen').catch(() => {});       // Refused on low battery; playback still works.
  };
  document.addEventListener('visibilitychange', awake);
  awake();

  clock.start();
  const onGone = (e) => { if (e.code === 'permission-denied') end(); else oops(e); };
  const timer = setInterval(drawTick, 50);
  const stopWatching = [
    data.watchRoom(link.id, (r) => { if (!r) { end(); return; } room = r; player.set(room.playback, songs); drawRoom(); }, onGone),
    data.watchSongs(link.id, (s) => { songs = s; player.set(room?.playback ?? null, songs); drawRoom(); }, onGone),
  ];
  // For checking sync from the browser console.
  window.listen = { clock, player, view: () => view };
}

say($('gate-msg'), T.loading);
await auth.authStateReady();
if (link) showJoin(); else showCreate();
