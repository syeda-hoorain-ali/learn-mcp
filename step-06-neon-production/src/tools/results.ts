// An error the model can act on: it says what went wrong and what to do next.
export function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// Used when a database call itself fails.
export function databaseError(action: string, error: unknown) {
  // A database message can quote a value from a row, so only the error's code
  // goes to the logs, and nothing about it to the model.
  const { code, name } = (error ?? {}) as { code?: string; name?: string };
  console.error(`Could not ${action}: ${code ?? name ?? "unknown error"}`);
  return toolError(`Could not ${action} just now. Wait a few seconds, then try again.`);
}
