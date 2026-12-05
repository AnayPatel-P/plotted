import { isKnownProgram, listPrograms, loadFillPack } from "@/lib/catalog";

/** GET /api/fill-pack/ut-austin/2026-28/ut-cs-bs: prerendered at build time for every program. */
export async function generateStaticParams() {
  return (await listPrograms()).map((p) => ({ school: p.school, year: p.year, program: p.id }));
}

export async function GET(_req: Request, { params }: RouteContext<"/api/fill-pack/[school]/[year]/[program]">) {
  const { school, year, program } = await params;
  if (!(await isKnownProgram(school, year, program))) return Response.json({ error: "unknown program" }, { status: 404 });
  return Response.json(await loadFillPack(school, year, program));
}
