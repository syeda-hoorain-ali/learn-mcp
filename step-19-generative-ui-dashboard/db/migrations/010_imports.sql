-- Step 12: bulk imports. A tool records the import and puts its rows on a
-- queue. The queue's consumer records what happened to each row.

CREATE TABLE public.imports (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  import_id      uuid        NOT NULL,
  created_by     text        NOT NULL,
  total_rows     int         NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  -- Set when the import was stopped: nothing more of it will be written.
  refused_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

-- One line for each row that was dealt with: saved as an order, or failed. The
-- key allows one result per row, so a message delivered twice can't order twice.
CREATE TABLE public.import_rows (
  org_id     text    NOT NULL CHECK (org_id <> ''),
  import_id  uuid    NOT NULL,
  row_number int     NOT NULL CHECK (row_number BETWEEN 1 AND 500),
  order_id   int,
  error      text,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports,
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders,
  CHECK ((order_id IS NULL) <> (error IS NULL))
);

CREATE INDEX ON public.imports (org_id, created_by, created_at DESC);

GRANT SELECT, INSERT ON public.imports, public.import_rows TO app_connector;
-- The only thing that ever changes: an import can be stopped.
GRANT UPDATE (refused_reason) ON public.imports TO app_connector;

DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['public.imports', 'public.import_rows']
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

REVOKE TRUNCATE ON public.imports, public.import_rows FROM CURRENT_USER;
