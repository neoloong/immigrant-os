export const ROUTE_VIEWS = ["home", "plan", "documents", "cases", "assistant", "settings", "family", "extension"] as const;
export type RouteView = typeof ROUTE_VIEWS[number];
export type View = RouteView | "member";
export type Route = { view: RouteView; connect: boolean };
export type NavigateOptions = { focusCaseId?: string; addCase?: boolean; connect?: boolean };

// Exact allowlist: never decode a person, receipt, query or other payload from a hash.
export function parseRoute(hash: string): Route {
  if (hash === "#connect" || hash === "#/settings/connect") return { view: "settings", connect: true };
  const view = ROUTE_VIEWS.find((item) => hash === `#/${item}`) ?? "home";
  return { view, connect: false };
}

export function formatRoute(view: View, connect = false): string {
  if (view === "settings" && connect) return "#connect";
  return `#/${view === "member" ? "family" : view}`;
}
