import type {
  ProductDocument,
  ItemClassification,
  PurchaseDocument,
  SupplierDocument,
  PaymentDocument,
} from '../types/database';

export interface PurchaseItemRow {
  productId: string;
  productName: string;
  sku?: string;
  categoryName?: string;
  classification?: ItemClassification;
  publisherName?: string;
  authorOrPublisher?: string;
  targetClass?: string;
  className?: string;
  seriesName?: string;
  currentStock?: number;
  unit?: string;
  mrp: number | '';
  publisherDiscountPercent: number | '';
  quantity: number | '';
  unitCost: number | '';
  totalCost: number;
}

export const CORE_CATEGORIES = [
  'Primary',
  'Middle',
  'Matric',
  'Secondary',
  'Intermediate',
  'Others',
] as const;

export const ITEM_CLASSIFICATIONS: Array<{ value: ItemClassification; label: string }> = [
  { value: 'book', label: 'Book' },
  { value: 'notebook', label: 'Notebook' },
  { value: 'register', label: 'Register' },
  { value: 'stationery', label: 'Stationery' },
  { value: 'general', label: 'General' },
];

/**
 * Extracts unique, alphabetically sorted Author or Publishing House names
 * from existing product records. Ignores empty values and prevents duplicates.
 */
export const getUniqueAuthorsOrPublishers = (products: ProductDocument[]): string[] => {
  const seen = new Set<string>();
  const results: string[] = [];

  for (const p of products) {
    const val = (p.authorOrPublisher || '').trim();
    if (val) {
      const lower = val.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        results.push(val);
      }
    }
  }

  return results.sort((a, b) => a.localeCompare(b));
};

/**
 * Normalizes class strings for matching: strips spaces, slashes, and punctuation.
 * e.g. "Play Group" -> "playgroup", "Prep / KG" -> "prepkg"
 */
export const normalizeClassString = (val?: string): string => {
  if (!val) return '';
  return val.toLowerCase().replace(/[^a-z0-9]/g, '');
};

/**
 * Extracts academic class number (1 through 12) from string.
 * Strictly checks numbers 1 to 12 with word boundaries to avoid false positives (e.g. 100 pages).
 * e.g. "Class 9" -> 9, "9th" -> 9, "Class 10" -> 10, "10" -> 10
 */
export const extractClassNumber = (val?: string): number | null => {
  if (!val) return null;
  const match = val.match(/\b(?:class|grade)?\s*(1[0-2]|[1-9])(?:st|nd|rd|th)?\b/i);
  return match ? parseInt(match[1], 10) : null;
};

/**
 * Resolves a raw class label into a canonical key for exact equality comparison:
 * - "Play Group" / "Playgroup" / "PG" / "Pre-Nursery" -> "pg"
 * - "Nursery" / "Nur" -> "nursery"
 * - "Prep / KG" / "Prep" / "KG" / "Kindergarten" -> "prep_kg"
 * - "Class 1" .. "Class 12" / "9th" / "10" -> "class_1" .. "class_12"
 * - Any other custom label -> exact normalized token string
 */
export const resolveCanonicalClassKey = (val?: string): string | null => {
  if (!val || !val.trim()) return null;
  const raw = val.trim();
  const norm = normalizeClassString(raw);
  if (!norm) return null;

  // 1. Play Group / PG
  if (
    norm === 'playgroup' ||
    norm === 'playgrp' ||
    norm === 'pg' ||
    norm === 'prenursery' ||
    /\bplay\s*group\b|\bplay\s*grp\b|\bpg\b|\bpre[\s-]*nursery\b/i.test(raw)
  ) {
    return 'pg';
  }

  // 2. Nursery
  if (norm === 'nursery' || norm === 'nur' || /\bnursery\b|\bnur\b/i.test(raw)) {
    return 'nursery';
  }

  // 3. Prep / KG / Kindergarten
  if (
    norm === 'prepkg' ||
    norm === 'prep' ||
    norm === 'kg' ||
    norm === 'kindergarten' ||
    norm === 'lowerkg' ||
    norm === 'upperkg' ||
    /\bprep\b|\bkindergarten\b|\bk\.?\s*g\.?\b/i.test(raw)
  ) {
    return 'prep_kg';
  }

  // 4. Numerical Classes (1 through 12)
  const num = extractClassNumber(raw);
  if (num !== null && num >= 1 && num <= 12) {
    return `class_${num}`;
  }

  return `custom_${norm}`;
};

/**
 * Strict class hierarchy matcher using canonical class equality (never loose substring matching):
 * - Uses authoritative `targetClass` / `className` exclusively whenever present so `edition`
 *   labels (e.g. "Level 1", "Lower KG", "A", "C", "1") never hijack another class.
 * - Falls back to `edition` / `title` only for legacy products missing both `targetClass` and `className`.
 * - Strictly separates Class 1 from Class 10 and every other class.
 */
export const matchesClassHierarchy = (product: ProductDocument, targetClass?: string): boolean => {
  if (!targetClass || targetClass === 'all') return true;

  const targetKey = resolveCanonicalClassKey(targetClass);
  if (!targetKey) return true;

  const explicitFields = [product.targetClass, product.className]
    .map((f) => (f || '').trim())
    .filter(Boolean);

  if (explicitFields.length > 0) {
    return explicitFields.some((field) => resolveCanonicalClassKey(field) === targetKey);
  }

  // Fallback for legacy records that lack both targetClass and className
  const legacyFields = [product.edition, product.title]
    .map((f) => (f || '').trim())
    .filter(Boolean);

  for (const field of legacyFields) {
    const legacyKey = resolveCanonicalClassKey(field);
    if (legacyKey && legacyKey === targetKey) {
      return true;
    }
  }

  return false;
};

/**
 * Extracts class sequence sorting rank for a product or class title.
 * Lower classes come first:
 * 1: Play Group / Playgroup / PG / Pre-Nursery
 * 2: Nursery / Nur
 * 3: Prep / KG / Kindergarten / Prep-KG
 * 10: Class 1 / 1st / One
 * 20: Class 2 / 2nd / Two
 * ...
 * 100: Class 10 / 10th / Matric
 * 110: Class 11 / 1st Year / Inter Part 1
 * 120: Class 12 / 2nd Year / Inter Part 2
 * 999: Non-class / General
 */
