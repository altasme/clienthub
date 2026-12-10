// Per-milestone Acknowledgment Receipt card on the public Bill of Service
// page (src/pages/BillPage.tsx). Locked until its milestone is paid, per
// the operator's own exact required copy for that state (2026-12-10
// redesign) — the locked state also previews the three actions (Download
// PDF, Download PNG, Send via Email) as disabled, so a visitor knows
// what's coming rather than just seeing a vague "not yet" message.
// Once unlocked, fetches the full receipt detail on demand (not eagerly
// on page load, since most visitors won't click into every milestone).

import { useState } from "react";
import { fetchPublicReceipt, emailPublicReceipt, PublicBillApiError, type PublicBillMilestone } from "../lib/publicBillApi";
import { generateReceiptPdfBase64, generateReceiptImageDataUrl } from "../lib/receiptPdf";

const MONEY_FORMATTER = new Intl.NumberFormat("en-US");
function formatMoney(amount: number): string {
  return `₱${MONEY_FORMATTER.format(amount)}`;
}

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
function formatDate(value: string): string {
  return DATE_FORMATTER.format(new Date(value));
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  gcash: "GCash",
  bank_transfer: "Bank Transfer",
  cash: "Cash",
  other: "Other",
};

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export default function AcknowledgmentReceipt({ token, milestone }: { token: string; milestone: PublicBillMilestone }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<"pdf" | "png" | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  if (milestone.status !== "paid" || !milestone.receiptId) {
    return (
      <div className="mt-2 space-y-3">
        <div className="rounded-lg border border-dashed border-ink/15 bg-paper-alt px-4 py-3">
          <p className="text-xs text-ink/50">
            Please settle or pay the amount due above. Upon confirmation, your acknowledgment receipt will show below.
          </p>
        </div>

        <div className="rounded-lg border border-dashed border-ink/15 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-ink/40">
            <span aria-hidden="true">&#128274;</span>
            <span>Acknowledgment Receipt (locked)</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <span className="cursor-not-allowed rounded-full bg-ink/10 px-4 py-1.5 text-xs font-semibold text-ink/40">Download PDF</span>
            <span className="cursor-not-allowed rounded-full bg-ink/10 px-4 py-1.5 text-xs font-semibold text-ink/40">Download PNG</span>
            <span className="cursor-not-allowed rounded-full bg-ink/10 px-4 py-1.5 text-xs font-semibold text-ink/40">Send via Email</span>
          </div>
        </div>
      </div>
    );
  }

  const receiptId = milestone.receiptId;

  const handleToggle = async () => {
    setOpen((o) => !o);
    setError(null);
  };

  const withReceipt = async (fn: (data: Awaited<ReturnType<typeof fetchPublicReceipt>>) => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPublicReceipt(token, receiptId);
      await fn(data);
    } catch (err) {
      setError(err instanceof PublicBillApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadPdf = () =>
    withReceipt(async (receipt) => {
      setDownloading("pdf");
      try {
        const pdfBase64 = await generateReceiptPdfBase64({
          receiptNumber: receipt.receiptNumber,
          billNumber: receipt.billNumber,
          amount: receipt.amount,
          currency: receipt.currency,
          paymentDate: receipt.paymentDate,
          paymentMethodLabel: PAYMENT_METHOD_LABELS[receipt.paymentMethod] ?? receipt.paymentMethod,
          paymentReference: receipt.paymentReference,
          clientName: receipt.clientName,
          clientContactPerson: receipt.clientContactPerson,
          projectDescription: receipt.projectDescription,
          remainingBalanceAfter: receipt.remainingBalanceAfter,
          issuedAtLabel: formatDate(receipt.issuedAt),
        });
        downloadDataUrl(`data:application/pdf;base64,${pdfBase64}`, `${receipt.receiptNumber}.pdf`);
      } finally {
        setDownloading(null);
      }
    });

  const handleDownloadPng = () =>
    withReceipt(async (receipt) => {
      setDownloading("png");
      try {
        const dataUrl = await generateReceiptImageDataUrl({
          receiptNumber: receipt.receiptNumber,
          billNumber: receipt.billNumber,
          amount: receipt.amount,
          currency: receipt.currency,
          paymentDate: receipt.paymentDate,
          paymentMethodLabel: PAYMENT_METHOD_LABELS[receipt.paymentMethod] ?? receipt.paymentMethod,
          paymentReference: receipt.paymentReference,
          clientName: receipt.clientName,
          clientContactPerson: receipt.clientContactPerson,
          projectDescription: receipt.projectDescription,
          remainingBalanceAfter: receipt.remainingBalanceAfter,
          issuedAtLabel: formatDate(receipt.issuedAt),
        });
        downloadDataUrl(dataUrl, `${receipt.receiptNumber}.png`);
      } finally {
        setDownloading(null);
      }
    });

  const handleSendEmail = async () => {
    if (!email.trim()) return;
    setSending(true);
    setError(null);
    try {
      await withReceipt(async (receipt) => {
        const pdfBase64 = await generateReceiptPdfBase64({
          receiptNumber: receipt.receiptNumber,
          billNumber: receipt.billNumber,
          amount: receipt.amount,
          currency: receipt.currency,
          paymentDate: receipt.paymentDate,
          paymentMethodLabel: PAYMENT_METHOD_LABELS[receipt.paymentMethod] ?? receipt.paymentMethod,
          paymentReference: receipt.paymentReference,
          clientName: receipt.clientName,
          clientContactPerson: receipt.clientContactPerson,
          projectDescription: receipt.projectDescription,
          remainingBalanceAfter: receipt.remainingBalanceAfter,
          issuedAtLabel: formatDate(receipt.issuedAt),
        });
        await emailPublicReceipt(token, receiptId, email.trim(), pdfBase64);
        setSent(true);
        setEmailOpen(false);
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mt-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
      <button type="button" onClick={handleToggle} className="flex w-full items-center justify-between text-left">
        <span className="text-xs font-semibold text-green-700">
          &#10003; Acknowledgment Receipt {milestone.receiptNumber} for {formatMoney(milestone.amountDue)} ({open ? "Hide" : "View"})
        </span>
        <span className="text-xs text-green-700">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={downloading !== null}
            onClick={handleDownloadPdf}
            className="rounded-full bg-brand-blue px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0b57cc] disabled:opacity-50"
          >
            {downloading === "pdf" ? "Preparing…" : "Download PDF"}
          </button>
          <button
            type="button"
            disabled={downloading !== null}
            onClick={handleDownloadPng}
            className="rounded-full border border-ink/15 px-4 py-1.5 text-xs font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue disabled:opacity-50"
          >
            {downloading === "png" ? "Preparing…" : "Download PNG"}
          </button>
          <button
            type="button"
            onClick={() => setEmailOpen((v) => !v)}
            className="rounded-full border border-ink/15 px-4 py-1.5 text-xs font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue"
          >
            Send via Email
          </button>
        </div>
      )}

      {open && emailOpen && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="min-w-0 flex-1 rounded-full border border-ink/15 px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={sending || !email.trim()}
            onClick={handleSendEmail}
            className="rounded-full bg-brand-blue px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0b57cc] disabled:opacity-50"
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      )}

      {open && sent && <p className="mt-2 text-xs text-green-700">Sent! Check your inbox.</p>}
      {open && loading && <p className="mt-2 text-xs text-ink/50">Loading…</p>}
      {open && error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}
