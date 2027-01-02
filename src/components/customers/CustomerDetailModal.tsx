import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Building2,
  Phone,
  MapPin,
  Wallet,
  Percent,
  Plus,
  Trash2,
  FileText,
  CreditCard,
  AlertTriangle,
  Receipt,
  User,
  Calendar,
  Clock,
  Printer,
  Globe,
  ExternalLink,
  Copy,
  Check,
  RefreshCw,
  Edit2,
  Package,
  BarChart3,
} from 'lucide-react';
import { WhatsAppIcon } from '../common/WhatsAppIcon';
import { Modal } from '../common/Modal';
import { Input } from '../common/Input';
import { Badge } from '../common/Badge';
import { Button } from '../common/Button';
import { WhatsAppMessageModal } from '../common/WhatsAppMessageModal';
import { A4InvoiceModal } from '../pos/A4InvoiceModal';
import {
  buildOutstandingBalanceWhatsAppMessage,
  buildAccountStatementWhatsAppMessage,
  buildInvoiceWhatsAppMessage,
} from '../../utils/whatsappTemplates';
import {
  syncCustomerPortal,
  buildCustomerPortalWhatsAppMessage,
} from '../../services/customerPortalService';
import {
  addCustomerSubAccount,
  updateCustomerSubAccount,
  deleteCustomerSubAccount,
  getCustomerById,
} from '../../services/customerService';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import type {
  CustomerDocument,
  CustomerSubAccount,
  CustomerDiscountDocument,
  CustomerLedgerDocument,
  SaleDocument,
} from '../../types/database';
import {
  getCustomerDiscountsPaginated,
  deleteCustomerProductDiscount,
} from '../../services/discountService';
import {
  getCustomerAccountingDetails,
  type CustomerInvoiceFifoItem,
} from '../../services/dueDateService';
import {
  updateSaleInvoiceTransaction,
  type UpdateSaleInvoiceItemInput,
} from '../../services/saleService';
import { getProductsPaginated } from '../../services/productService';
import type { ProductDocument } from '../../types/database';
import { EditDueDateModal } from '../sales/EditDueDateModal';
import { CustomerBillModal } from './CustomerBillModal';
import { CustomerExtraDiscountTab } from './CustomerExtraDiscountTab';
import { formatCurrency, formatDate, formatDateTime12, getInvoiceBusinessDate } from '../../utils/formatters';
import {
  doesSaleBelongToSubAccount,
  isSaleAssignedToAnySubAccount,
  type SubAccountAccountingSummary,
} from '../../utils/subAccountHelpers';
import {
  computePreviewPaymentAmounts,
  resolveInitialPaymentTreatment,
  type InvoicePaymentTreatment,
} from '../../utils/invoiceEditHelpers';
import { buildCustomerLedgerPrintHtml } from '../../utils/customerLedgerPrintHelpers';
import { shouldShowItemDiscountPercentage } from '../../utils/invoiceDiscountDisplay';

export interface CustomerDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: CustomerDocument | null;
  onOpenPaymentModal: (customer: CustomerDocument, subAccountId?: string) => void;
  onOpenDiscountModal: (customer: CustomerDocument, discount?: CustomerDiscountDocument) => void;
  onDelete?: (customer: CustomerDocument) => void;
}

