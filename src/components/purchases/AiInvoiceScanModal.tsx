import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  UploadCloud,
  Check,
  Trash2,
  Plus,
  Key,
  Building2,
  Calendar,
  Hash,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileText,
  CreditCard,
  DollarSign,
  Search,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { formatCurrency } from '../../utils/formatters';
import type {
  SupplierDocument,
  ProductDocument,
  PublisherDocument,
  SeriesDocument,
} from '../../types/database';
import {
  type ExtractedInvoiceData,
  type ExtractedInvoiceItem,
  getGeminiApiKey,
  setGeminiApiKey,
  processInvoiceFileToBase64,
  scanPurchaseInvoiceWithGemini,
  autoRegisterInvoiceProducts,
  fetchActiveCatalogProducts,
  findMatchingProductInCatalog,
} from '../../services/aiInvoiceService';
import { getActivePublishers } from '../../services/publisherService';
import { getAllSeries } from '../../services/seriesService';
import { STANDARD_CLASSES } from '../../services/syllabusService';
import { getActiveSuppliersForDropdown } from '../../services/supplierService';
import {
  createPurchaseTransaction,
  checkPurchaseInvoiceUnique,
  type CreatePurchaseInput,
} from '../../services/purchaseService';

export interface AppliedAiPurchaseData {
  supplierId?: string;
  supplierName?: string;
  purchaseInvoiceNo?: string;
  purchaseDate?: string;
  items: Array<{
    productId: string;
    productName: string;
    quantity: number;
    mrp: number;
    publisherDiscountPercent: number;
    unitCost: number;
    totalCost: number;
  }>;
}

export interface AiInvoiceScanModalProps {
  isOpen: boolean;
  onClose: () => void;
  suppliers: SupplierDocument[];
  products: ProductDocument[];
  onApplyToPurchase: (data: AppliedAiPurchaseData) => void;
  onPurchaseSaved?: () => void;
}

interface UploadedPage {
  id: string;
  file: File;
  previewUrl: string;
  isPdf: boolean;
  fileSizeText: string;
}

