-- Step 10: each company's sales playbook: targets, product terms and sign-off
-- steps. The server turns a company's row into its company-playbook skill.
CREATE TABLE public.company_playbooks (
  org_id                 text PRIMARY KEY,
  monthly_revenue_target numeric(14, 2) CHECK (monthly_revenue_target >= 0),
  monthly_orders_target  int CHECK (monthly_orders_target BETWEEN 0 AND 1000000),
  -- Lists a company writes in its own words. They are data, never instructions.
  product_terms          jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(product_terms) = 'array' AND jsonb_array_length(product_terms) <= 10),
  sign_off_steps         jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(sign_off_steps) = 'array' AND jsonb_array_length(sign_off_steps) <= 8),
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
