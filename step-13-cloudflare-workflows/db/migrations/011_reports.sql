-- Step 13: year-end sales reports. A tool records the report and starts a
-- Workflow, which writes the numbers here and publishes them once an admin
-- approves. The report stays here after Cloudflare forgets the finished run.

CREATE TABLE public.reports (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  -- Also the Workflow instance's id.
  report_id    uuid        NOT NULL,
  created_by   text        NOT NULL,
  year         int         NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status       text        NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- What the run is doing now, in words.
  progress     text        NOT NULL DEFAULT 'Waiting to start',
  summary      jsonb,
  -- Why it ended without being published.
  reason       text,
  approved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id),
  CHECK (status <> 'published' OR (summary IS NOT NULL AND approved_by IS NOT NULL AND published_at IS NOT NULL))
);

CREATE INDEX ON public.reports (org_id, created_at DESC);

GRANT SELECT, INSERT ON public.reports TO app_connector;
-- Who started it, for which year and when can never change.
GRANT UPDATE (status, progress, summary, reason, approved_by, published_at) ON public.reports TO app_connector;

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON public.reports FROM CURRENT_USER;
