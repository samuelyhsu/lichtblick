// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { CircleMarker, FeatureGroup, LatLngExpression } from "leaflet";

import { POINT_MARKER_RADIUS } from "@lichtblick/suite-base/panels/Map/constants";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

import { NavSatFixMsg, PointStyle } from "./types";

/** Width in pixels of the ring a `PointStyle.outlineColor` draws. */
const OUTLINE_WEIGHT = 2;

/**
 * A marker for one NavSatFix message, which hover and click report. It keeps its own style, so a
 * layer can restyle a marker while it is hovered without losing the hover color.
 */
export class PointMarker extends CircleMarker {
  public messageEvent?: MessageEvent<NavSatFixMsg>;
  #pointStyle: PointStyle;
  #hovered = false;

  public constructor(latLng: LatLngExpression, pointStyle: PointStyle) {
    super(latLng, { radius: POINT_MARKER_RADIUS });
    this.#pointStyle = pointStyle;
    this.#applyStyle();
  }

  public setPointStyle(pointStyle: PointStyle): void {
    const current = this.#pointStyle;
    if (
      pointStyle.color === current.color &&
      pointStyle.hoverColor === current.hoverColor &&
      pointStyle.opacity === current.opacity &&
      pointStyle.outlineColor === current.outlineColor
    ) {
      return;
    }
    this.#pointStyle = pointStyle;
    this.#applyStyle();
  }

  public startHover(): void {
    this.#hovered = true;
    this.#applyStyle();
  }

  public endHover(): void {
    this.#hovered = false;
    this.#applyStyle();
  }

  #applyStyle(): void {
    const style = this.#pointStyle;
    const fillColor = this.#hovered ? style.hoverColor : style.color;
    this.setStyle({
      stroke: style.outlineColor != undefined,
      color: style.outlineColor ?? fillColor,
      weight: OUTLINE_WEIGHT,
      opacity: 1,
      fillColor,
      fillOpacity: style.opacity,
    });
  }
}

type PointInteractionArgs = {
  onHover?: (event: MessageEvent<NavSatFixMsg> | undefined) => void;
  onClick?: (event: MessageEvent<NavSatFixMsg>) => void;
};

/** What a layer that changes single markers of a bound layer has to report. */
export type PointInteractions = {
  /**
   * Call when a single marker is removed from the layer, which fires no mouseout and would
   * otherwise leave the hover pinned to a marker that no longer exists.
   */
  markerRemoved: (marker: PointMarker) => void;
  /** Call when a marker's `messageEvent` changed, so a hover on it reports the new event. */
  markerEventChanged: (marker: PointMarker) => void;
};

/**
 * Highlights the hovered PointMarker of `layer` and reports hovers and clicks on its markers.
 * Other layers in `layer`, like accuracy ellipses, are left alone.
 */
export function bindPointInteractions(
  layer: FeatureGroup,
  { onHover, onClick }: PointInteractionArgs,
): PointInteractions {
  // track the currently hovered marker to reset its style when hovering another
  let currentHoveredMarker: PointMarker | undefined;

  const clearHover = () => {
    if (currentHoveredMarker) {
      currentHoveredMarker.endHover();
      currentHoveredMarker = undefined;
      onHover?.(undefined);
    }
  };

  if (onHover) {
    layer.on("mouseover", (event) => {
      const marker = event.sourceTarget;
      if (!(marker instanceof PointMarker)) {
        return;
      }

      // Reset previous hovered marker if there is one
      if (currentHoveredMarker && currentHoveredMarker !== marker) {
        currentHoveredMarker.endHover();
      }

      // Set new marker as hovered
      currentHoveredMarker = marker;
      marker.startHover();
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
      const marker = event.sourceTarget;
      if (marker instanceof PointMarker && marker.messageEvent) {
        onClick(marker.messageEvent);
      }
    });
  }

  return {
    markerRemoved: (marker) => {
      if (currentHoveredMarker === marker) {
        clearHover();
      }
    },
    markerEventChanged: (marker) => {
      if (currentHoveredMarker === marker) {
        onHover?.(marker.messageEvent);
      }
    },
  };
}