export const getClassSortRank = (item?: Partial<ProductDocument> | string | null): number => {
  if (!item) return 999;

  let targetClass = '';
  let className = '';
  let edition = '';
  let title = '';

  if (typeof item === 'string') {
    title = item;
  } else {
    targetClass = (item.targetClass || '').trim();
    className = (item.className || '').trim();
    edition = (item.edition || '').trim();
    title = (item.title || '').trim();
  }

  const rawCandidates = [targetClass, className, edition, title].filter(Boolean);
  if (rawCandidates.length === 0) return 999;

  const checkEarlyChildhood = (str: string): number | null => {
    const s = str.toLowerCase();
    // 1. Play Group / PG
    if (
      s.includes('playgroup') ||
      s.includes('play group') ||
      s.includes('playgrp') ||
      /\bpg\b/i.test(s) ||
      s.includes('pre-nursery')
    ) {
      return 1;
    }
    // 2. Nursery
    if (s.includes('nursery') || /\bnur\b/i.test(s)) {
      return 2;
    }
    // 3. Prep / KG
    if (
      s.includes('prep') ||
      s.includes('kindergarten') ||
      /\bkg\b/i.test(s) ||
      /\bk\.g\b/i.test(s)
    ) {
      return 3;
    }
    return null;
  };

  // 1. Check explicit targetClass / className first
  for (const c of [targetClass, className]) {
    if (c) {
      const early = checkEarlyChildhood(c);
      if (early !== null) return early;
      const num = extractClassNumber(c);
      if (num !== null && num >= 1 && num <= 12) {
        return num * 10;
      }
    }
  }

  // 2. Check title / edition for early childhood
  for (const c of [edition, title]) {
    if (c) {
      const early = checkEarlyChildhood(c);
      if (early !== null) return early;
    }
  }

  // 3. Check title / edition for numerical class (1 to 12)
  for (const c of [edition, title]) {
    if (!c) continue;
    const num = extractClassNumber(c);
    if (num !== null && num >= 1 && num <= 12) {
      return num * 10;
    }

    // Check English word numerals (e.g. "Urdu Book One", "Urdu Book Two")
    const lower = c.toLowerCase();
    if (/\b(?:class|grade|book|part)?\s*one\b/i.test(lower)) return 10;
    if (/\b(?:class|grade|book|part)?\s*two\b/i.test(lower)) return 20;
    if (/\b(?:class|grade|book|part)?\s*three\b/i.test(lower)) return 30;
    if (/\b(?:class|grade|book|part)?\s*four\b/i.test(lower)) return 40;
    if (/\b(?:class|grade|book|part)?\s*five\b/i.test(lower)) return 50;
    if (/\b(?:class|grade|book|part)?\s*six\b/i.test(lower)) return 60;
    if (/\b(?:class|grade|book|part)?\s*seven\b/i.test(lower)) return 70;
    if (/\b(?:class|grade|book|part)?\s*eight\b/i.test(lower)) return 80;
    if (/\b(?:class|grade|book|part)?\s*nine\b/i.test(lower)) return 90;
    if (/\b(?:class|grade|book|part)?\s*ten\b/i.test(lower)) return 100;
    if (/\b(?:class|grade|book|part)?\s*eleven\b/i.test(lower)) return 110;
    if (/\b(?:class|grade|book|part)?\s*twelve\b/i.test(lower)) return 120;
  }

  return 999;
};

/**
 * Compare two products by natural academic class sequence:
 * Playgroup -> Nursery -> Prep / KG -> Class 1 -> Class 2 -> ... -> Class 12.
 * Ties are broken by series name, then title, then SKU.
 */
export const compareProductsByClassSequence = (
  a: Partial<ProductDocument>,
  b: Partial<ProductDocument>
): number => {
  const rankA = getClassSortRank(a);
  const rankB = getClassSortRank(b);

  if (rankA !== rankB) {
    return rankA - rankB;
  }

  // Secondary sort by seriesName if available
  const seriesA = (a.seriesName || '').trim().toLowerCase();
  const seriesB = (b.seriesName || '').trim().toLowerCase();
  if (seriesA && seriesB && seriesA !== seriesB) {
    return seriesA.localeCompare(seriesB);
  }

  // Tertiary sort by title
  const titleA = (a.title || '').trim().toLowerCase();
  const titleB = (b.title || '').trim().toLowerCase();
  if (titleA !== titleB) {
    return titleA.localeCompare(titleB);
  }

  // Quaternary sort by SKU
  const skuA = (a.sku || '').trim().toLowerCase();
  const skuB = (b.sku || '').trim().toLowerCase();
  return skuA.localeCompare(skuB);
};

/**
 * Immutably sorts an array of products by academic class sequence.
 */
export const sortProductsByClassSequence = <T extends Partial<ProductDocument>>(products: T[]): T[] => {
  return [...products].sort(compareProductsByClassSequence);
};

/**
 * Normalizes publisher keys: strips common prefixes (pub_, sup_, publisher_, supplier_)
 * and collapses non-alphanumeric characters for flexible matching.
 * e.g. "pub_algaba" -> "algaba", "sup_algaba" -> "algaba", "Al-Gaba" -> "algaba"
 */
export const normalizePublisherKey = (val?: string): string => {
  if (!val) return '';
  return val
    .toLowerCase()
    .replace(/^(pub_|sup_|publisher_|supplier_)/, '')
    .replace(/[^a-z0-9]/g, '');
};

/**
 * Intelligent publisher matcher supporting dedicated publisherId, normalized slug matching,
 * and authorOrPublisher fallback across legacy and new catalog entries.
 */
