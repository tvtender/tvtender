// Loaded before the app on Windows (launcher.mjs: node --import). Sign-in and player limits count tries per
// address, which the app reads from the X-Real-IP header. With Docker a proxy in front sets that header; here
// callers reach the app directly and could send any address they like, a new one for every try. So the header is
// set from the connection itself, whatever the caller sent.
//
// A connection from this PC may be a tunnel or proxy running here (docs/windows.md: Cloudflare Tunnel) that says
// who is really asking: only then are its headers used.
import { Server } from "node:http";

const LOCAL = /^(127\.|::1$)/;

export function realIp(remote, headers) {
  const ip = (remote ?? "").replace(/^::ffff:/, "");
  if (!LOCAL.test(ip)) return ip || "unknown";
  const one = (v) => (Array.isArray(v) ? v.join(",") : (v ?? "")).trim();
  // Cloudflare sets the first and overwrites what a visitor sends; a proxy adds the visitor last to the second.
  return one(headers["cf-connecting-ip"]) || one(headers["x-forwarded-for"]).split(",").pop().trim() || ip;
}

const emit = Server.prototype.emit;
Server.prototype.emit = function (event, req, ...rest) {
  if (event === "request") {
    const ip = realIp(req.socket.remoteAddress, req.headers);
    req.headers["x-real-ip"] = ip;
  }
  return emit.call(this, event, req, ...rest);
};