export const CustomerDetailModal: React.FC<CustomerDetailModalProps> = ({
  isOpen,
  onClose,
  customer,
  onOpenPaymentModal,
  onOpenDiscountModal,
  onDelete,
}) => {
  const { isAdmin, currentUser } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();
  const [activeTab, setActiveTab] = useState<'overview' | 'sub_accounts' | 'discounts' | 'extra_discount' | 'invoices' | 'ledger'>('overview');
  const [discounts, setDiscounts] = useState<CustomerDiscountDocument[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<CustomerLedgerDocument[]>([]);
  const [invoices, setInvoices] = useState<CustomerInvoiceFifoItem[]>([]);
  const [liveCustomer, setLiveCustomer] = useState<CustomerDocument | null>(null);
  const [subAccountSummaries, setSubAccountSummaries] = useState<Map<string, SubAccountAccountingSummary>>(new Map());
  const [ledgerSubAccountFilter, setLedgerSubAccountFilter] = useState<string>('all');
  const [invoiceFilter, setInvoiceFilter] = useState<'all_outstanding' | 'due_soon' | 'overdue' | 'paid'>('all_outstanding');
  const [subAccountFilter, setSubAccountFilter] = useState<string>('all');
  const [editingDueDateSale, setEditingDueDateSale] = useState<SaleDocument | null>(null);
  const [isBillModalOpen, setIsBillModalOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [deletingDiscountId, setDeletingDiscountId] = useState<string | null>(null);
  const [copiedPortal, setCopiedPortal] = useState(false);
  const [isSyncingPortal, setIsSyncingPortal] = useState(false);

  // Sub-Accounts management state
  const [isAddSubModalOpen, setIsAddSubModalOpen] = useState(false);
  const [subName, setSubName] = useState('');
  const [subContact, setSubContact] = useState('');
  const [subPhone, setSubPhone] = useState('');
  const [subCity, setSubCity] = useState('');
  const [subOpeningBalance, setSubOpeningBalance] = useState<number | ''>(0);
  const [isSavingSub, setIsSavingSub] = useState(false);
  const [deletingSubId, setDeletingSubId] = useState<string | null>(null);

  // Edit Sub-Shop Profile state
  const [editingSubAccount, setEditingSubAccount] = useState<CustomerSubAccount | null>(null);
  const [editSubName, setEditSubName] = useState('');
  const [editSubContact, setEditSubContact] = useState('');
  const [editSubPhone, setEditSubPhone] = useState('');
  const [editSubAddress, setEditSubAddress] = useState('');
  const [editSubCity, setEditSubCity] = useState('');
  const [isUpdatingSub, setIsUpdatingSub] = useState(false);
  const [editSubError, setEditSubError] = useState<string | null>(null);

  const handleOpenEditSubAccount = (sub: CustomerSubAccount) => {
    setEditingSubAccount(sub);
    setEditSubName(sub.name || '');
    setEditSubContact(sub.contactPerson || '');
    setEditSubPhone(sub.phone || '');
    setEditSubAddress(sub.address || '');
    setEditSubCity(sub.city || '');
    setEditSubError(null);
  };

  const handleUpdateSubAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer || !editingSubAccount) return;
    if (!editSubName.trim()) {
      setEditSubError('Sub-Shop / Business name is required.');
      return;
    }

    setIsUpdatingSub(true);
    setEditSubError(null);
    try {
      const activeUid = currentUser?.uid || 'admin';
      const activeEmail = currentUser?.email || 'admin@sadiqbookagency.com';
      const updatedSub = await updateCustomerSubAccount(
        customer.id,
        editingSubAccount.id,
        {
          name: editSubName.trim(),
          contactPerson: editSubContact,
          phone: editSubPhone,
          address: editSubAddress,
          city: editSubCity,
        },
        activeUid,
        activeEmail
      );

      const syncSubList = (list?: CustomerSubAccount[]) =>
        (list || []).map((s) => (s.id === updatedSub.id ? updatedSub : s));

      customer.subAccounts = syncSubList(customer.subAccounts);
      setLiveCustomer((prev) =>
        prev ? { ...prev, subAccounts: syncSubList(prev.subAccounts) } : prev
      );
      await loadCustomerDetails();
      toastSuccess(`Sub-shop "${updatedSub.name}" profile updated.`);
      setEditingSubAccount(null);
    } catch (err: any) {
      setEditSubError(err?.message || 'Failed to update sub-shop profile.');
    } finally {
      setIsUpdatingSub(false);
    }
  };

  const handleAddSubAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer || !subName.trim()) return;
    setIsSavingSub(true);
    try {
      const activeUid = currentUser?.uid || 'admin';
      const activeEmail = currentUser?.email || 'admin@sadiqbookagency.com';
      const openingVal = subOpeningBalance !== '' ? Number(subOpeningBalance) || 0 : 0;
      const newSub = await addCustomerSubAccount(
        customer.id,
        {
          name: subName.trim(),
          contactPerson: subContact.trim() || undefined,
          phone: subPhone.trim() || undefined,
          city: subCity.trim() || undefined,
          openingBalance: openingVal,
        },
        activeUid,
        activeEmail
      );
      if (!customer.subAccounts) customer.subAccounts = [];
      customer.subAccounts.push(newSub);
      if (openingVal !== 0) {
        customer.currentBalance = Math.round(((Number(customer.currentBalance) || 0) + openingVal) * 100) / 100;
        await loadCustomerDetails();
      }
      toastSuccess(
        openingVal !== 0
          ? `Sub-shop "${newSub.name}" added with Paper Khata opening balance (${formatCurrency(openingVal)}).`
          : `Sub-shop "${newSub.name}" added successfully.`
      );
      setIsAddSubModalOpen(false);
      setSubName('');
      setSubContact('');
      setSubPhone('');
      setSubCity('');
      setSubOpeningBalance(0);
    } catch (err: any) {
      toastError(err?.message || 'Failed to add sub-shop');
    } finally {
      setIsSavingSub(false);
    }
  };

  const handleDeleteSubAccount = async (subId: string, subShopName: string) => {
    if (!customer) return;
    if (!window.confirm(`Are you sure you want to remove sub-shop "${subShopName}"? All historical invoices will remain safely intact in the database.`)) {
      return;
    }
    setDeletingSubId(subId);
    try {
      const activeUid = currentUser?.uid || 'admin';
      const activeEmail = currentUser?.email || 'admin@sadiqbookagency.com';
      await deleteCustomerSubAccount(customer.id, subId, activeUid, activeEmail);
      customer.subAccounts = (customer.subAccounts || []).filter((s) => s.id !== subId);
      if (subAccountFilter === subId) {
        setSubAccountFilter('all');
      }
      toastSuccess(`Sub-shop "${subShopName}" removed.`);
    } catch (err: any) {
      toastError(err?.message || 'Failed to remove sub-shop');
    } finally {
      setDeletingSubId(null);
    }
  };

  // WhatsApp & Invoice Share State
  const [isWhatsAppModalOpen, setIsWhatsAppModalOpen] = useState(false);
  const [whatsAppMessageType, setWhatsAppMessageType] = useState<'outstanding_balance' | 'account_statement' | 'invoice'>('outstanding_balance');
  const [selectedInvoiceForA4, setSelectedInvoiceForA4] = useState<SaleDocument | null>(null);
  const [selectedInvoiceForWhatsApp, setSelectedInvoiceForWhatsApp] = useState<SaleDocument | null>(null);

  // Edit Invoice Sub-Shop & Details State
  const [editingInvoiceSale, setEditingInvoiceSale] = useState<SaleDocument | null>(null);
  const [editSubAccountId, setEditSubAccountId] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editDueDate, setEditDueDate] = useState<string>('');
  const [editReason, setEditReason] = useState<string>('');
  const [editPaymentTreatment, setEditPaymentTreatment] = useState<InvoicePaymentTreatment>('paid');
  const [editPaidMode, setEditPaidMode] = useState<'cash' | 'bank_transfer'>('cash');
  const [confirmPaymentChange, setConfirmPaymentChange] = useState<boolean>(false);
  const [editItems, setEditItems] = useState<UpdateSaleInvoiceItemInput[]>([]);
  const [allocatedPaymentsForEdit, setAllocatedPaymentsForEdit] = useState<number>(0);
  const [isSavingInvoiceEdit, setIsSavingInvoiceEdit] = useState<boolean>(false);
  const [editItemError, setEditItemError] = useState<string | null>(null);

  // Product Search state for adding new items during invoice edit
  const [isAddingItemToEdit, setIsAddingItemToEdit] = useState(false);
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [searchedProducts, setSearchedProducts] = useState<ProductDocument[]>([]);
  const [isSearchingProducts, setIsSearchingProducts] = useState(false);

  // Inline Add New Sub-Shop inside Edit Invoice Modal
  const [isAddingNewSubInline, setIsAddingNewSubInline] = useState(false);
  const [inlineSubName, setInlineSubName] = useState('');
  const [inlineSubContact, setInlineSubContact] = useState('');
  const [inlineSubPhone, setInlineSubPhone] = useState('');
  const [inlineSubCity, setInlineSubCity] = useState('');
  const [inlineSubOpeningBalance, setInlineSubOpeningBalance] = useState<number | ''>(0);
  const [isSavingInlineSub, setIsSavingInlineSub] = useState(false);

  const handleOpenEditInvoice = (sale: SaleDocument) => {
    setEditingInvoiceSale(sale);
    setEditSubAccountId(sale.subAccountId || '');
    setEditNotes(sale.notes || '');
    setEditDueDate(sale.dueDate || '');
    setEditReason('');
    setEditPaymentTreatment(resolveInitialPaymentTreatment(sale));
    setEditPaidMode(sale.paymentMethod === 'bank_transfer' ? 'bank_transfer' : 'cash');
    setConfirmPaymentChange(false);
    setIsAddingNewSubInline(false);
    setInlineSubName('');
    setInlineSubContact('');
    setInlineSubPhone('');
    setInlineSubCity('');
    setInlineSubOpeningBalance(0);
    setEditItemError(null);
    setIsAddingItemToEdit(false);
    setProductSearchTerm('');
    setSearchedProducts([]);

    // Populate editable items from original sale items
    const mapped: UpdateSaleInvoiceItemInput[] = (sale.items || []).map((it) => {
      const unitP = Number(it.unitPrice) || 0;
      const q = Number(it.quantity) || 1;
      const pubD = (it as any).publisherDiscountPercent !== undefined
        ? Number((it as any).publisherDiscountPercent)
        : (it.discountRate !== undefined ? Number(it.discountRate) : (Number((it as any).discountPercent) || 0));
      const lineD = (it as any).lineDiscount !== undefined
        ? Number((it as any).lineDiscount)
        : (it.discountAmount !== undefined ? Number(it.discountAmount) * q : Math.round(unitP * (pubD / 100) * q * 100) / 100);
      const totalP = (it as any).totalPrice !== undefined
        ? Number((it as any).totalPrice)
        : (it.lineTotal !== undefined ? Number(it.lineTotal) : Math.max(0, Math.round((q * unitP - lineD) * 100) / 100));

      return {
        productId: it.productId,
        productName: it.productName,
        sku: it.sku,
        classification: it.classification,
        isDiscountEligible: it.isDiscountEligible,
        publisherName: it.publisherName,
        seriesName: it.seriesName,
        targetClass: it.targetClass,
        quantity: q,
        unitPrice: unitP,
        originalPrice: it.originalPrice ?? unitP,
        publisherDiscountPercent: pubD,
        lineDiscount: lineD,
        totalPrice: totalP,
      };
    });
    setEditItems(mapped);

    // Look up allocated payments from FIFO invoice calculation
    const matchedFifo = invoices.find(
      (inv) => inv.sale.id === sale.id || inv.sale.invoiceNo === sale.invoiceNo
    );
    const paidSoFar = matchedFifo?.allocatedPayments !== undefined
      ? matchedFifo.allocatedPayments
      : (sale.paymentApplied || 0);
    setAllocatedPaymentsForEdit(paidSoFar);
  };

  // Dynamic calculations for edited invoice items
  const initialEditTreatment = resolveInitialPaymentTreatment(editingInvoiceSale);
  const isEditTreatmentChanged = Boolean(editingInvoiceSale && editPaymentTreatment !== initialEditTreatment);

  const { editSubtotal, editTotalDiscount, editGrandTotal, isBelowPaidAmount, previewEditPaid, previewEditRemaining } = useMemo(() => {
    let sub = 0;
    let disc = 0;
    let grand = 0;

    for (const it of editItems) {
      const lineSub = Number(it.quantity) * Number(it.unitPrice);
      const lineDisc = Number(it.lineDiscount) || 0;
      const lineTotal = Number(it.totalPrice);
      sub += lineSub;
      disc += lineDisc;
      grand += lineTotal;
    }

    const roundedGrand = Math.round(grand * 100) / 100;
    const isBelow = !isEditTreatmentChanged && roundedGrand < allocatedPaymentsForEdit;
    const { previewPaid, previewRemaining } = computePreviewPaymentAmounts(
      editPaymentTreatment,
      initialEditTreatment,
      roundedGrand,
      allocatedPaymentsForEdit
    );

    return {
      editSubtotal: Math.round(sub * 100) / 100,
      editTotalDiscount: Math.round(disc * 100) / 100,
      editGrandTotal: roundedGrand,
      isBelowPaidAmount: isBelow,
      previewEditPaid: previewPaid,
      previewEditRemaining: previewRemaining,
    };
  }, [editItems, allocatedPaymentsForEdit, editPaymentTreatment, initialEditTreatment, isEditTreatmentChanged]);

  const handleItemFieldChange = (
    index: number,
    field: 'quantity' | 'unitPrice' | 'publisherDiscountPercent' | 'lineDiscount',
    value: number
  ) => {
    setEditItems((prev) => {
      const next = [...prev];
      const cur = { ...next[index] };

      if (field === 'quantity') {
        cur.quantity = Math.max(1, value);
      } else if (field === 'unitPrice') {
        cur.unitPrice = Math.max(0, value);
      } else if (field === 'publisherDiscountPercent') {
        cur.publisherDiscountPercent = Math.max(0, Math.min(100, value));
      } else if (field === 'lineDiscount') {
        cur.lineDiscount = Math.max(0, value);
      }

      // Recompute line discount and total
      const mrp = cur.unitPrice || 0;
      const qty = cur.quantity || 0;
      const pubDisc = cur.publisherDiscountPercent || 0;

      if (field !== 'lineDiscount') {
        cur.lineDiscount = Math.round(mrp * (pubDisc / 100) * qty * 100) / 100;
      }
      cur.totalPrice = Math.max(0, Math.round((qty * mrp - (cur.lineDiscount || 0)) * 100) / 100);

      next[index] = cur;
      return next;
    });
  };

  const handleRemoveItemFromEdit = (index: number) => {
    if (editItems.length <= 1) {
      setEditItemError('An invoice must contain at least one product item.');
      return;
    }
    setEditItems((prev) => prev.filter((_, i) => i !== index));
    setEditItemError(null);
  };

  const handleSearchProductsForEdit = async (queryTerm: string) => {
    setProductSearchTerm(queryTerm);
    if (!queryTerm.trim()) {
      setSearchedProducts([]);
      return;
    }
    setIsSearchingProducts(true);
    try {
      const res = await getProductsPaginated({
        searchTerm: queryTerm.trim(),
        status: 'active',
      });
      setSearchedProducts(res.products);
    } catch (err) {
      console.warn('Failed to search products:', err);
      setSearchedProducts([]);
    } finally {
      setIsSearchingProducts(false);
    }
  };

  const handleSelectProductToAddToEdit = (prod: ProductDocument) => {
    const existingIdx = editItems.findIndex((it) => it.productId === prod.id);
    if (existingIdx >= 0) {
      handleItemFieldChange(existingIdx, 'quantity', editItems[existingIdx].quantity + 1);
    } else {
      const mrp = prod.retailPrice || prod.costPrice || 0;
      const pubDisc = prod.publisherDiscountPercent || 0;
      const lineDisc = Math.round(mrp * (pubDisc / 100) * 1 * 100) / 100;
      const totalPrice = Math.max(0, Math.round((1 * mrp - lineDisc) * 100) / 100);

      setEditItems((prev) => [
        ...prev,
        {
          productId: prod.id,
          productName: prod.title,
          sku: prod.sku,
          classification: prod.classification,
          isDiscountEligible: prod.classification === 'book',
          quantity: 1,
          unitPrice: mrp,
          originalPrice: mrp,
          publisherDiscountPercent: pubDisc,
          lineDiscount: lineDisc,
          totalPrice,
        },
      ]);
    }
    setIsAddingItemToEdit(false);
    setProductSearchTerm('');
    setSearchedProducts([]);
  };

  const handleSaveInvoiceEdit = async () => {
    if (!editingInvoiceSale || !customer) return;
    if (editItems.length === 0) {
      setEditItemError('An invoice must contain at least one product item.');
      return;
    }
    if (isBelowPaidAmount) {
      setEditItemError(
        `The updated invoice total (PKR ${editGrandTotal.toFixed(2)}) cannot be less than the payments already recorded for this invoice (PKR ${allocatedPaymentsForEdit.toFixed(2)}).`
      );
      return;
    }
    if (isEditTreatmentChanged && !confirmPaymentChange) {
      setEditItemError('Please check the confirmation box before changing Paid / Add to Khata payment treatment.');
      return;
    }
    if (isEditTreatmentChanged && !editReason.trim()) {
      setEditItemError('Please enter a reason for changing the invoice payment treatment.');
      return;
    }

    setIsSavingInvoiceEdit(true);
    setEditItemError(null);

    try {
      const selectedSub = customer.subAccounts?.find((s) => s.id === editSubAccountId);
      const newSubAccountId = selectedSub ? selectedSub.id : (editSubAccountId === '' ? '' : undefined);
      const newSubAccountName = selectedSub ? selectedSub.name : (editSubAccountId === '' ? '' : undefined);

      await updateSaleInvoiceTransaction({
        saleId: editingInvoiceSale.id,
        invoiceNo: editingInvoiceSale.invoiceNo,
        customerId: customer.id,
        items: editItems,
        subtotal: editSubtotal,
        totalDiscount: editTotalDiscount,
        grandTotal: editGrandTotal,
        subAccountId: newSubAccountId,
        subAccountName: newSubAccountName,
        dueDate: editDueDate,
        notes: editNotes,
        reason: editReason.trim() || undefined,
        paymentTreatment: isEditTreatmentChanged ? editPaymentTreatment : 'keep',
        paidPaymentMode: editPaymentTreatment === 'paid' ? editPaidMode : undefined,
        userId: currentUser?.uid || 'admin',
        userEmail: currentUser?.email || 'admin@sadiqbookagency.com',
      });

      toastSuccess(`Invoice #${editingInvoiceSale.invoiceNo} successfully updated! Khata ledger and stock synchronized.`);
      setEditingInvoiceSale(null);

      // Reload customer details and invoices
      await loadCustomerDetails();
    } catch (err: any) {
      setEditItemError(err?.message || 'Failed to update invoice details');
      toastError(err?.message || 'Failed to update invoice details');
    } finally {
      setIsSavingInvoiceEdit(false);
    }
  };

  const handleAddInlineSubAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer || !inlineSubName.trim()) {
      toastError('Sub-Shop Name is required.');
      return;
    }
    setIsSavingInlineSub(true);
    try {
      const activeUid = currentUser?.uid || 'admin';
      const activeEmail = currentUser?.email || 'admin@sadiqbookagency.com';
      const openingVal = inlineSubOpeningBalance !== '' ? Number(inlineSubOpeningBalance) || 0 : 0;
      const newSub = await addCustomerSubAccount(
        customer.id,
        {
          name: inlineSubName.trim(),
          contactPerson: inlineSubContact.trim() || undefined,
          phone: inlineSubPhone.trim() || undefined,
          city: inlineSubCity.trim() || undefined,
          openingBalance: openingVal,
        },
        activeUid,
        activeEmail
      );
      if (!customer.subAccounts) customer.subAccounts = [];
      customer.subAccounts.push(newSub);
      if (openingVal !== 0) {
        customer.currentBalance = Math.round(((Number(customer.currentBalance) || 0) + openingVal) * 100) / 100;
        await loadCustomerDetails();
      }
      setEditSubAccountId(newSub.id);
      setIsAddingNewSubInline(false);
      setInlineSubName('');
      setInlineSubContact('');
      setInlineSubPhone('');
      setInlineSubCity('');
      setInlineSubOpeningBalance(0);
      toastSuccess(`Sub-shop "${newSub.name}" added and assigned.`);
    } catch (err: any) {
      toastError(err?.message || 'Failed to add sub-shop');
    } finally {
      setIsSavingInlineSub(false);
    }
  };

  const handleSharePortalWhatsApp = () => {
    if (!customer) return;
    const url = `${window.location.origin}/khata/${customer.portalCode || 'wh-' + customer.id.slice(0, 8)}`;
    const msg = buildCustomerPortalWhatsAppMessage({
      customer,
      portalUrl: url,
    });
    const phone = customer.phone ? customer.phone.replace(/[^0-9]/g, '') : '';
    const cleanPhone = phone.startsWith('0') ? '92' + phone.slice(1) : phone;
    const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank');
  };

  const handleSyncPortal = async () => {
    if (!customer) return;
    setIsSyncingPortal(true);
    try {
      await syncCustomerPortal(customer.id);
      toastSuccess('Khata portal synchronized with latest invoices and ledger!');
    } catch (err: any) {
      toastError(err?.message || 'Failed to sync Khata portal');
    } finally {
      setIsSyncingPortal(false);
    }
  };

  const handleOpenWhatsApp = (type: 'outstanding_balance' | 'account_statement') => {
    setSelectedInvoiceForWhatsApp(null);
    setWhatsAppMessageType(type);
    setIsWhatsAppModalOpen(true);
  };

  const handleShareInvoice = (sale: SaleDocument) => {
    setSelectedInvoiceForWhatsApp(sale);
    setWhatsAppMessageType('invoice');
    setIsWhatsAppModalOpen(true);
  };

  const loadCustomerDetails = useCallback(async () => {
    if (!customer) return;
    setLoadingData(true);
    try {
      const freshCustomer = (await getCustomerById(customer.id).catch(() => null)) || customer;
      setLiveCustomer(freshCustomer);
      const [discRes, acctDetails] = await Promise.all([
        getCustomerDiscountsPaginated(customer.id, null, 50),
        getCustomerAccountingDetails(
          customer.id,
          Number(freshCustomer.currentBalance) || 0,
          freshCustomer.subAccounts || []
        ),
      ]);
      setDiscounts(discRes.discounts);
      setLedgerEntries(acctDetails.ledgerEntries);
      setInvoices(acctDetails.invoices);
      setSubAccountSummaries(acctDetails.subAccountSummaries);
    } catch (err) {
      console.error('Failed to load customer details:', err);
    } finally {
      setLoadingData(false);
    }
  }, [customer]);

  useEffect(() => {
    if (isOpen && customer) {
      setLiveCustomer(customer);
      setActiveTab('overview');
      setSubAccountFilter('all');
      setLedgerSubAccountFilter('all');
      setInvoiceFilter('all_outstanding');
      setEditingSubAccount(null);
      setEditSubError(null);
      loadCustomerDetails();
    }
  }, [isOpen, customer, loadCustomerDetails]);

  if (!customer) return null;

  const activeCustomer = liveCustomer || customer;
  const currentBal = activeCustomer.currentBalance || 0;
  const creditLimit = activeCustomer.creditLimit || 0;
  const creditUsagePct = creditLimit > 0 ? Math.round((Math.max(0, currentBal) / creditLimit) * 100) : 0;
  const isOverCreditLimit = creditLimit > 0 && currentBal > creditLimit;

  const filteredInvoices = invoices.filter((inv) => {
    const allSubs = activeCustomer.subAccounts || [];
    if (subAccountFilter !== 'all') {
      if (subAccountFilter === 'direct') {
        if (isSaleAssignedToAnySubAccount(inv.sale, allSubs)) return false;
      } else {
        const targetSub = allSubs.find((s) => s.id === subAccountFilter);
        const matchesSub = targetSub
          ? doesSaleBelongToSubAccount(inv.sale, targetSub, allSubs)
          : inv.sale.subAccountId === subAccountFilter;
        if (!matchesSub) return false;
      }
    }
    if (invoiceFilter === 'all_outstanding') return inv.remainingBalance > 0;
    if (invoiceFilter === 'due_soon') return inv.remainingBalance > 0 && inv.dueStatus === 'due_soon';
    if (invoiceFilter === 'overdue') return inv.remainingBalance > 0 && inv.dueStatus === 'overdue';
    if (invoiceFilter === 'paid') return inv.remainingBalance <= 0 || inv.dueStatus === 'paid';
    return true;
  });

  const handleDeleteDiscount = async (productId: string) => {
    if (!window.confirm('Are you sure you want to remove this product discount rule? Standard prices will apply.')) {
      return;
    }
    setDeletingDiscountId(productId);
    try {
      await deleteCustomerProductDiscount(customer.id, productId);
      setDiscounts((prev) => prev.filter((d) => d.productId !== productId));
    } catch (err) {
      console.error('Failed to remove discount:', err);
      alert('Failed to remove discount rule.');
    } finally {
      setDeletingDiscountId(null);
    }
  };

  const handlePrintCustomerLedger = (
    entriesToPrint: CustomerLedgerDocument[],
    activeSub?: CustomerSubAccount,
    activeSubSummary?: SubAccountAccountingSummary
  ) => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toastError('Pop-up was blocked. Please allow pop-ups to print the A4 Customer Ledger.');
      return;
    }

    const finalBal =
      activeSub && activeSubSummary
        ? activeSubSummary.remainingDebt
        : activeCustomer.currentBalance || 0;

    const html = buildCustomerLedgerPrintHtml({
      customer: activeCustomer,
      entries: entriesToPrint,
      finalOutstandingBalance: finalBal,
      activeSubAccount: activeSub,
      activeSubSummary,
      printedAtLabel: formatDateTime12(new Date().toISOString()),
    });

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      printWindow.print();
    }, 200);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={customer.shopName || customer.name}
      description={`Customer ID: ${customer.id} • Registered: ${formatDate(customer.createdAt)}`}
      size="xl"
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-2">
            {customer.type !== 'parchon' && (
              <>
                <Button
                  variant="gold"
                  size="sm"
                  onClick={() => setIsBillModalOpen(true)}
                  leftIcon={<Receipt className="w-3.5 h-3.5 text-[#071F49]" />}
                >
                  Create Credit Bill
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenPaymentModal(customer)}
                  leftIcon={<Wallet className="w-3.5 h-3.5" />}
                >
                  Record Khata Payment
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleOpenWhatsApp('outstanding_balance')}
                  className="border-emerald-600 text-emerald-700 hover:bg-emerald-50"
                  leftIcon={<WhatsAppIcon className="w-3.5 h-3.5" />}
                >
                  WhatsApp Reminder
                </Button>
              </>
            )}
            {onDelete && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  if (
                    window.confirm(
                      `Are you sure you want to permanently delete customer "${customer.name}"? This will remove the account from Firebase.`
                    )
                  ) {
                    onClose();
                    onDelete(customer);
                  }
                }}
                leftIcon={<Trash2 className="w-3.5 h-3.5" />}
              >
                Delete Customer
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenDiscountModal(customer)}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Add Product Discount
            </Button>
          </div>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Top Header Card */}
        <div className="p-4 bg-slate-50 border border-slate-200/90 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-12 h-12 rounded-xl bg-[#071F49] text-[#F5B51B] flex items-center justify-center shrink-0 shadow-xs">
              {customer.type === 'wholesaler' ? (
                <Building2 className="w-6 h-6" />
              ) : customer.type === 'marketshop' ? (
                <Building2 className="w-6 h-6" />
              ) : (
                <User className="w-6 h-6" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-base text-slate-900">
                  {customer.shopName ? `${customer.shopName}` : customer.name}
                </h3>
                <Badge
                  variant={
                    customer.type === 'wholesaler'
                      ? 'info'
                      : customer.type === 'marketshop'
                        ? 'gold'
                        : 'neutral'
                  }
                  size="sm"
                >
                  {customer.type.toUpperCase()}
                </Badge>
                {!customer.isActive && (
                  <Badge variant="danger" size="sm">
                    INACTIVE
                  </Badge>
                )}
              </div>
              {customer.shopName && (
                <p className="text-xs text-slate-500 mt-0.5">Contact: {customer.name}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-4 bg-white px-4 py-2.5 rounded-xl border border-slate-200 shadow-xs">
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                Khata Balance
              </span>
              <span
                className={`font-mono text-base font-black ${currentBal > 0
                    ? 'text-rose-700'
                    : currentBal < 0
                      ? 'text-sky-700'
                      : 'text-emerald-700'
                  }`}
              >
                {formatCurrency(currentBal)}
              </span>
            </div>
            <div className="border-l border-slate-200 pl-4">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                Credit Limit
              </span>
              <span className="font-mono text-xs font-bold text-slate-700">
                {formatCurrency(creditLimit)}
              </span>
            </div>
          </div>
        </div>

        {/* Tab Selector */}
        <div className="flex items-center flex-wrap gap-2 border-b border-slate-200 pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition ${activeTab === 'overview'
                ? 'bg-[#071F49] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
          >
            Profile & Terms
          </button>
          {customer.type === 'wholesaler' && (
            <button
              type="button"
              onClick={() => setActiveTab('sub_accounts')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ${activeTab === 'sub_accounts'
                  ? 'bg-[#071F49] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Sub-Shops / Accounts ({customer.subAccounts?.length || 0})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('discounts')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ${activeTab === 'discounts'
                ? 'bg-[#071F49] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
          >
            <Percent className="w-3.5 h-3.5" />
            <span>Product Discounts ({discounts.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('extra_discount')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ${activeTab === 'extra_discount'
                ? 'bg-[#071F49] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Sales &amp; Extra Discount</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('invoices')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ${activeTab === 'invoices'
                ? 'bg-[#071F49] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Outstanding Invoices ({invoices.filter((i) => i.remainingBalance > 0).length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition flex items-center gap-1.5 ${activeTab === 'ledger'
                ? 'bg-[#071F49] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Khata Ledger ({ledgerEntries.length})</span>
          </button>
        </div>

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-4">
            {/* Credit Limit Utilization */}
            {creditLimit > 0 && (
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-slate-700 flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-[#071F49]" />
                    Credit Limit Utilization
                  </span>
                  <span
                    className={`font-mono ${isOverCreditLimit ? 'text-rose-600' : 'text-slate-700'
                      }`}
                  >
                    {creditUsagePct}% ({formatCurrency(Math.max(0, currentBal))} /{' '}
                    {formatCurrency(creditLimit)})
                  </span>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                  <div
                    className={`h-2 rounded-full transition-all duration-300 ${isOverCreditLimit
                        ? 'bg-rose-600'
                        : creditUsagePct > 80
                          ? 'bg-amber-500'
                          : 'bg-emerald-600'
                      }`}
                    style={{ width: `${Math.min(100, creditUsagePct)}%` }}
                  />
                </div>
                {isOverCreditLimit && (
                  <div className="text-[11px] text-rose-700 font-semibold flex items-center gap-1 pt-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Customer has exceeded approved credit limit by {formatCurrency(currentBal - creditLimit)}.</span>
                  </div>
                )}
              </div>
            )}

            {/* Wholesale Online Khata Portal Card */}
            {customer.type !== 'parchon' && (
              <div className="p-4 bg-linear-to-r from-sky-50 via-indigo-50/40 to-amber-50/50 border border-sky-200 rounded-2xl shadow-xs space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[#071F49] text-[#F5B51B] flex items-center justify-center shadow-xs shrink-0">
                      <Globe className="w-5 h-5 text-[#F5B51B]" />
                    </div>
                    <div>
                      <h4 className="font-bold text-xs sm:text-sm text-[#071F49] leading-tight">
                        Wholesale Online Khata Portal (آن لائن کھاتہ پورٹل لنک)
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        Customer can view all invoices, book lists, discounts, and ledger balance in realtime.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSyncPortal}
                      disabled={isSyncingPortal}
                      className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-xs"
                      title="Sync latest bills & payments to customer portal"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPortal ? 'animate-spin text-[#071F49]' : ''}`} />
                      <span>{isSyncingPortal ? 'Syncing...' : 'Sync Portal'}</span>
                    </button>

                    <a
                      href={`/khata/${customer.portalCode || 'wh-' + customer.id.slice(0, 8)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1.5 bg-[#071F49] hover:bg-[#0c2f6d] text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-[#F5B51B]" />
                      <span>Open Portal</span>
                    </a>
                  </div>
                </div>

                {/* Link & Password Display Strip */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
                  <div className="md:col-span-2 p-2.5 bg-white rounded-xl border border-sky-200 flex items-center justify-between gap-2 shadow-xs">
                    <div className="truncate text-xs font-mono text-slate-800">
                      <span className="text-slate-400 font-sans font-bold mr-1">Link:</span>
                      <span className="text-[#071F49] font-bold">
                        {typeof window !== 'undefined'
                          ? `${window.location.origin}/khata/${customer.portalCode || 'wh-' + customer.id.slice(0, 8)}`
                          : `/khata/${customer.portalCode}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const url = `${window.location.origin}/khata/${customer.portalCode || 'wh-' + customer.id.slice(0, 8)}`;
                        navigator.clipboard.writeText(url);
                        setCopiedPortal(true);
                        setTimeout(() => setCopiedPortal(false), 2500);
                      }}
                      className="px-2.5 py-1 bg-sky-100 hover:bg-sky-200 text-sky-950 rounded font-bold text-[11px] transition flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      {copiedPortal ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedPortal ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>

                  <div className="p-2.5 bg-white rounded-xl border border-sky-200 flex items-center justify-between gap-2 shadow-xs">
                    <div className="text-xs">
                      <span className="text-slate-400 font-sans font-bold mr-1">PIN:</span>
                      <span className="font-mono font-black text-slate-900 tracking-wider">
                        {customer.portalPassword || '123456'}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleSharePortalWhatsApp}
                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[11px] transition flex items-center gap-1 shrink-0 cursor-pointer shadow-xs"
                      title="Share Portal Link & Password via WhatsApp"
                    >
                      <WhatsAppIcon className="w-3.5 h-3.5" />
                      <span>WhatsApp Link</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Details Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
              <div className="p-3 bg-white border border-slate-200 rounded-xl">
                <span className="text-slate-400 font-medium block">Phone Number</span>
                <span className="font-semibold text-slate-800 flex items-center gap-1.5 mt-0.5">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  {customer.phone || 'N/A'}
                </span>
                {customer.secondaryPhone && (
                  <span className="text-[11px] text-slate-500 block mt-1">
                    Alt: {customer.secondaryPhone}
                  </span>
                )}
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-xl">
                <span className="text-slate-400 font-medium block">City & Address</span>
                <span className="font-semibold text-slate-800 flex items-center gap-1.5 mt-0.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  {customer.city || 'Sukkur'}
                </span>
                {customer.address && (
                  <span className="text-[11px] text-slate-500 block mt-1 truncate">
                    {customer.address}
                  </span>
                )}
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-xl">
                <span className="text-slate-400 font-medium block">Store Base Discount</span>
                <span className="font-mono text-sm font-bold text-slate-900 mt-0.5 block">
                  {customer.discountPercentage ? `${customer.discountPercentage}%` : '0%'}
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  {customer.type === 'marketshop' ? 'Agreed retail store discount' : 'Standard catalog pricing'}
                </span>
              </div>
            </div>

            {customer.notes && (
              <div className="p-3 bg-amber-50/50 border border-amber-200 rounded-xl text-xs text-amber-900">
                <span className="font-bold block mb-0.5">Account Notes:</span>
                <p>{customer.notes}</p>
              </div>
            )}
          </div>
        )}

        {/* TAB: SUB-SHOPS & CLIENT ACCOUNTS (WHOLESALER ONLY) */}
        {activeTab === 'sub_accounts' && customer.type === 'wholesaler' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Registered Sub-Shops & Client Accounts</h4>
                <p className="text-xs text-slate-500">
                  Schools, client shops, or branches that order books through {customer.shopName || customer.name}.
                </p>
              </div>
              <Button
                variant="gold"
                size="sm"
                onClick={() => setIsAddSubModalOpen(true)}
                leftIcon={<Plus className="w-3 h-3 text-[#071F49]" />}
              >
                Add Sub-Shop / Branch
              </Button>
            </div>

            {/* Sub-Shops Overview Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-blue-800 block">Total Sub-Shops</span>
                <span className="text-lg font-black text-blue-950 block mt-0.5">
                  {activeCustomer.subAccounts?.length || 0} Accounts
                </span>
                <span className="text-[10px] text-blue-600">Client shops/branches</span>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-slate-500 block">Total Sub-Shop Invoices</span>
                <span className="text-lg font-black text-slate-900 block mt-0.5">
                  {invoices.filter((i) => isSaleAssignedToAnySubAccount(i.sale, activeCustomer.subAccounts || [])).length} Bills
                </span>
                <span className="text-[10px] text-slate-500">
                  Total Billed: {formatCurrency(invoices.filter((i) => isSaleAssignedToAnySubAccount(i.sale, activeCustomer.subAccounts || [])).reduce((sum, i) => sum + (i.sale.grandTotal || 0), 0))}
                </span>
              </div>
              <div className="p-3 bg-rose-50/60 border border-rose-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-rose-700 block">Remaining Debt on Sub-Shops</span>
                <span className="text-lg font-black text-rose-900 block mt-0.5">
                  {formatCurrency(
                    Math.round(
                      (activeCustomer.subAccounts || []).reduce((sum, sub) => {
                        const subSummary = subAccountSummaries.get(sub.id);
                        if (subSummary) return sum + subSummary.remainingDebt;
                        const subInvs = invoices.filter((i) =>
                          doesSaleBelongToSubAccount(i.sale, sub, activeCustomer.subAccounts || [])
                        );
                        return (
                          sum +
                          subInvs.reduce((s, i) => s + (i.remainingBalance || 0), 0) +
                          (Number(sub.openingBalance) || 0)
                        );
                      }, 0) * 100
                    ) / 100
                  )}
                </span>
                <span className="text-[10px] text-rose-600">Included in main wholesaler balance (invoices + Paper Khata)</span>
              </div>
            </div>

            {/* Sub-Shops Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100/70 uppercase font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5">Sub-Shop / Client Name</th>
                      <th className="px-3 py-2.5">Contact Person & Phone</th>
                      <th className="px-3 py-2.5">City / Area</th>
                      <th className="px-3 py-2.5 text-center">Invoices</th>
                      <th className="px-3 py-2.5 text-right">Total Billed</th>
                      <th className="px-3 py-2.5 text-right text-rose-700">Pending Debt</th>
                      <th className="px-3 py-2.5 text-center w-36">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(!activeCustomer.subAccounts || activeCustomer.subAccounts.length === 0) ? (
                      <tr>
                        <td colSpan={7} className="text-center py-8 text-slate-400">
                          No sub-shops or client accounts registered yet. Click "Add Sub-Shop / Branch" above to add shops like KPK BOOK STORE or BOOK LAND AGENCY.
                        </td>
                      </tr>
                    ) : (
                      activeCustomer.subAccounts.map((sub) => {
                        const allSubs = activeCustomer.subAccounts || [];
                        const subInvs = invoices.filter((i) =>
                          doesSaleBelongToSubAccount(i.sale, sub, allSubs)
                        );
                        const summary = subAccountSummaries.get(sub.id);
                        const billedTotal = summary
                          ? summary.totalBilled
                          : subInvs.reduce((sum, i) => sum + (i.sale.grandTotal || 0), 0);
                        const openingBal = Number(sub.openingBalance) || 0;
                        const debtTotal = summary
                          ? summary.remainingDebt
                          : Math.round((subInvs.reduce((sum, i) => sum + (i.remainingBalance || 0), 0) + openingBal) * 100) / 100;
                        const subPaidTotal = summary?.totalPaymentsReceived || 0;
                        return (
                          <tr key={sub.id} className="hover:bg-slate-50/50 transition">
                            <td className="px-3 py-2.5">
                              <span className="font-bold text-slate-900 block">{sub.name}</span>
                              <span className="font-mono text-[10px] text-slate-400">ID: {sub.id}</span>
                              {openingBal !== 0 && (
                                <span className="mt-1 inline-block px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[9.5px] font-semibold">
                                  Opening Paper Khata: {formatCurrency(openingBal)}
                                  {summary && summary.openingBalancePaid > 0
                                    ? ` (Paid: ${formatCurrency(summary.openingBalancePaid)})`
                                    : ''}
                                </span>
                              )}
                              {subPaidTotal > 0 && (
                                <span className="mt-1 ml-1 inline-block px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[9.5px] font-semibold">
                                  Payments: {formatCurrency(subPaidTotal)}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              <span className="font-medium text-slate-800 block">{sub.contactPerson || '—'}</span>
                              <span className="font-mono text-[10.5px] text-slate-500">{sub.phone || '—'}</span>
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              {[sub.address, sub.city].filter(Boolean).join(', ') || '—'}
                            </td>
                            <td className="px-3 py-2.5 text-center font-bold font-mono text-slate-800">
                              {subInvs.length}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-800">
                              {formatCurrency(billedTotal)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-black text-rose-700">
                              {formatCurrency(debtTotal)}
                            </td>
                            <td className="px-3 py-2.5 text-center whitespace-nowrap space-x-1">
                              <button
                                type="button"
                                onClick={() => onOpenPaymentModal(activeCustomer, sub.id)}
                                className="px-2 py-1 text-[10.5px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded border border-emerald-200 transition cursor-pointer"
                                title="Record Khata payment for this sub-shop"
                              >
                                Pay
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSubAccountFilter(sub.id);
                                  if (subInvs.length > 0 && subInvs.every((i) => i.remainingBalance <= 0)) {
                                    setInvoiceFilter('paid');
                                  } else {
                                    setInvoiceFilter('all_outstanding');
                                  }
                                  setActiveTab('invoices');
                                }}
                                className="px-2 py-1 text-[10.5px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition cursor-pointer"
                                title="View invoices for this sub-shop"
                              >
                                Invoices ({subInvs.length})
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setLedgerSubAccountFilter(sub.id);
                                  setActiveTab('ledger');
                                }}
                                className="px-2 py-1 text-[10.5px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded border border-slate-200 transition cursor-pointer"
                                title="View Khata ledger for this sub-shop"
                              >
                                Khata
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenEditSubAccount(sub)}
                                className="p-1 text-slate-500 hover:text-[#071F49] transition cursor-pointer"
                                title="Edit Profile"
                                aria-label={`Edit profile for ${sub.name}`}
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSubAccount(sub.id, sub.name)}
                                disabled={deletingSubId === sub.id}
                                className="p-1 text-slate-400 hover:text-rose-600 transition disabled:opacity-40 cursor-pointer"
                                title="Delete sub-shop"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2B: PRODUCT / SERIES SALES ANALYSIS & EXTRA DISCOUNT */}
        {activeTab === 'extra_discount' && (
          <CustomerExtraDiscountTab
            customer={activeCustomer}
            onAdjustmentApplied={loadCustomerDetails}
          />
        )}

        {/* TAB 2: CUSTOM PRODUCT DISCOUNTS */}
        {activeTab === 'discounts' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <p className="text-xs text-slate-500">
                Product rates manually customized for this customer. Overrides general catalog pricing.
              </p>
              <Button
                variant="gold"
                size="sm"
                onClick={() => onOpenDiscountModal(customer)}
                leftIcon={<Plus className="w-3 h-3 text-[#071F49]" />}
              >
                Assign Product Discount
              </Button>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100/70 uppercase font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5">Product Title & SKU</th>
                      <th className="px-3 py-2.5">Discount Rule</th>
                      <th className="px-3 py-2.5 text-right">Standard Rate</th>
                      <th className="px-3 py-2.5 text-right">Effective Custom Rate</th>
                      <th className="px-3 py-2.5 w-20 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loadingData ? (
                      <tr>
                        <td colSpan={5} className="text-center py-8 text-slate-400">
                          Loading custom discounts...
                        </td>
                      </tr>
                    ) : discounts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center py-8 text-slate-400">
                          No product-wise discounts assigned yet. Click "Assign Product Discount" above.
                        </td>
                      </tr>
                    ) : (
                      discounts.map((d) => (
                        <tr key={d.id} className="hover:bg-slate-50/50 transition">
                          <td className="px-3 py-2.5">
                            <span className="font-semibold text-slate-900 block truncate max-w-xs">
                              {d.productTitle}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">{d.productSku}</span>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant={d.discountType === 'percentage' ? 'gold' : 'info'} size="sm">
                              {d.discountType === 'percentage'
                                ? `${d.discountValue}% Off ${d.basePriceType}`
                                : `Fixed Rate: ${formatCurrency(d.discountValue)}`}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-500">
                            {formatCurrency(d.standardPrice)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                            {formatCurrency(d.effectivePrice)}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteDiscount(d.productId)}
                              disabled={deletingDiscountId === d.productId}
                              className="p-1 text-slate-400 hover:text-rose-600 transition disabled:opacity-40"
                              title="Delete discount rule"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: OUTSTANDING INVOICES & DUE DATES */}
        {activeTab === 'invoices' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-lg text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setInvoiceFilter('all_outstanding')}
                  className={`px-2.5 py-1 rounded-md transition ${invoiceFilter === 'all_outstanding'
                      ? 'bg-white text-slate-900 font-bold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  All Outstanding ({invoices.filter((i) => i.remainingBalance > 0).length})
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceFilter('due_soon')}
                  className={`px-2.5 py-1 rounded-md transition ${invoiceFilter === 'due_soon'
                      ? 'bg-amber-500 text-white font-bold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  Due Soon ({invoices.filter((i) => i.remainingBalance > 0 && i.dueStatus === 'due_soon').length})
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceFilter('overdue')}
                  className={`px-2.5 py-1 rounded-md transition ${invoiceFilter === 'overdue'
                      ? 'bg-red-600 text-white font-bold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  Overdue ({invoices.filter((i) => i.remainingBalance > 0 && i.dueStatus === 'overdue').length})
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceFilter('paid')}
                  className={`px-2.5 py-1 rounded-md transition ${invoiceFilter === 'paid'
                      ? 'bg-emerald-600 text-white font-bold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  Paid / Settled ({invoices.filter((i) => i.remainingBalance <= 0).length})
                </button>
              </div>

              {activeCustomer.type === 'wholesaler' && (activeCustomer.subAccounts?.length || 0) > 0 && (
                <div className="flex items-center gap-1.5 bg-blue-50/80 border border-blue-200 px-2 py-1 rounded-lg text-xs">
                  <span className="font-bold text-blue-900 text-[11px]">Sub-Shop:</span>
                  <select
                    value={subAccountFilter}
                    onChange={(e) => setSubAccountFilter(e.target.value)}
                    className="bg-white border border-blue-200 rounded px-1.5 py-0.5 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="all">All Invoices ({invoices.length})</option>
                    <option value="direct">
                      Direct (Main Shop) ({invoices.filter((i) => !isSaleAssignedToAnySubAccount(i.sale, activeCustomer.subAccounts || [])).length})
                    </option>
                    {activeCustomer.subAccounts?.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.name} ({invoices.filter((i) => doesSaleBelongToSubAccount(i.sale, sub, activeCustomer.subAccounts || [])).length})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {customer.type !== 'parchon' && (
                <div className="flex items-center gap-2">
                  <Button
                    variant="gold"
                    size="sm"
                    onClick={() => setIsBillModalOpen(true)}
                    leftIcon={<Receipt className="w-3 h-3 text-[#071F49]" />}
                  >
                    Create Credit Bill
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenPaymentModal(customer)}
                    leftIcon={<Wallet className="w-3 h-3 text-[#071F49]" />}
                  >
                    Record Payment
                  </Button>
                </div>
              )}
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100/70 uppercase font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5">Invoice #</th>
                      <th className="px-3 py-2.5">Bill Date</th>
                      <th className="px-3 py-2.5 text-right">Total Bill</th>
                      <th className="px-3 py-2.5 text-right text-emerald-700">Paid Amount</th>
                      <th className="px-3 py-2.5 text-right text-rose-700">Remaining Debt</th>
                      <th className="px-3 py-2.5 text-center">Due Date</th>
                      <th className="px-3 py-2.5 text-center">Status</th>
                      <th className="px-3 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loadingData ? (
                      <tr>
                        <td colSpan={8} className="text-center py-8 text-slate-400">
                          Loading customer invoices...
                        </td>
                      </tr>
                    ) : filteredInvoices.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="text-center py-8 text-slate-400">
                          No invoices found for selected filter.
                        </td>
                      </tr>
                    ) : (
                      filteredInvoices.map((inv) => (
                        <tr key={inv.sale.id} className="hover:bg-slate-50/50 transition">
                          <td className="px-3 py-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                            <div>{inv.sale.invoiceNo}</div>
                            {inv.sale.subAccountName && (
                              <div className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 bg-blue-50 text-blue-800 border border-blue-200 rounded text-[9.5px] font-sans font-semibold">
                                <Building2 className="w-2.5 h-2.5" />
                                {inv.sale.subAccountName}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500 whitespace-nowrap">
                            {formatDate(getInvoiceBusinessDate(inv.sale))}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-800">
                            <div>{formatCurrency(inv.sale.grandTotal)}</div>
                            {shouldShowItemDiscountPercentage(inv.sale) &&
                              (Number(inv.sale.totalDiscount) || 0) > 0 && (
                                <div className="text-[10px] font-semibold text-emerald-700">
                                  Disc: -{formatCurrency(inv.sale.totalDiscount)}
                                </div>
                              )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                            {formatCurrency(inv.allocatedPayments)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-black text-rose-700">
                            {formatCurrency(inv.remainingBalance)}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono text-slate-700">
                            {inv.sale.dueDate ? (
                              <div className="flex items-center justify-center gap-1">
                                <Calendar className="w-3 h-3 text-slate-400" />
                                <span>{inv.sale.dueDate}</span>
                              </div>
                            ) : (
                              <span className="text-slate-400 italic text-[11px]">None</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${inv.badgeColor}`}>
                              {inv.statusLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right space-x-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setSelectedInvoiceForA4(inv.sale)}
                              className="p-1 text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded-lg transition"
                              title="View & Print A4 Invoice"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleShareInvoice(inv.sale)}
                              className="p-1 text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 rounded-lg transition"
                              title="Share Invoice on WhatsApp"
                            >
                              <WhatsAppIcon className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenEditInvoice(inv.sale)}
                              className="p-1 text-amber-600 hover:text-amber-800 hover:bg-amber-50 rounded-lg transition"
                              title="Edit Invoice / Reassign Sub-Shop"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => setEditingDueDateSale(inv.sale)}
                                className="p-1 text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 rounded-lg transition"
                                title="Edit Invoice Due Date"
                              >
                                <Calendar className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: KHATA LEDGER */}
        {activeTab === 'ledger' && (() => {
          const allSubs = activeCustomer.subAccounts || [];
          const activeSub =
            ledgerSubAccountFilter !== 'all'
              ? allSubs.find((s) => s.id === ledgerSubAccountFilter)
              : undefined;
          const visibleLedgerEntries = activeSub
            ? ledgerEntries.filter((l) => doesSaleBelongToSubAccount(l, activeSub, allSubs))
            : ledgerEntries;
          const activeSubSummary = activeSub ? subAccountSummaries.get(activeSub.id) : undefined;

          return (
            <div className="space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="space-y-1">
                  <p className="text-xs text-slate-500">
                    Immutable chronological double-entry record of billing debits and payment receipts.
                  </p>
                  {activeCustomer.type === 'wholesaler' && (activeCustomer.subAccounts?.length || 0) > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-bold text-blue-900 text-[11px]">Khata Account View:</span>
                      <select
                        value={ledgerSubAccountFilter}
                        onChange={(e) => setLedgerSubAccountFilter(e.target.value)}
                        className="bg-white border border-blue-200 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      >
                        <option value="all">Main Wholesaler Khata — All ({ledgerEntries.length})</option>
                        {activeCustomer.subAccounts?.map((sub) => {
                          const count = ledgerEntries.filter((l) =>
                            doesSaleBelongToSubAccount(l, sub, activeCustomer.subAccounts || [])
                          ).length;
                          return (
                            <option key={sub.id} value={sub.id}>
                              Sub-Shop: {sub.name} ({count})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loadingData}
                    onClick={() =>
                      handlePrintCustomerLedger(visibleLedgerEntries, activeSub, activeSubSummary)
                    }
                    leftIcon={<Printer className="w-3.5 h-3.5 text-[#071F49]" />}
                  >
                    Print
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleOpenWhatsApp('account_statement')}
                    className="border-emerald-600 text-emerald-700 hover:bg-emerald-50"
                    leftIcon={<WhatsAppIcon className="w-3.5 h-3.5" />}
                  >
                    WhatsApp Statement
                  </Button>
                  {activeCustomer.type !== 'parchon' && (
                    <Button
                      variant="gold"
                      size="sm"
                      onClick={() =>
                        onOpenPaymentModal(
                          activeCustomer,
                          ledgerSubAccountFilter !== 'all' ? ledgerSubAccountFilter : undefined
                        )
                      }
                      leftIcon={<Receipt className="w-3 h-3 text-[#071F49]" />}
                    >
                      Record Payment Receipt
                    </Button>
                  )}
                </div>
              </div>

              {activeSub && activeSubSummary && (
                <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-bold text-blue-950 block">{activeSub.name}</span>
                    <span className="text-[11px] text-blue-800">
                      Main Wholesaler: {activeCustomer.shopName || activeCustomer.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 font-mono">
                    <div>
                      <span className="text-[10px] text-blue-700 block uppercase font-bold">Payments Credited</span>
                      <span className="font-bold text-emerald-700">{formatCurrency(activeSubSummary.totalPaymentsReceived)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-blue-700 block uppercase font-bold">Remaining Sub-Shop Balance</span>
                      <span className="font-black text-rose-700">{formatCurrency(activeSubSummary.remainingDebt)}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100/70 uppercase font-semibold text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5">Date & Time</th>
                        <th className="px-3 py-2.5">Voucher / Ref #</th>
                        <th className="px-3 py-2.5 min-w-[180px]">Description</th>
                        <th className="px-3 py-2.5 text-right text-rose-700">Debit (Invoice)</th>
                        <th className="px-3 py-2.5 text-right text-emerald-700">Credit (Payment)</th>
                        <th className="px-3 py-2.5 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loadingData ? (
                        <tr>
                          <td colSpan={6} className="text-center py-8 text-slate-400">
                            Loading ledger history...
                          </td>
                        </tr>
                      ) : visibleLedgerEntries.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="text-center py-8 text-slate-400">
                            No ledger transactions recorded yet.
                          </td>
                        </tr>
                      ) : (
                        visibleLedgerEntries.map((l) => (
                          <tr key={l.id} className="hover:bg-slate-50/50 transition">
                            <td className="px-3 py-2.5 text-slate-500 whitespace-nowrap">
                              <div>{l.date}</div>
                              {l.createdAt && (
                                <div className="text-[10px] text-slate-400">
                                  {formatDateTime12(l.createdAt)}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-slate-700 whitespace-nowrap">
                              <div>{l.referenceInvoiceNo || l.referenceReceiptNo || '—'}</div>
                              {l.paymentId && (
                                <div className="text-[9.5px] font-normal text-slate-400">
                                  PayID: {l.paymentId}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-800">
                              <div>{l.description}</div>
                              {l.subAccountName && (
                                <div className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 bg-blue-50 text-blue-800 border border-blue-200 rounded text-[9.5px] font-sans font-semibold">
                                  <Building2 className="w-2.5 h-2.5" />
                                  <span>{l.subAccountName}</span>
                                  <span className="text-blue-600/80">• {activeCustomer.shopName || activeCustomer.name}</span>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">
                              {l.entryType === 'debit' ? formatCurrency(l.amount) : '—'}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                              {l.entryType === 'credit' ? formatCurrency(l.amount) : '—'}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-black text-slate-900">
                              <div>{formatCurrency(l.runningBalance)}</div>
                              {l.subAccountRunningBalance !== undefined && (
                                <div className="text-[10px] font-semibold text-blue-800">
                                  Sub: {formatCurrency(l.subAccountRunningBalance)}
                                </div>
                              )}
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
        })()}
      </div>

      <EditDueDateModal
        isOpen={Boolean(editingDueDateSale)}
        onClose={() => setEditingDueDateSale(null)}
        sale={editingDueDateSale}
        onSuccess={() => {
          loadCustomerDetails();
        }}
      />

      <CustomerBillModal
        isOpen={isBillModalOpen}
        onClose={() => setIsBillModalOpen(false)}
        customer={customer}
        onSuccess={(newSale) => {
          loadCustomerDetails();
          setSelectedInvoiceForA4(newSale);
        }}
      />

      {/* A4 Invoice Preview & Print Modal */}
      <A4InvoiceModal
        isOpen={Boolean(selectedInvoiceForA4)}
        onClose={() => setSelectedInvoiceForA4(null)}
        sale={selectedInvoiceForA4}
      />

      {/* WhatsApp Message Modal */}
      {isWhatsAppModalOpen && customer && (
        <WhatsAppMessageModal
          isOpen={isWhatsAppModalOpen}
          onClose={() => {
            setIsWhatsAppModalOpen(false);
            setSelectedInvoiceForWhatsApp(null);
          }}
          initialCustomerName={customer.name}
          initialPhone={customer.phone || ''}
          customerId={customer.id}
          messageType={whatsAppMessageType}
          relatedInvoiceNo={selectedInvoiceForWhatsApp?.invoiceNo}
          sale={selectedInvoiceForWhatsApp || undefined}
          defaultMessageText={
            whatsAppMessageType === 'account_statement'
              ? buildAccountStatementWhatsAppMessage({
                customerName: customer.name,
                currentBalance: customer.currentBalance || 0,
                recentEntries: ledgerEntries,
              })
              : selectedInvoiceForWhatsApp
                ? buildInvoiceWhatsAppMessage({
                  sale: selectedInvoiceForWhatsApp,
                  customer,
                })
                : buildOutstandingBalanceWhatsAppMessage({
                  customerName: customer.name,
                  currentBalance: customer.currentBalance || 0,
                  dueDate: invoices.find((i) => i.remainingBalance > 0 && i.sale.dueDate)?.sale.dueDate,
                })
          }
        />
      )}
      {/* Sub-Account Creation Modal */}
      {isAddSubModalOpen && customer && (
        <Modal
          isOpen={isAddSubModalOpen}
          onClose={() => setIsAddSubModalOpen(false)}
          title={`Add Sub-Shop / Branch for ${customer.shopName || customer.name}`}
          description="Register a client shop, school, or branch that orders books through this wholesaler."
          size="md"
        >
          <form onSubmit={handleAddSubAccount} className="space-y-3.5">
            <Input
              label="Sub-Shop / Client Business Name *"
              placeholder="e.g. KPK BOOK STORE"
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              required
              autoFocus
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Contact Person Name"
                placeholder="e.g. Muhammad Asif"
                value={subContact}
                onChange={(e) => setSubContact(e.target.value)}
              />
              <Input
                label="Mobile / Phone Number"
                placeholder="e.g. 0300-1234567"
                value={subPhone}
                onChange={(e) => setSubPhone(e.target.value)}
              />
            </div>
            <Input
              label="City / District / Area"
              placeholder="e.g. Peshawar, Mardan, Swat"
              value={subCity}
              onChange={(e) => setSubCity(e.target.value)}
            />
            <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl">
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-bold text-amber-900">
                  Opening Balance from Paper Khata (Optional)
                </label>
                <span className="text-[10px] text-amber-700 font-medium">
                  Positive = Udhaar debt; Negative = Advance
                </span>
              </div>
              <Input
                type="number"
                step="any"
                placeholder="0.00"
                value={subOpeningBalance}
                onChange={(e) =>
                  setSubOpeningBalance(e.target.value === '' ? '' : parseFloat(e.target.value))
                }
              />
              <p className="text-[10px] text-amber-800/80 mt-1 italic">
                * If entered, an opening Paper Khata ledger entry will be logged for this sub-shop and added to the wholesaler balance.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsAddSubModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="gold"
                size="sm"
                isLoading={isSavingSub}
              >
                Save Sub-Shop
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Sub-Account Profile Edit Modal */}
      {editingSubAccount && customer && (
        <Modal
          isOpen={Boolean(editingSubAccount)}
          onClose={() => !isUpdatingSub && setEditingSubAccount(null)}
          title={`Edit Profile: ${editingSubAccount.name}`}
          description="Update sub-shop profile details. Existing Khata balance, Paper Khata opening balance, invoices, and payments remain untouched."
          size="md"
        >
          <form onSubmit={handleUpdateSubAccount} className="space-y-3.5">
            {editSubError && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 font-medium">
                {editSubError}
              </div>
            )}
            <Input
              label="Sub-Shop / Client Business Name *"
              placeholder="e.g. KPK BOOK STORE"
              value={editSubName}
              onChange={(e) => setEditSubName(e.target.value)}
              required
              autoFocus
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Contact Person Name"
                placeholder="e.g. Muhammad Asif"
                value={editSubContact}
                onChange={(e) => setEditSubContact(e.target.value)}
              />
              <Input
                label="Mobile / Phone Number"
                placeholder="e.g. 0300-1234567"
                value={editSubPhone}
                onChange={(e) => setEditSubPhone(e.target.value)}
              />
            </div>
            <Input
              label="Address"
              placeholder="Shop address, market, or street details"
              value={editSubAddress}
              onChange={(e) => setEditSubAddress(e.target.value)}
            />
            <Input
              label="City / District / Area"
              placeholder="e.g. Peshawar, Mardan, Swat"
              value={editSubCity}
              onChange={(e) => setEditSubCity(e.target.value)}
            />
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isUpdatingSub}
                onClick={() => setEditingSubAccount(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="gold"
                size="sm"
                isLoading={isUpdatingSub}
              >
                Save Changes
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Edit Invoice Items, Sub-Shop & Details Modal */}
      {editingInvoiceSale && (
        <Modal
          isOpen={Boolean(editingInvoiceSale)}
          onClose={() => !isSavingInvoiceEdit && setEditingInvoiceSale(null)}
          title={`Edit Invoice - ${editingInvoiceSale.invoiceNo}`}
          description="Correct invoice items, quantities, pricing, discounts, and sub-shop assignment."
          size="xl"
          footer={
            <div className="flex items-center justify-between w-full">
              <div className="text-xs text-slate-500 font-medium">
                {isBelowPaidAmount ? (
                  <span className="text-rose-600 font-bold">
                    ⚠️ Total cannot be less than recorded payments ({formatCurrency(allocatedPaymentsForEdit)})
                  </span>
                ) : (
                  <span>
                    New Outstanding Balance: <strong className="text-slate-900 font-mono font-bold">{formatCurrency(previewEditRemaining)}</strong>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => setEditingInvoiceSale(null)}
                  disabled={isSavingInvoiceEdit}
                >
                  Cancel
                </Button>
                <Button
                  variant="gold"
                  size="sm"
                  type="button"
                  onClick={handleSaveInvoiceEdit}
                  isLoading={isSavingInvoiceEdit}
                  disabled={
                    isSavingInvoiceEdit ||
                    isBelowPaidAmount ||
                    (isEditTreatmentChanged && !confirmPaymentChange) ||
                    editItems.length === 0
                  }
                >
                  Save Changes
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            {editItemError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{editItemError}</span>
              </div>
            )}

            {/* Financial Overview Cards */}
            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Invoice #</span>
                <span className="font-mono font-bold text-slate-800">{editingInvoiceSale.invoiceNo}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Original Total</span>
                <span className="font-mono font-bold text-slate-700">{formatCurrency(editingInvoiceSale.grandTotal)}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">New Invoice Total</span>
                <span className="font-mono font-bold text-slate-900 text-sm">
                  {formatCurrency(editGrandTotal)}
                </span>
                {editGrandTotal !== editingInvoiceSale.grandTotal && (
                  <span className={`block text-[10.5px] font-bold font-mono ${editGrandTotal > editingInvoiceSale.grandTotal ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {editGrandTotal > editingInvoiceSale.grandTotal ? '+' : ''}{formatCurrency(editGrandTotal - editingInvoiceSale.grandTotal)}
                  </span>
                )}
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">
                  {isEditTreatmentChanged ? 'Updated Paid Amount' : 'Paid Amount (Actual)'}
                </span>
                <span className="font-mono font-bold text-emerald-700">
                  {formatCurrency(previewEditPaid)}
                </span>
              </div>
            </div>

            {/* Financial Safety Constraint Alert */}
            {isBelowPaidAmount && (
              <div className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-xs text-rose-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Financial Safety Warning:</strong> The updated invoice total ({formatCurrency(editGrandTotal)}) cannot be reduced below the actual payments already settled for this invoice ({formatCurrency(allocatedPaymentsForEdit)}). To refund or adjust, please process a sales return.
                </div>
              </div>
            )}

            {/* Editable Items Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs">
              <div className="bg-slate-100 px-3.5 py-2.5 flex items-center justify-between border-b border-slate-200">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5 text-[#071F49]" />
                  <span>Invoice Items & Products ({editItems.length})</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIsAddingItemToEdit(!isAddingItemToEdit)}
                  className="text-xs font-bold text-blue-700 hover:text-blue-900 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Product</span>
                </button>
              </div>

              {/* Inline Product Search Dropdown */}
              {isAddingItemToEdit && (
                <div className="p-3 bg-blue-50/70 border-b border-blue-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-blue-900">Search and Add Product to Invoice</span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddingItemToEdit(false);
                        setProductSearchTerm('');
                        setSearchedProducts([]);
                      }}
                      className="text-[11px] text-slate-500 hover:text-slate-700 font-semibold cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <div className="relative">
                    <Input
                      placeholder="Type book title, SKU, or barcode to search..."
                      value={productSearchTerm}
                      onChange={(e) => handleSearchProductsForEdit(e.target.value)}
                      autoFocus
                    />
                    {isSearchingProducts && (
                      <span className="absolute right-3 top-2.5 text-xs text-slate-400">Searching...</span>
                    )}
                  </div>
                  {searchedProducts.length > 0 && (
                    <div className="max-h-48 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 shadow-sm text-xs">
                      {searchedProducts.map((p) => (
                        <div
                          key={p.id}
                          onClick={() => handleSelectProductToAddToEdit(p)}
                          className="p-2 hover:bg-blue-50 cursor-pointer flex items-center justify-between transition"
                        >
                          <div>
                            <div className="font-bold text-slate-900">{p.title}</div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              Class: {p.targetClass || p.className || 'N/A'} • Stock: {p.currentStock} {p.publisherName ? `• ${p.publisherName}` : ''}
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="font-mono font-bold text-slate-900">
                              {formatCurrency(p.retailPrice || p.costPrice || 0)}
                            </span>
                            <span className="block text-[10px] text-blue-600 font-bold">+ Add</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="overflow-x-auto max-h-72">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider sticky top-0 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-2 w-8">#</th>
                      <th className="px-2.5 py-2">Item Title / Product</th>
                      <th className="px-2.5 py-2 w-28">SKU</th>
                      <th className="px-2.5 py-2 w-20 text-center">Qty</th>
                      <th className="px-2.5 py-2 w-24 text-right">Unit Price</th>
                      <th className="px-2.5 py-2 w-20 text-center">Disc %</th>
                      <th className="px-2.5 py-2 w-24 text-right">Net Total</th>
                      <th className="px-2.5 py-2 w-10 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editItems.map((it, idx) => (
                      <tr key={`${it.productId}-${idx}`} className="hover:bg-slate-50/60 transition">
                        <td className="px-2.5 py-1.5 text-slate-400 font-mono text-[11px]">{idx + 1}</td>
                        <td className="px-2.5 py-1.5 font-semibold text-slate-800">
                          <span className="line-clamp-1">{it.productName}</span>
                        </td>
                        <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-500">{it.sku}</td>
                        <td className="px-2.5 py-1.5 text-center">
                          <input
                            type="number"
                            min="1"
                            value={it.quantity}
                            onChange={(e) => handleItemFieldChange(idx, 'quantity', parseInt(e.target.value) || 1)}
                            className="w-16 px-1.5 py-1 text-center font-mono font-bold text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                          />
                        </td>
                        <td className="px-2.5 py-1.5 text-right">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={it.unitPrice}
                            onChange={(e) => handleItemFieldChange(idx, 'unitPrice', parseFloat(e.target.value) || 0)}
                            className="w-20 px-1.5 py-1 text-right font-mono text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                          />
                        </td>
                        <td className="px-2.5 py-1.5 text-center">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            value={it.publisherDiscountPercent || 0}
                            onChange={(e) => handleItemFieldChange(idx, 'publisherDiscountPercent', parseFloat(e.target.value) || 0)}
                            className="w-16 px-1.5 py-1 text-center font-mono text-slate-900 border border-slate-300 rounded focus:border-[#071F49] focus:outline-none"
                          />
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold text-slate-900">
                          {formatCurrency(it.totalPrice)}
                        </td>
                        <td className="px-2.5 py-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveItemFromEdit(idx)}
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
                      <td colSpan={3} className="px-2.5 py-2 text-slate-600 uppercase text-[10px]">Totals</td>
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
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Sub-Shop Assignment Field */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#071F49]" />
                  <span>Assigned Sub-Shop / Branch Account</span>
                </label>
                {customer?.type === 'wholesaler' && !isAddingNewSubInline && (
                  <button
                    type="button"
                    onClick={() => setIsAddingNewSubInline(true)}
                    className="text-[11px] font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>New Sub-Shop</span>
                  </button>
                )}
              </div>

              {!isAddingNewSubInline ? (
                <select
                  value={editSubAccountId}
                  onChange={(e) => setEditSubAccountId(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-2 text-slate-800 focus:outline-none focus:border-[#071F49]"
                >
                  <option value="">Direct (Main Wholesaler / No Sub-Shop)</option>
                  {customer?.subAccounts?.map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.name} {sub.city ? `(${sub.city})` : ''} {sub.contactPerson ? `- ${sub.contactPerson}` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-blue-900">Add New Sub-Shop Quickly</span>
                    <button
                      type="button"
                      onClick={() => setIsAddingNewSubInline(false)}
                      className="text-[11px] text-slate-500 hover:text-slate-700 font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      label="Shop / Branch Name *"
                      placeholder="e.g. KPK BOOK STORE"
                      value={inlineSubName}
                      onChange={(e) => setInlineSubName(e.target.value)}
                      required
                    />
                    <Input
                      label="City / Area"
                      placeholder="e.g. Peshawar"
                      value={inlineSubCity}
                      onChange={(e) => setInlineSubCity(e.target.value)}
                    />
                    <Input
                      label="Contact Person"
                      placeholder="e.g. Muhammad Asif"
                      value={inlineSubContact}
                      onChange={(e) => setInlineSubContact(e.target.value)}
                    />
                    <Input
                      label="Phone Number"
                      placeholder="e.g. 0300-1234567"
                      value={inlineSubPhone}
                      onChange={(e) => setInlineSubPhone(e.target.value)}
                    />
                  </div>
                  <div className="p-2.5 bg-amber-50/80 border border-amber-200 rounded-lg">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-amber-900">
                        Opening Balance from Paper Khata (Optional)
                      </label>
                      <span className="text-[10px] text-amber-700">Positive = Udhaar; Negative = Advance</span>
                    </div>
                    <Input
                      type="number"
                      step="any"
                      placeholder="0.00"
                      value={inlineSubOpeningBalance}
                      onChange={(e) =>
                        setInlineSubOpeningBalance(e.target.value === '' ? '' : parseFloat(e.target.value))
                      }
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="gold"
                      size="sm"
                      onClick={handleAddInlineSubAccount}
                      isLoading={isSavingInlineSub}
                    >
                      Add & Assign
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Payment Treatment (Add to Khata / Paid) */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">
                  Payment Treatment (Add to Khata / Paid)
                </span>
                <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setEditPaymentTreatment('add_to_khata');
                      setConfirmPaymentChange(false);
                    }}
                    className={`px-3 py-1 rounded-md transition cursor-pointer ${editPaymentTreatment === 'add_to_khata'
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
                    className={`px-3 py-1 rounded-md transition cursor-pointer ${editPaymentTreatment === 'paid'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Paid
                  </button>
                </div>
              </div>

              {editPaymentTreatment === 'paid' && isEditTreatmentChanged && (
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

              {isEditTreatmentChanged && (
                <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-[11px] text-amber-950 space-y-2">
                  <p className="font-semibold">
                    {editPaymentTreatment === 'add_to_khata'
                      ? `Reversing direct cash receipt and posting PKR ${editGrandTotal.toFixed(2)} to Customer/Sub-Shop Khata debt.`
                      : `Clearing Khata debit of PKR ${(Number(editingInvoiceSale?.balanceAddedToCredit) || 0).toFixed(2)} and recording PKR ${editGrandTotal.toFixed(2)} as Paid (${editPaidMode.replace('_', ' ')}).`}
                  </p>
                  <Input
                    label="Reason for Changing Payment Status *"
                    placeholder="e.g. Marked Paid by mistake; actually Added to Khata"
                    value={editReason}
                    onChange={(e) => setEditReason(e.target.value)}
                  />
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

            {/* Due Date & Remarks Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

              <div>
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1">
                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                  <span>Invoice Notes / Remarks</span>
                </label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="e.g. Order delivered to branch..."
                  className="w-full text-xs bg-white border border-slate-300 rounded-lg p-2 text-slate-800 focus:outline-none focus:border-[#071F49]"
                />
              </div>
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
};
