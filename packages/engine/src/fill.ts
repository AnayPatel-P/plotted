/**
 * "Fill my remaining semesters" (v2 F17) as a mixed-integer program.
 *
 * Decisions: x[c,t] = take candidate course c in changeable term t; g[r,t] = number of
 * 3-hour placeholders for a broad credit rule r in term t. Requirement rules become linear
 * constraints with the same counting rules as evaluate() (a course counts once across
 * exclusive areas, once within any other area). Prerequisites must be taken earlier (or the
 * same term when concurrent); an `any` picks one branch. Offerings with a medium+ fall-only
 * or spring-only pattern rule out the other season. Objective: fewest semesters used, then a
 * flatter load, then fewest hours, preferring the catalog's suggested courses.
 *
 * Solved with HiGHS (passed in, so callers decide how and when to load the WASM).
 * Results are meant to be checked by evaluate() and checkPrereqs(), which stay the referee.
 */
import type { LegacyHighs } from "highs";
import { courseMatches, slotMatches } from "./evaluate";
import { equivalents } from "./prereq";
import type { Course, CourseFilter, Offerings, PlanItem, PlanSlot, Prereq, Program, Rule, Term } from "./schema";

export type Highs = Pick<LegacyHighs, "solve">;

export interface FillOptions {
  /** Max credit hours per semester. Default 17. */
  cap?: number;
  /** Terms before this index can't change (completed). Credit terms never change. Default 0. */
  firstChangeable?: number;
  offerings?: Offerings | null;
  /** Credit rules too broad to list courses for (from `fillPack`). Default: counted from `courses`. */
  broad?: readonly string[];
}

export type FillResult = { status: "filled"; terms: Term[]; added: string[] } | { status: "infeasible"; reason: string };

/** Credit rules matching more courses than this get placeholders instead of real candidates. */
const NARROW = 40;
const SLOT_HOURS = 3;

type Flat = { rule: Rule; area: string; exclusive: boolean };

const leaves = (p: Prereq): string[] =>
  "course" in p ? [p.course] : "all" in p ? p.all.flatMap(leaves) : "any" in p ? p.any.flatMap(leaves) : [];

const seasonOf = (t: Term) => t.label.match(/Spring|Summer|Fall/)?.[0]?.toLowerCase() ?? null;

const flatten = (program: Program): Flat[] => {
  const flat: Flat[] = [];
  const walk = (r: Rule, area: string, exclusive: boolean) => {
    flat.push({ rule: r, area, exclusive });
    if (r.type === "allOf" || r.type === "nOf") r.rules.forEach((c) => walk(c, area, exclusive));
  };
  for (const a of program.areas) walk(a.rule, a.id, a.exclusive);
  return flat;
};

/** Courses the fill may place (with their prerequisite closure), and credit rules too broad to list. */
function candidates(program: Program, courses: Map<string, Course>, flat: Flat[], fixed: Iterable<string>, broadIds?: readonly string[]) {
  const all = [...courses.values()];
  const cand = new Set<string>([...fixed].filter((c) => courses.has(c)));
  const broad = new Set<string>(broadIds ?? []);
  for (const { rule } of flat) {
    if (rule.type === "course") [rule.code, ...(rule.alternatives ?? [])].forEach((c) => courses.has(c) && cand.add(c));
    if (rule.type === "credits" && !broad.has(rule.id)) {
      const m = all.filter((c) => courseMatches(c, rule.filter));
      if (broadIds || m.length <= NARROW) m.forEach((c) => cand.add(c.code));
      else broad.add(rule.id);
    }
  }
  const suggested = new Set(program.suggestedPlan.flatMap((t) => t.items.flatMap((i) => (i.kind === "course" ? [i.code] : []))));
  suggested.forEach((c) => courses.has(c) && cand.add(c));
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of [...cand]) {
      const p = courses.get(c)?.prereq;
      if (!p) continue;
      for (const q of leaves(p)) {
        const real = equivalents(q, courses).find((e) => courses.has(e));
        if (real && !cand.has(real)) (cand.add(real), (grew = true));
      }
    }
  }
  return { cand, broad, suggested };
}

/**
 * What the fill needs from a whole catalog, small enough to send to a browser: the candidate
 * courses, the broad credit rules, and offerings for just those courses.
 */
