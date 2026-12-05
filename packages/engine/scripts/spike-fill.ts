/**
 * Phase 13.0 spike: fill a plan with a MILP (HiGHS via WASM) and check it with evaluate().
 *   npx tsx scripts/spike-fill.ts [school year programId] [loadCap] [terms]
 * Throwaway: answers "is it feasible, correct and fast enough?" before 13.1.
 * Debug env: FIX=n pins the catalog's first n semesters; GAP, ONLY=<area>, NOPRE, NOOFF, NOEXCL,
 * PREMAX=<course index>, DUMP=<file.lp>, VERBOSE. Results: DECISIONS.md D61.
 */
import loadHighs from "highs";
import path from "node:path";
import { courseMatches, evaluate, slotMatches } from "../src/evaluate";
import { checkPrereqs, equivalents } from "../src/prereq";
import type { Course, CourseFilter, Prereq, Rule, Term } from "../src/schema";
import { DATA_DIR, loadOfferings, loadProgram } from "./load";

const [school = "ut-austin", year = "2026-28", id = "ut-cs-bs", capArg = "17", termsArg = "10"] = process.argv.slice(2);
const CAP = Number(capArg);
const T = Number(termsArg);
const NARROW = 40; // credit rules matching more courses than this get placeholders instead
const season = (t: number) => (t % 2 === 0 ? "fall" : "spring");

const t0 = performance.now();
const { program, courses } = loadProgram(school, year, id);
const offerings = loadOfferings({ school, year, dir: path.join(DATA_DIR, school, year) });
const all = [...courses.values()];

/* ---------- rules ---------- */
type Flat = { rule: Rule; area: string; exclusive: boolean };
const flat: Flat[] = [];
const walk = (r: Rule, area: string, exclusive: boolean) => {
  flat.push({ rule: r, area, exclusive });
  if (r.type === "allOf" || r.type === "nOf") r.rules.forEach((c) => walk(c, area, exclusive));
};
for (const a of program.areas) walk(a.rule, a.id, a.exclusive);

/* ---------- candidate courses ---------- */
const cand = new Set<string>();
const broad = new Set<string>(); // credit rules that also get placeholders
for (const { rule } of flat) {
  if (rule.type === "course") [rule.code, ...(rule.alternatives ?? [])].forEach((c) => courses.has(c) && cand.add(c));
  if (rule.type === "credits") {
    const m = all.filter((c) => courseMatches(c, rule.filter));
    if (m.length <= NARROW) m.forEach((c) => cand.add(c.code));
    else broad.add(rule.id);
  }
}
const suggested = new Set(program.suggestedPlan.flatMap((t) => t.items.flatMap((i) => (i.kind === "course" ? [i.code] : []))));
suggested.forEach((c) => courses.has(c) && cand.add(c));
// prerequisite closure
const leaves = (p: Prereq): string[] => ("course" in p ? [p.course] : "all" in p ? p.all.flatMap(leaves) : "any" in p ? p.any.flatMap(leaves) : []);
for (let changed = true; changed; ) {
  changed = false;
  for (const c of [...cand]) {
    const p = courses.get(c)?.prereq;
    if (!p) continue;
    for (const q of leaves(p)) {
      const real = equivalents(q, courses).find((e) => courses.has(e));
      if (real && !cand.has(real)) (cand.add(real), (changed = true));
    }
  }
}
const C = [...cand].sort();
const ci = new Map(C.map((c, i) => [c, i]));

/* ---------- model ---------- */
const lines: string[] = [];
const bins: string[] = [];
const gens: string[] = [];
const bounds: string[] = [];
let rowN = 0;
const row = (expr: string) => lines.push(` r${rowN++}: ${expr.replace(/(.{1,200}?)( [+-] )/g, "$1\n  $2")}`);
const x = (c: number, t: number) => `x_${c}_${t}`;
const take = (c: number) => Array.from({ length: T }, (_, t) => x(c, t)).join(" + ");
const minusTake = (c: number) => Array.from({ length: T }, (_, t) => `- ${x(c, t)}`).join(" ");
const cred = (c: string) => courses.get(c)!.credits;

for (let c = 0; c < C.length; c++) {
  for (let t = 0; t < T; t++) bins.push(x(c, t));
  row(`${take(c)} <= 1`);
  const o = offerings?.courses[C[c]!];
  if (!process.env.NOOFF && o && (o.pattern === "fall" || o.pattern === "spring") && o.confidence !== "low") {
    for (let t = 0; t < T; t++) if (season(t) !== o.pattern) bounds.push(`${x(c, t)} = 0`);
  }
}

// FIX=n: the first n catalog semesters are already placed (a sophomore), so pin those courses
const FIX = Number(process.env.FIX ?? 0);
program.suggestedPlan.filter((t) => t.kind !== "credit").slice(0, FIX).forEach((term, t) => {
  for (const i of term.items) if (i.kind === "course" && ci.has(i.code)) bounds.push(`${x(ci.get(i.code)!, t)} = 1`);
});

