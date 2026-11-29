// An error the model can act on: it says what went wrong and what to do next.
export function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function noteNotFound(id: string) {
  return toolError(
    `No note with id "${id}". It may have been deleted. Call list_notes to get current ids.`,
  );
}

// Used when KV itself fails, for example when it limits writes.
export function storageError(action: string, error: unknown) {
  // The detail goes to the logs, not to the model.
  console.error(`Could not ${action}`, error);
  return toolError(`Could not ${action} just now. Wait a few seconds, then try again.`);
}
