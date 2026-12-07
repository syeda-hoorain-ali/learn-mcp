import type { Tenant } from "../tenant";
import { tenantKey } from "../tenancy/names";

// An error the model can act on: it says what went wrong and what to do next.
export function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// The server checks the role. Hiding a button or a tool is not a check.
export function forbidden(action: string) {
  return toolError(
    `403 Forbidden: only a company admin can ${action}. Don't retry. Suggest asking a company admin.`,
  );
}

// Used when a database call itself fails.
export function databaseError(action: string, error: unknown, tenant?: Pick<Tenant, "orgId">) {
  // A database message can quote a value from a row, so only the error's code
  // goes to the logs, and nothing about it to the model.
  const { code, name } = (error ?? {}) as { code?: string; name?: string };
  const prefix = tenant ? `${tenantKey(tenant, "error")} ` : "";
  console.error(`${prefix}Could not ${action}: ${code ?? name ?? "unknown error"}`);
  return toolError(`Could not ${action} just now. Wait a few seconds, then try again.`);
}
