import React, { useState, useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  FileText,
  History,
  Package,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { Input } from '../common/Input';
import { Button } from '../common/Button';
import type {
  CustomerDiscountDocument,
  CustomerDocument,
  ProductDocument,
  PublisherDocument,
  SaleDocument,
  SeriesDocument,
} from '../../types/database';
import {
  updateSaleInvoiceTransaction,
  type UpdateSaleInvoiceItemInput,
} from '../../services/saleService';
import { getCustomerById } from '../../services/customerService';
import { getCustomerDiscountsPaginated } from '../../services/discountService';
import { getProductById, getProductsPaginated } from '../../services/productService';
import { getActivePublishers } from '../../services/publisherService';
import { getActiveSeriesByPublisher } from '../../services/seriesService';
import { formatCurrency, formatDateTime12, formatInvoiceDisplay } from '../../utils/formatters';
import {
  EDIT_NO_CLASS_OPTION,
  buildEditableItemFromProduct,
  computeEditedInvoiceTotals,
  computePreviewPaymentAmounts,
  filterEditModalHierarchyProducts,
  formatEditableItemHierarchy,
  getEditModalClassOptions,
  hydrateEditableItemsHierarchy,
  mapSaleItemToEditable,
  mergeOrReplaceEditableItem,
  resolveInitialPaymentTreatment,
  updateEditableInvoiceItem,
  type InvoicePaymentTreatment,
} from '../../utils/invoiceEditHelpers';
import { useAuth } from '../../hooks/useAuth';

export interface EditSaleInvoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale: SaleDocument | null;
  onSuccess: (updatedSale: SaleDocument) => void;
}

