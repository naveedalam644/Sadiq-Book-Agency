import React from 'react';
import { createPortal } from 'react-dom';
import { Printer, Receipt, ShieldAlert, X, MapPin, Phone, Check } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../common/Button';
import { WhatsAppIcon } from '../common/WhatsAppIcon';
import type { RoughBillDocument } from '../../types/database';
import { amountToWords, formatDate } from '../../utils/formatters';
import { formatRoughBillItemHierarchy } from '../../utils/roughBillBookHelpers';
import { openWhatsAppWebChat } from '../../services/whatsappService';

export interface RoughBillPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  bill: RoughBillDocument | null;
}

export const RoughBillPrintModal: React.FC<RoughBillPrintModalProps> = ({
  isOpen,
  onClose,
  bill,
}) => {
  const navigate = useNavigate();
  if (!isOpen || !bill) return null;

  const isPublisherOrder = bill.billType === 'publisher_order';
  const totalQuantity = bill.items.reduce((acc, i) => acc + (Number(i.quantity) || 0), 0);
  const hasAnyItemDiscount =
    bill.totalDiscount > 0 || bill.items.some((i) => (Number(i.discountPercent) || 0) > 0);

  const handlePrint = () => {
    window.print();
  };

  const handleShareWhatsApp = () => {
    const headerTitle = isPublisherOrder ? '📦 PURCHASE ORDER' : '📋 ESTIMATE / QUOTATION';
    const lines = [
      `*${headerTitle}*`,
      `*SADIQ BOOK AGENCY*`,
      `--------------------------------`,
      `*Bill No:* ${bill.billNo}`,
      `*Party / Name:* ${bill.partyName}`,
      bill.phone ? `*Phone:* ${bill.phone}` : null,
      `*Date:* ${bill.date}`,
      `--------------------------------`,
      `*ITEMS:*`,
      ...bill.items.map(
        (i, idx) =>
          `${idx + 1}. ${i.title} (${formatRoughBillItemHierarchy(i)})\n   Qty: ${i.quantity} x Rs. ${i.unitPrice} = *Rs. ${i.lineTotal}*`
      ),
      `--------------------------------`,
      `*Total Items:* ${totalQuantity}`,
      `*Grand Total:* *Rs. ${bill.grandTotal}*`,
      `--------------------------------`,
      isPublisherOrder
        ? `Please confirm delivery & stock availability.\nThank you! • Sadiq Book Agency`
        : `*Notice:* This is an informal estimate / quotation only, not an official tax invoice.\nThank you for choosing Sadiq Book Agency!`,
    ]
      .filter(Boolean)
      .join('\n');

    openWhatsAppWebChat(bill.phone || '', lines);
  };

  const handleLoadInPOS = () => {
    try {
      sessionStorage.setItem(
        'sba_preload_rough_bill',
        JSON.stringify({
          billNo: bill.billNo,
          partyName: bill.partyName,
          items: bill.items,
        })
      );
      navigate('/pos');
    } catch {
      navigate('/pos');
    }
  };

  return createPortal(
    <div className="rough-bill-print-modal-root fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:p-0 print:bg-white print:static print:inset-auto print:block">
      <div className="rough-bill-dialog-container bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[95vh] flex flex-col overflow-hidden print:shadow-none print:max-h-none print:rounded-none print:w-full print:block">
        {/* Top Control Bar (Hidden on print) */}
        <div className="flex flex-wrap items-center justify-between px-4 sm:px-6 py-3 bg-[#071F49] text-white print:hidden shrink-0 gap-3">
          <div className="flex items-center gap-3">
            <h2 className="font-bold text-sm sm:text-base flex items-center gap-2">
              <Printer className="w-4 h-4 text-[#F5B51B]" />
              {isPublisherOrder ? 'Publisher Order Draft — A4 View' : 'Customer Quotation — A4 View'}
            </h2>
            <span className="hidden sm:inline-block px-2.5 py-0.5 bg-white/10 text-amber-300 text-xs font-mono rounded-md border border-white/15">
              {bill.billNo}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F5B51B] hover:bg-[#e5a810] text-slate-950 font-bold text-xs rounded-lg shadow-sm cursor-pointer transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print A4 Rough Bill</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-300 hover:text-white rounded-lg cursor-pointer transition-colors"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Preview Scroll Area */}
        <div className="rough-bill-scroll-area flex-1 overflow-y-auto bg-slate-200/80 p-3 sm:p-6 print:p-0 print:bg-white print:overflow-visible">
          {/* A4 Commercial Sheet Matching POS A4InvoiceModal */}
          <div
            id="rough-bill-a4-sheet"
            className="bg-white text-black font-sans mx-auto transition-all shadow-md print:shadow-none print:border-none border border-slate-300 print:p-0 print:m-0 print:w-full print:max-w-full print:min-h-0 w-full max-w-[210mm] min-h-[297mm] p-8 sm:p-10"
            style={{ boxSizing: 'border-box' }}
          >
            {/* 1. SHOP HEADER */}
            <div className="text-center border-b-2 border-black pb-3 mb-4 print:pb-2 print:mb-2">
              <h1 className="text-2xl sm:text-3xl print:text-2xl font-black tracking-wide text-black uppercase mb-1">
                SADIQ BOOK AGENCY
              </h1>
              <p className="text-xs sm:text-sm font-semibold text-slate-700 uppercase tracking-widest mb-1.5">
                Wholesale &amp; Retail Booksellers
              </p>
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-black mb-2">
                <span className="flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-black inline" />
                  Address: <strong className="font-bold">Udyana Market Mingora Swat</strong>
                </span>
                <span className="text-slate-400">|</span>
                <span className="flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-black inline" />
                  Contact No: <strong className="font-mono font-bold">03449633526 , 03425822259, 03035822258</strong>
                </span>
              </div>
              <div className="inline-block px-3 py-0.5 bg-amber-50 print:bg-slate-100 text-black border border-black rounded-sm text-[11px] font-black uppercase tracking-wider">
                {isPublisherOrder
                  ? 'PURCHASE ORDER DRAFT — ROUGH BILL'
                  : 'ESTIMATE / QUOTATION — NOT A TAX INVOICE'}
              </div>
            </div>

            {/* 2. PARTY & REFERENCE META */}
            <div className="border border-black rounded-sm mb-4 print:mb-3 text-xs">
              <div className="grid grid-cols-2 divide-x divide-black">
                {/* Left Side: Party / Customer / School Info */}
                <div className="p-2.5 print:p-2 space-y-1">
                  <div className="flex">
                    <span className="w-28 font-bold text-slate-700 shrink-0">
                      {isPublisherOrder ? 'Publisher:' : 'Customer:'}
                    </span>
                    <span className="font-black text-black text-sm uppercase">
                      {bill.partyName}
                    </span>
                  </div>
                  {bill.phone && (
                    <div className="flex">
                      <span className="w-28 font-bold text-slate-700 shrink-0">Phone:</span>
                      <span className="font-mono font-semibold text-black">{bill.phone}</span>
                    </div>
                  )}
                  <div className="flex">
                    <span className="w-28 font-bold text-slate-700 shrink-0">Document Type:</span>
                    <span className="font-semibold text-black">
                      {isPublisherOrder ? 'Publisher Order Draft' : 'Customer / School Quotation'}
                    </span>
                  </div>
                  {bill.title && (
                    <div className="flex">
                      <span className="w-28 font-bold text-slate-700 shrink-0">Description:</span>
                      <span className="font-medium text-black">{bill.title}</span>
                    </div>
                  )}
                </div>

                {/* Right Side: Reference Info */}
                <div className="p-2.5 print:p-2 space-y-1 bg-slate-50/50 print:bg-transparent">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-700">Reference No:</span>
                    <span className="font-mono font-black text-black text-sm">
                      {bill.billNo}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-700">Date:</span>
                    <span className="font-mono text-black">{formatDate(bill.date)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-700">Total Titles / Qty:</span>
                    <span className="font-mono font-semibold text-black">
                      {bill.items.length} / {totalQuantity} Units
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-700">Status:</span>
                    <span className="font-bold uppercase text-black">Rough Draft</span>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. ITEM TABLE (Multi-page safe with repeating thead) */}
            <div className="border border-black mb-4 print:mb-3">
              <table className="w-full text-left border-collapse text-xs print:text-[10.5px]">
                <thead>
                  <tr className="bg-slate-100 print:bg-slate-200 border-b border-black text-black font-bold uppercase text-[10.5px] print:text-[9.5px]">
                    <th className="py-2 px-1.5 print:py-1 print:px-1 text-center w-8 border-r border-black">
                      SNo.
                    </th>
                    <th className="py-2 px-2.5 print:py-1 print:px-1.5 border-r border-black">
                      Book Title / Description
                    </th>
                    <th className="py-2 px-2 print:py-1 print:px-1.5 border-r border-black w-44 print:w-40">
                      Publisher, Series, Class
                    </th>
                    <th className="py-2 px-1.5 print:py-1 print:px-1 text-center w-12 border-r border-black">
                      Qty.
                    </th>
                    <th className="py-2 px-2 print:py-1 print:px-1.5 text-right w-24 print:w-20 border-r border-black">
                      Rate (PKR)
                    </th>
                    {hasAnyItemDiscount && (
                      <th className="py-2 px-2 print:py-1 print:px-1.5 text-center w-16 border-r border-black">
                        Disc %
                      </th>
                    )}
                    <th className="py-2 px-2.5 print:py-1 print:px-1.5 text-right w-28 print:w-24">
                      Total Amount (PKR)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-300 print:divide-slate-400 text-xs print:text-[10px]">
                  {bill.items.map((item, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 print:hover:bg-transparent">
                      <td className="py-1.5 px-1.5 print:py-0.5 print:px-1 text-center font-mono border-r border-black text-slate-600 print:text-black">
                        {idx + 1}
                      </td>
                      <td className="py-1.5 px-2.5 print:py-0.5 print:px-1.5 border-r border-black">
                        <div className="font-bold text-black leading-snug">{item.title}</div>
                        {item.sku && (
                          <div className="text-[10px] print:text-[9px] text-slate-500 font-mono">
                            {item.sku}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5 px-2 print:py-0.5 print:px-1.5 border-r border-black text-slate-700 print:text-black text-[11px] print:text-[9.5px]">
                        {formatRoughBillItemHierarchy(item)}
                      </td>
                      <td className="py-1.5 px-1.5 print:py-0.5 print:px-1 text-center font-bold text-black border-r border-black">
                        {item.quantity}
                      </td>
                      <td className="py-1.5 px-2 print:py-0.5 print:px-1.5 text-right font-mono text-black border-r border-black">
                        {(Number(item.unitPrice) || 0).toFixed(2)}
                      </td>
                      {hasAnyItemDiscount && (
                        <td className="py-1.5 px-2 print:py-0.5 print:px-1.5 text-center font-mono text-black border-r border-black">
                          {Number(item.discountPercent) > 0 ? `${item.discountPercent}%` : '0%'}
                        </td>
                      )}
                      <td className="py-1.5 px-2.5 print:py-0.5 print:px-1.5 text-right font-mono font-bold text-black">
                        {(Number(item.lineTotal) || 0).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 4. FINANCIAL SUMMARY & WORDS */}
            <div className="rough-bill-summary-section grid grid-cols-12 gap-3 mb-6 print:mb-3 text-xs">
              {/* Left Column: Amount in Words, Disclaimer & Notes */}
              <div className="col-span-7 flex flex-col justify-between border border-black p-3 print:p-2 rounded-sm space-y-2">
                <div>
                  <div className="text-[10px] font-bold text-slate-600 uppercase tracking-wider mb-0.5">
                    Amount In Words:
                  </div>
                  <div className="font-bold text-slate-900 capitalize text-xs print:text-[11px]">
                    {amountToWords(bill.grandTotal)}
                  </div>
                </div>

                {bill.notes && (
                  <div className="border-t border-slate-300 pt-2 space-y-0.5 text-[10.5px]">
                    <span className="font-bold text-black uppercase tracking-wider block text-[10px]">
                      Notes / Remarks:
                    </span>
                    <p className="font-semibold text-slate-800 italic whitespace-pre-wrap bg-slate-50 border border-slate-200 p-1.5 rounded-xs text-[10px] leading-tight">
                      {bill.notes}
                    </p>
                  </div>
                )}

                <div className="border-t border-slate-300 pt-2 flex items-start gap-2 text-[10px] text-slate-700">
                  <ShieldAlert className="w-3.5 h-3.5 text-black shrink-0 mt-0.5" />
                  <span>
                    Notice: This is an informal estimate / order draft only and not an official tax invoice. It does not alter physical store inventory or customer ledger balances.
                  </span>
                </div>
              </div>

              {/* Right Column: Financial Totals */}
              <div className="col-span-5 border border-black divide-y divide-black rounded-sm text-xs">
                <div className="flex justify-between py-1.5 px-3 print:py-1 print:px-2">
                  <span className="font-bold text-slate-700">Total Quantity:</span>
                  <span className="font-mono font-bold">{totalQuantity} Units</span>
                </div>
                <div className="flex justify-between py-1.5 px-3 print:py-1 print:px-2">
                  <span className="font-bold text-slate-700">Subtotal:</span>
                  <span className="font-mono">PKR {(Number(bill.subtotal) || 0).toFixed(2)}</span>
                </div>
                {bill.totalDiscount > 0 && (
                  <div className="flex justify-between py-1.5 px-3 print:py-1 print:px-2 bg-slate-50 print:bg-slate-100 text-emerald-800 font-bold">
                    <span>Discount Given:</span>
                    <span className="font-mono">
                      -PKR {(Number(bill.totalDiscount) || 0).toFixed(2)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between py-2 px-3 print:py-1.5 print:px-2 bg-slate-100 print:bg-slate-200 font-black text-sm border-t-2 border-black">
                  <span className="text-black">Estimated Total:</span>
                  <span className="font-mono text-black">
                    PKR {(Number(bill.grandTotal) || 0).toFixed(2)}
                  </span>
                </div>
              </div>
            </div>

            {/* 5. SIGNATURES */}
            <div className="rough-bill-signatures-section pt-8 print:pt-4 mt-4 print:mt-2 border-t border-slate-400">
              <div className="flex justify-between items-end text-xs text-black px-4">
                <div className="text-center w-48">
                  <div className="border-b border-black mb-1.5" />
                  <span className="font-bold text-[11px] uppercase">
                    {isPublisherOrder ? 'Supplier / Rep Signature' : "Customer's Signature"}
                  </span>
                </div>

                <div className="text-center w-48">
                  <div className="border-b border-black mb-1.5" />
                  <span className="font-bold text-[11px] uppercase">Authorized Signature / Stamp</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Actions Footer (Hidden on print) */}
        <div className="flex flex-wrap items-center justify-between px-4 py-3 bg-slate-100 border-t border-slate-300 print:hidden shrink-0 gap-3">
          <div className="text-xs text-slate-600 flex items-center gap-1.5">
            <Check className="w-4 h-4 text-emerald-600" />
            <span>
              Format: <strong className="text-slate-900">A4 Standard Commercial Draft</strong>
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button type="button" variant="ghost" onClick={onClose}>
              Close
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handlePrint}
              leftIcon={<Printer className="w-4 h-4 text-[#071F49]" />}
            >
              Print Rough Bill
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleShareWhatsApp}
              leftIcon={<WhatsAppIcon className="w-4 h-4" />}
            >
              Share on WhatsApp
            </Button>

            {!isPublisherOrder && (
              <Button
                type="button"
                variant="gold"
                size="sm"
                onClick={handleLoadInPOS}
                leftIcon={<Receipt className="w-4 h-4 text-[#071F49]" />}
              >
                Convert to POS Bill
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Global Print Media Stylesheet for Multi-page Safe A4 Rough Bill Printing */}
      <style>{`
        @media print {
          #root,
          body > *:not(.rough-bill-print-modal-root) {
            display: none !important;
          }

          html, body {
            margin: 0 !important;
            padding: 0 !important;
            height: auto !important;
            min-height: 100% !important;
            overflow: visible !important;
            background: #ffffff !important;
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }

          .rough-bill-print-modal-root {
            position: static !important;
            display: block !important;
            width: 100% !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            background: transparent !important;
            backdrop-filter: none !important;
          }

          .rough-bill-dialog-container {
            position: static !important;
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            border: none !important;
            box-shadow: none !important;
            padding: 0 !important;
            margin: 0 !important;
            background: transparent !important;
          }

          .rough-bill-scroll-area {
            position: static !important;
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            background: #ffffff !important;
          }

          #rough-bill-a4-sheet {
            position: static !important;
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            min-height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
            box-shadow: none !important;
            border: none !important;
            background: #ffffff !important;
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }

          @page {
            size: A4 portrait;
            margin: 8mm 10mm 10mm 10mm;
          }

          table {
            border-collapse: collapse !important;
            width: 100% !important;
          }

          thead {
            display: table-header-group !important;
          }

          tbody {
            display: table-row-group !important;
          }

          tr {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }

          .rough-bill-summary-section {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }

          .rough-bill-signatures-section {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
    </div>,
    document.body
  );
};
