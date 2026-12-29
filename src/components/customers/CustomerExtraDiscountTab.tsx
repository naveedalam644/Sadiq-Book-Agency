import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Percent,
  BarChart3,
  AlertCircle,
  CheckCircle2,
  History,
  FileText,
  Layers,
  Printer,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { Button } from '../common/Button';
import type {
  CustomerDocument,
  CustomerExtraDiscountDocument,
  ProductDocument,
  PublisherDocument,
  SeriesDocument,
} from '../../types/database';
import { getActivePublishers } from '../../services/publisherService';
import { getActiveSeriesByPublisher } from '../../services/seriesService';
import { getProductsPaginated } from '../../services/productService';
import {
  applyCustomerExtraDiscountTransaction,
  fetchCustomerSalesAnalysisContext,
  getCustomerExtraDiscounts,
  type CustomerSalesAnalysisContext,
} from '../../services/customerExtraDiscountService';
import {
  allocateExtraDiscountAcrossLines,
  analyzeCustomerProductSeriesSales,
  buildCustomerSalesAnalysisPrintHtml,
  buildSeriesSummaryFromProductLines,
  computeExtraDiscountSummary,
  resolvePrintExtraDiscountSummary,
} from '../../utils/customerExtraDiscountHelpers';
import {
  getRelevantClassesForInventoryScope,
  matchesClassHierarchy,
  matchesPublisherHierarchy,
  matchesSeriesHierarchy,
  sortProductsByClassSequence,
} from '../../utils/purchaseFormHelpers';
import { STANDARD_CLASSES } from '../../services/syllabusService';
import { formatCurrency, formatDate, formatDateTime12, getBusinessTodayYMD } from '../../utils/formatters';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';

export interface CustomerExtraDiscountTabProps {
  customer: CustomerDocument;
  onAdjustmentApplied: () => Promise<void> | void;
}

const getDefaultMonthStartYMD = (todayYmd: string): string => {
  const parts = todayYmd.split('-');
  if (parts.length === 3) {
    return `${parts[0]}-${parts[1]}-01`;
  }
  return todayYmd;
};

