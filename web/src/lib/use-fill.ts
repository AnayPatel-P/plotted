"use client";
import type { Course, Program, Term } from "@plotted/engine";
import { useCallback, useEffect, useRef } from "react";
import type { FillRequest, FillResponse } from "./fill.worker";

type Job = NonNullable<FillRequest["job"]>;

/**
 * The fill solver in a Web Worker. It starts on idle after the page loads (never on the first-load
 * path) unless the browser asks to save data; a click before then starts it on demand.
 */
export function useFill(pack: string, enabled: boolean) {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: FillResponse) => void>());
  const next = useRef(0);

  const start = useCallback(() => {
    if (worker.current) return worker.current;
    const w = new Worker(new URL("./fill.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<FillResponse>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    w.onerror = () => {
      for (const done of waiting.current.values()) done({ id: -1, status: "error", reason: "The solver didn't load." });
      waiting.current.clear();
      worker.current = null;
    };
    worker.current = w;
    return w;
  }, []);

  const send = useCallback(
    (job?: Job) =>
      new Promise<FillResponse>((resolve) => {
        const id = next.current++;
        // A solve can't be interrupted inside the worker, so a stuck one ends the worker.
        const stop = job
          ? setTimeout(() => {
              waiting.current.delete(id);
              worker.current?.terminate();
              worker.current = null;
              resolve({ id, status: "infeasible", reason: "This took too long. Try raising the load or adding a semester." });
            }, 20_000)
          : undefined;
        waiting.current.set(id, (r) => {
          clearTimeout(stop);
          resolve(r);
        });
        start().postMessage({ id, pack, job } satisfies FillRequest);
      }),
    [pack, start],
  );

  useEffect(() => {
    if (!enabled) return;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData) return;
    const warm = () => void send();
    const handle = "requestIdleCallback" in window ? requestIdleCallback(warm, { timeout: 5000 }) : setTimeout(warm, 2000);
    return () => ("cancelIdleCallback" in window ? cancelIdleCallback(handle as number) : clearTimeout(handle));
  }, [enabled, send]);

  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );

  return useCallback(
    (program: Program, courses: Course[], terms: Term[], cap: number, firstChangeable: number) =>
      send({ program, courses, terms, cap, firstChangeable }),
    [send],
  );
}
