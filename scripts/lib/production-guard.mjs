// Stops a script from reaching anything outside this machine unless the person running it said so
// on the command line, for that one run:
//
//   ALLOW_PRODUCTION=1 npm run db:migrate
//
// Why: the scripts load the gitignored .env at the repo root by themselves, and that file normally
// points at the hosted project. Any developer or AI tool working in that folder could otherwise
// reach real applicants' data with an ordinary-looking `npm run` (AGENTS.md sections 2 and 5).
//
// The answer is read from the shell when this module is first imported, which is before any
// script loads .env, so putting ALLOW_PRODUCTION in .env does nothing. That is deliberate: the
// permission belongs to one command, not to the folder.
//
// This is a guard against accidents, not a lock. Whoever holds the credentials can still use them.

const allowedFromShell = process.env.ALLOW_PRODUCTION === "1";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);

/** The host of a URL or Postgres connection string, or null when it cannot be read. */
export function hostOf(target) {
  try {
    return new URL(target).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when the target is on this machine. An unreadable target counts as not local. */
export function isLocalTarget(target) {
  const host = hostOf(target);
  return host !== null && LOCAL_HOSTS.has(host);
}

/**
 * Exit unless every target is local or the run was started with ALLOW_PRODUCTION=1.
 * `targets` maps a label ("database", "Jotform") to a URL; empty values are skipped.
 * Only host names are printed, never the rest of a connection string.
 */
export function requireProductionOk(scriptName, targets, { allowed = allowedFromShell } = {}) {
  const remote = Object.entries(targets)
    .filter(([, url]) => url && !isLocalTarget(url))
    .map(([label, url]) => `${label} (${hostOf(url) ?? "unreadable address"})`);
  if (remote.length === 0 || allowed) return remote;
  console.error(
    `${scriptName}: refusing to run. It would reach outside this machine: ${remote.join(", ")}.\n` +
      "If that is intended and authorised for this assignment, run it again as:\n" +
      `  ALLOW_PRODUCTION=1 <the same command>\n` +
      "Setting ALLOW_PRODUCTION in .env has no effect. See AGENTS.md section 5.",
  );
  process.exit(3);
}
