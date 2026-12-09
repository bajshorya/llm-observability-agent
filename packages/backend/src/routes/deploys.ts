/**
 * `POST /deploys`: record that a commit went live for a service.
 *
 * CI sends one marker per deploy (a three-line step; see the README). The
 * (project, service, sha, environment) tuple is unique, so a retried CI step
 * stores one row: 201 the first time, 200 with `duplicate: true` after. The
 * project comes from the credential (`request.projectId`, set by `requireKey`),
 * so two projects deploying the same sha of a same-named service each get a row. Same bearer-key
 * check as ingest, before the body is parsed. Rows are stored and kept; nothing
 * reads them into a prompt yet (see the `deploys` table in db/schema.ts).
 */

import type { FastifyInstance } from "fastify";
import { deployMarkerSchema } from "@obs/shared";
import { db } from "../db/client";
import { deploys } from "../db/schema";
import { MAX_FUTURE_SKEW_MS, requireKey } from "./ingest";

export function registerDeploysRoute(app: FastifyInstance): void {
  app.post("/deploys", { onRequest: requireKey }, async (request, reply) => {
    const parsed = deployMarkerSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join(".");
      return reply.code(400).send({
        error: "invalid_deploy",
        message: issue ? (path ? `${path}: ${issue.message}` : issue.message) : "invalid deploy",
      });
    }

    const { service, sha, environment, deployedAt = new Date() } = parsed.data;
    if (deployedAt.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) {
      return reply.code(400).send({
        error: "invalid_deploy",
        message: "deployedAt: more than 5 minutes in the future, check the sender's clock and units",
      });
    }

    const inserted = await db
      .insert(deploys)
      .values({ projectId: request.projectId, service, sha, environment, deployedAt })
      // Must match deploys_project_identity_idx, or a second project's marker is a UNIQUE error.
      .onConflictDoNothing({ target: [deploys.projectId, deploys.service, deploys.sha, deploys.environment] })
      .returning({ id: deploys.id });

    return reply.code(inserted.length > 0 ? 201 : 200).send({
      service,
      sha,
      environment,
      duplicate: inserted.length === 0,
    });
  });
}
