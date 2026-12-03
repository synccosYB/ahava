// Deploy/version fingerprint for the running server.
//
// The whole point of this module is to answer one question with certainty:
// "is the backend process actually running the code I think I deployed?"
// A frontend-only republish (client bundle rebuilt, Node server never
// restarted) is invisible from the UI and has bitten us — this makes it a
// 2-second check at GET /api/version.
//
// How the values are resolved:
//  - In a production build, script/build.ts injects the git SHA and build
//    timestamp as esbuild `define` constants, so they are baked into the
//    bundle at build time (process.env.BUILD_SHA / BUILD_TIME become string
//    literals). That's the commit the server was BUILT from.
//  - In dev (tsx, no build step) those are undefined, so we fall back to
//    reading the current git HEAD at startup.
//  - startedAt is captured when this module first loads — i.e. when the
//    server process booted. A changed startedAt proves the process actually
//    restarted, independent of the SHA.
import { execSync } from "child_process";

// Captured once, at process start.
const STARTED_AT = new Date().toISOString();

function resolveSha(): string {
  // Injected at build time (see script/build.ts). Real env vars also work.
  const injected = process.env.BUILD_SHA;
  if (injected && injected !== "unknown") return injected;
  // Dev fallback: ask git directly. Never throws — returns "unknown" if git
  // isn't available (e.g. a production container with no .git).
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const SHA = resolveSha();

export interface BuildInfo {
  /** Full git commit the server was built from (or "unknown"). */
  sha: string;
  /** First 7 chars of the SHA, for quick eyeballing. */
  shortSha: string;
  /** ISO timestamp the production bundle was built, or null in dev. */
  buildTime: string | null;
  /** ISO timestamp this server process started — changes on every restart. */
  startedAt: string;
  /** "production" or "development". */
  nodeEnv: string;
}

export const BUILD_INFO: BuildInfo = {
  sha: SHA,
  shortSha: SHA === "unknown" ? "unknown" : SHA.slice(0, 7),
  buildTime: process.env.BUILD_TIME || null,
  startedAt: STARTED_AT,
  nodeEnv: process.env.NODE_ENV || "development",
};
