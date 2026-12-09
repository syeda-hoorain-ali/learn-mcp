-- Events. Each event is written to this outbox in the same transaction as the
-- change that caused it, and published from here through a queue. So a
-- rolled-back change leaves no event, and a send that fails after the commit
-- loses none.

CREATE TABLE public.events (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  -- Stays the same however often the event is delivered, so a copy can be ignored.
  event_id     uuid        NOT NULL,
  -- Counts up within one company, and is the cursor clients resume from. A
  -- number shared by all companies would show how busy the others are.
  seq          bigint      NOT NULL CHECK (seq > 0),
  name         text        NOT NULL CHECK (name IN ('stock.low', 'po.approved', 'delivery.received')),
  data         jsonb       NOT NULL,
  -- Whose change caused it.
  created_by   text        NOT NULL,
  -- Set for an event that may happen only once, such as one product falling low on one day.
  once_key     text,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  -- When the queue had taken a delivery for every subscriber.
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, seq),
  UNIQUE (org_id, name, once_key)
);

CREATE INDEX ON public.events (org_id, seq) WHERE published_at IS NULL;

GRANT SELECT, INSERT ON public.events TO app_connector;
-- What happened can never be rewritten.
GRANT UPDATE (published_at) ON public.events TO app_connector;

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON public.events FROM CURRENT_USER;
