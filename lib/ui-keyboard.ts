// WKWebView versions differ on whether the native accessory strip is included
// in visualViewport.height. Reserve 44px for that strip plus a 12px breathing gap.
export const FORM_KEYBOARD_MARGIN = 56;

export function formFocusScrollDelta({ fieldTop, fieldBottom = fieldTop, error, actionsBottom, viewportTop, viewportHeight, coveredTop = viewportTop }: {
  fieldTop: number; fieldBottom?: number; error?: { top: number; bottom: number };
  actionsBottom: number; viewportTop: number; viewportHeight: number; coveredTop?: number;
}): number {
  const bottom = viewportTop + viewportHeight - FORM_KEYBOARD_MARGIN;
  const top = Math.max(viewportTop, coveredTop) + 12;
  if (error) {
    // Preserve field + error together where possible. For a taller form, the
    // error takes priority over both the field and the actions.
    let keepTop = Math.min(fieldTop, error.top);
    let keepBottom = Math.max(fieldBottom, error.bottom);
    if (keepBottom - keepTop > bottom - top) {
      keepTop = error.top;
      keepBottom = error.bottom;
    }
    if (keepBottom - keepTop > bottom - top) return keepTop - top;
    return Math.min(keepTop - top, Math.max(0, actionsBottom - bottom, keepBottom - bottom));
  }
  // A long expanded form cannot fit at once. Keep the focused field visible;
  // the user can scroll onward to its actions without an automatic scroll loop.
  return Math.max(0, Math.min(actionsBottom - bottom, fieldTop - top));
}
