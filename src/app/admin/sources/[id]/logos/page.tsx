import { loadGuideSettings } from "@/lib/guide-settings";
import Link from "next/link";
import { Search } from "lucide-react";
import { SourceHeader } from "../SourceHeader";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { Menu } from "@/components/Menu";
import { MessageBar } from "@/components/MessageBar";
import { notFound } from "next/navigation";
import { refreshGuideNow } from "@/app/admin/guides/actions";
import { LogoThumb } from "@/components/LogoThumb";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { iptvOrgEnabled } from "@/lib/iptv-org";
import { libraryEnabled, playerLogo } from "@/lib/logos";
import { visibleChannelWhere } from "@/lib/player";
import { withCategory } from "@/lib/with-category";
import { setChannelLogo, setPreferFreeLogos } from "../../logo-actions";
import { SubmitButton } from "@/components/SubmitButton";

const PAGE = 40;
type Show = "missing" | "provider" | "free" | "override" | "all";
const SHOW_LABEL: Record<Show, string> = {
  missing: "No logo",
  provider: "Provider logo",
  free: "Free logo",
  override: "Set by you",
  all: "All",
};
const ERRORS: Record<string, string> = { logourl: "Enter a full http(s) image URL." };

export default async function LogosPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ show?: string; q?: string; page?: string; error?: string; note?: string; err?: string }>;
}) {
  await requireAdmin();
  await loadGuideSettings(); // the logo library switch in Settings
  const { id } = await params;
  const sp = await searchParams;
  const show: Show = (["missing", "provider", "free", "override", "all"] as const).find((s) => s === sp.show) ?? "all";
  const q = (sp.q ?? "").trim().toLowerCase();
  const page = Math.max(1, Number(sp.page) || 1);

  const source = await db.source.findUnique({ where: { id }, select: { id: true, name: true, preferFreeLogos: true } });
  if (!source) notFound();
  const channels = await withCategory(id, db.channel.findMany({
    where: visibleChannelWhere(id),
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      displayName: true,
      logo: true,
      libraryLogo: true,
      orgLogo: true,
      guideLogo: true,
      teamLogo: true,
      logoOverride: true,
      categoryId: true,
    },
  }));

  const prefer = source.preferFreeLogos;
  const counts = { missing: 0, provider: 0, free: 0, override: 0 };
  const kind = (c: (typeof channels)[number]): Exclude<Show, "all"> => {
    if (c.logoOverride) return "override";
    const used = playerLogo(c, prefer);
    if (!used) return "missing";
    return used === c.logo && !c.teamLogo ? "provider" : "free";
  };
  for (const c of channels) counts[kind(c)]++;

  const filtered = channels.filter((c) => {
    if (show !== "all" && kind(c) !== show) return false;
    const name = (c.displayName ?? c.name).toLowerCase();
    if (q && !name.includes(q) && !(c.category?.name ?? "").toLowerCase().includes(q)) return false;
    return true;
  });
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const rows = filtered.slice((page - 1) * PAGE, page * PAGE);

  const link = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const merged = { show, q: sp.q, page: page > 1 ? page : undefined, ...over };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && v !== "all") p.set(k, String(v));
    const s = p.toString();
    return `/admin/sources/${id}/logos${s ? `?${s}` : ""}`;
  };
  const here = link({});

  return (
    <>
      <SourceHeader id={id} tab="logos" messages={{ ok: sp.note, error: sp.err }} />
      <div className="tab-head">
        <p>
          <strong>{(channels.length - counts.missing).toLocaleString("en-US")} of {channels.length.toLocaleString("en-US")}</strong> visible channels have a logo
        </p>
        <form action={setPreferFreeLogos} className="inline-form">
          <input type="hidden" name="sourceId" value={id} />
          <input type="hidden" name="back" value={here} />
          <AutoSubmitSelect
            name="on"
            value={prefer ? "1" : "0"}
            label="Which logo comes first"
            options={[
              { value: "0", label: "Provider's logo first" },
              { value: "1", label: "Free logos first" },
            ]}
          />
        </form>
        <form action={refreshGuideNow}>
          <input type="hidden" name="back" value={here} />
          <SubmitButton className="secondary" pendingText="Starting…">Match logos now</SubmitButton>
        </form>
      </div>
      {sp.error && ERRORS[sp.error] && <MessageBar tone="error">{ERRORS[sp.error]}</MessageBar>}

      <div className="card list-card">
        <div className="list-bar">
          <nav className="tabs" aria-label="Show">
            {(["all", "missing", "provider", "free", "override"] as const).map((s) => (
              <Link key={s} href={link({ show: s, page: undefined })} className={s === show ? "active" : undefined} aria-current={s === show ? "page" : undefined}>
                {SHOW_LABEL[s]} <span className="n">{(s === "all" ? channels.length : counts[s]).toLocaleString("en-US")}</span>
              </Link>
            ))}
          </nav>
          <form method="get" role="search">
            {show !== "all" && <input type="hidden" name="show" value={show} />}
            <input name="q" type="search" defaultValue={sp.q ?? ""} placeholder="Channel or category" aria-label="Channel or category contains" />
            <button type="submit" className="secondary icon-only" aria-label="Filter"><Search size={16} aria-hidden="true" /></button>
          </form>
        </div>
        {(q || pages > 1) && (
          <p className="list-card-foot">
            {filtered.length.toLocaleString("en-US")} channel{filtered.length === 1 ? "" : "s"}
            {pages > 1 && ` · page ${page} of ${pages}`}
          </p>
        )}

        {rows.length > 0 && (
          <table className="dense rows logo-rows">
            <thead>
              <tr><th>Channel</th><th>Logos (the outlined one is in use; click another to use it)</th><th>More</th></tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const used = playerLogo(c, prefer);
                const custom = c.logoOverride && c.logoOverride !== "none" && ![c.logo, c.libraryLogo, c.orgLogo, c.guideLogo, c.teamLogo].includes(c.logoOverride);
                const options = [
                  { key: "provider", label: "Provider", src: c.logo },
                  { key: "library", label: "tv-logos", src: c.libraryLogo },
                  { key: "org", label: "iptv-org", src: c.orgLogo },
                  { key: "guide", label: "Guide", src: c.guideLogo },
                  ...(c.teamLogo ? [{ key: "team", label: "Team", src: c.teamLogo }] : []),
                ];
                return (
                  <tr key={c.id}>
                    <td>
                      <span className="cell-name">{c.displayName ?? c.name}</span>
                      <span className="sub">
                        {c.category?.name}
                        {c.logoOverride && (c.logoOverride === "none" ? " · no logo (set by you)" : " · set by you")}
                      </span>
                    </td>
                    <td>
                      <div className="logo-row">
                        {options.map((o) => {
                          const active = !!o.src && o.src === used;
                          // Clicking a logo picks it for this channel; the one in use and empty slots aren't clickable.
                          return o.src && !active ? (
                            <form key={o.key} action={setChannelLogo}>
                              <input type="hidden" name="id" value={c.id} />
                              <input type="hidden" name="back" value={here} />
                              <input type="hidden" name="value" value={o.key} />
                              <SubmitButton className="logo-pick" title={`Use the ${o.label} logo`} pendingText="">
                                <LogoThumb src={o.src} label={o.label} />
                              </SubmitButton>
                            </form>
                          ) : (
                            <LogoThumb key={o.key} src={o.src} label={o.label} active={active} />
                          );
                        })}
                        {custom && <LogoThumb src={c.logoOverride} label="Custom" active />}
                      </div>
                    </td>
                    <td>
                      <div className="cell-actions">
                        <Menu label={`More for ${c.displayName ?? c.name}`}>
                          <form action={setChannelLogo}>
                            <input type="hidden" name="id" value={c.id} />
                            <input type="hidden" name="back" value={here} />
                            <input type="hidden" name="value" value={c.logoOverride ? "auto" : "none"} />
                            <SubmitButton className="menu-item" pendingText="Saving…">{c.logoOverride ? "Back to automatic" : "No logo"}</SubmitButton>
                          </form>
                          <form action={setChannelLogo} className="menu-field">
                            <input type="hidden" name="id" value={c.id} />
                            <input type="hidden" name="back" value={here} />
                            <input type="hidden" name="value" value="url" />
                            <label>
                              Your own logo address
                              <input name="url" type="url" required placeholder="https://…/logo.png" aria-label={`Logo URL for ${c.displayName ?? c.name}`} />
                            </label>
                            <SubmitButton pendingText="Saving…">Set</SubmitButton>
                          </form>
                        </Menu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {rows.length === 0 && <p className="empty">Nothing here.</p>}
        {pages > 1 && (
          <div className="pager">
            {page > 1 && <Link href={link({ page: page - 1 })}>← Previous</Link>}
            {page < pages && <Link href={link({ page: page + 1 })}>Next →</Link>}
          </div>
        )}
      </div>
      <p className="hint">
        Click a logo to use it. To use your own image, open a channel&apos;s ⋯ menu. Free logos come from <a href="https://github.com/tv-logo/tv-logos" target="_blank" rel="noreferrer">tv-logos</a>
        {libraryEnabled() ? "" : " (switched off in Settings)"}, the{" "}
        <a href="https://github.com/iptv-org/database" target="_blank" rel="noreferrer">iptv-org</a> channel database
        {iptvOrgEnabled() ? "" : " (switched off with IPTV_ORG=off)"}, the guide feeds&apos; icons and, for NFL, MLB, NBA and NHL team channels, ESPN&apos;s team logos, matched at each guide
        refresh. TVs load each logo from where it lives; nothing is stored here. &quot;broken&quot; means your browser
        couldn&apos;t load it: plain http:// logos can look broken on this https page and still work on the TV.
      </p>
    </>
  );
}
