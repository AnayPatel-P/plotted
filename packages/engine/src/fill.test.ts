import loadHighs from "highs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATA_DIR, loadOfferings, loadProgram } from "../scripts/load";
import { evaluate } from "./evaluate";
import { analyzeSchedule } from "./schedule";
import { fillPack, fillRemaining, type Highs } from "./fill";
import { checkPrereqs } from "./prereq";
import type { Course, Offerings, PlanItem, Program, Rule, Term } from "./schema";

let highs: Highs;
beforeAll(async () => {
  highs = await loadHighs();
});

const MAJORS = [
  ["ut-austin", "2026-28", "ut-cs-bs"],
  ["ut-austin", "2026-28", "ut-math-bs"],
  ["tamu", "2026-27", "tamu-daen-bs"],
] as const;

function load(school: string, year: string, id: string) {
  const { program, courses } = loadProgram(school, year, id);
  const offerings = loadOfferings({ school, year, dir: path.join(DATA_DIR, school, year) });
  return { program, courses, offerings };
}

/** The catalog's semesters with nothing in them. */
const emptyPlan = (p: Program): Term[] => p.suggestedPlan.map((t) => ({ ...t, items: [] }));

/** The catalog's first `n` semesters as a student placed them (courses only), the rest empty. */
function sophomore(p: Program, n: number): Term[] {
  let k = 0;
  return p.suggestedPlan.map((t, i) => ({
    ...t,
    items: i < n ? t.items.filter((it) => it.kind === "course").map((it) => ({ ...it, id: `placed-${k++}` })) : [],
  }));
}

const seasonOf = (label: string) => label.match(/Spring|Summer|Fall/)?.[0] ?? null;

function offeringIssues(terms: Term[], offerings: Offerings | null) {
  return terms.flatMap((t) =>
    t.items.flatMap((i) => {
      if (i.kind !== "course") return [];
      const o = offerings?.courses[i.code];
      if (!o || o.confidence === "low" || (o.pattern !== "fall" && o.pattern !== "spring")) return [];
      return o.pattern.toLowerCase() === seasonOf(t.label)?.toLowerCase() ? [] : [`${i.code} in ${t.label}`];
    }),
  );
}

function expectComplete(program: Program, courses: Map<string, Course>, terms: Term[], offerings: Offerings | null) {
  const ev = evaluate(program, courses, terms);
  for (const a of ev.areas) expect([a.id, a.result.status]).not.toEqual([a.id, "unmet"]);
  for (const a of ev.areas) expect([a.id, a.result.status]).not.toEqual([a.id, "partial"]);
  expect(checkPrereqs(terms, courses).issues).toEqual([]);
  expect(offeringIssues(terms, offerings)).toEqual([]);
  // what the planner's headline reads: no "graduation slips" warning
  expect(analyzeSchedule(terms, courses).delays).toEqual([]);
  // never a course and its alternative (e.g. C S 429 and 429H)
  const codes = new Set(terms.flatMap((t) => t.items.flatMap((i) => (i.kind === "course" ? [i.code] : []))));
  const walk = (r: Rule): string[][] =>
    r.type === "course" ? [[r.code, ...(r.alternatives ?? [])]] : r.type === "allOf" || r.type === "nOf" ? r.rules.flatMap(walk) : [];
  for (const g of program.areas.flatMap((a) => walk(a.rule))) expect([g[0], g.filter((c) => codes.has(c)).length]).not.toEqual([g[0], 2]);
  return ev;
}

