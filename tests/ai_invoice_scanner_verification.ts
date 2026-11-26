import assert from 'assert';

console.log('🧪 Starting AI Invoice Scanner Verification Tests...\n');

// Mock Product Document
interface MockProduct {
  id: string;
  sku: string;
  barcode?: string;
  title: string;
  publisherId?: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  targetClass?: string;
  costPrice: number;
  retailPrice?: number;
  mrp?: number;
  publisherDiscountPercent?: number;
  currentStock: number;
}

// 1. Mock Catalog Products including User's Exact Moon Light Kingdom Maths Product
const mockProducts: MockProduct[] = [
  {
    id: 'prod_moonlight_math2',
    sku: 'BK-MNL-2847',
    barcode: '2847',
    title: 'Maths',
    publisherId: 'sup_moonlight',
    publisherName: 'Moon Light Publishers',
    seriesId: 'ser_kingdom',
    seriesName: 'Kingdom',
    targetClass: 'Class 2',
    costPrice: 468,
    retailPrice: 780,
    mrp: 780,
    publisherDiscountPercent: 40,
    currentStock: 389, // User's exact initial stock!
  },
  {
    id: 'prod_2',
    sku: 'BK-9789695099216',
    barcode: '978-969-509-921-6',
    title: 'NEW ACTIVE MATHEMATICS - 1 (APPROVED)',
    publisherId: 'sup_algaba',
    publisherName: 'Al-Gaba Educational Books',
    seriesName: 'Active Mathematics',
    targetClass: 'Class 1',
    costPrice: 273,
    retailPrice: 390,
    mrp: 390,
    publisherDiscountPercent: 30,
    currentStock: 50,
  },
];

const normalizeText = (text?: string): string => {
  if (!text) return '';
  return text.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
};

const normalizeClassValue = (cls?: string): string => {
  if (!cls) return '';
  const clean = cls.toLowerCase().trim();
  if (clean.includes('play') || clean.includes('pg')) return 'play';
  if (clean.includes('nur')) return 'nursery';
  if (clean.includes('prep') || clean.includes('kg')) return 'prep';
  const digitMatch = clean.match(/\d+/);
  if (digitMatch) return digitMatch[0];
  return clean.replace(/[^a-z0-9]/g, '');
};

const normalizeSubject = (str?: string): string => {
  if (!str) return '';
  const s = str.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s.includes('math') || s.includes('arithmetic') || s.includes('hisaab') || s.includes('hisab') || s.includes('ریاضی')) return 'math';
  if (s.includes('science') || s.includes('sci') || s.includes('سائنس')) return 'science';
  if (s.includes('english') || s.includes('eng') || s.includes('انگریزی')) return 'english';
  if (s.includes('urdu') || s.includes('اردو')) return 'urdu';
  if (s.includes('islam') || s.includes('deeniyat') || s.includes('اسلامیات')) return 'islamiat';
  if (s.includes('comput') || s.includes('ict') || s.includes('کمپیوٹر')) return 'computer';
  return s;
};

const findMatchingProductInCatalog = (
  item: {
    title?: string;
    codeOrIsbn?: string;
    series?: string;
    targetClass?: string;
    publisherName?: string;
    matchedPublisherId?: string;
  },
  catalogProducts: MockProduct[],
  fallbackPublisherId?: string
): MockProduct | undefined => {
  if (!catalogProducts || catalogProducts.length === 0) return undefined;

  const cleanCode = (item.codeOrIsbn || '').trim().toLowerCase();
  const rawTitle = (item.title || '').trim();
  const rawSeries = (item.series || '').trim();
  const rawClass = (item.targetClass || '').trim();
  const effectivePubId = item.matchedPublisherId || fallbackPublisherId;

  if (cleanCode) {
    const codeMatch = catalogProducts.find((p) => {
      const b = (p.barcode || '').trim().toLowerCase();
      const s = (p.sku || '').trim().toLowerCase();
      return (
        b === cleanCode ||
        s === cleanCode ||
        s.endsWith(`-${cleanCode}`) ||
        (cleanCode.length >= 3 && (s.includes(cleanCode) || b.includes(cleanCode)))
      );
    });
    if (codeMatch) return codeMatch;
  }

  const pubProducts = effectivePubId
    ? catalogProducts.filter((p) => p.publisherId === effectivePubId || !p.publisherId)
    : catalogProducts;

  const normClass = normalizeClassValue(rawClass);
  const normSubj = normalizeSubject(rawTitle);
  const normSeries = rawSeries ? normalizeText(rawSeries) : '';

  if (normSeries && normClass && normSubj) {
    const match = pubProducts.find((p) => {
      const pSer = normalizeText(p.seriesName || '');
      const pClass = normalizeClassValue(p.targetClass || p.title);
      const pSubj = normalizeSubject(p.title);
      const seriesMatches =
        pSer === normSeries ||
        pSer.includes(normSeries) ||
        normSeries.includes(pSer) ||
        normalizeText(p.title).includes(normSeries);
      return seriesMatches && pClass === normClass && pSubj === normSubj;
    });
    if (match) return match;
  }

  return undefined;
};

// TEST 1: User's Exact Moon Light Kingdom Maths Class 2 Case
console.log('Testing User Scenario: Moon Light -> Kingdom -> Maths -> Class 2 (Stock: 389)...');
const scannedItem = {
  publisherName: 'Moon Light Publishers',
  matchedPublisherId: 'sup_moonlight',
  series: 'Kingdom',
  title: 'Maths',
  targetClass: '2',
  quantity: 50,
  mrp: 780,
  discountPercent: 40,
};

const matched = findMatchingProductInCatalog(scannedItem, mockProducts, 'sup_moonlight');

assert(matched !== undefined, 'CRITICAL: Must match existing product prod_moonlight_math2');
assert.strictEqual(matched?.id, 'prod_moonlight_math2');
assert.strictEqual(matched?.currentStock, 389, 'Initial stock should be 389');

const updatedStock = matched.currentStock + scannedItem.quantity;
assert.strictEqual(updatedStock, 439, '389 + 50 must equal 439');

const unitCost = Math.round(scannedItem.mrp * (1 - scannedItem.discountPercent / 100) * 100) / 100;
const totalCost = Math.round(scannedItem.quantity * unitCost * 100) / 100;
assert.strictEqual(unitCost, 468, 'Unit cost should be 468');
assert.strictEqual(totalCost, 23400, 'Total cost should be 23400');

console.log(`✅ Success: Moon Light Kingdom Maths (Class 2) matched to ID "${matched.id}".`);
console.log(`   Initial Stock: ${matched.currentStock}`);
console.log(`   Scanned Incoming Units: +${scannedItem.quantity}`);
console.log(`   Calculated New Stock: ${updatedStock}`);
console.log(`   Net Addition to Website Inventory Value: PKR ${totalCost}`);

console.log('\n🎉 ALL AI INVOICE SCANNER VERIFICATION TESTS PASSED SUCCESSFULLY!');
