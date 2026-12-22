/** How a user is shown in admin pages: their name, else their email (managed users may have no email). */
export function userLabel(u: { name: string | null; email: string | null }): string {
  return u.name || u.email || "Unnamed user";
}

/** Whether the user can sign in to the website (managed users can't). */
export const canSignIn = (u: { passwordHash: string | null }) => u.passwordHash != null;

/** A playlist's owner as shown in admin pages; "Unassigned" while it sits in the pool. */
export function ownerLabel(owner: { name: string | null; email: string | null } | null): string {
  return owner ? userLabel(owner) : "Unassigned";
}

/** "Mom's", "James'". */
export const possessive = (name: string) => (name.endsWith("s") ? `${name}'` : `${name}'s`);
