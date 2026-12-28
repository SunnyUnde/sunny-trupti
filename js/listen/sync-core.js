// Pure timing maths for /listen. No DOM, no Firebase.
const MIN_SAMPLES = 5;

// samples: [{rtt, off}], off = server clock minus this phone's clock, in ms.
// The fastest round trip has the least room for error, so it alone decides.
export function pickOffset(samples) {
  if (samples.length < MIN_SAMPLES) return null;
  return samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
}
