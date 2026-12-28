import { describe, expect, it } from "vitest";
import { convertWallTime, instantToZonedWall, zonedWallToInstant } from "@shared/zonedTime";

describe("agenda zoned time", () => {
  it("projects one meeting between Melbourne and London", () => {
    expect(convertWallTime("2026-08-14", "20:00", "Australia/Melbourne", "Europe/London")).toEqual({
      date: "2026-08-14",
      time: "11:00",
    });
  });

  it("moves the viewer date when the instant crosses midnight", () => {
    expect(convertWallTime("2026-08-14", "01:00", "Australia/Melbourne", "America/Chicago")).toEqual({
      date: "2026-08-13",
      time: "10:00",
    });
  });

  it("round-trips a wall time through its own zone", () => {
    const instant = zonedWallToInstant("2026-12-10", "18:35", "America/New_York");
    expect(instantToZonedWall(instant, "America/New_York")).toEqual({ date: "2026-12-10", time: "18:35" });
  });
});
