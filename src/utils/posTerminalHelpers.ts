import type { SimpleStorage } from '../services/saleService.ts';

export type PosTerminalId = 'T1' | 'T2';

export interface PosTerminalOption {
  id: PosTerminalId;
  label: string;
  shortLabel: string;
  description: string;
}

export const POS_TERMINAL_STORAGE_KEY = 'sba_pos_assigned_terminal';

export const POS_TERMINALS: readonly PosTerminalOption[] = [
  {
    id: 'T1',
    label: 'Terminal 1',
    shortLabel: 'T1',
    description: 'Primary Counter Laptop (Terminal 1)',
  },
  {
    id: 'T2',
    label: 'Terminal 2',
    shortLabel: 'T2',
    description: 'Secondary Counter Laptop (Terminal 2)',
  },
] as const;

const getSafeStorage = (storage?: SimpleStorage | null): SimpleStorage | null => {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
};

/**
 * Normalizes any terminal identifier strictly into one of the two supported terminals ('T1' | 'T2').
 * Defaults safely to 'T1' when unset or unrecognized.
 */
export const normalizePosTerminalId = (raw?: unknown): PosTerminalId => {
  if (typeof raw !== 'string') return 'T1';
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleaned === 'T2' || cleaned === '2' || cleaned === 'TERMINAL2') {
    return 'T2';
  }
  return 'T1';
};

/**
 * Returns true if this browser/laptop has an explicit persisted terminal assignment ('T1' or 'T2').
 */
export const hasExplicitTerminalAssignment = (storage?: SimpleStorage | null): boolean => {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    const raw = store.getItem(POS_TERMINAL_STORAGE_KEY);
    if (!raw) return false;
    const upper = raw.trim().toUpperCase();
    return upper === 'T1' || upper === 'T2';
  } catch {
    return false;
  }
};

/**
 * Reads the persisted POS terminal assignment for this device/browser.
 * Defaults to 'T1' for backwards compatibility on existing setups.
 */
export const getStoredPosTerminal = (storage?: SimpleStorage | null): PosTerminalId => {
  const store = getSafeStorage(storage);
  if (!store) return 'T1';
  try {
    const raw = store.getItem(POS_TERMINAL_STORAGE_KEY);
    if (!raw) return 'T1';
    return normalizePosTerminalId(raw);
  } catch {
    return 'T1';
  }
};

/**
 * Persists the assigned POS terminal ('T1' or 'T2') across page refreshes and browser restarts.
 */
export const setStoredPosTerminal = (
  terminalId: PosTerminalId,
  storage?: SimpleStorage | null
): PosTerminalId => {
  const normalized = normalizePosTerminalId(terminalId);
  const store = getSafeStorage(storage);
  if (store) {
    try {
      store.setItem(POS_TERMINAL_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or private browsing errors cleanly
    }
  }
  return normalized;
};

/**
 * Extracts a clean display label for an invoice's originating terminal ONLY if a terminal
 * record actually exists on the invoice document.
 * Legacy invoices without a saved terminalId return null so UI avoids fabricating terminal tags.
 */
export const getSaleTerminalLabel = (
  sale?: { terminalId?: string | null } | null
): string | null => {
  const raw = sale?.terminalId;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return null;
  return trimmed;
};
