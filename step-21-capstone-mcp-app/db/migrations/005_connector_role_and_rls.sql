-- The database keeps companies apart itself, so one forgotten WHERE org_id = $1
-- can no longer show another company's rows.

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

-- It reads the stockroom, records stock movements and orders, and changes only
-- what moves an order along or a price list changes. It owns nothing, so it can't
-- change the schema, and it gets no DELETE or TRUNCATE.
GRANT USAGE ON SCHEMA public TO app_connector;
GRANT SELECT ON
  public.suppliers, public.categories, public.products, public.purchase_orders,
  public.purchase_order_lines, public.stock_movements
TO app_connector;
GRANT INSERT ON public.purchase_orders, public.purchase_order_lines, public.stock_movements TO app_connector;
-- Who made an order, its number and its lines can never change after it is made.
GRANT UPDATE (status, progress, reason, approved_by, run_id, updated_at, approved_at, sent_at, received_at)
  ON public.purchase_orders TO app_connector;
GRANT UPDATE (unit_cost) ON public.products TO app_connector;

-- Row-level security on every table that holds a company's rows. FORCE applies
-- it to the table's owner too, and the policy is for all roles. With no company
-- set, current_setting matches nothing, so no row can be seen or written.
DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY[
    'public.suppliers', 'public.categories', 'public.products', 'public.purchase_orders',
    'public.purchase_order_lines', 'public.stock_movements'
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
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM CURRENT_USER;
