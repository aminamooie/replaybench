// The credentials, checked before a paid run holds anything.
//
// One free request, for the model's own record. It also renews a saved login that has expired: once
// the run starts, the boundary lets only model calls out, so the SDK could not renew it then. The
// check is held to the same host as the run, over HTTPS, and is never redirected. A base URL pointed
// anywhere else is refused before anything is sent, credentials included, as the boundary would
// refuse it.

import Anthropic from "@anthropic-ai/sdk";

export type CredentialsCheck = { ok: true } | { ok: false; reason: string };

/** Whether the credentials the SDK finds can reach `model` on `host`, renewing a saved login on the way. */
export async function checkCredentials(
  model: string,
  options: { host: string; transport?: typeof fetch },
): Promise<CredentialsCheck> {
  const transport = options.transport ?? fetch;
  const held = (async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(address);
    if (url.protocol !== "https:" || url.host.toLowerCase() !== options.host.toLowerCase())
      throw new Error(`only https://${options.host} may be reached, not ${url.origin}`);
    return transport(input, { ...init, redirect: "error" });
  }) as typeof fetch;
  try {
    await new Anthropic({ fetch: held, maxRetries: 1 }).models.retrieve(model);
    return { ok: true };
  } catch (error) {
    const why = (error as Error).message;
    const cause = (error as { cause?: unknown }).cause;
    const behind = cause instanceof Error && !why.includes(cause.message) ? ` (${cause.message})` : "";
    // Answered 401 or 403, the key or the login was refused; anything else, nobody can say yet.
    const status = (error as { status?: unknown }).status;
    const verdict = status === 401 || status === 403 ? "were refused" : "could not be checked";
    return { ok: false, reason: `The Anthropic credentials ${verdict}, so nothing was run: ${why}${behind}` };
  }
}
