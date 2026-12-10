// Cloudflare Pages Function: GET /api/public/bill/:token/receipts/:receiptId
//
// Full detail for one Acknowledgment Receipt, for the public page to
// render before the client downloads/emails it. No auth beyond the
// bill's own token — matching the sibling [token].ts — but a receipt id
// alone is useless without also knowing the right bill token: the query
// below joins on BOTH b.token = :token AND r.id = :receiptId, so a
// receipt can't be fetched by guessing its id against the wrong bill's
// link (the spec's own "prevent unauthorized access by changing URL
// parameters" requirement). A voided receipt 404s here too — it's no
// longer a thing the client should be able to pull up.

interface Env {
  DB?: D1Database;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export const onRequestGet: PagesFunction<Env, "token" | "receiptId"> = async ({ env, params }) => {
  if (!env.DB) return jsonResponse(500, { error: "Not configured" });
  const db = env.DB;

  const receipt = await db
    .prepare(
      `SELECT r.id, r.receipt_number, r.amount, r.currency, r.payment_date, r.payment_method, r.payment_reference,
              r.client_name_snapshot, r.client_contact_person_snapshot, r.bill_number_snapshot,
              r.project_description_snapshot, r.remaining_balance_after, r.issued_at
       FROM bill_receipts r
       JOIN bills b ON b.id = r.bill_id
       WHERE b.token = ? AND r.id = ? AND r.status = 'issued'`
    )
    .bind(params.token, params.receiptId)
    .first<{
      id: string;
      receipt_number: string;
      amount: number;
      currency: string;
      payment_date: string;
      payment_method: string;
      payment_reference: string | null;
      client_name_snapshot: string;
      client_contact_person_snapshot: string | null;
      bill_number_snapshot: string;
      project_description_snapshot: string | null;
      remaining_balance_after: number;
      issued_at: string;
    }>();

  if (!receipt) return jsonResponse(404, { error: "This receipt isn't available." });

  return jsonResponse(200, {
    receiptNumber: receipt.receipt_number,
    amount: receipt.amount,
    currency: receipt.currency,
    paymentDate: receipt.payment_date,
    paymentMethod: receipt.payment_method,
    paymentReference: receipt.payment_reference,
    clientName: receipt.client_name_snapshot,
    clientContactPerson: receipt.client_contact_person_snapshot,
    billNumber: receipt.bill_number_snapshot,
    projectDescription: receipt.project_description_snapshot,
    remainingBalanceAfter: receipt.remaining_balance_after,
    issuedAt: receipt.issued_at,
  });
};
