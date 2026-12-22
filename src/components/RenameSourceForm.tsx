import { renameSource } from "@/app/actions";
import { SubmitButton } from "@/components/SubmitButton";

/** Inline rename for a source. Works for admins (any source) and owners (their own). */
export function RenameSourceForm({ id, name, back }: { id: string; name: string; back: string }) {
  return (
    <form action={renameSource} className="inline">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="back" value={back} />
      <input name="name" defaultValue={name} maxLength={80} required aria-label="Source name" style={{ minWidth: 200 }} />
      <SubmitButton className="secondary" pendingText="Saving…">Rename</SubmitButton>
    </form>
  );
}
