// Every read and write this gateway makes to the lens goes through here.
//
// One function, because there are sixteen call sites across five files and the
// lens is the gateway's only upstream. Two things belong in one place:
//
//   1. **The base URL** is read per request (`lensBase`), not captured at boot:
//      an unset `WATCHTOWER_LENS_URL` must not be a boot-time decision.
//   2. **The token.** The lens binds loopback and has no authentication of its
//      own; on one host that is the model, and nothing needs a credential. The
//      moment the lens is somewhere else — a container, another box on the
//      tailnet — the bind must be deliberate *and* the caller must present
//      `WATCHTOWER_LENS_TOKEN`. Both sides read that one variable, so a
//      half-configured split host fails closed: the lens refuses to start
//      without it, and this sends nothing if it was never set.
//
// A missing token is not an error here: on a loopback lens there is nothing to
// send, and inventing one would be a credential the lens never asked for.
import { lensBase, lensToken } from './config';

/** `fetch`, for the lens, with the caller's headers preserved. */
export async function lensFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = lensToken();
  const headers = new Headers(init.headers);
  if (token) headers.set('authorization', `Bearer ${token}`);
  return fetch(`${lensBase()}${path}`, { ...init, headers });
}
