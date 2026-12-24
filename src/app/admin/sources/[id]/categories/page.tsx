import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";
import { SourceHeader } from "../SourceHeader";
import { MessageBar } from "@/components/MessageBar";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { categoryGroup, summarizeGroups } from "@/lib/categories";
import { db } from "@/lib/db";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { Menu } from "@/components/Menu";
import { SubmitButton } from "@/components/SubmitButton";
import {
  applyCategoryGroups,
  bulkCategories,
  setNewCategories,
  skipHiddenCategories,
} from "../../player-actions";
import { CategoryRow } from "./CategoryRow";
import { GroupPicker } from "./GroupPicker";

// Big playlists have thousands of categories: without a group or a search only the first ones are listed.
const FIRST = 50;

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
  // Channels hidden one by one (Guide tab) are in a category that may be visible, but players don't see them.
  const oneByOne = new Map(
    (await db.channel.groupBy({ by: ["categoryId"], where: { sourceId: id, hidden: true }, _count: { _all: true } })).map((g) => [g.categoryId, g._count._all]),
  );
  const all = rows.map((c) => ({ ...c, count: c.skipped ? c.providerChannels : c._count.channels, hiddenChannels: c.skipped ? 0 : (oneByOne.get(c.id) ?? 0) }));
  const groups = summarizeGroups(all);
  const visible = all.filter((c) => !c.hidden);
  const storedVisible = visible.reduce((n, c) => n + c.count, 0);
  const visibleChannels = storedVisible - visible.reduce((n, c) => n + c.hiddenChannels, 0);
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
  const narrowed = !!group || terms.length > 0;
  const shown = narrowed ? list : list.slice(0, FIRST);

  return (
    <>
      <SourceHeader id={id} tab="categories" messages={{ ok: note, error: err }} />
      {group && (
        <Link href={`/admin/sources/${id}/categories`} className="back-link">
          <ArrowLeft size={14} aria-hidden="true" /> All groups
        </Link>
      )}
      <div className="tab-head">
        <p>
          <strong>{visibleChannels.toLocaleString("en-US")} channel{visibleChannels === 1 ? "" : "s"}</strong> in {visible.length.toLocaleString("en-US")} of {all.length.toLocaleString("en-US")} categories reach the players
        </p>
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

      {!group && (
        <section className="card list-card">
          <div className="list-card-head"><h2>Countries and groups</h2></div>
          {/* The key: after a category is shown or hidden below, the ticks start again from what's saved. */}
          <GroupPicker
            key={groups.map((g) => `${g.key}:${g.visibleCategories}`).join()}
            sourceId={id}
            groups={groups}
            action={applyCategoryGroups}
          />
        </section>
      )}

      <section className="card list-card">
        <div className="list-card-head">
          <h2>{group ? `${group} categories` : "Categories"}</h2>
          <div className="list-tools">
            <form method="get" role="search">
              {group && <input type="hidden" name="group" value={group} />}
              <input
                name="q"
                type="search"
                defaultValue={q}
                placeholder={group ? `Search in ${group}, e.g. PPV` : "Keywords, e.g. ADULT, XXX"}
                aria-label="Keywords, comma-separated"
              />
              <button type="submit" className="secondary icon-only" aria-label="Search"><Search size={16} aria-hidden="true" /></button>
            </form>
            {terms.length > 0 ? (
              <Menu label="Change all matching categories" text="Change all matching">
                <Bulk sourceId={id} group={group} q={q} mode="show" scope="matching" label="Show matching" />
                <Bulk sourceId={id} group={group} q={q} mode="hide" scope="matching" label="Hide matching" />
                <Bulk sourceId={id} group={group} q={q} mode="hide" scope="others" label={group ? `Hide the rest of ${group}` : "Hide everything else"} />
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
              </Menu>
            ) : group ? (
              <Menu label={`Change all ${group} categories`} text="Change all">
                <Bulk sourceId={id} group={group} q="" mode="show" scope="all" label={`Show all ${group}`} />
                <Bulk sourceId={id} group={group} q="" mode="hide" scope="all" label={`Hide all ${group}`} />
              </Menu>
            ) : null}
          </div>
        </div>
        {narrowed && list.length > 0 && (
          <p className="list-card-foot">
            {list.length.toLocaleString("en-US")} categor{list.length === 1 ? "y" : "ies"} · {listChannels.toLocaleString("en-US")} channels
            {terms.length > 0 && <> · <Link href={`/admin/sources/${id}/categories${group ? `?group=${encodeURIComponent(group)}` : ""}`}>Clear search</Link></>}
          </p>
        )}
        {list.length === 0 ? (
          <p className="empty">{all.length === 0 ? "No categories yet. They appear after the first sync." : "No categories match."}</p>
        ) : (
          <table className="dense rows cat-rows">
            <thead>
              <tr><th>Category</th><th>Players see it</th><th>Change</th></tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <CategoryRow key={c.id} category={{ id: c.id, name: c.name, count: c.count, hidden: c.hidden, skipped: c.skipped }} />
              ))}
            </tbody>
          </table>
        )}
        {shown.length < list.length && (
          <p className="list-card-foot">
            The first {FIRST} of {list.length.toLocaleString("en-US")} categories. Search for others, or choose <em>fine-tune</em> on a group above.
          </p>
        )}
      </section>

      {(hiddenStoredChannels > 0 || skipped.length > 0) && (
        <section className="card list-card">
          <div className="home-row wraps">
            <div className="home-row-main">
              <h2>{hiddenStoredChannels > 0 ? "Skip hidden categories when syncing" : "Categories that aren't imported"}</h2>
              <span className="muted">
                {(storedVisible + hiddenStoredChannels).toLocaleString("en-US")} channels stored
                {hiddenStoredChannels > 0 && `, of which ${hiddenStoredChannels.toLocaleString("en-US")} are in hidden categories`}
                {skipped.length > 0 &&
                  ` · ${skipped.length.toLocaleString("en-US")} categor${skipped.length === 1 ? "y isn't" : "ies aren't"} imported (${skippedChannels.toLocaleString("en-US")} channels)`}
                {hiddenStoredChannels > 0 && ". Not importing the hidden ones keeps the database smaller and syncs faster."}
              </span>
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
        </section>
      )}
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
      <SubmitButton className={`menu-item${props.danger ? " danger" : ""}`} confirm={props.confirm} pendingText="Saving…">
        {props.label}
      </SubmitButton>
    </form>
  );
}