const createSessionKey = (customerId: string): string =>
  `EXD_${customerId.slice(0, 8)}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

export const CustomerExtraDiscountTab: React.FC<CustomerExtraDiscountTabProps> = ({
  customer,
  onAdjustmentApplied,
}) => {
  const { currentUser } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();

  // Reference & context data
  const [contextData, setContextData] = useState<CustomerSalesAnalysisContext>({
    sales: [],
    returns: [],
    returnSummaries: {},
    productsCatalog: [],
  });
  const [historyList, setHistoryList] = useState<CustomerExtraDiscountDocument[]>([]);
  const [publishers, setPublishers] = useState<PublisherDocument[]>([]);
  const [seriesList, setSeriesList] = useState<SeriesDocument[]>([]);
  const [publisherProducts, setPublisherProducts] = useState<ProductDocument[]>([]);
  const [isLoadingContext, setIsLoadingContext] = useState(false);

  // Filter selections
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>('all');
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>('all');
  const [selectedClass, setSelectedClass] = useState<string>('all');
  const [selectedProductId, setSelectedProductId] = useState<string>('all');
  const [selectedSubAccountId, setSelectedSubAccountId] = useState<string>('all');
  const [fromDate, setFromDate] = useState<string>(() =>
    getDefaultMonthStartYMD(getBusinessTodayYMD())
  );
  const [toDate, setToDate] = useState<string>(() => getBusinessTodayYMD());

  // Extra discount input & confirmation state
  const [expandedSeriesMap, setExpandedSeriesMap] = useState<Record<string, boolean>>({});
  const [extraDiscountPercent, setExtraDiscountPercent] = useState<string>('');
  const [adjustmentDate, setAdjustmentDate] = useState<string>(() => getBusinessTodayYMD());
  const [notes, setNotes] = useState<string>('');
  const [isConfirming, setIsConfirming] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>(() => createSessionKey(customer.id));

  const loadData = useCallback(async () => {
    setIsLoadingContext(true);
    try {
      const [ctx, history, pubs] = await Promise.all([
        fetchCustomerSalesAnalysisContext(customer.id),
        getCustomerExtraDiscounts(customer.id),
        getActivePublishers(),
      ]);
      setContextData(ctx);
      setHistoryList(history);
      setPublishers(pubs);
    } catch (err: any) {
      toastError(err?.message || 'Failed to load customer sales analysis data');
    } finally {
      setIsLoadingContext(false);
    }
  }, [customer.id, toastError]);

  useEffect(() => {
    setSessionId(createSessionKey(customer.id));
    setSelectedPublisherId('all');
    setSelectedSeriesId('all');
    setSelectedClass('all');
    setSelectedProductId('all');
    setSelectedSubAccountId('all');
    setExtraDiscountPercent('');
    setNotes('');
    setIsConfirming(false);
    setFormError(null);
    loadData();
  }, [customer.id, loadData]);

  // Cascade series & products when Publisher changes
  useEffect(() => {
    if (!selectedPublisherId || selectedPublisherId === 'all') {
      setSeriesList([]);
      setPublisherProducts([]);
      return;
    }

    let cancelled = false;
    getActiveSeriesByPublisher(selectedPublisherId)
      .then((list) => {
        if (!cancelled) setSeriesList(list);
      })
      .catch(() => {
        if (!cancelled) setSeriesList([]);
      });

    getProductsPaginated({ publisherId: selectedPublisherId, status: 'all' })
      .then((res) => {
        if (!cancelled) setPublisherProducts(res.products || []);
      })
      .catch(() => {
        if (!cancelled) setPublisherProducts([]);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedPublisherId]);

  const mergedCatalog = useMemo(() => {
    const byId = new Map<string, ProductDocument>();
    for (const p of contextData.productsCatalog) {
      if (p?.id) byId.set(p.id, p);
    }
    for (const p of publisherProducts) {
      if (p?.id) byId.set(p.id, p);
    }
    return Array.from(byId.values());
  }, [contextData.productsCatalog, publisherProducts]);

  const selectedPublisherObj = useMemo(
    () => publishers.find((p) => p.id === selectedPublisherId),
    [publishers, selectedPublisherId]
  );
  const selectedSeriesObj = useMemo(
    () => seriesList.find((s) => s.id === selectedSeriesId),
    [seriesList, selectedSeriesId]
  );

  // Relevant Class options scoped to selected Publisher + Series
  const availableClasses = useMemo(() => {
    const pool =
      selectedPublisherId !== 'all'
        ? mergedCatalog.filter((p) =>
            matchesPublisherHierarchy(p, selectedPublisherId, selectedPublisherObj?.name)
          )
        : mergedCatalog;
    return getRelevantClassesForInventoryScope({
      publisherProducts: pool,
      seriesId: selectedSeriesId !== 'all' ? selectedSeriesId : undefined,
      seriesName: selectedSeriesObj?.name,
      standardClasses: STANDARD_CLASSES,
    });
  }, [mergedCatalog, selectedPublisherId, selectedPublisherObj?.name, selectedSeriesId, selectedSeriesObj?.name]);

  // Product options filtered cleanly by active Publisher / Series / Class (Case A, B, C)
  const selectableProducts = useMemo(() => {
    const filtered = mergedCatalog.filter((p) => {
      if (
        selectedPublisherId !== 'all' &&
        !matchesPublisherHierarchy(p, selectedPublisherId, selectedPublisherObj?.name)
      ) {
        return false;
      }
      if (
        selectedSeriesId !== 'all' &&
        !matchesSeriesHierarchy(p, selectedSeriesId, selectedSeriesObj?.name)
      ) {
        return false;
      }
      if (selectedClass !== 'all' && !matchesClassHierarchy(p, selectedClass)) {
        return false;
      }
      return true;
    });
    return sortProductsByClassSequence(filtered);
  }, [
    mergedCatalog,
    selectedPublisherId,
    selectedPublisherObj?.name,
    selectedSeriesId,
    selectedSeriesObj?.name,
    selectedClass,
  ]);

  const selectedProductObj = useMemo(
    () => selectableProducts.find((p) => p.id === selectedProductId) || mergedCatalog.find((p) => p.id === selectedProductId),
    [selectableProducts, mergedCatalog, selectedProductId]
  );

  const hasSelectionCriteria =
    selectedPublisherId !== 'all' || selectedSeriesId !== 'all' || selectedProductId !== 'all';

  // Live Sales Analysis
  const analysis = useMemo(() => {
    if (!hasSelectionCriteria) {
      return {
        totalQuantitySold: 0,
        grossSaleAmount: 0,
        originalDiscountAmount: 0,
        netSaleAmount: 0,
        matchedInvoiceCount: 0,
        matchedInvoiceNos: [],
        productLines: [],
      };
    }

    return analyzeCustomerProductSeriesSales({
      sales: contextData.sales,
      returns: contextData.returns,
      returnSummaries: contextData.returnSummaries,
      productsCatalog: mergedCatalog,
      filters: {
        fromDate,
        toDate,
        publisherId: selectedPublisherId,
        publisherName: selectedPublisherObj?.name,
        seriesId: selectedSeriesId,
        seriesName: selectedSeriesObj?.name,
        targetClass: selectedClass,
        productId: selectedProductId,
        subAccountId: selectedSubAccountId,
      },
    });
  }, [
    hasSelectionCriteria,
    contextData,
    mergedCatalog,
    fromDate,
    toDate,
    selectedPublisherId,
    selectedPublisherObj?.name,
    selectedSeriesId,
    selectedSeriesObj?.name,
    selectedClass,
    selectedProductId,
    selectedSubAccountId,
  ]);

  const isPublisherOnlySummaryMode =
    selectedPublisherId !== 'all' &&
    selectedSeriesId === 'all' &&
    selectedProductId === 'all';

  const seriesSummaryRows = useMemo(
    () =>
      isPublisherOnlySummaryMode
        ? buildSeriesSummaryFromProductLines(analysis.productLines)
        : [],
    [isPublisherOnlySummaryMode, analysis.productLines]
  );

  // Live Extra Discount Preview Calculation
  const pctNum = parseFloat(extraDiscountPercent) || 0;
  const discountCalc = useMemo(
    () =>
      computeExtraDiscountSummary({
        netSaleAmount: analysis.netSaleAmount,
        originalDiscountAmount: analysis.originalDiscountAmount,
        extraDiscountPercent: pctNum,
      }),
    [analysis.netSaleAmount, analysis.originalDiscountAmount, pctNum]
  );

  const currentCustomerBal = Number(customer.currentBalance) || 0;
  const postAdjustmentCustomerBal =
    Math.round((currentCustomerBal - discountCalc.extraDiscountAmount) * 100) / 100;

  const resolvedScopePublisherName =
    selectedPublisherObj?.name ||
    selectedProductObj?.publisherName ||
    analysis.productLines[0]?.publisherName ||
    'Selected Publisher';

  const handleToggleSeriesItems = (seriesName: string) => {
    setExpandedSeriesMap((prev) => ({
      ...prev,
      [seriesName]: !prev[seriesName],
    }));
  };

  const handlePrintAnalysis = () => {
    if (analysis.totalQuantitySold <= 0) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toastError('Pop-up was blocked. Please allow pop-ups to print the A4 analysis report.');
      return;
    }

    const expandedNames = Object.entries(expandedSeriesMap)
      .filter(([, isOpen]) => isOpen)
      .map(([name]) => name);

    const printDiscountSummary = resolvePrintExtraDiscountSummary({
      analysis,
      filters: {
        fromDate,
        toDate,
        publisherId: selectedPublisherId,
        publisherName: selectedPublisherObj?.name,
        seriesId: selectedSeriesId,
        seriesName: selectedSeriesObj?.name,
        targetClass: selectedClass,
        productId: selectedProductId,
        subAccountId: selectedSubAccountId,
      },
      historyList,
      pendingInputPercent: pctNum,
    });

    const html = buildCustomerSalesAnalysisPrintHtml({
      customerName: customer.shopName || customer.name,
      publisherName: resolvedScopePublisherName,
      seriesName: selectedSeriesObj?.name,
      className: selectedClass !== 'all' ? selectedClass : undefined,
      productTitle: selectedProductObj?.title,
      fromDate: formatDate(fromDate),
      toDate: formatDate(toDate),
      printedAtLabel: formatDateTime12(new Date().toISOString()),
      analysis,
      discountSummary: printDiscountSummary,
      isPublisherOnlySummaryMode,
      seriesRows: seriesSummaryRows,
      expandedSeriesNames: expandedNames,
    });

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      printWindow.print();
    }, 200);
  };

  const handleConfirmApply = async () => {
    setFormError(null);
    if (!hasSelectionCriteria) {
      setFormError('Please select a Publisher, Series, or Product first.');
      return;
    }
    if (analysis.totalQuantitySold <= 0 || analysis.netSaleAmount <= 0) {
      setFormError('No valid net sales exist for this selection to apply an extra discount.');
      return;
    }
    if (isNaN(pctNum) || pctNum <= 0 || pctNum > 100) {
      setFormError('Please enter a valid Extra Discount percentage between 0.01% and 100%.');
      return;
    }
    if (discountCalc.extraDiscountAmount <= 0) {
      setFormError('Calculated Extra Discount amount must be greater than PKR 0.');
      return;
    }

    setIsSubmitting(true);
    try {
      const allocations = allocateExtraDiscountAcrossLines(
        analysis.productLines,
        discountCalc.extraDiscountAmount
      );
      const selectedSub = customer.subAccounts?.find((s) => s.id === selectedSubAccountId);

      const res = await applyCustomerExtraDiscountTransaction(
        {
          adjustmentSessionId: sessionId,
          customerId: customer.id,
          subAccountId: selectedSub?.id,
          subAccountName: selectedSub?.name,
          publisherId: selectedPublisherId !== 'all' ? selectedPublisherId : selectedProductObj?.publisherId,
          publisherName: resolvedScopePublisherName,
          seriesId: selectedSeriesId !== 'all' ? selectedSeriesId : undefined,
          seriesName: selectedSeriesObj?.name,
          targetClass: selectedClass !== 'all' ? selectedClass : undefined,
          productId: selectedProductId !== 'all' ? selectedProductId : undefined,
          productTitle: selectedProductObj?.title,
          fromDate,
          toDate,
          totalQuantity: analysis.totalQuantitySold,
          grossSaleAmount: analysis.grossSaleAmount,
          originalDiscountAmount: analysis.originalDiscountAmount,
          originalNetSaleAmount: analysis.netSaleAmount,
          extraDiscountPercent: pctNum,
          extraDiscountAmount: discountCalc.extraDiscountAmount,
          totalDiscountAfterAdjustment: discountCalc.totalDiscountAfterAdjustment,
          finalNetSaleAmount: discountCalc.finalNetSaleAmount,
          matchedInvoiceNos: analysis.matchedInvoiceNos,
          allocations,
          adjustmentDate,
          notes: notes.trim() || undefined,
        },
        currentUser?.uid || 'admin',
        currentUser?.email || 'admin@sadiqbookagency.com'
      );

      if (res.wasDuplicateReplay) {
        toastSuccess('Extra discount adjustment was already recorded (duplicate prevented).');
      } else {
        toastSuccess(
          `Applied ${pctNum}% Extra Discount (${formatCurrency(discountCalc.extraDiscountAmount)}). Updated Khata balance: ${formatCurrency(res.newBalance)}.`
        );
      }

      // Reset form & generate fresh session key for any subsequent adjustment
      setExtraDiscountPercent('');
      setNotes('');
      setIsConfirming(false);
      setSessionId(createSessionKey(customer.id));

      const refreshedHistory = await getCustomerExtraDiscounts(customer.id);
      setHistoryList(refreshedHistory);
      await onAdjustmentApplied();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to apply extra discount adjustment.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <BarChart3 className="w-4 h-4 text-[#071F49]" />
            <span>Product / Series Sales Analysis &amp; Extra Discount</span>
          </h4>
          <p className="text-xs text-slate-500">
            Analyze net customer purchases by Publisher, Series, Class, or Product within a date range and grant extra discount credit safely.
          </p>
        </div>
        {isLoadingContext && (
          <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
            Loading sales history...
          </span>
        )}
      </div>

      {/* Step 1 & 2: Product / Series & Date Range Selection */}
      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {/* Publisher */}
          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              Publisher
            </label>
            <select
              value={selectedPublisherId}
              onChange={(e) => {
                setSelectedPublisherId(e.target.value);
                setSelectedSeriesId('all');
                setSelectedClass('all');
                setSelectedProductId('all');
                setExpandedSeriesMap({});
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
            >
              <option value="all">-- Select Publisher --</option>
              {publishers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {/* Series (Optional) */}
          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              Series (Optional)
            </label>
            <select
              value={selectedSeriesId}
              disabled={selectedPublisherId === 'all'}
              onChange={(e) => {
                setSelectedSeriesId(e.target.value);
                setSelectedClass('all');
                setSelectedProductId('all');
                setExpandedSeriesMap({});
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49] disabled:bg-slate-100 disabled:text-slate-400"
            >
              <option value="all">
                {selectedPublisherId === 'all' ? 'Select Publisher first' : 'All Series'}
              </option>
              {seriesList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          {/* Class (Optional) */}
          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              Class (Optional)
            </label>
            <select
              value={selectedClass}
              onChange={(e) => {
                setSelectedClass(e.target.value);
                setSelectedProductId('all');
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
            >
              <option value="all">All Classes</option>
              {availableClasses.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {/* Specific Product (Optional) */}
          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              Product (Optional)
            </label>
            <select
              value={selectedProductId}
              onChange={(e) => {
                setSelectedProductId(e.target.value);
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
            >
              <option value="all">All Products ({selectableProducts.length})</option>
              {selectableProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                  {p.targetClass ? ` (${p.targetClass})` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: Date Range & Optional Sub-Shop Scope */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-200/80">
          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
            />
          </div>

          <div>
            <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
              To Date
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setIsConfirming(false);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
            />
          </div>

          {customer.type === 'wholesaler' && (customer.subAccounts?.length || 0) > 0 && (
            <div>
              <label className="block text-[10.5px] font-bold uppercase text-slate-600 mb-1">
                Sub-Shop Filter (Optional)
              </label>
              <select
                value={selectedSubAccountId}
                onChange={(e) => {
                  setSelectedSubAccountId(e.target.value);
                  setIsConfirming(false);
                }}
                className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
              >
                <option value="all">All Customer Invoices (Combined)</option>
                {customer.subAccounts?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Step 3: Sales Analysis Result */}
      {!hasSelectionCriteria ? (
        <div className="p-6 text-center bg-white border border-slate-200 rounded-xl text-xs text-slate-500">
          Select a <strong>Publisher</strong>, <strong>Series</strong>, or <strong>Product</strong> above along with the date range to view customer sales analysis.
        </div>
      ) : analysis.totalQuantitySold === 0 ? (
        <div className="p-6 text-center bg-white border border-slate-200 rounded-xl space-y-1">
          <p className="text-xs font-bold text-slate-700">
            No matching sales found in the selected period
          </p>
          <p className="text-[11px] text-slate-500">
            Customer &ldquo;{customer.shopName || customer.name}&rdquo; has 0 net sold units for{' '}
            {resolvedScopePublisherName}
            {selectedSeriesObj?.name ? ` • ${selectedSeriesObj.name}` : ''}
            {selectedClass !== 'all' ? ` • ${selectedClass}` : ''}
            {selectedProductObj?.title ? ` • ${selectedProductObj.title}` : ''} between{' '}
            {formatDate(fromDate)} and {formatDate(toDate)}.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-4 py-2.5 bg-slate-100/80 border-b border-slate-200 flex items-center justify-between flex-wrap gap-2 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-[#071F49]">
                  {customer.shopName || customer.name}
                </span>
                <span className="text-slate-400">•</span>
                <span className="font-semibold text-slate-700">{resolvedScopePublisherName}</span>
                {selectedSeriesObj?.name && (
                  <>
                    <span className="text-slate-400">&rarr;</span>
                    <span className="font-semibold text-slate-700">{selectedSeriesObj.name}</span>
                  </>
                )}
                {selectedClass !== 'all' && (
                  <>
                    <span className="text-slate-400">&rarr;</span>
                    <span className="font-semibold text-slate-700">{selectedClass}</span>
                  </>
                )}
                {selectedProductObj?.title && (
                  <>
                    <span className="text-slate-400">&rarr;</span>
                    <span className="font-semibold text-indigo-800">{selectedProductObj.title}</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <span className="text-[11px] font-medium text-slate-600">
                  {formatDate(fromDate)} to {formatDate(toDate)} ({analysis.matchedInvoiceCount}{' '}
                  {analysis.matchedInvoiceCount === 1 ? 'invoice' : 'invoices'})
                </span>
                <button
                  type="button"
                  onClick={handlePrintAnalysis}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#071F49] hover:bg-[#0d3477] text-white text-[11px] font-bold rounded-lg transition shadow-xs cursor-pointer"
                  title="Print current Sales Analysis on A4 paper"
                >
                  <Printer className="w-3.5 h-3.5 text-[#F5B51B]" />
                  <span>Print</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="p-3.5">
                <span className="text-[10px] font-bold uppercase text-slate-500 block">
                  Total Quantity Sold
                </span>
                <span className="text-lg font-black text-[#071F49] font-mono">
                  {analysis.totalQuantitySold.toLocaleString()}
                </span>
              </div>
              <div className="p-3.5">
                <span className="text-[10px] font-bold uppercase text-slate-500 block">
                  Gross Sale Amount
                </span>
                <span className="text-lg font-black text-slate-800 font-mono">
                  {formatCurrency(analysis.grossSaleAmount)}
                </span>
              </div>
              <div className="p-3.5">
                <span className="text-[10px] font-bold uppercase text-slate-500 block">
                  Original Discount
                </span>
                <span className="text-lg font-black text-amber-700 font-mono">
                  {formatCurrency(analysis.originalDiscountAmount)}
                </span>
              </div>
              <div className="p-3.5 bg-blue-50/40">
                <span className="text-[10px] font-bold uppercase text-blue-900 block">
                  Net Sale Amount
                </span>
                <span className="text-lg font-black text-[#071F49] font-mono">
                  {formatCurrency(analysis.netSaleAmount)}
                </span>
              </div>
            </div>

            {/* Matched Breakdown: Series-wise Summary (Publisher-only) OR Product-wise Details */}
            {isPublisherOnlySummaryMode ? (
              seriesSummaryRows.length > 0 && (
                <div className="border-t border-slate-200 overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Series</th>
                        <th className="px-3 py-2 text-right">Total Quantity</th>
                        <th className="px-3 py-2 text-right">Gross Sale</th>
                        <th className="px-3 py-2 text-right">Original Discount</th>
                        <th className="px-3 py-2 text-right">Net Sale</th>
                        <th className="px-3 py-2 text-center w-28">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {seriesSummaryRows.map((serRow) => {
                        const isExpanded = Boolean(expandedSeriesMap[serRow.seriesName]);
                        return (
                          <React.Fragment key={serRow.seriesName}>
                            <tr className={`hover:bg-slate-50/60 ${isExpanded ? 'bg-blue-50/30' : ''}`}>
                              <td className="px-3 py-2 font-bold text-slate-900">
                                {serRow.seriesName}
                                <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                                  ({serRow.products.length} {serRow.products.length === 1 ? 'item' : 'items'})
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-bold text-slate-800">
                                {serRow.totalQuantity.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-700">
                                {formatCurrency(serRow.grossSaleAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-amber-700">
                                {formatCurrency(serRow.originalDiscountAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-bold text-[#071F49]">
                                {formatCurrency(serRow.netSaleAmount)}
                              </td>
                              <td className="px-3 py-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleToggleSeriesItems(serRow.seriesName)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-bold text-[#071F49] bg-slate-100 hover:bg-blue-100 border border-slate-200 rounded-md transition cursor-pointer"
                                >
                                  <span>{isExpanded ? 'Hide Items' : 'View Items'}</span>
                                  {isExpanded ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                </button>
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr>
                                <td colSpan={6} className="p-0 bg-slate-50/70 border-t border-slate-200">
                                  <div className="px-4 py-2 overflow-x-auto">
                                    <table className="w-full text-[11px] text-left bg-white border border-slate-200 rounded-lg overflow-hidden">
                                      <thead className="bg-slate-100/80 text-slate-600 uppercase font-semibold border-b border-slate-200">
                                        <tr>
                                          <th className="px-2.5 py-1.5">Product</th>
                                          <th className="px-2.5 py-1.5">Class</th>
                                          <th className="px-2.5 py-1.5 text-right">Quantity</th>
                                          <th className="px-2.5 py-1.5 text-right">Gross Sale</th>
                                          <th className="px-2.5 py-1.5 text-right">Original Discount</th>
                                          <th className="px-2.5 py-1.5 text-right">Applied Discount %</th>
                                          <th className="px-2.5 py-1.5 text-right">Net Sale</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100">
                                        {serRow.products.map((prod) => (
                                          <tr key={prod.productId} className="hover:bg-slate-50/50">
                                            <td className="px-2.5 py-1.5 font-medium text-slate-800">
                                              {prod.productTitle}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-slate-500">
                                              {prod.targetClass || '—'}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right font-mono font-bold text-slate-800">
                                              {prod.netQuantity}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right font-mono text-slate-600">
                                              {formatCurrency(prod.grossSaleAmount)}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right font-mono text-amber-700">
                                              {formatCurrency(prod.originalDiscountAmount)}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right font-mono font-semibold text-indigo-700">
                                              {prod.appliedDiscountLabel || '0%'}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right font-mono font-bold text-[#071F49]">
                                              {formatCurrency(prod.netSaleAmount)}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              analysis.productLines.length > 0 && (
                <div className="border-t border-slate-200 max-h-56 overflow-y-auto overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase font-semibold sticky top-0 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-1.5">Product</th>
                        <th className="px-3 py-1.5">Series / Class</th>
                        <th className="px-3 py-1.5 text-right">Quantity</th>
                        <th className="px-3 py-1.5 text-right">Gross Sale</th>
                        <th className="px-3 py-1.5 text-right">Original Discount</th>
                        <th className="px-3 py-1.5 text-right">Applied Discount %</th>
                        <th className="px-3 py-1.5 text-right">Net Sale</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {analysis.productLines.map((line) => (
                        <tr key={line.productId} className="hover:bg-slate-50/60">
                          <td className="px-3 py-1.5 font-medium text-slate-800">
                            {line.productTitle}
                          </td>
                          <td className="px-3 py-1.5 text-slate-500">
                            {[line.seriesName, line.targetClass].filter(Boolean).join(' • ')}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-bold text-slate-800">
                            {line.netQuantity}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono text-slate-600">
                            {formatCurrency(line.grossSaleAmount)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono text-amber-700">
                            {formatCurrency(line.originalDiscountAmount)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-semibold text-indigo-700">
                            {line.appliedDiscountLabel || '0%'}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-bold text-[#071F49]">
                            {formatCurrency(line.netSaleAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>

          {/* Step 4: Apply Extra Discount */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5 shadow-xs">
            <div className="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-100">
              <h5 className="text-xs font-bold uppercase tracking-wider text-[#071F49] flex items-center gap-1.5">
                <Percent className="w-3.5 h-3.5 text-[#F5B51B]" />
                <span>Apply Extra Discount</span>
              </h5>
              <span className="text-[11px] text-slate-500">
                Original invoice discounts &amp; history remain untouched
              </span>
            </div>

            {formError && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Extra Discount % *
                </label>
                <input
                  type="number"
                  min="0.01"
                  max="100"
                  step="any"
                  placeholder="e.g. 5"
                  value={extraDiscountPercent}
                  onChange={(e) => {
                    setExtraDiscountPercent(e.target.value);
                    setIsConfirming(false);
                    setFormError(null);
                  }}
                  className="w-full px-3 py-2 text-xs font-mono font-bold text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Adjustment Date
                </label>
                <input
                  type="date"
                  value={adjustmentDate}
                  onChange={(e) => {
                    setAdjustmentDate(e.target.value);
                    setIsConfirming(false);
                  }}
                  className="w-full px-3 py-2 text-xs font-medium text-slate-800 border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Remarks / Notes (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Monthly series target bonus"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 text-xs text-slate-800 border border-slate-300 rounded-lg focus:outline-none focus:border-[#071F49]"
                />
              </div>
            </div>

            {/* Calculation Summary distinguishing Original vs Extra Discount + Khata Impact */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">1. Original Invoice Discount:</span>
                  <span className="font-mono font-semibold text-slate-800">
                    {formatCurrency(discountCalc.originalDiscountAmount)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">
                    2. Additional Extra Discount ({discountCalc.extraDiscountPercent}%):
                  </span>
                  <span className="font-mono font-bold text-emerald-700">
                    {formatCurrency(discountCalc.extraDiscountAmount)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-slate-200">
                  <span className="font-bold text-slate-800">3. Total Discount After Adjustment:</span>
                  <span className="font-mono font-bold text-amber-800">
                    {formatCurrency(discountCalc.totalDiscountAfterAdjustment)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-slate-200">
                  <span className="font-bold text-[#071F49]">Final Net Sale Amount:</span>
                  <span className="font-mono font-black text-[#071F49]">
                    {formatCurrency(discountCalc.finalNetSaleAmount)}
                  </span>
                </div>
              </div>

              <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Current Customer Khata Balance:</span>
                  <span className="font-mono font-bold text-slate-900">
                    {formatCurrency(currentCustomerBal)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Approved Extra Discount Credit:</span>
                  <span className="font-mono font-bold text-emerald-700">
                    - {formatCurrency(discountCalc.extraDiscountAmount)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-blue-200">
                  <span className="font-bold text-[#071F49]">New Khata Balance After Adjustment:</span>
                  <span
                    className={`font-mono font-black ${
                      postAdjustmentCustomerBal > 0
                        ? 'text-rose-700'
                        : postAdjustmentCustomerBal < 0
                        ? 'text-sky-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatCurrency(postAdjustmentCustomerBal)}
                    {postAdjustmentCustomerBal < 0 ? ' (Advance)' : ''}
                  </span>
                </div>
                <p className="text-[10.5px] text-slate-500 pt-1">
                  Updates Customer Ledger, Shop Net Sales / P&amp;L, and Publisher Analytics without affecting Cash/Bank drawer or stock.
                </p>
              </div>
            </div>

            {/* Confirmation Controls */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              {!isConfirming ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={pctNum <= 0 || pctNum > 100 || discountCalc.extraDiscountAmount <= 0 || isSubmitting}
                  onClick={() => {
                    setFormError(null);
                    setIsConfirming(true);
                  }}
                >
                  Apply Extra Discount ({formatCurrency(discountCalc.extraDiscountAmount)})
                </Button>
              ) : (
                <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 bg-amber-50 border border-amber-300 rounded-xl">
                  <span className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-amber-700 shrink-0" />
                    Confirm {pctNum}% extra discount credit of {formatCurrency(discountCalc.extraDiscountAmount)} for{' '}
                    {customer.shopName || customer.name}?
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => setIsConfirming(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="gold"
                      size="sm"
                      isLoading={isSubmitting}
                      leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                      onClick={handleConfirmApply}
                    >
                      Confirm &amp; Save Adjustment
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Step 5: Extra Discount Adjustment History */}
      <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <h5 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-[#071F49]" />
            <span>Extra Discount Adjustment History ({historyList.length})</span>
          </h5>
          <span className="text-[11px] text-slate-500 flex items-center gap-1">
            <FileText className="w-3 h-3" />
            Immutable Audit Record
          </span>
        </div>

        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-[11px] text-left">
            <thead className="bg-slate-100/70 text-slate-600 uppercase font-semibold sticky top-0 border-b border-slate-200">
              <tr>
                <th className="px-3 py-2">Date / Ref</th>
                <th className="px-3 py-2">Customer &amp; Scope</th>
                <th className="px-3 py-2">Period</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Orig. Gross / Disc</th>
                <th className="px-3 py-2 text-right">Extra Disc</th>
                <th className="px-3 py-2 text-right">Final Net</th>
                <th className="px-3 py-2">Created By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {historyList.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-6 text-slate-400">
                    No extra discount adjustments recorded for this customer yet.
                  </td>
                </tr>
              ) : (
                historyList.map((adj) => (
                  <tr key={adj.id} className="hover:bg-slate-50/50">
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="font-mono font-bold text-[#071F49] block">
                        {adj.adjustmentNo}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {formatDate(adj.adjustmentDate)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-900 block">
                        {adj.customerName}
                        {adj.subAccountName ? ` (${adj.subAccountName})` : ''}
                      </span>
                      <span className="text-[10.5px] text-slate-600 block">
                        {[adj.publisherName, adj.seriesName, adj.targetClass, adj.productTitle]
                          .filter(Boolean)
                          .join(' • ')}
                      </span>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                      {formatDate(adj.fromDate)} &rarr; {formatDate(adj.toDate)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-slate-800">
                      {adj.totalQuantity}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      <span className="block text-slate-800">{formatCurrency(adj.grossSaleAmount)}</span>
                      <span className="text-[10px] text-amber-700">
                        Disc: {formatCurrency(adj.originalDiscountAmount)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      <span className="font-bold text-emerald-700 block">
                        {formatCurrency(adj.extraDiscountAmount)}
                      </span>
                      <span className="text-[10px] text-slate-500">{adj.extraDiscountPercent}%</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-[#071F49]">
                      {formatCurrency(adj.finalNetSaleAmount)}
                    </td>
                    <td className="px-3 py-2 text-[10.5px] text-slate-500">
                      {adj.createdByEmail}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
