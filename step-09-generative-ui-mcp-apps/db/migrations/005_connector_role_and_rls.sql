-- Step 6: the database keeps companies apart itself, so one forgotten
-- WHERE org_id = $1 can no longer show another company's rows.

-- Who made an order. Empty for the sample orders.
ALTER TABLE public.orders ADD COLUMN created_by text;

-- The role the Worker connects as, through Hyperdrive. It is made here, in SQL,
-- because a role made in the Neon console can skip row-level security. It can't
-- log in until `npm run neon:connector` gives it a password.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
    CREATE ROLE app_connector NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

-- It may read the sales and add orders. It owns nothing, so it can't change the
-- schema, and it gets no UPDATE, DELETE or TRUNCATE.
GRANT USAGE ON SCHEMA public, staging TO app_connector;
GRANT SELECT ON
  public.customers, public.categories, public.products, public.orders, public.order_items,
  staging.flat_sales
TO app_connector;
GRANT INSERT ON public.orders, public.order_items TO app_connector;

-- Step 5's read-only role is no longer used on this branch.
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM app_reader;
REVOKE USAGE ON SCHEMA staging FROM app_reader;
ALTER ROLE app_reader NOLOGIN;

-- Row-level security on every table that holds a company's rows. FORCE applies
-- it to the table's owner too, and the policy is for all roles. With no company
-- set, current_setting matches nothing, so no row can be seen or written.
DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders',
    'public.order_items', 'staging.flat_sales', 'staging.sales_1nf',
    'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ]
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

-- TRUNCATE ignores row-level security, so not even the owner keeps the right.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER;
