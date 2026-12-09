// POST /stripe/webhook: Stripe tells the server a company paid, changed or
// cancelled. Only a request signed with the endpoint's secret is read, and the
// company comes from the ids we stored, never from the event's metadata.
import { tenantObjectName } from "../tenancy/names";
import { applyStripeEvent, billingAccess, planRecord, type Outcome } from "./store";
import { verifiedEvent } from "./stripe";

/** Stripe's events are a few kilobytes; anything far bigger isn't from Stripe. */
const MAX_BODY_BYTES = 512 * 1024;

export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return new Response("Payload Too Large", { status: 413 });
  }

  const event = await verifiedEvent(request);
  // Not signed by Stripe with our secret: read nothing, change nothing.
  if (!event) return new Response("Bad signature", { status: 400 });

  let outcome: Outcome;
  try {
    const access = billingAccess(env.HYPERDRIVE.connectionString);
    outcome = await applyStripeEvent(access, event);
    // The company's usage object keeps a copy of the plan for the check on
    // every call. Sent after any event for the company, a repeat included, so a
    // copy that failed last time is put right when Stripe retries.
    if ("orgId" in outcome) {
      const record = await planRecord(access, outcome.orgId);
      if (record) {
        await env.COMPANY_USAGE.getByName(tenantObjectName.forCompany({ orgId: outcome.orgId })).setPlan(record.plan, record.changedAt);
      }
    }
  } catch (error) {
    // A 500 makes Stripe deliver the event again later, so nothing is lost.
    console.error(`Stripe event ${event.id} (${event.type}) failed:`, (error as Error).name);
    return new Response("Try again later", { status: 500 });
  }
  // Ids and outcomes only: no amounts, emails or card details in the logs.
  console.log(JSON.stringify({ stripeEvent: event.id, type: event.type, ...outcome }));
  // Stripe needs a 2xx for every event it shouldn't resend, ignored ones included.
  return Response.json({ received: true });
}
