// How our server downloads a client's metadata document (CIMD).
//
// With CIMD a client_id is a URL, and our server fetches it. A stranger could
// give us any URL, to make our server send requests for them (known as SSRF).
// Better Auth asks for a transport that pins the DNS lookup, which a Worker
// can't do. So we are stricter in another way: we only fetch from hosts we name.
export function createClientMetadataFetch(allowedHosts: ReadonlySet<string>) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!isAllowedClientUrl(url, allowedHosts)) {
      throw new Error(`Refused to fetch client metadata from ${url.origin}`);
    }

    // A redirect could lead away from an allowed host, so don't follow any.
    const response = await fetch(url, { ...init, redirect: "manual" });
    // 304 is not a redirect: it answers "your saved copy is still right", and
    // Better Auth handles it. Refusing it broke sign-in once the copy got old.
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      throw new Error("Refused a redirect while fetching client metadata");
    }
    return response;
  };
}

export function isAllowedClientUrl(url: URL, allowedHosts: ReadonlySet<string>): boolean {
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    // An exact match: "claude.ai.example.com" is not "claude.ai".
    allowedHosts.has(url.hostname)
  );
}
