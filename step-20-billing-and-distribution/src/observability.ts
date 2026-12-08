// A named step in a request's trace. Cloudflare traces fetches, KV, D1 and Durable
// Object calls by itself; these spans add the ones it can't name for us: a
// transaction, a queue send, a workflow start, and each tool call.
//
// Attributes are ids, names and counts only: never SQL values, arguments, results,
// emails or tokens. Where tracing isn't there (some test runtimes), or is off, the
// function simply runs.
import * as workers from "cloudflare:workers";

type Attributes = Record<string, string | number | boolean | undefined>;
interface Span {
  setAttributes(attributes: Attributes): unknown;
  setStatus?(status: { code: "ok" | "error"; message?: string }): unknown;
}
interface Tracing {
  enterSpan<T>(name: string, callback: (span: Span) => T): T;
}

const tracing = (workers as unknown as { tracing?: Tracing }).tracing;

export function span<Result>(
  name: string,
  attributes: Attributes,
  run: (span?: Span) => Promise<Result>,
): Promise<Result> {
  if (!tracing?.enterSpan) return run();
  return tracing.enterSpan(name, async (s) => {
    s.setAttributes(attributes);
    try {
      return await run(s);
    } catch (error) {
      // The type of error only: its message can hold values.
      s.setAttributes({ "error.type": (error as Error)?.name ?? "Error" });
      s.setStatus?.({ code: "error" });
      throw error;
    }
  });
}
