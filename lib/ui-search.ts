type SearchCase = { receiptNumber: string; nickname: string; formType: string; category?: string; statusText: string };
export function normalizeReceipt(value: string) { return value.toUpperCase().replace(/[\s-]/g, ""); }
export function matchesCase(item: SearchCase, query: string, categoryLabel = "") {
  const q = query.trim().toLowerCase();
  return !q || (!!normalizeReceipt(q) && item.receiptNumber.toLowerCase().includes(normalizeReceipt(q).toLowerCase())) ||
    [item.nickname, item.formType, item.category, categoryLabel, item.statusText].some((value) => value?.toLowerCase().includes(q));
}
export function matchesDocument(item: { filename: string; kind: string }, query: string, typeLabel: string, linked?: SearchCase) {
  const q = query.trim().toLowerCase();
  return !q || [item.filename, item.kind, typeLabel, linked?.nickname].some((value) => value?.toLowerCase().includes(q)) ||
    (!!normalizeReceipt(q) && !!linked?.receiptNumber.toLowerCase().includes(normalizeReceipt(q).toLowerCase()));
}
