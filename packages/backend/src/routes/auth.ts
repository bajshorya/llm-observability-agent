/**
 * Ingest authentication — pure.
 *
 * WHAT THIS FILE DOES
 * Decides whether a request may write to `POST /ingest`, given the request's
 * `Authorization` header and the configured `INGEST_API_KEY`.
 *
 * WHY IT IS OPTIONAL
 * With no key configured, ingest stays open, exactly as before. That is what
 * keeps `bash scripts/demo.sh`, the generator and the tests working on a fresh
 * clone with nothing configured. The server warns at startup when it is
 * listening on every interface with no key, because then anything that can
 * reach the port can write logs — and logs are what the models read, so an
 * open ingest is also an open door into the prompt.
 *
 * WHY ONE SHARED KEY, NOT PER-SERVICE KEYS
 * One key per deployment is the smallest thing that closes the open endpoint.
 * It does not stop one authorised service from writing logs under another
 * service's name; per-service keys bound to a `service` value would, at the
 * cost of a key table and a way to issue keys. Not built until it is needed.
 *
 * WHICH PROJECT A REQUEST WRITES TO
 * The credential decides it, never the body: `ingestProjectFor` maps an
 * authorised request to a project id. Self-hosted there is one project, so
 * every authorised request is `SELF_HOST_PROJECT_ID`. The hosted phase replaces
 * this with a lookup of the key in `ingest_keys`; the routes already read the
 * project only from here (via `request.projectId`), so nothing else changes.
 *
 * COMPARISON
 * Both sides are hashed before `timingSafeEqual`, so the comparison takes the
 * same time whatever the length or content of the guess.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { SELF_HOST_PROJECT_ID } from "@obs/shared";

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

/** The token from `Authorization: Bearer <token>`, or null. Scheme is case-insensitive. */
export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

/** True when no key is configured, or when the header carries exactly that key. */
export function isIngestAuthorized(header: string | undefined, apiKey: string | undefined): boolean {
  if (apiKey === undefined) return true;
  const token = bearerToken(header);
  if (token === null) return false;
  return timingSafeEqual(digest(token), digest(apiKey));
}

/**
 * The project an authorised request writes to, or null when it is not
 * authorised. Self-host only: one key (or none) means one project.
 */
export function ingestProjectFor(header: string | undefined, apiKey: string | undefined): number | null {
  return isIngestAuthorized(header, apiKey) ? SELF_HOST_PROJECT_ID : null;
}