export function fillPack(program: Program, courses: Map<string, Course>, offerings: Offerings | null) {
  const { cand, broad } = candidates(program, courses, flatten(program), []);
  const list = [...cand].sort().map((c) => courses.get(c)!);
  return {
    courses: list,
    broad: [...broad],
    offerings: offerings && { ...offerings, courses: Object.fromEntries(list.flatMap((c) => (offerings.courses[c.code] ? [[c.code, offerings.courses[c.code]!]] : []))) },
  };
}
export type FillPack = ReturnType<typeof fillPack>;

export function fillRemaining(highs: Highs, program: Program, courses: Map<string, Course>, terms: Term[], options: FillOptions = {}): FillResult {
  const cap = options.cap ?? 17;
  const short = tooFewHours(program, courses, terms, options);
  if (short) return { status: "infeasible", reason: short };
  const built = build(program, courses, terms, options, new Set());
  const res = highs.solve(built.lp, { output_flag: false, time_limit: 20, mip_abs_gap: 0.9 });
  if (res.Status === "Optimal") return built.decode((v) => res.Columns[v]?.Primal ?? 0);
  if (res.Status !== "Infeasible")
    return { status: "infeasible", reason: `Couldn't find a plan in time at ${cap} hours a semester. Try raising the load or adding a semester.` };
  return { status: "infeasible", reason: explain(highs, program, courses, terms, options) };
}

/** The quick case: the semesters left can't hold the degree's hours at this load. */
function tooFewHours(program: Program, courses: Map<string, Course>, terms: Term[], options: FillOptions): string | null {
  const cap = options.cap ?? 17;
  const first = options.firstChangeable ?? 0;
  const hours = (i: PlanItem) => (i.kind === "course" ? (courses.get(i.code)?.credits ?? 0) : i.credits);
  let room = 0;
  terms.forEach((t, i) => {
    const changeable = i >= first && t.kind !== "credit";
    room += changeable
      ? Math.max(cap, t.items.reduce((n, it) => n + (it.kind === "course" ? hours(it) : 0), 0))
      : t.items.reduce((n, it) => n + hours(it), 0);
  });
  if (room >= program.totalHours) return null;
  return `The degree needs ${program.totalHours} hours, and the semesters left hold ${room} at ${cap} hours each. Add a semester or raise the load.`;
}

/** Find what doesn't fit by dropping one requirement area at a time (short solves, small total budget). */
function explain(highs: Highs, program: Program, courses: Map<string, Course>, terms: Term[], options: FillOptions): string {
  const cap = options.cap ?? 17;
  const until = Date.now() + 6000;
  for (const a of program.areas) {
    if (Date.now() > until) break;
    const { lp } = build(program, courses, terms, options, new Set([a.id]));
    if (highs.solve(lp, { output_flag: false, time_limit: 2 }).Status === "Optimal")
      return `${a.label} doesn't fit in the semesters left at ${cap} hours each. Add a semester or raise the load.`;
  }
  return `The degree doesn't fit in the semesters left at ${cap} hours each. Add a semester or raise the load.`;
}

