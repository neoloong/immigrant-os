// Family-member identity helpers for the global "who you're viewing" context
// (family IA redesign, 2026-12-06). Pure functions: no storage, no schema.
//
// Each family member gets a fixed, soft identification color so the person on
// screen is recognisable at a glance. The color is derived deterministically:
// the account holder is always deep blue; a known relationship maps to its own
// color; anyone else takes the next color from a fixed palette in the order the
// members were added. Profiles have no relationship column today, so in
// practice non-primary members rotate through the palette. A future stored
// preference can be passed as `override` without changing any caller.

export type MemberColor = { id: string; strong: string; soft: string };

export const MEMBER_COLORS = {
  navy: { id: "navy", strong: "#1f3a68", soft: "#e4eaf5" },
  amber: { id: "amber", strong: "#8a5208", soft: "#fbefd8" },
  teal: { id: "teal", strong: "#0d6660", soft: "#dcf1ee" },
  plum: { id: "plum", strong: "#5b5470", soft: "#ebe8f1" },
  rose: { id: "rose", strong: "#963a52", soft: "#f8e4ea" },
  olive: { id: "olive", strong: "#4f641c", soft: "#ecf1db" },
} as const satisfies Record<string, MemberColor>;

const RELATIONSHIP_COLORS: Record<string, MemberColor> = {
  self: MEMBER_COLORS.navy,
  spouse: MEMBER_COLORS.amber,
  child: MEMBER_COLORS.teal,
  parent: MEMBER_COLORS.plum,
};

// Rotation for members without a known relationship, in creation order.
const ROTATION: MemberColor[] = [MEMBER_COLORS.amber, MEMBER_COLORS.teal, MEMBER_COLORS.plum, MEMBER_COLORS.rose, MEMBER_COLORS.olive];

type MemberLike = { isPrimary?: boolean; relationship?: string | null };

/**
 * Color for one member. `otherIndex` is the member's position among the
 * non-primary members in creation order (0-based); it is ignored for the
 * account holder and for members with a known relationship.
 */
export function memberColor(member: MemberLike, otherIndex: number, override?: string | null): MemberColor {
  const preferred = override ? (MEMBER_COLORS as Record<string, MemberColor>)[override] : undefined;
  if (preferred) return preferred;
  if (member.isPrimary) return RELATIONSHIP_COLORS.self;
  const known = member.relationship ? RELATIONSHIP_COLORS[member.relationship.toLowerCase()] : undefined;
  if (known) return known;
  const slot = Math.max(0, Math.floor(otherIndex));
  return ROTATION[slot % ROTATION.length];
}

/** Colors for a whole family list (primary first, then creation order), keyed by list index. */
export function familyColors(members: MemberLike[]): MemberColor[] {
  let other = 0;
  return members.map((member) => memberColor(member, member.isPrimary ? 0 : other++));
}

/** Relationship label shown next to a name. Profiles store no relationship, so others are "Family member". */
export function relationshipLabel(member: MemberLike): string {
  if (member.isPrimary) return "You";
  const value = member.relationship?.trim();
  return value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : "Family member";
}

/**
 * One-line summary under each name in the switcher: "2 cases · 2 to-dos".
 * With no tracked cases it says so plainly; the to-do part appears only once
 * the count is known (null = still loading / unavailable).
 */
export function memberSummary(caseCount: number, todoCount: number | null): string {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const todos = todoCount === null ? "" : todoCount > 0 ? plural(todoCount, "to-do") : "no to-dos";
  if (caseCount === 0) return todoCount ? `No cases tracked · ${todos}` : "No cases tracked";
  return todos ? `${plural(caseCount, "case")} · ${todos}` : plural(caseCount, "case");
}