// prerequisites: active[node] chains; a course leaf must be taken strictly earlier (same term if concurrent)
let pn = 0;
const prereq = (c: number, p: Prereq, active: string) => {
  if ("text" in p) return;
  if ("course" in p) {
    const eq = equivalents(p.course, courses).filter((e) => ci.has(e)).map((e) => ci.get(e)!);
    if (!eq.length) {
      bounds.push(`${active} = 0`); // not in the scraped catalog: this branch can't be the one that counts
      return;
    }
    for (let t = 0; t < T; t++) {
      const upto = p.concurrent ? t + 1 : t;
      const done = eq.flatMap((q) => Array.from({ length: upto }, (_, s) => x(q, s)));
      row(`${x(c, t)} + ${active}${done.length ? " - " + done.join(" - ") : ""} <= 1`);
    }
    return;
  }
  const kids = "all" in p ? p.all : p.any;
  const ids = kids.map(() => `p_${pn++}`);
  ids.forEach((v) => bins.push(v));
  if ("all" in p) ids.forEach((v) => row(`${v} - ${active} >= 0`));
  else row(`${ids.join(" + ")} - ${active} >= 0`);
  kids.forEach((k, i) => prereq(c, k, ids[i]!));
};
C.forEach((code, c) => {
  const p = courses.get(code)!.prereq;
  if (!p || process.env.NOPRE || c >= Number(process.env.PREMAX ?? 1e9)) return;
  const a = `p_${pn++}`;
  bins.push(a);
  row(`${a} ${minusTake(c)} >= 0`);
  prereq(c, p, a);
});

// requirements
const sat = (r: Rule) => `s_${r.id.replace(/[^A-Za-z0-9]/g, "_")}`;
const y = (c: number, r: Rule) => `y_${c}_${sat(r).slice(2)}`;
const g = (r: Rule, t: number) => `g_${sat(r).slice(2)}_${t}`;
const yBy = new Map<number, { v: string; area: string; exclusive: boolean }[]>();
const slotTerms = new Map<string, string[]>(); // rule id -> slot vars (3-hour units)
for (const { rule } of flat) if (rule.type === "credits" && broad.has(rule.id)) {
  const vs = Array.from({ length: T }, (_, t) => g(rule, t));
  vs.forEach((v) => (gens.push(v), bounds.push(`0 <= ${v} <= 6`)));
  slotTerms.set(rule.id, vs);
}
for (const a of program.areas) if (!process.env.ONLY || process.env.ONLY === a.id) row(`${sat(a.rule)} = 1`);
for (const { rule, area, exclusive } of flat) {
  bins.push(sat(rule));
  const addY = (code: string) => {
    const c = ci.get(code)!;
    const v = y(c, rule);
    bins.push(v);
    row(`${v} ${minusTake(c)} <= 0`);
    (yBy.get(c) ?? yBy.set(c, []).get(c)!).push({ v, area, exclusive });
    return { v, c };
  };
  if (rule.type === "allOf") rule.rules.forEach((k) => row(`${sat(k)} - ${sat(rule)} >= 0`));
  if (rule.type === "nOf") row(`${rule.rules.map(sat).join(" + ")} - ${rule.n} ${sat(rule)} >= 0`);
  if (rule.type === "course") {
    const codes = [rule.code, ...(rule.alternatives ?? [])].filter((c) => ci.has(c));
    const vs = codes.map((c) => addY(c).v);
    row(`${vs.length ? vs.join(" + ") + " - " : ""}${sat(rule)} >= 0`);
  }
  if (rule.type === "credits") {
    const terms = C.filter((code) => courseMatches(courses.get(code)!, rule.filter)).map((code) => {
      const { v } = addY(code);
      return `${cred(code)} ${v}`;
    });
    // placeholders: this rule's own, plus other rules' placeholders whose filter fits (non-exclusive areas only)
    for (const [rid, vs] of slotTerms) {
      const other = flat.find((f) => f.rule.id === rid)!;
      const fits = rid === rule.id || (!exclusive && other.area !== area && slotMatches((other.rule as { filter: CourseFilter }).filter, rule.filter));
      if (fits) vs.forEach((v) => terms.push(`3 ${v}`));
    }
    row(`${terms.length ? terms.join(" + ") + " - " : ""}${rule.hours} ${sat(rule)} >= 0`);
  }
}
// a course counts once across exclusive areas, and once within each other area
for (const [c, list] of yBy) {
  const groups = new Map<string, string[]>();
  for (const { v, area, exclusive } of list) {
    const k = exclusive ? "__exclusive" : area;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(v);
  }
  for (const vs of groups.values()) if (!process.env.NOEXCL && vs.length > 1) row(`${vs.join(" + ")} ${minusTake(c)} <= 0`);
}