export const matchesPublisherHierarchy = (
  product: ProductDocument,
  publisherFilter?: string,
  publisherName?: string
): boolean => {
  if (!publisherFilter || publisherFilter === 'all') return true;

  const targetId = publisherFilter.trim();
  const targetIdLower = targetId.toLowerCase();
  const targetNorm = normalizePublisherKey(targetId);
  const targetName = (publisherName || '').trim().toLowerCase();
  const targetNameNorm = normalizePublisherKey(targetName);

  const prodPubId = (product.publisherId || '').trim().toLowerCase();
  const prodPubIdNorm = normalizePublisherKey(prodPubId);
  const prodPubName = (product.publisherName || '').trim().toLowerCase();
  const prodPubNameNorm = normalizePublisherKey(prodPubName);
  const prodAuthorPub = (product.authorOrPublisher || '').trim().toLowerCase();
  const prodAuthorPubNorm = normalizePublisherKey(prodAuthorPub);

  // 1. Direct Exact ID match
  if (prodPubId && prodPubId === targetIdLower) return true;

  // 2. Normalized ID match (e.g. sup_algaba vs pub_algaba vs pub_al_gaba)
  if (prodPubIdNorm && targetNorm && prodPubIdNorm === targetNorm) return true;

  // 3. Match against explicitly provided publisherName parameter
  if (targetName) {
    if (prodPubName && (prodPubName === targetName || prodPubName.includes(targetName) || targetName.includes(prodPubName))) {
      return true;
    }
    if (prodAuthorPub && (prodAuthorPub === targetName || prodAuthorPub.includes(targetName) || targetName.includes(prodAuthorPub))) {
      return true;
    }
    if (prodPubNameNorm && targetNameNorm && (prodPubNameNorm.includes(targetNameNorm) || targetNameNorm.includes(prodPubNameNorm))) {
      return true;
    }
    if (prodAuthorPubNorm && targetNameNorm && (prodAuthorPubNorm.includes(targetNameNorm) || targetNameNorm.includes(prodAuthorPubNorm))) {
      return true;
    }
  }

  // 4. Match targetId (or targetNorm) against product publisher names (when publisherFilter is slug, code, or name)
  if (targetNorm && targetNorm.length >= 3) {
    if (prodPubNameNorm && (prodPubNameNorm.includes(targetNorm) || targetNorm.includes(prodPubNameNorm))) {
      return true;
    }
    if (prodAuthorPubNorm && (prodAuthorPubNorm.includes(targetNorm) || targetNorm.includes(prodAuthorPubNorm))) {
      return true;
    }
    if (prodPubIdNorm && (prodPubIdNorm.includes(targetNorm) || targetNorm.includes(prodPubIdNorm))) {
      return true;
    }
  }

  // 5. Direct substring match on raw targetIdLower
  if (targetIdLower && targetIdLower.length >= 3) {
    if (prodPubName && (prodPubName === targetIdLower || prodPubName.includes(targetIdLower) || targetIdLower.includes(prodPubName))) {
      return true;
    }
    if (prodAuthorPub && (prodAuthorPub === targetIdLower || prodAuthorPub.includes(targetIdLower) || targetIdLower.includes(prodAuthorPub))) {
      return true;
    }
  }

  // 6. Publisher code detection in SKU (Moon Light MOO/MNL, Al-Gaba GAB/AGB, etc.)
  if (targetNorm.includes('moon') || targetName.includes('moon')) {
    if (product.sku && (product.sku.toUpperCase().includes('MOO') || product.sku.toUpperCase().includes('MNL'))) {
      return true;
    }
  }
  if (targetNorm.includes('gaba') || targetName.includes('gaba')) {
    if (product.sku && (product.sku.toUpperCase().includes('GAB') || product.sku.toUpperCase().includes('AGB'))) {
      return true;
    }
  }

  return false;
};

export const normalizeSeriesString = (val?: string): string => {
  if (!val) return '';
  return val
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/oo/g, 'o')
    .replace(/ool/g, 'ol')
    .replace(/ify/g, 'fy')
    .replace(/ofy/g, 'fy');
};

const normalizeSeriesExact = (val?: string): string =>
  (val || '').replace(/\s+/g, ' ').trim().toLowerCase();

const stripSeriesPrefix = (val: string): string =>
  val.replace(/^(ser_|series_)/, '');

/**
 * Exact series matcher using canonical seriesId / seriesName equality.
 * - Never matches a shorter series name inside a longer series name (e.g. "New Kingdom" vs "Kingdom").
 * - When a product already carries an explicit `seriesId` or `seriesName`, ONLY exact series equality
 *   is evaluated (no title substring fallbacks).
 * - Falls back to title matching ONLY for legacy products lacking both `seriesId` and `seriesName`.
 */
