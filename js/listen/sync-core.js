// Pure logic for /listen: timing maths, the queue, and upload limits.
const MIN_SAMPLES = 5;
export const LEAD_MS = 1500;          // how far ahead a start is scheduled
export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_SECONDS = 600;
export const MAX_SONGS = 50;
export const ROOM_MS = 24 * 3600 * 1000;
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav' };

// samples: [{rtt, off}], off = server clock minus this phone's clock, in ms.
// The fastest round trip has the least room for error, so it alone decides.
export function pickOffset(samples) {
  if (samples.length < MIN_SAMPLES) return null;
  return samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
}

// Where the song should be, in seconds. Before startAt it is behind p.position.
export function positionAt(p, serverNow) {
  return p.status === 'playing' ? p.position + (serverNow - p.startAt) / 1000 : p.position;
}

// err: how far this phone is ahead, in ms. Past 5 ms, bend the speed by at most
// 0.1 percent until within 2 ms. Past 150 ms, start again at the right place.
export function driftAction(err, correcting) {
  const size = Math.abs(err);
  if (size > 150) return { kind: 'restart', rate: 1 };
  if (size > (correcting ? 2 : 5)) return { kind: 'rate', rate: err > 0 ? 0.999 : 1.001 };
  return { kind: 'ok', rate: 1 };
}

const playable = (songs) => songs.filter((s) => s.ready).sort((a, b) => a.order - b.order);
export const firstSong = (songs) => playable(songs)[0] ?? null;
// By order, not position: still right when the current song was just removed.
export const songAfter = (songs, order) => playable(songs).find((s) => s.order > order) ?? null;

const ext = (name) => (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();
export const fileType = (name) => TYPES[ext(name)] ?? null;
export const songTitle = (name) => name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim().slice(0, 200) || 'Song';

// null when fine, otherwise the reason to show.
export function checkFile({ name, size }) {
  if (!fileType(name)) return 'type';
  if (size === 0) return 'broken';
  if (size > MAX_BYTES) return 'size';
  return null;
}

export function clockText(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function randomId(bytes = crypto.getRandomValues(new Uint8Array(24))) {
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}
export const roomFromUrl = (search) => {
  const id = new URLSearchParams(search).get('room');
  return id === null ? null : { id, valid: /^[A-Za-z0-9]{20,40}$/.test(id) };
};
