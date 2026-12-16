/**
 * Tentacle Web — the build switch.
 *
 * This build has no account, no runtime backend, no analytics and no paid API. The
 * original app's server-backed code still sits in the tree (minimal-diff migration),
 * so everything that would have reached the practice server is cut at ONE place per
 * transport and reads this flag:
 *
 *   - api/client.ts + api/community.ts `request()` reject before `fetch` is called;
 *   - boot hooks that only exist to sync with the server are not mounted (App.tsx);
 *   - index.html's Content-Security-Policy allows `connect-src 'self'` only, so the
 *     browser itself refuses anything a missed call site might still try.
 *
 * The acceptance test (poc/scripts/acceptance.mjs) asserts the result from outside:
 * zero requests to any other origin, and zero CSP violations, across the whole flow.
 */
export const WEB_ONLY = true;

/** Thrown where the original app would have called the practice server. */
export class NoBackendError extends Error {
  constructor(what = "This feature") {
    super(`${what} needs the practice server, which is not part of Tentacle Web.`);
    this.name = "NoBackendError";
  }
}