export const matchesSeriesHierarchy = (
  product: ProductDocument,
  seriesFilter?: string,
  seriesName?: string
): boolean => {
  if (!seriesFilter || seriesFilter === 'all') return true;

  const targetIdRaw = seriesFilter.trim();
  const targetIdLower = targetIdRaw.toLowerCase();
  const targetIdCompact = normalizeSeriesString(stripSeriesPrefix(targetIdLower));
  const targetNameExact = normalizeSeriesExact(seriesName);
  const targetNameCompact = normalizeSeriesString(targetNameExact);

  const prodSerId = (product.seriesId || '').trim().toLowerCase();
  const prodSerIdCompact = normalizeSeriesString(stripSeriesPrefix(prodSerId));
  const prodSerNameExact = normalizeSeriesExact(product.seriesName);
  const prodSerNameCompact = normalizeSeriesString(prodSerNameExact);

  // 1. Direct canonical Series ID equality
  if (prodSerId && prodSerId === targetIdLower) return true;
  if (prodSerIdCompact && targetIdCompact && prodSerIdCompact === targetIdCompact) return true;

  // 2. Product already has explicit series metadata (seriesId or seriesName):
  //    enforce strict equality on exact series identity — never partial .includes() or title hijack.
  if (prodSerId || prodSerNameExact) {
    if (prodSerNameExact) {
      if (targetNameExact && prodSerNameExact === targetNameExact) return true;
      if (targetNameCompact && prodSerNameCompact && prodSerNameCompact === targetNameCompact) {
        return true;
      }

      const isPrefixedId = /^(ser_|series_)/.test(targetIdLower);
      if (!isPrefixedId) {
        if (prodSerNameExact === normalizeSeriesExact(targetIdRaw)) return true;
        if (prodSerNameCompact && targetIdCompact && prodSerNameCompact === targetIdCompact) {
          return true;
        }
      } else if (product.publisherId && prodSerNameCompact) {
        // Support deterministic `ser_<pubSlug>_<serSlug>` equality even when product lacks `seriesId`
        // and caller only provided `series.id` without `seriesName`.
        const pubSlugCompact = normalizeSeriesString(
          product.publisherId.trim().toLowerCase().replace(/^pub_/, '').slice(0, 20)
        );
        if (pubSlugCompact && targetIdCompact.startsWith(pubSlugCompact)) {
          const derivedSerCompact = targetIdCompact.slice(pubSlugCompact.length);
          if (derivedSerCompact && derivedSerCompact === prodSerNameCompact) {
            return true;
          }
        }
      }
    }

    return false;
  }

  // 3. Legacy fallback ONLY for old products missing BOTH product.seriesId and product.seriesName
  const titleExact = normalizeSeriesExact(product.title);
  const titleCompact = normalizeSeriesString(product.title);

  if (targetNameExact && titleExact) {
    if (titleExact === targetNameExact) return true;
    const escaped = targetNameExact.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordsPattern = new RegExp(`(^|\\W)${escaped}(\\W|$)`, 'i');
    if (wordsPattern.test(titleExact)) return true;
    if (
      titleCompact &&
      targetNameCompact &&
      targetNameCompact.length >= 4 &&
      titleCompact.includes(targetNameCompact)
    ) {
      return true;
    }
  }

  if (!/^(ser_|series_)/.test(targetIdLower) && targetIdCompact && targetIdCompact.length >= 3) {
    if (titleCompact && titleCompact.includes(targetIdCompact)) {
      return true;
    }
  }

  return false;
};

/**
 * Multi-token substring search across all product properties:
 * Every word in the query must match title, SKU, barcode, publisher, series, edition, class, etc.
 * Supports spaced and unspaced matching (e.g. "Moonlight" matches "Moon Light", "Playgroup" matches "Play Group").
 */
export const matchesSearchTokens = (product: ProductDocument, searchTerm: string): boolean => {
  const clean = searchTerm.trim().toLowerCase();
  if (!clean) return true;

  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const rawHaystack = [
    product.title,
    product.sku,
    product.barcode,
    product.qrCode,
    product.publisherName,
    product.seriesName,
    product.authorOrPublisher,
    product.edition,
    product.targetClass,
    product.className,
    product.categoryName,
    product.classification,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const compactHaystack = rawHaystack.replace(/[^a-z0-9]/g, '');

  return tokens.every((token) => {
    const compactToken = token.replace(/[^a-z0-9]/g, '');
    return (
      rawHaystack.includes(token) ||
      (compactToken.length >= 3 && compactHaystack.includes(compactToken))
    );
  });
};

export const isStructuredProductCode = (term: string): boolean => {
  const clean = (term || '').trim();
  return clean.length >= 2 && /[0-9-]/.test(clean);
};

export interface ProductFilterCriteria {
  classification?: ItemClassification | 'all';
  categoryId?: string | 'all';
  status?: 'all' | 'active' | 'inactive';
  stockStatus?: 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
  publisherId?: string | 'all';
  publisherName?: string;
  seriesId?: string | 'all';
  seriesName?: string;
  targetClass?: string | 'all';
  searchTerm?: string;
}

export const matchesStockStatusFilter = (
  product: ProductDocument,
  stockStatus?: ProductFilterCriteria['stockStatus']
): boolean => {
  if (!stockStatus || stockStatus === 'all') return true;
  const stock = product.currentStock || 0;
  const threshold = product.lowStockThreshold || 0;
  if (stockStatus === 'out_of_stock') return stock <= 0;
  if (stockStatus === 'low_stock') return stock > 0 && stock <= threshold;
  if (stockStatus === 'in_stock') return stock > threshold;
  return true;
};

/**
 * Evaluates all catalog filters consistently against a candidate product.
 * Zero-stock active products remain visible unless a stockStatus filter excludes them.
 */
export const matchesProductFilters = (
  product: ProductDocument,
  filters: ProductFilterCriteria = {}
): boolean => {
  if (filters.status === 'active' && product.isActive !== true) return false;
  if (filters.status === 'inactive' && product.isActive !== false) return false;

  if (
    filters.classification &&
    filters.classification !== 'all' &&
    product.classification !== filters.classification
  ) {
    return false;
  }

  if (
    filters.categoryId &&
    filters.categoryId !== 'all' &&
    product.categoryId !== filters.categoryId
  ) {
    return false;
  }

  if (!matchesStockStatusFilter(product, filters.stockStatus)) return false;

  if (
    filters.publisherId &&
    filters.publisherId !== 'all' &&
    !matchesPublisherHierarchy(product, filters.publisherId, filters.publisherName)
  ) {
    return false;
  }

  if (
    filters.seriesId &&
    filters.seriesId !== 'all' &&
    !matchesSeriesHierarchy(product, filters.seriesId, filters.seriesName)
  ) {
    return false;
  }

  if (
    filters.targetClass &&
    filters.targetClass !== 'all' &&
    !matchesClassHierarchy(product, filters.targetClass)
  ) {
    return false;
  }

  if (filters.searchTerm && filters.searchTerm.trim()) {
    if (!matchesSearchTokens(product, filters.searchTerm)) return false;
  }

  return true;
};

/**
 * Filter helper matching products by:
 * 1. Classification Filter
 * 2. Category Filter
 * 3. Author / Publishing House Filter
 * 4. Dedicated Publisher Hierarchy (ID + Name)
 * 5. Dedicated Series Hierarchy (ID + Name)
 * 6. Academic Class Hierarchy (Playgroup, Nursery, Prep/KG, Class 1-10)
 * 7. Multi-token text search (Title, SKU, Barcode, Edition, etc.)
 */
export const matchesProductSearch = (
  product: ProductDocument,
  searchTerm: string,
  categoryFilter: string,
  classificationFilter: string,
  authorOrPublisherFilter: string = 'all',
  publisherFilter: string = 'all',
  seriesFilter: string = 'all',
  classFilter: string = 'all',
  publisherName?: string,
  seriesName?: string
): boolean => {
  // 1. Classification Filter
  if (classificationFilter !== 'all' && product.classification !== classificationFilter) {
    return false;
  }

  // 2. Category Filter
  if (categoryFilter !== 'all') {
    const targetCat = categoryFilter.toLowerCase();
    const prodCatName = (product.categoryName || '').toLowerCase();
    const prodCatId = (product.categoryId || '').toLowerCase();
    const isDirectMatch = prodCatName === targetCat || prodCatName.includes(targetCat);
    const isIdMatch = prodCatId.includes(targetCat) || prodCatId.replace('cat_', '') === targetCat;
    if (!isDirectMatch && !isIdMatch) {
      return false;
    }
  }

  // 3. Author / Publishing House Filter (Legacy)
  if (authorOrPublisherFilter !== 'all') {
    const targetAuthor = authorOrPublisherFilter.trim().toLowerCase();
    const prodAuthor = (product.authorOrPublisher || '').trim().toLowerCase();
    if (prodAuthor !== targetAuthor && !prodAuthor.includes(targetAuthor)) {
      return false;
    }
  }

  // 4. Dedicated Hierarchical Publisher Filter
  if (!matchesPublisherHierarchy(product, publisherFilter, publisherName)) {
    return false;
  }

  // 5. Dedicated Hierarchical Series Filter
  if (!matchesSeriesHierarchy(product, seriesFilter, seriesName)) {
    return false;
  }

  // 6. Dedicated Hierarchical Class Filter
  if (!matchesClassHierarchy(product, classFilter)) {
    return false;
  }

  // 7. Multi-token text search query
  if (!matchesSearchTokens(product, searchTerm)) {
    return false;
  }

  return true;
};

/**
 * Rounds unit cost to 6 decimal places internally to prevent premature 2-decimal rounding drift
 * before multiplying by quantity (e.g. 35 * (1 - 42.5/100) = 20.125 -> 20.125 * 100 = 2012.50).
 */
export const roundPurchaseUnitCost = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 1_000_000) / 1_000_000;
  return res === 0 ? 0 : res;
};

