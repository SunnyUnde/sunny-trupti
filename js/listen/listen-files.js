// Cloud Storage for /listen only, so the planner never loads it.
import { app, FIREBASE_VERSION } from '../firebase-init.js';

const m = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-storage.js`);
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const storage = m.getStorage(app, 'gs://sunnyandtrupti.firebasestorage.app');
if (isLocal) m.connectStorageEmulator(storage, '127.0.0.1', 9199);
// Default retry is ten minutes: far too long to stare at a stuck song.
storage.maxOperationRetryTime = 20000;
storage.maxUploadRetryTime = 60000;

export const files = {
  upload: (path, blob, contentType, onProgress) => new Promise((resolve, reject) => {
    m.uploadBytesResumable(m.ref(storage, path), blob, { contentType }).on('state_changed',
      (s) => onProgress(s.bytesTransferred / s.totalBytes), reject, resolve);
  }),
  download: (path) => m.getBytes(m.ref(storage, path)),
  // Already gone is what we wanted.
  remove: (path) => m.deleteObject(m.ref(storage, path)).catch((e) => {
    if (e.code !== 'storage/object-not-found') throw e;
  }),
};
