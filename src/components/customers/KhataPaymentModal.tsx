import React, { useState, useEffect } from 'react';
import { AlertCircle, CheckCircle2, Receipt } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Input } from '../common/Input';
import { Select } from '../common/Select';
import { Button } from '../common/Button';
import { WhatsAppIcon } from '../common/WhatsAppIcon';
import type { CustomerDocument, PaymentDocument } from '../../types/database';
import { recordCustomerPaymentTransaction } from '../../services/ledgerService';
import { getCustomerAccountingDetails } from '../../services/dueDateService';
import type { SubAccountAccountingSummary } from '../../utils/subAccountHelpers';
import { formatCurrency, getBusinessTodayYMD } from '../../utils/formatters';
import { WhatsAppMessageModal } from '../common/WhatsAppMessageModal';
import { buildPaymentReceivedWhatsAppMessage } from '../../utils/whatsappTemplates';

export interface KhataPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: CustomerDocument | null;
  initialSubAccountId?: string;
  onSuccess: () => void;
}

export const KhataPaymentModal: React.FC<KhataPaymentModalProps> = ({
  isOpen,
  onClose,
  customer,
  initialSubAccountId,
  onSuccess,
}) => {
  const [amount, setAmount] = useState<number | ''>('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'bank_transfer' | 'cheque'>('cash');
  const [transactionReference, setTransactionReference] = useState('');
  const [receiptNo, setReceiptNo] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => getBusinessTodayYMD());
  const [notes, setNotes] = useState('');
  const [selectedSubAccountId, setSelectedSubAccountId] = useState<string>('');
  const [paymentSessionId, setPaymentSessionId] = useState<string>('');
  const [subSummaries, setSubSummaries] = useState<Map<string, SubAccountAccountingSummary>>(new Map());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Success state with receipt info
  const [paymentSuccess, setPaymentSuccess] = useState<{
    receiptNo: string;
    paymentId: string;
    amount: number;
    paymentMode: 'cash' | 'bank_transfer' | 'cheque';
    transactionReference?: string;
    paymentDate: string;
    newBalance: number;
    subAccountName?: string;
    subAccountNewBalance?: number;
  } | null>(null);
  const [isWhatsAppOpen, setIsWhatsAppOpen] = useState(false);

  useEffect(() => {
    if (isOpen && customer) {
      const bal = customer.currentBalance || 0;
      const defaultSubId = initialSubAccountId || '';
      setSelectedSubAccountId(defaultSubId);
      setPaymentSessionId(
        `PAYKHATA-${customer.id.slice(0, 8)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      );
      setPaymentMode('cash');
      setTransactionReference('');
      setReceiptNo('');
      setPaymentDate(getBusinessTodayYMD());
      setNotes('');
      setFormError(null);
      setIsSubmitting(false);
      setPaymentSuccess(null);
      setIsWhatsAppOpen(false);

      if (customer.type === 'wholesaler' && (customer.subAccounts?.length || 0) > 0) {
        getCustomerAccountingDetails(
          customer.id,
          Number(customer.currentBalance) || 0,
          customer.subAccounts || []
        )
          .then((res) => {
            setSubSummaries(res.subAccountSummaries);
            if (defaultSubId) {
              const subDebt = res.subAccountSummaries.get(defaultSubId)?.remainingDebt ?? 0;
              setAmount(subDebt > 0 ? subDebt : bal > 0 ? bal : '');
            } else {
              setAmount(bal > 0 ? bal : '');
            }
          })
          .catch(() => {
            setSubSummaries(new Map());
            setAmount(bal > 0 ? bal : '');
          });
      } else {
        setSubSummaries(new Map());
        setAmount(bal > 0 ? bal : '');
      }
    }
  }, [isOpen, customer, initialSubAccountId]);

  const handleClose = () => {
    setPaymentSuccess(null);
    setIsWhatsAppOpen(false);
    onClose();
  };

  const currentBal = customer?.currentBalance || 0;
  const numAmount = Number(amount) || 0;
  const remainingBalance = Math.round((currentBal - numAmount) * 100) / 100;
  const selectedSubAccount =
    customer?.subAccounts?.find((s) => s.id === selectedSubAccountId) || null;
  const selectedSubPendingDebt = selectedSubAccount
    ? subSummaries.get(selectedSubAccount.id)?.remainingDebt ?? (Number(selectedSubAccount.openingBalance) || 0)
    : undefined;
  const remainingSubBalance =
    selectedSubPendingDebt !== undefined
      ? Math.round((selectedSubPendingDebt - numAmount) * 100) / 100
      : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!customer) {
      setFormError('Customer is missing.');
      return;
    }

    if (!numAmount || numAmount <= 0) {
      setFormError('Please enter a valid payment amount greater than zero.');
      return;
    }

    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const result = await recordCustomerPaymentTransaction({
        customerId: customer.id,
        amount: numAmount,
        paymentMode,
        transactionReference: transactionReference.trim() || undefined,
        receiptNo: receiptNo.trim() || undefined,
        paymentDate,
        notes: notes.trim() || undefined,
        subAccountId: selectedSubAccount?.id || undefined,
        subAccountName: selectedSubAccount?.name || undefined,
        paymentSessionId: paymentSessionId || undefined,
      });

      setPaymentSuccess({
        receiptNo: result.receiptNo,
        paymentId: result.paymentId,
        amount: numAmount,
        paymentMode,
        transactionReference: transactionReference.trim() || undefined,
        paymentDate,
        newBalance: result.newBalance,
        subAccountName: selectedSubAccount?.name,
        subAccountNewBalance: result.subAccountNewBalance,
      });

      onSuccess();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to record Khata payment.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const paymentDocSnapshot: PaymentDocument | null = paymentSuccess && customer ? {
    id: paymentSuccess.paymentId || 'receipt_' + paymentSuccess.receiptNo,
    receiptNo: paymentSuccess.receiptNo,
    targetType: 'customer_credit',
    referenceId: customer.id,
    partyName: customer.name,
    ...(selectedSubAccount ? { subAccountId: selectedSubAccount.id, subAccountName: selectedSubAccount.name } : {}),
    amount: paymentSuccess.amount,
    paymentDate: paymentSuccess.paymentDate,
    paymentMode: paymentSuccess.paymentMode,
    transactionReference: paymentSuccess.transactionReference,
    receivedByUserId: 'cashier',
    notes: notes.trim() || undefined,
    createdAt: new Date().toISOString(),
  } : null;

  const customerDisplayLabel = customer?.shopName
    ? `${customer.shopName} (${customer.name})`
    : customer?.name || '';

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={handleClose}
        title={
          paymentSuccess
            ? 'Payment Receipt Voucher'
            : `Record Payment from Customer: ${customerDisplayLabel}`
        }
        description={paymentSuccess ? `Customer: ${customerDisplayLabel}` : undefined}
        size="md"
        footer={
          paymentSuccess ? (
            <div className="flex items-center justify-between w-full">
              <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Receipt #{paymentSuccess.receiptNo} Recorded
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsWhatsAppOpen(true)}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow-xs"
                >
                  <WhatsAppIcon className="w-3.5 h-3.5" />
                  <span>Share on WhatsApp</span>
                </button>
                <Button variant="outline" type="button" onClick={handleClose}>
                  Done
                </Button>
              </div>
            </div>
          ) : undefined
        }
      >
        {paymentSuccess ? (
          <div className="space-y-4 py-2">
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-start gap-3">
              <div className="p-2 bg-emerald-100 rounded-xl text-emerald-700 shrink-0">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-emerald-900">Payment Successfully Recorded</h4>
                <p className="text-xs text-emerald-700">
                  Customer ledger and balance have been updated atomically. You can now share a professional WhatsApp receipt voucher directly with the customer.
                </p>
              </div>
            </div>

            {/* Receipt Summary Card */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
              <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
                <span className="text-slate-500 flex items-center gap-1">
                  <Receipt className="w-3.5 h-3.5" /> Receipt Number:
                </span>
                <span className="font-mono font-bold text-slate-900">{paymentSuccess.receiptNo}</span>
              </div>
              <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
                <span className="text-slate-500">Payment Date:</span>
                <span className="font-medium text-slate-800">{paymentSuccess.paymentDate}</span>
              </div>
              <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
                <span className="text-slate-500">Payment Mode:</span>
                <span className="font-semibold text-slate-800 uppercase text-[11px] bg-slate-200/60 px-2 py-0.5 rounded">
                  {paymentSuccess.paymentMode.replace('_', ' ')}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
                <span className="text-slate-500">Amount Received:</span>
                <span className="font-mono font-black text-emerald-700 text-sm">
                  {formatCurrency(paymentSuccess.amount)}
                </span>
              </div>
              {paymentSuccess.subAccountName && (
                <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
                  <span className="text-slate-500">Sub-Shop ({paymentSuccess.subAccountName}):</span>
                  <span className="font-mono font-bold text-blue-900">
                    {paymentSuccess.subAccountNewBalance !== undefined
                      ? `Remaining: ${formatCurrency(paymentSuccess.subAccountNewBalance)}`
                      : 'Credited'}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-slate-500">Updated Main Wholesaler Balance:</span>
                <span
                  className={`font-mono font-black text-sm ${
                    paymentSuccess.newBalance > 0
                      ? 'text-rose-700'
                      : paymentSuccess.newBalance < 0
                      ? 'text-sky-700'
                      : 'text-emerald-700'
                  }`}
                >
                  {formatCurrency(paymentSuccess.newBalance)}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <form id="khata-payment-form" onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-700 px-3 py-2 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{formError}</span>
              </div>
            )}

            {/* Balance Status Banner */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
              <div>
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block font-semibold">
                  Current Outstanding Balance
                </span>
                <span
                  className={`text-lg font-black ${
                    currentBal > 0 ? 'text-rose-600' : currentBal < 0 ? 'text-sky-600' : 'text-emerald-600'
                  }`}
                >
                  {formatCurrency(currentBal)}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block font-semibold">
                  Remaining After Payment
                </span>
                <span
                  className={`text-lg font-black ${
                    remainingBalance <= 0 ? 'text-emerald-600' : 'text-slate-800'
                  }`}
                >
                  {formatCurrency(remainingBalance)}
                </span>
              </div>
            </div>

            {/* Sub-Shop Attribution Selector for Wholesalers */}
            {customer?.type === 'wholesaler' && (customer.subAccounts?.length || 0) > 0 && (
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
                <Select
                  label="Payment Received From (Main Wholesaler or Sub-Shop)"
                  value={selectedSubAccountId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedSubAccountId(nextId);
                    if (nextId) {
                      const subDebt = subSummaries.get(nextId)?.remainingDebt;
                      if (subDebt !== undefined && subDebt > 0) {
                        setAmount(subDebt);
                      }
                    } else if (currentBal > 0) {
                      setAmount(currentBal);
                    }
                  }}
                  options={[
                    { value: '', label: 'Main Wholesaler (General / Unallocated Khata)' },
                    ...(customer.subAccounts || []).map((sub) => {
                      const debt = subSummaries.get(sub.id)?.remainingDebt;
                      const debtSuffix =
                        debt !== undefined ? ` — Pending: ${formatCurrency(debt)}` : '';
                      return {
                        value: sub.id,
                        label: `${sub.name}${sub.city ? ` (${sub.city})` : ''}${debtSuffix}`,
                      };
                    }),
                  ]}
                />
                {selectedSubAccount && remainingSubBalance !== undefined && (
                  <div className="flex items-center justify-between text-[11px] px-1 text-blue-900">
                    <span>Sub-Shop Pending Debt: <strong>{formatCurrency(selectedSubPendingDebt || 0)}</strong></span>
                    <span>
                      Remaining Sub-Shop Balance:{' '}
                      <strong className={remainingSubBalance > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                        {formatCurrency(remainingSubBalance)}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Payment Amount & Date */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Payment Amount (PKR) *"
                type="number"
                min="1"
                step="any"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value === '' ? '' : parseFloat(e.target.value))}
                required
                autoFocus
              />

              <Input
                label="Payment Date *"
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
              />
            </div>

            {/* Payment Method */}
            <Select
              label="Payment Method *"
              value={paymentMode}
              onChange={(e) => setPaymentMode(e.target.value as any)}
              options={[
                { value: 'cash', label: 'Cash at Counter' },
                { value: 'bank_transfer', label: 'Bank Transfer (Meezan / HBL / EasyPaisa)' },
                { value: 'cheque', label: 'Bank Cheque' },
              ]}
              required
            />

            {/* Reference / Cheque No & Receipt / Voucher # */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label={paymentMode === 'cheque' ? 'Cheque Number *' : 'Transaction Ref / Slip #'}
                type="text"
                placeholder={paymentMode === 'cheque' ? 'e.g. CHQ-99042' : 'e.g. TID-77881 / Cash Slip'}
                value={transactionReference}
                onChange={(e) => setTransactionReference(e.target.value)}
                required={paymentMode === 'cheque'}
              />

              <Input
                label="Receipt / Voucher # (Optional)"
                type="text"
                placeholder="Leave empty for auto-generated"
                value={receiptNo}
                onChange={(e) => setReceiptNo(e.target.value)}
              />
            </div>

            {/* Payment Notes / Remarks */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Payment Notes / Remarks
              </label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#071F49]/20"
                placeholder="e.g. Paid by brother Haji Aslam at shop / Weekly installment"
              />
            </div>

            {/* Modal Footer Actions */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <Button type="button" variant="outline" onClick={handleClose} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="bg-[#071F49] hover:bg-[#071F49]/90 text-white font-bold"
                disabled={isSubmitting || !numAmount || numAmount <= 0}
              >
                {isSubmitting ? (
                  'Recording Payment...'
                ) : (
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Record Payment ({formatCurrency(numAmount)})
                  </span>
                )}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* WhatsApp Payment Receipt Modal */}
      {isWhatsAppOpen && paymentSuccess && customer && paymentDocSnapshot && (
        <WhatsAppMessageModal
          isOpen={isWhatsAppOpen}
          onClose={() => setIsWhatsAppOpen(false)}
          initialCustomerName={customer.name}
          initialPhone={customer.phone || ''}
          customerId={customer.id}
          messageType="payment_receipt"
          relatedInvoiceNo={paymentSuccess.receiptNo}
          defaultMessageText={buildPaymentReceivedWhatsAppMessage({
            payment: paymentDocSnapshot,
            customerName: customer.name,
            updatedBalance: paymentSuccess.newBalance,
          })}
        />
      )}
    </>
  );
};
