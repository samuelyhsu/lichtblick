/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LatLngBounds, LatLngExpression, Map as LeafMap, Point, latLng } from "leaflet";

import { NavTrailLayer } from "@lichtblick/suite-base/panels/Map/NavTrailLayer";
import { PointMarker } from "@lichtblick/suite-base/panels/Map/pointMarkers";
import { NavSatFixMsg } from "@lichtblick/suite-base/panels/Map/types";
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

  const eventAt = (longitude: number): MessageEvent<NavSatFixMsg> =>
    MessageEventBuilder.messageEvent<NavSatFixMsg>({ message: { latitude: 0.5, longitude } });

  const setup = (events: MessageEvent<NavSatFixMsg>[]) => {
    const onHover = jest.fn();
    const trail = new NavTrailLayer({
      map,
      bounds: new LatLngBounds([0, 0], [1, 1]),
      events,
      color: "#ff0000",
      hoverColor: "#aa0000",
      onHover,
    });
    const markers = () => trail.layer.getLayers() as PointMarker[];
    const shownEvents = () => markers().map((marker) => marker.messageEvent);
    return { trail, onHover, markers, shownEvents };
  };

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
});
