// GET /api/hc/launcher — serves the PowerShell diagnostic agent
// (scripts/Pockit-PC-Diagnostic-V1.0.ps1) as plain text. The launcher command
// downloads this and runs it with -SessionId/-BackendUrl (progress posts go
// straight to the Pockit backend). Served from THIS app so the download works
// even when the backend's own /download/launcher.ps1 is unavailable, and so the
// URL is always a reachable public origin (never localhost).
import { NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Serve the agent fresh on every request. The script is read at request time
// (not cached as a build-time static asset) and sent with no-store, so a newly
// deployed agent reaches technicians immediately. A stale 5-min CDN cache here
// previously meant a just-fixed agent could still hand out the OLD script for
// minutes — making "which agent actually ran?" impossible to reason about.
export const dynamic = "force-dynamic";

export function GET() {
  let script: string;
  try {
    script = readFileSync(
      join(process.cwd(), "scripts", "Pockit-PC-Diagnostic-V1.0.ps1"),
      "utf8",
    );
  } catch {
    return new NextResponse("Diagnostic agent unavailable.", { status: 500 });
  }
  return new NextResponse(script, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}
