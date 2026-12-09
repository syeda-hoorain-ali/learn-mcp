// Asks the user to confirm a destructive or irreversible tool before it runs.
//
// With an app that can show forms (elicitation), the first call answers
// "input_required" with a form and a sealed requestState. The app asks the
// person, then calls again with their answer and the same state. The server
// stays stateless: everything it needs to check comes back in that state.
//
// The state round-trips through the app, so it is attacker-controlled input.
// It is sealed with an HMAC key kept as a Wrangler secret, and bound to:
//   in the seal's binding  the method, the company, the user and the app
//   in the state itself    the tool and a digest of its arguments
// plus an expiry. A state that is missing, changed, expired, or from another
// person is refused. Changing one argument changes the digest. Each state also
// carries a random id that is spent when its answer is accepted, so the same
// confirmation can't be played a second time within its fifteen minutes.
//
// With an app that can't show forms, a plain two-call fallback does the same
// job: the first call returns a summary and a sealed token, and the second must
// send the token back with the word the user typed.
import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type InputRequiredResult,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { appSupports } from "../tasks/protocol";
import type { Tenant } from "../tenant";
import { toolError } from "../tools/results";

/** What a sealed confirmation says it is for. */
export interface Pending {
  tool: string;
  /** SHA-256 of the tool's arguments, so a changed argument is a different request. */
  args: string;
  /** Unique to each question asked. Spent when the answer is accepted, so it works once. */
  id: string;
}

const FORM_KEY = "confirm";
const typed = z.object({ typed: z.string().max(200).describe("Type the word shown to confirm") });
const TTL_SECONDS = 900;

/** Added to the input schema of every tool that asks for confirmation. */
export const confirmationFields = {
  confirmation_token: z
    .string()
    .max(2000)
    .optional()
    .describe("Only for the second call, when the first one asked for it. Never make one up."),
  typed_confirmation: z
    .string()
    .max(200)
    .optional()
    .describe("Only for the second call: exactly what the user typed when you asked them. Never fill it in yourself."),
};

export interface Confirmation {
  tool: string;
  /** The arguments, without the two confirmation fields. */
  args: unknown;
  /** Plain words: exactly what will happen. */
  summary: string;
  /** What the user types to agree. */
  word: string;
}

export type Gate = { go: true } | { go: false; result: ReturnType<typeof toolError> | InputRequiredResult };
export type Confirm = (
  ctx: ServerContext,
  what: Confirmation,
  given: { confirmation_token?: string; typed_confirmation?: string },
) => Promise<Gate>;

/** Who is calling, from the verified sign-in and never from the arguments. */
function caller(ctx: ServerContext) {
  const auth = ctx.http?.authInfo;
  const tenant = auth?.extra?.tenant as Tenant | undefined;
  if (!tenant) throw new Error("No verified caller");
  return { orgId: tenant.orgId, userId: tenant.userId, clientId: auth?.clientId ?? "" };
}

/**
 * What the seal is bound to. The codec binds only what is put here, so the
 * company, the user and the app are in it, and so is the method.
 */
export function bindingOf(ctx: ServerContext): string {
  const { orgId, userId, clientId } = caller(ctx);
  return [ctx.mcpReq.method, orgId, userId, clientId].join("\0");
}

export function createCodec(key: string): RequestStateCodec<Pending> {
  return createRequestStateCodec<Pending>({ key, ttlSeconds: TTL_SECONDS, bind: bindingOf });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function digest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value))));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const no = (message: string): Gate => ({ go: false, result: toolError(message) });

/** `codec` is a function, so a missing secret only affects the tools that need it. */
export function confirmer(
  codec: () => RequestStateCodec<Pending>,
  /** Spends a confirmation's id: true the first time, false ever after. */
  spend: (id: string) => Promise<boolean>,
): Confirm {
  const spent = async (id: string): Promise<Gate> =>
    (await spend(id)) ? { go: true } : no("That confirmation was already used, so nothing was changed. Ask the user again.");
  return async (ctx, what, given) => {
    const wanted = { tool: what.tool, args: await digest(what.args) };
    const fresh = (): Pending => ({ ...wanted, id: crypto.randomUUID() });
    const ask = `${what.summary} Nothing has been done yet.`;

    // An app that can show a form: ask through it.
    if (appSupports(ctx).forms) {
      // Already checked by the codec before this handler ran: it is ours, still
      // fresh, and for this same method, company, user and app.
      const state = ctx.mcpReq.requestState<Pending | undefined>();
      const answered = ctx.mcpReq.inputResponses?.[FORM_KEY] !== undefined;
      if (state && answered) {
        if (state.tool !== wanted.tool || state.args !== wanted.args) {
          return no("That confirmation was for a different request. Nothing was changed. Ask the user again.");
        }
        const reply = acceptedContent(ctx.mcpReq.inputResponses, FORM_KEY, typed);
        if (!reply) return no("The user did not confirm, so nothing was changed.");
        if (!same(reply.typed, what.word)) {
          return no(`The text typed did not match "${what.word}", so nothing was changed.`);
        }
        return spent(state.id);
      }
      return {
        go: false,
        result: inputRequired({
          inputRequests: {
            [FORM_KEY]: inputRequired.elicit({
              message: `${ask} Type ${what.word} to confirm, or decline to cancel.`,
              requestedSchema: typed,
            }),
          },
          requestState: await codec().mint(fresh(), ctx),
        }),
      };
    }

    // An app without forms: two calls.
    if (!given.confirmation_token) {
      const token = await codec().mint(fresh(), ctx);
      return no(
        `${ask} Tell the user exactly what will happen and ask them to type "${what.word}" to confirm. Only if they do, call ${what.tool} again with the same arguments plus confirmation_token "${token}" and typed_confirmation set to what they typed. If they decline, stop. Never fill those in yourself.`,
      );
    }
    let sealed: Pending;
    try {
      sealed = await codec().verify(given.confirmation_token, ctx);
    } catch {
      return no("That confirmation is missing, changed, expired or not yours, so nothing was changed. Start again.");
    }
    if (sealed.tool !== wanted.tool || sealed.args !== wanted.args) {
      return no("That confirmation was for a different request. Nothing was changed. Start again.");
    }
    if (!given.typed_confirmation || !same(given.typed_confirmation, what.word)) {
      return no(`The user has not typed "${what.word}", so nothing was changed. Ask them to type it.`);
    }
    return spent(sealed.id);
  };
}
