# Status

**Updated:** 2026-12-05
**Current phase:** v2. Phase 13 (fill remaining, MILP) next; Phases 10–12 parked (D59). Live at https://plotted-cyan.vercel.app
**Current milestone:** 13.2 UI (Web Worker, idle WASM prefetch, Fill action, undo)
**Last completed:** portfolio readiness fixes (README numbers, neutral headline, em dashes), pushed 2026-12-05
**Next up:** 13.2: Fill action in the planner, solver in a Web Worker, measure under 4x CPU throttle
**Blockers / open questions:** real solve time under 4x CPU throttle (13.2; desktop 143-692 ms); beta waits until after finals

## History
- 2026-11-17 — Intake and elaboration; Idea Brief approved; PRD, roadmap, decisions and status written.
- 2026-11-17 — Plan approved. Stack locked. Phase 1 built: scraper, overrides, engine, plan page. Riskiest assumption validated (D11).
- 2026-11-17 — Phase 2 built: TAMU adapter, UT Math, validation, sample plans, cross-listing support, per-subject data files.
- 2026-11-17 — Phase 3 built: Riso Route design (original-ui), interactive planner, route highlight, course search API.
- 2026-11-17 — Phase 4 built: critical path + graduation-delay warnings, overlap suggestions.
- 2026-11-17 — Phase 5 built: accounts + sync on Supabase (local stack), RLS tests, setup guide.
- 2026-11-17 — Verified hosted Supabase setup (pushed schema). Phase 6 built: share links + print/PDF.
- 2026-11-17 — Real Google sign-in on the hosted project confirmed working.
- 2026-11-17 — Phase 7 built: about page, a11y + perf fixes (server-rendered static planner), analytics, e2e tests, CI, deploy prep.
- 2026-11-17 — v1 live on Vercel; production sign-in confirmed; retro + v2 pitch written.
- 2026-11-17 — v2 planned: brief approved, PRD-v2 and Phases 8–14 written.
- 2026-11-17 — v2 Phase 8: offerings pipeline (UT listings, TAMU grade reports), coverage targets met.
- 2026-11-17 — v2 Phase 9: real terms, completed/in-progress, credit column; v1 compatibility verified.
- 2026-11-17 — Phases 8–9 shipped to production.
- 2026-11-17 — UI craft pass (original-ui principles): answer line, ink roles, type scale, press feel, contrast/transparency modes, undo toasts.
- 2026-11-17 — Cleared plans keep requirement placeholders; removing a picked course restores its placeholder; picker skips courses with unplanned prerequisites.
- 2026-11-17 — Visual redesign "Line Diagram" (D58): transit-diagram planner, split-flap answer board, phone strip map, new landing; a11y 0 violations, Lighthouse mobile 100.
- 2026-12-05 — Vetted (17/25). Readiness fixes merged and pushed. Decided: Phase 13 as a browser MILP, then a 2-week beta; Phases 10–12 parked (D59, D60).
- 2026-12-05 — 13.0 spike done: MILP optimal for all 3 majors (empty + sophomore), 0 prereq/offering issues per `evaluate()`, 143-692 ms on desktop; 1.36 MB gzipped WASM (D61).
- 2026-12-05 — 13.1 done: `fillRemaining()` with 11 tests (3 majors from empty and as sophomores, frozen terms, AP credit, load cap, infeasible reason, placeholder replacement); 80-410 ms desktop; loads 13-17 (D62).
