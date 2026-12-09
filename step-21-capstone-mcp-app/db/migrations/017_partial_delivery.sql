-- A delivery may bring only part of an order. received_qty is how many units of
-- a line have arrived so far. Orders received before this change keep 0: only an
-- order still `sent` is ever read through it, and a received one is closed.
ALTER TABLE public.purchase_order_lines
  ADD COLUMN received_qty integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT received_within_ordered CHECK (received_qty BETWEEN 0 AND quantity);

-- The only thing about a line that may change after the order is made.
GRANT UPDATE (received_qty) ON public.purchase_order_lines TO app_connector;
