import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { fetchPublicBill, PublicBillApiError, type PublicBill } from "../lib/publicBillApi";
import ChatModal from "../components/ChatModal";
import AcknowledgmentReceipt from "../components/AcknowledgmentReceipt";

// Altaventures' own TIN, printed on every Bill of Service's "From:" line —
// given to us as "717-659--00000" (note the double dash); reproduced
// verbatim rather than guessed-and-"corrected", since inventing digits on
// a tax id would be worse than a visibly-odd string. Confirm the real
// number and fix this constant if it's wrong.
const ALTAVENTURES_TIN = "717-659--00000";

// GCash is the recommended, primary way to pay; bank transfer is
// available on request (the operator's own direct instruction,
// 2026-12-10). There is no payment gateway behind either option — staff
// confirm the money actually arrived and mark the milestone paid in
// ClientKeeper, which is what unlocks the Acknowledgment Receipt below.
const GCASH_NUMBER = "09212836683";
const GCASH_ACCOUNT_NAME = "Van Da Vinci Amaranto";

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const MONEY_FORMATTER = new Intl.NumberFormat("en-US");

function formatMoney(amount: number): string {
  return `₱${MONEY_FORMATTER.format(amount)}`;
}

function formatDate(value: string): string {
  return DATE_FORMATTER.format(new Date(value));
}

function StatusBadge({ status }: { status: PublicBill["status"] }) {
  const styles: Record<PublicBill["status"], string> = {
    pending: "bg-amber-100 text-amber-700",
    paid: "bg-green-100 text-green-700",
    expired: "bg-ink/10 text-ink/60",
    cancelled: "bg-red-100 text-red-700",
  };
  const labels: Record<PublicBill["status"], string> = {
    pending: "Pending",
    paid: "Paid",
    expired: "Expired",
    cancelled: "Cancelled",
  };
  return <span className={`rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide ${styles[status]}`}>{labels[status]}</span>;
}

function GCashCard() {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(GCASH_NUMBER).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <div className="rounded-xl border border-ink/10 bg-paper-alt p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink/40">How to Pay</p>
      <p className="mt-2 text-sm text-ink/70">GCash is the fastest way to pay. Bank transfer is available on request — message us for details.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-white p-3">
        <div>
          <p className="text-xs text-ink/50">GCash Number</p>
          <p className="text-sm font-bold text-brand-navy">{GCASH_NUMBER}</p>
          <p className="text-xs text-ink/50">{GCASH_ACCOUNT_NAME}</p>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="ml-auto rounded-full border border-ink/15 px-4 py-1.5 text-xs font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue"
        >
          {copied ? "Copied!" : "Copy Number"}
        </button>
      </div>
      <p className="mt-3 text-xs text-ink/50">
        After paying, please send your payment screenshot to Altaventures so we can confirm it and release your receipt.
      </p>
    </div>
  );
}