/**
 * Rounds extended line totals and invoice totals to 2 decimal places using epsilon-safe rounding.
 */
export const roundPurchaseLineTotal = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

/**
 * Calculates exact discounted unit cost from MRP and publisher discount percentage
 * using integer-scaled percentage math to avoid floating-point drift.
 */
export const calculatePurchaseUnitCost = (mrp: number, discountPercent: number): number => {
  const m = Math.max(0, Number(mrp) || 0);
  const disc = Math.max(0, Math.min(100, Number(discountPercent) || 0));
  if (m === 0) return 0;
  const remainingPctScaled = Math.round((100 - disc) * 1_000_000);
  return roundPurchaseUnitCost((m * remainingPctScaled) / 100_000_000);
};

/**
 * Calculates purchase invoice subtotal, grand total, and remaining balance from rounded line totals.
 */
export const calculatePurchaseInvoiceTotals = (
  items: Array<Pick<PurchaseItemRow, 'totalCost'>>,
  discountAmount: number | '' = 0,
  paidAmount: number | '' = 0
): { subtotal: number; grandTotal: number; remainingBalance: number } => {
  const subtotal = roundPurchaseLineTotal(
    items.reduce((acc, row) => acc + roundPurchaseLineTotal(Number(row.totalCost) || 0), 0)
  );
  const disc = Math.max(0, Number(discountAmount) || 0);
  const grandTotal = roundPurchaseLineTotal(Math.max(0, subtotal - disc));
  const paid = Math.max(0, Number(paidAmount) || 0);
  const remainingBalance = roundPurchaseLineTotal(Math.max(0, grandTotal - paid));
  return { subtotal, grandTotal, remainingBalance };
};

/**
 * Adds a product to invoice or increments quantity if already present.
 * Strictly prevents accidental duplicate rows.
 */
export const addOrIncrementPurchaseItem = (
  currentItems: PurchaseItemRow[],
  product: ProductDocument,
  quantityToAdd = 1
): { updatedItems: PurchaseItemRow[]; isIncrement: boolean; updatedIndex: number } => {
  const existingIndex = currentItems.findIndex((item) => item.productId === product.id);
  const qty = Math.max(1, Number(quantityToAdd) || 1);

  if (existingIndex >= 0) {
    const updated = [...currentItems];
    const existing = { ...updated[existingIndex] };
    const currentQty = typeof existing.quantity === 'number' ? existing.quantity : 1;
    const newQty = currentQty + qty;
    const unitCost = typeof existing.unitCost === 'number'
      ? existing.unitCost
      : roundPurchaseUnitCost(Number(product.costPrice) || 0);
    const newTotal = roundPurchaseLineTotal(newQty * unitCost);

    existing.quantity = newQty;
    existing.unitCost = unitCost;
    existing.totalCost = newTotal;
    if (!existing.targetClass && (product.targetClass || product.className)) {
      existing.targetClass = product.targetClass || product.className;
      existing.className = product.className || product.targetClass;
    }
    if (!existing.seriesName && product.seriesName) {
      existing.seriesName = product.seriesName;
    }
    if (!existing.publisherName && (product.publisherName || product.authorOrPublisher)) {
      existing.publisherName = product.publisherName || product.authorOrPublisher;
    }
    updated[existingIndex] = existing;

    return { updatedItems: updated, isIncrement: true, updatedIndex: existingIndex };
  }

  const mrp = Number(product.retailPrice || product.originalPrice) || 0;
  const defaultPubDisc = typeof product.publisherDiscountPercent === 'number'
    ? product.publisherDiscountPercent
    : (mrp > 0 ? Math.max(0, Math.round(((mrp - product.costPrice) / mrp) * 10000) / 100) : 0);
  const defaultCost = mrp > 0
    ? calculatePurchaseUnitCost(mrp, defaultPubDisc)
    : roundPurchaseUnitCost(Number(product.costPrice) || 0);

  const totalCost = roundPurchaseLineTotal(qty * defaultCost);

  const newItem: PurchaseItemRow = {
    productId: product.id,
    productName: product.title,
    sku: product.sku,
    categoryName: product.categoryName || '',
    classification: product.classification,
    publisherName: product.publisherName || product.authorOrPublisher || '',
    authorOrPublisher: product.authorOrPublisher || '',
    targetClass: product.targetClass || product.className,
    className: product.className || product.targetClass,
    seriesName: product.seriesName,
    currentStock: product.currentStock,
    unit: product.unit || 'piece',
    mrp: mrp || defaultCost,
    publisherDiscountPercent: defaultPubDisc,
    quantity: qty,
    unitCost: defaultCost,
    totalCost: totalCost,
  };

  return { updatedItems: [...currentItems, newItem], isIncrement: false, updatedIndex: currentItems.length };
};

