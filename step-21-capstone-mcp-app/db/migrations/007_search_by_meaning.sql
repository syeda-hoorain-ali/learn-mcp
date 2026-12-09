-- Search by meaning. Supplier terms and return rules are split into one passage
-- per rule, and products get a description. Their embeddings live beside the rows,
-- in the same database, under the same row-level security.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.policy_documents (
  org_id      text NOT NULL,
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  title       text NOT NULL,
  file        text NOT NULL,
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- The company and the embedding stay on the same row. If they were split, a
-- vector index could pick other companies' neighbours first and come back short.
CREATE TABLE public.policy_passages (
  org_id          text NOT NULL,
  document_id     text NOT NULL,
  -- The rule's line in the document, for the citation.
  line            int  NOT NULL CHECK (line > 0),
  content         text NOT NULL,
  embedding       vector(1024) NOT NULL,
  -- Embeddings from two models can't be compared, so each row names its model.
  embedding_model text NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents ON DELETE CASCADE
);

-- Approximate, and not used while a company has few passages. See SEARCH.md.
CREATE INDEX policy_passages_embedding
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

ALTER TABLE public.products
  ADD COLUMN description           text,
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text;

-- Row-level security is forced on products, so it is lifted for this one change,
-- inside the migration's transaction.
ALTER TABLE public.products NO FORCE ROW LEVEL SECURITY;
UPDATE public.products AS p SET description = d.description
FROM (VALUES
  ('Dishwash Liquid 5L',          'Concentrated liquid soap for washing plates, pots and cutlery.'),
  ('Floor Cleaner 5L',            'Disinfecting solution for mopping shop and warehouse floors.'),
  ('Trash Bags (pack of 100)',    'Strong plastic bin liners for collecting rubbish.'),
  ('Box Files (pack of 5)',       'Stiff folders for storing and sorting papers on a shelf.'),
  ('Desk Calculator',             'Large-key calculator for adding up bills at the counter.'),
  ('Stapler',                     'Hand tool that fastens sheets of paper together.'),
  ('Staples (box of 5000)',       'Metal refills for a standard stapler.'),
  ('Bubble Wrap Roll',            'Air-cushioned plastic that protects fragile goods from breaking in transit.'),
  ('Carton Boxes (pack of 20)',   'Corrugated cardboard boxes for packing and shipping orders.'),
  ('Label Printer',               'Machine that prints sticky address and price labels.'),
  ('Packing Tape (6 rolls)',      'Strong adhesive tape for sealing parcels shut.'),
  ('A4 Paper Ream',               'Five hundred white sheets for office printers and photocopiers.'),
  ('Exercise Books (pack of 12)', 'Ruled notebooks for school work.'),
  ('Sticky Notes (pack of 6)',    'Small repositionable note pads for reminders.'),
  ('Blue Gel Pens (box of 12)',   'Smooth-writing blue ink pens.'),
  ('HB Pencils (box of 24)',      'Wooden graphite pencils for writing and sketching.'),
  ('Permanent Markers (set of 4)', 'Waterproof ink markers for writing on cartons, plastic and metal.'),
  ('Whiteboard Markers (set of 6)', 'Dry-erase markers for meeting room and classroom boards.')
) AS d(name, description)
WHERE p.name = d.name;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

-- The Worker adds and replaces documents. It can't change products.
GRANT SELECT, INSERT, UPDATE ON public.policy_documents TO app_connector;
GRANT SELECT, INSERT, DELETE ON public.policy_passages TO app_connector;

DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY same_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      name);
  END LOOP;
END
$$;

REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM CURRENT_USER;
