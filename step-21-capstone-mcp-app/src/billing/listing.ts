// Where the server may offer an upgrade. OpenAI's plugin guidelines (Commerce
// and monetization) don't let a listed ChatGPT plugin show plans, promote
// upgrades or link to checkout. So in ChatGPT the limits stay the same, but a
// limit message names no price or link, and upgrade_plan points to Stockroom's
// website instead of opening Stripe. Claude may show the upgrade link.

/** The app that connected, named by its OAuth client id (a CIMD URL). */
export interface Client {
  id: string;
}

const NO_UPGRADES = ["chatgpt.com", "openai.com"];

export function offersUpgrades(client: Client): boolean {
  let host: string;
  try {
    host = new URL(client.id).hostname;
  } catch {
    // Not a URL: an app we can't name, so we may offer upgrades.
    return true;
  }
  return !NO_UPGRADES.some((domain) => host === domain || host.endsWith(`.${domain}`));
}
