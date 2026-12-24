import React, { useState, useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { Modal } from '../../common/Modal';
import { Input } from '../../common/Input';
import { Select } from '../../common/Select';
import { Button } from '../../common/Button';
import type { SupplierDocument } from '../../../types/database';
import {
  recordSupplierPaymentTransaction,
  validateAndComputeSupplierPayment,
} from '../../../services/supplierService';
import { useAuth } from '../../../hooks/useAuth';
import { formatCurrency } from '../../../utils/money';
import { getBusinessTodayYMD } from '../../../utils/formatters';

export interface SupplierPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  supplier: SupplierDocument | null;
  onSuccess: () => void;
}

export const SupplierPaymentModal: React.FC<SupplierPaymentModalProps> = ({
  isOpen,
  onClose,
  supplier,
  onSuccess,
}) => {
  const { currentUser } = useAuth();
  const [amount, setAmount] = useState<number | ''>('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'bank_transfer' | 'cheque'>('cash');
  const [transactionReference, setTransactionReference] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => getBusinessTodayYMD());
  const [notes, setNotes] = useState('');
  const [receiptNo, setReceiptNo] = useState('');
  const [isConfirming, setIsConfirming] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const sessionIdRef = useRef('');

  useEffect(() => {
    if (isOpen && supplier) {
      const bal = Number(supplier.currentBalance) || 0;
      setAmount(bal > 0 ? bal : '');
      setPaymentMode('cash');
      setTransactionReference('');
      setPaymentDate(getBusinessTodayYMD());
      setNotes('');
      setReceiptNo('');
      setIsConfirming(false);
      setFormError(null);
      setIsSubmitting(false);
      sessionIdRef.current = `SUP_SESS_${supplier.id.slice(0, 8)}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}`;
    }
  }, [isOpen, supplier]);

  const currentBal = Number(supplier?.currentBalance) || 0;
  const numAmount = Number(amount) || 0;
  const validationCheck = validateAndComputeSupplierPayment(currentBal, numAmount);
  const remainingBalance = Math.max(0, Math.round((currentBal - numAmount) * 100) / 100);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!supplier) {
      setFormError('Supplier is missing.');
      return;
    }

    if (!validationCheck.isValid) {
      setFormError(validationCheck.error || 'Please enter a valid payment amount.');
      setIsConfirming(false);
      return;
    }

    if (!isConfirming) {
      setIsConfirming(true);
      return;
    }

    setIsSubmitting(true);
    try {
      await recordSupplierPaymentTransaction(
        {
          supplierId: supplier.id,
          amount: validationCheck.paymentAmount,
          paymentMode,
          transactionReference: transactionReference.trim() || undefined,
          paymentDate,
          receiptNo: receiptNo.trim() || undefined,
          notes: notes.trim() || undefined,
          paymentSessionId: sessionIdRef.current,
        },
        currentUser?.uid || 'admin',
        currentUser?.email || 'admin@sadiqbookagency.com'
      );

      onSuccess();
      onClose();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to record supplier payment.');
      setIsConfirming(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!supplier) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Record Payment to Supplier: ${supplier.companyName}`}
      size="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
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
              Current Payable Liability
            </span>
            <span className="text-lg font-black text-rose-600">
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

        {/* Payment Amount & Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Payment Amount (PKR) *"
            type="number"
            min="1"
            max={currentBal > 0 ? currentBal : undefined}
            step="any"
            value={amount}
            disabled={isConfirming}
            onChange={(e) => setAmount(e.target.value === '' ? '' : Number(e.target.value))}
            placeholder="e.g. 50000"
            required
            autoFocus
          />

          <Input
            label="Payment Date *"
            type="date"
            value={paymentDate}
            disabled={isConfirming}
            onChange={(e) => setPaymentDate(e.target.value)}
            required
          />
        </div>

        {/* Payment Mode */}
        <Select
          label="Payment Method *"
          value={paymentMode}
          disabled={isConfirming}
          onChange={(e) =>
            setPaymentMode(e.target.value as 'cash' | 'bank_transfer' | 'cheque')
          }
          options={[
            { value: 'cash', label: 'Cash (Drawer Outflow)' },
            { value: 'bank_transfer', label: 'Bank Transfer (Online/Bank Account)' },
            { value: 'cheque', label: 'Cheque / Clearing Voucher' },
          ]}
          required
        />

        {/* Reference / Cheque No & Voucher */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label={paymentMode === 'cheque' ? 'Cheque Number' : 'Transaction Ref / Slip #'}
            type="text"
            value={transactionReference}
            disabled={isConfirming}
            onChange={(e) => setTransactionReference(e.target.value)}
            placeholder={paymentMode === 'cheque' ? 'e.g. CHQ-481920' : 'e.g. TXN-10293'}
          />

          <Input
            label="Receipt / Voucher # (Optional)"
            type="text"
            value={receiptNo}
            disabled={isConfirming}
            onChange={(e) => setReceiptNo(e.target.value)}
            placeholder="Leave empty for auto-generated"
          />
        </div>

        {/* Notes */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Payment Notes / Remarks
          </label>
          <textarea
            value={notes}
            disabled={isConfirming}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#071F49]/20 disabled:bg-slate-50"
            placeholder="e.g. Settled outstanding bill #INV-2026-081"
          />
        </div>

        {/* Confirmation Summary Before Final Commit */}
        {isConfirming && (
          <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs space-y-1.5 text-amber-950">
            <div className="font-bold flex items-center gap-1.5 text-amber-900">
              <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
              <span>Confirm Supplier Settlement Payment</span>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1 text-[11px]">
              <span className="text-amber-800">Supplier:</span>
              <span className="font-bold text-right">{supplier.companyName}</span>
              <span className="text-amber-800">Current Payable:</span>
              <span className="font-mono text-right">{formatCurrency(currentBal)}</span>
              <span className="text-amber-800">Payment Amount:</span>
              <span className="font-mono font-bold text-emerald-800 text-right">
                -{formatCurrency(validationCheck.paymentAmount)}
              </span>
              <span className="text-amber-800">Remaining Payable:</span>
              <span className="font-mono font-bold text-right">
                {formatCurrency(validationCheck.remainingBalance)}
              </span>
              <span className="text-amber-800">Method / Date:</span>
              <span className="text-right font-semibold capitalize">
                {paymentMode.replace('_', ' ')} • {paymentDate}
              </span>
            </div>
          </div>
        )}

        {/* Modal Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
          {isConfirming ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsConfirming(false)}
                disabled={isSubmitting}
              >
                Back / Edit
              </Button>
              <Button
                type="submit"
                className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold"
                disabled={isSubmitting}
              >
                {isSubmitting ? (
                  'Saving Payment...'
                ) : (
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Confirm & Save Payment ({formatCurrency(validationCheck.paymentAmount)})
                  </span>
                )}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="bg-[#071F49] hover:bg-[#071F49]/90 text-white font-bold"
                disabled={isSubmitting || currentBal <= 0}
              >
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Record Settlement ({formatCurrency(numAmount)})
                </span>
              </Button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
};