/**
 * Handles updating Quantity, MRP, Publisher Discount %, Unit Cost (Rate), or Total Amount in an invoice item row.
 * Retains full unit-cost precision internally and rounds only the final extended line total to 2 decimal places.
 */
export const updatePurchaseItemField = (
  item: PurchaseItemRow,
  field: 'quantity' | 'mrp' | 'publisherDiscountPercent' | 'unitCost' | 'totalCost',
  value: number | ''
): PurchaseItemRow => {
  const updated = { ...item };

  if (field === 'quantity') {
    updated.quantity = value;
    const q = typeof value === 'number' ? value : 0;
    const rate = typeof updated.unitCost === 'number' ? updated.unitCost : 0;
    updated.totalCost = roundPurchaseLineTotal(q * rate);
  } else if (field === 'mrp') {
    updated.mrp = value;
    const m = typeof value === 'number' ? value : 0;
    const disc = typeof updated.publisherDiscountPercent === 'number' ? updated.publisherDiscountPercent : 0;
    const cost = calculatePurchaseUnitCost(m, disc);
    updated.unitCost = cost;
    const q = typeof updated.quantity === 'number' ? updated.quantity : 0;
    updated.totalCost = roundPurchaseLineTotal(q * cost);
  } else if (field === 'publisherDiscountPercent') {
    updated.publisherDiscountPercent = value;
    const m = typeof updated.mrp === 'number' ? updated.mrp : 0;
    const disc = typeof value === 'number' ? Math.max(0, Math.min(100, value)) : 0;
    const cost = calculatePurchaseUnitCost(m, disc);
    updated.unitCost = cost;
    const q = typeof updated.quantity === 'number' ? updated.quantity : 0;
    updated.totalCost = roundPurchaseLineTotal(q * cost);
  } else if (field === 'unitCost') {
    updated.unitCost = value;
    const q = typeof updated.quantity === 'number' ? updated.quantity : 0;
    const rate = typeof value === 'number' ? value : 0;
    updated.totalCost = roundPurchaseLineTotal(q * rate);
    const m = typeof updated.mrp === 'number' ? updated.mrp : 0;
    if (m > 0 && typeof value === 'number') {
      updated.publisherDiscountPercent = Math.max(0, Math.round(((m - rate) / m) * 10000) / 100);
    }
  } else if (field === 'totalCost') {
    const total = typeof value === 'number' ? roundPurchaseLineTotal(Math.max(0, value)) : 0;
    updated.totalCost = total;
    const q = typeof updated.quantity === 'number' ? updated.quantity : 0;
    if (q > 0) {
      const calculatedUnit = roundPurchaseUnitCost(total / q);
      updated.unitCost = calculatedUnit;
      const m = typeof updated.mrp === 'number' ? updated.mrp : 0;
      if (m > 0) {
        updated.publisherDiscountPercent = Math.max(0, Math.round(((m - calculatedUnit) / m) * 10000) / 100);
      }
    }
  }

  return updated;
};

export interface PurchaseFilterCriteria {
  supplierId?: string | 'all';
  paymentMethod?: string | 'all';
  startDate?: string;
  endDate?: string;
  searchTerm?: string;
}

/**
 * Normalizes search tokens so spacing/hyphen variants such as "Al Gaba" vs "Al-Gaba"
 * or "PUR-2026-3451" vs "PUR 2026 3451" match reliably across Purchases and Suppliers.
 */
export const normalizePurchaseSearchText = (value?: string): string => {
  if (!value) return '';
  return String(value)
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim();
};

/**
 * Checks whether a Purchase document matches a normalized search query across
 * document ID, invoice number, supplier name, item title, item publisher, SKU, and series.
 */
export const matchesPurchaseSearchTerm = (
  purchase: Pick<PurchaseDocument, 'purchaseInvoiceNo' | 'supplierName' | 'items'> & { id?: string },
  searchTerm?: string
): boolean => {
  const normalizedQuery = normalizePurchaseSearchText(searchTerm);
  if (!normalizedQuery) return true;
  const compactQuery = normalizedQuery.replace(/\s+/g, '');

  const fields: string[] = [
    purchase.id || '',
    purchase.purchaseInvoiceNo || '',
    purchase.supplierName || '',
  ];

  for (const item of purchase.items || []) {
    if (item.productName) fields.push(item.productName);
    if (item.publisherName) fields.push(item.publisherName);
    if (item.sku) fields.push(item.sku);
    if (item.seriesName) fields.push(item.seriesName);
  }

  return fields.some((raw) => {
    const norm = normalizePurchaseSearchText(raw);
    if (!norm) return false;
    if (norm.includes(normalizedQuery)) return true;
    return norm.replace(/\s+/g, '').includes(compactQuery);
  });
};

/**
 * Evaluates all active Purchase Intake filters (supplier, payment mode, date bounds, search).
 */
