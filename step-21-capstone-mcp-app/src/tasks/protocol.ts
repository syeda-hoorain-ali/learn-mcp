// What the connected app says it can do. It says so again with every request.
// Stockroom Inventory doesn't implement the MCP Tasks extension (see NOTES.md):
// the purchase order's own tools show its progress instead.
import { CLIENT_CAPABILITIES_META_KEY, type ServerContext } from "@modelcontextprotocol/server";

interface ClientCapabilities {
  elicitation?: { form?: unknown; url?: unknown };
}

export function appSupports(ctx: ServerContext): { forms: boolean; urls: boolean } {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const asks = capabilities?.elicitation;
  return {
    // A bare `elicitation: {}` means forms.
    forms: Boolean(asks && (asks.form || !asks.url)),
    // URL mode must be named: it opens a page outside the chat (step 20, Stripe Checkout).
    urls: Boolean(asks?.url),
  };
}
