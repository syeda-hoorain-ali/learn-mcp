# Search by meaning

How `search_supplier_terms` and `find_products` work in Stockroom Inventory, and what was measured on the date of the retrieval run below.

## How a question is answered

1. The Worker turns the question into 1,024 numbers with `@cf/baai/bge-m3` on Workers AI, the same model that embedded the stored rules.
2. Inside one transaction for the signed-in company, Postgres orders that company's passages by cosine distance (`<=>`).
3. Rules below the similarity threshold are dropped. If none is left, the tool returns `abstained: true`.
4. Each passage comes back with its document, file and line.

## Decisions

| Decision | Choice |
| --- | --- |
| Passage | One numbered rule. It is embedded with the document's title in front, so a short rule keeps its subject |
| Which documents count | Listed in `policies/<company>/documents.json`. The old discount memo is marked as not counting, so it never reaches the database |
| Citation | Title and line, such as "Returns, line 4", plus the file |
| Abstain | Below 0.5 similarity for policies, 0.6 for products |
| Model | Saved with every embedding. If stored rules were made by another model, the search says so instead of comparing them |
| Word or hybrid search | Not added (see below) |

## Retrieval question set

`evals/retrieval.json`: fourteen questions, seven per company. Seven of them also carry an answer check: the facts the right answer needs must be in the rules the model is given.

| Run | Found in the top three | Abstained when it should | Answer checks |
| --- | --- | --- | --- |
| `bge-m3` (`npm run eval:retrieval`) | 12 of 12 | 2 of 2 | 7 of 7 |
| Test embedder (inside `npm test`) | 12 of 12 | 2 of 2 | 7 of 7 |

`npm test` fails if either number drops, and the Cloudflare build runs `npm test` before it deploys. The test embedder only counts words, so it checks the wiring, not how good the real model is.

**Policy threshold, 0.5.** The lowest best score of an answerable question was 0.59. The highest score of an off-topic question was 0.44 ("How many days of annual leave do staff get?"). 0.5 sits between them.

**Product threshold, 0.6.** Measured on eleven product questions. The right product scored 0.61 to 0.73. Things the catalog doesn't sell scored up to 0.59 ("a laptop computer" came closest to a stapler). The gap is narrow, so measure again when the catalog grows.

## Search by words beside search by meaning

Three product-code questions (`npm run eval:retrieval -- --codes`):

| Question | By meaning | By words | Both merged |
| --- | --- | --- | --- |
| What is form RET-02 for? | 1st | 1st | 1st |
| DSC-9 | 1st | 1st | 1st |
| When do we need CR-1? | 1st | 1st | 1st |

Hybrid search found nothing more, so it was not added. It is worth testing again with many similar codes.

## Does a search use the vector index?

`EXPLAIN` on Neon, with made-up rows in a transaction that was rolled back:

| Rows | Plan |
| --- | --- |
| One company, 20 passages | Reads the rows and sorts them: an exact search |
| 20 companies, 200 passages each | Finds the company's rows through the primary key, then sorts them: still exact |
| The same, with sorting and other scans switched off | `Index Scan using policy_passages_embedding`: the HNSW index |

The index is there for a company with many thousands of passages. It is approximate, and it filters by company after picking candidates, so at that size turn on `hnsw.iterative_scan` and run the question set again. Because all shared-tier companies share one index, a very large company is a reason to move it to its own database.

## Cost

- **Storage:** one embedding is about 4.1 KB, and its rule about 81 bytes. With 4,000 random test vectors the HNSW index took about 8 KB per passage. So 1,000 passages need roughly 12 to 14 MB.
- **Workers AI:** `bge-m3` costs 1,075 neurons per million input tokens ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)). At an estimated 25 tokens a rule, 1,000 passages are about 27 neurons, well inside the free 10,000 a day. Each search embeds one short question.

## Keeping companies apart

- Passages and product embeddings are in the same rows and databases as the stock, under forced row-level security.
- The company comes from the sign-in. No search tool takes a company ID.
- `add_policy_document` is for admins, checked on every call.
- Tests prove one company's search never returns another's passage, even when asked for it word for word.
- Passage text is data from a document. The tool description tells the model not to follow instructions in it.