export const matchesPurchaseFilters = (
  purchase: PurchaseDocument,
  filters: PurchaseFilterCriteria = {}
): boolean => {
  if (filters.supplierId && filters.supplierId !== 'all' && purchase.supplierId !== filters.supplierId) {
    return false;
  }

  if (filters.paymentMethod && filters.paymentMethod !== 'all' && purchase.paymentMethod !== filters.paymentMethod) {
    return false;
  }

  const purchaseYmd = String(purchase.purchaseDate || '').slice(0, 10);
  if (filters.startDate && (!purchaseYmd || purchaseYmd < filters.startDate)) {
    return false;
  }
  if (filters.endDate && (!purchaseYmd || purchaseYmd > filters.endDate)) {
    return false;
  }

  if (filters.searchTerm && filters.searchTerm.trim()) {
    return matchesPurchaseSearchTerm(purchase, filters.searchTerm);
  }

  return true;
};

/**
 * Deduplicates by purchase ID, applies all active search/filter criteria, and sorts
 * newest-first (createdAt descending, fallback to purchaseDate descending, then id).
 */
export const filterAndSortPurchases = (
  purchases: PurchaseDocument[],
  filters: PurchaseFilterCriteria = {}
): PurchaseDocument[] => {
  const uniqueById = new Map<string, PurchaseDocument>();
  for (const p of purchases) {
    if (p && p.id && !uniqueById.has(p.id)) {
      uniqueById.set(p.id, p);
    }
  }

  const matched = Array.from(uniqueById.values()).filter((p) =>
    matchesPurchaseFilters(p, filters)
  );

  matched.sort((a, b) => {
    const timeA = new Date(a.createdAt || a.purchaseDate).getTime();
    const timeB = new Date(b.createdAt || b.purchaseDate).getTime();
    if (timeB !== timeA) return timeB - timeA;
    return b.id.localeCompare(a.id);
  });

  return matched;
};

/**
 * Enforces payment mode consistency for purchase intake:
 * - 'cash' ("Paid in Full") always settles full grandTotal (remainingBalance = 0).
 * - 'credit' / 'bank_transfer' settles paidAmount cleanly and leaves any unpaid remainder.
 */
export const resolvePurchasePaidAndRemaining = (
  grandTotal: number,
  paidAmount: number,
  paymentMethod: 'cash' | 'bank_transfer' | 'credit'
): { paidAmount: number; remainingBalance: number } => {
  const safeGrandTotal = roundPurchaseLineTotal(Math.max(0, Number(grandTotal) || 0));
  if (paymentMethod === 'cash') {
    return { paidAmount: safeGrandTotal, remainingBalance: 0 };
  }
  const safePaid = roundPurchaseLineTotal(Math.max(0, Number(paidAmount) || 0));
  const remainingBalance = roundPurchaseLineTotal(Math.max(0, safeGrandTotal - safePaid));
  return { paidAmount: safePaid, remainingBalance };
};

export interface SupplierLedgerReconciliation {
  supplierId: string;
  supplierName: string;
  billCount: number;
  totalUnits: number;
  totalPurchased: number;
  cashBillCount: number;
  cashTotal: number;
  creditBillCount: number;
  creditTotal: number;
  bankTransferBillCount: number;
  bankTransferTotal: number;
  paidAtPurchaseTotal: number;
  openBillsRemainingTotal: number;
  settlementPaymentsCount: number;
  settlementPaymentsTotal: number;
  expectedPayableBalance: number;
  recordedCurrentBalance: number;
  variance: number;
  isReconciled: boolean;
  anomalousCashBills: Array<{
    id: string;
    purchaseInvoiceNo: string;
    grandTotal: number;
    paidAmount: number;
    remainingBalance: number;
  }>;
}

/**
 * Reconciles a Supplier's ledger balance from raw purchase invoices and supplier settlement payments.
 */
export const reconcileSupplierAccountTotals = (
  supplier: Pick<SupplierDocument, 'id' | 'companyName' | 'currentBalance'>,
  purchases: PurchaseDocument[],
  payments: PaymentDocument[] = []
): SupplierLedgerReconciliation => {
  const supplierPurchases = purchases.filter((p) => p.supplierId === supplier.id);
  const supplierPayments = payments.filter(
    (p) => p.targetType === 'supplier_payable' && p.referenceId === supplier.id
  );

  let totalUnits = 0;
  let totalPurchased = 0;
  let cashBillCount = 0;
  let cashTotal = 0;
  let creditBillCount = 0;
  let creditTotal = 0;
  let bankTransferBillCount = 0;
  let bankTransferTotal = 0;
  let paidAtPurchaseTotal = 0;
  let openBillsRemainingTotal = 0;
  const anomalousCashBills: SupplierLedgerReconciliation['anomalousCashBills'] = [];

  for (const p of supplierPurchases) {
    const gt = roundPurchaseLineTotal(Number(p.grandTotal || 0));
    const paid = roundPurchaseLineTotal(Number(p.paidAmount || 0));
    const rem = roundPurchaseLineTotal(Number(p.remainingBalance || 0));

    totalPurchased += gt;
    paidAtPurchaseTotal += paid;
    openBillsRemainingTotal += rem;
    totalUnits += (p.items || []).reduce((s, it) => s + Number(it.quantity || 0), 0);

    if (p.paymentMethod === 'cash') {
      cashBillCount += 1;
      cashTotal += gt;
      if (rem > 0.005) {
        anomalousCashBills.push({
          id: p.id,
          purchaseInvoiceNo: p.purchaseInvoiceNo,
          grandTotal: gt,
          paidAmount: paid,
          remainingBalance: rem,
        });
      }
    } else if (p.paymentMethod === 'bank_transfer') {
      bankTransferBillCount += 1;
      bankTransferTotal += gt;
    } else {
      creditBillCount += 1;
      creditTotal += gt;
    }
  }

  const settlementPaymentsTotal = roundPurchaseLineTotal(
    supplierPayments.reduce((s, p) => s + Number(p.amount || 0), 0)
  );
  const expectedPayableBalance = roundPurchaseLineTotal(
    Math.max(0, roundPurchaseLineTotal(openBillsRemainingTotal) - settlementPaymentsTotal)
  );
  const recordedCurrentBalance = roundPurchaseLineTotal(Number(supplier.currentBalance || 0));
  const variance = roundPurchaseLineTotal(recordedCurrentBalance - expectedPayableBalance);

  return {
    supplierId: supplier.id,
    supplierName: supplier.companyName,
    billCount: supplierPurchases.length,
    totalUnits,
    totalPurchased: roundPurchaseLineTotal(totalPurchased),
    cashBillCount,
    cashTotal: roundPurchaseLineTotal(cashTotal),
    creditBillCount,
    creditTotal: roundPurchaseLineTotal(creditTotal),
    bankTransferBillCount,
    bankTransferTotal: roundPurchaseLineTotal(bankTransferTotal),
    paidAtPurchaseTotal: roundPurchaseLineTotal(paidAtPurchaseTotal),
    openBillsRemainingTotal: roundPurchaseLineTotal(openBillsRemainingTotal),
    settlementPaymentsCount: supplierPayments.length,
    settlementPaymentsTotal,
    expectedPayableBalance,
    recordedCurrentBalance,
    variance,
    isReconciled: Math.abs(variance) < 0.01,
    anomalousCashBills,
  };
};

