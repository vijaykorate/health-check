// GET /api/orders — the signed-in technician's assigned Health Check jobs from
// the Pockit backend, each resolved to its real Health Check state so completed
// checks move out of "Open" into "Completed". Per-order state is read from the
// backend (single source of truth: MySQL `health_checks`) via the order-keyed
// GET /v1/orders/:orderId/health-check — no local session store.
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/session-auth";
import { fetchTechnicianJobs } from "@/lib/pockit";
import { hcBackend } from "@/lib/pockit-hc";

type OrderState = "open" | "in_progress" | "completed" | "failed";

interface OrderHc {
  status?: string;
  sessionId?: string | null;
  // Authoritative "does this job need a Health Check" flag (service_master.
  // REQUIRES_HEALTH_CHECK via SERVICE_ID). Only populated when the request
  // carries ?jobCardId= — ORDER_ID alone can't pick the right sub-service.
  requiresHealthCheck?: boolean;
}

function mapState(backendStatus?: string): OrderState {
  switch ((backendStatus ?? "").toLowerCase()) {
    case "completed":
      return "completed";
    case "running":
    case "scanned":
      return "in_progress";
    default:
      return "open"; // NOT_STARTED / failed / unknown → startable
  }
}

export async function GET() {
  const me = await currentUser();
  if (!me || me.role !== "technician") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!me.pockitToken) {
    return NextResponse.json({ orders: [] });
  }
  const jobs = await fetchTechnicianJobs(me.pockitToken, me.user.id);
  if (jobs === null) {
    // Pockit rejected the call (token evicted/expired) — signal re-login.
    return NextResponse.json({ error: "session_expired" }, { status: 401 });
  }

  const token = me.pockitToken;
  const mapped = await Promise.all(
    jobs.map(async (j) => {
      let state: OrderState = "open";
      let sessionId: string | null = null;
      // Tri-state, deliberately NOT a plain boolean:
      //   true  → backend confirmed this job needs a Health Check → keep.
      //   false → backend lookup SUCCEEDED and explicitly said "not required" →
      //           the only case authoritative enough to hide the order.
      //   null  → unresolved: the lookup failed (502/404/blank jobCardId) OR
      //           returned 200 without the flag at all. Fail OPEN → keep, so an
      //           infra blip or a backend that doesn't emit the flag never
      //           silently hides a real order.
      // jobCardId is what lets the backend resolve the sub-service-level flag;
      // without it the flag can't be resolved (hence the null/keep path).
      let requiresHealthCheck: boolean | null = null;
      const hc = await hcBackend<OrderHc>(
        `v1/orders/${encodeURIComponent(j.orderId)}/health-check` +
          `?jobCardId=${encodeURIComponent(j.jobCardId)}`,
        { token },
      );
      if (hc.ok) {
        state = mapState(hc.data.status);
        sessionId = hc.data.sessionId ?? null;
        // Only an actual boolean is authoritative; an absent field stays null.
        requiresHealthCheck =
          typeof hc.data.requiresHealthCheck === "boolean"
            ? hc.data.requiresHealthCheck
            : null;
      }
      // Log only the orders that aren't cleanly "required" — i.e. the ones that
      // get hidden (false) or couldn't be resolved (null). This is the hot path
      // (the client polls every 20s), so the happy path stays silent while a
      // "missing" order like 00805 still surfaces with why it dropped.
      if (requiresHealthCheck !== true) {
        console.warn(
          `[orders] dropped/unresolved orderId=${j.orderId} ` +
            `serviceOrderNo=${j.serviceOrderNo} jobCardId=${j.jobCardId || "(blank)"} ` +
            `hc.ok=${hc.ok} hc.status=${hc.status} ` +
            `requiresHealthCheck=${String(requiresHealthCheck)} hc.message=${hc.message ?? ""}`,
        );
      }
      return {
        orderId: j.orderId,
        serviceOrderNo: j.serviceOrderNo,
        customerName: j.customerName,
        deviceType: j.deviceType,
        manufacturer: j.manufacturer,
        model: j.model,
        serviceType: j.serviceType,
        territory: j.territory,
        state,
        sessionId,
        healthScore: null,
        started: j.started,
        requiresHealthCheck,
      };
    }),
  );
  // Which orders belong in this app is decided by the authoritative flag, not
  // the service name — "SSD Upgrade" etc. require a Health Check without being
  // named one. Hide an order ONLY on an explicit `false` (backend succeeded and
  // said "not a Health Check"); keep `true` and `null` (unresolved) so a failed
  // lookup or a flag-less response never silently hides a real order.
  const orders = mapped
    .filter((o) => o.requiresHealthCheck !== false)
    .map(({ requiresHealthCheck: _omit, ...rest }) => rest);
  return NextResponse.json({ orders });
}
