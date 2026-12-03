"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Slot in the TopBar, right before "Keluar", that a page can fill with its own buttons. */
export const TOPBAR_ACTIONS_ID = "topbar-actions";

const noSubscribe = () => () => {};

/**
 * Renders a page's buttons next to "Keluar" (owner, 3 Dec 2026). The TopBar lives in the layout, so
 * the page portals into its slot; nothing renders on the server, the buttons appear once hydrated.
 */
export function TopBarActions({ children }: { children: ReactNode }) {
  const target = useSyncExternalStore(
    noSubscribe,
    () => document.getElementById(TOPBAR_ACTIONS_ID),
    () => null,
  );
  return target ? createPortal(children, target) : null;
}