// load + used terms
const u = (t: number) => `u_${t}`;
for (let t = 0; t < T; t++) {
  bins.push(u(t));
  const hours = C.map((code, c) => `${cred(code)} ${x(c, t)}`);
  for (const vs of slotTerms.values()) hours.push(`3 ${vs[t]}`);
  row(`${hours.join(" + ")} - ${CAP} ${u(t)} <= 0`);
  if (t + 1 < T) row(`${u(t)} - ${u(t + 1)} >= 0`);
}

const obj = [
  ...Array.from({ length: T }, (_, t) => `1000 ${u(t)}`),
  ...C.flatMap((code, c) => Array.from({ length: T }, (_, t) => `${cred(code) + 0.3 - (suggested.has(code) ? 0.5 : 0)} ${x(c, t)}`)),
  ...[...slotTerms.values()].flat().map((v) => `3 ${v}`),
];
const wrap = (xs: string[]) => xs.join(" + ").replace(/(.{1,200})( \+ |$)/g, "$1$2\n  ");
const lp = [
  "Minimize",
  ` obj: ${wrap(obj)}`,
  "Subject To",
  ...lines,
  "Bounds",
  ...bounds.map((b) => ` ${b}`),
  "Generals",
  ` ${gens.join("\n ")}`,
  "Binaries",
  ` ${[...new Set(bins)].join("\n ")}`,
  "End",
].join("\n");

if (process.env.DUMP) (await import("node:fs")).writeFileSync(process.env.DUMP, lp);
const tBuild = performance.now();
const highs = await loadHighs();
const tLoad = performance.now();
const res = highs.solve(lp, { output_flag: !!process.env.VERBOSE, time_limit: 30, mip_rel_gap: Number(process.env.GAP ?? 1e-4) });
const tSolve = performance.now();

console.log(`${program.name} (${school}): ${C.length} candidate courses, ${broad.size} placeholder rules, ${rowN} rows, ${new Set(bins).size + gens.length} vars`);
console.log(`build ${(tBuild - t0).toFixed(0)} ms · wasm load ${(tLoad - tBuild).toFixed(0)} ms · solve ${(tSolve - tLoad).toFixed(0)} ms · status ${res.Status}`);
if (res.Status !== "Optimal") process.exit(1);

/* ---------- decode + referee ---------- */
const val = (v: string) => (res.Columns[v] as { Primal: number } | undefined)?.Primal ?? 0;
const terms: Term[] = [];
for (let t = 0; t < T && val(u(t)) > 0.5; t++) {
  const items: Term["items"] = [];
  C.forEach((code, c) => val(x(c, t)) > 0.5 && items.push({ kind: "course", id: `t${t}-${c}`, code }));
  for (const [rid, vs] of slotTerms) {
    const rule = flat.find((f) => f.rule.id === rid)!.rule as Extract<Rule, { type: "credits" }>;
    for (let k = 0; k < Math.round(val(vs[t]!)); k++)
      items.push({ kind: "slot", id: `t${t}-${rid}-${k}`, label: rule.label, credits: 3, filter: rule.filter, for: rule.id });
  }
  terms.push({ id: `t${t}`, label: `${season(t)} ${Math.floor(t / 2) + 1}`, items });
}
const ev = evaluate(program, courses as Map<string, Course>, terms);
const statuses = ev.areas.map((a) => `${a.id}=${a.result.status}`);
const issues = checkPrereqs(terms, courses).issues;
const sem = (code: string) => terms.findIndex((t) => t.items.some((i) => i.kind === "course" && i.code === code));
const offIssues = terms.flatMap((t, ti) =>
  t.items.flatMap((i) => {
    if (i.kind !== "course") return [];
    const o = offerings?.courses[i.code];
    return o && (o.pattern === "fall" || o.pattern === "spring") && o.confidence !== "low" && o.pattern !== season(ti) ? [i.code] : [];
  }),
);
console.log(`semesters ${terms.length} (catalog plan ${program.suggestedPlan.filter((t) => t.kind !== "credit").length}) · hours ${ev.totalCredits} · loads ${terms.map((t) => ev.termCredits[t.id]).join("/")}`);
console.log(`evaluate: ${statuses.join(" ")} · prereq issues ${issues.length} · offering issues ${offIssues.length}`);
for (const t of terms) console.log(`  ${t.label}: ${t.items.map((i) => (i.kind === "course" ? i.code : `[${i.label.slice(0, 22)}]`)).join(", ")}`);
for (const i of issues) console.log(`  PREREQ ${i.code} in ${i.termId}: missing ${i.missing.join("; ")} :: ${JSON.stringify(courses.get(i.code)?.prereq)}`);
void sem;
