// Official sources accessed 2026-12-12 (see case-nudge-2026-12-12/official-sources.md). Re-verify before deploy.
export const NUDGE_LINKS = {
  processingTimes: "https://egov.uscis.gov/processing-times/",
  inquiryTipSheet: "https://www.dhs.gov/sites/default/files/2024-11/24_0823_cisomb_case-inquiry-date-tip-sheet.pdf",
  contactCenter: "https://www.uscis.gov/contactcenter",
  expedite: "https://www.uscis.gov/forms/filing-guidance/how-to-make-an-expedite-request",
  premium: "https://www.uscis.gov/forms/all-forms/how-do-i-request-premium-processing",
  findRepresentative: "https://www.house.gov/representatives/find-your-representative",
  findSenators: "https://www.senate.gov/senators/senators-contact.htm",
  ombudsmanCaseAssistance: "https://www.dhs.gov/case-assistance",
  ombudsmanForm7001: "https://www.dhs.gov/topic/cis-ombudsman/7001",
  whiteHouseHelp: "https://www.whitehouse.gov/contact/help/",
  whiteHouseTerms: "https://www.whitehouse.gov/contact/terms/",
  foia: "https://first.uscis.gov/",
} as const;

export const NUDGE_COPY = {
  "T.button": "Waiting too long?",
  "N.title": "Waiting too long? Official ways to follow up",
  "N.cannotTell": "Immigrant OS doesn't know your USCIS office, your form category, or USCIS's current processing data, so it can't tell whether your case is outside USCIS processing times or which option fits your case. The steps below are general information from official pages. You decide what to do and you do it yourself.",
  "N.footer": "Immigrant OS is not affiliated with USCIS or any government agency. It doesn't send anything for you, and nothing here guarantees any result or timing. Official pages change, so check the linked page before you act. For advice about your own case, talk to a qualified immigration attorney or accredited representative.",
  "W.days": "{days} days since the Received Date you entered ({filedDateFormatted}).",
  "W.day1": "1 day since the Received Date you entered ({filedDateFormatted}).",
  "W.today": "The Received Date you entered is today ({filedDateFormatted}).",
  "W.future": "The Received Date you entered ({filedDateFormatted}) is in the future. Check the date on your receipt notice and edit the case.",
  "W.missing": "Add the Received Date from your receipt notice to see how many days it has been. You'll also need that date for the USCIS processing-times tool.",
  "W.missingForm": "No form number saved for this case. You'll need it, from your receipt notice, to use the USCIS processing-times tool.",
  "A.editDetails": "Edit case details",
  "S0.title": "Check your status and anything USCIS asked you for",
  "S0.body": "Look at your current status on USCIS. If USCIS asked you for something, such as a biometrics appointment or a response to a Request for Evidence, take care of that first.",
  "S0.link": "Check on USCIS",
  "S1.title": "Find your case inquiry date",
  "S1.body": "On the USCIS processing-times page, choose your form, form category, and the office handling your case. Then use **\"When can I ask about my case?\"** and enter the Received Date from your receipt notice. The **case inquiry date** it shows is when USCIS allows a processing-time inquiry about a pending case, and it can change. The processing time on that page is how long USCIS took to complete 80% of decided cases over the past six months. It does not tell you when USCIS will act on your case.",
  "S1.link1": "USCIS processing times",
  "S1.link2": "DHS tip sheet on case inquiry dates (PDF)",
  "S2.title": "Contact USCIS",
  "S2.body": "Once your case inquiry date has passed, you can contact USCIS through its online service request tool, a secure message from your USCIS online account, Emma, or the USCIS Contact Center. Have your receipt number ready. Keep your own note of the date you contacted USCIS and any reply. USCIS describes resolving service requests within 15 business days of creation as a goal, not a promise. USCIS generally gives case-specific live help only to the applicant, petitioner, attorney/accredited representative on record, or a minor's parent or guardian.",
  "S2.link": "USCIS Contact Center",
  "S3.title": "Urgent situations (expedite requests) and paid premium processing",
  "S3.body1": "USCIS considers expedite requests case by case, generally with documentation, and the decision is at USCIS's sole discretion. Situations USCIS lists include severe financial loss, urgent humanitarian reasons, certain nonprofit requests, U.S. government interests, and clear USCIS error. Waiting a long time is not on that list by itself. Needing a work permit with no other compelling factor is not a reason, and ordinary vacation travel generally isn't either. Ask only once.",
  "S3.body2": "Premium processing is a paid service that USCIS lists only for certain categories of Forms I-129, I-140, I-765, and I-539. When premium processing is available for a case, USCIS generally won't consider an expedite request, except for certain nonprofit requests. Check the current page for the eligible categories and the fee. For employer- or sponsor-filed petitions, the petitioner or their attorney—not the beneficiary—generally files Form I-907.",
  "S3.link1": "How to make an expedite request",
  "S3.link2": "How to request premium processing",
  "S4.title": "Ask your Representative or Senators for help",
  "S4.body": "After trying USCIS, you can ask the office of your U.S. Representative or one of your state's Senators for casework help. Each office has its own form and process. Because of the Privacy Act, offices need your written, signed permission before they can get information about your case. You sign that form yourself. A congressional office can contact USCIS for you, but it cannot overturn a decision or force USCIS to take a specific action.",
  "S4.link1": "Find your Representative",
  "S4.link2": "Find your Senators",
  "S5.title": "CIS Ombudsman (DHS)",
  "S5.body": "The CIS Ombudsman is an independent DHS office, separate from USCIS. If your only concern is that a case is taking long, it generally can't help before your USCIS case inquiry date. It generally asks that you first submitted a service request to USCIS in the past 90 days and USCIS didn't respond or resolve it within 60 days. Its pages list a few exceptions. Requests go through DHS Form 7001 online. Only USCIS can approve or deny a case or an expedite request. Contacting the Ombudsman does not extend USCIS deadlines or replace an appeal or motion.",
  "S5.link1": "Ombudsman case assistance",
  "S5.link2": "DHS Form 7001",
  "S.special": "If your case involves adoption, asylum, T or U nonimmigrant status, VAWA, humanitarian parole, or another protected category, the linked pages have special procedures. Follow those.",
  "O.summary": "Other things you may hear about",
  "O.wh.title": "Writing to the White House",
  "O.wh.body": "The White House website does have an official \"Help with a Federal Agency\" web form. It asks whether you've already contacted the agency and for your case number, and you choose whether to authorize sharing your information with the agency. Its pages don't say it changes USCIS priority, timing, or results, and it isn't one of the request options on USCIS's own pages. If you use it, use the web form. The White House says not to mail supporting documents.",
  "O.wh.link1": "White House: Help with a Federal Agency",
  "O.wh.link2": "Terms for that form",
  "O.foia.title": "FOIA requests",
  "O.foia.body": "A FOIA or Privacy Act request is for getting copies of records, not for following up on a pending case. USCIS points people to their USCIS account for case status.",
  "O.foia.link": "USCIS FIRST (FOIA requests)",
  "O.court.title": "Going to court (\"mandamus\")",
  "O.court.body": "A mandamus case is a federal lawsuit, not a USCIS customer-service step. Immigrant OS can't tell you whether it fits your situation. If you're considering it, talk to a qualified immigration attorney.",
  "O.court.link": "Find legal help",
  "F.button": "Copy case details",
  "F.hint": "Copies only the details you saved here, for pasting into an official form. Check them against your receipt notice.",
  "F.toastOk": "Case details copied",
  "F.toastFail": "Couldn't copy. Select and copy your receipt number from the card instead.",
  "F.template": "Receipt number: {receiptNumber}\nForm: {formType}\nReceived Date: {filedDateFormatted} ({filedDate})"
} as const;