function build(program: Program, courses: Map<string, Course>, terms: Term[], options: FillOptions, skipAreas: Set<string>) {
  const cap = options.cap ?? 17;
  const first = options.firstChangeable ?? 0;
  const T = terms.length;
  const changeable = terms.map((t, i) => i >= first && t.kind !== "credit");

  const flat = flatten(program);

  /* what stays put: every course item, and placeholders in terms that can't change */
  const fixedCourse = new Map<string, number>(); // code -> term index
  const fixedSlots: { slot: PlanSlot; term: number }[] = [];
  terms.forEach((t, i) => {
    for (const item of t.items) {
      if (item.kind === "course") fixedCourse.set(item.code, i);
      else if (!changeable[i]) fixedSlots.push({ slot: item, term: i });
    }
  });

  const { cand, broad, suggested } = candidates(program, courses, flat, fixedCourse.keys(), options.broad);
  const C = [...cand].sort();
  const ci = new Map(C.map((c, i) => [c, i]));
  const cred = (c: string) => courses.get(c)!.credits;

  /* LP text */
  const rows: string[] = [];
  const bins = new Set<string>();
  const ints: string[] = [];
  const bounds: string[] = [];
  const row = (terms: string[], op: string, rhs: number) => {
    const body = terms.length ? terms.join("\n   ") : "0 x_dummy";
    rows.push(` r${rows.length}: ${body} ${op} ${rhs}`);
  };
  const x = (c: number, t: number) => `x_${c}_${t}`;
  const xs = (c: number) => Array.from({ length: T }, (_, t) => x(c, t));
  const plus = (vs: string[], k = 1) => vs.map((v) => `+ ${k} ${v}`);
  const minus = (vs: string[], k = 1) => vs.map((v) => `- ${k} ${v}`);

  const offering = (code: string, t: number) => {
    const o = options.offerings?.courses[code];
    if (!o || o.confidence === "low" || (o.pattern !== "fall" && o.pattern !== "spring")) return true;
    return seasonOf(terms[t]!) === o.pattern;
  };
  for (let c = 0; c < C.length; c++) {
    const code = C[c]!;
    xs(c).forEach((v) => bins.add(v));
    row(plus(xs(c)), "<=", 1);
    const at = fixedCourse.get(code);
    for (let t = 0; t < T; t++) {
      const allowed = at !== undefined ? t === at : changeable[t] && offering(code, t);
      if (at === t) bounds.push(`${x(c, t)} = 1`);
      else if (!allowed) bounds.push(`${x(c, t)} = 0`);
    }
  }
  // A course and its listed alternatives (e.g. C S 429 / 429H) are one course: take at most one,
  // unless the student already placed more than one.
  for (const { rule } of flat) {
    if (rule.type !== "course" || !rule.alternatives?.length) continue;
    const group = [rule.code, ...rule.alternatives].filter((c) => ci.has(c));
    if (group.length > 1 && group.filter((c) => fixedCourse.has(c)).length <= 1) row(group.flatMap((c) => plus(xs(ci.get(c)!))), "<=", 1);
  }
  bins.add("x_dummy");
  bounds.push("x_dummy = 0");

  /* prerequisites, only for courses the solver adds */
  let pn = 0;
  const pvar = () => {
    const v = `p_${pn++}`;
    bins.add(v);
    return v;
  };
  const prereq = (c: number, p: Prereq, active: string) => {
    if ("text" in p) return;
    if ("course" in p) {
      const eq = equivalents(p.course, courses).filter((e) => ci.has(e)).map((e) => ci.get(e)!);
      if (!eq.length) return void bounds.push(`${active} = 0`); // not in the catalog: can't be the branch that counts
      for (let t = 0; t < T; t++) {
        if (!changeable[t]) continue;
        const upto = p.concurrent ? t + 1 : t;
        const done = eq.flatMap((q) => Array.from({ length: upto }, (_, s) => x(q, s)));
        row([`+ 1 ${x(c, t)}`, `+ 1 ${active}`, ...minus(done)], "<=", 1);
      }
      return;
    }
    const kids = "all" in p ? p.all : p.any;
    const ids = kids.map(pvar);
    if ("all" in p) ids.forEach((v) => row([`+ 1 ${v}`, `- 1 ${active}`], ">=", 0));
    else row([...plus(ids), `- 1 ${active}`], ">=", 0);
    kids.forEach((k, i) => prereq(c, k, ids[i]!));
  };
  C.forEach((code, c) => {
    const p = courses.get(code)!.prereq;
    if (!p || fixedCourse.has(code)) return;
    const a = pvar();
    row([`+ 1 ${a}`, ...minus(xs(c))], ">=", 0);
    prereq(c, p, a);
  });

  /* requirements */
  const tag = (r: Rule) => r.id.replace(/[^A-Za-z0-9]/g, "_");
  const sat = (r: Rule) => `s_${tag(r)}`;
  const slots = new Map<string, string[]>(); // broad rule id -> per-term placeholder counts
  for (const { rule } of flat)
    if (rule.type === "credits" && broad.has(rule.id)) {
      const vs = Array.from({ length: T }, (_, t) => `g_${tag(rule)}_${t}`);
      vs.forEach((v, t) => (ints.push(v), bounds.push(changeable[t] ? `0 <= ${v} <= 6` : `${v} = 0`)));
      slots.set(rule.id, vs);
    }
  const counts = new Map<string, { v: string; area: string; exclusive: boolean; owner: string[] }[]>(); // item -> assignments
  const assign = (key: string, owner: string[], rule: Rule, area: string, exclusive: boolean) => {
    const v = `y_${key}_${tag(rule)}`;
    bins.add(v);
    row([`+ 1 ${v}`, ...owner.map((o) => o.replace(/^\+/, "-"))], "<=", 0);
    (counts.get(key) ?? counts.set(key, []).get(key)!).push({ v, area, exclusive, owner });
    return v;
  };
  const courseOwner = (code: string) => plus(xs(ci.get(code)!));
  const slotFilter = (s: PlanSlot): CourseFilter => (s.counts ? { ...s.filter, ...s.counts } : s.filter);

  for (const a of program.areas) if (!skipAreas.has(a.id) && a.rule.type !== "manual") row([`+ 1 ${sat(a.rule)}`], "=", 1);
  for (const { rule, area, exclusive } of flat) {
    bins.add(sat(rule));
    // As in evaluate(): an advisor-approved (manual) rule is skipped inside "all of" and never
    // counts toward "N of", so it can't be the branch the fill leans on.
    if (rule.type === "manual") bounds.push(`${sat(rule)} = 0`);
    if (rule.type === "allOf")
      rule.rules.forEach((k) => k.type !== "manual" && row([`+ 1 ${sat(k)}`, `- 1 ${sat(rule)}`], ">=", 0));
    if (rule.type === "nOf") row([...plus(rule.rules.map(sat)), `- ${rule.n} ${sat(rule)}`], ">=", 0);
    if (rule.type === "course") {
      const vs = [rule.code, ...(rule.alternatives ?? [])].filter((c) => ci.has(c)).map((c) => assign(`c${ci.get(c)}`, courseOwner(c), rule, area, exclusive));
      fixedSlots.forEach(({ slot }, k) => slot.for === rule.id && vs.push(assign(`f${k}`, ["+ 1 x_one"], rule, area, exclusive)));
      row([...plus(vs), `- 1 ${sat(rule)}`], ">=", 0);
    }
    if (rule.type === "credits") {
      const lhs = C.filter((code) => courseMatches(courses.get(code)!, rule.filter)).map(
        (code) => `+ ${cred(code)} ${assign(`c${ci.get(code)}`, courseOwner(code), rule, area, exclusive)}`,
      );
      fixedSlots.forEach(({ slot }, k) => {
        if (slot.for === rule.id || slotMatches(slotFilter(slot), rule.filter)) lhs.push(`+ ${slot.credits} ${assign(`f${k}`, ["+ 1 x_one"], rule, area, exclusive)}`);
      });
      for (const [rid, vs] of slots) {
        const other = flat.find((f) => f.rule.id === rid)!;
        const fits = rid === rule.id || (!exclusive && other.area !== area && slotMatches((other.rule as { filter: CourseFilter }).filter, rule.filter));
        if (fits) lhs.push(...plus(vs, SLOT_HOURS));
      }
      row([...lhs, `- ${rule.hours} ${sat(rule)}`], ">=", 0);
    }
  }
  bins.add("x_one");
  bounds.push("x_one = 1");
  for (const list of counts.values()) {
    const groups = new Map<string, string[]>();
    for (const { v, area, exclusive } of list) {
      const k = exclusive ? "" : area;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(v);
    }
    const owner = list[0]!.owner.map((o) => o.replace(/^\+/, "-"));
    for (const vs of groups.values()) if (vs.length > 1) row([...plus(vs), ...owner], "<=", 0);
  }

  /* load, semesters used, balance */
  const used: string[] = [];
  for (let t = 0; t < T; t++) {
    if (!changeable[t]) continue;
    const u = `u_${t}`;
    bins.add(u);
    const hours = [...C.map((code, c) => `+ ${cred(code)} ${x(c, t)}`), ...[...slots.values()].map((vs) => `+ ${SLOT_HOURS} ${vs[t]}`)];
    const placed = terms[t]!.items.reduce((sum, i) => sum + (i.kind === "course" ? (courses.get(i.code)?.credits ?? 0) : 0), 0);
    row([...hours, `- ${Math.max(cap, placed)} ${u}`], "<=", 0); // a student's own heavier semester stays allowed
    if (used.length) row([`+ 1 ${used.at(-1)}`, `- 1 ${u}`], ">=", 0);
    used.push(u);
  }

  // Lower-division work early, upper-division late: a tie-break worth less than one credit hour.
  const late = (t: number) => (T > 1 ? t / (T - 1) : 0);
  const level = (upper: boolean | undefined, t: number) => +(0.4 * (upper ? 1 - late(t) : late(t))).toFixed(3);
  const objective = [
    ...used.map((u) => `+ 1000 ${u}`),
    ...C.flatMap((code, c) =>
      fixedCourse.has(code)
        ? []
        : xs(c).map((v, t) => `+ ${+(cred(code) + 0.3 - (suggested.has(code) ? 0.5 : 0) + level(courses.get(code)!.upperDivision, t)).toFixed(3)} ${v}`),
    ),
    ...[...slots].flatMap(([rid, vs]) => {
      const f = (flat.find((x) => x.rule.id === rid)!.rule as { filter: CourseFilter }).filter;
      return vs.map((v, t) => `+ ${+(SLOT_HOURS + level(f.upperDivision, t)).toFixed(3)} ${v}`);
    }),
  ];
  const lp = [
    "Minimize",
    ` obj: ${objective.join("\n   ")}`,
    "Subject To",
    ...rows,
    "Bounds",
    ...bounds.map((b) => ` ${b}`),
    "Generals",
    ...ints.map((v) => ` ${v}`),
    "Binaries",
    ...[...bins].map((v) => ` ${v}`),
    "End",
  ].join("\n");

  const decode = (val: (v: string) => number): FillResult => {
    const added: string[] = [];
    let n = 0;
    const out = terms.map((term, t) => {
      if (!changeable[t]) return term;
      const items: PlanItem[] = term.items.filter((i) => i.kind === "course");
      C.forEach((code, c) => {
        if (fixedCourse.has(code) || val(x(c, t)) < 0.5) return;
        const id = `fill-${t}-${n++}`;
        items.push({ kind: "course", id, code });
        added.push(id);
      });
      for (const [rid, vs] of slots) {
        const rule = flat.find((f) => f.rule.id === rid)!.rule as Extract<Rule, { type: "credits" }>;
        for (let k = 0; k < Math.round(val(vs[t]!)); k++) {
          const id = `fill-${t}-${n++}`;
          items.push({ kind: "slot", id, label: rule.label, credits: SLOT_HOURS, filter: rule.filter, for: rule.id });
          added.push(id);
        }
      }
      return { ...term, items };
    });
    rebalance(out, changeable, new Set(added), courses, cap);
    return { status: "filled", terms: out, added };
  };
  return { lp, decode };
}

