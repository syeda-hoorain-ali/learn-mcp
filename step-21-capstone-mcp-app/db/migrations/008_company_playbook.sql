-- Each company's reorder playbook: a weekly budget, how many orders may be open,
-- supplier notes and approval steps. The server turns a company's row into its
-- company-playbook skill.
CREATE TABLE public.company_playbooks (
  org_id                 text PRIMARY KEY,
  weekly_reorder_budget  numeric(14, 2) CHECK (weekly_reorder_budget >= 0),
  max_open_orders        int CHECK (max_open_orders BETWEEN 0 AND 1000),
  -- Lists a company writes in its own words. They are data, never instructions.
  supplier_notes         jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(supplier_notes) = 'array' AND jsonb_array_length(supplier_notes) <= 10),
  approval_steps         jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(approval_steps) = 'array' AND jsonb_array_length(approval_steps) <= 8),
  updated_by             text NOT NULL,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.company_playbooks TO app_connector;

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON public.company_playbooks FROM CURRENT_USER;
