-- Which database each company uses, and each company's own settings.
-- The same files run on every database, so both tables exist in all of them.
-- The tenants table is only read from the shared database.

-- A company with no row here is on the shared tier. Only the owner script
-- `npm run tenant:set` writes it. The Worker can't move a company.
CREATE TABLE public.tenants (
  org_id           text PRIMARY KEY,
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The Worker's Hyperdrive binding for this company's database.
  database_binding text NOT NULL CHECK (database_binding ~ '^HYPERDRIVE(_[A-Z0-9]+)*$'),
  -- A shared company uses the shared binding, and an enterprise one never does.
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY,
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- A purchase order worth this much or more needs a manager's approval before
  -- it goes to the supplier. 0 means every order does.
  approval_threshold  numeric(14, 2) NOT NULL CHECK (approval_threshold >= 0),
  -- Whether stock.low events are raised when a product falls to its reorder point.
  low_stock_alerts    boolean NOT NULL DEFAULT true,
  updated_by          text NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.tenants TO app_connector;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO app_connector;

DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['public.tenants', 'public.company_settings']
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

REVOKE TRUNCATE ON public.tenants, public.company_settings FROM CURRENT_USER;
