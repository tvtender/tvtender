"use client";

import { useOptimistic } from "react";
import { Status } from "@/components/Status";
import { SubmitButton } from "@/components/SubmitButton";
import { skipCategory, toggleCategory } from "../../player-actions";

type Category = { id: string; name: string; count: number; hidden: boolean; skipped: boolean };

/**
 * One category with its Hide/Show and Don't import buttons. The row changes as soon as you click, and the button
 * spins until the server has saved it; if saving fails the row goes back to how it was.
 */
export function CategoryRow({ category: c }: { category: Category }) {
  const [now, setNow] = useOptimistic({ hidden: c.hidden, skipped: c.skipped });
  return (
    <tr className={now.hidden ? "off" : undefined}>
      <td>
        <span className="cell-name">{c.name}</span>
        <span className="sub">{c.count.toLocaleString("en-US")} channel{c.count === 1 ? "" : "s"}</span>
      </td>
      <td>
        <span className="as-pill">
          {now.skipped ? (
            <Status tone="neutral" label="Not imported" />
          ) : now.hidden ? (
            <Status tone="neutral" label="Hidden" />
          ) : (
            <Status tone="success" label="Visible" />
          )}
        </span>
      </td>
      <td>
        <div className="row-actions">
          {c.hidden && !c.skipped && (
            <form
              action={async (formData) => {
                setNow({ hidden: true, skipped: true });
                await skipCategory(formData);
              }}
            >
              <input type="hidden" name="id" value={c.id} />
              <SubmitButton className="link" pendingText="" title="Remove its channels and skip it at every sync">
                Don&apos;t import
              </SubmitButton>
            </form>
          )}
          <form
            action={async (formData) => {
              setNow({ hidden: !c.hidden, skipped: false });
              await toggleCategory(formData);
            }}
          >
            <input type="hidden" name="id" value={c.id} />
            <SubmitButton className="secondary" pendingText="" title={c.skipped ? "Imports its channels with a sync started now" : undefined}>
              {c.hidden ? "Show" : "Hide"}
            </SubmitButton>
          </form>
        </div>
      </td>
    </tr>
  );
}
