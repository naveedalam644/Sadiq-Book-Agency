import { doc, getDocFromServer, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import {
  applyServerClockSample,
  getClockSkewState,
  getLastServerSyncLocalMs,
} from '../utils/serverClock';

const SYNC_REFRESH_INTERVAL_MS = 5 * 60_000;
let inflightSync: Promise<void> | null = null;

/**
 * Measures client-vs-Firestore-server UTC clock skew using `serverTimestamp()`.
 * Never throws or blocks offline checkouts for more than `maxWaitMs`.
 */
export const syncServerClockNow = async (): Promise<void> => {
  if (!db) return;
  const uid = auth?.currentUser?.uid;
  if (!uid) return;

  if (inflightSync) {
    return inflightSync;
  }

  inflightSync = (async () => {
    try {
      const ref = doc(db, 'settings', `_clock_sync_${uid}`);
      const t0 = Date.now();
      await setDoc(ref, { pingAt: serverTimestamp(), uid }, { merge: true });
      const snap = await getDocFromServer(ref);
      const t1 = Date.now();

      if (snap.exists()) {
        const pingAt = snap.data()?.pingAt;
        const serverMs =
          typeof pingAt?.toMillis === 'function'
            ? pingAt.toMillis()
            : typeof pingAt?.toDate === 'function'
            ? pingAt.toDate().getTime()
            : NaN;

        if (Number.isFinite(serverMs) && serverMs > 0) {
          applyServerClockSample(serverMs, Math.round((t0 + t1) / 2));
        }
      }
    } catch {
      // Offline / emulator / transient error — keep current offset safely without failing operations
    } finally {
      inflightSync = null;
    }
  })();

  return inflightSync;
};

/**
 * Ensures server clock calibration has run recently, racing against `maxWaitMs`
 * so slow/offline networks never stall POS invoice checkout.
 */
export const ensureServerClockSynced = async (
  options: { maxWaitMs?: number; force?: boolean } = {}
): Promise<void> => {
  const { maxWaitMs = 1500, force = false } = options;
  if (!db || !auth?.currentUser?.uid) return;

  const state = getClockSkewState();
  const ageMs = Math.abs(Date.now() - getLastServerSyncLocalMs());
  if (!force && state.synced && ageMs < SYNC_REFRESH_INTERVAL_MS) {
    return;
  }

  const syncPromise = syncServerClockNow();
  if (maxWaitMs <= 0) {
    return syncPromise;
  }

  await Promise.race([
    syncPromise,
    new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
};
