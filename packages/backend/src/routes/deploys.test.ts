import { deployMarkerSchema } from "@obs/shared";
import { describe, expect, it } from "vitest";

describe("deployMarkerSchema", () => {
  it("accepts a minimal marker and fills in the environment", () => {
    const parsed = deployMarkerSchema.parse({ service: "orders-api", sha: "0C701A0" });
    expect(parsed).toEqual({ service: "orders-api", sha: "0c701a0", environment: "production" });
  });

  it("takes a time as ISO text or epoch milliseconds", () => {
    const iso = deployMarkerSchema.parse({ service: "a", sha: "abcdef1", deployedAt: "2026-12-01T10:00:00Z" });
    const ms = deployMarkerSchema.parse({ service: "a", sha: "abcdef1", deployedAt: 1764583200000 });
    expect(iso.deployedAt?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(ms.deployedAt?.getTime()).toBe(1764583200000);
  });

  it.each([
    [{ service: "bad name", sha: "abcdef1" }, "service"],
    [{ service: "a", sha: "xyz" }, "sha"],
    [{ service: "a", sha: "abc" }, "sha"], // shorter than 7
    [{ service: "a", sha: "abcdef1", environment: "-x" }, "environment"],
    [{ service: "a", sha: "abcdef1", deployedAt: "yesterday-ish" }, "deployedAt"],
    [{ service: "a", sha: "abcdef1", deployedAt: 1764583200 }, "deployedAt"], // epoch seconds
  ])("rejects %j", (input, field) => {
    const result = deployMarkerSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path[0]).toBe(field);
  });
});
