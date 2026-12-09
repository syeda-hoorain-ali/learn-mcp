-- Each delivery sent to an order's run carries an id of its own. The run writes the
-- id here in the same transaction as the stock it adds, so a retry of that step
-- (the Worker died after the commit, before Workflows saved the step) finds the id
-- already there and adds nothing a second time.
CREATE TABLE public.po_deliveries (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  delivery_id uuid        NOT NULL,
  po_id       integer     NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, delivery_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders
);

GRANT SELECT, INSERT ON public.po_deliveries TO app_connector;

ALTER TABLE public.po_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.po_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.po_deliveries
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON public.po_deliveries FROM CURRENT_USER;
