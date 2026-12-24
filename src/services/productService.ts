import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import type {
  ProductDocument,
  ItemClassification,
  StockMovementDocument,
} from '../types/database';
import { logAuditEvent } from './auditService';
import { clearProductSearchCache } from './productSearchService';
import { updateInventorySummaryDeltas } from './summaryService';
import { getPublisherById } from './publisherService';
import { getSeriesById } from './seriesService';
import {
  isStructuredProductCode,
  matchesProductFilters,
  sortProductsByClassSequence,
  type ProductFilterCriteria,
} from '../utils/purchaseFormHelpers';

export type ProductFilters = ProductFilterCriteria;

export interface PaginatedProductsResult {
  products: ProductDocument[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
  totalFilteredCount?: number;
}

export const PAGE_SIZE = 25;

export const checkSkuUnique = async (sku: string, excludeProductId?: string): Promise<boolean> => {
  if (!db || !sku.trim()) return true;

  try {
    const q = query(
      collection(db, 'products'),
      where('sku', '==', sku.trim().toUpperCase()),
      limit(2)
    );
    const snap = await getDocs(q);

    if (snap.empty) return true;
    if (excludeProductId && snap.docs.length === 1 && snap.docs[0].id === excludeProductId) {
      return true;
    }
    return false;
  } catch (err) {
    console.error('Error checking SKU uniqueness:', err);
    return true;
  }
};

export const generateSuggestedSku = (classification: ItemClassification, title: string): string => {
  const prefixMap: Record<ItemClassification, string> = {
    book: 'BK',
    notebook: 'NB',
    register: 'RG',
    stationery: 'ST',
    general: 'GN',
  };
  const prefix = prefixMap[classification] || 'PR';
  const cleanTitle = title
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .substring(0, 3) || 'ITM';
  const randomNum = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${cleanTitle}-${randomNum}`;
};

const MAX_PAGINATED_SCAN_BATCHES = 20;

const fetchAllBySingleEqualityField = async (
  productsRef: ReturnType<typeof collection>,
  fieldName: string,
  fieldValue: string
): Promise<QueryDocumentSnapshot<DocumentData>[]> => {
  const allDocs: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  for (let batch = 0; batch < MAX_PAGINATED_SCAN_BATCHES; batch++) {
    const constraints: any[] = [where(fieldName, '==', fieldValue)];
    if (cursor) {
      constraints.push(startAfter(cursor));
    }
    constraints.push(limit(500));

    const snap = await getDocs(query(productsRef, ...constraints));
    if (snap.empty) break;

    allDocs.push(...snap.docs);
    if (snap.docs.length < 500) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return allDocs;
};

const buildPrimaryEqualityConstraint = (filters: ProductFilters): any[] => {
  if (filters.categoryId && filters.categoryId !== 'all') {
    return [where('categoryId', '==', filters.categoryId)];
  }
  if (filters.classification && filters.classification !== 'all') {
    return [where('classification', '==', filters.classification)];
  }
  if (filters.status === 'active') {
    return [where('isActive', '==', true)];
  }
  if (filters.status === 'inactive') {
    return [where('isActive', '==', false)];
  }
  return [];
};

const collectExactCodeMatches = async (
  productsRef: ReturnType<typeof collection>,
  searchTerm: string
): Promise<ProductDocument[]> => {
  const clean = searchTerm.trim();
  const upper = clean.toUpperCase();
  if (!clean) return [];

  const queries = [
    getDocs(query(productsRef, where('sku', '==', upper), limit(10))),
    getDocs(query(productsRef, where('barcode', '==', clean), limit(10))),
    getDocs(query(productsRef, where('qrCode', '==', clean), limit(10))),
  ];
  if (upper !== clean) {
    queries.push(getDocs(query(productsRef, where('qrCode', '==', upper), limit(10))));
  }

  const snaps = await Promise.all(queries);
  const deduped = new Map<string, ProductDocument>();
  for (const snap of snaps) {
    for (const docSnap of snap.docs) {
      if (!deduped.has(docSnap.id)) {
        deduped.set(docSnap.id, {
          ...(docSnap.data() as ProductDocument),
          id: docSnap.id,
        });
      }
    }
  }
  return Array.from(deduped.values());
};

export const getProductsPaginated = async (
  filters: ProductFilters = {},
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = PAGE_SIZE
): Promise<PaginatedProductsResult> => {
  if (!db) {
    return { products: [], lastDoc: null, hasMore: false };
  }

  try {
    const productsRef = collection(db, 'products');
    const hasPublisher = Boolean(filters.publisherId && filters.publisherId !== 'all');
    const hasSeries = Boolean(filters.seriesId && filters.seriesId !== 'all');
    const hasClass = Boolean(filters.targetClass && filters.targetClass !== 'all');
    const hasStockFilter = Boolean(filters.stockStatus && filters.stockStatus !== 'all');
    const hasSearch = Boolean(filters.searchTerm && filters.searchTerm.trim());

    // 1. Direct indexed hierarchy query when Publisher or Series is selected.
    // Avoids the old 500-doc global cap that hid later products while using fewer Firestore reads.
    if (hasPublisher || hasSeries) {
      const docs = await fetchAllBySingleEqualityField(
        productsRef,
        hasPublisher ? 'publisherId' : 'seriesId',
        hasPublisher ? filters.publisherId! : filters.seriesId!
      );

      let products: ProductDocument[] = docs
        .map((docSnap) => ({
          ...(docSnap.data() as ProductDocument),
          id: docSnap.id,
        }))
        .filter((p: ProductDocument) => matchesProductFilters(p, filters));

      products = sortProductsByClassSequence(products);

      return {
        products,
        lastDoc: null,
        hasMore: false,
        totalFilteredCount: products.length,
      };
    }

    // 2. Fast indexed exact lookup for structured SKU / Barcode / QR code searches before scanning.
    // Plain dictionary words (e.g. "English", "Urdu") must not short-circuit if a legacy item has sku "ENGLISH".
    if (hasSearch && !cursorDoc && isStructuredProductCode(filters.searchTerm!)) {
      const exactMatches = (await collectExactCodeMatches(productsRef, filters.searchTerm!))
        .filter((p) => matchesProductFilters(p, filters));

      if (exactMatches.length > 0) {
        const sortedExact = sortProductsByClassSequence(exactMatches);
        return {
          products: sortedExact,
          lastDoc: null,
          hasMore: false,
          totalFilteredCount: sortedExact.length,
        };
      }
    }

    const baseConstraints = buildPrimaryEqualityConstraint(filters);
    const activeFilterFieldCount = [
      filters.status && filters.status !== 'all',
      filters.classification && filters.classification !== 'all',
      filters.categoryId && filters.categoryId !== 'all',
    ].filter(Boolean).length;

    const needsInMemoryScan =
      hasSearch || hasClass || hasStockFilter || activeFilterFieldCount > 1;

    // 3. Unfiltered browse or single-field indexed browse: single 26-doc Firestore page.
    if (!needsInMemoryScan) {
      const qConstraints: any[] = [...baseConstraints];
      if (cursorDoc) {
        qConstraints.push(startAfter(cursorDoc));
      }
      qConstraints.push(limit(pageSize + 1));

      const snapshot = await getDocs(query(productsRef, ...qConstraints));
      const docs = snapshot.docs;
      const hasMore = docs.length > pageSize;
      const pageDocs = hasMore ? docs.slice(0, pageSize) : docs;
      const lastDoc = hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null;

      let products: ProductDocument[] = pageDocs.map((docSnap) => ({
        ...(docSnap.data() as ProductDocument),
        id: docSnap.id,
      }));
      products = sortProductsByClassSequence(products);

      return {
        products,
        lastDoc,
        hasMore,
      };
    }

    // 4. Multi-attribute or text-search cursor scan across batches so items beyond index 500
    // are always reachable while preserving bounded pageSize pagination.
    const scanBatchSize = Math.min(500, Math.max(pageSize * 4, 250));
    const matchedPairs: Array<{ docSnap: QueryDocumentSnapshot<DocumentData>; product: ProductDocument }> = [];
    let scanCursor = cursorDoc;

    for (let batch = 0; batch < MAX_PAGINATED_SCAN_BATCHES; batch++) {
      const qConstraints: any[] = [...baseConstraints];
      if (scanCursor) {
        qConstraints.push(startAfter(scanCursor));
      }
      qConstraints.push(limit(scanBatchSize));

      const snapshot = await getDocs(query(productsRef, ...qConstraints));
      if (snapshot.empty) break;

      for (const docSnap of snapshot.docs) {
        const product: ProductDocument = {
          ...(docSnap.data() as ProductDocument),
          id: docSnap.id,
        };
        if (matchesProductFilters(product, filters)) {
          matchedPairs.push({ docSnap, product });
          if (matchedPairs.length > pageSize) break;
        }
      }

      if (matchedPairs.length > pageSize || snapshot.docs.length < scanBatchSize) {
        break;
      }
      scanCursor = snapshot.docs[snapshot.docs.length - 1];
    }

    const hasMore = matchedPairs.length > pageSize;
    const displayPairs = hasMore ? matchedPairs.slice(0, pageSize) : matchedPairs;
    const lastDoc =
      hasMore && displayPairs.length > 0
        ? displayPairs[displayPairs.length - 1].docSnap
        : null;

    const products = sortProductsByClassSequence(displayPairs.map((item) => item.product));

    return {
      products,
      lastDoc,
      hasMore,
      totalFilteredCount: hasMore ? undefined : products.length,
    };
  } catch (error) {
    console.error('Error fetching paginated products:', error);
    return { products: [], lastDoc: null, hasMore: false };
  }
};

export const getProductById = async (id: string): Promise<ProductDocument | null> => {
  if (!db || !id) return null;

  try {
    const docRef = doc(db, 'products', id);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return { ...(snap.data() as ProductDocument), id: snap.id };
  } catch (error) {
    console.error(`Error fetching product ${id}:`, error);
    return null;
  }
};

/**
 * Fetches exact product documents by ID in bounded chunks of 30 (Firestore 'in' limit).
 * Read-only lookup used by Purchase Edit/Detail views to enrich historical items with Pub/Series/Class.
 */
export const getProductsByIds = async (ids: string[]): Promise<ProductDocument[]> => {
  if (!db) return [];
  const uniqueIds = Array.from(new Set(ids.filter((id) => Boolean(id && id.trim()))));
  if (uniqueIds.length === 0) return [];

  try {
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueIds.length; i += 30) {
      chunks.push(uniqueIds.slice(i, i + 30));
    }

    const snaps = await Promise.all(
      chunks.map((chunk) =>
        getDocs(query(collection(db!, 'products'), where(documentId(), 'in', chunk)))
      )
    );

    const results: ProductDocument[] = [];
    for (const snap of snaps) {
      for (const d of snap.docs) {
        results.push({ ...(d.data() as ProductDocument), id: d.id });
      }
    }
    return results;
  } catch (error) {
    console.error('Error batch fetching products by IDs:', error);
    return [];
  }
};

export interface CreateProductInput {
  sku: string;
  barcode?: string;
  qrCode?: string;
  title: string;
  classification: ItemClassification;
  categoryId: string;
  categoryName?: string;
  publisherId?: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  authorOrPublisher?: string;
  edition?: string;
  targetClass?: string;
  className?: string;
  notebookSize?: string;
  notebookSheets?: string;
  notebookGrammage?: string;
  costPrice: number;
  retailPrice?: number;
  originalPrice?: number;
  mrp?: number;
  publisherDiscountPercent?: number;
  wholesalePrice?: number;
  marketShopPrice?: number;
  lastSoldPrice?: number;
  currentStock: number;
  lowStockThreshold: number;
  unit: string;
  shelfLocation?: string;
  isActive?: boolean;
}

export const createProduct = async (
  input: CreateProductInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<ProductDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  const effectiveUserId =
    (userId && userId !== 'system' && userId !== 'admin' && userId !== 'cashier')
      ? userId
      : (auth?.currentUser?.uid || userId || 'system');
  const effectiveUserEmail = auth?.currentUser?.email || userEmail;

  // Comprehensive duplicate prevention: SKU, Barcode, and QR Code
  const dupCheck = await checkProductDuplicate({
    sku: input.sku,
    barcode: input.barcode,
    qrCode: input.qrCode,
  });
  if (dupCheck.isDuplicate && dupCheck.existingProduct) {
    throw new Error(
      dupCheck.warningMessage ||
      `This item already exists. A product with this ${dupCheck.matchedField} ("${dupCheck.matchedValue}") is already registered as "${dupCheck.existingProduct.title}" (SKU: ${dupCheck.existingProduct.sku}).`
    );
  }

  // Resolve and validate Publisher & Series hierarchy
  let resolvedPublisherId = input.publisherId?.trim() || undefined;
  let resolvedPublisherName = input.publisherName?.trim() || undefined;
  let resolvedSeriesId = input.seriesId?.trim() || undefined;
  let resolvedSeriesName = input.seriesName?.trim() || undefined;

  if (resolvedSeriesId) {
    if (!resolvedPublisherId) {
      throw new Error('A series cannot be assigned without selecting a publisher.');
    }
    const seriesDoc = await getSeriesById(resolvedSeriesId);
    if (!seriesDoc) {
      throw new Error(`Series with ID "${resolvedSeriesId}" was not found.`);
    }
    if (seriesDoc.publisherId !== resolvedPublisherId) {
      throw new Error(
        `The selected series "${seriesDoc.name}" does not belong to the selected publisher.`
      );
    }
    resolvedSeriesName = seriesDoc.name;
    if (!resolvedPublisherName) {
      resolvedPublisherName = seriesDoc.publisherName;
    }
  } else if (resolvedPublisherId && !resolvedPublisherName) {
    const pubDoc = await getPublisherById(resolvedPublisherId);
    if (pubDoc) {
      resolvedPublisherName = pubDoc.name;
    }
  }

  const batch = writeBatch(db);
  const prodRef = doc(collection(db, 'products'));
  const now = new Date().toISOString();

  const isLowStock = input.currentStock <= input.lowStockThreshold;

  const isBook = input.classification === 'book';
  const mrp = Number(input.retailPrice || input.originalPrice || input.mrp) || 0;
  const pubDiscount = isBook && typeof input.publisherDiscountPercent === 'number'
    ? Math.max(0, Math.min(100, input.publisherDiscountPercent))
    : 0;
  // For books: Actual Purchase Cost = MRP * (1 - Publisher Discount % / 100)
  // For non-books: Cost Price is the direct supplier purchase cost
  const calculatedCost = Math.round((mrp * (1 - pubDiscount / 100)) * 100) / 100;
  const actualCost = isBook
    ? (mrp > 0 ? calculatedCost : (Number(input.costPrice) || 0))
    : (Number(input.costPrice) || 0);

  const newProduct: ProductDocument = {
    id: prodRef.id,
    sku: input.sku.trim().toUpperCase(),
    barcode: input.barcode?.trim() || '',
    qrCode: input.qrCode?.trim() || undefined,
    title: input.title.trim(),
    classification: input.classification,
    categoryId: input.categoryId,
    categoryName: input.categoryName || '',
    publisherId: resolvedPublisherId,
    publisherName: resolvedPublisherName,
    seriesId: resolvedSeriesId,
    seriesName: resolvedSeriesName,
    authorOrPublisher: input.authorOrPublisher?.trim() || resolvedPublisherName || '',
    edition: input.edition?.trim() || '',
    targetClass: input.targetClass?.trim() || input.className?.trim() || undefined,
    className: input.targetClass?.trim() || input.className?.trim() || undefined,
    notebookSize: input.notebookSize?.trim() || undefined,
    notebookSheets: input.notebookSheets?.trim() || undefined,
    notebookGrammage: input.notebookGrammage?.trim() || undefined,
    costPrice: actualCost,
    retailPrice: isBook ? mrp : (Number(input.retailPrice) || 0),
    originalPrice: isBook ? mrp : (Number(input.retailPrice) || 0),
    mrp: isBook ? mrp : (Number(input.retailPrice) || 0),
    publisherDiscountPercent: pubDiscount,
    wholesalePrice: Number(input.wholesalePrice) || mrp,
    marketShopPrice: input.marketShopPrice !== undefined ? Number(input.marketShopPrice) : (Number(input.wholesalePrice) || mrp),
    lastSoldPrice: input.lastSoldPrice !== undefined ? Number(input.lastSoldPrice) : undefined,
    currentStock: Number(input.currentStock) || 0,
    lowStockThreshold: Number(input.lowStockThreshold) || 5,
    unit: input.unit || 'piece',
    shelfLocation: input.shelfLocation?.trim() || '',
    isActive: input.isActive !== false,
    isLowStock,
    titleSearch: input.title.trim().toLowerCase(),
    createdAt: now,
    updatedAt: now,
  };

  batch.set(prodRef, newProduct);

  // If opening stock > 0, log initial stock movement
  if (newProduct.currentStock > 0) {
    const moveRef = doc(collection(db, 'stockMovements'));
    const movement: StockMovementDocument = {
      id: moveRef.id,
      productId: newProduct.id,
      productName: newProduct.title,
      movementType: 'in',
      quantity: newProduct.currentStock,
      previousStock: 0,
      newStock: newProduct.currentStock,
      reason: 'adjustment',
      referenceDocId: 'INITIAL_STOCK',
      recordedByUserId: effectiveUserId,
      createdAt: now,
    };
    batch.set(moveRef, movement);
  }

  await batch.commit();

  // Update summary deltas
  await updateInventorySummaryDeltas({
    productsDelta: newProduct.isActive ? 1 : 0,
    stockQtyDelta: newProduct.currentStock,
    stockValueDelta: newProduct.currentStock * newProduct.costPrice,
    lowStockDelta: isLowStock ? 1 : 0,
  });

  if (newProduct.publisherName) {
    registerLocalPublisher(newProduct.publisherName);
  }
  clearProductSearchCache();

  await logAuditEvent(
    'CREATE_PRODUCT',
    'products',
    `Created product: ${newProduct.title} (${newProduct.sku}) with stock ${newProduct.currentStock}`,
    newProduct.id,
    effectiveUserId,
    effectiveUserEmail
  );

  return newProduct;
};

export const updateProduct = async (
  id: string,
  updates: Partial<CreateProductInput>,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<ProductDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  const effectiveUserId =
    (userId && userId !== 'system' && userId !== 'admin' && userId !== 'cashier')
      ? userId
      : (auth?.currentUser?.uid || userId || 'system');
  const effectiveUserEmail = auth?.currentUser?.email || userEmail;

  const existing = await getProductById(id);
  if (!existing) throw new Error('Product not found');

  if (updates.sku || updates.barcode !== undefined || updates.qrCode !== undefined) {
    const dupCheck = await checkProductDuplicate({
      sku: updates.sku || existing.sku,
      barcode: updates.barcode !== undefined ? updates.barcode : existing.barcode,
      qrCode: updates.qrCode !== undefined ? updates.qrCode : existing.qrCode,
    }, id);
    if (dupCheck.isDuplicate && dupCheck.existingProduct) {
      throw new Error(
        dupCheck.warningMessage ||
        `This item already exists. A product with this ${dupCheck.matchedField} ("${dupCheck.matchedValue}") is already registered as "${dupCheck.existingProduct.title}" (SKU: ${dupCheck.existingProduct.sku}).`
      );
    }
  }

  const now = new Date().toISOString();
  const newCurrentStock = updates.currentStock !== undefined ? Number(updates.currentStock) : existing.currentStock;
  const newLowThreshold = updates.lowStockThreshold !== undefined ? Number(updates.lowStockThreshold) : existing.lowStockThreshold;

  const isBook = (updates.classification || existing.classification) === 'book';

  const mrp = updates.retailPrice !== undefined
    ? Number(updates.retailPrice)
    : (updates.originalPrice !== undefined ? Number(updates.originalPrice) : existing.retailPrice);

  const pubDiscount = isBook
    ? (updates.publisherDiscountPercent !== undefined
        ? Math.max(0, Math.min(100, Number(updates.publisherDiscountPercent)))
        : (existing.publisherDiscountPercent !== undefined
            ? existing.publisherDiscountPercent
            : (existing.retailPrice > 0 ? Math.max(0, Math.round(((existing.retailPrice - existing.costPrice) / existing.retailPrice) * 100)) : 0)))
    : 0;

  const calculatedCost = Math.round((mrp * (1 - pubDiscount / 100)) * 100) / 100;
  const newCostPrice = isBook
    ? (updates.costPrice !== undefined ? Number(updates.costPrice) : (mrp > 0 ? calculatedCost : existing.costPrice))
    : (updates.costPrice !== undefined ? Number(updates.costPrice) : existing.costPrice);
  const isLowStock = newCurrentStock <= newLowThreshold;

  const stockDiff = newCurrentStock - existing.currentStock;
  const oldValue = existing.currentStock * existing.costPrice;
  const newValue = newCurrentStock * newCostPrice;
  const valueDiff = newValue - oldValue;

  const batch = writeBatch(db);
  const prodRef = doc(db, 'products', id);

  // Handle Publisher & Series hierarchy
  let targetPublisherId = updates.publisherId !== undefined ? updates.publisherId : existing.publisherId;
  let targetSeriesId = updates.seriesId !== undefined ? updates.seriesId : existing.seriesId;
  let targetPublisherName = updates.publisherName !== undefined ? updates.publisherName : existing.publisherName;
  let targetSeriesName = updates.seriesName !== undefined ? updates.seriesName : existing.seriesName;

  // If publisher was changed without specifying a new series, clear existing series
  if (updates.publisherId !== undefined && updates.publisherId !== existing.publisherId && updates.seriesId === undefined) {
    targetSeriesId = undefined;
    targetSeriesName = undefined;
  }

  // If series was explicitly cleared
  if (updates.seriesId === '' || updates.seriesId === null) {
    targetSeriesId = undefined;
    targetSeriesName = undefined;
  }

  // If publisher was explicitly cleared
  if (updates.publisherId === '' || updates.publisherId === null) {
    targetPublisherId = undefined;
    targetPublisherName = undefined;
    targetSeriesId = undefined;
    targetSeriesName = undefined;
  }

  // Validate that series strictly belongs to target publisher if assigned
  if (targetSeriesId) {
    if (!targetPublisherId) {
      throw new Error('A series cannot be assigned without selecting a publisher.');
    }
    const seriesDoc = await getSeriesById(targetSeriesId);
    if (!seriesDoc) {
      throw new Error(`Series with ID "${targetSeriesId}" was not found.`);
    }
    if (seriesDoc.publisherId !== targetPublisherId) {
      throw new Error(
        `The selected series "${seriesDoc.name}" does not belong to the selected publisher.`
      );
    }
    targetSeriesName = seriesDoc.name;
    if (!targetPublisherName) {
      targetPublisherName = seriesDoc.publisherName;
    }
  } else if (targetPublisherId && updates.publisherId !== undefined) {
    const pubDoc = await getPublisherById(targetPublisherId);
    if (pubDoc) {
      targetPublisherName = pubDoc.name;
    }
  }

  const updatedDocData: Partial<ProductDocument> = {
    ...updates,
    ...(updates.sku && { sku: updates.sku.trim().toUpperCase() }),
    ...(updates.barcode !== undefined && { barcode: updates.barcode.trim() || undefined }),
    ...(updates.qrCode !== undefined && { qrCode: updates.qrCode.trim() || undefined }),
    ...(updates.title && {
      title: updates.title.trim(),
      titleSearch: updates.title.trim().toLowerCase(),
    }),
    publisherId: targetPublisherId || undefined,
    publisherName: targetPublisherName || undefined,
    seriesId: targetSeriesId || undefined,
    seriesName: targetSeriesName || undefined,
    authorOrPublisher: updates.authorOrPublisher !== undefined ? (updates.authorOrPublisher.trim() || targetPublisherName || '') : (existing.authorOrPublisher || targetPublisherName || ''),
    ...(updates.targetClass !== undefined && {
      targetClass: updates.targetClass.trim() || undefined,
      className: updates.targetClass.trim() || undefined,
    }),
    ...(updates.className !== undefined && updates.targetClass === undefined && {
      targetClass: updates.className.trim() || undefined,
      className: updates.className.trim() || undefined,
    }),
    ...(updates.notebookSize !== undefined && { notebookSize: updates.notebookSize.trim() }),
    ...(updates.notebookSheets !== undefined && { notebookSheets: updates.notebookSheets.trim() }),
    ...(updates.notebookGrammage !== undefined && { notebookGrammage: updates.notebookGrammage.trim() }),
    costPrice: newCostPrice,
    retailPrice: mrp,
    originalPrice: mrp,
    mrp: mrp,
    publisherDiscountPercent: pubDiscount,
    wholesalePrice: updates.wholesalePrice !== undefined ? Number(updates.wholesalePrice) : (existing.wholesalePrice || mrp),
    marketShopPrice: updates.marketShopPrice !== undefined ? Number(updates.marketShopPrice) : (existing.marketShopPrice || existing.wholesalePrice || mrp),
    currentStock: newCurrentStock,
    lowStockThreshold: newLowThreshold,
    isLowStock,
    updatedAt: now,
  };

  batch.update(prodRef, updatedDocData);

  // Synchronize opening stock batch cost basis if cost or publisher discount was modified
  try {
    const openingBatchRef = doc(db, 'stockBatches', `BATCH_OPEN_${id}`);
    const openingBatchSnap = await getDoc(openingBatchRef);
    if (openingBatchSnap.exists()) {
      const obData = openingBatchSnap.data();
      const remainingQty = Number(obData.remainingQuantity) || 0;
      batch.update(openingBatchRef, {
        unitCost: newCostPrice,
        mrp: mrp,
        publisherDiscountPercent: pubDiscount,
        totalCost: Math.round(remainingQty * newCostPrice * 100) / 100,
        updatedAt: now,
      });
    }
  } catch (batchErr) {
    console.warn('Could not sync opening stock batch for product:', id, batchErr);
  }

  // If stock quantity was modified manually, log movement
  if (stockDiff !== 0) {
    if (newCurrentStock < 0) {
      throw new Error('Stock quantity cannot be reduced below zero.');
    }
    const moveRef = doc(collection(db, 'stockMovements'));
    const movement: StockMovementDocument = {
      id: moveRef.id,
      productId: id,
      productName: updates.title || existing.title,
      movementType: stockDiff > 0 ? 'in' : 'out',
      quantity: Math.abs(stockDiff),
      previousStock: existing.currentStock,
      newStock: newCurrentStock,
      reason: 'adjustment',
      referenceDocId: 'MANUAL_EDIT',
      recordedByUserId: userId,
      createdAt: now,
    };
    batch.set(moveRef, movement);
  }

  await batch.commit();

  // Summary delta updates
  const wasLowStock = existing.currentStock <= existing.lowStockThreshold;
  let lowStockDelta = 0;
  if (!wasLowStock && isLowStock) lowStockDelta = 1;
  if (wasLowStock && !isLowStock) lowStockDelta = -1;

  await updateInventorySummaryDeltas({
    stockQtyDelta: stockDiff,
    stockValueDelta: valueDiff,
    lowStockDelta,
  });

  if (updatedDocData.publisherName) {
    registerLocalPublisher(updatedDocData.publisherName);
  }
  clearProductSearchCache();

  await logAuditEvent(
    'UPDATE_PRODUCT',
    'products',
    `Updated product: ${updates.title || existing.title} (Stock: ${newCurrentStock})`,
    id,
    effectiveUserId,
    effectiveUserEmail
  );

  return { ...existing, ...updatedDocData } as ProductDocument;
};

export const toggleProductStatus = async (
  id: string,
  isActive: boolean,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db) return;

  const prodRef = doc(db, 'products', id);
  await updateDoc(prodRef, {
    isActive,
    updatedAt: new Date().toISOString(),
  });
  clearProductSearchCache();

  await updateInventorySummaryDeltas({
    productsDelta: isActive ? 1 : -1,
  });

  await logAuditEvent(
    'TOGGLE_PRODUCT_STATUS',
    'products',
    `Product ${id} marked as ${isActive ? 'Active' : 'Inactive'}`,
    id,
    userId,
    userEmail
  );
};

export const deleteProduct = async (
  id: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db) return;

  const existing = await getProductById(id);
  if (!existing) return;

  const prodRef = doc(db, 'products', id);
  await deleteDoc(prodRef);
  clearProductSearchCache();

  await updateInventorySummaryDeltas({
    productsDelta: existing.isActive ? -1 : 0,
    stockQtyDelta: -existing.currentStock,
    stockValueDelta: -(existing.currentStock * existing.costPrice),
    lowStockDelta: (existing.currentStock <= existing.lowStockThreshold) ? -1 : 0,
  });

  await logAuditEvent(
    'DELETE_PRODUCT',
    'products',
    `Deleted product: ${existing.title} (${existing.sku})`,
    id,
    userId,
    userEmail
  );
};

// ---------------------------------------------------------------------------------
// PUBLISHER REGISTRY & SEARCHABLE RETRIEVAL
// ---------------------------------------------------------------------------------
let cachedPublishers: string[] | null = null;
let lastPublishersFetchTime = 0;
const PUBLISHERS_CACHE_TTL = 30000; // 30 seconds

/**
 * Fetches distinct publisher names from the existing products collection.
 * Deduplicates case-insensitively, collapses extra whitespace, and preserves exact spelling.
 */
export const getExistingPublishers = async (forceRefresh = false): Promise<string[]> => {
  if (!forceRefresh && cachedPublishers && Date.now() - lastPublishersFetchTime < PUBLISHERS_CACHE_TTL) {
    return cachedPublishers;
  }

  if (!db) return cachedPublishers || [];

  try {
    const snap = await getDocs(collection(db, 'products'));
    const map = new Map<string, string>(); // lowercase-normalized -> exact original casing

    snap.docs.forEach((d) => {
      const data = d.data() as ProductDocument;
      const raw = data.publisherName;
      if (raw && typeof raw === 'string') {
        const cleaned = raw.replace(/\s+/g, ' ').trim();
        if (cleaned.length > 0) {
          const key = cleaned.toLowerCase();
          if (!map.has(key)) {
            map.set(key, cleaned);
          }
        }
      }
    });

    cachedPublishers = Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    lastPublishersFetchTime = Date.now();
    return cachedPublishers;
  } catch (err) {
    console.error('Failed to get existing publishers:', err);
    return cachedPublishers || [];
  }
};

/**
 * Registers a newly created or validated publisher name into local in-memory pool.
 * Prevents case-insensitive duplicates and whitespace differences.
 */
export const registerLocalPublisher = (name: string): void => {
  if (!name || typeof name !== 'string') return;
  const cleaned = name.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return;

  const key = cleaned.toLowerCase();
  if (!cachedPublishers) cachedPublishers = [];
  if (!cachedPublishers.some((p) => p.replace(/\s+/g, ' ').trim().toLowerCase() === key)) {
    cachedPublishers = [...cachedPublishers, cleaned].sort((a, b) => a.localeCompare(b));
  }
};

/**
 * Safe Migration Backfill Utility:
 * - Scans existing products with non-empty publisherName.
 * - Creates PublisherDocument records in 'publishers' collection if missing.
 * - Updates product.publisherId with matching publisher ID.
 * - Leaves product.seriesId as undefined (NEVER guesses or invents series).
 * - Preserves all pricing, stock batches, and historical sales records.
 */
export const backfillPublishersFromProducts = async (
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<{ publishersCreated: number; productsMapped: number }> => {
  if (!db) throw new Error('Firestore not initialized');

  const productsSnap = await getDocs(collection(db, 'products'));
  const publishersSnap = await getDocs(collection(db, 'publishers'));

  const existingPublishersMap = new Map<string, string>(); // normalizedName -> docId
  publishersSnap.docs.forEach((d) => {
    const data = d.data();
    if (data.normalizedName) {
      existingPublishersMap.set(data.normalizedName, d.id);
    }
  });

  let publishersCreated = 0;
  let productsMapped = 0;
  const now = new Date().toISOString();

  for (const prodDoc of productsSnap.docs) {
    const prodData = prodDoc.data() as ProductDocument;
    const rawPubName = prodData.publisherName?.replace(/\s+/g, ' ').trim();
    if (!rawPubName) continue;

    const normalizedPub = rawPubName.toLowerCase();
    let pubId = existingPublishersMap.get(normalizedPub);

    if (!pubId) {
      const slug = normalizedPub.replace(/[^a-z0-9]/g, '_').slice(0, 40);
      pubId = `pub_${slug || 'general'}`;
      const pubRef = doc(db, 'publishers', pubId);
      await setDoc(pubRef, {
        id: pubId,
        name: rawPubName,
        normalizedName: normalizedPub,
        isActive: true,
        seriesCount: 0,
        productCount: 0,
        createdAt: now,
        updatedAt: now,
      });
      existingPublishersMap.set(normalizedPub, pubId);
      publishersCreated++;
    }

    if (prodData.publisherId !== pubId) {
      await updateDoc(doc(db, 'products', prodDoc.id), {
        publisherId: pubId,
        publisherName: rawPubName,
        updatedAt: now,
      });
      productsMapped++;
    }
  }

  await logAuditEvent(
    'MIGRATE_PUBLISHERS',
    'products',
    `Backfill completed: ${publishersCreated} publishers created, ${productsMapped} products mapped.`,
    'SYSTEM_MIGRATION',
    userId,
    userEmail
  );

  return { publishersCreated, productsMapped };
};

// ---------------------------------------------------------------------------------
// CATALOG AUDIT & DEDUPLICATION SERVICES
// ---------------------------------------------------------------------------------

/**
 * Normalizes book title for deduplication comparison (lowercased, alphanumeric only).
 */
export const normalizeProductTitle = (title: string): string => {
  if (!title) return '';
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
};

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  matchedField?: 'SKU Code' | 'Barcode' | 'QR Code';
  matchedValue?: string;
  existingProduct?: ProductDocument;
  warningMessage?: string;
}

/**
 * Checks SKU Code, Barcode, and QR Code against existing catalog products.
 * Rules:
 * 1. Checks SKU Code against existing products (normalized: trimmed & uppercase).
 * 2. Checks Barcode against existing products (normalized: trimmed).
 * 3. Checks QR Code against existing products (normalized: trimmed).
 * 4. Empty/absent identifiers are treated as absent, never as duplicates.
 * 5. Returns a structured warning message identifying the existing product and matched code.
 */
export const checkProductDuplicate = async (
  identifiers: { sku?: string; barcode?: string; qrCode?: string },
  excludeProductId?: string
): Promise<DuplicateCheckResult> => {
  if (!db) return { isDuplicate: false };

  const normSku = identifiers.sku?.trim().toUpperCase();
  const normBarcode = identifiers.barcode?.trim();
  const normQrCode = identifiers.qrCode?.trim();

  try {
    const productsRef = collection(db, 'products');

    // 1. Check SKU Code
    if (normSku) {
      const qSku = query(productsRef, where('sku', '==', normSku), limit(2));
      const snap = await getDocs(qSku);
      for (const d of snap.docs) {
        if (!excludeProductId || d.id !== excludeProductId) {
          const existing = { ...(d.data() as ProductDocument), id: d.id };
          return {
            isDuplicate: true,
            matchedField: 'SKU Code',
            matchedValue: normSku,
            existingProduct: existing,
            warningMessage: `This item already exists. A product with this SKU Code ("${normSku}") is already registered as "${existing.title}" (SKU: ${existing.sku}).`,
          };
        }
      }
    }

    // 2. Check Barcode (also against existing QR codes)
    if (normBarcode) {
      const qBar = query(productsRef, where('barcode', '==', normBarcode), limit(2));
      const snapBar = await getDocs(qBar);
      for (const d of snapBar.docs) {
        if (!excludeProductId || d.id !== excludeProductId) {
          const existing = { ...(d.data() as ProductDocument), id: d.id };
          return {
            isDuplicate: true,
            matchedField: 'Barcode',
            matchedValue: normBarcode,
            existingProduct: existing,
            warningMessage: `This item already exists. A product with this Barcode ("${normBarcode}") is already registered as "${existing.title}" (SKU: ${existing.sku}).`,
          };
        }
      }

      const qBarAsQr = query(productsRef, where('qrCode', '==', normBarcode), limit(2));
      const snapBarAsQr = await getDocs(qBarAsQr);
      for (const d of snapBarAsQr.docs) {
        if (!excludeProductId || d.id !== excludeProductId) {
          const existing = { ...(d.data() as ProductDocument), id: d.id };
          return {
            isDuplicate: true,
            matchedField: 'Barcode',
            matchedValue: normBarcode,
            existingProduct: existing,
            warningMessage: `This item already exists. A product with this Barcode ("${normBarcode}") is already registered as QR Code for "${existing.title}" (SKU: ${existing.sku}).`,
          };
        }
      }
    }

    // 3. Check QR Code (also against existing barcodes)
    if (normQrCode) {
      const qQr = query(productsRef, where('qrCode', '==', normQrCode), limit(2));
      const snapQr = await getDocs(qQr);
      for (const d of snapQr.docs) {
        if (!excludeProductId || d.id !== excludeProductId) {
          const existing = { ...(d.data() as ProductDocument), id: d.id };
          return {
            isDuplicate: true,
            matchedField: 'QR Code',
            matchedValue: normQrCode,
            existingProduct: existing,
            warningMessage: `This item already exists. A product with this QR Code ("${normQrCode}") is already registered as "${existing.title}" (SKU: ${existing.sku}).`,
          };
        }
      }

      const qQrAsBar = query(productsRef, where('barcode', '==', normQrCode), limit(2));
      const snapQrAsBar = await getDocs(qQrAsBar);
      for (const d of snapQrAsBar.docs) {
        if (!excludeProductId || d.id !== excludeProductId) {
          const existing = { ...(d.data() as ProductDocument), id: d.id };
          return {
            isDuplicate: true,
            matchedField: 'QR Code',
            matchedValue: normQrCode,
            existingProduct: existing,
            warningMessage: `This item already exists. A product with this QR Code ("${normQrCode}") is already registered as Barcode for "${existing.title}" (SKU: ${existing.sku}).`,
          };
        }
      }
    }

    return { isDuplicate: false };
  } catch (err) {
    console.error('Error during product duplicate validation:', err);
    return { isDuplicate: false };
  }
};




