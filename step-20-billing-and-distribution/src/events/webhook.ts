// Calling a subscriber's web address. The address comes from outside, so it is
// checked here, when it is registered and again before every call, rather than
// trusting the platform to keep the server away from internal addresses.

/** How the server reaches out. Tests replace both, as they have no network. */
export const outbound = {
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  /** The IP addresses a host name points to, asked over DNS-over-HTTPS. */
  async resolve(host: string): Promise<string[]> {
    const found: string[] = [];
    for (const type of ["A", "AAAA"]) {
      const reply = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!reply.ok) throw new Error("DNS lookup failed");
      const { Answer = [] } = (await reply.json()) as { Answer?: { type: number; data: string }[] };
      // 1 is A and 28 is AAAA. Other answers, such as CNAME, are names.
      found.push(...Answer.filter((a) => a.type === 1 || a.type === 28).map((a) => a.data));
    }
    return found;
  },
};

const PRIVATE_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|onion|arpa)$/;

function publicV4(address: string): boolean {
  const [a, b, c] = address.split(".").map(Number) as [number, number, number];
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function isPublicAddress(address: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return publicV4(address);
  // IPv6: only global unicast (2000::/3), without the ranges that wrap an IPv4
  // address (6to4, Teredo) or exist only in documents.
  const [first = "", second = ""] = address.toLowerCase().split(":");
  if (!/^[23][0-9a-f]{3}$/.test(first)) return false;
  if (first === "2002") return false;
  return !(first === "2001" && (second === "" || second === "0" || second === "db8"));
}

/** Why this address may not be called, or null if its shape is acceptable. */
export function badUrl(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "It isn't a web address.";
  }
  if (url.protocol !== "https:") return "It must use https.";
  if (url.username || url.password) return "It may not hold a user name or password.";
  if (url.port) return "It must use the usual https port.";
  const host = url.hostname.replace(/\.$/, "").toLowerCase();
  // The URL parser has already turned forms such as 0x7f000001 into 127.0.0.1.
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) return "It must name a host, not an IP address.";
  if (!host.includes(".") || PRIVATE_NAMES.test(host)) return "That host isn't a public one.";
  return null;
}

export type Refused = "bad_url" | "private_address" | "connection_refused" | "timeout";

/**
 * Sends one request, following no redirect. A Worker can't be told which IP to
 * connect to, so the check of what the name points to happens just before.
 */
async function post(url: string, headers: Record<string, string>, body: string): Promise<Response | Refused> {
  if (badUrl(url)) return "bad_url";
  try {
    const addresses = await outbound.resolve(new URL(url).hostname);
    if (!addresses.length || !addresses.every(isPublicAddress)) return "private_address";
    return await outbound.fetch(url, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return (error as Error).name === "TimeoutError" ? "timeout" : "connection_refused";
  }
}

const SECRET = /^whsec_([A-Za-z0-9+/]+={0,2})$/;

/** The key inside a whsec_ secret of 24 to 64 bytes, or null. */
export function secretKey(secret: string): Uint8Array<ArrayBuffer> | null {
  const encoded = SECRET.exec(secret)?.[1];
  if (!encoded) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  }
}

/** The Standard Webhooks signature of one message. */
export async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secretKey(secret)!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}

export interface Target {
  url: string;
  secret: string;
  subscriptionId: string;
}

/** One signed message to a subscriber. The signed bytes are the bytes sent. */
export async function sendSigned(target: Target, messageId: string, content: unknown): Promise<Response | Refused> {
  const body = JSON.stringify(content);
  const timestamp = Math.floor(Date.now() / 1000);
  return post(
    target.url,
    {
      "content-type": "application/json",
      "webhook-id": messageId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": await sign(target.secret, messageId, timestamp, body),
      "x-mcp-subscription-id": target.subscriptionId,
    },
    body,
  );
}

/**
 * Asks the address to prove it wants these events, by sending back a value it
 * could only know from this request. Returns why it failed, or null.
 */
export async function verifyEndpoint(target: Target): Promise<string | null> {
  const challenge = crypto.randomUUID() + crypto.randomUUID();
  const reply = await sendSigned(target, `msg_verification_${crypto.randomUUID()}`, { type: "verification", challenge });
  if (typeof reply === "string") return reply;
  if (!reply.ok) return reply.status >= 500 ? "http_5xx" : reply.status >= 400 ? "http_4xx" : "challenge_failed";
  try {
    const text = (await reply.text()).slice(0, 2000);
    const echoed = new TextEncoder().encode(String((JSON.parse(text) as { challenge?: unknown }).challenge));
    const expected = new TextEncoder().encode(challenge);
    if (echoed.length === expected.length && crypto.subtle.timingSafeEqual(echoed, expected)) return null;
  } catch {
    // Not JSON: it didn't answer the question.
  }
  return "challenge_failed";
}
