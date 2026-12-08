-- Step 11: the draft an order was built from. A draft keeps one id, and the
-- database allows one order for it, so retrying a submit can't order twice.
ALTER TABLE public.orders ADD COLUMN draft_id uuid;

CREATE UNIQUE INDEX orders_one_per_draft ON public.orders (org_id, draft_id)
  WHERE draft_id IS NOT NULL;
