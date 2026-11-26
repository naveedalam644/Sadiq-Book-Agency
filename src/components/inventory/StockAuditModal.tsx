import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  Save,
  Search,
  CheckCircle2,
  RefreshCw,
  Layers,
  Copy,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import type { ProductDocument } from '../../types/database';
import {
  updateProduct,
  getAllProductsForAudit,
  findDuplicateProductGroups,
  mergeDuplicateProducts,
  autoMergeAllDuplicates,
  type DuplicateProductGroup,
} from '../../services/productService';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { formatNumber, formatCurrency } from '../../utils/formatters';

export interface StockAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductDocument[];
  publisherId?: string;
  publisherName?: string;
  onSuccess: () => void;
}

export const StockAuditModal: React.FC<StockAuditModalProps> = ({
  isOpen,
  onClose,
  products,
  publisherId,
  publisherName,
  onSuccess,
}) => {
  const { currentUser } = useAuth();
  const { success, error: toastError } = useToast();

  const [activeTab, setActiveTab] = useState<'audit' | 'duplicates'>('audit');
  const [catalogProducts, setCatalogProducts] = useState<ProductDocument[]>(products);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [search, setSearch] = useState('');
  const [stockInputs, setStockInputs] = useState<Record<string, number | ''>>({});
  const [savingIds, setSavingIds] = useState<Record<string, boolean>>({});

  // Deduplication state
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateProductGroup[]>([]);
  const [selectedMasterIds, setSelectedMasterIds] = useState<Record<string, string>>({});
  const [targetStocks, setTargetStocks] = useState<Record<string, number | ''>>({});
  const [mergingKeys, setMergingKeys] = useState<Record<string, boolean>>({});
  const [isAutoMerging, setIsAutoMerging] = useState(false);

  // Load comprehensive catalog when modal opens or on refresh
  const loadFullCatalog = useCallback(async () => {
    setIsLoadingCatalog(true);
    try {
      const all = await getAllProductsForAudit(publisherId);
      const effectiveList = all.length > 0 ? all : products;
      setCatalogProducts(effectiveList);

      // Compute duplicates across the entire catalog
      const dups = findDuplicateProductGroups(effectiveList);
      setDuplicateGroups(dups);

      // Initialize default master selections and target stocks
      const initialMasters: Record<string, string> = {};
      const initialStocks: Record<string, number | ''> = {};
      dups.forEach((g) => {
        initialMasters[g.groupKey] = g.primaryProduct.id;
        initialStocks[g.groupKey] = g.totalStock;
      });
      setSelectedMasterIds(initialMasters);
      setTargetStocks(initialStocks);
    } catch (err: any) {
      console.error('Failed to load full catalog for audit:', err);
      // Fallback to passed products
      setCatalogProducts(products);
      const dups = findDuplicateProductGroups(products);
      setDuplicateGroups(dups);
    } finally {
      setIsLoadingCatalog(false);
    }
  }, [publisherId, products]);

  useEffect(() => {
    if (isOpen) {
      loadFullCatalog();
      setSearch('');
      setStockInputs({});
    }
  }, [isOpen, loadFullCatalog]);

  // Tab 1: Filter products for single-item stock audit
  const filteredProducts = catalogProducts.filter((p) => {
    if (!search.trim()) return true;
    const term = search.toLowerCase().trim();
    return (
      p.title.toLowerCase().includes(term) ||
      (p.sku && p.sku.toLowerCase().includes(term)) ||
      (p.edition && p.edition.toLowerCase().includes(term)) ||
      (p.targetClass && p.targetClass.toLowerCase().includes(term)) ||
      (p.publisherName && p.publisherName.toLowerCase().includes(term))
    );
  });

  const handleStockInputChange = (productId: string, val: string) => {
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0);
    setStockInputs((prev) => ({ ...prev, [productId]: num }));
  };

  const handleSaveStock = async (product: ProductDocument) => {
    const entered = stockInputs[product.id];
    if (entered === undefined || entered === '') {
      toastError('براہ کرم اسٹاک کی درست تعداد درج کریں۔');
      return;
    }

    const newStock = Number(entered);
    setSavingIds((prev) => ({ ...prev, [product.id]: true }));

    try {
      await updateProduct(
        product.id,
        {
          currentStock: newStock,
        },
        currentUser?.uid || 'admin',
        currentUser?.email || 'admin@sadiqbookagency.com'
      );

      success(`"${product.title}" کا اسٹاک کامیابی سے ${formatNumber(newStock)} کر دیا گیا ہے۔`);
      await loadFullCatalog();
      onSuccess();
    } catch (err: any) {
      console.error('Failed to update stock:', err);
      toastError(err?.message || 'اسٹاک اپڈیٹ نہیں ہو سکا۔');
    } finally {
      setSavingIds((prev) => ({ ...prev, [product.id]: false }));
    }
  };

  // Tab 2: Merge single duplicate group
  const handleMergeGroup = async (group: DuplicateProductGroup) => {
    const masterId = selectedMasterIds[group.groupKey] || group.primaryProduct.id;
    const masterProd = group.allProducts.find((p) => p.id === masterId) || group.primaryProduct;
    const dupIds = group.allProducts.filter((p) => p.id !== masterId).map((p) => p.id);

    if (dupIds.length === 0) {
      toastError('کوئی ڈپلیکیٹ آئٹم منتخب نہیں ہے۔');
      return;
    }

    const enteredTargetStock = targetStocks[group.groupKey];
    const finalStock =
      enteredTargetStock !== undefined && enteredTargetStock !== ''
        ? Math.max(0, Number(enteredTargetStock))
        : group.totalStock;

    setMergingKeys((prev) => ({ ...prev, [group.groupKey]: true }));

    try {
      const res = await mergeDuplicateProducts({
        primaryProductId: masterId,
        duplicateProductIds: dupIds,
        targetStock: finalStock,
        userId: currentUser?.uid || 'admin',
        userEmail: currentUser?.email || 'admin@sadiqbookagency.com',
      });

      success(
        `کامیابی: "${group.title}" کے ${res.mergedCount} ڈپلیکیٹ ریکارڈز ماسٹر SKU (${masterProd.sku}) میں ضم کر دیے گئے ہیں۔ حتمی اسٹاک: ${res.finalStock}`
      );
      await loadFullCatalog();
      onSuccess();
    } catch (err: any) {
      console.error('Failed to merge duplicate group:', err);
      toastError(err?.message || 'ڈپلیکیٹس ضم کرنے میں خرابی پیش آگئی۔');
    } finally {
      setMergingKeys((prev) => ({ ...prev, [group.groupKey]: false }));
    }
  };

  // Auto-merge all duplicate groups in 1 click
  const handleAutoMergeAll = async () => {
    if (duplicateGroups.length === 0) return;
    if (
      !window.confirm(
        `کیا آپ واقعی تمام (${duplicateGroups.length}) ڈپلیکیٹ کتب کے گروپس کو خودکار ضم کرنا چاہتے ہیں؟ تمام پرانے ریکارڈز ماسٹر SKU میں منتقل کر دیے جائیں گے۔`
      )
    ) {
      return;
    }

    setIsAutoMerging(true);
    try {
      const res = await autoMergeAllDuplicates(
        currentUser?.uid || 'admin',
        currentUser?.email || 'admin@sadiqbookagency.com'
      );
      success(
        `ماشاءاللہ! تمام ${res.mergedGroups} ڈپلیکیٹ گروپس کامیابی سے ضم کر دیے گئے اور ${res.deletedProducts} فالتو ریکارڈز ختم کر دیے گئے۔`
      );
      await loadFullCatalog();
      onSuccess();
    } catch (err: any) {
      console.error('Failed to auto-merge all duplicates:', err);
      toastError(err?.message || 'تمام ڈپلیکیٹس کو خودکار ضم کرنے میں خرابی۔');
    } finally {
      setIsAutoMerging(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`اسٹاک آڈٹ و ڈپلیکیٹ درستگی (Stock Audit & Deduplication)${publisherName ? ` - ${publisherName}` : ''}`}
      size="xl"
    >
      <div className="space-y-4">
        {/* Navigation Tabs */}
        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition flex items-center gap-2 ${
                activeTab === 'audit'
                  ? 'bg-[#071F49] text-white shadow'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>اسٹاک درستگی (Stock Audit)</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-700/40 text-white">
                {catalogProducts.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('duplicates')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition flex items-center gap-2 ${
                activeTab === 'duplicates'
                  ? 'bg-amber-600 text-white shadow'
                  : duplicateGroups.length > 0
                  ? 'bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Copy className="w-4 h-4" />
              <span>ڈپلیکیٹ کتب کا انضمام (Merge Duplicates)</span>
              {duplicateGroups.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-600 text-white font-extrabold animate-pulse">
                  {duplicateGroups.length}
                </span>
              )}
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={loadFullCatalog}
            isLoading={isLoadingCatalog}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isLoadingCatalog ? 'animate-spin' : ''}`} />}
            className="text-xs"
          >
            ریفریش (Scan)
          </Button>
        </div>

        {/* --------------------------------------------------------------------------------- */}
        {/* TAB 1: QUICK STOCK AUDIT & CORRECTION */}
        {/* --------------------------------------------------------------------------------- */}
        {activeTab === 'audit' && (
          <div className="space-y-4">
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
              <div className="text-xs text-blue-900 space-y-1 font-sans">
                <p className="font-bold">فوری اسٹاک تصحیح (Stock Quick Correction):</p>
                <p>
                  اگر کسی کتاب (جیسے Al-Gaba کی Holy Quran وغیرہ) کا اسٹاک سسٹم میں صفر (0) ظاہر ہو رہا ہے، تو یہاں اصل دکان کا فزیکل اسٹاک درج کر کے <strong>"محفوظ کریں"</strong> دبائیں۔ اسٹاک فوری طور پر POS اور انوینٹری میں بحال ہو جائے گا۔
                </p>
              </div>
            </div>

            {/* Search */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                placeholder="کتاب کے نام، کلاس یا SKU سے تلاش کریں..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full text-xs font-semibold pl-9 pr-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-1 focus:ring-[#071F49] bg-white text-slate-800"
              />
            </div>

            {/* Products Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[380px] overflow-y-auto">
              {filteredProducts.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">کوئی کتاب نہیں ملی۔</p>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600 font-bold uppercase text-[10px] tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3">کتاب کا نام (Book Title)</th>
                      <th className="py-2.5 px-3">پبلشر / سیریز</th>
                      <th className="py-2.5 px-3 text-center">موجودہ اسٹاک</th>
                      <th className="py-2.5 px-3 text-center w-36">نیا فزیکل اسٹاک</th>
                      <th className="py-2.5 px-3 text-right">ایکشن</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.map((p) => {
                      const currentQty = p.currentStock || 0;
                      const isZero = currentQty <= 0;
                      const isSaving = savingIds[p.id];
                      const enteredVal = stockInputs[p.id] !== undefined ? stockInputs[p.id] : '';

                      return (
                        <tr key={p.id} className="hover:bg-slate-50/80 transition">
                          <td className="py-2 px-3">
                            <div className="font-bold text-slate-900">{p.title}</div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-2">
                              <span className="font-mono">{p.sku}</span>
                              {(p.targetClass || p.edition) && (
                                <>
                                  <span>•</span>
                                  <span className="text-slate-600 font-semibold">{p.targetClass || p.edition}</span>
                                </>
                              )}
                            </div>
                          </td>

                          <td className="py-2 px-3">
                            <div className="font-semibold text-slate-700">{p.publisherName || p.authorOrPublisher || '—'}</div>
                            {p.seriesName && (
                              <div className="text-[11px] text-slate-400">{p.seriesName}</div>
                            )}
                          </td>

                          <td className="py-2 px-3 text-center">
                            <Badge variant={isZero ? 'danger' : currentQty <= (p.lowStockThreshold || 5) ? 'warning' : 'success'} size="sm">
                              {currentQty} {p.unit || 'pcs'}
                            </Badge>
                          </td>

                          <td className="py-2 px-3 text-center">
                            <input
                              type="number"
                              min="0"
                              placeholder={String(currentQty)}
                              value={enteredVal}
                              onChange={(e) => handleStockInputChange(p.id, e.target.value)}
                              className="w-24 text-center font-bold text-xs py-1 px-2 border-2 border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49] bg-white text-slate-900"
                            />
                          </td>

                          <td className="py-2 px-3 text-right">
                            <Button
                              variant="gold"
                              size="sm"
                              isLoading={isSaving}
                              disabled={isSaving || enteredVal === ''}
                              onClick={() => handleSaveStock(p)}
                              leftIcon={<Save className="w-3.5 h-3.5" />}
                            >
                              محفوظ کریں
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-medium">
              <span>
                کل کتب: {filteredProducts.length} (صفر اسٹاک والی کتب: {filteredProducts.filter((p) => (p.currentStock || 0) <= 0).length})
              </span>
            </div>
          </div>
        )}

        {/* --------------------------------------------------------------------------------- */}
        {/* TAB 2: DEDUPLICATION & MERGE */}
        {/* --------------------------------------------------------------------------------- */}
        {activeTab === 'duplicates' && (
          <div className="space-y-4">
            {duplicateGroups.length === 0 ? (
              <div className="p-8 text-center bg-emerald-50 border border-emerald-200 rounded-2xl space-y-3">
                <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
                <h4 className="text-sm font-bold text-emerald-900">
                  ماشاءاللہ! کیٹلاگ میں کوئی ڈپلیکیٹ کتاب موجود نہیں ہے۔
                </h4>
                <p className="text-xs text-emerald-700 max-w-md mx-auto">
                  تمام کتب کے پاس اپنے منفرد SKU اور درست اسٹاک موجود ہیں۔ دونوں ڈیوائسز اور POS میں تمام ریکارڈز مکمل طور پر ہم آہنگ ہیں۔
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Information Header & Auto-Merge Button */}
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="text-xs text-amber-950 font-sans space-y-0.5">
                      <p className="font-bold">
                        کیٹلاگ میں {duplicateGroups.length} ڈپلیکیٹ گروپس پائے گئے ہیں!
                      </p>
                      <p className="text-[11px] text-amber-900">
                        انہیں ایک ماسٹر SKU میں ضم کریں تاکہ تمام ڈیوائسز پر ایک جیسا اسٹاک اور SKU ظاہر ہو اور اکاونٹس 100% بیلنس رہیں۔
                      </p>
                    </div>
                  </div>

                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={isAutoMerging}
                    disabled={isAutoMerging}
                    onClick={handleAutoMergeAll}
                    className="shrink-0 bg-amber-700 hover:bg-amber-800 text-white font-bold"
                  >
                    تمام ڈپلیکیٹس خودکار ضم کریں ({duplicateGroups.length})
                  </Button>
                </div>

                {/* List of Duplicate Groups */}
                <div className="space-y-4 max-h-[460px] overflow-y-auto pr-1">
                  {duplicateGroups.map((group) => {
                    const isMerging = Boolean(mergingKeys[group.groupKey]);
                    const currentMasterId = selectedMasterIds[group.groupKey] || group.primaryProduct.id;
                    const enteredTargetStock =
                      targetStocks[group.groupKey] !== undefined ? targetStocks[group.groupKey] : group.totalStock;

                    return (
                      <div
                        key={group.groupKey}
                        className="p-4 border-2 border-amber-200/80 rounded-2xl bg-white shadow-sm space-y-3 transition hover:border-amber-400"
                      >
                        {/* Group Title and Publisher */}
                        <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                          <div>
                            <h4 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                              <span>{group.title}</span>
                              <Badge variant="warning" size="sm">
                                {group.allProducts.length} ریکارڈز پائے گئے
                              </Badge>
                            </h4>
                            <p className="text-xs text-slate-500 font-medium">
                              پبلشر: <strong className="text-slate-700">{group.publisherName || 'General'}</strong>
                              {group.seriesName && (
                                <span> • سیریز: <strong className="text-slate-700">{group.seriesName}</strong></span>
                              )}
                            </p>
                          </div>

                          <div className="text-right">
                            <span className="text-[11px] text-slate-400 block font-semibold">مجموعی اسٹاک:</span>
                            <span className="text-sm font-black text-[#071F49]">
                              {formatNumber(group.totalStock)} عدد
                            </span>
                          </div>
                        </div>

                        {/* Variants Table / Radio Picker */}
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-bold text-slate-600">
                            ماسٹر SKU کا انتخاب کریں (جس میں باقی ریکارڈز ضم ہوں گے):
                          </p>
                          <div className="grid grid-cols-1 gap-2">
                            {group.allProducts.map((p) => {
                              const isSelectedMaster = p.id === currentMasterId;
                              return (
                                <label
                                  key={p.id}
                                  className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition text-xs ${
                                    isSelectedMaster
                                      ? 'bg-amber-50/80 border-amber-400 ring-1 ring-amber-400 text-amber-950 font-bold'
                                      : 'bg-slate-50 border-slate-200 hover:bg-slate-100/70 text-slate-700'
                                  }`}
                                >
                                  <div className="flex items-center gap-3">
                                    <input
                                      type="radio"
                                      name={`master_${group.groupKey}`}
                                      checked={isSelectedMaster}
                                      onChange={() =>
                                        setSelectedMasterIds((prev) => ({
                                          ...prev,
                                          [group.groupKey]: p.id,
                                        }))
                                      }
                                      className="w-4 h-4 text-amber-600 focus:ring-amber-500"
                                    />
                                    <div>
                                      <div className="flex items-center gap-2">
                                        <span className="font-mono font-extrabold text-xs">{p.sku}</span>
                                        {isSelectedMaster ? (
                                          <Badge variant="success" size="sm">
                                            ماسٹر SKU (Master)
                                          </Badge>
                                        ) : (
                                          <Badge variant="neutral" size="sm">
                                            ڈپلیکیٹ (Duplicate)
                                          </Badge>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-500 font-normal">
                                        قیمت: {formatCurrency(p.retailPrice || p.mrp || 0)}
                                        {p.createdAt && ` • تاریخ اندراج: ${new Date(p.createdAt).toLocaleDateString()}`}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="text-right">
                                    <span className="text-[11px] text-slate-400 block font-normal">موجودہ اسٹاک</span>
                                    <span
                                      className={`font-black ${
                                        (p.currentStock || 0) > 0 ? 'text-emerald-700' : 'text-red-600'
                                      }`}
                                    >
                                      {p.currentStock || 0} عدد
                                    </span>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        {/* Target Stock and Action Bar */}
                        <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
                          <div className="flex items-center gap-2 w-full sm:w-auto">
                            <span className="text-xs font-bold text-slate-700 whitespace-nowrap">
                              حتمی فزیکل اسٹاک (Final Physical Stock):
                            </span>
                            <input
                              type="number"
                              min="0"
                              value={enteredTargetStock}
                              onChange={(e) => {
                                const val = e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0);
                                setTargetStocks((prev) => ({ ...prev, [group.groupKey]: val }));
                              }}
                              className="w-24 text-center font-black text-xs py-1.5 px-2 border-2 border-amber-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-amber-500 bg-white text-slate-900"
                              placeholder={String(group.totalStock)}
                            />
                            <span className="text-[11px] text-slate-400 font-medium">عدد</span>
                          </div>

                          <Button
                            variant="primary"
                            size="sm"
                            isLoading={isMerging}
                            disabled={isMerging}
                            onClick={() => handleMergeGroup(group)}
                            className="w-full sm:w-auto bg-[#071F49] hover:bg-[#071F49]/90 text-white font-bold text-xs"
                          >
                            ضم کریں اور ڈپلیکیٹس ختم کریں (Merge)
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
          <span className="text-xs text-slate-500 font-medium">
            کل کیٹلاگ کتب: {catalogProducts.length} | ڈپلیکیٹ گروپس: {duplicateGroups.length}
          </span>
          <Button variant="outline" size="sm" onClick={onClose}>
            بند کریں (Done)
          </Button>
        </div>
      </div>
    </Modal>
  );
};

