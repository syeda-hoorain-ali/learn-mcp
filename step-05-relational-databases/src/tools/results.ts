// An error the model can act on: it says what went wrong and what to do next.
export function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// Used when a database call itself fails.
export function databaseError(action: string, error: unknown) {
  // Only the message goes to the logs, never rows, and nothing to the model.
  console.error(`Could not ${action}:`, error instanceof Error ? error.message : error);
  return toolError(`Could not ${action} just now. Wait a few seconds, then try again.`);
}
