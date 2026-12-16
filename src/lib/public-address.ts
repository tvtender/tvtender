// Addresses a link that came from a playlist may not reach. A playlist is written by the provider
// (or whoever controls it), so a guide link in it (url-tvg) must not make this server fetch pages
// on the admin's own network: a router page, another service on the box, a cloud metadata address.
// Links the admin types themselves are trusted and keep working with local addresses.
import { lookup as dnsLookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

/** True when the address is on the internet, not loopback, private, link-local, CGNAT or similar. */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return isPublicV4(ip);
  if (v === 6) return isPublicV6(ip);
  return false;
}

function v4Parts(ip: string): number[] {
  return ip.split(".").map(Number);
}

function isPublicV4(ip: string): boolean {
  const [a, b, c] = v4Parts(ip);
  if (a === 0 || a === 10 || a === 127) return false; // "this network", private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT (and Tailscale)
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** The 16 bytes of an IPv6 address (already checked by isIP). */
function v6Bytes(ip: string): number[] {
  let s = ip.split("%")[0].toLowerCase();
  let tail: number[] = [];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    tail = v4Parts(dotted[1]);
    s = s.slice(0, -dotted[1].length) + "0:0";
  }
  const [head, rest] = s.includes("::") ? s.split("::") : [s, null];
  const h = head ? head.split(":") : [];
  const r = rest ? rest.split(":") : [];
  const groups = rest === null ? h : [...h, ...Array(8 - h.length - r.length).fill("0"), ...r];
  const bytes = groups.flatMap((g) => {
    const n = parseInt(g || "0", 16);
    return [n >> 8, n & 0xff];
  });
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

function isPublicV6(ip: string): boolean {
  const b = v6Bytes(ip);
  const zeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeroTo(16)) return false; // ::
  if (zeroTo(15) && b[15] === 1) return false; // ::1
  // An IPv4 address written as IPv6 (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d): judge the IPv4 one.
  const v4 = b.slice(12).join(".");
  if (zeroTo(10) && b[10] === 0xff && b[11] === 0xff) return isPublicV4(v4);
  if (zeroTo(12)) return isPublicV4(v4);
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return isPublicV4(v4);
  if ((b[0] & 0xfe) === 0xfc) return false; // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return false; // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return false; // fec0::/10 old site-local
  if (b[0] === 0xff) return false; // multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // documentation
  if (b[0] === 0x20 && b[1] === 0x02) {
    // 6to4 carries an IPv4 address in bytes 2-5.
    return isPublicV4(b.slice(2, 6).join("."));
  }
  return true;
}

export class BlockedAddressError extends Error {
  constructor(host: string) {
    super(`${host} is a local address; a guide link from a playlist can only point to the internet`);
    this.name = "BlockedAddressError";
  }
}

/**
 * A dns.lookup that refuses non-public answers. Given to the HTTP request, so the address checked
 * is the one connected to (a second lookup can't swap in a local address).
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  const family = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : (options.family ?? 0);
  dnsLookup(hostname, { family, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return callback(new BlockedAddressError(hostname), "", 0);
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};
