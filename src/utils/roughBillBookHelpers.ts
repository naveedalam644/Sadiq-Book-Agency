import type { ProductDocument } from '../types/database';
import {
  matchesPublisherHierarchy,
  matchesSeriesHierarchy,
  matchesClassHierarchy,
  getClassSortRank,
} from './purchaseFormHelpers.ts';

export const NO_CLASS_OPTION_VALUE = '__no_class__';

/**
 * Resolves the canonical class key for grouping distinct available classes in a Series
 * while separating Class 1 from Class 10 and collapsing formatting variations.
 */
const getClassGroupingKey = (label: string): string => {
  const rank = getClassSortRank(label);
  if (rank !== 999) {
    return `rank_${rank}`;
  }
  return `raw_${label.trim().toLowerCase().replace(/\s+/g, ' ')}`;
};

/**
 * Filters books belonging strictly to the selected Publisher and exact Series.
 * When `requireSeriesSelection` is true and no `seriesId` is picked, returns [].
 */
export const filterRoughBillBooksBySeries = (params: {
  books: readonly ProductDocument[];
  publisherId: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  requireSeriesSelection?: boolean;
}): ProductDocument[] => {
  const {
    books,
    publisherId,
    publisherName,
    seriesId,
    seriesName,
    requireSeriesSelection = true,
  } = params;

  if (!publisherId) return [];
  if (requireSeriesSelection && !seriesId) return [];

  return books.filter((product) => {
    if (product.classification && product.classification !== 'book') return false;
    if (!matchesPublisherHierarchy(product, publisherId, publisherName)) return false;
    if (seriesId && !matchesSeriesHierarchy(product, seriesId, seriesName)) {
      return false;
    }
    return true;
  });
};

export interface RoughBillClassOption {
  value: string;
  label: string;
  count: number;
  rank: number;
}

/**
 * Extracts distinct available Classes from the currently matched Publisher + Series books,
 * ordered cleanly from lower academic classes to higher classes (PG -> Nursery -> KG -> Class 1..10).
 */
export const getAvailableClassesForRoughBillSeries = (
  seriesBooks: readonly ProductDocument[]
): RoughBillClassOption[] => {
  const groupMap = new Map<string, RoughBillClassOption>();

  for (const book of seriesBooks) {
    const rawLabel = (book.targetClass || book.className || '').trim();
    if (!rawLabel) {
      const existing = groupMap.get(NO_CLASS_OPTION_VALUE);
      if (existing) {
        existing.count += 1;
      } else {
        groupMap.set(NO_CLASS_OPTION_VALUE, {
          value: NO_CLASS_OPTION_VALUE,
          label: 'General / No Class',
          count: 1,
          rank: 9999,
        });
      }
      continue;
    }

    const key = getClassGroupingKey(rawLabel);
    const existing = groupMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      groupMap.set(key, {
        value: rawLabel,
        label: rawLabel,
        count: 1,
        rank: getClassSortRank(rawLabel),
      });
    }
  }

  return Array.from(groupMap.values()).sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
  });
};

/**
 * Returns the exact books list matching the selected Class within the matched Series books.
 * Returns [] until a Class is selected so the user completes Publisher -> Series -> Class -> Books List.
 */
export const filterRoughBillBooksByClass = (
  seriesBooks: readonly ProductDocument[],
  selectedClass: string
): ProductDocument[] => {
  if (!selectedClass) return [];

  const matched = seriesBooks.filter((book) => {
    const rawLabel = (book.targetClass || book.className || '').trim();
    if (selectedClass === NO_CLASS_OPTION_VALUE) {
      return rawLabel.length === 0;
    }
    return matchesClassHierarchy(book, selectedClass);
  });

  return [...matched].sort((a, b) =>
    (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
  );
};

/**
 * Formats an item's Publisher -> Series -> Class hierarchy cleanly for display
 * in Rough Bill items, selected product preview, and A4 printout.
 */
export const formatRoughBillItemHierarchy = (item: {
  publisherName?: string;
  seriesName?: string;
  targetClass?: string;
  className?: string;
}): string => {
  const parts = [
    item.publisherName,
    item.seriesName,
    item.targetClass || item.className,
  ]
    .map((v) => (v || '').trim())
    .filter(Boolean);

  return parts.length > 0 ? parts.join(' → ') : 'Standard';
};

/**
 * Filters a product list by active Publisher/Series/Class filters (when set)
 * AND search term (matching title, SKU, publisher, series, or class).
 */
export const filterRoughBillProductsBySearchAndHierarchy = (params: {
  products: readonly ProductDocument[];
  searchTerm?: string;
  publisherId?: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  selectedClass?: string;
}): ProductDocument[] => {
  const {
    products,
    searchTerm,
    publisherId,
    publisherName,
    seriesId,
    seriesName,
    selectedClass,
  } = params;

  const q = (searchTerm || '').trim().toLowerCase();

  const filtered = products.filter((p) => {
    if (publisherId && !matchesPublisherHierarchy(p, publisherId, publisherName)) {
      return false;
    }
    if (seriesId && !matchesSeriesHierarchy(p, seriesId, seriesName)) {
      return false;
    }
    if (selectedClass) {
      const rawClass = (p.targetClass || p.className || '').trim();
      if (selectedClass === NO_CLASS_OPTION_VALUE) {
        if (rawClass.length > 0) return false;
      } else if (!matchesClassHierarchy(p, selectedClass)) {
        return false;
      }
    }
    if (q) {
      const hay = [
        p.title || '',
        p.sku || '',
        p.publisherName || p.authorOrPublisher || '',
        p.seriesName || '',
        p.targetClass || p.className || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) =>
    (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
  );
};
