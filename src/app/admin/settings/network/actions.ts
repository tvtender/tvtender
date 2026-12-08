"use server";

// Settings → Network: switch to another setup, and keep it. The applier (install/applier.sh) does the work and
// checks every request again; these only ask it, after making sure an admin really means it.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin, verifyPassword } from "@/lib/auth";
import { clientIpFrom } from "@/lib/client-ip";
import { cleanDomain, isSetup, needsDomain, needsPort, newRequestId, readStatus, sendRequest, validDomain, validPort } from "@/lib/network";
import { rateLimit } from "@/lib/ratelimit";

const PAGE = "/admin/settings/network";

export async function switchNetwork(formData: FormData) {
  const session = await requireAdmin();
  const setup = String(formData.get("setup") ?? "");
  const domain = cleanDomain(String(formData.get("domain") ?? ""));
  const port = String(formData.get("port") ?? "").trim();
  const back = `${PAGE}?${new URLSearchParams({ setup, domain, port, check: "1" })}`;
  if (!isSetup(setup)) redirect(PAGE);
  if (needsDomain(setup) && !validDomain(domain)) redirect(`${back}&error=domain`);
  if (needsPort(setup) && !validPort(port)) redirect(`${back}&error=port`);

  // The password again: a session left open on someone's laptop mustn't be enough to move the server.
  const ip = clientIpFrom(await headers());
  if (!rateLimit(`network:${session.userId}`, 5, 15 * 60_000) || !rateLimit(`network-ip:${ip}`, 10, 15 * 60_000)) {
    redirect(`${back}&error=rate`);
  }
  const password = String(formData.get("password") ?? "").slice(0, 1024);
  if (!session.user.passwordHash || !(await verifyPassword(password, session.user.passwordHash))) {
    await audit(session.userId, "network.password", undefined, { ok: false });
    redirect(`${back}&error=password`);
  }

  const status = await readStatus();
  if (!status) redirect(`${PAGE}?error=noapplier`);
  if (status.state !== "idle" || status.pending) redirect(`${PAGE}?error=busy`);

  const id = newRequestId();
  await sendRequest({
    id,
    action: "apply",
    setup,
    domain: needsDomain(setup) ? domain : undefined,
    port: needsPort(setup) ? port : undefined,
  });
  await audit(session.userId, "network.switch", undefined, { from: status.setup, to: setup, domain: needsDomain(setup) ? domain : null, port: needsPort(setup) ? port : null, id });
  redirect(`${PAGE}?switching=${id}`);
}

/** "Keep this setup" while signed in, on whichever address still works. */
export async function keepNetwork(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!/^[0-9a-f]{32}$/.test(id)) redirect(PAGE);
  const status = await readStatus();
  if (status?.pending?.id === id && status.pending.deadline) {
    await sendRequest({ id, action: "keep" });
    await audit(session.userId, "network.keep", undefined, { id, setup: status.pending.setup });
  }
  redirect(`${PAGE}?switching=${id}`);
}
