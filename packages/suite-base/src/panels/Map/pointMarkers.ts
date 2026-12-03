// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { CircleMarker, FeatureGroup, PathOptions } from "leaflet";

import { MessageEvent } from "@lichtblick/suite-base/players/types";

import { NavSatFixMsg } from "./types";

/** A marker for one NavSatFix message, which hover and click report. */
export class PointMarker extends CircleMarker {
  public messageEvent?: MessageEvent<NavSatFixMsg>;
}

type PointInteractionArgs = {
  /** The style a marker returns to when it is no longer hovered. */
  defaultStyle: PathOptions;
  hoverColor: string;
  onHover?: (event: MessageEvent<NavSatFixMsg> | undefined) => void;
  onClick?: (event: MessageEvent<NavSatFixMsg>) => void;
};

/**
 * Highlights the hovered PointMarker of `layer` and reports hovers and clicks on its markers.
 * @returns A function to call when a single marker is removed from `layer`, which fires no mouseout
 *   and would otherwise leave the hover pinned to a marker that no longer exists.
 */
export function bindPointInteractions(
  layer: FeatureGroup,
  { defaultStyle, hoverColor, onHover, onClick }: PointInteractionArgs,
): (marker: PointMarker) => void {
  // track the currently hovered marker to reset its style when hovering another
  let currentHoveredMarker: PointMarker | undefined;

  const clearHover = () => {
    if (currentHoveredMarker) {
      currentHoveredMarker.setStyle(defaultStyle);
      currentHoveredMarker = undefined;
      onHover?.(undefined);
    }
  };

  if (onHover) {
    layer.on("mouseover", (event) => {
      const marker = event.sourceTarget as PointMarker;

      // Reset previous hovered marker if there is one
      if (currentHoveredMarker && currentHoveredMarker !== marker) {
        currentHoveredMarker.setStyle(defaultStyle);
      }

      // Set new marker as hovered
      currentHoveredMarker = marker;
      marker.setStyle({ color: hoverColor });
      marker.bringToFront();
      onHover(marker.messageEvent);
    });
    layer.on("mouseout", (event) => {
      // Only reset if this is the currently hovered marker
      if (currentHoveredMarker === event.sourceTarget) {
        clearHover();
      }
    });

    // Handle case when mouse leaves the entire layer group
    layer.on("mouseleave", clearHover);

    // Removing the layer removes its markers without a mouseout.
    layer.on("remove", clearHover);
  }
  if (onClick) {
    layer.on("click", (event) => {
      const marker = event.sourceTarget as PointMarker;
      if (marker.messageEvent) {
        onClick(marker.messageEvent);
      }
    });
  }

  return (marker) => {
    if (currentHoveredMarker === marker) {
      clearHover();
    }
  };
}
