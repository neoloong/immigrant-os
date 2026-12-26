import type { ImmigrationProfile } from "./profile";
import { GREEN_CARD_EXPIRATION_DATE_LABEL, GREEN_CARD_SINCE_DATE_LABEL } from "./status-labels";

export function starterDateHint(profile: Pick<ImmigrationProfile, "lifecycleStage" | "statusSubtype">): string {
  const label = {
    F1: profile.statusSubtype === "OPT" || profile.statusSubtype === "STEM_OPT" ? "the work permit (EAD) expiration date" : "the I-20 program end date",
    H1B: "the I-94 admit-until date",
    VISITOR: "the I-94 admit-until date",
    GREEN_CARD: "the priority date",
    LPR: `the ${GREEN_CARD_EXPIRATION_DATE_LABEL}`,
    CITIZENSHIP: `the ${GREEN_CARD_SINCE_DATE_LABEL}`,
  }[profile.lifecycleStage];
  return `Start with ${label} — just this one is enough to start. All dates are optional; you can skip them and add details later.`;
}
