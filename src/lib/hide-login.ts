/** An address as shown on a page: user names, passwords and keys in it are replaced with dots. */
export function hideLogin(url: string): string {
  try {
    const u = new URL(url);
    const auth = u.username || u.password ? "••••@" : "";
    const query = [...u.searchParams].map(([k, v]) => `${k}=${/user|pass|pwd|token|key|auth|secret|mac/i.test(k) && v ? "••••" : v}`).join("&");
    return `${u.protocol}//${auth}${u.host}${u.pathname}${query ? `?${query}` : ""}`;
  } catch {
    return "(invalid address)";
  }
}
