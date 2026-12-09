// Loads a company's supplier terms and embeds its product descriptions, in
// whichever database its tier uses. Run `npm run stock:seed` for it first.
//
//   npm run embed -- <your-email> <retailer|distributor> [--local]
//
// Running it again replaces the documents, for example after changing the model.
import { companyOf } from "./lib/company.mjs";
import { loadCompany } from "./lib/load.ts";
import { connectAsOwner, runner } from "./lib/owner.mjs";
import { restEmbedder } from "./lib/rest-embedder.ts";

const USAGE = "Usage: npm run embed -- <your-email> <retailer|distributor> [--local]";
const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const [email = "", folder = ""] = args.filter((a) => !a.startsWith("--"));
if (!["retailer", "distributor"].includes(folder)) {
  console.error(USAGE);
  process.exit(1);
}
const embedder = restEmbedder();
const { orgId, database } = await companyOf(email.toLowerCase(), target, USAGE);

const client = await connectAsOwner(database);
try {
  const report = await loadCompany(runner(client), orgId, `policies/${folder}`, embedder);
  console.table(report.documents);
  console.log(`Embedded ${report.products} products with ${embedder.model}.`);
  if (report.notCounted.length) console.log(`Not loaded, because they don't count: ${report.notCounted.join(", ")}`);
  if (!report.products) console.log("No products yet. Run npm run stock:seed for this company, then embed again.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
