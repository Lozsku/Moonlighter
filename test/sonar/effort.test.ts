import { describe, expect, it } from "vitest";
import { filePath, parseEffort } from "../../src/sonar/effort.js";

describe("parseEffort", () => {
  it.each([
    ["2h1min", 121],
    ["5min", 5],
    ["1h", 60],
    ["1d", 480],
    ["1d2h30min", 630],
    [undefined, null],
    ["", null],
    ["soon", null],
  ])("%s -> %s", (input, expected) => {
    expect(parseEffort(input)).toBe(expected);
  });
});

describe("filePath", () => {
  it("returns everything after the first colon", () => {
    expect(filePath("org_proj:src/app.py")).toBe("src/app.py");
    expect(filePath("a:b:c")).toBe("b:c");
    expect(filePath("nocolon")).toBe("nocolon");
  });
});
