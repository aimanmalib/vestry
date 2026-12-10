// A small async loader: runs `load`, re-runs it every `everyMs` while the tab
// is visible, and on demand. Keeps the last good value during a reload.

import { useCallback, useEffect, useRef, useState } from "react";

export type Load<T> =
  | { state: "idle" }
  | { state: "loading"; last?: T }
  | { state: "ready"; value: T; at: number }
  | { state: "error"; error: string; last?: T };

export function useLoad<T>(load: (() => Promise<T>) | null, everyMs: number, deps: unknown[]) {
  const [s, setS] = useState<Load<T>>(load ? { state: "loading" } : { state: "idle" });
  const seq = useRef(0);

  const run = useCallback(async () => {
    if (!load) return setS({ state: "idle" });
    const id = ++seq.current;
    setS((prev) => ({ state: "loading", last: prev.state === "ready" ? prev.value : undefined }));
    try {
      const value = await load();
      if (id === seq.current) setS({ state: "ready", value, at: Date.now() });
    } catch (e) {
      if (id === seq.current)
        setS((prev) => ({
          state: "error",
          error: e instanceof Error ? e.message : String(e),
          last: prev.state === "loading" ? prev.last : undefined,
        }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    void run();
    if (!load || everyMs <= 0) return;
    const timer = setInterval(() => {
      if (!document.hidden) void run();
    }, everyMs);
    return () => clearInterval(timer);
  }, [run, everyMs, load === null]);

  return [s, run] as const;
}

/** The value to show: the current one, or the last good one while reloading. */
export function shown<T>(s: Load<T>): T | undefined {
  if (s.state === "ready") return s.value;
  if (s.state === "loading" || s.state === "error") return s.last;
  return undefined;
}
