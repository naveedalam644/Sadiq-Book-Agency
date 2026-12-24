import React, { useState, useEffect } from 'react';
import { Building2, Phone, Mail, MapPin, Receipt, Calendar, ChevronRight, Trash2, Wallet } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Badge } from '../common/Badge';
import { Button } from '../common/Button';
import type { SupplierDocument, PurchaseDocument, PaymentDocument } from '../../types/database';
import { getSupplierPurchases, getSupplierPayments } from '../../services/supplierService';
import { formatCurrency, formatDate } from '../../utils/formatters';
import { reconcileSupplierAccountTotals } from '../../utils/purchaseFormHelpers';

export interface SupplierDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  supplier: SupplierDocument | null;
  onEdit?: (supplier: SupplierDocument) => void;
  onViewPurchase?: (purchase: PurchaseDocument) => void;
  onMakePayment?: (supplier: SupplierDocument) => void;
  onDelete?: (supplier: SupplierDocument) => void;
}

export const SupplierDetailModal: React.FC<SupplierDetailModalProps> = ({
  isOpen,
  onClose,
  supplier,
  onEdit,
  onViewPurchase,
  onMakePayment,
  onDelete,
}) => {
  const [purchases, setPurchases] = useState<PurchaseDocument[]>([]);
  const [payments, setPayments] = useState<PaymentDocument[]>([]);
  const [loadingPurchases, setLoadingPurchases] = useState(false);

  useEffect(() => {
    if (supplier && isOpen) {
      setLoadingPurchases(true);
      Promise.all([
        getSupplierPurchases(supplier.id, 500),
        getSupplierPayments(supplier.id, 500),
      ])
        .then(([purchaseData, paymentData]) => {
          setPurchases(purchaseData);
          setPayments(paymentData);
        })
        .catch((err) => console.error('Failed to load supplier history:', err))
        .finally(() => setLoadingPurchases(false));
    } else {
      setPurchases([]);
      setPayments([]);
    }
  }, [supplier, isOpen]);

  if (!supplier) return null;

  const reconciliation = reconcileSupplierAccountTotals(supplier, purchases, payments);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={supplier.companyName}
      description={`Contact: ${supplier.contactPerson} | Onboarded: ${formatDate(supplier.createdAt)}`}
      size="lg"
      footer={
        <div className="flex items-center justify-between w-full">
          <div>
            {onDelete && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  if (
                    window.confirm(
                      `Are you sure you want to permanently delete supplier "${supplier.companyName}"? This will remove the supplier from Firebase.`
                    )
                  ) {
                    onClose();
                    onDelete(supplier);
                  }
                }}
                leftIcon={<Trash2 className="w-3.5 h-3.5" />}
              >
                Delete Supplier
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Close
            </Button>
            {onMakePayment && supplier.currentBalance > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                onClick={() => {
                  onClose();
                  onMakePayment(supplier);
                }}
                leftIcon={<Wallet className="w-3.5 h-3.5" />}
              >
                Make Payment
              </Button>
            )}
            {onEdit && (
              <Button
                variant="gold"
                size="sm"
                onClick={() => {
                  onClose();
                  onEdit(supplier);
                }}
              >
                Edit Supplier
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Contact & Payable Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-2 text-xs">
            <h4 className="font-bold text-slate-800 uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-[#071F49]" />
              Vendor Contact Info
            </h4>
            <div className="flex items-center gap-2 text-slate-600">
              <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="font-semibold text-slate-900">{supplier.phone}</span>
            </div>
            {supplier.email && (
              <div className="flex items-center gap-2 text-slate-600">
                <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{supplier.email}</span>
              </div>
            )}
            <div className="flex items-start gap-2 text-slate-600">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
              <span>{supplier.address || 'Address not recorded'}</span>
            </div>
          </div>

          <div className="p-4 bg-[#071F49] text-white rounded-2xl flex flex-col justify-between">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 block mb-1">
                Outstanding Balance Payable
              </span>
              <div className="text-2xl font-black text-[#F5B51B] font-mono">
                {formatCurrency(supplier.currentBalance)}
              </div>
              <p className="text-[11px] text-slate-300 mt-1">
                Net liability owed to this publisher/vendor
              </p>
            </div>
            <div className="mt-3">
              {supplier.isActive ? (
                <Badge variant="success" size="sm" dot>
                  Active Vendor
                </Badge>
              ) : (
                <Badge variant="danger" size="sm">
                  Deactivated
                </Badge>
              )}
            </div>
          </div>
        </div>

        {/* Purchase Invoices History */}
        <div>
          <div className="flex items-center justify-between mb-2.5 flex-wrap gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Receipt className="w-4 h-4 text-[#071F49]" />
              Purchase History References ({purchases.length})
            </h4>
            {purchases.length > 0 ? (
              <span className="text-[11px] text-slate-500 font-medium">
                Billed: {formatCurrency(reconciliation.totalPurchased)} | Settled:{' '}
                {formatCurrency(reconciliation.settlementPaymentsTotal)}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">Past stock shipments</span>
            )}
          </div>

          {loadingPurchases ? (
            <div className="p-6 text-center text-xs text-slate-400">Loading purchase records...</div>
          ) : purchases.length === 0 ? (
            <div className="p-6 text-center border border-dashed border-slate-200 rounded-xl text-xs text-slate-400">
              No purchase orders recorded for this supplier yet.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {purchases.map((p) => (
                <div
                  key={p.id}
                  className="p-3 hover:bg-slate-50 transition flex items-center justify-between text-xs cursor-pointer group"
                  onClick={() => onViewPurchase && onViewPurchase(p)}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold font-mono text-[#071F49]">{p.purchaseInvoiceNo}</span>
                      <span className="text-slate-400">•</span>
                      <span className="text-slate-500">{p.items.length} items</span>
                    </div>
                    <span className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                      <Calendar className="w-3 h-3" />
                      {p.purchaseDate}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <span className="font-mono font-bold text-slate-900 block">
                        {formatCurrency(p.grandTotal)}
                      </span>
                      <span className="text-[10px] text-slate-500 capitalize">
                        {p.paymentMethod.replace('_', ' ')}
                      </span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Supplier Payment Settlement History */}
        <div>
          <div className="flex items-center justify-between mb-2.5 flex-wrap gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-emerald-700" />
              Payment & Settlement History ({payments.length})
            </h4>
            {payments.length > 0 && (
              <span className="text-[11px] text-emerald-700 font-semibold">
                Total Paid: {formatCurrency(reconciliation.settlementPaymentsTotal)}
              </span>
            )}
          </div>

          {loadingPurchases ? (
            <div className="p-4 text-center text-xs text-slate-400">Loading payment records...</div>
          ) : payments.length === 0 ? (
            <div className="p-4 text-center border border-dashed border-slate-200 rounded-xl text-xs text-slate-400">
              No supplier payments recorded yet.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-56 overflow-y-auto">
              {payments.map((pay) => (
                <div
                  key={pay.id}
                  className="p-3 hover:bg-slate-50 transition flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold font-mono text-[#071F49]">{pay.receiptNo}</span>
                      <span className="text-slate-400">•</span>
                      <span className="text-slate-600 capitalize">
                        {pay.paymentMode.replace('_', ' ')}
                      </span>
                      {pay.transactionReference && (
                        <>
                          <span className="text-slate-400">•</span>
                          <span className="text-slate-500 font-mono text-[11px]">
                            Ref: {pay.transactionReference}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5 flex-wrap">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        {formatDate(pay.paymentDate)}
                      </span>
                      {pay.notes && (
                        <span className="text-slate-500 truncate max-w-xs">{pay.notes}</span>
                      )}
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="font-mono font-bold text-emerald-700 block">
                      -{formatCurrency(pay.amount)}
                    </span>
                    <span className="text-[10px] text-slate-400">Paid</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};
