import type {
  ProductDocument,
  SupplierDocument,
  PublisherDocument,
  SeriesDocument,
} from '../types/database';
import { collection, getDocs, query, where, limit } from 'firebase/firestore';
import { db } from '../config/firebase';
import { createProduct, generateSuggestedSku, checkSkuUnique } from './productService';
import { createSeries, getSeriesByPublisher } from './seriesService';
import { matchesPublisherHierarchy } from '../utils/purchaseFormHelpers';

export interface ExtractedInvoiceItem {
  id: string; // unique client key
  codeOrIsbn?: string;
  publisherName?: string;
  matchedPublisherId?: string;
  series?: string; // Series Name (e.g. "eSchoolify", "Gaza Series", "Futuristic")
  matchedSeriesId?: string;
  title: string; // Clean book title (e.g. "Mathematics 5", "Computer 1")
  targetClass?: string; // Class / Grade (e.g. "Class 5", "Playgroup", "Nursery", "Prep / KG")
  quantity: number;
  mrp: number; // Published Rate / MRP
  discountPercent: number; // Publisher Discount %
  unitCost: number; // Net Rate (Cost Price) = mrp * (1 - discountPercent / 100)
  totalCost: number; // Line Total = quantity * unitCost
  matchedProductId?: string;
  matchedProductName?: string;
  isNewProduct: boolean;
  selected: boolean;
}

export interface ExtractedInvoiceData {
  publisherName?: string;
  matchedPublisherId?: string;
  supplierName?: string;
  matchedSupplierId?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  totalAmount?: number;
  items: ExtractedInvoiceItem[];
  rawItemCount: number;
}

const STORAGE_API_KEY = 'sba_gemini_api_key';

/**
 * Returns stored Gemini API key from environment variable or localStorage.
 */
export const getGeminiApiKey = (): string => {
  const envKey = (import.meta as any).env?.VITE_GEMINI_API_KEY;
  if (envKey && typeof envKey === 'string' && envKey.trim()) {
    return envKey.trim();
  }
  if (typeof window !== 'undefined') {
    const local = localStorage.getItem(STORAGE_API_KEY);
    if (local && local.trim()) return local.trim();
  }
  return '';
};

/**
 * Persists Gemini API key into localStorage for future sessions.
 */
export const setGeminiApiKey = (key: string): void => {
  if (typeof window !== 'undefined') {
    if (key.trim()) {
      localStorage.setItem(STORAGE_API_KEY, key.trim());
    } else {
      localStorage.removeItem(STORAGE_API_KEY);
    }
  }
};

/**
 * Downscales and compresses an image File to max 2048px via Canvas.
 * Keeps text crisp while reducing network payload from 10MB to ~300KB.
 */
export const compressImageFileToBase64 = (
  file: File,
  maxDimension = 2048
): Promise<{ mimeType: string; data: string }> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          // Fallback to raw base64
          const rawBase64 = (reader.result as string).split(',')[1];
          resolve({ mimeType: file.type || 'image/jpeg', data: rawBase64 });
          return;
        }

        // Fill white background (handles transparent PNGs)
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        const base64 = dataUrl.split(',')[1];
        resolve({ mimeType: 'image/jpeg', data: base64 });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
};

/**
 * Processes either an image (compressed via Canvas) or a PDF file (read as Base64) for Google Gemini.
 */
export const processInvoiceFileToBase64 = async (
  file: File,
  maxDimension = 2048
): Promise<{ mimeType: string; data: string; isPdf: boolean }> => {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

  if (isPdf) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`Failed to read PDF file "${file.name}"`));
      reader.onload = () => {
        try {
          const result = reader.result as string;
          const base64 = result.split(',')[1];
          resolve({ mimeType: 'application/pdf', data: base64, isPdf: true });
        } catch (err) {
          reject(err);
        }
      };
      reader.readAsDataURL(file);
    });
  }

  // Compress image via canvas
  const imgData = await compressImageFileToBase64(file, maxDimension);
  return { ...imgData, isPdf: false };
};

