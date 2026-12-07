// The database tests run in Node, where "cloudflare:workers" doesn't exist. With
// no tracing here, src/observability.ts simply runs the work.
export const tracing = undefined;
