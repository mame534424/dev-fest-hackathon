"use client";
import { type RefObject, useEffect, useRef, useState } from "react";

// Touch helpers for the Mini App: horizontal swipes, and following the on-screen keyboard.

export interface SwipeHandlers {
  onLeft?: () => void;
  onRight?: () => void;
  /** Live horizontal distance while a horizontal swipe is in progress. */
  onDrag?: (dx: number) => void;
  /** The finger lifted (after onLeft/onRight, or without either). */
  onRelease?: () => void;
}

const DECIDE_PX = 10;
const DISTANCE_PX = 70;
const FLICK_PX = 30;
const FLICK_SPEED = 0.45; // px per ms

/** True when the touch starts somewhere that has its own horizontal gesture or text handling. */
function ownsGesture(target: EventTarget | null, root: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  // Only owners inside the swipe area count: the area itself may sit inside one (the drawer).
  const owner = target.closest("input, textarea, select, [data-no-swipe]");
  if (owner && root.contains(owner) && owner !== root) return true;
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

/**
 * Calls onLeft/onRight after a mostly horizontal swipe on `ref`. Vertical scrolling is left alone:
 * the direction is decided after the first 10px and a vertical move is ignored.
 */
export function useSwipe(ref: RefObject<HTMLElement | null>, handlers: SwipeHandlers, enabled = true): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let start: { x: number; y: number; t: number } | null = null;
    let axis: "x" | "y" | null = null;

    const onStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      start = e.touches.length === 1 && touch && !ownsGesture(e.target, el) ? { x: touch.clientX, y: touch.clientY, t: e.timeStamp } : null;
      axis = null;
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!start || !touch) return;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (!axis) {
        if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return;
        axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y";
      }
      if (axis === "x") latest.current.onDrag?.(dx);
    };
    const onEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0];
      if (start && touch && axis === "x") {
        const dx = touch.clientX - start.x;
        const speed = Math.abs(dx) / Math.max(1, e.timeStamp - start.t);
        const far = Math.abs(dx) > DISTANCE_PX || (Math.abs(dx) > FLICK_PX && speed > FLICK_SPEED);
        if (far && dx < 0) latest.current.onLeft?.();
        if (far && dx > 0) latest.current.onRight?.();
      }
      if (start && axis === "x") latest.current.onRelease?.();
      start = null;
      axis = null;
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [ref, enabled]);
}

const KEYBOARD_PX = 150;

/**
 * The height actually visible (above the on-screen keyboard) and whether the keyboard is open.
 * iOS keeps the page height and only shrinks the visual viewport; Android shrinks both. Either
 * way the app sizes itself to what is visible, so the composer and the last message stay on screen.
 */
export function useViewport(): { height: number | null; keyboardOpen: boolean } {
  const [state, setState] = useState<{ height: number | null; keyboardOpen: boolean }>({ height: null, keyboardOpen: false });

  useEffect(() => {
    const vv = window.visualViewport;
    let full = Math.max(window.innerHeight, vv?.height ?? 0);
    let width = window.innerWidth;
    const update = () => {
      const height = Math.round(vv?.height ?? window.innerHeight);
      if (window.innerWidth !== width) {
        // Rotated: start measuring again.
        width = window.innerWidth;
        full = height;
      }
      const typing = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
      if (!typing) full = Math.max(full, height);
      const keyboardOpen = typing && full - height > KEYBOARD_PX;
      setState((prev) => (prev.height === height && prev.keyboardOpen === keyboardOpen ? prev : { height, keyboardOpen }));
      // iOS scrolls the whole page up under the keyboard; keep the app pinned to the top.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    const onBlur = () => setTimeout(update, 50);
    document.addEventListener("focusout", onBlur);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", onBlur);
    };
  }, []);

  return state;
}
