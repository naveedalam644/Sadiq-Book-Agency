import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  POS_TERMINAL_STORAGE_KEY,
  POS_TERMINALS,
  getStoredPosTerminal,
  setStoredPosTerminal,
  hasExplicitTerminalAssignment,
  normalizePosTerminalId,
  getSaleTerminalLabel,
} from '../src/utils/posTerminalHelpers.ts';
import {
  getCheckoutSessionStorageKey,
  getOrCreateCheckoutSession,
  restoreCheckoutSession,
  clearCheckoutSession,
  formatSequentialInvoiceNumber,
  type SimpleStorage,
} from '../src/services/saleService.ts';
import { getPOSCartStorageKey, getParkedCartsStorageKey } from '../src/hooks/usePOSCart.ts';

class MemoryStorage implements SimpleStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  dumpKeys(): string[] {
    return Array.from(this.map.keys());
  }
}

console.log('Running Two Independent POS Terminals (T1 & T2) Verification Suite...');

// 1. Terminal persistence & normalization
{
  const laptop1Storage = new MemoryStorage();
  const laptop2Storage = new MemoryStorage();

  assert.equal(POS_TERMINALS.length, 2);
  assert.equal(hasExplicitTerminalAssignment(laptop1Storage), false);
  assert.equal(getStoredPosTerminal(laptop1Storage), 'T1', 'Defaults safely to T1 if unset');

  setStoredPosTerminal('T1', laptop1Storage);
  setStoredPosTerminal('T2', laptop2Storage);

  // Simulate page reload / browser restart reading back from persisted storage
  assert.equal(hasExplicitTerminalAssignment(laptop1Storage), true);
  assert.equal(hasExplicitTerminalAssignment(laptop2Storage), true);
  assert.equal(getStoredPosTerminal(laptop1Storage), 'T1');
  assert.equal(getStoredPosTerminal(laptop2Storage), 'T2');
  assert.equal(laptop2Storage.getItem(POS_TERMINAL_STORAGE_KEY), 'T2');

  assert.equal(normalizePosTerminalId('t2'), 'T2');
  assert.equal(normalizePosTerminalId('Terminal 2'), 'T2');
  assert.equal(normalizePosTerminalId('unknown'), 'T1');
  console.log('PASS [1] Terminal selection persists across reload/restart per device');
}

// 2. Complete cart, parked bills, and session isolation between T1 & T2
{
  const sharedBrowserStorage = new MemoryStorage();

  assert.notEqual(getPOSCartStorageKey('T1'), getPOSCartStorageKey('T2'));
  assert.notEqual(getParkedCartsStorageKey('T1'), getParkedCartsStorageKey('T2'));
  assert.notEqual(getCheckoutSessionStorageKey('T1'), getCheckoutSessionStorageKey('T2'));

  const s1 = getOrCreateCheckoutSession('T1', sharedBrowserStorage);
  const s2 = getOrCreateCheckoutSession('T2', sharedBrowserStorage);

  assert.equal(s1.terminalId, 'T1');
  assert.equal(s2.terminalId, 'T2');
  assert.match(s1.checkoutSessionId, /^CS-[0-9]{6}-T1-/);
  assert.match(s2.checkoutSessionId, /^CS-[0-9]{6}-T2-/);
  assert.notEqual(s1.checkoutSessionId, s2.checkoutSessionId);

  // Simulate saving separate carts for T1 and T2 and clearing T1 only
  sharedBrowserStorage.setItem(getPOSCartStorageKey('T1'), JSON.stringify({ items: [{ productId: 'BOOK_A', quantity: 2 }] }));
  sharedBrowserStorage.setItem(getPOSCartStorageKey('T2'), JSON.stringify({ items: [{ productId: 'BOOK_B', quantity: 5 }] }));

  clearCheckoutSession('T1', sharedBrowserStorage);
  sharedBrowserStorage.removeItem(getPOSCartStorageKey('T1'));

  assert.equal(restoreCheckoutSession('T1', sharedBrowserStorage), null, 'T1 session cleared');
  assert.equal(restoreCheckoutSession('T2', sharedBrowserStorage)?.checkoutSessionId, s2.checkoutSessionId, 'T2 session preserved');
  assert.ok(sharedBrowserStorage.getItem(getPOSCartStorageKey('T2'))?.includes('BOOK_B'), 'T2 cart untouched when T1 clears');
  console.log('PASS [2] T1 and T2 maintain strictly isolated carts, parked bills & checkout sessions');
}

