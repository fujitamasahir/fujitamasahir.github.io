import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js';
import {
  getAuth, browserLocalPersistence, setPersistence, signInAnonymously,
  signInWithPopup, GoogleAuthProvider
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js';
import {
  getDatabase, ref, get, onValue, set, runTransaction
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-database.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig, 'humanoid-party');
const auth = getAuth(app);
const db = getDatabase(app);
await auth.authStateReady();
await setPersistence(auth, browserLocalPersistence);

// A cancelled database listener does not resume on its own after an auth error.
export function watch(ref, listener, onError) {
  onValue(ref, listener, async error => {
    const user = auth.currentUser;
    if (error.code?.toLowerCase() !== 'permission_denied' || !user) return onError(error);
    try {
      await user.getIdToken(true);
      onValue(ref, listener, onError);
    } catch (refreshError) {
      onError(refreshError);
    }
  });
}

export const currentUser = () => auth.currentUser;
export const signInHost = async () => (await signInWithPopup(auth, new GoogleAuthProvider())).user;
export const signInPlayer = async () => auth.currentUser || (await signInAnonymously(auth)).user;
export const isHost = async uid => (await get(ref(db, 'hosts/' + uid))).val() === true;
export const validRoom = code => typeof code === 'string' && /^[a-f0-9]{32}$/.test(code);
export const roomCode = () => crypto.randomUUID().replaceAll('-', '');
export function roomRef(code, child = '') {
  if (!validRoom(code)) throw Error('Invalid party link.');
  return ref(db, 'parties/' + code + (child ? '/' + child : ''));
}

export { get, onValue, set, runTransaction };
