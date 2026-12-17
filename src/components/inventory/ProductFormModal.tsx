import React, { useState, useEffect } from 'react';
import { Sparkles, Building2, Layers, Plus, FileSpreadsheet, ScanBarcode, Camera, CheckCircle2, Trash2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Input } from '../common/Input';
import { Select } from '../common/Select';
import { Button } from '../common/Button';
import { BarcodeScannerModal } from '../common/BarcodeScannerModal';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { playScannerBeep } from '../../utils/soundEffects';
import type {
  ProductDocument,
  ItemClassification,
  CategoryDocument,
  PublisherDocument,
  SeriesDocument,
} from '../../types/database';
import {
  type CreateProductInput,
  generateSuggestedSku,
  checkProductDuplicate,
} from '../../services/productService';
import { getActivePublishers, createPublisher } from '../../services/publisherService';
import { getActiveSeriesByPublisher, createSeries } from '../../services/seriesService';
import { STANDARD_CLASSES } from '../../services/syllabusService';

export interface ProductFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (input: CreateProductInput) => Promise<void>;
  onDelete?: (product: ProductDocument) => Promise<void>;
  initialData?: ProductDocument | null;
  categories: CategoryDocument[];
  isLoading?: boolean;
  initialBarcode?: string;
}

export const ProductFormModal: React.FC<ProductFormModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  onDelete,
  initialData,
  categories,
  isLoading = false,
  initialBarcode,
}) => {
  const [title, setTitle] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [qrCode, setQrCode] = useState('');
  const [barcodeFeedback, setBarcodeFeedback] = useState<string | null>(null);
  const [isBarcodeModalOpen, setIsBarcodeModalOpen] = useState(false);
  const [classification, setClassification] = useState<ItemClassification>('book');
  const [categoryId, setCategoryId] = useState('');

  // Hierarchical Publisher & Series states
  const [publishersList, setPublishersList] = useState<PublisherDocument[]>([]);
  const [selectedPublisherId, setSelectedPublisherId] = useState('');
  const [publisherName, setPublisherName] = useState('');

  const [seriesList, setSeriesList] = useState<SeriesDocument[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState('');
  const [seriesName, setSeriesName] = useState('');
  const [targetClass, setTargetClass] = useState('');

  // Notebook & Register Direct Specification states (Size, Sheets, Grammage)
  const [notebookSize, setNotebookSize] = useState('');
  const [notebookSheets, setNotebookSheets] = useState('');
  const [notebookGrammage, setNotebookGrammage] = useState('');

  // Quick inline add states
  const [isQuickAddingPub, setIsQuickAddingPub] = useState(false);
  const [quickPubName, setQuickPubName] = useState('');
  const [isQuickAddingSeries, setIsQuickAddingSeries] = useState(false);
  const [quickSeriesName, setQuickSeriesName] = useState('');

  const [authorOrPublisher, setAuthorOrPublisher] = useState('');
  const [edition, setEdition] = useState('');
  const [retailPrice, setRetailPrice] = useState<number | ''>(0); // Original Price / MRP
  const [publisherDiscountPercent, setPublisherDiscountPercent] = useState<number | ''>(0); // Publisher Discount %
  const [costPrice, setCostPrice] = useState<number | ''>(0); // Actual Purchase Cost
  const [wholesalePrice, setWholesalePrice] = useState<number | ''>(0); // Wholesale Price
  const [marketShopPrice, setMarketShopPrice] = useState<number | ''>(0); // Market Shop Price
  const [currentStock, setCurrentStock] = useState<number | ''>(0);
  const [lowStockThreshold, setLowStockThreshold] = useState<number | ''>(5);
  const [unit, setUnit] = useState('piece');
  const [shelfLocation, setShelfLocation] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [skuError, setSkuError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Load Active Publishers when modal opens
  useEffect(() => {
    if (isOpen) {
      getActivePublishers()
        .then((pubs) => {
          setPublishersList(pubs);
        })
        .catch((err) => console.warn('Could not load publishers:', err));
    }
  }, [isOpen]);

  // Sync initialData
  useEffect(() => {
    if (initialData) {
      setTitle(initialData.title);
      setSku(initialData.sku);
      setBarcode(initialData.barcode || '');
      setQrCode(initialData.qrCode || '');
      setClassification(initialData.classification || 'book');

      const matchedCat = categories.find(
        (c) =>
          c.id === initialData.categoryId ||
          c.name.toLowerCase() === initialData.categoryName?.toLowerCase()
      );
      if (matchedCat) {
        setCategoryId(matchedCat.id);
      } else {
        const othersCat = categories.find((c) => c.name.toLowerCase() === 'others');
        setCategoryId(othersCat ? othersCat.id : categories[0]?.id || 'cat_primary');
      }

      // Publisher & Series initialization
      const pubId = initialData.publisherId || '';
      const pubName = initialData.publisherName || '';
      setSelectedPublisherId(pubId);
      setPublisherName(pubName);

      const serId = initialData.seriesId || '';
      const serName = initialData.seriesName || '';
      setSelectedSeriesId(serId);
      setSeriesName(serName);

      // Load series for this publisher if present
      if (pubId) {
        getActiveSeriesByPublisher(pubId)
          .then((series) => {
            setSeriesList(series);
          })
          .catch((err) => console.warn('Could not load series for publisher:', err));
      } else {
        setSeriesList([]);
      }

      setAuthorOrPublisher(initialData.authorOrPublisher || '');
      setEdition(initialData.edition || '');
      setTargetClass(initialData.targetClass || initialData.className || '');
      setNotebookSize(initialData.notebookSize || '');
      setNotebookSheets(initialData.notebookSheets || '');
      setNotebookGrammage(initialData.notebookGrammage || '');
      const initialMrp = initialData.retailPrice ?? (initialData.originalPrice || 0);
      const initialPubDisc =
        typeof initialData.publisherDiscountPercent === 'number'
          ? initialData.publisherDiscountPercent
          : initialMrp > 0
          ? Math.max(0, Math.round(((initialMrp - initialData.costPrice) / initialMrp) * 1000) / 10)
          : 0;
      setRetailPrice(initialMrp);
      setPublisherDiscountPercent(initialPubDisc);
      setCostPrice(initialData.costPrice);
      setWholesalePrice(initialData.wholesalePrice || initialMrp);
      setMarketShopPrice(initialData.marketShopPrice || initialData.wholesalePrice || initialMrp);
      setCurrentStock(initialData.currentStock);
      setLowStockThreshold(initialData.lowStockThreshold);
      setUnit(initialData.unit || 'piece');
      setShelfLocation(initialData.shelfLocation || '');
      setIsActive(initialData.isActive);
    } else {
      // Default new product values
      setTitle('');
      setSku('');
      setBarcode(initialBarcode ? initialBarcode.trim() : '');
      setQrCode('');
      setClassification('book');
      setCategoryId(categories.length > 0 ? categories[0].id : 'cat_primary');
      setSelectedPublisherId('');
      setPublisherName('');
      setSeriesList([]);
      setSelectedSeriesId('');
      setSeriesName('');
      setAuthorOrPublisher('');
      setEdition('');
      setTargetClass('');
      setNotebookSize('');
      setNotebookSheets('');
      setNotebookGrammage('');
      setRetailPrice(0);
      setPublisherDiscountPercent(0);
      setCostPrice(0);
      setWholesalePrice(0);
      setMarketShopPrice(0);
      setCurrentStock(0);
      setLowStockThreshold(5);
      setUnit('piece');
      setShelfLocation('');
      setIsActive(true);
    }
    setSkuError(null);
    setFormError(null);
    setIsQuickAddingPub(false);
    setIsQuickAddingSeries(false);
  }, [initialData, categories, isOpen, initialBarcode]);

  // Hardware USB/Bluetooth Barcode Scanner Gun listener for Product Form Modal
  useBarcodeScanner({
    onScan: (scannedCode) => {
      const clean = scannedCode.trim();
      if (!clean) return;
      setBarcode(clean);
      playScannerBeep();
      setBarcodeFeedback(`✓ Barcode Scanned with Gun: ${clean}`);
      setTimeout(() => setBarcodeFeedback(null), 4000);
    },
    enabled: isOpen && !isBarcodeModalOpen && !isLoading,
  });

  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter') {
      const target = e.target as HTMLElement;
      // Prevent Enter in input fields from prematurely submitting the incomplete form
      if (target && target.tagName === 'INPUT' && target.getAttribute('type') !== 'submit') {
        e.preventDefault();
      }
    }
  };

  // Cascading Dropdown Handler: Publisher Change
  const handlePublisherChange = async (pubId: string) => {
    setSelectedPublisherId(pubId);

    // Strictly clear selected series immediately
    setSelectedSeriesId('');
    setSeriesName('');

    if (pubId) {
      const pub = publishersList.find((p) => p.id === pubId);
      setPublisherName(pub ? pub.name : '');

      try {
        const series = await getActiveSeriesByPublisher(pubId);
        setSeriesList(series);
      } catch (err) {
        console.error('Failed to load series for publisher:', err);
        setSeriesList([]);
      }
    } else {
      setPublisherName('');
      setSeriesList([]);
    }
  };

  const handleSeriesChange = (serId: string) => {
    setSelectedSeriesId(serId);
    if (serId) {
      const ser = seriesList.find((s) => s.id === serId);
      setSeriesName(ser ? ser.name : '');
    } else {
      setSeriesName('');
    }
  };

  // Quick Inline Add Publisher
  const handleQuickAddPublisher = async () => {
    if (!quickPubName.trim()) return;
    try {
      const newPub = await createPublisher({ name: quickPubName.trim() });
      setPublishersList((prev) => [...prev, newPub].sort((a, b) => a.name.localeCompare(b.name)));
      await handlePublisherChange(newPub.id);
      setIsQuickAddingPub(false);
      setQuickPubName('');
    } catch (err: any) {
      setFormError(err?.message || 'Failed to create publisher.');
    }
  };

  // Quick Inline Add Series
  const handleQuickAddSeries = async () => {
    if (!selectedPublisherId || !quickSeriesName.trim()) return;
    try {
      const newSer = await createSeries({
        name: quickSeriesName.trim(),
        publisherId: selectedPublisherId,
      });
      setSeriesList((prev) => [...prev, newSer].sort((a, b) => a.name.localeCompare(b.name)));
      handleSeriesChange(newSer.id);
      setIsQuickAddingSeries(false);
      setQuickSeriesName('');
    } catch (err: any) {
      setFormError(err?.message || 'Failed to create series.');
    }
  };

  // Recalculate Actual Purchase Cost when MRP or Publisher Discount % changes
  const handleMrpChange = (val: number | '') => {
    setRetailPrice(val);
    const m = typeof val === 'number' ? val : 0;
    const d = typeof publisherDiscountPercent === 'number' ? publisherDiscountPercent : 0;
    setCostPrice(Math.round(m * (1 - d / 100) * 100) / 100);
    setWholesalePrice(m);
  };

  const handlePublisherDiscountChange = (newDisc: number | '') => {
    setPublisherDiscountPercent(newDisc);
    const m = typeof retailPrice === 'number' ? retailPrice : 0;
    const d = typeof newDisc === 'number' ? newDisc : 0;
    setCostPrice(Math.round(m * (1 - d / 100) * 100) / 100);
  };

  const handleAutoSku = () => {
    if (!title.trim()) {
      setSkuError('Enter title before auto-generating SKU.');
      return;
    }
    const suggested = generateSuggestedSku(classification, title);
    setSku(suggested);
    setSkuError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError('Product title is required.');
      return;
    }

    if (!sku.trim()) {
      setSkuError('Unique Product SKU code is required.');
      return;
    }

    // Comprehensive duplicate prevention: Check SKU, Barcode, and QR Code
    const dupCheck = await checkProductDuplicate(
      {
        sku: sku.trim().toUpperCase(),
        barcode: barcode.trim() || undefined,
        qrCode: qrCode.trim() || undefined,
      },
      initialData?.id
    );

    if (dupCheck.isDuplicate && dupCheck.existingProduct) {
      const warning =
        dupCheck.warningMessage ||
        `This item already exists. A product with this ${dupCheck.matchedField} ("${dupCheck.matchedValue}") is already registered as "${dupCheck.existingProduct.title}" (SKU: ${dupCheck.existingProduct.sku}).`;
      setFormError(warning);
      if (dupCheck.matchedField === 'SKU Code') {
        setSkuError(`SKU "${sku}" is already assigned to "${dupCheck.existingProduct.title}".`);
      }
      return;
    }

    const isNotebookOrRegister =
      classification === 'notebook' || classification === 'register';
    const resolvedCatObj = isNotebookOrRegister
      ? (categories.find((c) => c.id === (initialData?.categoryId || categoryId)) ||
         categories.find((c) => c.name.toLowerCase().includes(classification)) ||
         categories.find((c) => c.name.toLowerCase().includes('notebook')) ||
         categories[0])
      : categories.find((c) => c.id === categoryId);
    const resolvedCategoryId = resolvedCatObj?.id || categoryId || 'cat_general';

    // Cross-publisher series validation gate
    if (selectedSeriesId) {
      if (!selectedPublisherId) {
        setFormError('A series cannot be assigned without selecting a publisher.');
        return;
      }
      const matchedSeries = seriesList.find((s) => s.id === selectedSeriesId);
      if (!matchedSeries || matchedSeries.publisherId !== selectedPublisherId) {
        setFormError('Selected series does not belong to the selected publisher.');
        return;
      }
    }

    const isBook = classification === 'book';
    const numMrp = Number(retailPrice) || 0;
    const numPubDisc =
      typeof publisherDiscountPercent === 'number'
        ? Math.max(0, Math.min(100, publisherDiscountPercent))
        : 0;

    // Validation: Books require MRP; Stationery requires Purchase Cost
    if (isBook && numMrp <= 0) {
      setFormError('Book MRP / Original Price is required.');
      return;
    }
    if (!isBook && (costPrice === '' || Number(costPrice) <= 0)) {
      setFormError('Purchase Cost / Cost Price is required for notebook and stationery items.');
      return;
    }

    // For books: Cost is calculated from MRP * (1 - Pub Disc % / 100)
    // For non-books: Cost is directly entered Purchase Price
    const numActualCost = isBook
      ? Math.round(numMrp * (1 - numPubDisc / 100) * 100) / 100
      : Number(costPrice) || 0;

    // Selling price is optional at creation for non-books (open at POS)
    const finalRetail = isBook ? numMrp : (retailPrice !== '' && Number(retailPrice) > 0 ? Number(retailPrice) : 0);
    const finalWholesale = wholesalePrice !== '' && Number(wholesalePrice) > 0 ? Number(wholesalePrice) : finalRetail;
    const finalMarketShop = marketShopPrice !== '' && Number(marketShopPrice) > 0 ? Number(marketShopPrice) : finalWholesale;
    const finalPubDisc = isBook ? numPubDisc : 0;

    const payload: CreateProductInput = {
      title: title.trim(),
      sku: sku.trim().toUpperCase(),
      barcode: barcode.trim() || undefined,
      qrCode: qrCode.trim() || undefined,
      classification,
      categoryId: resolvedCategoryId,
      categoryName: resolvedCatObj ? resolvedCatObj.name : (initialData?.categoryName || ''),
      publisherId: selectedPublisherId || undefined,
      publisherName: publisherName.trim() || undefined,
      seriesId: selectedSeriesId || undefined,
      seriesName: seriesName.trim() || undefined,
      notebookSize: isNotebookOrRegister ? (notebookSize.trim() || undefined) : undefined,
      notebookSheets: isNotebookOrRegister ? (notebookSheets.trim() || undefined) : undefined,
      notebookGrammage: isNotebookOrRegister ? (notebookGrammage.trim() || undefined) : undefined,
      authorOrPublisher: authorOrPublisher.trim() || publisherName.trim() || '',
      edition: edition.trim(),
      targetClass: targetClass.trim() || undefined,
      className: targetClass.trim() || undefined,
      costPrice: numActualCost,
      retailPrice: finalRetail,
      originalPrice: finalRetail,
      mrp: finalRetail,
      publisherDiscountPercent: finalPubDisc,
      wholesalePrice: finalWholesale,
      marketShopPrice: finalMarketShop,
      currentStock: Number(currentStock) || 0,
      lowStockThreshold: Number(lowStockThreshold) || 5,
      unit,
      shelfLocation: shelfLocation.trim(),
      isActive,
    };

    try {
      await onSubmit(payload);
      onClose();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to save product.');
    }
  };

  const isNotebookOrRegister =
    classification === 'notebook' || classification === 'register';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={initialData ? 'Edit Product / Book' : 'Add New Book or Stationery Item'}
      description="Record product specifications, publisher, series, purchase cost, and inventory thresholds."
      size="xl"
      footer={
        <div className="flex items-center justify-between gap-3 w-full">
          <div>
            {initialData && onDelete && (
              <Button
                variant="danger"
                type="button"
                onClick={() => {
                  if (
                    window.confirm(
                      `Are you sure you want to permanently delete "${initialData.title}" (${initialData.sku})? This cannot be undone.`
                    )
                  ) {
                    onDelete(initialData);
                  }
                }}
                disabled={isLoading}
                leftIcon={<Trash2 className="w-4 h-4" />}
              >
                Delete Product
              </Button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button variant="outline" type="button" onClick={onClose} disabled={isLoading}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="product-form"
              isLoading={isLoading}
              disabled={isLoading}
            >
              {initialData ? 'Save Changes' : 'Create Product'}
            </Button>
          </div>
        </div>
      }
    >
      <form id="product-form" onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="space-y-4">
        {formError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 text-xs">
            {formError}
          </div>
        )}

        {/* Classification & Category (Category hidden for Notebook/Register) */}
        <div className={`grid grid-cols-1 ${isNotebookOrRegister ? '' : 'sm:grid-cols-2'} gap-4`}>
          <Select
            label="Item Classification"
            value={classification}
            onChange={(e) => setClassification(e.target.value as ItemClassification)}
            options={[
              { value: 'book', label: 'Book (Educational / General)' },
              { value: 'notebook', label: 'Notebook' },
              { value: 'register', label: 'Register' },
              { value: 'stationery', label: 'Stationery Item' },
              { value: 'general', label: 'General / Office Item' },
            ]}
            required
          />

          {!isNotebookOrRegister && (
            <Select
              label="Category"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              options={categories.map((c) => ({
                value: c.id,
                label: c.name,
              }))}
              required
            />
          )}
        </div>

        {/* Title */}
        <Input
          label={
            isNotebookOrRegister
              ? 'Notebook / Register Title (Product Name)'
              : 'Book Title / Product Name'
          }
          placeholder={
            isNotebookOrRegister
              ? 'e.g. Deer Soft Cover Register / Urdu Notebook 120 Pages'
              : 'e.g. English Progressive Class 9 / Oxford Urdu'
          }
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />

        {/* SKU, Barcode & QR Code Unique Identifiers */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {/* SKU with Auto-generate */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                SKU <span className="text-rose-500">*</span>
              </label>
              <button
                type="button"
                onClick={handleAutoSku}
                className="text-xs text-[#071F49] hover:underline flex items-center gap-1 font-semibold cursor-pointer"
              >
                <Sparkles className="w-3 h-3 text-[#071F49]" />
                Auto
              </button>
            </div>
            <Input
              placeholder={isNotebookOrRegister ? 'e.g. NB-A4-100' : 'e.g. BK-ENG-1042'}
              value={sku}
              onChange={(e) => {
                setSku(e.target.value.toUpperCase());
                setSkuError(null);
              }}
              error={skuError || undefined}
              required
            />
          </div>

          {/* Barcode (EAN / UPC / ISBN) with Scan Button */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Barcode / ISBN
              </label>
              <button
                type="button"
                onClick={() => setIsBarcodeModalOpen(true)}
                className="text-[11px] text-[#071F49] flex items-center gap-1 font-bold cursor-pointer bg-amber-100 hover:bg-amber-200 text-amber-900 px-2 py-0.5 rounded border border-amber-300 transition"
                title="Scan barcode from book with mobile camera or scanner"
              >
                <ScanBarcode className="w-3.5 h-3.5 text-amber-800" />
                Scan
              </button>
            </div>
            <div className="relative">
              <Input
                id="product-barcode-input"
                data-barcode-field="true"
                placeholder="Barcode (e.g. 9789691234567)"
                value={barcode}
                onChange={(e) => {
                  setBarcode(e.target.value);
                  if (barcodeFeedback) setBarcodeFeedback(null);
                }}
                helperText={barcodeFeedback ? undefined : "Scan or type"}
              />
              <button
                type="button"
                onClick={() => setIsBarcodeModalOpen(true)}
                className="absolute right-2 top-2 p-1 text-slate-500 hover:text-[#071F49] hover:bg-slate-100 rounded cursor-pointer"
                title="Open Camera Scanner"
              >
                <Camera className="w-4 h-4" />
              </button>
            </div>
            {barcodeFeedback && (
              <p className="mt-1 text-xs text-emerald-700 font-bold flex items-center gap-1.5 animate-pulse">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                {barcodeFeedback}
              </p>
            )}
          </div>

          {/* QR Code (Optional) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                QR Code (Optional)
              </label>
            </div>
            <Input
              id="product-qrcode-input"
              placeholder="QR Code identifier"
              value={qrCode}
              onChange={(e) => setQrCode(e.target.value)}
              helperText="Optional QR identifier"
            />
          </div>
        </div>

        {/* Notebook & Register Direct Specifications (Sheets Count + Publisher & Series) */}
        {isNotebookOrRegister ? (
          <div className="p-3.5 bg-amber-50/50 border border-amber-200/80 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-amber-950 flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-amber-700" />
                Notebook & Register Specifications
              </span>
              <span className="text-[11px] text-amber-800 font-medium">
                Select Publisher, Series &amp; Sheets Count
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Publisher Dropdown */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Publisher
                </label>
                <select
                  value={selectedPublisherId}
                  onChange={(e) => handlePublisherChange(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:ring-1 focus:ring-[#071F49] outline-none"
                >
                  <option value="">-- Select Publisher --</option>
                  {publishersList.map((pub) => (
                    <option key={pub.id} value={pub.id}>
                      {pub.name}
                    </option>
                  ))}
                  {publisherName && !publishersList.some((p) => p.id === selectedPublisherId) && (
                    <option value={selectedPublisherId || 'legacy'}>
                      {publisherName} (Legacy Record)
                    </option>
                  )}
                </select>
              </div>

              {/* Series Dropdown */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Series
                </label>
                <select
                  value={selectedSeriesId}
                  onChange={(e) => handleSeriesChange(e.target.value)}
                  disabled={!selectedPublisherId}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:ring-1 focus:ring-[#071F49] outline-none disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer disabled:cursor-not-allowed"
                >
                  <option value="">
                    {!selectedPublisherId
                      ? '-- Select a publisher first --'
                      : seriesList.length === 0
                      ? '-- No series configured for this publisher --'
                      : '-- Select Series (Optional) --'}
                  </option>
                  {seriesList.map((ser) => (
                    <option key={ser.id} value={ser.id}>
                      {ser.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Direct Writeable Sheet Count */}
              <div>
                <Input
                  label="Sheets Count"
                  placeholder="e.g. 40, 80, 100, 120, 200"
                  value={notebookSheets}
                  onChange={(e) => setNotebookSheets(e.target.value)}
                  list="notebook-sheets-suggestions"
                />
                <datalist id="notebook-sheets-suggestions">
                  <option value="40" />
                  <option value="60" />
                  <option value="80" />
                  <option value="100" />
                  <option value="120" />
                  <option value="160" />
                  <option value="200" />
                  <option value="240" />
                  <option value="300" />
                </datalist>
              </div>
            </div>
          </div>
        ) : (
          /* Book / Other Categories: Cascading Hierarchy: 1. Publisher -> 2. Series -> 3. Class */
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Building2 className="w-4 h-4 text-[#071F49]" />
                Publisher, Series & Class Hierarchy
              </span>
              <span className="text-[11px] text-slate-500">
                Step 1: Publisher $\rightarrow$ Step 2: Series $\rightarrow$ Step 3: Class
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Step 1: Publisher Cascading Selector */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-slate-700">
                    Publisher / Organization
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsQuickAddingPub((prev) => !prev)}
                    className="text-[11px] text-[#071F49] hover:underline font-bold flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3 text-[#F5B51B]" />
                    <span>{isQuickAddingPub ? 'Cancel' : '+ Add Publisher'}</span>
                  </button>
                </div>

                {isQuickAddingPub ? (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={quickPubName}
                      onChange={(e) => setQuickPubName(e.target.value)}
                      placeholder="New Publisher name..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg outline-none"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={handleQuickAddPublisher}
                      className="px-2.5 py-1 bg-[#071F49] text-white text-xs font-bold rounded-lg shadow-xs"
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <select
                    value={selectedPublisherId}
                    onChange={(e) => handlePublisherChange(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:ring-1 focus:ring-[#071F49] outline-none"
                  >
                    <option value="">-- Select Publisher --</option>
                    {publishersList.map((pub) => (
                      <option key={pub.id} value={pub.id}>
                        {pub.name}
                      </option>
                    ))}
                    {publisherName && !publishersList.some((p) => p.id === selectedPublisherId) && (
                      <option value={selectedPublisherId || 'legacy'}>
                        {publisherName} (Legacy Record)
                      </option>
                    )}
                  </select>
                )}
              </div>

              {/* Step 2: Series Cascading Selector */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-slate-700 flex items-center gap-1">
                    <Layers className="w-3.5 h-3.5 text-[#071F49]" />
                    <span>Series</span>
                  </label>
                  {selectedPublisherId && (
                    <button
                      type="button"
                      onClick={() => setIsQuickAddingSeries((prev) => !prev)}
                      className="text-[11px] text-[#071F49] hover:underline font-bold flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3 text-[#F5B51B]" />
                      <span>{isQuickAddingSeries ? 'Cancel' : '+ Add Series'}</span>
                    </button>
                  )}
                </div>

                {isQuickAddingSeries ? (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={quickSeriesName}
                      onChange={(e) => setQuickSeriesName(e.target.value)}
                      placeholder="New Series name (e.g. Progressive)..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg outline-none"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={handleQuickAddSeries}
                      className="px-2.5 py-1 bg-[#071F49] text-white text-xs font-bold rounded-lg shadow-xs"
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <select
                    value={selectedSeriesId}
                    onChange={(e) => handleSeriesChange(e.target.value)}
                    disabled={!selectedPublisherId}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:ring-1 focus:ring-[#071F49] outline-none disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <option value="">
                      {!selectedPublisherId
                        ? '-- Select a publisher first --'
                        : seriesList.length === 0
                        ? '-- No series configured for this publisher --'
                        : '-- Select Series (Optional) --'}
                    </option>
                    {seriesList.map((ser) => (
                      <option key={ser.id} value={ser.id}>
                        {ser.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Step 3: Academic Class Selector */}
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Target Academic Class
                </label>
                <select
                  value={targetClass}
                  onChange={(e) => setTargetClass(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:ring-1 focus:ring-[#071F49] outline-none cursor-pointer"
                >
                  <option value="">-- Select Class (Optional) --</option>
                  {STANDARD_CLASSES.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* Author / Brand & Edition / Ruling (hidden for Notebook & Register) */}
        {!isNotebookOrRegister && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label={
                classification === 'book'
                  ? 'Author (Optional)'
                  : 'Brand / Manufacturer'
              }
              placeholder={
                classification === 'book'
                  ? 'e.g. Dr. Tariq / Sir David'
                  : 'e.g. Deer / Dollar / Piano'
              }
              value={authorOrPublisher}
              onChange={(e) => setAuthorOrPublisher(e.target.value)}
            />

            <Input
              label={
                classification === 'book'
                  ? 'Edition / Class'
                  : 'Size / Specification'
              }
              placeholder={
                classification === 'book'
                  ? 'e.g. 2026 Edition / Class 9'
                  : 'e.g. 160 Pages Ruled / Box of 12'
              }
              value={edition}
              onChange={(e) => setEdition(e.target.value)}
            />
          </div>
        )}

        {/* Dynamic Pricing Section: Books (MRP + Publisher Disc %) vs Notebooks/Stationery (Purchase Price + Customer Sale Rates) */}
        {classification === 'book' ? (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Book Pricing & Publisher Cost (PKR)
              </h4>
              <span className="text-[11px] text-slate-500 font-medium">
                Formula: MRP × (1 − Publisher Disc % / 100)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Input
                  label="Original Price / MRP (PKR) *"
                  type="number"
                  min="0"
                  step="any"
                  value={retailPrice}
                  onChange={(e) =>
                    handleMrpChange(e.target.value === '' ? '' : parseFloat(e.target.value))
                  }
                  required
                />
              </div>

              <div>
                <Input
                  label="Publisher Discount %"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  placeholder="e.g. 50"
                  value={publisherDiscountPercent}
                  onChange={(e) =>
                    handlePublisherDiscountChange(
                      e.target.value === '' ? '' : parseFloat(e.target.value)
                    )
                  }
                />
              </div>

              <div>
                <Input
                  label="Actual Purchase Cost (PKR)"
                  type="number"
                  value={costPrice}
                  disabled
                  helperText="Auto-computed purchase rate"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4 bg-amber-50/60 border border-amber-200 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#071F49]">
                Stationery & Register Pricing
              </h4>
              <span className="text-[11px] text-amber-900 font-medium">
                Set Purchase Cost & Default Sale Price (Open for concession at POS)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Input
                  label="Purchase Price (Cost) (PKR) *"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="e.g. 150"
                  value={costPrice}
                  onChange={(e) =>
                    setCostPrice(e.target.value === '' ? '' : parseFloat(e.target.value))
                  }
                  helperText="Required supplier / dealer purchase cost"
                  required
                />
              </div>

              <div>
                <Input
                  label="Default Sale Price (PKR) *"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="e.g. 200"
                  value={retailPrice}
                  onChange={(e) => {
                    const val = e.target.value === '' ? '' : parseFloat(e.target.value);
                    setRetailPrice(val);
                    setWholesalePrice(val);
                    setMarketShopPrice(val);
                  }}
                  helperText="Default selling rate (Can be modified per customer at POS)"
                  required
                />
              </div>
            </div>
          </div>
        )}

        {/* Inventory Stock & Shelf Location */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <Input
            label="Initial Stock"
            type="number"
            min="0"
            value={currentStock}
            onChange={(e) =>
              setCurrentStock(e.target.value === '' ? '' : parseInt(e.target.value, 10))
            }
            required
          />

          <Input
            label="Low Stock Alert"
            type="number"
            min="0"
            value={lowStockThreshold}
            onChange={(e) =>
              setLowStockThreshold(e.target.value === '' ? '' : parseInt(e.target.value, 10))
            }
            required
          />

          <Select
            label="Stock Unit"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            options={[
              { value: 'piece', label: 'Piece (Single Book)' },
              { value: 'bundle', label: 'Bundle' },
              { value: 'dozen', label: 'Dozen' },
              { value: 'box', label: 'Box' },
            ]}
          />

          <Input
            label="Shelf / Rack Location"
            placeholder="e.g. Rack B-3"
            value={shelfLocation}
            onChange={(e) => setShelfLocation(e.target.value)}
          />
        </div>
      </form>

      {/* Camera & Gun Barcode Scanner Modal */}
      {isBarcodeModalOpen && (
        <BarcodeScannerModal
          isOpen={isBarcodeModalOpen}
          onClose={() => setIsBarcodeModalOpen(false)}
          onScan={(scannedCode) => {
            const clean = scannedCode.trim();
            setBarcode(clean);
            setBarcodeFeedback(`✓ Scanned: ${clean}`);
            setTimeout(() => setBarcodeFeedback(null), 4000);
            setIsBarcodeModalOpen(false);
          }}
          mode="single"
          title="Scan Product Barcode"
          instructions="Point mobile camera at book barcode OR scan directly using barcode scanner gun"
        />
      )}
    </Modal>
  );
};
