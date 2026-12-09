// The scopes this server adds. This file imports nothing, so the script that
// generates the database schema can load options.ts with plain Node.
//
// Two scopes, one for each kind of tool. Whether someone may use an admin tool
// is never a scope: it comes from their role in our member table, read on every
// call. A scope an app asks for can't make a member an admin.
export const READ = "inventory:read";
export const WRITE = "inventory:write";
export const APP_SCOPES = [READ, WRITE] as const;

/**
 * The scopes a token carries. An app that names one of these scopes gets exactly what
 * it named, so a reporting app can ask for read only. An app that names none,
 * which is how Claude and ChatGPT connect today, gets both, so nobody has to sign
 * in again to use the server.
 */
export function scopesFor(granted: readonly string[]): string[] {
  const named = APP_SCOPES.filter((scope) => granted.includes(scope));
  return named.length ? named : [...APP_SCOPES];
}
