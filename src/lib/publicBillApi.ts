// Fetch helpers for the public Bill of Service page (src/pages/BillPage.tsx).
// Kept separate from src/lib/api.ts deliberately: that module is used only
// from inside MeProvider's authenticated tree, and BillPage.tsx is
// reachable with no session at all (see App.tsx) — these calls hit
// different (unauthenticated) endpoints and shouldn't get tangled up with
// the client-session API surface.

export interface PublicBillLineItem {
  description: string;
  amount: number;
}

export interface PublicBillMilestone {
  id: string;
  label: string;
  amountDue: number;
  status: "pending" | "paid";
  paidAt: string | null;
  receiptId: string | null;
  receiptNumber: string | null;
}

export interface PublicBill {
  billNumber: string;
  clientType: "individual" | "corporate";
  recipientName: string;
  recipientContactPerson: string | null;
  recipientTin: string | null;
  scopeDescription: string | null;
  currency: string;
  totalAmount: number;
  amountCollected: number;
  outstandingBalance: number;
  issueDate: string;
  expiresAt: string;
  status: "pending" | "paid" | "expired" | "cancelled";
  notes: string | null;
  paidAt: string | null;
  lineItems: PublicBillLineItem[];
  milestones: PublicBillMilestone[];
}

export interface PublicReceipt {
  receiptNumber: string;
  amount: number;
  currency: string;
  paymentDate: string;
  paymentMethod: string;
  paymentReference: string | null;
  clientName: string;
  clientContactPerson: string | null;
  billNumber: string;
  projectDescription: string | null;
  remainingBalanceAfter: number;
  issuedAt: string;
}

export class PublicBillApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function fetchPublicBill(token: string): Promise<PublicBill> {
  const res = await fetch(`/api/public/bill/${encodeURIComponent(token)}`);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new PublicBillApiError(res.status, (body as { error?: string } | null)?.error || `Request failed: ${res.status}`);
  return body as PublicBill;
}

export async function fetchPublicReceipt(token: string, receiptId: string): Promise<PublicReceipt> {
  const res = await fetch(`/api/public/bill/${encodeURIComponent(token)}/receipts/${encodeURIComponent(receiptId)}`);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new PublicBillApiError(res.status, (body as { error?: string } | null)?.error || `Request failed: ${res.status}`);
  return body as PublicReceipt;
}

export async function emailPublicReceipt(token: string, receiptId: string, email: string, pdfBase64: string): Promise<void> {
  const res = await fetch(`/api/public/bill/${encodeURIComponent(token)}/receipts/${encodeURIComponent(receiptId)}/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, pdfBase64 }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new PublicBillApiError(res.status, (body as { error?: string } | null)?.error || `Request failed: ${res.status}`);
}
