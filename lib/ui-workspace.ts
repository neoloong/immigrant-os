export type Collection = "documents" | "cases" | "familyCases";
export type CollectionIssue = { section: Collection; stale: boolean };

// A failed request is never evidence of an empty collection. Old values may only
// be reused for the same person (or across people for scope=all family cases),
// and remain explicitly marked as stale.
export function resolveCollection<T>(section: Collection, result: PromiseSettledResult<T[]>, previous?: T[]): { data: T[]; issue?: CollectionIssue } {
  if (result.status === "fulfilled") return { data: result.value };
  return { data: previous ?? [], issue: { section, stale: previous !== undefined } };
}

export function unavailableView(view: string, issues: CollectionIssue[]): boolean {
  const dependencies: Record<string, Collection[]> = {
    home: ["documents", "cases"], plan: ["documents", "cases", "familyCases"],
    cases: ["cases", "documents"], documents: ["documents", "cases"],
  };
  return issues.some((issue) => !issue.stale && dependencies[view]?.includes(issue.section));
}
