import { describe, expect, it } from "vitest";
import { multiProjectError } from "./single-project";

describe("multiProjectError", () => {
  it("accepts an empty database and a single project", () => {
    expect(multiProjectError([])).toBeNull();
    expect(multiProjectError([1])).toBeNull();
    expect(multiProjectError([1, 1, 1])).toBeNull();
  });

  it("refuses more than one distinct project and names them", () => {
    const error = multiProjectError([2, 1, 2]);
    expect(error).toContain("2 projects (1, 2)");
    expect(error).toContain("single-project database");
  });
});
