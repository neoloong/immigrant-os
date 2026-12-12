export type HistoryState<T> = { state: "idle" | "loading" | "error" | "loaded"; events: T[] };

// A failed request must never be represented as a successfully loaded empty history.
export async function requestHistory<T>(fetchEvents: () => Promise<{ events: T[] }>): Promise<HistoryState<T>> {
  try {
    const { events } = await fetchEvents();
    return { state: "loaded", events };
  } catch {
    return { state: "error", events: [] };
  }
}
