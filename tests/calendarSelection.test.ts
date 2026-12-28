import { describe, expect, it } from "vitest";
import { filterCalendarSelection } from "../src/features/calendar/calendarSelection";

describe("calendar selection", () => {
  const events = [
    { source_id: "personal", event_id: "a" },
    { source_id: "shared", event_id: "b" },
    { source_id: "google", event_id: "c" },
  ];
  it("shows no events after the last calendar is unchecked", () => {
    expect(filterCalendarSelection(events, [])).toEqual([]);
  });
  it("combines selected calendars without duplicating or changing their occurrences", () => {
    expect(filterCalendarSelection(events, ["personal", "shared", "google"])).toEqual(events);
    expect(filterCalendarSelection(events, ["shared", "shared"])).toEqual([events[1]]);
    expect(events).toHaveLength(3);
  });
});
