// Playlist → Films & series: which film and series categories the TVs see. New categories start hidden, so
// nothing shows until an admin picks it. The titles themselves are never stored (see src/lib/vod.ts).
// The tab's own page: one back link (the header's "Playlists"), and the Films/Series picker below it.
import Link from "next/link";
import { Search } from "lucide-react";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { MessageBar } from "@/components/MessageBar";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { SourceHeader } from "../SourceHeader";
import { setVodCategoriesHidden, toggleVodCategory } from "../../vod-actions";

export default async function VodPicker({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ kind?: string; q?: string; n?: string; done?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const { kind: kindParam, q = "", n, done } = await searchParams;

  const source = await db.source.findUnique({ where: { id }, select: { id: true, type: true, vodEnabled: true } });
  if (!source || source.type !== "XTREAM") notFound();
  const series = kindParam === "series";
  const kind = series ? "SERIES" : "FILM";

  const [rows, counts] = await Promise.all([
    db.vodCategory.findMany({
      where: { sourceId: id, kind },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, hidden: true },
    }),
    db.vodCategory.groupBy({ by: ["kind", "hidden"], where: { sourceId: id }, _count: { _all: true } }),
  ]);
  const tally = (k: "FILM" | "SERIES") => {
    const of = (hidden: boolean) => counts.find((c) => c.kind === k && c.hidden === hidden)?._count._all ?? 0;
    return { shown: of(false), total: of(false) + of(true) };
  };
  const current = series ? tally("SERIES") : tally("FILM");

  const terms = q.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
  const list = terms.length ? rows.filter((r) => terms.some((t) => r.name.toLowerCase().includes(t))) : rows;
  const listShown = list.filter((r) => !r.hidden).length;
  const kindParamFor = series ? "series" : "films";

  return (
    <>
      <SourceHeader id={id} tab="films" />
      {n != null && (
        <MessageBar tone="success" title={`${Number(n).toLocaleString()} ${series ? "series" : "movie"} ${Number(n) === 1 ? "category" : "categories"} ${done === "hidden" ? "hidden" : "shown"}.`} />
      )}
      {!source.vodEnabled && (
        <MessageBar tone="warning" title="Movies & series are off for this playlist.">
          Nothing here reaches a TV until you turn them on for the playlist on its page, and for each player.
        </MessageBar>
      )}
      <p className="muted">
        Only the categories you show are offered to TVs. Titles stay with the provider and play straight from it. New
        categories start hidden.
      </p>

      <div className="card list-card">
        <div className="list-bar">
          <nav className="tabs" aria-label="Movies and series">
            {([["films", "Movies", tally("FILM")], ["series", "Series", tally("SERIES")]] as const).map(([key, label, t]) => (
              <Link key={key} href={`/admin/sources/${id}/vod?kind=${key}`} className={key === kindParamFor ? "active" : undefined} aria-current={key === kindParamFor ? "page" : undefined}>
                {label} <span className="n">{t.shown}/{t.total}</span>
              </Link>
            ))}
          </nav>
          <div className="list-tools">
            <form method="get" role="search">
              <input type="hidden" name="kind" value={kindParamFor} />
              <input name="q" type="search" defaultValue={q} placeholder="Keywords, comma-separated" aria-label="Search categories" />
              <button type="submit" className="secondary icon-only" aria-label="Search"><Search size={16} aria-hidden="true" /></button>
            </form>
            {list.length > 0 &&
              (["shown", "hidden"] as const).map((which) => (
                <form key={which} action={setVodCategoriesHidden}>
                  <input type="hidden" name="sourceId" value={id} />
                  <input type="hidden" name="kind" value={kindParamFor} />
                  <input type="hidden" name="q" value={q} />
                  <input type="hidden" name="hidden" value={which === "shown" ? "0" : "1"} />
                  <SubmitButton className="secondary" pendingText="Saving…">
                    {which === "shown" ? `Show ${terms.length ? "matching" : "all"}` : `Hide ${terms.length ? "matching" : "all"}`}
                  </SubmitButton>
                </form>
              ))}
          </div>
        </div>
        {rows.length > 0 && (
          <p className="list-card-foot">
            {terms.length ? `${listShown} of ${list.length} matching shown` : `${current.shown} of ${current.total} shown`}
          </p>
        )}

        {rows.length === 0 ? (
          <p className="empty">
            No {series ? "series" : "movie"} categories yet. They appear after the playlist&apos;s next sync, or when you sync it now.
          </p>
        ) : list.length === 0 ? (
          <p className="empty">No categories match that search.</p>
        ) : (
            <table className="dense rows cat-rows">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>TVs see it</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id} className={r.hidden ? "off" : undefined}>
                    <td><span className="cell-name">{r.name}</span></td>
                    <td>
                      <span className="as-pill">{r.hidden ? <Status tone="neutral" label="Hidden" /> : <Status tone="success" label="Visible" />}</span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <form action={toggleVodCategory}>
                          <input type="hidden" name="id" value={r.id} />
                          <SubmitButton className="secondary" pendingText="">
                            {r.hidden ? "Show" : "Hide"}
                          </SubmitButton>
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
        )}
      </div>
    </>
  );
}
