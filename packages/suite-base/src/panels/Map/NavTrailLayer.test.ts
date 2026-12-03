/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LatLngBounds, LatLngExpression, Map as LeafMap, Point, latLng } from "leaflet";

import { NavTrailLayer } from "@lichtblick/suite-base/panels/Map/NavTrailLayer";
import { PointMarker } from "@lichtblick/suite-base/panels/Map/pointMarkers";
import { messagePointStyle } from "@lichtblick/suite-base/panels/Map/pointStyle";
import { NavSatFixMsg, PointStyle } from "@lichtblick/suite-base/panels/Map/types";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

describe("NavTrailLayer", () => {
  // One pixel per 0.01 degree, so points 0.001 degree apart share a pixel.
  const map = {
    latLngToContainerPoint: (position: LatLngExpression) => {
      const { lat, lng } = latLng(position);
      return new Point(lng * 100, lat * 100);
    },
  } as unknown as LeafMap;

  const fallbackStyle: PointStyle = { color: "#ff0000", hoverColor: "#aa0000", opacity: 1 };
  const GREEN = { r: 0.1, g: 0.7, b: 0.2, a: 0.8 };
  const BLUE = { r: 0.2, g: 0.5, b: 0.9, a: 1 };

  const eventAt = (longitude: number, color?: NavSatFixMsg["color"]): MessageEvent<NavSatFixMsg> =>
    MessageEventBuilder.messageEvent<NavSatFixMsg>({
      message: { latitude: 0.5, longitude, color },
    });

  const setup = (events: MessageEvent<NavSatFixMsg>[]) => {
    const onHover = jest.fn();
    const trail = new NavTrailLayer({
      map,
      bounds: new LatLngBounds([0, 0], [1, 1]),
      events,
      fallbackStyle,
      onHover,
    });
    const markers = () => trail.layer.getLayers() as PointMarker[];
    const shownEvents = () => markers().map((marker) => marker.messageEvent);
    const drawnStyles = () =>
      markers().map(({ options }) => ({ color: options.fillColor, opacity: options.fillOpacity }));
    return { trail, onHover, markers, shownEvents, drawnStyles };
  };

  const drawnAs = (style: PointStyle) => ({ color: style.color, opacity: style.opacity });

  it("shows a marker for each event in the range", () => {
    const events = [eventAt(0.1), eventAt(0.2), eventAt(0.3), eventAt(0.4)];
    const { trail, shownEvents } = setup(events);

    trail.setRange(1, 3);

    expect(shownEvents()).toEqual([events[1], events[2]]);
  });

  it("keeps the markers that stay in a moving range", () => {
    const events = [eventAt(0.1), eventAt(0.2), eventAt(0.3), eventAt(0.4)];
    const { trail, markers, shownEvents } = setup(events);
    trail.setRange(0, 3);
    const markerOfEvent2 = markers()[2];

    trail.setRange(1, 4);

    expect(shownEvents()).toEqual([events[1], events[2], events[3]]);
    expect(markers()).toContain(markerOfEvent2);
  });

  it("replaces every marker when the range jumps past its previous end", () => {
    const events = [eventAt(0.1), eventAt(0.2), eventAt(0.3), eventAt(0.4)];
    const { trail, shownEvents } = setup(events);
    trail.setRange(0, 2);

    trail.setRange(2, 4);

    expect(shownEvents()).toEqual([events[2], events[3]]);
  });

  it("keeps one marker for a pixel while any of its events is in the range", () => {
    const events = [eventAt(0.101), eventAt(0.102), eventAt(0.3)];
    const { trail, markers, shownEvents } = setup(events);

    trail.setRange(0, 3);
    expect(shownEvents()).toEqual([events[0], events[2]]);
    const sharedMarker = markers()[0];

    trail.setRange(1, 3);
    expect(markers()[0]).toBe(sharedMarker);
    expect(shownEvents()).toEqual([events[1], events[2]]);

    trail.setRange(2, 3);
    expect(shownEvents()).toEqual([events[2]]);
  });

  it("shows no marker for events outside the bounds", () => {
    const events = [eventAt(0.1), eventAt(1.5)];
    const { trail, shownEvents } = setup(events);

    trail.setRange(0, 2);

    expect(shownEvents()).toEqual([events[0]]);
  });

  it("clears the hover when the hovered marker leaves the range", () => {
    const events = [eventAt(0.1), eventAt(0.2)];
    const { trail, onHover, markers } = setup(events);
    trail.setRange(0, 2);
    markers()[0]!.fire("mouseover", undefined, true);
    expect(onHover).toHaveBeenLastCalledWith(events[0]);

    trail.setRange(1, 2);

    expect(onHover).toHaveBeenLastCalledWith(undefined);
  });

  it("draws an event in its message color and one without a color in the fallback style", () => {
    const events = [eventAt(0.1, GREEN), eventAt(0.2)];
    const { trail, drawnStyles } = setup(events);

    trail.setRange(0, 2);

    expect(drawnStyles()).toEqual([
      drawnAs(messagePointStyle(events[0]!.message)!),
      drawnAs(fallbackStyle),
    ]);
  });

  it("recolors a shared marker when it comes to stand for another event of its pixel", () => {
    // GIVEN a pixel with a green, a blue and an uncolored event, shown by the green one
    const events = [eventAt(0.101, GREEN), eventAt(0.102, BLUE), eventAt(0.103)];
    const { trail, drawnStyles } = setup(events);
    trail.setRange(0, 3);
    expect(drawnStyles()).toEqual([drawnAs(messagePointStyle(events[0]!.message)!)]);

    // WHEN the green event leaves the range
    trail.setRange(1, 3);

    // THEN the marker takes the color of the blue event it now stands for
    expect(drawnStyles()).toEqual([drawnAs(messagePointStyle(events[1]!.message)!)]);

    // WHEN the blue event leaves as well
    trail.setRange(2, 3);

    // THEN the marker falls back to the style of the uncolored event
    expect(drawnStyles()).toEqual([drawnAs(fallbackStyle)]);
  });

  it("keeps a hovered shared marker highlighted and reported as its new event", () => {
    // GIVEN a hovered pixel with a green and a blue event, shown by the green one
    const events = [eventAt(0.101, GREEN), eventAt(0.102, BLUE)];
    const { trail, onHover, markers } = setup(events);
    trail.setRange(0, 2);
    const marker = markers()[0]!;
    marker.fire("mouseover", undefined, true);
    expect(onHover).toHaveBeenLastCalledWith(events[0]);

    // WHEN the green event leaves the range
    trail.setRange(1, 2);

    // THEN the hover shows and reports the blue event
    expect(marker.options.fillColor).toBe(messagePointStyle(events[1]!.message)!.hoverColor);
    expect(onHover).toHaveBeenLastCalledWith(events[1]);

    marker.fire("mouseout", undefined, true);
    expect(marker.options.fillColor).toBe(messagePointStyle(events[1]!.message)!.color);
  });

  it("does not report a hover when a marker that is not hovered changes its event", () => {
    const events = [eventAt(0.101, GREEN), eventAt(0.102, BLUE)];
    const { trail, onHover } = setup(events);
    trail.setRange(0, 2);

    trail.setRange(1, 2);

    expect(onHover).not.toHaveBeenCalled();
  });
});
