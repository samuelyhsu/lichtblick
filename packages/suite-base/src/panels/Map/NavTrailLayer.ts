// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { FeatureGroup, LatLngBounds, Map as LeafMap, PathOptions } from "leaflet";

import { POINT_MARKER_RADIUS } from "@lichtblick/suite-base/panels/Map/constants";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

import { bindPointInteractions, PointMarker } from "./pointMarkers";
import { NavSatFixMsg } from "./types";

export type NavTrailLayerArgs = {
  map: LeafMap;
  /** Events outside these bounds get no marker. */
  bounds: LatLngBounds;
  /** Sorted by receive time; `setRange()` indexes into it. */
  events: readonly MessageEvent<NavSatFixMsg>[];
  color: string;
  hoverColor: string;
  onHover?: (event: MessageEvent<NavSatFixMsg> | undefined) => void;
  onClick?: (event: MessageEvent<NavSatFixMsg>) => void;
};

/** The events of the range that fall on one screen pixel, which share a single marker. */
type PixelCell = {
  marker: PointMarker;
  indices: Set<number>;
};

/**
 * A topic's NavSatFix trail: one marker per occupied pixel for the events in an index range of
 * `events`. Moving the range only adds and removes the markers of the events entering and leaving
 * it, so playback costs as much as the change, and a marker under the cursor stays in place to
 * keep its hover and receive its click.
 */
export class NavTrailLayer {
  public readonly layer = new FeatureGroup();

  readonly #args: NavTrailLayerArgs;
  readonly #defaultStyle: PathOptions;
  readonly #forgetHover: (marker: PointMarker) => void;
  readonly #cells = new Map<string, PixelCell>();
  /** The pixel cell of each in-range event inside the bounds. */
  readonly #cellKeyByIndex = new Map<number, string>();
  #start = 0;
  #end = 0;

  public constructor(args: NavTrailLayerArgs) {
    this.#args = args;
    this.#defaultStyle = { stroke: false, color: args.color, fillOpacity: 1 };
    this.#forgetHover = bindPointInteractions(this.layer, {
      defaultStyle: this.#defaultStyle,
      hoverColor: args.hoverColor,
      onHover: args.onHover,
      onClick: args.onClick,
    });
  }

  /** Shows the events with indices in [start, end). */
  public setRange(start: number, end: number): void {
    const prevStart = this.#start;
    const prevEnd = this.#end;
    this.#start = start;
    this.#end = end;
    if (start >= prevEnd || end <= prevStart) {
      this.#removeIndices(prevStart, prevEnd);
      this.#addIndices(start, end);
      return;
    }
    this.#removeIndices(prevStart, start);
    this.#removeIndices(end, prevEnd);
    this.#addIndices(start, prevStart);
    this.#addIndices(prevEnd, end);
  }

  #addIndices(from: number, to: number): void {
    const { map, bounds, events } = this.#args;
    for (let index = from; index < to; index++) {
      const event = events[index]!;
      const { latitude, longitude } = event.message;
      if (!bounds.contains([latitude, longitude])) {
        continue;
      }
      const pixel = map.latLngToContainerPoint([latitude, longitude]);
      const key = `${Math.trunc(pixel.x)},${Math.trunc(pixel.y)}`;
      this.#cellKeyByIndex.set(index, key);

      const cell = this.#cells.get(key);
      if (cell) {
        cell.indices.add(index);
        continue;
      }
      const marker = new PointMarker([latitude, longitude], {
        ...this.#defaultStyle,
        radius: POINT_MARKER_RADIUS,
      });
      marker.messageEvent = event;
      marker.addTo(this.layer);
      // Keep the trail under the current-position markers drawn by other layers.
      marker.bringToBack();
      this.#cells.set(key, { marker, indices: new Set([index]) });
    }
  }

  #removeIndices(from: number, to: number): void {
    const { events } = this.#args;
    for (let index = from; index < to; index++) {
      const key = this.#cellKeyByIndex.get(index);
      if (key == undefined) {
        continue;
      }
      this.#cellKeyByIndex.delete(index);
      const cell = this.#cells.get(key)!;
      cell.indices.delete(index);

      const [nextIndex] = cell.indices;
      if (nextIndex == undefined) {
        this.#forgetHover(cell.marker);
        this.layer.removeLayer(cell.marker);
        this.#cells.delete(key);
      } else if (cell.marker.messageEvent === events[index]) {
        // The marker stays for the events left on its pixel and now stands for one of them.
        const nextEvent = events[nextIndex]!;
        cell.marker.messageEvent = nextEvent;
        cell.marker.setLatLng([nextEvent.message.latitude, nextEvent.message.longitude]);
      }
    }
  }
}
