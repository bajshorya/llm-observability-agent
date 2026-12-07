import { describe, expect, it } from "vitest";
import { batchStatus } from "./batch-status";

describe("batchStatus", () => {
  it("is 202 when nothing was refused", () => {
    expect(batchStatus(10, 0)).toBe(202);
  });
  it("is 207 when some were stored and some refused", () => {
    expect(batchStatus(9, 1)).toBe(207);
  });
  it("is 400 when every entry was refused", () => {
    expect(batchStatus(0, 3)).toBe(400);
  });
});
