"use client";

import { useEffect, useRef, useState } from "react";
import { formatRoute, parseRoute, type NavigateOptions, type View } from "../lib/ui-routes";
import { scrollBehavior, scrollToConnect } from "./ui-interactions";

export function useViewRouter(ready: boolean, profileId: string | undefined) {
  const [view, setView] = useState<View>(() => typeof window === "undefined" ? "home" : parseRoute(window.location.hash).view);
  const [navigation, setNavigation] = useState<NavigateOptions>(() => typeof window !== "undefined" && parseRoute(window.location.hash).connect ? { connect: true } : {});
  const [familyReturn, setFamilyReturn] = useState<View>("home");
  const current = useRef({ view, profileId });
  const positions = useRef(new Map<string, number>());
  const started = useRef(false);
  const retapping = useRef(false);
  const localNav = useRef(false);
  const lastHash = useRef("");
  useEffect(() => { current.current = { view, profileId }; }, [view, profileId]);

  const remember = () => {
    const value = current.current;
    positions.current.set(`${value.profileId}:${value.view}`, window.scrollY);
  };

  useEffect(() => {
    if (!ready) return; // Auth, onboarding and fatal screens never rewrite the URL.
    localNav.current = false;
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    const read = () => {
      if (started.current && lastHash.current === window.location.hash) return; // popstate + hashchange pair
      if (started.current && window.location.hash === "#main-content") {
        window.history.replaceState(window.history.state, "", lastHash.current);
        document.getElementById("main-content")?.focus();
        return;
      }
      if (started.current) remember();
      retapping.current = false;
      const route = parseRoute(window.location.hash);
      const hash = formatRoute(route.view, route.connect);
      // Also normalize a cold start without adding a history entry.
      window.history.replaceState(window.history.state, "", hash);
      lastHash.current = hash;
      if (route.view === "family" && current.current.view !== "family" && current.current.view !== "member") setFamilyReturn(current.current.view);
      setView(route.view);
      setNavigation(route.connect ? { connect: true } : {}); // Never replay focus/add options.
      started.current = true;
    };
    read();
    window.addEventListener("popstate", read);
    window.addEventListener("hashchange", read);
    return () => {
      window.removeEventListener("popstate", read);
      window.removeEventListener("hashchange", read);
      window.history.scrollRestoration = previousRestoration;
    };
  }, [ready]);

  useEffect(() => {
    // Retap already started its own scroll; still clean up any pending restore.
    if (retapping.current) { retapping.current = false; return; }
    if (!ready) {
      if (profileId || !localNav.current) return;
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => {
          localNav.current = false;
          if (navigation.connect) scrollToConnect();
          else window.scrollTo({ top: 0, behavior: "instant" });
        });
      });
      return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }
    if (!started.current) return;
    // Run after the destination has rendered; cancel obsolete restores on quick navigation.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (navigation.focusCaseId) return; // CasesView handles search + focus.
        if (navigation.connect) scrollToConnect();
        else window.scrollTo({ top: navigation.addCase ? 0 : positions.current.get(`${profileId}:${view}`) ?? 0, behavior: "instant" });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [ready, profileId, view, navigation]);

  const go = (next: View, options: NavigateOptions = {}) => {
    if (!ready) {
      // Allow minimal home <-> settings (and connect scroll) during no-profile onboarding without touching history.
      if (profileId || (next !== "home" && next !== "settings")) return;
      retapping.current = false;
      localNav.current = true;
      current.current = { view: next, profileId };
      setNavigation(next === "settings" && options.connect ? { connect: true } : {});
      setView(next);
      return;
    }
    const hash = formatRoute(next, !!options.connect);
    const sameView = next === current.current.view;
    if (sameView && !options.focusCaseId && !options.addCase && !options.connect) {
      // Retapping Settings leaves its connect anchor without a duplicate view entry.
      window.history.replaceState(window.history.state, "", hash);
      lastHash.current = hash;
      retapping.current = true;
      setNavigation({});
      positions.current.set(`${profileId}:${next}`, 0);
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      return;
    }
    retapping.current = false;
    remember();
    if (next === "family" && view !== "family" && view !== "member") setFamilyReturn(view);
    // Member details are deliberately unrouted: history and URLs contain no person IDs.
    if (window.location.hash !== hash) window.history.pushState(window.history.state, "", hash);
    lastHash.current = hash;
    current.current = { view: next, profileId };
    setNavigation(options);
    setView(next);
  };

  return { view, navigation, familyReturn, go };
}
