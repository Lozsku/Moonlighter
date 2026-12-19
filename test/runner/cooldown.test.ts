import { describe, expect, it } from "vitest";
import { PlanLimitError, abortableSleep, isPauseError, matchesLimit, parseResetTime, pauseDurationMs } from "../../src/runner/cooldown.js";

const now = new Date("2026-12-20T14:00:00");

describe("parseResetTime", () => {
  it("reads a 12-hour time", () => expect(parseResetTime("Limit reached, resets at 3:40 PM", now)).toEqual(new Date("2026-12-20T15:40:00")));
  it("reads a 24-hour time", () => expect(parseResetTime("usage limit; resets at 15:40", now)).toEqual(new Date("2026-12-20T15:40:00")));
  it("uses the next occurrence, tomorrow if today's has passed", () => {
    expect(parseResetTime("resets at 9:15 am", now)).toEqual(new Date("2026-12-21T09:15:00"));
    expect(parseResetTime("resets at 12:05 AM", now)).toEqual(new Date("2026-12-21T00:05:00"));
    expect(parseResetTime("resets at 12:30 PM", now)).toEqual(new Date("2026-12-21T12:30:00"));
  });
  it("accepts a bare hour with am/pm", () => expect(parseResetTime("resets at 5pm", now)).toEqual(new Date("2026-12-20T17:00:00")));
  it("returns undefined when there is nothing usable", () => {
    for (const text of ["no time here", "resets at 3", "resets at 25:00", "resets at 13:00 pm", "resets at 10:75"]) {
      expect(parseResetTime(text, now), text).toBeUndefined();
    }
  });
  it("does not mistake a following word for am/pm", () => expect(parseResetTime("resets at 3:40 and then", now)).toEqual(new Date("2026-12-21T03:40:00")));
});

describe("matchesLimit and PlanLimitError", () => {
  it("matches case-insensitive substrings", () => {
    expect(matchesLimit("You hit the Usage Limit", ["usage limit"])).toBe(true);
    expect(matchesLimit("boom", ["usage limit", ""])).toBe(false);
  });
  it("is recognised as a pause error", () => {
    const err = new PlanLimitError("x", now);
    expect(isPauseError(err)).toBe(true);
    expect(err.resumeAt).toBe(now);
    expect(isPauseError(new Error("x"))).toBe(false);
  });
});

describe("pauseDurationMs", () => {
  const deadline = new Date("2026-12-20T14:10:00");
  it("waits until the reset time plus two minutes", () => {
    const pause = { reason: "r", resumeAt: new Date("2026-12-20T14:30:00") };
    expect(pauseDurationMs(pause, now, 30, null)).toBe(32 * 60_000);
  });
  it("falls back to the cool-down minutes", () => expect(pauseDurationMs({ reason: "r", resumeAt: undefined }, now, 30, null)).toBe(30 * 60_000));
  it("never passes the deadline", () => expect(pauseDurationMs({ reason: "r", resumeAt: undefined }, now, 30, deadline)).toBe(10 * 60_000));
});

describe("abortableSleep", () => {
  it("resolves early when aborted", async () => {
    const controller = new AbortController();
    const began = Date.now();
    const sleeping = abortableSleep(60_000, controller.signal);
    controller.abort();
    await sleeping;
    expect(Date.now() - began).toBeLessThan(1000);
  });
  it("returns at once when already aborted and sleeps normally otherwise", async () => {
    const controller = new AbortController();
    controller.abort();
    await abortableSleep(60_000, controller.signal);
    await abortableSleep(5);
  });
});
