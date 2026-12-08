// Stockroom's logo and name, the same as on the sign-in page: the stock box on
// brown. The server sends them with its own name, so a client can show them, and
// the Worker serves the same picture as the site's icon.

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="17" fill="#7a4b2f"/><g transform="translate(13 13) scale(1.5833)" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18v11H3zM5 4h14l2 5H3zM10 13h4"/></g></svg>`;

// The same logo at 192 x 192, for clients that don't show SVG.
const PNG =
  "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";

export const SERVER_TITLE = "Stockroom";

export const SERVER_ICONS = [
  { src: `data:image/svg+xml;base64,${btoa(SVG)}`, mimeType: "image/svg+xml", sizes: ["any"] },
  { src: `data:image/png;base64,${PNG}`, mimeType: "image/png", sizes: ["192x192"] },
];

const CACHE = "public, max-age=86400";

/** The logo for /icon.svg, /icon.png and /favicon.ico, or null for any other path. */
export function iconResponse(pathname: string): Response | null {
  if (pathname === "/icon.svg") {
    return new Response(SVG, { headers: { "content-type": "image/svg+xml", "cache-control": CACHE } });
  }
  if (pathname === "/icon.png" || pathname === "/favicon.ico") {
    const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
    return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": CACHE } });
  }
  return null;
}
