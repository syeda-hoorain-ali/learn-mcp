-- Step 20: the webhook updates a plan, never which company it belongs to. So the
-- connector may update only the columns that change with a Stripe event, and an
-- UPDATE that names org_id is refused before row-level security is even asked.
REVOKE UPDATE ON public.company_plans FROM app_connector;
GRANT UPDATE (plan, status, stripe_customer, stripe_subscription, changed_at, updated_at)
  ON public.company_plans TO app_connector;
