import type { ImmigrationProfile } from "./profile";

export function starterDateHint(profile: Pick<ImmigrationProfile, "lifecycleStage" | "statusSubtype">): string {
  const label = {
    F1: profile.statusSubtype === "OPT" || profile.statusSubtype === "STEM_OPT" ? "the work permit (EAD) expiration date" : "the I-20 program end date",
    H1B: "the I-94 admit-until date",
    VISITOR: "the I-94 admit-until date",
    GREEN_CARD: "the priority date",
    LPR: "the Green Card expiration date",
    CITIZENSHIP: "the Resident Since date on the Green Card",
  }[profile.lifecycleStage];
  return `Start with ${label} — just this one is enough to start. All dates are optional; you can skip them and add details later.`;
}