/**
 * Normalizes text for fuzzy catalog matching.
 */
/**
 * Fetches all active catalog products (up to 2000) from Firestore
 * so the AI Bill Scanner can accurately match incoming items to existing stock.
 */
export const fetchActiveCatalogProducts = async (): Promise<ProductDocument[]> => {
  if (!db) return [];
  try {
    const q = query(
      collection(db, 'products'),
      where('isActive', '==', true),
      limit(2000)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      ...(d.data() as ProductDocument),
      id: d.id,
    }));
  } catch (err) {
    console.warn('Failed to fetch full catalog for AI scanner:', err);
    return [];
  }
};

/**
 * Normalizes text for fuzzy catalog matching.
 */
export const normalizeText = (text?: string): string => {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
};

/**
 * Extracts normalized class identifier (e.g. "Class 2" -> "2", "Playgroup" -> "play").
 */
export const normalizeClassValue = (cls?: string): string => {
  if (!cls) return '';
  const clean = cls.toLowerCase().trim();
  if (clean.includes('play') || clean.includes('pg')) return 'play';
  if (clean.includes('nur')) return 'nursery';
  if (clean.includes('prep') || clean.includes('kg')) return 'prep';
  const digitMatch = clean.match(/\d+/);
  if (digitMatch) return digitMatch[0];
  return clean.replace(/[^a-z0-9]/g, '');
};

/**
 * Normalizes common educational subjects across Pakistani book publishers.
 */
export const normalizeSubject = (str?: string): string => {
  if (!str) return '';
  const s = str.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (
    s.includes('math') ||
    s.includes('arithmetic') ||
    s.includes('hisaab') ||
    s.includes('hisab') ||
    s.includes('riyazi') ||
    str.includes('ریاضی')
  ) {
    return 'math';
  }
  if (s.includes('science') || s.includes('sci') || str.includes('سائنس')) {
    return 'science';
  }
  if (s.includes('english') || s.includes('eng') || str.includes('انگریزی')) {
    return 'english';
  }
  if (s.includes('urdu') || str.includes('اردو')) {
    return 'urdu';
  }
  if (
    s.includes('islam') ||
    s.includes('deeniyat') ||
    str.includes('اسلامیات') ||
    str.includes('دینیات')
  ) {
    return 'islamiat';
  }
  if (s.includes('comput') || s.includes('ict') || str.includes('کمپیوٹر')) {
    return 'computer';
  }
  if (s.includes('draw') || s.includes('art') || s.includes('painting')) {
    return 'drawing';
  }
  if (
    s.includes('generalknow') ||
    s.includes('gk') ||
    s.includes('social') ||
    s.includes('pakstudy') ||
    str.includes('معلومات')
  ) {
    return 'gk';
  }
  if (
    s.includes('quran') ||
    s.includes('para') ||
    s.includes('surah') ||
    s.includes('nazra') ||
    s.includes('qaida')
  ) {
    return 'quran';
  }
  return s;
};

/**
 * Safely parses any numeric value or string, removing currency, unit suffixes or percent symbols.
 */
export const parseNumeric = (val: any, fallback = 0): number => {
  if (typeof val === 'number') return isNaN(val) ? fallback : val;
  if (!val) return fallback;
  const clean = String(val).replace(/,/g, '');
  const match = clean.match(/[-+]?[0-9]*\.?[0-9]+/);
  if (!match) return fallback;
  const num = parseFloat(match[0]);
  return isNaN(num) ? fallback : num;
};

/**
 * Finds an exact or high-confidence existing product in the catalog
 * based on Publisher > Series > Book Title > Target Class.
 */
