/**
 * FIREBASE EMULATOR VERIFICATION — CONTINUOUS SEQUENTIAL INVOICE COUNTER & SALE SEARCH
 * Runs against local Firestore Emulator with live `firestore.rules` enforced.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
  query,
  orderBy,
} from 'firebase/firestore';
import { formatInvoiceDisplay } from '../src/utils/formatters.ts';

console.log('====================================================================');
console.log(' EMULATOR: SEQUENTIAL INVOICE COUNTER & SEARCH VERIFICATION');
console.log('====================================================================\n');

const PROJECT_ID = 'demo-sadiq-book-agency';
const RULES_PATH = path.join(process.cwd(), 'firestore.rules');

const formatSeqInv = (seq: number): string =>
  `INV-${String(Math.max(1, Math.floor(seq))).padStart(2, '0')}`;

let testEnv: RulesTestEnvironment | null = null;

try {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_PATH, 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });

  await testEnv.clearFirestore();

  const staffCtx = testEnv.authenticatedContext('cashier_1', {
    email: 'uh5882000@gmail.com',
  });
  const staffDb = staffCtx.firestore();

  // 1. Seed 3 historical dated invoices (simulating live shop records that MUST remain untouched)
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = ctx.firestore();
    for (let i = 1; i <= 3; i++) {
      const inv = `INV-20261212-000${i}`;
      await setDoc(doc(adminDb, 'sales', inv), {
        invoiceNo: inv,
        checkoutSessionId: `CS-261212-T1-OLD${i}`,
        customerName: `Old Customer ${i}`,
        customerType: 'wholesaler',
        grandTotal: 1000 * i,
        saleDate: '2026-12-12',
        createdAt: `2026-12-12T10:0${i}:00.000Z`,
      });
    }
  });

  // Helper replicating processSaleTransaction atomic counter allocation inside staff Firestore context
  const createSequentialInvoiceAtomic = async (params: {
    checkoutSessionId: string;
    saleDate: string;
    customerName: string;
    shouldFailMidTransaction?: boolean;
  }): Promise<{ invoiceNo: string; isDuplicate: boolean }> => {
    const counterRef = doc(staffDb, 'settings', 'invoice_counter');
    const lockRef = doc(staffDb, 'settings', `invoice_session_${params.checkoutSessionId}`);

    let baseline = 0;
    const preCounter = await getDoc(counterRef);
    if (!preCounter.exists()) {
      const existingSalesSnap = await getDocs(collection(staffDb, 'sales'));
      let maxSeq = 0;
      existingSalesSnap.forEach((d) => {
        const m = String(d.id).match(/^INV-(\d+)$/i);
        if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
      });
      baseline = Math.max(existingSalesSnap.size, maxSeq);
    }

    let resultInv = '';
    let isDuplicate = false;

    await runTransaction(staffDb, async (tx) => {
      const [lockSnap, counterSnap] = await Promise.all([tx.get(lockRef), tx.get(counterRef)]);

      if (lockSnap.exists()) {
        const lockedNo = lockSnap.data()?.invoiceNo;
        const saleSnap = await tx.get(doc(staffDb, 'sales', lockedNo));
        if (saleSnap.exists()) {
          resultInv = lockedNo;
          isDuplicate = true;
          return;
        }
      }

      const last = counterSnap.exists() ? Number(counterSnap.data()?.lastNumber || 0) : baseline;
      let nextSeq = last + 1;
      let candidate = formatSeqInv(nextSeq);
      let saleRef = doc(staffDb, 'sales', candidate);
      let saleSnap = await tx.get(saleRef);
      while (saleSnap.exists()) {
        nextSeq++;
        candidate = formatSeqInv(nextSeq);
        saleRef = doc(staffDb, 'sales', candidate);
        saleSnap = await tx.get(saleRef);
      }

      if (params.shouldFailMidTransaction) {
        throw new Error('SIMULATED_INSUFFICIENT_STOCK');
      }

      const now = new Date().toISOString();
      tx.set(saleRef, {
        invoiceNo: candidate,
        checkoutSessionId: params.checkoutSessionId,
        customerName: params.customerName,
        customerType: 'parchon',
        grandTotal: 500,
        saleDate: params.saleDate,
        createdAt: now,
      });
      tx.set(
        counterRef,
        {
          lastNumber: nextSeq,
          lastInvoiceNo: candidate,
          updatedAt: now,
        },
        { merge: true }
      );
      tx.set(lockRef, {
        checkoutSessionId: params.checkoutSessionId,
        invoiceNo: candidate,
        createdAt: now,
      });
      resultInv = candidate;
    });

    return { invoiceNo: resultInv, isDuplicate };
  };

  // TEST 1: First invoice after 3 historical records MUST continue at INV-04 (never resets to INV-01)
  const r1 = await createSequentialInvoiceAtomic({
    checkoutSessionId: 'CS-261215-T1-A1',
    saleDate: '2026-12-15',
    customerName: 'Customer Day 1',
  });
  assert.equal(r1.invoiceNo, 'INV-04', 'Must initialize after 3 existing historical invoices -> INV-04');

  // TEST 2: Different future dates MUST NOT reset counter
  const r2 = await createSequentialInvoiceAtomic({
    checkoutSessionId: 'CS-261216-T1-B2',
    saleDate: '2026-12-16',
    customerName: 'Customer Day 2',
  });
  assert.equal(r2.invoiceNo, 'INV-05', 'Next day must continue sequentially -> INV-05 (no daily reset)');

  // TEST 3: Concurrent simultaneous checkouts on two devices MUST yield distinct numbers (INV-06, INV-07)
  const [concA, concB] = await Promise.all([
    createSequentialInvoiceAtomic({
      checkoutSessionId: 'CS-261216-T1-C1',
      saleDate: '2026-12-16',
      customerName: 'Terminal 1 Sale',
    }),
    createSequentialInvoiceAtomic({
      checkoutSessionId: 'CS-261216-T2-C2',
      saleDate: '2026-12-16',
      customerName: 'Terminal 2 Sale',
    }),
  ]);
  const concSet = new Set([concA.invoiceNo, concB.invoiceNo]);
  assert.equal(concSet.size, 2, 'Simultaneous transactions MUST allocate 2 unique invoice numbers');
  assert.ok(concSet.has('INV-06') && concSet.has('INV-07'), `Expected INV-06 & INV-07, got ${Array.from(concSet).join(', ')}`);

  // TEST 4: Failed transaction MUST rollback counter atomically (INV-08 NOT skipped or leaked)
  await assert.rejects(
    createSequentialInvoiceAtomic({
      checkoutSessionId: 'CS-261216-T1-FAIL',
      saleDate: '2026-12-16',
      customerName: 'Should Fail',
      shouldFailMidTransaction: true,
    }),
    /SIMULATED_INSUFFICIENT_STOCK/
  );
  const afterFail = await createSequentialInvoiceAtomic({
    checkoutSessionId: 'CS-261216-T1-RECOVER',
    saleDate: '2026-12-16',
    customerName: 'After Failed Sale',
  });
  assert.equal(afterFail.invoiceNo, 'INV-08', 'Failed sale must not consume sequential number; next is INV-08');

  // TEST 5: Idempotent retry with same checkoutSessionId returns INV-08 without incrementing
  const retrySame = await createSequentialInvoiceAtomic({
    checkoutSessionId: 'CS-261216-T1-RECOVER',
    saleDate: '2026-12-16',
    customerName: 'After Failed Sale',
  });
  assert.equal(retrySame.invoiceNo, 'INV-08');
  assert.equal(retrySame.isDuplicate, true);
  const counterSnapAfterRetry = await getDoc(doc(staffDb, 'settings', 'invoice_counter'));
  assert.equal(counterSnapAfterRetry.data()?.lastNumber, 8, 'Counter lastNumber stays 8 after retry');

  // TEST 6: Historical dated invoices remain completely intact
  const hist2 = await getDoc(doc(staffDb, 'sales', 'INV-20261212-0002'));
  assert.equal(hist2.exists(), true, 'Historical INV-20261212-0002 preserved intact');

  // TEST 7: Search matching works on both historical (spaced & hyphenated) and sequential (INV-04) in Emulator
  const allSnap = await getDocs(query(collection(staffDb, 'sales'), orderBy('createdAt', 'desc')));
  const allSales = allSnap.docs.map((d) => d.data());
  const filterBySearch = (qStr: string) => {
    const term = qStr.trim().toLowerCase();
    const compact = term.replace(/[^a-z0-9]/g, '');
    return allSales.filter((s: any) => {
      if (!term) return true;
      const raw = String(s.invoiceNo || '').toLowerCase();
      const disp = formatInvoiceDisplay(raw).toLowerCase();
      return raw.includes(term) || disp.includes(term) || raw.replace(/[^a-z0-9]/g, '').includes(compact);
    });
  };
  assert.equal(filterBySearch('INV 20261212 0002').length, 1);
  assert.equal(filterBySearch('INV-04').length, 1);
  assert.equal(filterBySearch('INV 04').length, 1);
  assert.equal(filterBySearch('').length, 8); // 3 historical + INV-04..INV-08

  console.log('✓ PASS Emulator Test 1: Safe initialization after 3 historical records -> INV-04 (historical untouched)');
  console.log('✓ PASS Emulator Test 2: Sequential continuity across dates -> INV-05');
  console.log('✓ PASS Emulator Test 3: Simultaneous Promise.all -> distinct INV-06 & INV-07 (0 duplicates)');
  console.log('✓ PASS Emulator Test 4: Aborted sale rolls back counter -> next is INV-08');
  console.log('✓ PASS Emulator Test 5: Idempotent checkoutSessionId retry returns INV-08 without bumping counter');
  console.log('✓ PASS Emulator Test 6-7: Historical records preserved & Emulator search matches INV 20261212 0002 + INV-04 + INV 04');

  console.log('\n====================================================================');
  console.log(' ALL EMULATOR SEQUENTIAL INVOICE COUNTER TESTS PASSED!');
  console.log('====================================================================');
} finally {
  if (testEnv) {
    await testEnv.cleanup();
  }
}
