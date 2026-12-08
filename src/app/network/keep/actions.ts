"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { clientIpFrom } from "@/lib/client-ip";
import { readStatus, sendRequest } from "@/lib/network";
import { rateLimit } from "@/lib/ratelimit";

/**
 * Keep a network change from the new address, where the admin isn't signed in yet. The link carries the
 * change's random id (128 bits), which only the admin who made the change was shown. All it can do is keep
 * that one change, and only while it waits to be kept: by then the new address demonstrably works.
 */
export async function keepFromLink(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f]{32}$/.test(id)) redirect("/login");
  const ip = clientIpFrom(await headers());
  if (!rateLimit(`network-keep:${ip}`, 10, 15 * 60_000)) redirect(`/network/keep?id=${id}&error=rate`);
  const status = await readStatus();
  if (status?.pending?.id === id && status.pending.deadline) {
    await sendRequest({ id, action: "keep" });
    await audit(null, "network.keep", undefined, { id, setup: status.pending.setup, from: "link" });
  }
  redirect(`/network/keep?id=${id}&sent=1`);
}
