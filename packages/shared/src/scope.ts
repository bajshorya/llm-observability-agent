/**
 * Which project a piece of work is allowed to see.
 *
 * Every row of logs, rollups, anomalies and verdicts belongs to one project.
 * Self-hosted, there is exactly one: project 1, which every existing row was
 * given when the column arrived. Hosted, a project is one user's product or
 * environment, and nothing may read across two of them.
 *
 * `ProjectScope` is branded so a bare number cannot be passed where a scope is
 * wanted: a query that takes a scope can only be called by code that obtained
 * one, and the places that may mint one are few and named:
 *
 *   - `SELF_HOST_SCOPE`, for a self-hosted install (one owner, one project);
 *   - `projectScope(id)`, for code that has ALREADY decided the caller may see
 *     that project: the ingest key lookup, the dashboard's membership check,
 *     the worker iterating projects, a row's own `project_id`, and tests.
 *
 * Do not mint a scope from anything a request supplies directly (a URL, a
 * body, a service name). The credential decides the project.
 */

declare const scopeBrand: unique symbol;

export interface ProjectScope {
  readonly projectId: number;
  readonly [scopeBrand]: true;
}

/** Self-hosted installs keep everything in project 1. */
export const SELF_HOST_PROJECT_ID = 1;

export function projectScope(projectId: number): ProjectScope {
  if (!Number.isSafeInteger(projectId) || projectId < 1) {
    throw new Error(`invalid project id: ${projectId}`);
  }
  return Object.freeze({ projectId }) as ProjectScope;
}

export const SELF_HOST_SCOPE: ProjectScope = projectScope(SELF_HOST_PROJECT_ID);
