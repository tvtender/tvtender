/**
 * Provider logins and server addresses must not reach logs, stored messages (sync log, lastError) or player
 * responses. A forwarded request carries the login in its URL (`username=…&password=…` or `/live/user/pass/…`),
 * and an error from fetch can quote the URL or only its host (`getaddrinfo ENOTFOUND host`). Every error text
 * that is logged, stored or returned goes through here first.
 */
const QUERY = /((?:username|password)=)[^&\s"'<>]*/gi;
const PATH = /\/(live|timeshift|movie|series)\/[^/\s"'<>]+\/[^/\s"'<>]+/g;
// An OS error can name the address it connected to (`connect ECONNREFUSED 93.184.216.34:8080`): that is the server too.
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;

/** The forms a server address can take in an error text: the whole URL, its host:port and its hostname. */
export function addressSecrets(urls: string[]): string[] {
  return urls.flatMap((url) => {
    try {
      const u = new URL(url);
      return [url, u.host, u.hostname];
    } catch {
      return [url];
    }
  });
}

/**
 * `text` with provider credentials and server addresses hidden: URL forms, plus each value in `secrets`.
 * Longest values go first, so a whole URL is hidden before its host.
 */
export function redactLogin(text: string, secrets: string[] = []): string {
  let out = text.replace(QUERY, "$1***").replace(PATH, "/$1/***/***").replace(IPV4, "***");
  const values = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const secret of values) {
    out = out.split(secret).join("***");
  }
  return out;
}