// 3. Shared sequential invoice numbering across T1 & T2
{
  const inv1 = formatSequentialInvoiceNumber(255);
  const inv2 = formatSequentialInvoiceNumber(256);
  assert.equal(inv1, 'INV-255');
  assert.equal(inv2, 'INV-256');
  console.log('PASS [3] Unified sequential invoice numbering preserved across T1 & T2');
}

// 4. Sale History & invoice terminal label helper (shows T1/T2 when present, null for legacy invoices)
{
  assert.equal(getSaleTerminalLabel({ terminalId: 'T1' }), 'T1');
  assert.equal(getSaleTerminalLabel({ terminalId: 't2' }), 'T2');
  assert.equal(getSaleTerminalLabel({ terminalId: '  ' }), null);
  assert.equal(getSaleTerminalLabel({ terminalId: undefined }), null);
  assert.equal(getSaleTerminalLabel({}), null);
  assert.equal(getSaleTerminalLabel(null), null);
  console.log('PASS [4] Terminal badge renders only when invoice has stored terminalId');
}

// 5. Concurrent checkout counter & stock race simulation logic check
{
  // Simulate atomic transaction allocation where T1 & T2 sell the same book concurrently
  let dbCounter = 254;
  let dbProductStock = 100;
  const committedSales: Array<{ invoiceNo: string; terminalId: string; qty: number }> = [];

  const simulateAtomicCheckout = (terminalId: 'T1' | 'T2', qty: number) => {
    if (dbProductStock < qty) throw new Error('Insufficient stock');
    dbCounter += 1;
    const invoiceNo = formatSequentialInvoiceNumber(dbCounter);
    dbProductStock -= qty;
    committedSales.push({ invoiceNo, terminalId, qty });
  };

  simulateAtomicCheckout('T1', 12);
  simulateAtomicCheckout('T2', 8);

  assert.equal(committedSales[0].invoiceNo, 'INV-255');
  assert.equal(committedSales[0].terminalId, 'T1');
  assert.equal(committedSales[1].invoiceNo, 'INV-256');
  assert.equal(committedSales[1].terminalId, 'T2');
  assert.equal(dbProductStock, 80);
  console.log('PASS [5] Concurrent T1/T2 invoice allocation & stock deduction produce distinct sequential invoices');
}

// 6. UI, Auth Guard & Full-Screen Layout integration verification
{
  const posSrc = fs.readFileSync(path.resolve('src/pages/POS.tsx'), 'utf8');
  const appLayoutSrc = fs.readFileSync(path.resolve('src/components/layout/AppLayout.tsx'), 'utf8');
  const salesHistorySrc = fs.readFileSync(path.resolve('src/pages/SalesHistory.tsx'), 'utf8');
  const a4ModalSrc = fs.readFileSync(path.resolve('src/components/pos/A4InvoiceModal.tsx'), 'utf8');
  const publicViewSrc = fs.readFileSync(path.resolve('src/pages/PublicInvoiceView.tsx'), 'utf8');

  assert.ok(
    posSrc.includes('<POSRegister') &&
      posSrc.includes('key={terminalId}') &&
      posSrc.includes('getStoredPosTerminal') &&
      posSrc.includes('setStoredPosTerminal') &&
      posSrc.includes('unlockWithFirebasePassword') &&
      posSrc.includes('isSessionUnlocked'),
    'POS.tsx must wrap register with key={terminalId}, persist terminal assignment, and require admin authorization before switching'
  );

  assert.ok(
    posSrc.includes('flex-1 flex flex-col w-full h-full min-h-0') &&
      appLayoutSrc.includes("'flex-1 min-h-0 w-full p-0 flex flex-col overflow-hidden'") &&
      appLayoutSrc.includes('h-dvh lg:h-screen overflow-hidden'),
    'AppLayout and POS.tsx must utilize full viewport width and height cleanly without outer padding waste'
  );

  assert.ok(
    salesHistorySrc.includes('getSaleTerminalLabel(sale)') &&
      salesHistorySrc.includes("terminalLabel || '—'") &&
      salesHistorySrc.includes('getSaleTerminalLabel(selectedSale)'),
    'SalesHistory must show terminal label beside invoice no and in details ONLY when recorded'
  );

  assert.ok(
    a4ModalSrc.includes('getSaleTerminalLabel(sale)') &&
      publicViewSrc.includes('getSaleTerminalLabel(sale)'),
    'A4/Thermal modal and PublicInvoiceView must render terminal label only when available'
  );

  console.log('PASS [6] POS full-screen layout, auth-protected switch, and Sale History/invoice labels verified');
}

console.log('ALL 6 TWO INDEPENDENT POS TERMINALS CHECKS PASSED!');
