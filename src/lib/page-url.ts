import "server-only";
import { headers } from "next/headers";

/** This server's address as given to TVs and in links: PUBLIC_URL, else the address the page was opened on. */
export async function pageBaseUrl(): Promise<string> {
  const env = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (env) return env;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}
