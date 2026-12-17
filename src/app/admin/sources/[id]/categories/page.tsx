import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SourceHeader } from "../SourceHeader";
import { Status } from "@/components/Status";
import { MessageBar } from "@/components/MessageBar";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { categoryGroup, summarizeGroups } from "@/lib/categories";
import { db } from "@/lib/db";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { SubmitButton } from "@/components/SubmitButton";
import {
  applyCategoryGroups,
  bulkCategories,
  setNewCategories,
  skipCategory,
  skipHiddenCategories,
  toggleCategory,
} from "../../player-actions";
import { GroupPicker } from "./GroupPicker";

export default async function CategoriesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; ok?: string; group?: string; did?: string; note?: string; err?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const { q = "", ok, group, did, note, err } = await searchParams;
  const source = await db.source.findUnique({ where: { id }, select: { id: true, name: true, hideNewCategories: true, skipNewCategories: true } });
  if (!source) notFound();

  const rows = await db.category.findMany({
    where: { sourceId: id },
    orderBy: { sortOrder: "asc" },
    select: { id: true, name: true, hidden: true, skipped: true, providerChannels: true, _count: { select: { channels: true } } },
  });
  // Categories that aren't imported have no stored channels; show what the provider listed at the last sync.
  const all = rows.map((c) => ({ ...c, count: c.skipped ? c.providerChannels : c._count.channels }));
  const groups = summarizeGroups(all);
  const visible = all.filter((c) => !c.hidden);
  const visibleChannels = visible.reduce((n, c) => n + c.count, 0);
  const hiddenStored = all.filter((c) => c.hidden && !c.skipped);
  const hiddenStoredChannels = hiddenStored.reduce((n, c) => n + c.count, 0);
  const skipped = all.filter((c) => c.skipped);
  const skippedChannels = skipped.reduce((n, c) => n + c.count, 0);
  const inHidden = { channel: { sourceId: id, category: { hidden: true, skipped: false } } };
  const [listEntries, favorites] = hiddenStoredChannels
    ? await Promise.all([db.playerChannel.count({ where: inHidden }), db.profileFavorite.count({ where: inHidden })])
    : [0, 0];
  const newMode = source.skipNewCategories ? "skip" : source.hideNewCategories ? "hidden" : "visible";

  const terms = q.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
  const list = all
    .filter((c) => !group || categoryGroup(c.name) === group)
    .filter((c) => terms.length === 0 || terms.some((t) => c.name.toLowerCase().includes(t)));
  const listChannels = list.reduce((n, c) => n + c.count, 0);
  const showList = !!group || terms.length > 0;

  return (
    <>
      <SourceHeader id={id} tab="categories" messages={{ ok: note, error: err }} />
      {group && (
        <Link href={`/admin/sources/${id}/categories`} className="back-link">
          <ArrowLeft size={14} aria-hidden="true" /> All groups
        </Link>
      )}
      <div className="page-head">
        {group && <h2 style={{ margin: 0 }}>{group}</h2>}
        <span className="meta">
          Players see <strong>{visible.length}</strong> of {all.length} categories · <strong>{visibleChannels.toLocaleString()}</strong> channels
        </span>
        <span className="spacer" />
        <form action={setNewCategories} className="inline-form meta">
          <input type="hidden" name="sourceId" value={id} />
          <span>New categories</span>
          <AutoSubmitSelect
            name="value"
            value={newMode}
            label="New categories"
            options={[
              { value: "visible", label: "start visible" },
              { value: "hidden", label: "start hidden" },
              { value: "skip", label: "aren't imported" },
            ]}
          />
        </form>
      </div>
      {ok && (
        <MessageBar tone="success">
          {did === "skip"
            ? `${ok === "1" ? "1 category" : `${ok} categories`} won't be imported any more. Their channels have been removed.`
            : `Updated ${ok} categories.`}
        </MessageBar>
      )}

      {(hiddenStoredChannels > 0 || skipped.length > 0) && (
        <div className="card import-card">
          <div>
            <strong>{(visibleChannels + hiddenStoredChannels).toLocaleString()}</strong> channels stored
            {hiddenStoredChannels > 0 && (
              <>, of which <strong>{hiddenStoredChannels.toLocaleString()}</strong> are in hidden categories</>
            )}
            {skipped.length > 0 && (
              <span className="muted">
                {" "}· {skipped.length} categor{skipped.length === 1 ? "y isn't" : "ies aren't"} imported (
                {skippedChannels.toLocaleString()} channels)
              </span>
            )}
            {hiddenStoredChannels > 0 && (
              <p className="hint" style={{ margin: "4px 0 0" }}>
                Hidden channels are still downloaded and stored at every sync. Not importing them keeps the
                database smaller and syncs faster.
              </p>
            )}
          </div>
          {hiddenStoredChannels > 0 && (
            <form action={skipHiddenCategories}>
              <input type="hidden" name="sourceId" value={id} />
              <SubmitButton
                className="secondary"
                pendingText="Removing…"
                confirm={
                  `Stop importing ${hiddenStored.length === 1 ? "the hidden category" : `the ${hiddenStored.length} hidden categories`}? Their ${hiddenStoredChannels.toLocaleString()} channels are removed now and skipped at every sync.` +
                  (listEntries || favorites
                    ? ` ${[listEntries && `${listEntries} own-list entr${listEntries === 1 ? "y" : "ies"}`, favorites && `${favorites} favorite${favorites === 1 ? "" : "s"}`].filter(Boolean).join(" and ")} use these channels and will show as missing until the category is imported again.`
                    : "") +
                  " Renames and guide matches on these channels are lost. You can import a category again at any time."
                }
              >
                Don&apos;t import hidden categories
              </SubmitButton>
            </form>
          )}
        </div>
      )}

      {!group && (
        <>
          <h2>Countries / groups</h2>
          <div className="card">
            <GroupPicker sourceId={id} groups={groups} action={applyCategoryGroups} />
          </div>
        </>
      )}

      <h2>{group ? "Fine-tune" : "Fine-tune by keyword (optional)"}</h2>
      <div className="card">
        <div className="toolbar">
          <form method="get" style={{ flex: 1, minWidth: 260 }}>
            {group && <input type="hidden" name="group" value={group} />}
            <input
              name="q"
              defaultValue={q}
              placeholder={group ? `Search within ${group}, e.g. 24/7, PPV` : "Keywords, comma-separated, e.g. ADULT, XXX"}
              aria-label="Keywords, comma-separated"
              style={{ flex: 1, minWidth: 200 }}
            />
            <button type="submit" className="secondary">Search</button>
          </form>
          {terms.length > 0 ? (
            <>
              <Bulk sourceId={id} group={group} q={q} mode="hide" scope="matching" label="Hide matching" danger />
              <Bulk
                sourceId={id}
                group={group}
                q={q}
                mode="skip"
                scope="matching"
                label="Don't import matching"
                danger
                confirm="Stop importing the matching categories? Their channels are removed now and skipped at every sync. Own-list entries using them show as missing until you import them again."
              />
              <Bulk sourceId={id} group={group} q={q} mode="show" scope="matching" label="Show matching" />
              <Bulk sourceId={id} group={group} q={q} mode="hide" scope="others" label={group ? `Hide the rest of ${group}` : "Hide everything else"} danger />
            </>
          ) : group ? (
            <>
              <Bulk sourceId={id} group={group} q="" mode="show" scope="all" label={`Show all ${group}`} />
              <Bulk sourceId={id} group={group} q="" mode="hide" scope="all" label={`Hide all ${group}`} danger />
            </>
          ) : null}
        </div>
        {!showList && (
          <p className="hint">
            Search across all groups, then <em>Hide matching</em>; or click <em>fine-tune</em> on a group above.
          </p>
        )}

        {showList && (
          <>
            <div className="toolbar meta">
              {list.length} categor{list.length === 1 ? "y" : "ies"} · {listChannels.toLocaleString()} channels
            </div>
            <div className="table-wrap">
              <table className="dense">
                <thead>
                  <tr><th>Category</th><th>Channels</th><th>Players see it</th><th></th></tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id} className={c.hidden ? "off" : undefined}>
                      <td>{c.name}</td>
                      <td>{c.count.toLocaleString()}<span className="m-label"> channel{c.count === 1 ? "" : "s"}</span></td>
                      <td>
                        {c.skipped ? (
                          <Status tone="neutral" label="Not imported" />
                        ) : c.hidden ? (
                          <Status tone="neutral" label="Hidden" />
                        ) : (
                          <Status tone="success" label="Visible" />
                        )}
                      </td>
                      <td className="row-actions">
                        {c.hidden && !c.skipped && (
                          <form action={skipCategory}>
                            <input type="hidden" name="id" value={c.id} />
                            <button type="submit" className="link sm" title="Remove its channels and skip it at every sync">
                              Don&apos;t import
                            </button>
                          </form>
                        )}
                        <form action={toggleCategory}>
                          <input type="hidden" name="id" value={c.id} />
                          <button type="submit" className="secondary sm" title={c.skipped ? "Imports its channels with a sync started now" : undefined}>
                            {c.hidden ? "Show" : "Hide"}
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {list.length === 0 && <p className="empty" style={{ marginTop: 8 }}>No categories match.</p>}
          </>
        )}
      </div>
    </>
  );
}

function Bulk(props: {
  sourceId: string;
  group?: string;
  q: string;
  mode: "show" | "hide" | "skip";
  scope: string;
  label: string;
  danger?: boolean;
  confirm?: string;
}) {
  return (
    <form action={bulkCategories}>
      <input type="hidden" name="sourceId" value={props.sourceId} />
      {props.group && <input type="hidden" name="group" value={props.group} />}
      <input type="hidden" name="q" value={props.q} />
      <input type="hidden" name="mode" value={props.mode} />
      <input type="hidden" name="scope" value={props.scope} />
      <SubmitButton className={props.danger ? "danger" : "secondary"} confirm={props.confirm}>
        {props.label}
      </SubmitButton>
    </form>
  );
}