export const EditSaleInvoiceModal: React.FC<EditSaleInvoiceModalProps> = ({
  isOpen,
  onClose,
  sale,
  onSuccess,
}) => {
  const { currentUser } = useAuth();

  const [editItems, setEditItems] = useState<UpdateSaleInvoiceItemInput[]>([]);
  const [customer, setCustomer] = useState<CustomerDocument | null>(null);
  const [customerDiscounts, setCustomerDiscounts] = useState<CustomerDiscountDocument[]>([]);
  const [editSubAccountId, setEditSubAccountId] = useState<string>('');
  const [editDueDate, setEditDueDate] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editReason, setEditReason] = useState<string>('');
  const [editPaymentTreatment, setEditPaymentTreatment] = useState<InvoicePaymentTreatment>('paid');
  const [editPaidMode, setEditPaidMode] = useState<'cash' | 'bank_transfer'>('cash');
  const [confirmPaymentChange, setConfirmPaymentChange] = useState<boolean>(false);
  const [editSessionId, setEditSessionId] = useState<string>('');

  const [isAddingItem, setIsAddingItem] = useState(false);
  const [replacingRowIndex, setReplacingRowIndex] = useState<number | null>(null);
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [searchedProducts, setSearchedProducts] = useState<ProductDocument[]>([]);
  const [isSearchingProducts, setIsSearchingProducts] = useState(false);

  // Publisher -> Series -> Class -> Product Selection State
  const [publishersList, setPublishersList] = useState<PublisherDocument[]>([]);
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>('');
  const [seriesList, setSeriesList] = useState<SeriesDocument[]>([]);
  const [isLoadingSeries, setIsLoadingSeries] = useState(false);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>('');
  const [selectedClass, setSelectedClass] = useState<string>('');
  const [publisherProducts, setPublisherProducts] = useState<ProductDocument[]>([]);
  const [isLoadingPublisherProducts, setIsLoadingPublisherProducts] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resetPickerState = () => {
    setProductSearchTerm('');
    setSearchedProducts([]);
    setSelectedPublisherId('');
    setSeriesList([]);
    setSelectedSeriesId('');
    setSelectedClass('');
    setPublisherProducts([]);
  };

  useEffect(() => {
    if (!isOpen || !sale) return;

    let cancelled = false;
    const mapped = (sale.items || []).map(mapSaleItemToEditable);
    setEditItems(mapped);
    setEditSubAccountId(sale.subAccountId || '');
    setEditDueDate(sale.dueDate || '');
    setEditNotes(sale.notes || '');
    setEditReason('');
    setEditPaymentTreatment(resolveInitialPaymentTreatment(sale));
    setEditPaidMode(sale.paymentMethod === 'bank_transfer' ? 'bank_transfer' : 'cash');
    setConfirmPaymentChange(false);
    setEditSessionId(`EDIT-${sale.invoiceNo}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    setIsAddingItem(false);
    setReplacingRowIndex(null);
    resetPickerState();
    setErrorMsg(null);
    setIsSaving(false);

    // Hydrate missing Publisher / Series / Class metadata from product catalog without touching amounts
    const missingMetaIds = Array.from(
      new Set(
        mapped
          .filter(
            (it) =>
              it.productId &&
              (!it.publisherName ||
                it.publisherName.trim().toLowerCase() === 'unknown' ||
                !it.seriesName ||
                !it.targetClass)
          )
          .map((it) => it.productId)
      )
    );
    if (missingMetaIds.length > 0) {
      Promise.all(missingMetaIds.map((pid) => getProductById(pid)))
        .then((prods) => {
          if (cancelled) return;
          const prodMap = new Map<string, ProductDocument>();
          for (const p of prods) {
            if (p) prodMap.set(p.id, p);
          }
          if (prodMap.size > 0) {
            setEditItems((prev) => hydrateEditableItemsHierarchy(prev, prodMap));
          }
        })
        .catch(() => {
          // Safe fallback: preserve existing item metadata
        });
    }

    getActivePublishers()
      .then((pubs) => {
        if (!cancelled) setPublishersList(pubs);
      })
      .catch(() => {
        if (!cancelled) setPublishersList([]);
      });

    if (sale.customerId) {
      getCustomerById(sale.customerId)
        .then((cust) => {
          if (!cancelled) setCustomer(cust);
        })
        .catch(() => {
          if (!cancelled) setCustomer(null);
        });
      getCustomerDiscountsPaginated(sale.customerId, null, 100)
        .then((res) => {
          if (!cancelled) setCustomerDiscounts(res.discounts || []);
        })
        .catch(() => {
          if (!cancelled) setCustomerDiscounts([]);
        });
    } else {
      setCustomer(null);
      setCustomerDiscounts([]);
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, sale]);

  // Load Series & Publisher products when Publisher changes
  useEffect(() => {
    if (!selectedPublisherId) {
      setSeriesList([]);
      setSelectedSeriesId('');
      setSelectedClass('');
      setPublisherProducts([]);
      return;
    }

    let cancelled = false;
    setIsLoadingSeries(true);
    setIsLoadingPublisherProducts(true);

    getActiveSeriesByPublisher(selectedPublisherId)
      .then((series) => {
        if (cancelled) return;
        setSeriesList(series);
        setSelectedSeriesId('');
        setSelectedClass('');
      })
      .catch(() => {
        if (!cancelled) setSeriesList([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingSeries(false);
      });

    getProductsPaginated({ publisherId: selectedPublisherId, status: 'active' })
      .then((res) => {
        if (!cancelled) setPublisherProducts(res.products || []);
      })
      .catch(() => {
        if (!cancelled) setPublisherProducts([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPublisherProducts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedPublisherId]);

  const selectedPublisherObj = useMemo(
    () => publishersList.find((p) => p.id === selectedPublisherId),
    [publishersList, selectedPublisherId]
  );

  const selectedSeriesObj = useMemo(
    () => seriesList.find((s) => s.id === selectedSeriesId),
    [seriesList, selectedSeriesId]
  );

  const requireSeriesSelection = !isLoadingSeries && seriesList.length > 0;

  const seriesMatchedProducts = useMemo(() => {
    if (!selectedPublisherId) return [];
    return filterEditModalHierarchyProducts({
      products: publisherProducts,
      publisherId: selectedPublisherId,
      publisherName: selectedPublisherObj?.name,
      seriesId: selectedSeriesId || undefined,
      seriesName: selectedSeriesObj?.name,
      requireSeriesSelection,
    });
  }, [
    selectedPublisherId,
    publisherProducts,
    selectedPublisherObj?.name,
    selectedSeriesId,
    selectedSeriesObj?.name,
    requireSeriesSelection,
  ]);

  const availableClassOptions = useMemo(
    () => getEditModalClassOptions(seriesMatchedProducts),
    [seriesMatchedProducts]
  );

  const hierarchyCandidateProducts = useMemo(() => {
    const hasSearch = productSearchTerm.trim().length > 0;
    if (!selectedPublisherId) {
      return hasSearch
        ? filterEditModalHierarchyProducts({
            products: searchedProducts,
            searchTerm: productSearchTerm,
          })
        : [];
    }
    if (requireSeriesSelection && !selectedSeriesId && !hasSearch) {
      return [];
    }
    if (!selectedClass && availableClassOptions.length > 0 && !hasSearch) {
      return [];
    }
    return filterEditModalHierarchyProducts({
      products: publisherProducts,
      publisherId: selectedPublisherId,
      publisherName: selectedPublisherObj?.name,
      seriesId: selectedSeriesId || undefined,
      seriesName: selectedSeriesObj?.name,
      requireSeriesSelection,
      selectedClass: selectedClass || undefined,
      searchTerm: productSearchTerm,
    });
  }, [
    productSearchTerm,
    selectedPublisherId,
    searchedProducts,
    requireSeriesSelection,
    selectedSeriesId,
    selectedClass,
    availableClassOptions.length,
    publisherProducts,
    selectedPublisherObj?.name,
    selectedSeriesObj?.name,
  ]);

  const paidOnInvoice = Number(sale?.paymentApplied) || 0;
  const hasCustomerAccount = Boolean(sale?.customerId);
  const initialPaymentTreatment = resolveInitialPaymentTreatment(sale);
  const isPaymentTreatmentChanged = editPaymentTreatment !== initialPaymentTreatment;

  const { subtotal: editSubtotal, totalDiscount: editTotalDiscount, grandTotal: editGrandTotal } =
    useMemo(() => computeEditedInvoiceTotals(editItems), [editItems]);

  const { previewPaid, previewRemaining } = useMemo(
    () =>
      computePreviewPaymentAmounts(
        editPaymentTreatment,
        initialPaymentTreatment,
        editGrandTotal,
        paidOnInvoice
      ),
    [editPaymentTreatment, initialPaymentTreatment, editGrandTotal, paidOnInvoice]
  );

  const isBelowPaidAmount = !isPaymentTreatmentChanged && editGrandTotal < paidOnInvoice;
  const isWalkInUnpaidIncrease =
    (!hasCustomerAccount && editPaymentTreatment === 'add_to_khata') ||
    (!hasCustomerAccount && !isPaymentTreatmentChanged && editGrandTotal > paidOnInvoice);
  const hasReturnBlock = Boolean(
    sale &&
      (sale.returnStatus === 'full' ||
        sale.returnStatus === 'partial' ||
        (Number(sale.totalReturnedAmount) || 0) > 0)
  );

  const handleItemFieldChange = (
    index: number,
    field: 'quantity' | 'unitPrice' | 'publisherDiscountPercent' | 'lineDiscount',
    value: number
  ) => {
    setEditItems((prev) => {
      const next = [...prev];
      next[index] = updateEditableInvoiceItem(next[index], field, value);
      return next;
    });
  };

  const handleRemoveItem = (index: number) => {
    if (editItems.length <= 1) {
      setErrorMsg('An invoice must contain at least one product item.');
      return;
    }
    setEditItems((prev) => prev.filter((_, i) => i !== index));
    setErrorMsg(null);
  };

  const handleSearchProducts = async (term: string) => {
    setProductSearchTerm(term);
    if (!term.trim() || selectedPublisherId) {
      setSearchedProducts([]);
      return;
    }
    setIsSearchingProducts(true);
    try {
      const res = await getProductsPaginated({
        searchTerm: term.trim(),
        status: 'active',
      });
      setSearchedProducts(res.products || []);
    } catch {
      setSearchedProducts([]);
    } finally {
      setIsSearchingProducts(false);
    }
  };

  const handleSelectProduct = (prod: ProductDocument) => {
    const custType = customer?.type || sale?.customerType || 'parchon';
    const custDisc = Number(customer?.discountPercentage) || 0;
    const built = buildEditableItemFromProduct(prod, custType, custDisc, customerDiscounts);

    setEditItems((prev) =>
      mergeOrReplaceEditableItem({
        items: prev,
        candidateItem: built,
        replacingRowIndex,
      })
    );

    setIsAddingItem(false);
    setReplacingRowIndex(null);
    resetPickerState();
    setErrorMsg(null);
  };

  const handleSave = async () => {
    if (!sale) return;
    if (hasReturnBlock) {
      setErrorMsg('Invoices with processed sales returns cannot be edited directly.');
      return;
    }
    if (editItems.length === 0) {
      setErrorMsg('An invoice must contain at least one product item.');
      return;
    }
    if (isBelowPaidAmount) {
      setErrorMsg(
        `Updated total (${formatCurrency(editGrandTotal)}) cannot be less than cash already received (${formatCurrency(paidOnInvoice)}).`
      );
      return;
    }
    if (isWalkInUnpaidIncrease) {
      setErrorMsg(
        `Walk-in cash invoices without a Khata customer cannot carry unpaid balance (${formatCurrency(editGrandTotal)} > ${formatCurrency(paidOnInvoice)}).`
      );
      return;
    }
    if (isPaymentTreatmentChanged && !confirmPaymentChange) {
      setErrorMsg('Please check the confirmation box before changing payment status (Paid / Add to Khata).');
      return;
    }
    if (isPaymentTreatmentChanged && !editReason.trim()) {
      setErrorMsg('Please enter a reason in the Correction Reason field before saving payment treatment changes.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);

    try {
      const selectedSub = customer?.subAccounts?.find((s) => s.id === editSubAccountId);
      const newSubAccountId = selectedSub ? selectedSub.id : editSubAccountId === '' ? '' : undefined;
      const newSubAccountName = selectedSub ? selectedSub.name : editSubAccountId === '' ? '' : undefined;

      const updated = await updateSaleInvoiceTransaction({
        saleId: sale.id,
        invoiceNo: sale.invoiceNo,
        customerId: sale.customerId || '',
        items: editItems,
        subtotal: editSubtotal,
        totalDiscount: editTotalDiscount,
        grandTotal: editGrandTotal,
        subAccountId: newSubAccountId,
        subAccountName: newSubAccountName,
        dueDate: hasCustomerAccount ? editDueDate : undefined,
        notes: editNotes,
        reason: editReason.trim() || undefined,
        paymentTreatment: isPaymentTreatmentChanged ? editPaymentTreatment : 'keep',
        paidPaymentMode: editPaymentTreatment === 'paid' ? editPaidMode : undefined,
        editSessionId,
        userId: currentUser?.uid || 'admin',
        userEmail: currentUser?.email || 'admin@sadiqbookagency.com',
      });

      onSuccess(updated);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update invoice.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!sale) return null;

  const isCreditSale = sale.paymentMethod === 'credit' || (sale.balanceAddedToCredit || 0) > 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !isSaving && onClose()}
      title={`Edit Invoice — ${formatInvoiceDisplay(sale.invoiceNo)}`}
      description={`Customer: ${sale.customerName} • Adjust quantities, replace wrong products, or update pricing & discounts. Stock (FIFO) and Khata adjust atomically.`}
      size="xl"
      footer={
        <div className="flex items-center justify-between w-full flex-wrap gap-2">
          <div className="text-xs text-slate-500 font-medium">
            {isBelowPaidAmount ? (
              <span className="text-rose-600 font-bold">
                Total cannot be less than recorded payment ({formatCurrency(paidOnInvoice)})
              </span>
            ) : isWalkInUnpaidIncrease ? (
              <span className="text-rose-600 font-bold">
                Walk-in cash bill cannot exceed paid amount ({formatCurrency(paidOnInvoice)})
              </span>
            ) : (
              <span>
                New Remaining Balance:{' '}
                <strong className="text-slate-900 font-mono font-bold">
                  {formatCurrency(previewRemaining)}
                </strong>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" type="button" onClick={onClose} disabled={isSaving}>
              Cancel
            </Button>
            <Button
              variant="gold"
              size="sm"
              type="button"
              onClick={handleSave}
              isLoading={isSaving}
              disabled={
                isSaving ||
                hasReturnBlock ||
                isBelowPaidAmount ||
                isWalkInUnpaidIncrease ||
                (isPaymentTreatmentChanged && !confirmPaymentChange) ||
                editItems.length === 0
              }
            >
              Save Invoice Corrections
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {errorMsg && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {hasReturnBlock && (
          <div className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-rose-900 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>
              This invoice already has sales returns recorded. Editing is blocked to prevent duplicate stock or refund adjustments.
            </span>
          </div>
        )}

        {/* Financial Overview Cards */}
        <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">Invoice #</span>
            <span className="font-mono font-bold text-slate-800">{formatInvoiceDisplay(sale.invoiceNo)}</span>
          </div>
          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">Original Total</span>
            <span className="font-mono font-bold text-slate-700">{formatCurrency(sale.grandTotal)}</span>
          </div>
          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">New Invoice Total</span>
            <span className="font-mono font-bold text-slate-900 text-sm">{formatCurrency(editGrandTotal)}</span>
            {editGrandTotal !== sale.grandTotal && (
              <span
                className={`block text-[10.5px] font-bold font-mono ${
                  editGrandTotal > sale.grandTotal ? 'text-rose-600' : 'text-emerald-600'
                }`}
              >
                {editGrandTotal > sale.grandTotal ? '+' : ''}
                {formatCurrency(editGrandTotal - sale.grandTotal)}
              </span>
            )}
          </div>
          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">
              {isPaymentTreatmentChanged ? 'Updated Paid Amount' : 'Paid Amount (Preserved)'}
            </span>
            <span className="font-mono font-bold text-emerald-700">{formatCurrency(previewPaid)}</span>
          </div>
        </div>

        {/* Editable Items Table */}
        <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="bg-slate-100 px-3.5 py-2.5 flex items-center justify-between border-b border-slate-200">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Package className="w-3.5 h-3.5 text-[#071F49]" />
              <span>Invoice Items & Quantities ({editItems.length})</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setReplacingRowIndex(null);
                setIsAddingItem(!isAddingItem);
                resetPickerState();
              }}
              className="text-xs font-bold text-blue-700 hover:text-blue-900 hover:underline flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Missing Product</span>
            </button>
          </div>

          {(isAddingItem || replacingRowIndex !== null) && (
            <div className="p-3 bg-blue-50/70 border-b border-blue-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-blue-900">
                  {replacingRowIndex !== null
                    ? `Select Replacement Product for Row #${replacingRowIndex + 1} (${editItems[replacingRowIndex]?.productName})`
                    : 'Add Missing Product — Publisher → Series → Class → Product'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingItem(false);
                    setReplacingRowIndex(null);
                    resetPickerState();
                  }}
                  className="text-[11px] text-slate-500 hover:text-slate-700 font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>

              {/* Guided Publisher -> Series -> Class Selection */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider mb-1">
                    1. Publisher *
                  </label>
                  <select
                    value={selectedPublisherId}
                    onChange={(e) => {
                      setSelectedPublisherId(e.target.value);
                      setSelectedSeriesId('');
                      setSelectedClass('');
                    }}
                    className="w-full px-2.5 py-1.5 text-xs text-slate-800 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-[#071F49] focus:outline-none"
                  >
                    <option value="">-- Select Publisher --</option>
                    {publishersList.map((pub) => (
                      <option key={pub.id} value={pub.id}>
                        {pub.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider mb-1">
                    2. Series *
                  </label>
                  <select
                    disabled={!selectedPublisherId || isLoadingSeries || seriesList.length === 0}
                    value={selectedSeriesId}
                    onChange={(e) => {
                      setSelectedSeriesId(e.target.value);
                      setSelectedClass('');
                    }}
                    className="w-full px-2.5 py-1.5 text-xs text-slate-800 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:ring-2 focus:ring-[#071F49] focus:outline-none"
                  >
                    <option value="">
                      {!selectedPublisherId
                        ? 'First select a publisher'
                        : isLoadingSeries
                        ? 'Loading series...'
                        : seriesList.length === 0
                        ? 'No series configured'
                        : '-- Select Series --'}
                    </option>
                    {seriesList.map((ser) => (
                      <option key={ser.id} value={ser.id}>
                        {ser.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider mb-1">
                    3. Class *
                  </label>
                  <select
                    disabled={
                      !selectedPublisherId ||
                      isLoadingSeries ||
                      isLoadingPublisherProducts ||
                      (requireSeriesSelection && !selectedSeriesId)
                    }
                    value={selectedClass}
                    onChange={(e) => setSelectedClass(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs text-slate-800 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:ring-2 focus:ring-[#071F49] focus:outline-none"
                  >
                    <option value="">
                      {!selectedPublisherId
                        ? 'First select a publisher'
                        : isLoadingSeries || isLoadingPublisherProducts
                        ? 'Loading classes...'
                        : requireSeriesSelection && !selectedSeriesId
                        ? 'First select a series'
                        : availableClassOptions.length === 0
                        ? 'All products shown below'
                        : `-- Select Class (${availableClassOptions.length}) --`}
                    </option>
                    {availableClassOptions.map((clsOpt) => (
                      <option key={clsOpt.value} value={clsOpt.value}>
                        {clsOpt.label} ({clsOpt.count})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional Search within selected hierarchy or globally across active catalog */}
              <div className="relative">
                <Input
                  placeholder={
                    selectedPublisherObj?.name
                      ? `Search within ${selectedPublisherObj.name}${selectedSeriesObj?.name ? ` → ${selectedSeriesObj.name}` : ''}${selectedClass ? ` → ${selectedClass === EDIT_NO_CLASS_OPTION ? 'General / No Class' : selectedClass}` : ''}...`
                      : 'Or type book title, SKU, or barcode to search across shop...'
                  }
                  value={productSearchTerm}
                  onChange={(e) => handleSearchProducts(e.target.value)}
                />
                {(isSearchingProducts || isLoadingPublisherProducts) && (
                  <span className="absolute right-3 top-2.5 text-xs text-slate-400">Loading...</span>
                )}
              </div>

              {/* Guided / Filtered Candidate Products List */}
              {hierarchyCandidateProducts.length > 0 ? (
                <div className="max-h-52 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 shadow-xs text-xs">
                  {hierarchyCandidateProducts.map((p) => {
                    const hierarchyLabel = formatEditableItemHierarchy(p);
                    const inEdit = editItems.find((ei) => ei.productId === p.id);
                    return (
                      <div
                        key={p.id}
                        onClick={() => handleSelectProduct(p)}
                        className="px-3 py-1.5 hover:bg-blue-50 cursor-pointer flex items-center justify-between gap-2 transition"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-900 truncate">{p.title}</span>
                            {inEdit && (
                              <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                                In bill ({inEdit.quantity})
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-normal text-slate-500">
                            {hierarchyLabel ? `${hierarchyLabel} • ` : ''}
                            Stock: {p.currentStock ?? 0} {p.unit || 'pcs'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 flex items-center gap-2">
                          <span className="font-normal text-slate-800">
                            {p.retailPrice || p.costPrice || 0}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10.5px] font-medium">
                            {replacingRowIndex !== null ? 'Replace' : '+ Add'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : selectedPublisherId &&
                !isLoadingSeries &&
                !isLoadingPublisherProducts &&
                (!requireSeriesSelection || selectedSeriesId) &&
                (selectedClass || availableClassOptions.length === 0 || productSearchTerm.trim()) ? (
                <div className="p-2.5 bg-white border border-slate-200 rounded-lg text-center text-[11px] text-slate-500">
                  No matching products found for this Publisher / Series / Class filter.
                </div>
              ) : null}
            </div>
          )}

          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="px-2.5 py-2 w-8">#</th>
                  <th className="px-2.5 py-2">Product</th>
                  <th className="px-2.5 py-2 w-24">SKU</th>
                  <th className="px-2.5 py-2 w-20 text-center">Qty</th>
                  <th className="px-2.5 py-2 w-24 text-right">Unit Price</th>
                  <th className="px-2.5 py-2 w-20 text-center">Disc %</th>
                  <th className="px-2.5 py-2 w-24 text-right">Net Total</th>
                  <th className="px-2.5 py-2 w-16 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {editItems.map((it, idx) => (
                  <tr key={`${it.productId}-${idx}`} className="hover:bg-slate-50/60 transition">
                    <td className="px-2.5 py-1.5 text-slate-400 font-mono text-[11px]">{idx + 1}</td>
                    <td className="px-2.5 py-2">
                      <div className="font-medium text-slate-900 leading-snug line-clamp-1">
                        {it.productName}
                      </div>
                      {(() => {
                        const hierarchyLine = formatEditableItemHierarchy(it);
                        return hierarchyLine ? (
                          <div className="text-[11px] font-normal text-slate-500 leading-tight mt-0.5">
                            {hierarchyLine}
                          </div>
                        ) : null;
                      })()}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-500">{it.sku}</td>
                    <td className="px-2.5 py-1.5 text-center">
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={it.quantity}
                        onChange={(e) =>
                          handleItemFieldChange(idx, 'quantity', parseInt(e.target.value, 10) || 1)
                        }
                        className="w-16 px-1.5 py-1 text-center font-mono font-bold text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                        aria-label={`Quantity for ${it.productName}`}
                      />
                    </td>
                    <td className="px-2.5 py-1.5 text-right">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={it.unitPrice}
                        onChange={(e) =>
                          handleItemFieldChange(idx, 'unitPrice', parseFloat(e.target.value) || 0)
                        }
                        className="w-20 px-1.5 py-1 text-right font-mono text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                        aria-label={`Unit price for ${it.productName}`}
                      />
                    </td>
                    <td className="px-2.5 py-1.5 text-center">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="any"
                        value={it.publisherDiscountPercent || 0}
                        onChange={(e) =>
                          handleItemFieldChange(
                            idx,
                            'publisherDiscountPercent',
                            parseFloat(e.target.value) || 0
                          )
                        }
                        className="w-16 px-1.5 py-1 text-center font-mono text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                        aria-label={`Discount percent for ${it.productName}`}
                      />
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono font-bold text-slate-900">
                      {formatCurrency(it.totalPrice)}
                    </td>
                    <td className="px-2.5 py-1.5 text-center whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setIsAddingItem(false);
                          setReplacingRowIndex(idx);
                          resetPickerState();
                        }}
                        className="p-1 text-blue-600 hover:text-blue-800 rounded cursor-pointer transition"
                        title="Replace wrong product"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(idx)}
                        className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer transition"
                        title="Remove item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 text-xs font-bold border-t border-slate-200">
                <tr>
                  <td colSpan={3} className="px-2.5 py-2 text-slate-600 uppercase text-[10px]">
                    Totals
                  </td>
                  <td className="px-2.5 py-2 text-center font-mono">
                    {editItems.reduce((s, i) => s + Number(i.quantity), 0)}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-500">
                    Sub: {formatCurrency(editSubtotal)}
                  </td>
                  <td className="px-2.5 py-2 text-center font-mono text-amber-700">
                    Disc: {formatCurrency(editTotalDiscount)}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-sm text-[#071F49]">
                    {formatCurrency(editGrandTotal)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {/* Sub-Shop Assignment (if Wholesaler with sub-accounts) */}
        {customer?.type === 'wholesaler' && (customer.subAccounts?.length || 0) > 0 && (
          <div>
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1">
              <Building2 className="w-3.5 h-3.5 text-[#071F49]" />
              <span>Assigned Sub-Shop / Branch Account</span>
            </label>
            <select
              value={editSubAccountId}
              onChange={(e) => setEditSubAccountId(e.target.value)}
              className="w-full text-xs bg-white border border-slate-300 rounded-lg p-2 text-slate-800 focus:outline-none focus:border-[#071F49]"
            >
              <option value="">Direct (Main Wholesaler / No Sub-Shop)</option>
              {customer.subAccounts?.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name} {sub.city ? `(${sub.city})` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Payment Treatment (Add to Khata / Paid) */}
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700">
              Payment Treatment (Add to Khata / Paid)
            </span>
            <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 text-xs font-bold">
              <button
                type="button"
                disabled={!hasCustomerAccount}
                onClick={() => {
                  setEditPaymentTreatment('add_to_khata');
                  setConfirmPaymentChange(false);
                }}
                className={`px-3 py-1 rounded-md transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  editPaymentTreatment === 'add_to_khata'
                    ? 'bg-[#071F49] text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Add to Khata
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditPaymentTreatment('paid');
                  setConfirmPaymentChange(false);
                }}
                className={`px-3 py-1 rounded-md transition cursor-pointer ${
                  editPaymentTreatment === 'paid'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Paid
              </button>
            </div>
          </div>

          {editPaymentTreatment === 'paid' && isPaymentTreatmentChanged && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-600 font-semibold">Settlement Mode:</span>
              <select
                value={editPaidMode}
                onChange={(e) => setEditPaidMode(e.target.value as 'cash' | 'bank_transfer')}
                className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800"
              >
                <option value="cash">Cash at Counter</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
          )}

          {isPaymentTreatmentChanged && (
            <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-[11px] text-amber-950 space-y-2">
              <p className="font-semibold">
                {editPaymentTreatment === 'add_to_khata'
                  ? `Reversing cash receipt and posting PKR ${editGrandTotal.toFixed(2)} to Customer/Sub-Shop Khata debt.`
                  : `Clearing Khata debit of PKR ${(Number(sale.balanceAddedToCredit) || 0).toFixed(2)} and recording PKR ${editGrandTotal.toFixed(2)} as Paid (${editPaidMode.replace('_', ' ')}).`}
              </p>
              <label className="flex items-center gap-2 cursor-pointer font-bold">
                <input
                  type="checkbox"
                  checked={confirmPaymentChange}
                  onChange={(e) => setConfirmPaymentChange(e.target.checked)}
                  className="rounded border-amber-500 text-[#071F49]"
                />
                <span>Confirm updating payment treatment and financial ledgers</span>
              </label>
            </div>
          )}
        </div>

        {/* Reason, Due Date & Remarks */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1">
              <FileText className="w-3.5 h-3.5 text-slate-500" />
              <span>Correction Reason (Audit Log)</span>
            </label>
            <Input
              placeholder="e.g. Delivered 6 units instead of 9"
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
            />
          </div>

          {hasCustomerAccount && isCreditSale && (
            <div>
              <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1">
                <Calendar className="w-3.5 h-3.5 text-slate-500" />
                <span>Payment Due Date (Optional)</span>
              </label>
              <Input
                type="date"
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
              />
            </div>
          )}
        </div>

        <div>
          <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1">
            <FileText className="w-3.5 h-3.5 text-slate-500" />
            <span>Invoice Notes / Remarks</span>
          </label>
          <textarea
            rows={2}
            value={editNotes}
            onChange={(e) => setEditNotes(e.target.value)}
            placeholder="Optional invoice notes..."
            className="w-full text-xs bg-white border border-slate-300 rounded-lg p-2 text-slate-800 focus:outline-none focus:border-[#071F49]"
          />
        </div>

        {/* Previous Edit Audit History */}
        {Array.isArray(sale.editHistory) && sale.editHistory.length > 0 && (
          <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-xl space-y-1.5 text-[11px]">
            <div className="font-bold text-amber-900 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" />
              <span>Previous Corrections ({sale.editHistory.length})</span>
            </div>
            <div className="space-y-1 max-h-24 overflow-y-auto">
              {sale.editHistory.map((h, idx) => (
                <div key={idx} className="text-amber-900/90 flex items-center justify-between gap-2">
                  <span>
                    {formatDateTime12(h.editedAt)} — {h.editedByEmail || 'Admin'}: {h.reason}
                  </span>
                  <span className="font-mono font-bold shrink-0">
                    {formatCurrency(h.oldGrandTotal)} → {formatCurrency(h.newGrandTotal)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
