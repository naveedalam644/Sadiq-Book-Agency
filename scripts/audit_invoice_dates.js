import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PROJECT_ID = 'sadiq-book-agency';
const BUSINESS_TIMEZONE = 'Asia/Karachi';

function toKarachiYMD(isoOrMs) {
  if (!isoOrMs) return null;
  const d = new Date(isoOrMs);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function parseFirestoreValue(val) {
  if (!val) return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('mapValue' in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = parseFirestoreValue(v);
    }
    return out;
  }
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(parseFirestoreValue);
  }
  return null;
}

async function getAccessToken() {
  if (process.env.FIREBASE_ACCESS_TOKEN) {
    return process.env.FIREBASE_ACCESS_TOKEN;
  }
  const configPath = path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(
      'firebase-tools.json not found. Run `firebase login` first or set FIREBASE_ACCESS_TOKEN.'
    );
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const tokens = config.tokens;
  if (!tokens) throw new Error('No tokens found in firebase-tools.json');

  if (tokens.refresh_token) {
    try {
      const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: '563584335869-fgrhgmd47bqnekij5i8b5pr03ho85qd6.apps.googleusercontent.com',
          client_secret: '',
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh_token,
        }),
      });
      const refreshData = await refreshRes.json();
      if (refreshData.access_token) return refreshData.access_token;
    } catch (err) {
      console.warn('Token refresh failed, using cached access_token:', err.message);
    }
  }
  return tokens.access_token;
}

async function fetchAllSales(token) {
  const docs = [];
  let pageToken = '';
  do {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/sales`
    );
    url.searchParams.set('pageSize', '300');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Firestore read failed (${res.status}): ${await res.text()}`);
    }
    const data = await res.json();
    for (const doc of data.documents || []) {
      const fields = {};
      for (const [k, v] of Object.entries(doc.fields || {})) {
        fields[k] = parseFirestoreValue(v);
      }
      docs.push({ id: doc.name.split('/').pop(), ...fields });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return docs;
}

function dayDiffYMD(aYMD, bYMD) {
  const [ay, am, ad] = aYMD.split('-').map(Number);
  const [by, bm, bd] = bYMD.split('-').map(Number);
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000);
}

async function main() {
  console.log('=== Sadiq Book Agency — Read-Only Invoice Date Audit ===');
  const token = await getAccessToken();
  const sales = await fetchAllSales(token);
  console.log(`Fetched ${sales.length} sales documents.\n`);

  const affected = [];
  let okCount = 0;
  let skippedCount = 0;

  for (const sale of sales) {
    const karachiCreatedYMD = toKarachiYMD(sale.createdAt || sale.sessionCreatedAt);
    if (!karachiCreatedYMD) {
      skippedCount++;
      continue;
    }

    const storedSaleDate = typeof sale.saleDate === 'string' ? sale.saleDate.split('T')[0] : null;
    const invMatch = typeof sale.invoiceNo === 'string'
      ? sale.invoiceNo.match(/^INV-(\d{4})(\d{2})(\d{2})-/i)
      : null;
    const invoiceNoYMD = invMatch ? `${invMatch[1]}-${invMatch[2]}-${invMatch[3]}` : null;

    const saleDateDiff = storedSaleDate ? dayDiffYMD(storedSaleDate, karachiCreatedYMD) : null;
    const invoiceNoDiff = invoiceNoYMD ? dayDiffYMD(invoiceNoYMD, karachiCreatedYMD) : null;

    if (saleDateDiff === 0 && (invoiceNoDiff === null || invoiceNoDiff === 0)) {
      okCount++;
    } else {
      affected.push({
        id: sale.id,
        invoiceNo: sale.invoiceNo || sale.id,
        customerName: sale.customerName || 'Walk-in',
        grandTotal: sale.grandTotal ?? 0,
        createdAt: sale.createdAt || null,
        karachiCreatedYMD,
        storedSaleDate,
        saleDateShiftDays: saleDateDiff,
        invoiceNoYMD,
        invoiceNoShiftDays: invoiceNoDiff,
        dueDate: sale.dueDate || null,
        proposedSaleDate: karachiCreatedYMD,
      });
    }
  }

  console.log(`Summary:`);
  console.log(`  Total checked : ${sales.length}`);
  console.log(`  Correct (OK)  : ${okCount}`);
  console.log(`  Skipped       : ${skippedCount}`);
  console.log(`  Affected      : ${affected.length}\n`);

  if (affected.length > 0) {
    console.table(
      affected.map((a) => ({
        invoiceNo: a.invoiceNo,
        customer: a.customerName,
        createdAt: a.createdAt,
        storedSaleDate: a.storedSaleDate,
        correctKarachiDate: a.proposedSaleDate,
        shiftDays: a.saleDateShiftDays,
      }))
    );
  }

  const outPath = path.join(process.cwd(), 'scripts', 'invoice_date_audit_report.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        auditedAt: new Date().toISOString(),
        totalSales: sales.length,
        okCount,
        skippedCount,
        affectedCount: affected.length,
        affected,
      },
      null,
      2
    )
  );
  console.log(`\nReport saved to ${outPath} (NO production data was modified).`);
}

main().catch((err) => {
  console.error('Audit failed:', err.message);
  process.exit(1);
});