export const findMatchingProductInCatalog = (
  item: {
    title?: string;
    codeOrIsbn?: string;
    series?: string;
    targetClass?: string;
    publisherName?: string;
    matchedPublisherId?: string;
    matchedSeriesId?: string;
  },
  catalogProducts: ProductDocument[],
  fallbackPublisherId?: string
): ProductDocument | undefined => {
  if (!catalogProducts || catalogProducts.length === 0) return undefined;

  const cleanCode = (item.codeOrIsbn || '').trim().toLowerCase();
  const rawTitle = (item.title || '').trim();
  const rawSeries = (item.series || '').trim();
  const rawClass = (item.targetClass || '').trim();
  const effectivePubId = item.matchedPublisherId || fallbackPublisherId;

  // 1. Direct Code / Barcode / SKU match (Highest priority)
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

  // Filter catalog products by publisher if available
  const pubProducts = effectivePubId
    ? catalogProducts.filter((p) => p.publisherId === effectivePubId || !p.publisherId)
    : catalogProducts;

  const normClass = normalizeClassValue(rawClass);
  const normSubj = normalizeSubject(rawTitle);
  const normSeries = rawSeries ? normalizeText(rawSeries) : '';

  // 2. Exact Series + Class + Subject Match (e.g. Moon Light -> Kingdom -> Maths -> Class 2)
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

  // 3. Series + Class Match (if subject is part of title)
  if (normSeries && normClass) {
    const match = pubProducts.find((p) => {
      const pSer = normalizeText(p.seriesName || '');
      const pClass = normalizeClassValue(p.targetClass || p.title);
      const seriesMatches =
        pSer === normSeries ||
        pSer.includes(normSeries) ||
        normSeries.includes(pSer) ||
        normalizeText(p.title).includes(normSeries);
      if (!seriesMatches || pClass !== normClass) return false;
      if (normSubj) {
        const pSubj = normalizeSubject(p.title);
        return pSubj === normSubj;
      }
      return true;
    });
    if (match) return match;
  }

  // 4. Series + Subject Match
  if (normSeries && normSubj) {
    const match = pubProducts.find((p) => {
      const pSer = normalizeText(p.seriesName || '');
      const pSubj = normalizeSubject(p.title);
      const seriesMatches =
        pSer === normSeries ||
        pSer.includes(normSeries) ||
        normSeries.includes(pSer) ||
        normalizeText(p.title).includes(normSeries);
      if (!seriesMatches || pSubj !== normSubj) return false;
      if (normClass) {
        const pClass = normalizeClassValue(p.targetClass || p.title);
        return pClass === normClass;
      }
      return true;
    });
    if (match) return match;
  }

  // 5. Title + Class Match
  if (rawTitle) {
    const normRaw = normalizeText(rawTitle);
    const match = pubProducts.find((p) => {
      const normP = normalizeText(p.title);
      if (normP === normRaw) return true;
      if (normClass && normalizeClassValue(p.targetClass || p.title) === normClass) {
        if (normSubj && normalizeSubject(p.title) === normSubj) return true;
      }
      if (normRaw.length >= 3 && (normP.includes(normRaw) || normRaw.includes(normP))) {
        if (normClass) {
          const pClass = normalizeClassValue(p.targetClass || p.title);
          return !pClass || pClass === normClass;
        }
        return true;
      }
      return false;
    });
    if (match) return match;
  }

  return undefined;
};

/**
 * Matches extracted invoice items against local products catalog and publisher/series hierarchy.
 */
