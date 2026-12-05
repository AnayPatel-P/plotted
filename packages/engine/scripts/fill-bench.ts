/** Times fillRemaining on every major (from empty and as a sophomore) and prints semester loads: npx tsx scripts/fill-bench.ts */
import loadHighs from "highs";
import path from "node:path";
import { DATA_DIR, loadOfferings, loadProgram } from "./load";
import { evaluate } from "../src/evaluate";
import { fillRemaining } from "../src/fill";
const highs = await loadHighs();
const MAJORS = [["ut-austin", "2026-28", "ut-cs-bs"], ["ut-austin", "2026-28", "ut-math-bs"], ["tamu", "2026-27", "tamu-daen-bs"]] as const;
for (const [s, y, id] of MAJORS) {
  const { program, courses } = loadProgram(s, y, id);
  const offerings = loadOfferings({ school: s, year: y, dir: path.join(DATA_DIR, s, y) });
  for (const fix of [0, 2]) {
    let k = 0;
    const terms = program.suggestedPlan.map((t, i) => ({ ...t, items: i < fix ? t.items.filter((x) => x.kind === "course").map((x) => ({ ...x, id: `p${k++}` })) : [] }));
    const t0 = performance.now();
    const r = fillRemaining(highs, program, courses, terms, { offerings });
    const ms = performance.now() - t0;
    if (r.status !== "filled") { console.log(id, fix, r.reason); continue; }
    const ev = evaluate(program, courses, r.terms);
    console.log(id.padEnd(13), `fix=${fix}`, `${ms.toFixed(0)} ms`.padStart(7), r.terms.map((t) => ev.termCredits[t.id]).join("/"));
  }
}
