// Some tests make a Workflow fail on purpose (a forged report, a step that never works, a run
// that is cancelled, an approval nobody gives). The Workflows engine then logs each failure as an
// "uncaught exception", although the test passes. The test runner can't be told to skip them, so
// hide exactly these known messages, and nothing else: any other error is still printed.
const EXPECTED = [
  "NonRetryableError: No such report for this company and user",
  "NonRetryableError: These aren't a report's parameters",
  "Error: still down",
  "WorkflowTimeoutError: Execution timed out after",
  "Aborting engine: User called terminate",
  "Aborting engine: A step threw a NonRetryableError",
  // A report whose run was never created, on purpose (test/tenancy/reports.test.ts).
  "Error: Engine was never started",
  "Error: instance.not_found",
];

type Write = typeof process.stdout.write;

function hide(stream: NodeJS.WriteStream): void {
  const write = stream.write.bind(stream) as Write;
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    // The runtime prints each failure as "uncaught exception; ..." followed by its stack.
    if (text.startsWith("uncaught exception;") && EXPECTED.some((known) => text.includes(known))) return true;
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as Write;
}

export function hideExpectedWorkflowErrors(): void {
  hide(process.stdout);
  hide(process.stderr);
}