export const matchExtractedItemsWithCatalog = (
  rawItems: any[],
  catalogProducts: ProductDocument[],
  publishers: PublisherDocument[] = [],
  seriesList: SeriesDocument[] = [],
  defaultPublisherId?: string,
  defaultPublisherName?: string
): ExtractedInvoiceItem[] => {
  return rawItems.map((item, index) => {
    const rawTitle = (item.title || item.bookName || item.productName || '').trim();
    const cleanCode = (item.codeOrIsbn || item.code || item.isbn || '').toString().trim();
    const rawSeries = (item.series || item.seriesName || '').trim();
    const itemPublisherName = (item.publisherName || defaultPublisherName || '').trim();

    const qty = Math.max(1, Math.round(parseNumeric(item.quantity || item.qty, 1)));
    let mrp = Math.max(0, parseNumeric(item.mrp || item.rate || item.publishedPrice, 0));
    const disc = Math.max(
      0,
      Math.min(100, parseNumeric(item.discountPercent || item.discPercent || item.tradeDiscount, 0))
    );
    let calculatedUnitCost = parseNumeric(item.unitCost, 0);

    if (calculatedUnitCost <= 0 && mrp > 0) {
      calculatedUnitCost = Math.round(mrp * (1 - disc / 100) * 100) / 100;
    } else if (mrp <= 0 && calculatedUnitCost > 0 && disc > 0 && disc < 100) {
      mrp = Math.round((calculatedUnitCost / (1 - disc / 100)) * 100) / 100;
    } else if (mrp <= 0 && calculatedUnitCost > 0) {
      mrp = calculatedUnitCost;
    }

    const parsedTotal = parseNumeric(item.totalCost, 0);
    const lineTotal =
      parsedTotal > 0
        ? parsedTotal
        : Math.round(qty * calculatedUnitCost * 100) / 100;

    // 1. Match Publisher
    let matchedPub: PublisherDocument | undefined;
    if (defaultPublisherId) {
      matchedPub = publishers.find((p) => p.id === defaultPublisherId);
    }
    if (!matchedPub && itemPublisherName) {
      const normItemPub = normalizeText(itemPublisherName);
      matchedPub = publishers.find((p) => {
        const normP = normalizeText(p.name);
        return (
          normP === normItemPub ||
          (normP.length >= 4 && (normP.includes(normItemPub) || normItemPub.includes(normP)))
        );
      });
    }

    const effectivePubId = matchedPub?.id || defaultPublisherId;
    const effectivePubName = matchedPub?.name || defaultPublisherName || itemPublisherName;

    // 2. Match Series under this Publisher
    let matchedSeries: SeriesDocument | undefined;
    let effectiveSeriesName = rawSeries;

    if (rawSeries && effectivePubId) {
      const normSer = normalizeText(rawSeries);
      matchedSeries = seriesList.find((s) => {
        if (s.publisherId !== effectivePubId) return false;
        const normS = normalizeText(s.name);
        return (
          normS === normSer ||
          (normS.length >= 3 && (normS.includes(normSer) || normSer.includes(normS)))
        );
      });
      if (matchedSeries) {
        effectiveSeriesName = matchedSeries.name;
      }
    }

    // 3. Match Product in Catalog using Multi-Tier Intelligent Matcher
    const matchedProd = findMatchingProductInCatalog(
      {
        title: rawTitle,
        codeOrIsbn: cleanCode,
        series: effectiveSeriesName,
        targetClass: item.targetClass ? item.targetClass.trim() : undefined,
        publisherName: effectivePubName,
        matchedPublisherId: effectivePubId,
        matchedSeriesId: matchedSeries?.id,
      },
      catalogProducts,
      effectivePubId
    );

    // If product matched, inherit its registered series, publisher, and class
    let finalTitle = rawTitle;
    let finalClass = item.targetClass ? item.targetClass.trim() : undefined;

    if (matchedProd) {
      finalTitle = matchedProd.title;
      if (matchedProd.targetClass && !finalClass) {
        finalClass = matchedProd.targetClass;
      }
      if (matchedProd.seriesName && !effectiveSeriesName) {
        effectiveSeriesName = matchedProd.seriesName;
      }
      if (matchedProd.seriesId && !matchedSeries) {
        matchedSeries = seriesList.find((s) => s.id === matchedProd?.seriesId);
      }
    }

    return {
      id: `ai_item_${Date.now()}_${index}_${Math.random().toString(36).substring(2, 7)}`,
      codeOrIsbn: cleanCode || undefined,
      publisherName: effectivePubName || undefined,
      matchedPublisherId: effectivePubId || undefined,
      series: effectiveSeriesName || undefined,
      matchedSeriesId: matchedSeries?.id,
      title: finalTitle || 'Untitled Book',
      targetClass: finalClass,
      quantity: qty,
      mrp: mrp,
      discountPercent: disc,
      unitCost: calculatedUnitCost,
      totalCost: lineTotal,
      matchedProductId: matchedProd?.id,
      matchedProductName: matchedProd?.title,
      isNewProduct: !matchedProd,
      selected: true,
    };
  });
};

