/// <reference lib="webworker" />
/**
 * Runs "Fill remaining semesters" off the main thread. The HiGHS solver (WASM, ~1.4 MB gzipped)
 * and the program's fill pack load on the first message, which the planner sends on idle.
 */
import { type Course, type FillPack, fillRemaining, type Program, type Term } from "@plotted/engine";
import loadHighs from "highs";

export type FillRequest = {
  id: number;
  pack: string;
  job?: { program: Program; courses: Course[]; terms: Term[]; cap: number; firstChangeable: number };
};
export type FillResponse = { id: number; ms?: number } & (
  | { status: "ready" }
  | { status: "filled"; terms: Term[]; added: string[]; extra: Course[] }
  | { status: "infeasible" | "error"; reason: string }
);

let highs: ReturnType<typeof loadHighs> | null = null;
const packs = new Map<string, Promise<FillPack>>();

function ready(url: string) {
  highs ??= loadHighs();
  if (!packs.has(url))
    packs.set(
      url,
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`fill pack ${r.status}`);
        return r.json() as Promise<FillPack>;
      }),
    );
  return Promise.all([highs, packs.get(url)!]);
}

self.onmessage = async (e: MessageEvent<FillRequest>) => {
  const { id, pack: url, job } = e.data;
  const reply = (r: FillResponse) => self.postMessage(r);
  try {
    const [h, pack] = await ready(url);
    if (!job) return reply({ id, status: "ready" });
    const courses = new Map([...pack.courses, ...job.courses].map((c) => [c.code, c]));
    const t0 = performance.now();
    const res = fillRemaining(h, job.program, courses, job.terms, {
      cap: job.cap,
      firstChangeable: job.firstChangeable,
      offerings: pack.offerings,
      broad: pack.broad,
    });
    const ms = Math.round(performance.now() - t0);
    if (res.status === "infeasible") return reply({ id, ms, ...res });
    // Courses the planner doesn't know yet, so their titles and credits survive a reload.
    const known = new Set(job.courses.map((c) => c.code));
    const used = new Set(res.terms.flatMap((t) => t.items.flatMap((i) => (i.kind === "course" ? [i.code] : []))));
    const extra = [...used].filter((c) => !known.has(c) && courses.has(c)).map((c) => courses.get(c)!);
    reply({ id, ms, ...res, extra });
  } catch (err) {
    packs.delete(url);
    highs = null;
    reply({ id, status: "error", reason: err instanceof Error ? err.message : String(err) });
  }
};
