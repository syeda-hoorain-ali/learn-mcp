-- An import keeps its rows, so a stalled one can be resumed: resume_import puts
-- the rows that were never written back on the queue. The rows are the
-- company's own orders, under the same row-level security as the import.
-- queued_at is when its rows were last put on the queue; an import is stalled
-- 30 minutes after that, not after it began.

ALTER TABLE public.imports ADD COLUMN IF NOT EXISTS csv_rows jsonb;
ALTER TABLE public.imports ADD COLUMN IF NOT EXISTS queued_at timestamptz;

GRANT UPDATE (queued_at) ON public.imports TO app_connector;