/**
 * Matches publisher name to registered suppliers.
 */
export const matchPublisherToSupplier = (
  extractedPublisher: string,
  suppliers: SupplierDocument[]
): string | undefined => {
  if (!extractedPublisher || suppliers.length === 0) return undefined;
  const normExt = normalizeText(extractedPublisher);

  const found = suppliers.find((s) => {
    const normSup = normalizeText(s.companyName);
    return (
      normSup === normExt ||
      (normSup.length >= 4 && (normSup.includes(normExt) || normExt.includes(normSup)))
    );
  });

  return found?.id;
};

/**
 * Matches detected name to registered publishers collection.
 */
export const matchDetectedPublisher = (
  extractedPublisher: string,
  publishers: PublisherDocument[]
): PublisherDocument | undefined => {
  if (!extractedPublisher || publishers.length === 0) return undefined;
  const normExt = normalizeText(extractedPublisher);

  return publishers.find((p) => {
    const normPub = normalizeText(p.name);
    return (
      normPub === normExt ||
      (normPub.length >= 4 && (normPub.includes(normExt) || normExt.includes(normPub)))
    );
  });
};

/**
 * Sends image or PDF payloads to Google Gemini to extract structured invoice data
 * conforming strictly to the store's Publisher > Series > MRP > Discount % hierarchy.
 */
