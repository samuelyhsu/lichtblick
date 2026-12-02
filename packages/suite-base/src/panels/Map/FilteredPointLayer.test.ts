/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LatLngBounds, Map as LeafMap, Point } from "leaflet";

import FilteredPointLayer from "@lichtblick/suite-base/panels/Map/FilteredPointLayer";
import { NavSatFixMsg } from "@lichtblick/suite-base/panels/Map/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

describe("FilteredPointLayer", () => {
  const map = { latLngToContainerPoint: () => new Point(0, 0) } as unknown as LeafMap;
  const event = MessageEventBuilder.messageEvent<NavSatFixMsg>({
    message: { latitude: 0, longitude: 0 },
  });

  const setup = () => {
    const onHover = jest.fn();
    const layer = FilteredPointLayer({
      map,
      bounds: new LatLngBounds([-1, -1], [1, 1]),
      color: "#ff0000",
      hoverColor: "#aa0000",
      navSatMessageEvents: [event],
      onHover,
    });
    return { layer, onHover };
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
});
