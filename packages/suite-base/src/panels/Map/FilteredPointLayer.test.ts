/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { CircleMarker, LatLngBounds, Map as LeafMap, Point } from "leaflet";

import FilteredPointLayer from "@lichtblick/suite-base/panels/Map/FilteredPointLayer";
import { messagePointStyle } from "@lichtblick/suite-base/panels/Map/pointStyle";
import { NavSatFixMsg, PointStyle } from "@lichtblick/suite-base/panels/Map/types";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

describe("FilteredPointLayer", () => {
  const map = { latLngToContainerPoint: () => new Point(0, 0) } as unknown as LeafMap;
  const fallbackStyle: PointStyle = { color: "#ff0000", hoverColor: "#aa0000", opacity: 1 };
  const event = MessageEventBuilder.messageEvent<NavSatFixMsg>({
    message: { latitude: 0, longitude: 0 },
  });
  const coloredEvent = MessageEventBuilder.messageEvent<NavSatFixMsg>({
    message: { latitude: 0, longitude: 0, color: { r: 0.9, g: 0.6, b: 0.1, a: 0.5 } },
  });

  const setup = (navSatMessageEvents: MessageEvent<NavSatFixMsg>[] = [event]) => {
    const onHover = jest.fn();
    const layer = FilteredPointLayer({
      map,
      bounds: new LatLngBounds([-1, -1], [1, 1]),
      fallbackStyle,
      navSatMessageEvents,
      onHover,
    });
    const marker = layer.getLayers()[0] as CircleMarker;
    return { layer, marker, onHover };
  };

  it("clears the hover when the layer is removed while a marker is hovered", () => {
    // GIVEN a point layer whose only marker is hovered
    const { layer, onHover } = setup();
    layer.getLayers()[0]!.fire("mouseover", undefined, true);
    expect(onHover).toHaveBeenLastCalledWith(event);

    // WHEN the layer is removed from the map (Leaflet fires "remove", but no mouseout)
    layer.fire("remove");

    // THEN the hover is cleared
    expect(onHover).toHaveBeenLastCalledWith(undefined);
  });

  it("does not report a hover change when a layer without a hovered marker is removed", () => {
    // GIVEN a point layer that is not hovered
    const { layer, onHover } = setup();

    // WHEN the layer is removed from the map
    layer.fire("remove");

    // THEN no hover change is reported
    expect(onHover).not.toHaveBeenCalled();
  });

  it("draws a point without a message color in the fallback style, without a ring", () => {
    const { marker } = setup([event]);

    expect(marker.options).toMatchObject({ stroke: false, fillColor: "#ff0000", fillOpacity: 1 });
  });

  it("draws a point in its message color, ringed in its hover shade, and hovers it in that shade", () => {
    // The ring tells the current position from the trail points of the same color.
    const style = messagePointStyle(coloredEvent.message)!;
    const ring = { stroke: true, color: style.hoverColor, opacity: 1 };
    const { marker } = setup([coloredEvent]);
    expect(marker.options).toMatchObject({
      ...ring,
      fillColor: style.color,
      fillOpacity: style.opacity,
    });

    marker.fire("mouseover", undefined, true);
    expect(marker.options).toMatchObject({
      ...ring,
      fillColor: style.hoverColor,
      fillOpacity: style.opacity,
    });

    marker.fire("mouseout", undefined, true);
    expect(marker.options).toMatchObject({ ...ring, fillColor: style.color });
  });
});
