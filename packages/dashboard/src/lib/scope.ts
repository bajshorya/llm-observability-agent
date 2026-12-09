/**
 * Which project a dashboard page may read.
 *
 * Self-hosted there is one owner and one project, so every page reads project 1.
 * Phase 2 of the cloud plan replaces this with `requireProject(publicId)`: a
 * session plus a workspace-membership check that answers `notFound()` for a
 * project the viewer may not see. Every page already passes the scope through,
 * so that change is confined to this file and the pages' call sites.
 */

import { SELF_HOST_SCOPE, type ProjectScope } from "@obs/shared";

export function pageScope(): ProjectScope {
  return SELF_HOST_SCOPE;
}
