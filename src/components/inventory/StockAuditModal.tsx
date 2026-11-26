import React, { useState } from 'react';
import { AlertTriangle, Save, Search } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import type { ProductDocument } from '../../types/database';
import { updateProduct } from '../../services/productService';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { formatNumber } from '../../utils/formatters';

export interface StockAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductDocument[];
  publisherName?: string;
  onSuccess: () => void;
}

export const StockAuditModal: React.FC<StockAuditModalProps> = ({
  isOpen,
  onClose,
  products,
  publisherName,
  onSuccess,
}) => {
  const { currentUser } = useAuth();
  const { success, error: toastError } = useToast();

  const [search, setSearch] = useState('');
  const [stockInputs, setStockInputs] = useState<Record<string, number | ''>>({});
  const [savingIds, setSavingIds] = useState<Record<string, boolean>>({});

  // Show products that belong to this publisher or all products with 0 stock
  const filteredProducts = products.filter((p) => {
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
      onSuccess();
    } catch (err: any) {
      console.error('Failed to update stock:', err);
      toastError(err?.message || 'اسٹاک اپڈیٹ نہیں ہو سکا۔');
    } finally {
      setSavingIds((prev) => ({ ...prev, [product.id]: false }));
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`اسٹاک آڈٹ اور بحالی (Stock Audit & Correction)${publisherName ? ` - ${publisherName}` : ''}`}
      size="xl"
    >
      <div className="space-y-4">
        {/* Urdu Information Notice */}
        <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
          <div className="text-xs text-blue-900 space-y-1 font-sans">
            <p className="font-bold">اسٹاک درستگی کا طریقہ کار (Stock Quick-Correction):</p>
            <p>
              اگر کسی پبلشر (جیسے Al-Gaba یا دیگر) کا اسٹاک سسٹم میں صفر (0) ظاہر ہو رہا ہے، تو آپ نیچے دی گئی فہرست میں براہ راست دکان کا اصل فزیکل اسٹاک درج کر کے <strong>"محفوظ کریں"</strong> پر کلک کریں۔ اسٹاک فوری طور پر POS اور انوینٹری میں بحال ہو جائے گا۔
            </p>
          </div>
        </div>

        {/* Search within audit */}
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
        <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[420px] overflow-y-auto">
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
                          <span>{p.sku}</span>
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

        {/* Footer */}
        <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
          <span className="text-xs text-slate-500 font-medium">
            کل کتب: {filteredProducts.length} (صفر اسٹاک: {filteredProducts.filter((p) => (p.currentStock || 0) <= 0).length})
          </span>
          <Button variant="outline" size="sm" onClick={onClose}>
            بند کریں (Done)
          </Button>
        </div>
      </div>
    </Modal>
  );
};
