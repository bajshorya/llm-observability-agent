"use client";

/**
 * Re-runs the page's server queries every 30 seconds while the tab is visible,
 * so a page left open on a second monitor shows a new incident without a
 * reload. It reads, it never writes: router.refresh() only asks the server to
 * render the same read-only page again. Pausing is the user's: the toggle is
 * remembered per browser, and a hidden tab never polls.
 */

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const EVERY_MS = 30_000;
const KEY = "obs-auto-refresh-off";

export function AutoRefresh() {
  const router = useRouter();
  const [on, setOn] = useState(true);

  useEffect(() => {
    try {
      if (localStorage.getItem(KEY) === "1") setOn(false);
    } catch {}
  }, []);

  useEffect(() => {
    if (!on) return;
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = setInterval(tick, EVERY_MS);
    return () => clearInterval(id);
  }, [on, router]);

  function toggle() {
    const next = !on;
    setOn(next);
    try {
      localStorage.setItem(KEY, next ? "0" : "1");
    } catch {}
  }

  return (
    <button type="button" className="auto-refresh" onClick={toggle} aria-pressed={on}>
      {on ? "Updating every 30s · pause" : "Paused · resume"}
    </button>
  );
}
