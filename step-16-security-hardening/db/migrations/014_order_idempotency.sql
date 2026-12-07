-- Step 16: a caller-chosen key for an order. A retried create_order carries the
-- same key, and the database allows one order for it, so a lost answer can't
-- become a second order. The hash is of the order's content, so reusing a key
-- for a different order is refused rather than answered with the wrong order.
ALTER TABLE public.orders ADD COLUMN idempotency_key text CHECK (length(idempotency_key) BETWEEN 8 AND 64);
ALTER TABLE public.orders ADD COLUMN request_hash text;

CREATE UNIQUE INDEX orders_one_per_key ON public.orders (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
