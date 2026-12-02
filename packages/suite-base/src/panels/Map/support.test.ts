// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { decayTimeRange } from "@lichtblick/suite-base/panels/Map/support";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

describe("decayTimeRange", () => {
  const eventAt = (sec: number, nsec = 0) =>
    MessageEventBuilder.messageEvent({ receiveTime: { sec, nsec } });

  it("covers the events inside the window, including both boundaries", () => {
    const events = [eventAt(5), eventAt(7), eventAt(8), eventAt(10)];

    const range = decayTimeRange(events, 10, 3);

    expect(range).toEqual({ start: 1, end: 4 });
  });

  it("stops before events received after the current time", () => {
    const events = [eventAt(9), eventAt(10, 1), eventAt(12)];

    const range = decayTimeRange(events, 10, 5);

    expect(range).toEqual({ start: 0, end: 1 });
  });

  it("supports fractional decay times", () => {
    const events = [eventAt(9, 400_000_000), eventAt(9, 600_000_000)];

    const range = decayTimeRange(events, 10, 0.5);

    expect(range).toEqual({ start: 1, end: 2 });
  });

  it("returns an empty range when nothing falls inside the window", () => {
    const events = [eventAt(1), eventAt(2)];

    const range = decayTimeRange(events, 10, 1);

    expect(range.end - range.start).toBe(0);
  });

  it("returns an empty range for no events", () => {
    expect(decayTimeRange([], 10, 1)).toEqual({ start: 0, end: 0 });
  });
});
