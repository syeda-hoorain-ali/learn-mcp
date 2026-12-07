-- Step 14: reports as MCP tasks. A report can now cover several years, which its
-- starter confirms first, and it can be cancelled.

ALTER TABLE public.reports
  -- The last year covered, only when the report covers more than one.
  ADD COLUMN to_year    int,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT reports_span CHECK (to_year IS NULL OR (to_year > year AND to_year <= year + 4 AND to_year <= 2100)),
  DROP CONSTRAINT reports_status_check,
  ADD CONSTRAINT reports_status_check CHECK (status IN
    ('awaiting_confirmation', 'running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

GRANT UPDATE (updated_at) ON public.reports TO app_connector;