export type WaitState =
  | { kind: "missing-date" }
  | { kind: "future-date" }
  | { kind: "today" }
  | { kind: "days"; days: number };

function calendarDate(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed.getTime();
}

/** Calendar days relative to the user's local today, without DST drift. */
export function waitState(filedDate: string | null | undefined, now: Date = new Date()): WaitState {
  const filed = calendarDate(filedDate);
  if (filed === null) return { kind: "missing-date" };
  const days = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - filed) / 86400000;
  if (days < 0) return { kind: "future-date" };
  return days === 0 ? { kind: "today" } : { kind: "days", days };
}

export function missingFields(item: { filedDate?: string | null; formType?: string }): { date: boolean; form: boolean } {
  return { date: calendarDate(item.filedDate) === null, form: !item.formType?.trim() };
}

export function caseFactsText(item: { receiptNumber: string; formType?: string; filedDate?: string | null }): string {
  const filedDate = calendarDate(item.filedDate) === null ? "" : item.filedDate!;
  const filedDateFormatted = !filedDate ? "" : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${filedDate}T12:00:00Z`));
  const values: Record<string, string> = { receiptNumber: item.receiptNumber.trim(), formType: item.formType?.trim() || "", filedDate, filedDateFormatted };
  return NUDGE_COPY["F.template"].split("\n").filter((line) => {
    const key = line.includes("{receiptNumber}") ? "receiptNumber" : line.includes("{formType}") ? "formType" : "filedDate";
    return values[key];
  }).map((line) => line.replace(/\{(\w+)\}/g, (_, key: string) => values[key])).join("\n");
}
