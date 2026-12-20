/**
 * Lightweight, zero-dependency server-clock calibration state.
 * Anchors client timestamp generation to Firestore server UTC time so
 * misconfigured device OS clocks or mismatched OS timezone + manual clock setups
 * (e.g., Windows set to UTC-8 Pacific with wall clock manually set to Pakistan time)
 * cannot store corrupted future/past UTC timestamps in `createdAt`.
 */

export interface ClockSkewState {
  synced: boolean;
  offsetMs: number;
  appliedOffsetMs: number;
  absOffsetMinutes: number;
  isSkewed: boolean;
  deviceTimeZone: string;
}

const IGNORE_JITTER_MS = 60_000; // Ignore normal <1 min drift
const SKEW_WARNING_THRESHOLD_MS = 5 * 60_000; // Warn operator if clock/timezone differs by >= 5 min

let clockSynced = false;
let rawOffsetMs = 0;
let appliedOffsetMs = 0;
let lastSyncLocalMs = 0;

type SkewListener = (state: ClockSkewState) => void;
const listeners = new Set<SkewListener>();

const detectTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export const getClockSkewState = (): ClockSkewState => ({
  synced: clockSynced,
  offsetMs: rawOffsetMs,
  appliedOffsetMs,
  absOffsetMinutes: Math.round(Math.abs(rawOffsetMs) / 60_000),
  isSkewed: clockSynced && Math.abs(rawOffsetMs) >= SKEW_WARNING_THRESHOLD_MS,
  deviceTimeZone: detectTimeZone(),
});

const notifyListeners = (): void => {
  const snapshot = getClockSkewState();
  listeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
};

export const subscribeClockSkew = (listener: SkewListener): (() => void) => {
  listeners.add(listener);
  listener(getClockSkewState());
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Records a measured sample between Firestore server UTC (`serverUtcMs`)
 * and local JS clock midpoint (`clientMidMs`).
 */
export const applyServerClockSample = (
  serverUtcMs: number,
  clientMidMs: number = Date.now()
): ClockSkewState => {
  if (!Number.isFinite(serverUtcMs) || !Number.isFinite(clientMidMs)) {
    return getClockSkewState();
  }
  const measured = serverUtcMs - clientMidMs;
  clockSynced = true;
  rawOffsetMs = measured;
  appliedOffsetMs = Math.abs(measured) > IGNORE_JITTER_MS ? measured : 0;
  lastSyncLocalMs = clientMidMs;
  notifyListeners();
  return getClockSkewState();
};

/**
 * Resets calibration state (primarily for deterministic automated tests).
 */
export const resetServerClock = (): void => {
  clockSynced = false;
  rawOffsetMs = 0;
  appliedOffsetMs = 0;
  lastSyncLocalMs = 0;
  notifyListeners();
};

export const getLastServerSyncLocalMs = (): number => lastSyncLocalMs;

/**
 * Returns the authoritative current instant as a Date, corrected for any
 * detected OS clock/timezone skew when calibrated against Firestore server time.
 */
export const getSyncedNow = (): Date => new Date(Date.now() + appliedOffsetMs);

/**
 * Returns the authoritative current UTC ISO-8601 timestamp string.
 */
export const getSyncedNowISO = (): string => getSyncedNow().toISOString();
