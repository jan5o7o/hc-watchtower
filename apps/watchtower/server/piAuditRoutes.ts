// The pi-audit routes, kept out of `main.ts`.
//
// Two endpoints: read the install state of every machine, and install the one
// extension this app knows how to install. They are here rather than inline in
// the gateway so the audit's own module (`piAudit.ts`) and its HTTP surface stay
// together, and so `main.ts` gains a call, not another 60 lines of routing.
//
// The handler answers `null` for anything it does not own, which is what the
// caller's `if (response) return response` needs to fall through to the rest of
// the routing.
import { ALLOWED_EXTENSION_SOURCES, auditFleet, auditMachineById, installExtension, isAllowedExtensionSource } from './piAudit';

export async function handlePiAudit(pathname: string, req: Request): Promise<Response | null> {
  // ── read: what is installed where ────────────────────────────────────
  // One `hc exec` per machine, cached inside `piAudit.ts` for five minutes —
  // which is also the UI's refetch interval, so a person refreshing the panel
  // does not queue up probes.
  if (pathname === '/api/pi/audit' && req.method === 'GET') {
    return json({ machines: await auditFleet() });
  }

  // ── write: install `pi-agents` on one machine ────────────────────────
  const match = /^\/api\/machines\/([^/]+)\/pi\/install$/.exec(pathname);
  if (!match || req.method !== 'POST') return null;
  const machineId = decodeURIComponent(match[1]!);

  let body: { source?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // An empty body is the normal case: the button installs the one thing this
    // app installs, and the allowlist is the default rather than a field
    // somebody has to fill in.
  }
  const source = body.source ?? ALLOWED_EXTENSION_SOURCES[0]!;
  if (!isAllowedExtensionSource(source)) {
    // Refused before anything runs on the machine. The allowlist is named in the
    // message, because a typo is the likeliest reason to get here and the answer
    // has to contain the string that would work.
    return json(
      {
        error: 'source_not_allowed',
        detail: `${source} is not installable from this gateway — the allowlist is ${ALLOWED_EXTENSION_SOURCES.join(', ')}`,
        allowed: ALLOWED_EXTENSION_SOURCES,
        source,
      },
      400,
    );
  }

  // Existence is a registry fact, so it is read from the cache rather than
  // probed: a 404 should not cost an `hc exec` on a machine that is not there.
  const { listMachines } = await import('./db');
  const machine = listMachines().find((row) => row.id === machineId);
  if (!machine) {
    return json(
      { error: 'unknown_machine', detail: `no machine ${machineId} in the registry`, machineId },
      404,
    );
  }

  const result = await installExtension(machineId, source);
  // The re-audit is the same call the GET makes, and `installExtension` has just
  // dropped the cached answer, so this is the machine's state *after* the
  // install — the row can flip to present without waiting for a refetch.
  const after = await auditMachineById(machineId);

  // `ok` is the command's own outcome, not the request's, and the status is 200
  // either way: a failed `pi install` still has something to say (a permission
  // error, an offline npm), and that output is the whole point of the button.
  // A non-2xx here would make the panel throw on the very answer worth reading.
  return json({
    ok: result.ok,
    exitCode: result.exitCode,
    output: result.output,
    audit: after?.audit ?? null,
  });
}

/** Same shape as the gateway's own: pretty JSON, never cached by a proxy. */
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