export const scanPurchaseInvoiceWithGemini = async (params: {
  files: { mimeType: string; data: string }[];
  apiKey: string;
  catalogProducts: ProductDocument[];
  publishers: PublisherDocument[];
  seriesList: SeriesDocument[];
  suppliers: SupplierDocument[];
  onProgress?: (status: string) => void;
}): Promise<ExtractedInvoiceData> => {
  const { files, apiKey, catalogProducts, publishers, seriesList, suppliers, onProgress } = params;

  if (!apiKey || !apiKey.trim()) {
    throw new Error('Google Gemini API Key is required. Please enter a valid API key.');
  }

  if (files.length === 0) {
    throw new Error('Please select at least one invoice image or PDF file to scan.');
  }

  onProgress?.('Preparing document payload for Gemini AI...');

  // Build publisher and series context for AI reference
  const publisherContext = publishers
    .map((p) => {
      const pSeries = seriesList
        .filter((s) => s.publisherId === p.id)
        .map((s) => s.name)
        .slice(0, 20);
      return `- Publisher: "${p.name}" (ID: ${p.id})${
        pSeries.length > 0 ? ` -> Known Series: [${pSeries.join(', ')}]` : ''
      }`;
    })
    .slice(0, 40)
    .join('\n');

  const systemInstructions = `You are an expert OCR and book inventory document analyzer specialized in Pakistani educational book publishers and distributors (such as Moon Light Publishers, Sadiq Publications / Al Mumtaz, Al-Gaba Educational Books, A.S. International Publications, Bahadur Scheme, Oxford University Press, Caravan, Paramount, etc.).

Analyze all the provided purchase invoice or bill document(s) (images or PDF) and extract the structured data conforming strictly to our store inventory hierarchy:

STORE HIERARCHY & PRICING RULES:
In this bookstore system, books follow the exact hierarchy:
Publisher > Series > Book Title > Target Class > MRP (Rate) > Publisher Discount % > Net Cost Rate.

1. "supplierName" / "publisherName": Main publisher or supplier named in the invoice header (e.g. "Moon Light Publishers", "Sadiq Publications", "A.S. International", "Bahadur Scheme"). Match against known publishers where possible.
2. For each item in "items":
   - "codeOrIsbn": Item code or ISBN (e.g. "2550", "20008", "978-969-...").
   - "publisherName": Publisher name for this item.
   - "series": Extracted or recognized Series name.
     * Examples: On Moon Light bills: "eSchoolify", "Gaza Series", "Kingdom".
     * On Sadiq Publications bills: "Futuristic", "Iconic Artventure", "Iconic Computer", "کتاب الفلاح".
     * On A.S. International bills: "Panj Para", "Quran Pak", "Surah Yaseen", "Asan Namaz".
     * If a line title begins with a series name (e.g. "eSchoolify Mathematics 5"), separate them: "series": "eSchoolify" and "title": "Mathematics 5".
     * If the bill groups titles under a Series header, assign that series to each item under it.
   - "title": Clean book title without the redundant series prefix (e.g. "Mathematics 5", "Science 1", "Computer (1)", "English Play", "Bold Art Paper"). Supports Urdu/Nastaliq as well.
   - "targetClass": Academic class or grade if applicable (e.g. "Playgroup", "Nursery", "Prep / KG", "Class 1", "Class 2", "Class 5").
   - "quantity": Numeric integer quantity.
   - "mrp": Published Rate / Retail Price (MRP).
   - "discountPercent": Trade / publisher discount percentage (e.g. 40, 35, 60, 25, 5).
   - "unitCost": Discounted Net Cost Rate per unit. If printed use it; otherwise compute mrp * (1 - discountPercent / 100).
   - "totalCost": Line total = quantity * unitCost.

STORE REGISTERED PUBLISHERS & KNOWN SERIES (FOR REFERENCE):
${publisherContext || '(No registered publishers yet)'}

CRITICAL OCR EXTRACTION RULES:
- Ignore hand-drawn warehouse tick marks (✔, X), pen circles, or stamps across numbers. Focus on printed text.
- If multiple pages or PDF pages are uploaded, combine all line items sequentially into the single "items" array.
- Return ONLY valid JSON with no markdown formatting or commentary.`;

  onProgress?.('Uploading document to Google Gemini Vision...');

  // Build parts array containing inline files (images/PDF) and prompt text
  const parts: any[] = [];
  for (const file of files) {
    parts.push({
      inlineData: {
        mimeType: file.mimeType,
        data: file.data,
      },
    });
  }

  parts.push({
    text: `${systemInstructions}\n\nReturn JSON conforming strictly to:
{
  "publisherName": "...",
  "supplierName": "...",
  "invoiceNo": "...",
  "invoiceDate": "YYYY-MM-DD",
  "totalAmount": 0,
  "items": [
    {
      "codeOrIsbn": "...",
      "publisherName": "...",
      "series": "...",
      "title": "...",
      "targetClass": "...",
      "quantity": 0,
      "mrp": 0,
      "discountPercent": 0,
      "unitCost": 0,
      "totalCost": 0
    }
  ]
}`,
  });

  // Candidate models in order of stability and capabilities
  const candidateModels = [
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-flash-lite-latest',
  ];
  let lastError = '';
  let responseData: any = null;

  for (const model of candidateModels) {
    onProgress?.(`AI reading bill (${model})... Takes approx 15–25 seconds`);

    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 50000);

      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey.trim()}`;

        const genConfig: any = {
          responseMimeType: 'application/json',
          temperature: 0.1,
        };
        if (model.includes('3.5-flash') || model.includes('3.6-flash')) {
          genConfig.thinkingConfig = { thinkingBudget: 0 };
        }

        const response = await fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: genConfig,
          }),
        });

        clearTimeout(timeoutId);

        if (response.ok) {
          responseData = await response.json();
          break;
        }

        let errorDetail = '';
        try {
          const errJson = await response.json();
          errorDetail = errJson.error?.message || response.statusText;
        } catch {
          errorDetail = response.statusText;
        }

        lastError = `Gemini API (${model}): ${errorDetail}`;

        // If 503 (high demand) and first attempt, wait briefly and retry
        if (response.status === 503 && attempt < 2) {
          onProgress?.(`AI busy (${model}), retrying in 2 seconds...`);
          await new Promise((res) => setTimeout(res, 2000));
          continue;
        }

        break;
      } catch (networkErr: any) {
        clearTimeout(timeoutId);
        lastError =
          networkErr.name === 'AbortError'
            ? `Request timed out on ${model} (50s). Trying backup model...`
            : networkErr.message || 'Network request failed';
        if (attempt < 2 && networkErr.name !== 'AbortError') {
          await new Promise((res) => setTimeout(res, 1000));
        }
      }
    }

    if (responseData) break;
  }

  if (!responseData) {
    throw new Error(lastError || 'Gemini could not process the invoice. Please verify internet connection.');
  }

  onProgress?.('Parsing AI extracted items & matching catalog...');

  const rawText = responseData?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!rawText) {
    throw new Error('Gemini did not return any text output. Please verify document readability.');
  }

  // Clean JSON string if enclosed in markdown blocks
  const cleanJson = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();

  let parsed: any;
  try {
    parsed = JSON.parse(cleanJson);
  } catch (err: any) {
    console.error('Failed to parse Gemini response JSON:', rawText);
    throw new Error(`AI generated non-JSON response: ${err.message}`);
  }

  const detectedPublisherName = (parsed.publisherName || parsed.supplierName || '').trim();
  const matchedPub = matchDetectedPublisher(detectedPublisherName, publishers);
  const matchedSupId = matchPublisherToSupplier(detectedPublisherName, suppliers);

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const processedItems = matchExtractedItemsWithCatalog(
    rawItems,
    catalogProducts,
    publishers,
    seriesList,
    matchedPub?.id,
    matchedPub?.name || detectedPublisherName
  );

  return {
    publisherName: matchedPub?.name || detectedPublisherName || undefined,
    matchedPublisherId: matchedPub?.id,
    supplierName: detectedPublisherName || undefined,
    matchedSupplierId: matchedSupId,
    invoiceNo: (parsed.invoiceNo || '').toString().trim() || undefined,
    invoiceDate: (parsed.invoiceDate || '').trim() || new Date().toISOString().split('T')[0],
    totalAmount: Number(parsed.totalAmount) || undefined,
    items: processedItems,
    rawItemCount: processedItems.length,
  };
};

/**
 * Auto-creates new catalog product records for items not yet in store inventory,
 * strictly maintaining the Publisher > Series > MRP > Discount % hierarchy.
 */
export const autoRegisterInvoiceProducts = async (
  items: ExtractedInvoiceItem[],
  publisherId?: string,
  publisherName?: string,
  _supplierId?: string,
  _supplierName?: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<Map<string, ProductDocument>> => {
  const createdMap = new Map<string, ProductDocument>();

  // Cache series for this publisher to avoid duplicate creation calls
  let cachedSeries: SeriesDocument[] = [];
  if (publisherId) {
    try {
      cachedSeries = await getSeriesByPublisher(publisherId, true);
    } catch (e) {
      console.warn('Could not pre-fetch series for auto-register:', e);
    }
  }

  // Pre-load active catalog products to avoid duplicate creation
  let catalogProducts: ProductDocument[] = [];
  try {
    catalogProducts = await fetchActiveCatalogProducts();
  } catch (catErr) {
    console.warn('Could not pre-fetch catalog for auto-register deduplication:', catErr);
  }

  for (const item of items) {
    if (!item.selected || !item.isNewProduct || item.matchedProductId) continue;

    try {
      const targetPubId = publisherId || item.matchedPublisherId;
      const targetPubName = publisherName || item.publisherName;

      // 0. Deduplication Safety Check: Look for existing product in catalog
      const existingMatch = findMatchingProductInCatalog(
        {
          title: item.title,
          codeOrIsbn: item.codeOrIsbn,
          series: item.series,
          targetClass: item.targetClass,
          publisherName: targetPubName,
          matchedPublisherId: targetPubId,
        },
        catalogProducts,
        targetPubId
      );

      if (existingMatch) {
        console.log(`[autoRegisterInvoiceProducts] Reusing catalog product "${existingMatch.title}" (${existingMatch.sku}) to prevent duplicate.`);
        item.matchedProductId = existingMatch.id;
        item.matchedProductName = existingMatch.title;
        item.isNewProduct = false;
        createdMap.set(item.id, existingMatch);
        continue;
      }

      // Fuzzy check: Exact alphanumeric title match under publisher
      const cleanItemTitle = item.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cleanItemTitle.length >= 4) {
        const fuzzy = catalogProducts.find((p) => {
          const cleanPTitle = p.title.toLowerCase().replace(/[^a-z0-9]/g, '');
          const pubMatches = !targetPubId || matchesPublisherHierarchy(p, targetPubId, targetPubName);
          return pubMatches && (cleanPTitle === cleanItemTitle || (cleanItemTitle.length >= 8 && cleanPTitle.includes(cleanItemTitle)));
        });

        if (fuzzy) {
          console.log(`[autoRegisterInvoiceProducts] Fuzzy matched catalog product "${fuzzy.title}" (${fuzzy.sku}). Reusing.`);
          item.matchedProductId = fuzzy.id;
          item.matchedProductName = fuzzy.title;
          item.isNewProduct = false;
          createdMap.set(item.id, fuzzy);
          continue;
        }
      }

      // 1. Ensure Series exists in database under target publisher
      let finalSeriesId = item.matchedSeriesId;
      const cleanSeriesName = (item.series || '').trim();

      if (cleanSeriesName && targetPubId) {
        const norm = cleanSeriesName.toLowerCase().replace(/\s+/g, ' ').trim();
        const found = cachedSeries.find(
          (s) =>
            s.publisherId === targetPubId &&
            s.name.toLowerCase().replace(/\s+/g, ' ').trim() === norm
        );

        if (found) {
          finalSeriesId = found.id;
          item.matchedSeriesId = found.id;
          item.series = found.name;
        } else {
          try {
            const newSer = await createSeries(
              {
                name: cleanSeriesName,
                publisherId: targetPubId,
              },
              userId,
              userEmail
            );
            finalSeriesId = newSer.id;
            item.matchedSeriesId = newSer.id;
            item.series = newSer.name;
            cachedSeries.push(newSer);
          } catch (serErr: any) {
            console.warn(`Could not create series "${cleanSeriesName}":`, serErr);
          }
        }
      }

      // 2. Generate clean, guaranteed unique SKU
      let cleanSku = item.codeOrIsbn
        ? `BK-${item.codeOrIsbn.replace(/[^a-zA-Z0-9]/g, '').slice(0, 15)}`
        : generateSuggestedSku('book', item.title);

      let isSkuUnique = await checkSkuUnique(cleanSku);
      let suffix = 1;
      while (!isSkuUnique) {
        cleanSku = `${cleanSku.slice(0, 14)}-${suffix}`;
        isSkuUnique = await checkSkuUnique(cleanSku);
        suffix++;
      }

      const created = await createProduct(
        {
          sku: cleanSku,
          barcode: item.codeOrIsbn || undefined,
          title: item.title,
          classification: 'book',
          categoryId: 'cat_primary',
          categoryName: 'General Books',
          publisherId: targetPubId || undefined,
          publisherName: targetPubName || undefined,
          seriesId: finalSeriesId || undefined,
          seriesName: item.series || undefined,
          targetClass: item.targetClass || undefined,
          retailPrice: item.mrp || item.unitCost,
          originalPrice: item.mrp || item.unitCost,
          mrp: item.mrp || item.unitCost,
          publisherDiscountPercent: item.discountPercent || 0,
          costPrice: item.unitCost,
          currentStock: 0, // Stock will be registered when purchase intake transaction saves
          lowStockThreshold: 10,
          unit: 'piece',
          isActive: true,
        },
        userId,
        userEmail
      );

      item.matchedProductId = created.id;
      item.matchedProductName = created.title;
      item.isNewProduct = false;
      createdMap.set(item.id, created);
      catalogProducts.push(created);
    } catch (err: any) {
      console.error(`Could not auto-register product "${item.title}":`, err);
      throw new Error(`Failed to register book "${item.title}": ${err?.message || 'Catalog error'}`);
    }
  }

  return createdMap;
};
