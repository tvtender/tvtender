/** A person's initial in a circle; blue once they have a playlist or a TV. Decoration: the name is always beside it. */
export function Avatar({ name, active = true }: { name: string; active?: boolean }) {
  return (
    <span className={active ? "avatar on" : "avatar"} aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? "?"}
    </span>
  );
}
