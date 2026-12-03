// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
import { FeatureGroup, Ellipse } from "leaflet";

import "leaflet-ellipse";
import { getAccuracy } from "./getAccuracy";
import { bindPointInteractions, PointMarker } from "./pointMarkers";
import { messagePointStyle } from "./pointStyle";
import { FilteredPointLayerArgs } from "./types";

/**
 * Create a leaflet LayerGroup with the current-position points. A point in its message's own color
 * gets a ring in the darker shade of that color, since its trail points share the color.
 */
function FilteredPointLayer(args: FilteredPointLayerArgs): FeatureGroup {
  const { navSatMessageEvents: points, bounds, map } = args;

  const markersLayer = new FeatureGroup();

  const localBounds = bounds;

  // track which pixels have been used
  const sparse2d: (boolean | undefined)[][] = [];

  for (const messageEvent of points) {
    const lat = messageEvent.message.latitude;
    const lon = messageEvent.message.longitude;

    // if the point is outside the bounds, we don't include it
    if (!localBounds.contains([lat, lon])) {
      continue;
    }

    // get the integer pixel coordinate of the lat/lon and ignore pixels we already have
    const pixelPoint = map.latLngToContainerPoint([lat, lon]);
    const x = Math.trunc(pixelPoint.x);
    const y = Math.trunc(pixelPoint.y);
    if (sparse2d[x]?.[y] === true) {
      continue;
    }

    (sparse2d[x] = sparse2d[x] ?? [])[y] = true;

    const messageStyle = messagePointStyle(messageEvent.message);
    const style = messageStyle
      ? { ...messageStyle, outlineColor: messageStyle.hoverColor }
      : args.fallbackStyle;
    const marker = new PointMarker([lat, lon], style);
    marker.messageEvent = messageEvent;
    marker.addTo(markersLayer);

    if (args.showAccuracy === true) {
      const accuracy = getAccuracy(messageEvent.message);
      if (accuracy != undefined) {
        const accuracyMarker = new Ellipse([lat, lon], accuracy.radii, accuracy.tilt, {
          color: style.color,
          fillOpacity: 0.2 * style.opacity,
          stroke: false,
        });
        accuracyMarker.addTo(markersLayer);
      }
    }
  }

  bindPointInteractions(markersLayer, {
    onHover: args.onHover,
    onClick: args.onClick,
  });

  return markersLayer;
}

export default FilteredPointLayer;