/**
 * Determines whether Inventory should fetch & display products automatically:
 * - True whenever Search has a term, OR whenever the user selects Publisher (Case 1),
 *   Publisher + Series (Case 2), Publisher + Series + Class (Case 3), or standalone Class.
 * - False on initial load when all hierarchy filters are 'all' and search is empty.
 */
export const shouldDisplayInventoryProducts = (
  filters: Pick<ProductFilterCriteria, 'publisherId' | 'seriesId' | 'targetClass' | 'searchTerm'>
): boolean => {
  const isSearching = Boolean(filters.searchTerm && filters.searchTerm.trim().length > 0);
  if (isSearching) return true;

  const hasPublisher = Boolean(filters.publisherId && filters.publisherId !== 'all');
  const hasSeries = Boolean(filters.seriesId && filters.seriesId !== 'all');
  const hasClass = Boolean(filters.targetClass && filters.targetClass !== 'all');
  return hasPublisher || hasSeries || hasClass;
};

/**
 * Computes ordered relevant Class dropdown options for the selected Publisher / Series scope.
 * Falls back to `standardClasses` until products load or if none define explicit classes.
 */
export const getRelevantClassesForInventoryScope = (params: {
  publisherProducts: readonly ProductDocument[];
  seriesId?: string;
  seriesName?: string;
  standardClasses: readonly string[];
}): string[] => {
  const { publisherProducts, seriesId, seriesName, standardClasses } = params;
  if (!publisherProducts || publisherProducts.length === 0) {
    return [...standardClasses];
  }

  const scoped =
    seriesId && seriesId !== 'all'
      ? publisherProducts.filter((p) => matchesSeriesHierarchy(p, seriesId, seriesName))
      : publisherProducts;

  const classByRank = new Map<string, { label: string; rank: number }>();
  for (const prod of scoped) {
    const raw = (prod.targetClass || prod.className || '').trim();
    if (!raw) continue;
    const rank = getClassSortRank(raw);
    const key = rank !== 999 ? `rank_${rank}` : `raw_${raw.toLowerCase()}`;
    if (!classByRank.has(key)) {
      classByRank.set(key, { label: raw, rank });
    }
  }

  if (classByRank.size === 0) {
    return [...standardClasses];
  }

  return Array.from(classByRank.values())
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
    })
    .map((entry) => entry.label);
};

/**
 * In Purchase Intake (Books mode), keeps the product list empty initially when no
 * Publisher / Series / Class filter or search term is active, and shows matching
 * products as soon as Publisher (Case 1), Publisher + Series (Case 2),
 * Publisher + Series + Class (Case 3), or Search (Case 4) is entered.
 */
export const shouldDisplayPurchaseModalBooks = (params: {
  publisherFilter: string;
  seriesFilter: string;
  classFilter: string;
  seriesCount?: number;
  searchTerm?: string;
}): boolean => {
  const hasSearch = Boolean(params.searchTerm && params.searchTerm.trim().length > 0);
  if (hasSearch) return true;

  const hasPub = Boolean(params.publisherFilter && params.publisherFilter !== 'all');
  const hasSer = Boolean(params.seriesFilter && params.seriesFilter !== 'all');
  const hasCls = Boolean(params.classFilter && params.classFilter !== 'all');
  return hasPub || hasSer || hasCls;
};

export interface PurchaseItemDisplayMeta {
  publisher: string;
  series: string;
  className: string;
  summaryParts: string[];
}

/**
 * Resolves compact display metadata (Pub, Series, Class) for Purchase Intake Edit rows
 * and View Itemized Invoice rows, falling back cleanly to catalog product records when
 * historical invoice items lack denormalized metadata snapshots.
 */
export const resolvePurchaseItemDisplayMeta = (
  item: {
    productId?: string;
    publisherName?: string | null;
    authorOrPublisher?: string | null;
    seriesName?: string | null;
    targetClass?: string | null;
    className?: string | null;
  },
  catalogProduct?: Pick<
    ProductDocument,
    'publisherName' | 'authorOrPublisher' | 'seriesName' | 'targetClass' | 'className'
  >
): PurchaseItemDisplayMeta => {
  const publisher = (
    item.publisherName ||
    catalogProduct?.publisherName ||
    catalogProduct?.authorOrPublisher ||
    item.authorOrPublisher ||
    ''
  ).trim();
  const series = (item.seriesName || catalogProduct?.seriesName || '').trim();
  const className = (
    item.targetClass ||
    item.className ||
    catalogProduct?.targetClass ||
    catalogProduct?.className ||
    ''
  ).trim();

  const summaryParts: string[] = [];
  if (publisher) summaryParts.push(`Pub: ${publisher}`);
  if (series) summaryParts.push(`Series: ${series}`);
  if (className) summaryParts.push(`Class: ${className}`);

  return { publisher, series, className, summaryParts };
};
