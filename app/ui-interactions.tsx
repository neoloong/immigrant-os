"use client";

import Icon from "./icon";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

// One bookmarkable Settings anchor, not tab routing or a new back-stack entry.
export function setConnectAnchor(active: boolean) {
  const url = new URL(window.location.href);
  if (active) url.hash = "connect";
  else if (url.hash === "#connect") url.hash = "";
  else return;
  window.history.replaceState(window.history.state, "", url);
}

export function scrollToConnect() {
  document.getElementById("connect")?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
}

export function focusCase(id: string) {
  const card = document.getElementById(`case-${id}`);
  if (!card) return;
  card.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  card.focus({ preventScroll: true });
  card.classList.remove("case-highlight");
  void card.offsetWidth;
  card.classList.add("case-highlight");
  window.setTimeout(() => card.classList.remove("case-highlight"), 2000);
}

export function useKeyboard() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const active = document.activeElement;
      const editing = active instanceof HTMLElement && active.matches('input:not([type="radio"]):not([type="checkbox"]):not([type="file"]),textarea,select');
      document.documentElement.classList.toggle("kb-open", !!editing && window.matchMedia("(max-width: 860px)").matches);
    };
    const focus = () => { clearTimeout(timer); update(); };
    const blur = () => { timer = setTimeout(update, 100); };
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.documentElement.classList.remove("kb-open");
    };
  }, []);
}

// Native dialog supplies focus containment, Escape, background inertness and focus restoration.
export function ActionSheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    node?.showModal();
    return () => { node?.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="switcher-panel action-sheet" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) { const r = event.currentTarget.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) onClose(); } }}>
    <h2 id={id}>{title}</h2>{children}<button type="button" className="secondary" onClick={onClose}>Cancel</button>
  </dialog>;
}

export function SearchField({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return <div className="search-field"><Icon name="search" /><input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={label} aria-label={label} enterKeyHint="search" autoComplete="off" />{value && <button type="button" className="icon-action" aria-label="Clear search" onClick={() => onChange("")}>×</button>}</div>;
}