describe.each(MAJORS)("fillRemaining on %s %s %s", (school, year, id) => {
  const { program, courses, offerings } = load(school, year, id);
  const semesters = program.suggestedPlan.filter((t) => t.kind !== "credit").length;

  it("fills an empty plan: every requirement planned, no prereq or offering issues, no later than the catalog plan", () => {
    const res = fillRemaining(highs, program, courses, emptyPlan(program), { offerings });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    const ev = expectComplete(program, courses, res.terms, offerings);
    const used = res.terms.filter((t) => t.kind !== "credit" && t.items.length > 0).length;
    expect(used).toBeLessThanOrEqual(semesters);
    for (const t of res.terms) expect(ev.termCredits[t.id]).toBeLessThanOrEqual(17);
    // no padding: the degree's hours, give or take one course
    expect(ev.totalCredits).toBeLessThanOrEqual(program.totalHours + 4);
    // freshman fall is lower-division work
    const upper = res.terms[0]!.items.filter((i) => (i.kind === "course" ? courses.get(i.code)?.upperDivision : i.filter.upperDivision));
    expect(upper).toEqual([]);
  });

  it("never moves or removes courses a student placed (a typical sophomore)", () => {
    const start = sophomore(program, 2);
    const res = fillRemaining(highs, program, courses, start, { offerings });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    for (const [i, t] of start.entries()) for (const item of t.items) expect(res.terms[i]!.items).toContainEqual(item);
    const ev = expectComplete(program, courses, res.terms, offerings);
    // placeholders are spread so no semester the fill touched is very light (the last one may be)
    const loads = res.terms.slice(2, -1).map((t) => ev.termCredits[t.id]!);
    expect(Math.min(...loads)).toBeGreaterThanOrEqual(12);
    // only new items are reported as added
    const placed = new Set(start.flatMap((t) => t.items.map((i) => i.id)));
    expect(res.added.some((id) => placed.has(id))).toBe(false);
  });

  it("fills from the pack a browser gets (not the whole catalog) just as well", () => {
    const pack = fillPack(program, courses, offerings);
    const small = new Map(pack.courses.map((c) => [c.code, c]));
    const res = fillRemaining(highs, program, small, emptyPlan(program), { offerings: pack.offerings, broad: pack.broad });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    expectComplete(program, small, res.terms, offerings);
    expect(JSON.stringify(pack).length).toBeLessThan(300_000);
  });
});

describe("fillRemaining details (UT CS)", () => {
  const { program, courses, offerings } = load("ut-austin", "2026-28", "ut-cs-bs");

  it("adds nothing to terms before firstChangeable (completed semesters)", () => {
    const start = sophomore(program, 2);
    const res = fillRemaining(highs, program, courses, start, { offerings, firstChangeable: 2 });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    expect(res.terms.slice(0, 2)).toEqual(start.slice(0, 2));
  });

  it("counts credit before college (a credit-heavy freshman) and doesn't re-add it", () => {
    const credit: Term = {
      id: "credit",
      label: "Credit before college",
      kind: "credit",
      items: ["M 408C", "M 408D", "RHE 306", "GOV 310L", "GOV 312L"].map((code, i): PlanItem => ({ kind: "course", id: `ap-${i}`, code })),
    };
    const res = fillRemaining(highs, program, courses, [credit, ...emptyPlan(program)], { offerings, firstChangeable: 1 });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    expect(res.terms[0]).toEqual(credit);
    const later = res.terms.slice(1).flatMap((t) => t.items.flatMap((i) => (i.kind === "course" ? [i.code] : [])));
    for (const code of ["M 408C", "M 408D", "RHE 306"]) expect(later).not.toContain(code);
    expectComplete(program, courses, res.terms, offerings);
  });

  it("respects a lower load cap", () => {
    const res = fillRemaining(highs, program, courses, [...emptyPlan(program), ...emptyPlan(program).map((t) => ({ ...t, id: `${t.id}-x` }))], {
      offerings,
      cap: 13,
    });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    const ev = evaluate(program, courses, res.terms);
    for (const t of res.terms) expect(ev.termCredits[t.id]).toBeLessThanOrEqual(13);
  });

  it("says why when the semesters left can't fit the degree, and changes nothing", () => {
    const two = emptyPlan(program).slice(0, 2);
    const res = fillRemaining(highs, program, courses, two, { offerings });
    expect(res.status).toBe("infeasible");
    if (res.status === "infeasible") expect(res.reason).toMatch(/semester/i);
  });

  it("replaces placeholders in future semesters instead of stacking on them", () => {
    const res = fillRemaining(highs, program, courses, program.suggestedPlan, { offerings });
    expect(res.status).toBe("filled");
    if (res.status !== "filled") return;
    expect(evaluate(program, courses, res.terms).totalCredits).toBeLessThanOrEqual(program.totalHours + 6);
  });
});