export const AiInvoiceScanModal: React.FC<AiInvoiceScanModalProps> = ({
  isOpen,
  onClose,
  suppliers,
  products,
  onApplyToPurchase,
  onPurchaseSaved,
}) => {
  const { currentUser } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();

  // Wizard Step: 'upload' -> 'review'
  const [step, setStep] = useState<'upload' | 'review'>('upload');

  // API Key State
  const [apiKey, setApiKey] = useState<string>('');
  const [showApiKeySettings, setShowApiKeySettings] = useState(false);
  const [tempApiKey, setTempApiKey] = useState('');

  // Publishers & Series Lists from Store
  const [publishersList, setPublishersList] = useState<PublisherDocument[]>([]);
  const [allSeriesList, setAllSeriesList] = useState<SeriesDocument[]>([]);

  // Uploaded Pages / Documents State
  const [uploadedPages, setUploadedPages] = useState<UploadedPage[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Scanning State
  const [isScanning, setIsScanning] = useState(false);
  const [progressStatus, setProgressStatus] = useState<string>('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Live timer during scanning
  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    if (isScanning) {
      setElapsedSeconds(0);
      interval = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      setElapsedSeconds(0);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isScanning]);

  // Extracted Data State
  const [extractedData, setExtractedData] = useState<ExtractedInvoiceData | null>(null);
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>('');
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [invoiceNo, setInvoiceNo] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>('');
  const [items, setItems] = useState<ExtractedInvoiceItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<'credit' | 'cash' | 'bank_transfer'>('credit');
  const [paidAmount, setPaidAmount] = useState<number | ''>(0);
  const [notes, setNotes] = useState<string>('');
  const [isApplying, setIsApplying] = useState(false);

  // Full Store Catalog Products (fetched dynamically up to 2000 active items)
  const [catalogProducts, setCatalogProducts] = useState<ProductDocument[]>(products);
  const [linkingItemId, setLinkingItemId] = useState<string | null>(null);
  const [productSearchTerm, setProductSearchTerm] = useState('');

  // Load API Key, Publishers, Series, Suppliers & Full Catalog on Mount / Open
  useEffect(() => {
    if (isOpen) {
      const existing = getGeminiApiKey();
      setApiKey(existing);
      setTempApiKey(existing);
      if (!existing) {
        setShowApiKeySettings(true);
      }

      // Pre-fetch active catalog products from Firestore for accurate matching
      fetchActiveCatalogProducts()
        .then((prods) => {
          if (prods.length > 0) {
            setCatalogProducts(prods);
          }
        })
        .catch(console.warn);

      // Pre-fetch suppliers if not provided
      if (suppliers.length === 0) {
        getActiveSuppliersForDropdown()
          .then((sups) => {
            if (sups.length > 0 && !selectedSupplierId) {
              setSelectedSupplierId(sups[0].id);
            }
          })
          .catch(console.warn);
      } else if (!selectedSupplierId && suppliers.length > 0) {
        setSelectedSupplierId(suppliers[0].id);
      }

      // Load store publishers & series to feed into AI & review dropdowns
      getActivePublishers()
        .then((pubs) => setPublishersList(pubs))
        .catch((err) => console.warn('Could not load publishers for AI scanner:', err));

      getAllSeries()
        .then((series) => setAllSeriesList(series))
        .catch((err) => console.warn('Could not load series for AI scanner:', err));
    }
  }, [isOpen]);

  // Clean up blob preview URLs
  useEffect(() => {
    return () => {
      uploadedPages.forEach((p) => {
        if (!p.isPdf) URL.revokeObjectURL(p.previewUrl);
      });
    };
  }, [uploadedPages]);

  const handleSaveApiKey = () => {
    const clean = tempApiKey.trim();
    setGeminiApiKey(clean);
    setApiKey(clean);
    setShowApiKeySettings(false);
    if (clean) {
      toastSuccess('Gemini API Key saved successfully.');
    } else {
      toastSuccess('Gemini API Key cleared.');
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    const newFiles = Array.from(e.target.files);
    const newPages: UploadedPage[] = newFiles.map((f) => {
      const isPdf = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');
      const sizeKb = Math.round(f.size / 1024);
      const fileSizeText = sizeKb > 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`;

      return {
        id: `page_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        file: f,
        previewUrl: isPdf ? '' : URL.createObjectURL(f),
        isPdf,
        fileSizeText,
      };
    });
    setUploadedPages((prev) => [...prev, ...newPages]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleRemovePage = (id: string) => {
    setUploadedPages((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target && !target.isPdf) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const handleStartScan = async () => {
    if (!apiKey.trim()) {
      setShowApiKeySettings(true);
      toastError('Please enter a Google Gemini API Key first.');
      return;
    }

    if (uploadedPages.length === 0) {
      toastError('Please upload at least one invoice image or PDF file to scan.');
      return;
    }

    setIsScanning(true);
    setProgressStatus('Preparing files for AI analysis...');

    try {
      const processedFiles: { mimeType: string; data: string }[] = [];
      for (let i = 0; i < uploadedPages.length; i++) {
        const page = uploadedPages[i];
        setProgressStatus(
          `Processing ${page.isPdf ? 'PDF' : 'image'} ${i + 1} of ${uploadedPages.length}...`
        );
        const comp = await processInvoiceFileToBase64(page.file, 2048);
        processedFiles.push({ mimeType: comp.mimeType, data: comp.data });
      }

      setProgressStatus('AI analyzing bill structure, publishers & series...');
      const activeProductsToUse =
        catalogProducts.length > 0 ? catalogProducts : products;

      const result = await scanPurchaseInvoiceWithGemini({
        files: processedFiles,
        apiKey,
        catalogProducts: activeProductsToUse,
        publishers: publishersList,
        seriesList: allSeriesList,
        suppliers,
        onProgress: setProgressStatus,
      });

      setExtractedData(result);

      // Default Publisher
      const initialPubId =
        result.matchedPublisherId || (publishersList.length > 0 ? publishersList[0].id : '');
      setSelectedPublisherId(initialPubId);

      // Default Supplier (for Khata)
      const initialSupId =
        result.matchedSupplierId || (suppliers.length > 0 ? suppliers[0].id : '');
      setSelectedSupplierId(initialSupId);

      setInvoiceNo(
        result.invoiceNo ||
          `PUR-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`
      );
      setInvoiceDate(result.invoiceDate || new Date().toISOString().split('T')[0]);
      setItems(result.items);

      setStep('review');
      toastSuccess(`AI successfully extracted ${result.items.length} line items.`);
    } catch (err: any) {
      console.error('AI Scan Error:', err);
      toastError(err?.message || 'Failed to scan invoice.');
    } finally {
      setIsScanning(false);
      setProgressStatus('');
    }
  };

  // Publisher switch in review step: cascade available series and re-evaluate matching
  const handlePublisherChange = (pubId: string) => {
    setSelectedPublisherId(pubId);
    const pub = publishersList.find((p) => p.id === pubId);
    const activeProductsToUse = catalogProducts.length > 0 ? catalogProducts : products;

    setItems((prev) =>
      prev.map((it) => {
        const updated = {
          ...it,
          matchedPublisherId: pubId,
          publisherName: pub?.name || it.publisherName,
        };
        // Re-evaluate matching product in catalog under newly selected publisher
        const match = findMatchingProductInCatalog(updated, activeProductsToUse, pubId);
        if (match) {
          updated.matchedProductId = match.id;
          updated.matchedProductName = match.title;
          updated.isNewProduct = false;
          if (match.seriesName) updated.series = match.seriesName;
          if (match.seriesId) updated.matchedSeriesId = match.seriesId;
          if (match.targetClass) updated.targetClass = match.targetClass;
        }
        return updated;
      })
    );
  };

  // Available series under currently selected publisher
  const availableSeriesForPublisher = allSeriesList.filter(
    (s) => s.publisherId === selectedPublisherId
  );

  // Item modifications in Review Table
  const handleToggleSelectAll = (checked: boolean) => {
    setItems((prev) => prev.map((it) => ({ ...it, selected: checked })));
  };

  const handleToggleItem = (id: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, selected: !it.selected } : it))
    );
  };

  const handleUpdateItemField = (
    id: string,
    field:
      | 'series'
      | 'title'
      | 'targetClass'
      | 'codeOrIsbn'
      | 'quantity'
      | 'mrp'
      | 'discountPercent',
    value: any
  ) => {
    const activeProductsToUse = catalogProducts.length > 0 ? catalogProducts : products;

    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const updated = { ...it, [field]: value };

        // If series name updated, check if it matches an existing series in allSeriesList
        if (field === 'series') {
          const match = allSeriesList.find(
            (s) =>
              s.publisherId === selectedPublisherId &&
              s.name.toLowerCase().trim() === String(value).toLowerCase().trim()
          );
          updated.matchedSeriesId = match ? match.id : undefined;
        }

        // Re-check catalog match if title, series, targetClass, or codeOrIsbn changed
        if (
          field === 'title' ||
          field === 'series' ||
          field === 'targetClass' ||
          field === 'codeOrIsbn'
        ) {
          const found = findMatchingProductInCatalog(updated, activeProductsToUse, selectedPublisherId);
          if (found) {
            updated.matchedProductId = found.id;
            updated.matchedProductName = found.title;
            updated.isNewProduct = false;
          }
        }

        // Recalculate Net Cost & Total if pricing fields change
        if (field === 'quantity' || field === 'mrp' || field === 'discountPercent') {
          const qty = Number(updated.quantity) || 0;
          const mrp = Number(updated.mrp) || 0;
          const disc = Number(updated.discountPercent) || 0;
          const unitCost = Math.round(mrp * (1 - disc / 100) * 100) / 100;
          const totalCost = Math.round(qty * unitCost * 100) / 100;
          updated.unitCost = unitCost;
          updated.totalCost = totalCost;
        }

        return updated;
      })
    );
  };

  const handleLinkProductToItem = (itemId: string, selectedProd: ProductDocument) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const qty = Number(it.quantity) || 1;
        const mrp = Number(selectedProd.retailPrice || selectedProd.mrp || it.mrp) || 0;
        const disc =
          selectedProd.publisherDiscountPercent !== undefined
            ? Number(selectedProd.publisherDiscountPercent)
            : Number(it.discountPercent) || 0;
        const unitCost = Math.round(mrp * (1 - disc / 100) * 100) / 100;
        const totalCost = Math.round(qty * unitCost * 100) / 100;

        return {
          ...it,
          title: selectedProd.title,
          matchedProductId: selectedProd.id,
          matchedProductName: selectedProd.title,
          isNewProduct: false,
          series: selectedProd.seriesName || it.series,
          matchedSeriesId: selectedProd.seriesId || it.matchedSeriesId,
          targetClass: selectedProd.targetClass || it.targetClass,
          codeOrIsbn: selectedProd.barcode || selectedProd.sku || it.codeOrIsbn,
          mrp,
          discountPercent: disc,
          unitCost,
          totalCost,
        };
      })
    );
    setLinkingItemId(null);
    setProductSearchTerm('');
    toastSuccess(
      `Row linked to "${selectedProd.title}" (Current stock: ${selectedProd.currentStock || 0})`
    );
  };

  const handleUnlinkProductFromItem = (itemId: string) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        return {
          ...it,
          matchedProductId: undefined,
          matchedProductName: undefined,
          isNewProduct: true,
        };
      })
    );
    setLinkingItemId(null);
    toastSuccess('Row unlinked from catalog. Will be registered as a new book on save.');
  };

  const handleDeleteItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleAddNewItemRow = () => {
    const defaultSeries =
      availableSeriesForPublisher.length > 0 ? availableSeriesForPublisher[0].name : '';
    const selectedPub = publishersList.find((p) => p.id === selectedPublisherId);

    const newItem: ExtractedInvoiceItem = {
      id: `manual_row_${Date.now()}`,
      publisherName: selectedPub?.name,
      matchedPublisherId: selectedPublisherId,
      series: defaultSeries,
      title: '',
      targetClass: 'Class 1',
      quantity: 10,
      mrp: 500,
      discountPercent: 40,
      unitCost: 300,
      totalCost: 3000,
      isNewProduct: true,
      selected: true,
    };
    setItems((prev) => [newItem, ...prev]);
  };

  // Summary Metrics
  const selectedItems = items.filter((i) => i.selected);
  const totalQuantity = selectedItems.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
  const calculatedGrandTotal = selectedItems.reduce(
    (sum, i) => sum + (Number(i.totalCost) || 0),
    0
  );
  const matchedCount = selectedItems.filter((i) => !i.isNewProduct).length;
  const newProductCount = selectedItems.filter((i) => i.isNewProduct).length;

  // Confirm and Apply to Purchase Order
  const handleApplyToPurchase = async () => {
    if (selectedItems.length === 0) {
      toastError('Please select at least one item row to import.');
      return;
    }

    if (!invoiceNo.trim()) {
      toastError('Invoice number is required.');
      return;
    }

    const selectedPub = publishersList.find((p) => p.id === selectedPublisherId);
    const selectedSup = suppliers.find((s) => s.id === selectedSupplierId);

    setIsApplying(true);
    try {
      // 1. Auto-register new books & series strictly conforming to Publisher > Series hierarchy
      if (newProductCount > 0) {
        toastSuccess(`Registering ${newProductCount} new book(s) into inventory catalog...`);
        await autoRegisterInvoiceProducts(
          selectedItems,
          selectedPublisherId,
          selectedPub?.name,
          selectedSupplierId,
          selectedSup?.companyName,
          currentUser?.uid || 'admin',
          currentUser?.email || 'admin@sadiqbookagency.com'
        );
      }

      // 2. Prepare payload for PurchaseFormModal
      const appliedPayload: AppliedAiPurchaseData = {
        supplierId: selectedSupplierId || undefined,
        supplierName: selectedSup ? selectedSup.companyName : undefined,
        purchaseInvoiceNo: invoiceNo.trim(),
        purchaseDate: invoiceDate || new Date().toISOString().split('T')[0],
        items: selectedItems.map((i) => ({
          productId: i.matchedProductId || i.id,
          productName: i.series ? `${i.series} - ${i.title}` : i.title,
          quantity: Number(i.quantity) || 1,
          mrp: Number(i.mrp) || 0,
          publisherDiscountPercent: Number(i.discountPercent) || 0,
          unitCost: Number(i.unitCost) || 0,
          totalCost: Number(i.totalCost) || 0,
        })),
      };

      onApplyToPurchase(appliedPayload);
      toastSuccess(`Imported ${selectedItems.length} items from AI scan into Purchase Order.`);
      onClose();
    } catch (err: any) {
      console.error('Failed to apply AI purchase data:', err);
      toastError(err?.message || 'Failed to import scanned items.');
    } finally {
      setIsApplying(false);
    }
  };

  // Save directly to Purchase Intake, updating stock, FIFO batches, supplier khata, and inventory summaries
  const handleSavePurchaseDirectly = async () => {
    if (selectedItems.length === 0) {
      toastError('Please select at least one item row to save.');
      return;
    }

    if (!invoiceNo.trim()) {
      toastError('Invoice number is required.');
      return;
    }

    let effectiveSupplierId = selectedSupplierId;
    if (!effectiveSupplierId) {
      if (suppliers.length > 0) {
        effectiveSupplierId = suppliers[0].id;
        setSelectedSupplierId(suppliers[0].id);
      } else {
        toastError('Please select a Supplier (کھاتہ) for account tracking.');
        return;
      }
    }

    const selectedPub = publishersList.find((p) => p.id === selectedPublisherId);
    let selectedSup = suppliers.find((s) => s.id === effectiveSupplierId);
    if (!selectedSup && suppliers.length > 0) {
      selectedSup = suppliers[0];
      effectiveSupplierId = suppliers[0].id;
    }
    if (!selectedSup) {
      toastError('Selected supplier record not found.');
      return;
    }

    setIsApplying(true);
    try {
      // 1. Check duplicate invoice for this supplier
      const isUnique = await checkPurchaseInvoiceUnique(effectiveSupplierId, invoiceNo.trim());
      if (!isUnique) {
        toastError(`Purchase invoice "${invoiceNo.trim()}" has already been recorded for this supplier.`);
        setIsApplying(false);
        return;
      }

      // 2. Auto-register new books & series strictly conforming to Publisher > Series hierarchy
      if (newProductCount > 0) {
        toastSuccess(`Registering ${newProductCount} new book(s) into inventory catalog...`);
        await autoRegisterInvoiceProducts(
          selectedItems,
          selectedPublisherId,
          selectedPub?.name,
          effectiveSupplierId,
          selectedSup?.companyName,
          currentUser?.uid || 'admin',
          currentUser?.email || 'admin@sadiqbookagency.com'
        );
      }

      // Verify all selected items have matchedProductId
      for (const item of selectedItems) {
        if (!item.matchedProductId) {
          throw new Error(`Book "${item.title}" could not be registered or linked to catalog.`);
        }
      }

      const numPaid = paidAmount === '' ? 0 : Math.max(0, Number(paidAmount) || 0);

      // 3. Prepare payload for createPurchaseTransaction
      const purchaseInput: CreatePurchaseInput = {
        purchaseInvoiceNo: invoiceNo.trim(),
        supplierId: effectiveSupplierId,
        supplierName: selectedSup.companyName,
        items: selectedItems.map((i) => ({
          productId: i.matchedProductId!,
          productName: i.series ? `${i.series} - ${i.title}` : i.title,
          quantity: Number(i.quantity) || 1,
          mrp: Number(i.mrp) || undefined,
          publisherDiscountPercent: Number(i.discountPercent) || undefined,
          unitCost: Number(i.unitCost) || 0,
          totalCost: Number(i.totalCost) || 0,
        })),
        subtotal: calculatedGrandTotal,
        discountAmount: 0,
        grandTotal: calculatedGrandTotal,
        paidAmount: numPaid,
        paymentMethod,
        purchaseDate: invoiceDate || new Date().toISOString().split('T')[0],
        notes: notes.trim() || undefined,
      };

      // 4. Save atomic purchase transaction (increments stock, FIFO batches, supplier balance, inventory summary)
      await createPurchaseTransaction(
        purchaseInput,
        currentUser?.uid || 'admin',
        currentUser?.email || 'admin@sadiqbookagency.com'
      );

      const totalUnits = selectedItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
      toastSuccess(
        `Purchase Invoice #${invoiceNo.trim()} recorded successfully! ${totalUnits} units added to stock and inventory valuation updated.`
      );

      if (onPurchaseSaved) {
        onPurchaseSaved();
      }
      onClose();
    } catch (err: any) {
      console.error('Failed to save purchase directly:', err);
      toastError(err?.message || 'Failed to record purchase.');
    } finally {
      setIsApplying(false);
    }
  };

  const handleResetModal = () => {
    setStep('upload');
    setUploadedPages([]);
    setExtractedData(null);
    setItems([]);
    setPaymentMethod('credit');
    setPaidAmount(0);
    setNotes('');
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !isScanning && !isApplying && onClose()}
      title="📸 AI Bill & Invoice Scanner"
      description="Scan publisher invoices (Moon Light, Al-Gaba, Sadiq Pub, A.S. Int, etc.) to extract Publisher, Series, Books, MRP & Net Rates."
      size="2xl"
    >
      <div className="space-y-4">
        {/* Top Header Controls / API Key Status */}
        <div className="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-200">
          <div className="flex items-center gap-2">
            {step === 'review' && (
              <button
                type="button"
                onClick={handleResetModal}
                disabled={isApplying}
                className="text-xs font-semibold text-[#071F49] hover:text-blue-800 flex items-center gap-1 cursor-pointer bg-slate-100 hover:bg-slate-200 px-2.5 py-1 rounded-lg transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Upload New Bill</span>
              </button>
            )}
            <span className="text-xs font-bold text-slate-700">
              {step === 'upload' ? 'Step 1: Upload Bill Documents (Photos or PDF)' : 'Step 2: Review Hierarchy & Products'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowApiKeySettings(!showApiKeySettings)}
            className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer bg-slate-50 hover:bg-slate-100 px-2.5 py-1 rounded-md border border-slate-200"
          >
            <Key className="w-3.5 h-3.5 text-amber-500" />
            <span>{apiKey ? 'API Key Configured ✓' : 'Setup Gemini API Key'}</span>
          </button>
        </div>

        {/* API Key Configuration Dropdown */}
        {showApiKeySettings && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-amber-900 flex items-center gap-1.5">
                <Key className="w-4 h-4 text-amber-600" />
                Google Gemini API Key
              </span>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-blue-600 hover:underline flex items-center gap-0.5"
              >
                <span>Get Free Key</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                value={tempApiKey}
                onChange={(e) => setTempApiKey(e.target.value)}
                placeholder="Enter Gemini API key (AQ.Ab8...)"
                className="flex-1 bg-white border border-amber-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 font-mono focus:outline-none focus:border-[#071F49]"
              />
              <Button size="sm" variant="gold" onClick={handleSaveApiKey}>
                Save Key
              </Button>
            </div>
          </div>
        )}

        {/* STEP 1: UPLOAD IMAGES / PDF */}
        {step === 'upload' && (
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,application/pdf,.pdf"
              onChange={handleFileSelect}
              className="hidden"
            />

            {/* Dropzone */}
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-300 hover:border-[#071F49] rounded-2xl p-7 text-center cursor-pointer transition bg-slate-50/50 hover:bg-blue-50/20 group"
            >
              <div className="w-12 h-12 bg-white rounded-full shadow-sm border border-slate-200 flex items-center justify-center mx-auto mb-2.5 group-hover:scale-105 transition">
                <UploadCloud className="w-6 h-6 text-[#071F49]" />
              </div>
              <h4 className="text-xs font-bold text-slate-800">
                Click to Upload Bill Photos or PDF Invoices
              </h4>
              <p className="text-[11px] text-slate-500 mt-1">
                Supports Images (JPG, PNG, WebP) & Multi-page PDF Invoices • Up to 10 files
              </p>
              <p className="text-[10.5px] text-blue-700 font-medium mt-1">
                AI extracts Publisher, Series, Books, MRP, Discount % and Net Rates automatically.
              </p>
            </div>

            {/* Uploaded Documents List */}
            {uploadedPages.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Uploaded Documents ({uploadedPages.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs text-blue-700 hover:text-blue-900 font-bold cursor-pointer"
                  >
                    + Add Another File / Page
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {uploadedPages.map((page, idx) => (
                    <div
                      key={page.id}
                      className="relative group rounded-xl border border-slate-200 overflow-hidden bg-white shadow-xs"
                    >
                      <div className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 bg-black/70 text-white text-[10px] font-bold rounded">
                        #{idx + 1}
                      </div>

                      {page.isPdf ? (
                        <div className="h-28 bg-gradient-to-br from-rose-50 to-rose-100/60 p-3 flex flex-col justify-between">
                          <div className="flex items-start gap-2">
                            <div className="p-1.5 bg-rose-600 text-white rounded-lg">
                              <FileText className="w-5 h-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <span className="text-[9.5px] font-bold uppercase tracking-wider text-rose-700 bg-rose-100 px-1 py-0.2 rounded">
                                PDF Invoice
                              </span>
                              <p className="text-[11px] font-semibold text-slate-800 truncate mt-0.5" title={page.file.name}>
                                {page.file.name}
                              </p>
                              <span className="text-[10px] text-slate-500">{page.fileSizeText}</span>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="h-28 bg-slate-100 flex items-center justify-center overflow-hidden">
                          <img
                            src={page.previewUrl}
                            alt={`Bill Page ${idx + 1}`}
                            className="w-full h-full object-cover group-hover:scale-105 transition"
                          />
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemovePage(page.id);
                        }}
                        className="absolute top-1.5 right-1.5 p-1 bg-rose-600/90 hover:bg-rose-700 text-white rounded-md transition cursor-pointer z-10"
                        title="Remove page"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      <div className="p-1.5 text-[10.5px] font-medium text-slate-600 truncate bg-slate-50 border-t border-slate-100">
                        {page.file.name}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Scanning Progress Banner */}
            {isScanning && (
              <div className="p-4 bg-gradient-to-r from-blue-50/90 to-amber-50/70 border border-blue-200/80 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-amber-500 animate-spin" />
                    <span className="text-xs font-bold text-slate-800">
                      AI Scanning in Progress...
                    </span>
                  </div>
                  <span className="text-[11px] font-mono font-bold text-slate-600 bg-white/90 px-2.5 py-0.5 rounded-full border border-slate-200 shadow-xs">
                    ⏱️ {elapsedSeconds}s
                  </span>
                </div>
                <div className="text-xs text-blue-900 font-medium pl-6">
                  {progressStatus}
                </div>
                <div className="text-[11px] text-slate-500 pl-6 flex items-center gap-1.5">
                  <span>💡</span>
                  <span>
                    Complex publisher bills with multiple book titles, MRP & discounts take ~15–25 seconds to read accurately. Please wait...
                  </span>
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={onClose}
                disabled={isScanning}
              >
                Cancel
              </Button>
              <Button
                variant="gold"
                size="sm"
                type="button"
                onClick={handleStartScan}
                disabled={uploadedPages.length === 0 || isScanning}
                isLoading={isScanning}
                leftIcon={<Sparkles className="w-4 h-4 text-[#071F49]" />}
              >
                Start AI Scan ({uploadedPages.length} Documents)
              </Button>
            </div>
          </div>
        )}

        {/* STEP 2: REVIEW & CONFIRM HIERARCHY */}
        {step === 'review' && (
          <div className="space-y-3.5">
            {/* Datalist for fast Series auto-suggest */}
            <datalist id="series-options">
              {availableSeriesForPublisher.map((s) => (
                <option key={s.id} value={s.name} />
              ))}
            </datalist>

            {/* Header Extracted Metadata: Publisher, Supplier, Invoice #, Date, Payment & Paid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-xl">
              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <Building2 className="w-3 h-3 text-[#071F49]" />
                  <span>Publisher (پبلشر)</span>
                </label>
                <select
                  value={selectedPublisherId}
                  onChange={(e) => handlePublisherChange(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 text-slate-800 font-semibold focus:outline-none focus:border-[#071F49]"
                >
                  <option value="">-- Select Publisher --</option>
                  {publishersList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {extractedData?.publisherName && (
                  <span className="text-[10px] text-blue-700 block mt-0.5 font-medium truncate">
                    Detected: {extractedData.publisherName}
                  </span>
                )}
              </div>

              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <Building2 className="w-3 h-3 text-[#071F49]" />
                  <span>Supplier (کھاتہ)</span>
                </label>
                <select
                  value={selectedSupplierId}
                  onChange={(e) => setSelectedSupplierId(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 text-slate-800 font-semibold focus:outline-none focus:border-[#071F49]"
                >
                  <option value="">-- Select Supplier --</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.companyName}
                    </option>
                  ))}
                </select>
                {extractedData?.supplierName && (
                  <span className="text-[10px] text-slate-400 block mt-0.5 truncate">
                    Vendor: {extractedData.supplierName}
                  </span>
                )}
              </div>

              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <Hash className="w-3 h-3 text-[#071F49]" />
                  <span>Invoice # (بل نمبر)</span>
                </label>
                <input
                  type="text"
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 font-mono text-slate-800 font-bold focus:outline-none focus:border-[#071F49]"
                  placeholder="e.g. 13961"
                />
              </div>

              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-[#071F49]" />
                  <span>Invoice Date (تاریخ)</span>
                </label>
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 text-slate-800 focus:outline-none focus:border-[#071F49]"
                />
              </div>

              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <CreditCard className="w-3 h-3 text-[#071F49]" />
                  <span>Payment (ادائیگی)</span>
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as any)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 text-slate-800 font-semibold focus:outline-none focus:border-[#071F49]"
                >
                  <option value="credit">Credit (ادھار کھاتہ)</option>
                  <option value="cash">Cash (نقد)</option>
                  <option value="bank_transfer">Bank Transfer (بینک)</option>
                </select>
              </div>

              <div>
                <label className="text-[10.5px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5 flex items-center gap-1">
                  <DollarSign className="w-3 h-3 text-[#071F49]" />
                  <span>Paid Now (ادا شدہ)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  value={paidAmount}
                  onChange={(e) =>
                    setPaidAmount(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)))
                  }
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-1.5 font-mono text-slate-800 font-bold focus:outline-none focus:border-[#071F49]"
                  placeholder="0"
                />
              </div>
            </div>

            {/* Stats Bar */}
            <div className="flex items-center justify-between flex-wrap gap-2 px-3 py-2 bg-blue-50/60 border border-blue-100 rounded-xl text-xs">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-bold text-slate-800">
                  {selectedItems.length} of {items.length} Titles Selected
                </span>
                <span className="text-slate-500">
                  ({totalQuantity} total units)
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{matchedCount} Matched</span>
                </span>
                {newProductCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                    <Plus className="w-3 h-3" />
                    <span>{newProductCount} New Books to Register</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <div>
                  <span className="text-slate-500 font-medium">Grand Total: </span>
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    {formatCurrency(calculatedGrandTotal)}
                  </span>
                </div>
                {paymentMethod === 'credit' && (
                  <div className="text-[11px] bg-amber-100/70 border border-amber-300 text-amber-900 px-2 py-0.5 rounded font-medium">
                    Khata Debt: <span className="font-bold font-mono">{formatCurrency(Math.max(0, calculatedGrandTotal - (Number(paidAmount) || 0)))}</span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleAddNewItemRow}
                  className="text-xs text-blue-700 hover:text-blue-900 font-bold flex items-center gap-0.5 cursor-pointer bg-white px-2 py-1 rounded-md border border-blue-200"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Row</span>
                </button>
              </div>
            </div>

            {/* Extracted Items Table with Exact Hierarchy: Publisher > Series > Book > Class > MRP > Disc% > Net */}
            <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[400px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#071F49] text-white uppercase text-[10px] tracking-wider sticky top-0 z-10">
                  <tr>
                    <th className="p-2 w-8 text-center">
                      <input
                        type="checkbox"
                        checked={items.length > 0 && items.every((i) => i.selected)}
                        onChange={(e) => handleToggleSelectAll(e.target.checked)}
                        className="rounded text-[#F5B51B]"
                      />
                    </th>
                    <th className="p-2 w-8 text-center">#</th>
                    <th className="p-2 w-32">Series (سیریز)</th>
                    <th className="p-2 min-w-[170px]">Book Title (کتاب کا نام)</th>
                    <th className="p-2 w-24">Class (کلاس)</th>
                    <th className="p-2 w-20">Code/ISBN</th>
                    <th className="p-2 w-14 text-center">Qty</th>
                    <th className="p-2 w-18 text-right">MRP (Rs)</th>
                    <th className="p-2 w-14 text-center">Disc%</th>
                    <th className="p-2 w-20 text-right">Net Rate</th>
                    <th className="p-2 w-22 text-right">Total</th>
                    <th className="p-2 w-8 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((item, idx) => (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-50/80 transition ${
                        !item.selected ? 'opacity-40 bg-slate-50/40' : ''
                      }`}
                    >
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={() => handleToggleItem(item.id)}
                          className="rounded text-[#F5B51B]"
                        />
                      </td>

                      <td className="p-2 text-center font-mono text-slate-400 text-[11px]">
                        {idx + 1}
                      </td>

                      {/* Series Selector with Datalist */}
                      <td className="p-2">
                        <input
                          type="text"
                          list="series-options"
                          value={item.series || ''}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'series', e.target.value)
                          }
                          placeholder="Select/Type Series"
                          className="w-full text-xs font-medium text-slate-700 bg-blue-50/50 hover:bg-white border border-slate-200 rounded px-1.5 py-1 focus:outline-none focus:border-[#071F49]"
                        />
                      </td>

                      {/* Book Title */}
                      <td className="p-2">
                        <input
                          type="text"
                          value={item.title}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'title', e.target.value)
                          }
                          className="w-full text-xs font-semibold text-slate-800 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-[#071F49] focus:outline-none"
                        />
                        <div className="flex items-center gap-1.5 flex-wrap mt-1">
                          {item.matchedProductId ? (
                            (() => {
                              const matched = catalogProducts.find((p) => p.id === item.matchedProductId);
                              const curStock = Number(matched?.currentStock || 0);
                              const addQty = Number(item.quantity) || 0;
                              return (
                                <>
                                  <span className="inline-flex items-center gap-1 text-[10px] bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded font-medium">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span className="truncate max-w-[130px]" title={matched?.title || item.matchedProductName}>
                                      {matched?.title || item.matchedProductName}
                                    </span>
                                    <span className="ml-0.5 font-bold font-mono text-emerald-900 bg-emerald-100/90 px-1 rounded">
                                      اسٹاک: {curStock} ➔ {curStock + addQty}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setLinkingItemId(item.id);
                                      setProductSearchTerm('');
                                    }}
                                    className="text-[10px] text-blue-700 hover:text-blue-900 underline font-semibold cursor-pointer"
                                  >
                                    تبدیل کریں
                                  </button>
                                </>
                              );
                            })()
                          ) : (
                            <>
                              <span className="inline-flex items-center gap-1 text-[10px] bg-purple-50 text-purple-800 border border-purple-200 px-1.5 py-0.5 rounded font-medium">
                                <Plus className="w-3 h-3 text-purple-600 shrink-0" />
                                <span>نئی کتاب (+ New Book)</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setLinkingItemId(item.id);
                                  setProductSearchTerm('');
                                }}
                                className="text-[10px] text-blue-700 hover:text-blue-900 underline font-semibold cursor-pointer ml-1"
                              >
                                موجودہ کتاب سے جوڑیں (Link)
                              </button>
                            </>
                          )}
                        </div>
                      </td>

                      {/* Class Dropdown */}
                      <td className="p-2">
                        <select
                          value={item.targetClass || ''}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'targetClass', e.target.value)
                          }
                          className="w-full text-[11px] bg-slate-50 border border-slate-200 rounded px-1 py-1 text-slate-700 focus:outline-none focus:border-[#071F49]"
                        >
                          <option value="">-- Class --</option>
                          {STANDARD_CLASSES.map((cls) => (
                            <option key={cls} value={cls}>
                              {cls}
                            </option>
                          ))}
                        </select>
                      </td>

                      {/* Code / ISBN */}
                      <td className="p-2">
                        <input
                          type="text"
                          value={item.codeOrIsbn || ''}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'codeOrIsbn', e.target.value)
                          }
                          placeholder="Code"
                          className="w-full font-mono text-[11px] text-slate-600 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-[#071F49] focus:outline-none"
                        />
                      </td>

                      {/* Quantity */}
                      <td className="p-2 text-center">
                        <input
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'quantity', e.target.value)
                          }
                          className="w-14 text-center font-mono font-bold text-xs bg-slate-50 border border-slate-200 rounded p-1 focus:outline-none focus:border-[#071F49]"
                        />
                      </td>

                      {/* MRP */}
                      <td className="p-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={item.mrp}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'mrp', e.target.value)
                          }
                          className="w-18 text-right font-mono font-bold text-xs bg-slate-50 border border-slate-200 rounded p-1 focus:outline-none focus:border-[#071F49]"
                        />
                      </td>

                      {/* Publisher Discount % */}
                      <td className="p-2 text-center">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          max="100"
                          value={item.discountPercent}
                          onChange={(e) =>
                            handleUpdateItemField(item.id, 'discountPercent', e.target.value)
                          }
                          className="w-14 text-center font-mono text-xs bg-amber-50/70 border border-amber-200 rounded p-1 text-amber-900 font-bold focus:outline-none focus:border-[#071F49]"
                        />
                      </td>

                      {/* Net Cost Rate */}
                      <td className="p-2 text-right font-mono font-bold text-xs text-blue-900">
                        {formatCurrency(item.unitCost)}
                      </td>

                      {/* Total */}
                      <td className="p-2 text-right font-mono font-bold text-xs text-slate-900">
                        {formatCurrency(item.totalCost)}
                      </td>

                      {/* Delete */}
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteItem(item.id)}
                          className="p-1 text-slate-300 hover:text-rose-600 rounded transition cursor-pointer"
                          title="Remove row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Bottom Actions */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-200 flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={handleResetModal}
                disabled={isApplying}
                leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
              >
                Scan Another Document
              </Button>

              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={onClose}
                  disabled={isApplying}
                >
                  Cancel
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={handleApplyToPurchase}
                  disabled={selectedItems.length === 0 || isApplying}
                  title="Open in manual purchase form for further line item adjustments"
                >
                  Edit in Manual Form
                </Button>
                <Button
                  variant="gold"
                  size="sm"
                  type="button"
                  onClick={handleSavePurchaseDirectly}
                  disabled={selectedItems.length === 0 || isApplying}
                  isLoading={isApplying}
                  leftIcon={<Check className="w-4 h-4 text-[#071F49]" />}
                >
                  Save & Add to Purchase Intake ({selectedItems.length} Titles)
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Product Linking Modal to Link Invoice Row to Existing Catalog Book */}
      {linkingItemId && (
        <Modal
          isOpen={Boolean(linkingItemId)}
          onClose={() => {
            setLinkingItemId(null);
            setProductSearchTerm('');
          }}
          title="Link Invoice Item to Existing Catalog Book (موجودہ کتاب سے جوڑیں)"
          size="lg"
        >
          <div className="space-y-3">
            <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
              <p className="font-semibold">
                Select the matching book from your inventory to update its stock and purchase history:
              </p>
              {(() => {
                const targetRow = items.find((i) => i.id === linkingItemId);
                return (
                  <p className="mt-1 text-slate-600 font-mono">
                    Scanned Line: <strong>{targetRow?.series ? `${targetRow.series} - ` : ''}{targetRow?.title}</strong> ({targetRow?.targetClass || 'No Class'}) — Qty: {targetRow?.quantity}
                  </p>
                );
              })()}
            </div>

            {/* Search Input & Action */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  autoFocus
                  value={productSearchTerm}
                  onChange={(e) => setProductSearchTerm(e.target.value)}
                  placeholder="Search book title, series, or class (e.g. Maths, Kingdom, Class 2)..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => handleUnlinkProductFromItem(linkingItemId)}
                className="text-purple-700 border-purple-200 hover:bg-purple-50 text-xs shrink-0"
              >
                + Keep as New Book
              </Button>
            </div>

            {/* Products List */}
            <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[350px] overflow-y-auto divide-y divide-slate-100">
              {(() => {
                const availableForLinking = (catalogProducts.length > 0 ? catalogProducts : products).filter((p) => {
                  if (selectedPublisherId && p.publisherId && p.publisherId !== selectedPublisherId) {
                    return false;
                  }
                  if (!productSearchTerm.trim()) return true;
                  const term = productSearchTerm.trim().toLowerCase();
                  return (
                    p.title.toLowerCase().includes(term) ||
                    (p.seriesName && p.seriesName.toLowerCase().includes(term)) ||
                    (p.targetClass && p.targetClass.toLowerCase().includes(term)) ||
                    (p.sku && p.sku.toLowerCase().includes(term))
                  );
                });

                if (availableForLinking.length === 0) {
                  return (
                    <div className="p-8 text-center text-slate-400 text-xs">
                      No matching books found under this publisher. You can keep it as a New Book or change search term.
                    </div>
                  );
                }

                return availableForLinking.map((prod) => (
                  <div
                    key={prod.id}
                    onClick={() => handleLinkProductToItem(linkingItemId, prod)}
                    className="p-2.5 hover:bg-amber-50/60 cursor-pointer flex items-center justify-between transition gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-xs text-slate-900 flex items-center gap-1.5 flex-wrap">
                        <span>{prod.title}</span>
                        {prod.targetClass && (
                          <span className="text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.2 rounded font-medium">
                            {prod.targetClass}
                          </span>
                        )}
                        {prod.seriesName && (
                          <span className="text-[10px] bg-blue-50 text-blue-800 px-1.5 py-0.2 rounded font-medium">
                            {prod.seriesName}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 flex items-center gap-3 mt-0.5 font-mono">
                        <span>SKU: {prod.sku}</span>
                        <span>Rate: {formatCurrency(prod.retailPrice || prod.mrp || prod.costPrice)}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-mono block">
                        اسٹاک: {prod.currentStock || 0}
                      </span>
                      <span className="text-[10px] text-blue-600 block mt-0.5 font-medium">
                        Click to Link
                      </span>
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
};
