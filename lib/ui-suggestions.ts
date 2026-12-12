type SuggestionItem = { id: string; completed?: boolean };
type SuggestionMessage = { role: "user" | "assistant"; text: string; pending?: boolean; errorQuestion?: string; suggestions?: string[] };

// These questions are supported even when the current profile has no dates.
const FALLBACKS = ["What should I do next?", "What information is missing?", "What dates have I saved?"];

export function initialSuggestions(items: SuggestionItem[]) {
  const open = items.filter((item) => !item.completed);
  const dated = [
    open.some((item) => item.id.startsWith("universal-passport-expiry:")) ? "When does my passport expire?" : "",
    open.some((item) => item.id.includes("i94")) ? "When does my I-94 admission end?" : "",
    open.some((item) => item.id.startsWith("lpr-card-expiry:")) ? "When does my Green Card expire?" : "",
    open.some((item) => item.id.startsWith("f1-program-end:")) ? "When does my I-20 program end?" : "",
    open.some((item) => item.id.startsWith("ead-expiry:")) ? "When does my work permit expire?" : "",
  ];
  return [...new Set([...dated.filter(Boolean), ...FALLBACKS])].slice(0, 3);
}

export function remainingSuggestions(initial: string[], messages: SuggestionMessage[]) {
  const answers = messages.filter((message) => message.role === "assistant" && !message.pending && !message.errorQuestion);
  if (!answers.length) return [];
  const asked = new Set(messages.filter((message) => message.role === "user").map((message) => message.text.trim().toLowerCase()));
  const latest = answers[answers.length - 1];
  return [...new Set([...(latest.suggestions ?? []), ...initial].map((question) => question.trim()).filter(Boolean))]
    .filter((question) => !asked.has(question.toLowerCase())).slice(0, 3);
}
