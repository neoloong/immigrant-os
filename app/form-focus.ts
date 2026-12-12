import { formFocusScrollDelta } from "../lib/ui-keyboard";

// Opt-in forms only: search results and the Assistant's --kb composer have
// separate scrolling semantics. No global scroll/resize correction loop.
export function watchFormFocus() {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  let pending: HTMLElement | null = null;
  let timer: number | undefined;
  let started = 0;
  let tap: { field: HTMLElement; id: number; x: number; y: number } | null = null;
  const cancel = () => { window.clearTimeout(timer); pending = null; };
  const interrupt = () => { cancel(); tap = null; };
  const reveal = () => {
    const field = pending;
    cancel();
    if (!field?.isConnected || document.activeElement !== field || viewport.scale !== 1) return;
    const form = field.closest("form[data-keyboard-actions]");
    if (!form) return;
    const error = form.querySelector<HTMLElement>('.form-error');
    const errorRect = error?.getClientRects().length ? error.getBoundingClientRect() : undefined;
    // Native validation without a measurable inline error owns its own reveal.
    if (field.matches('[aria-invalid="true"]') && !errorRect) return;
    const actions = Array.from(form.querySelectorAll<HTMLElement>("[data-form-action]")).filter((node) => node.getClientRects().length);
    if (!actions.length) return;
    const header = window.matchMedia("(max-width: 860px)").matches ? document.querySelector(".app-sidebar") : null;
    const viewing = document.querySelector(".viewing-bar");
    const delta = formFocusScrollDelta({
      fieldTop: field.getBoundingClientRect().top,
      fieldBottom: field.getBoundingClientRect().bottom,
      error: errorRect,
      actionsBottom: Math.max(...actions.map((node) => node.getBoundingClientRect().bottom)),
      viewportTop: viewport.offsetTop, viewportHeight: viewport.height,
      coveredTop: Math.max(header?.getBoundingClientRect().bottom ?? 0, viewing?.getBoundingClientRect().bottom ?? 0),
    });
    if (delta !== 0) window.scrollBy({ top: delta, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  const settle = () => {
    if (!pending) return;
    window.clearTimeout(timer);
    const elapsed = Date.now() - started;
    // Wait at least 450ms after focus/tap and 120ms after the last resize, bounded
    // to one second. Once revealed (or canceled), later resizes do nothing.
    timer = window.setTimeout(reveal, Math.max(0, Math.min(1000 - elapsed, Math.max(450 - elapsed, 120))));
  };
  const eligible = (field: EventTarget | null): field is HTMLElement =>
    field instanceof HTMLElement && field.matches('input:not([type="radio"]):not([type="checkbox"]):not([type="file"]):not([type="button"]):not([type="submit"]),textarea,select') && !!field.closest("form[data-keyboard-actions]");
  const focus = () => {
    cancel();
    const field = document.activeElement;
    if (!window.matchMedia("(pointer: coarse)").matches || !window.matchMedia("(max-width: 860px), (max-height: 500px)").matches) return;
    if (!eligible(field)) return;
    pending = field;
    started = Date.now();
    settle();
  };
  const pointerDown = (event: PointerEvent) => {
    interrupt();
    if (event.isPrimary === false || event.button !== 0 || !eligible(event.target)) return;
    tap = { field: event.target, id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const pointerMove = (event: PointerEvent) => {
    if (tap && (event.pointerId !== tap.id || Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 8)) interrupt();
  };
  const pointerUp = (event: PointerEvent) => {
    pointerMove(event);
    const candidate = tap;
    tap = null;
    if (!candidate || event.pointerId !== candidate.id || event.target !== candidate.field || document.activeElement !== candidate.field || Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) > 8) return;
    // Do not intercept native selection/Paste/AutoFill. A stationary tap arms
    // one delayed measurement, and scrolling happens only if content is covered.
    focus();
  };
  const validation = (event: Event) => {
    if (event.target === document.activeElement) focus();
  };
  document.addEventListener("focusin", focus);
  document.addEventListener("focusout", interrupt);
  document.addEventListener("submit", interrupt, true);
  document.addEventListener("formfocusreveal", validation);
  document.addEventListener("pointerdown", pointerDown, { passive: true });
  document.addEventListener("pointermove", pointerMove, { passive: true });
  document.addEventListener("pointerup", pointerUp, { passive: true });
  // User intent wins, including gestures begun while the keyboard animates.
  for (const event of ["touchmove", "wheel", "pointercancel"]) document.addEventListener(event, interrupt, { passive: true });
  viewport.addEventListener("resize", settle);
  return () => {
    interrupt();
    document.removeEventListener("focusin", focus);
    document.removeEventListener("focusout", interrupt);
    document.removeEventListener("submit", interrupt, true);
    document.removeEventListener("formfocusreveal", validation);
    document.removeEventListener("pointerdown", pointerDown);
    document.removeEventListener("pointermove", pointerMove);
    document.removeEventListener("pointerup", pointerUp);
    for (const event of ["touchmove", "wheel", "pointercancel"]) document.removeEventListener(event, interrupt);
    viewport.removeEventListener("resize", settle);
  };
}
