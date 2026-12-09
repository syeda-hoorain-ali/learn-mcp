-- Step 20: each company's plan, the Checkout sessions it started, and the Stripe
-- events already applied. Like public.tenants, these tables exist in every
-- database (the same files run on all of them) but are only used in the shared
-- one: a plan is about the company's account with Stockroom, not its sales.

-- A company with no row here is on the free plan.
CREATE TABLE public.company_plans (
  org_id              text PRIMARY KEY,
  plan                text NOT NULL CHECK (plan IN ('free', 'pro', 'team')),
  -- Stripe's subscription status (active, past_due, canceled...), as last told.
  status              text NOT NULL,
  stripe_customer     text,
  stripe_subscription text UNIQUE,
  -- When Stripe created the event that set this row. An older event that
  -- arrives late is ignored, so it can't undo a newer change.
  changed_at          timestamptz NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- A Checkout session the server made for a company. The webhook finds the
-- company from here, never from the session's metadata.
CREATE TABLE public.billing_checkouts (
  session_id   text PRIMARY KEY CHECK (session_id ~ '^cs_(test|live)_[A-Za-z0-9]{1,200}$'),
  org_id       text NOT NULL,
  plan         text NOT NULL CHECK (plan IN ('pro', 'team')),
  requested_by text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Every Stripe event applied, so a repeated delivery changes nothing.
CREATE TABLE public.stripe_events (
  event_id    text PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]{1,200}$'),
  org_id      text NOT NULL,
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.company_plans TO app_connector;
GRANT SELECT, INSERT ON public.billing_checkouts TO app_connector;
GRANT SELECT, INSERT ON public.stripe_events TO app_connector;

DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['public.company_plans', 'public.billing_checkouts', 'public.stripe_events']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY same_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      name);
  END LOOP;
END
$$;

REVOKE TRUNCATE ON public.company_plans, public.billing_checkouts, public.stripe_events FROM CURRENT_USER;

-- A Stripe webhook arrives with no signed-in user, so no company is set and
-- row-level security hides every row. These two functions are the one narrow
-- way in: given a Checkout session or subscription id, they return only the
-- company it belongs to, nothing else. The webhook then sets that company with
-- the usual helper before it reads or changes anything.
--
-- They run as billing_lookup, a role that can't sign in and may only read these
-- two id columns' rows, through policies made for it alone.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'billing_lookup') THEN
    CREATE ROLE billing_lookup NOLOGIN;
  END IF;
END
$$;
-- Postgres 16 lets the owner hand a function to billing_lookup only if it may
-- switch to that role. INHERIT FALSE: the owner doesn't gain its rights.
GRANT billing_lookup TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;

GRANT USAGE ON SCHEMA public TO billing_lookup;
GRANT SELECT (session_id, org_id) ON public.billing_checkouts TO billing_lookup;
GRANT SELECT (stripe_subscription, org_id) ON public.company_plans TO billing_lookup;
CREATE POLICY lookup_by_session ON public.billing_checkouts FOR SELECT TO billing_lookup USING (true);
CREATE POLICY lookup_by_subscription ON public.company_plans FOR SELECT TO billing_lookup USING (true);

CREATE FUNCTION public.billing_company_for_session(p_session_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ SELECT org_id FROM public.billing_checkouts WHERE session_id = p_session_id $$;

CREATE FUNCTION public.billing_company_for_subscription(p_subscription_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ SELECT org_id FROM public.company_plans WHERE stripe_subscription = p_subscription_id $$;

-- A new owner needs CREATE on the schema, but only for the change of owner.
GRANT CREATE ON SCHEMA public TO billing_lookup;
ALTER FUNCTION public.billing_company_for_session(text) OWNER TO billing_lookup;
ALTER FUNCTION public.billing_company_for_subscription(text) OWNER TO billing_lookup;
REVOKE CREATE ON SCHEMA public FROM billing_lookup;
REVOKE ALL ON FUNCTION public.billing_company_for_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.billing_company_for_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.billing_company_for_session(text) TO app_connector;
GRANT EXECUTE ON FUNCTION public.billing_company_for_subscription(text) TO app_connector;
