import { z } from "zod";
import { MIN_LOG_TIMESTAMP, SERVICE_NAME_PATTERN } from "./log";

/**
 * A deploy marker: "this commit went live for this service at this time".
 * Sent by CI (`POST /deploys`) so the system can know what shipped and when,
 * instead of inferring it from a log line that happens to mention a version.
 *
 * The (service, sha, environment) triple identifies a deploy, so a CI step that
 * retries sends the same marker twice and still stores one row.
 */
export const deployMarkerSchema = z.object({
  service: z
    .string()
    .min(1)
    .max(64)
    .regex(SERVICE_NAME_PATTERN, {
      error: "must be letters, digits, '.', '-' or '_', starting with a letter or digit",
    }),
  /** Short or full git sha; stored lowercase so the same commit always matches. */
  sha: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/i, { error: "must be a 7-40 character hex git sha" })
    .transform((sha) => sha.toLowerCase()),
  environment: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, {
      error: "must be letters, digits, '.', '-' or '_', starting with a letter or digit",
    })
    .default("production"),
  /** ISO-8601 or epoch milliseconds; the server's clock when omitted. */
  deployedAt: z.coerce
    .date({ error: "must be an ISO-8601 string or epoch milliseconds" })
    .min(MIN_LOG_TIMESTAMP, { error: "is before 2000" })
    .optional(),
});

export type DeployMarker = z.infer<typeof deployMarkerSchema>;
