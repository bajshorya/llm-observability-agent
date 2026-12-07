/**
 * The HTTP status for an ingest batch, from how many entries went in and how
 * many were refused. Pure.
 *
 *   202  everything went in
 *   207  some went in, some were refused (per-entry reasons in the body)
 *   400  nothing went in: the client sent a batch that was entirely bad, and a
 *        2xx would tell it (and any monitor watching the status) that all was
 *        well. The body still lists the per-entry reasons.
 */
export function batchStatus(accepted: number, rejected: number): 202 | 207 | 400 {
  if (rejected === 0) return 202;
  return accepted === 0 ? 400 : 207;
}
