// Cloudflare Pages Function: POST /api/public/bill/:token/receipts/:receiptId/email
//
// The spec's client-facing "Send via Email" action. Same no-auth, same
// token+receiptId double-match posture as the sibling GET — a receipt id
// alone can't be used against the wrong bill's link. The PDF itself is
// generated in the client's own browser (src/lib/receiptPdf.ts) and
// posted here as base64; this endpoint just emails it via Resend, mirroring
// the marketing site's proposal "email me a copy" pattern.

import { sendEmail } from "../../../../../../_lib/email";

interface Env {
  DB?: D1Database;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PDF_BASE64_LENGTH = 8_000_000;

export const onRequestPost: PagesFunction<Env, "token" | "receiptId"> = async ({ request, env, params }) => {
  if (!env.DB) return jsonResponse(500, { error: "Not configured" });
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    console.error("public bill receipt email: RESEND_API_KEY/RESEND_FROM_EMAIL not configured");
    return jsonResponse(500, { error: "Email sending isn't configured yet. Please contact us directly." });
  }
  const db = env.DB;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: "Invalid request body" });
  }
  const b = body as Record<string, unknown>;
  const email = typeof b.email === "string" ? b.email.trim() : "";
  const pdfBase64 = typeof b.pdfBase64 === "string" ? b.pdfBase64 : "";

  if (!EMAIL_RE.test(email)) return jsonResponse(400, { error: "That doesn't look like a valid email address." });
  if (!pdfBase64 || pdfBase64.length > MAX_PDF_BASE64_LENGTH) return jsonResponse(400, { error: "Missing or oversized PDF." });

  const receipt = await db
    .prepare(
      `SELECT r.id, r.receipt_number, r.amount, r.bill_number_snapshot
       FROM bill_receipts r JOIN bills b ON b.id = r.bill_id
       WHERE b.token = ? AND r.id = ? AND r.status = 'issued'`
    )
    .bind(params.token, params.receiptId)
    .first<{ id: string; receipt_number: string; amount: number; bill_number_snapshot: string }>();
  if (!receipt) return jsonResponse(404, { error: "This receipt isn't available." });

  try {
    await sendEmail(
      { RESEND_API_KEY: env.RESEND_API_KEY, RESEND_FROM_EMAIL: env.RESEND_FROM_EMAIL },
      {
        to: email,
        subject: `Your Altaventures Acknowledgment Receipt ${receipt.receipt_number}`,
        html: `<p>Attached is your Acknowledgment Receipt ${receipt.receipt_number} for ₱${receipt.amount}, referencing Bill of Service ${receipt.bill_number_snapshot}.</p><p>This receipt is not a BIR-issued Service Invoice.</p><p>Thank you for your payment.</p>`,
        attachments: [{ filename: `${receipt.receipt_number}.pdf`, content: pdfBase64 }],
      }
    );
  } catch (err) {
    console.error("public bill receipt email: Resend call failed", err);
    return jsonResponse(502, { error: "Couldn't send the email right now. You can still download it directly." });
  }

  return jsonResponse(200, { ok: true });
};
