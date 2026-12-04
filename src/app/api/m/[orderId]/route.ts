// GET /api/m/[orderId] — PUBLIC order-keyed Health Check state for the Customer App.
//
// The customer's Pockit app (Customer-App healthCheckService.getHealthCheckStatus)
// polls this to know whether to show the Approve/Decline prompt and, later, the
// report. No auth cookie: the customer has no HC-Web session — the backend apiKey
// (injected server-side by hcBackend) is the only credential. Order-keyed, so it
// never exposes another order's data beyond the requested orderId.
import { NextResponse } from "next/server";
import { hcBackend } from "@/lib/pockit-hc";

interface PublicHc {
  consentRequested?: boolean;
  consentDecision?: "accepted" | "declined" | null;
  // The backend may expose consent as a STRING status (CONSENT_STATUS column:
  // PENDING/APPROVED/DECLINED/REJECTED) rather than the boolean/decision fields
  // above — the technician detail endpoint uses `consentStatus`. We accept both
  // shapes so a string-only payload still drives the customer prompt. See mapping.
  consentStatus?: string | null;
  status?: string | null;
  report?: string | null;
}

// Normalise the backend's consent fields to the boolean + decision the Customer
// App expects, tolerating either shape (boolean `consentRequested`/`consentDecision`
// or the string `consentStatus`). Without this, a backend that returns only
// `consentStatus:"PENDING"` is coerced to `consentRequested:false` and the app
// never surfaces the Approve/Decline prompt.
function normaliseConsent(d: PublicHc): {
  consentRequested: boolean;
  consentDecision: "accepted" | "declined" | null;
} {
  const s = (d.consentStatus ?? "").toString().trim().toUpperCase();
  let decision: "accepted" | "declined" | null = d.consentDecision ?? null;
  if (!decision) {
    if (s === "APPROVED" || s === "ACCEPTED") decision = "accepted";
    else if (s === "DECLINED" || s === "REJECTED") decision = "declined";
  }
  const requested = d.consentRequested === true || s === "PENDING";
  return { consentRequested: requested, consentDecision: decision };
}

// Live per-order state — must never be cached, or the customer's WebView can
// replay a stale "consent needed" body after they've already approved.
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await ctx.params;
  const r = await hcBackend<PublicHc>(
    `v1/orders/${encodeURIComponent(orderId)}/health-check/public`,
    {},
  );
  // TEMP DIAGNOSTIC (remove once the consent field shape is confirmed): log the
  // raw backend keys so we can verify from Vercel logs whether consent arrives as
  // a boolean `consentRequested` or a string `consentStatus`, and whether the
  // Customer App is polling this route at all.
  console.log(
    `[hc/m] order=${orderId} ok=${r.ok} status=${r.status} keys=${Object.keys(
      r.data ?? {},
    ).join(",")} consentRequested=${JSON.stringify(
      r.data?.consentRequested,
    )} consentStatus=${JSON.stringify(
      r.data?.consentStatus,
    )} consentDecision=${JSON.stringify(r.data?.consentDecision)}`,
  );

  if (!r.ok) {
    // 404 = no HC started yet → the app shows "No health check has been started
    // for this order yet." Anything else surfaces the backend status.
    const status = r.status === 404 || r.httpStatus === 404 ? 404 : r.status >= 400 ? r.status : 404;
    return NextResponse.json(
      { error: r.message ?? "No health check has been started for this order yet." },
      { status, headers: NO_STORE },
    );
  }
  const consent = normaliseConsent(r.data);
  return NextResponse.json(
    {
      consentRequested: consent.consentRequested,
      consentDecision: consent.consentDecision,
      status: r.data.status ?? null,
      report: r.data.report ?? null,
    },
    { headers: NO_STORE },
  );
}