/**
 * Placeholders have no prerequisites or offering limits, so after solving they can move from
 * the heaviest semester to the lightest without breaking anything. Only added ones move.
 */
function rebalance(terms: Term[], changeable: boolean[], added: Set<string>, courses: Map<string, Course>, cap: number) {
  const hours = (t: Term) => t.items.reduce((s, i) => s + (i.kind === "course" ? (courses.get(i.code)?.credits ?? 0) : i.credits), 0);
  const open = terms.map((t, i) => i).filter((i) => changeable[i] && terms[i]!.items.length > 0);
  for (let guard = 0; guard < 100; guard++) {
    const byLoad = [...open].sort((a, b) => hours(terms[a]!) - hours(terms[b]!));
    const movable = (i: number) => terms[i]!.items.find((it): it is PlanSlot => it.kind === "slot" && added.has(it.id));
    const light = byLoad[0];
    const heavy = [...byLoad].reverse().find((i) => movable(i));
    if (light === undefined || heavy === undefined) return;
    const slot = movable(heavy)!;
    if (hours(terms[heavy]!) - hours(terms[light]!) <= slot.credits || hours(terms[light]!) + slot.credits > cap) return;
    terms[heavy] = { ...terms[heavy]!, items: terms[heavy]!.items.filter((i) => i !== slot) };
    terms[light] = { ...terms[light]!, items: [...terms[light]!.items, slot] };
  }
}