export default function BillPage() {
  const { token } = useParams<{ token: string }>();
  const [bill, setBill] = useState<PublicBill | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchPublicBill(token)
      .then((result) => {
        if (cancelled) return;
        setBill(result);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof PublicBillApiError ? err.message : "This bill of service link isn't valid.");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="max-w-sm rounded-2xl border border-ink/10 bg-white p-6 text-center sm:p-8">
          <p className="text-sm font-semibold text-brand-blue">Bill of Service</p>
          <h1 className="mt-1 text-xl font-bold text-brand-navy">Link Not Found</h1>
          <p className="mt-2 text-sm text-ink/60">{loadError}</p>
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            className="mt-5 inline-flex items-center justify-center rounded-full border border-ink/15 px-6 py-3 text-sm font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue"
          >
            Message Us
          </button>
        </div>
        <ChatModal open={chatOpen} onClose={() => setChatOpen(false)} />
      </div>
    );
  }

  if (!bill || !token) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-ink/50">Loading your bill of service&hellip;</p>
      </div>
    );
  }

  const canPay = bill.status === "pending" || bill.status === "paid";

  return (
    <div className="min-h-screen bg-paper-alt px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 flex justify-center">
          <img src="/images/brand/altaventures-logo.png" alt="Altaventures" width={838} height={105} className="h-7 w-auto" />
        </div>

        <div className="rounded-2xl border border-ink/10 bg-white p-6 shadow-sm sm:p-10">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-extrabold text-brand-navy">Bill of Service</h1>
              <p className="mt-1 text-sm text-ink/60">
                No: <span className="font-semibold text-ink">{bill.billNumber}</span> | Date: <span className="font-semibold text-ink">{formatDate(bill.issueDate)}</span>
              </p>
              <p className="text-sm text-ink/60">Terms: Valid until {formatDate(bill.expiresAt)}</p>
            </div>
            <StatusBadge status={bill.status} />
          </div>

          <div className="mt-6 grid gap-4 border-y border-ink/10 py-5 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink/40">From</p>
              <p className="mt-1 text-sm font-semibold text-brand-navy">Altaventures</p>
              <p className="text-xs text-ink/50">TIN: {ALTAVENTURES_TIN}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink/40">To</p>
              <p className="mt-1 text-sm font-semibold text-brand-navy">{bill.recipientName}</p>
              {bill.clientType === "corporate" && bill.recipientContactPerson && <p className="text-xs text-ink/50">Attn: {bill.recipientContactPerson}</p>}
              {bill.clientType === "corporate" && bill.recipientTin && <p className="text-xs text-ink/50">TIN: {bill.recipientTin}</p>}
            </div>
          </div>

          <div className="mt-6">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink/40">Service Scope and Description</p>
            {bill.scopeDescription && <p className="mt-2 max-w-prose text-sm text-ink/70">{bill.scopeDescription}</p>}

            <div className="mt-4 divide-y divide-ink/10">
              {bill.lineItems.map((item, i) => (
                <div key={i} className="flex items-center justify-between py-2.5 text-sm">
                  <p className="text-ink/80">{item.description}</p>
                  <p className="font-semibold text-brand-navy">{formatMoney(item.amount)}</p>
                </div>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between border-t-2 border-brand-navy pt-3">
              <p className="text-sm font-bold text-brand-navy">Total Contract Amount</p>
              <p className="text-xl font-extrabold text-brand-navy">{formatMoney(bill.totalAmount)}</p>
            </div>
          </div>

          {bill.notes && (
            <div className="mt-5 rounded-lg bg-paper-alt p-3">
              <p className="text-xs text-ink/60">{bill.notes}</p>
            </div>
          )}

          {/* Payment Schedule — one row per milestone (collection). A
              simple bill just shows one row ("Full Payment"); a split
              bill shows a deposit/balance breakdown. */}
          <div className="mt-8">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink/40">Payment Schedule</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-paper-alt p-3">
                <p className="text-xs text-ink/50">Total Contract</p>
                <p className="text-sm font-bold text-brand-navy">{formatMoney(bill.totalAmount)}</p>
              </div>
              <div className="rounded-lg bg-paper-alt p-3">
                <p className="text-xs text-ink/50">Previously Paid</p>
                <p className="text-sm font-bold text-green-700">{formatMoney(bill.amountCollected)}</p>
              </div>
              <div className="rounded-lg bg-paper-alt p-3">
                <p className="text-xs text-ink/50">Outstanding Balance</p>
                <p className="text-sm font-bold text-brand-navy">{formatMoney(bill.outstandingBalance)}</p>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {bill.milestones.map((m) => (
                <div key={m.id} className="rounded-xl border border-ink/10 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-semibold text-brand-navy">{m.label}</p>
                      {m.paidAt && <p className="text-xs text-ink/50">Paid {formatDate(m.paidAt)}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-bold text-brand-navy">{formatMoney(m.amountDue)}</p>
                      <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${m.status === "paid" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                        {m.status === "paid" ? "Paid" : "Pending"}
                      </span>
                    </div>
                  </div>
                  <AcknowledgmentReceipt token={token} milestone={m} />
                </div>
              ))}
            </div>
          </div>

          <div className="mt-8">
            {bill.status === "paid" && (
              <p className="mb-4 flex items-center gap-2 text-sm font-semibold text-green-700">
                &#10003; This bill has been paid in full{bill.paidAt ? ` on ${formatDate(bill.paidAt)}` : ""}. Thank you!
              </p>
            )}

            {bill.status === "expired" && (
              <div>
                <p className="text-sm text-ink/60">This bill of service has expired. Please message us for a new one.</p>
                <button
                  type="button"
                  onClick={() => setChatOpen(true)}
                  className="mt-3 inline-flex items-center justify-center rounded-full border border-ink/15 px-6 py-3 text-sm font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue"
                >
                  Message Us
                </button>
              </div>
            )}

            {bill.status === "cancelled" && (
              <div>
                <p className="text-sm text-ink/60">This bill of service has been cancelled. Please message us if you have questions.</p>
                <button
                  type="button"
                  onClick={() => setChatOpen(true)}
                  className="mt-3 inline-flex items-center justify-center rounded-full border border-ink/15 px-6 py-3 text-sm font-semibold text-brand-navy transition hover:border-brand-blue hover:text-brand-blue"
                >
                  Message Us
                </button>
              </div>
            )}

            {canPay && bill.outstandingBalance > 0 && <GCashCard />}
          </div>
        </div>

        <p className="mt-4 text-center text-[11px] text-ink/40">
          Acknowledgment Receipts confirm payment received. They are not BIR-issued Service Invoices.
        </p>
        <p className="mt-2 text-center text-xs text-ink/40">Issued by Altaventures Business Development Services. This link is unique to this bill of service.</p>
      </div>

      <ChatModal open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
  );
}
