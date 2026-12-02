// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Feature, FeatureCollection, GeoJsonObject } from "geojson";
import { PathOptions, geoJSON } from "leaflet";

import { toSec } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";
import { FoxgloveMessages } from "@lichtblick/suite-base/types/FoxgloveMessages";

import { MapPanelMessage, NavSatFixMsg, NavSatFixStatus } from "./types";

export type GeoJsonMessage = MessageEvent<FoxgloveMessages["foxglove.GeoJSON"]>;

/**
 * @returns true if the message event status indicates there is a fix
 */
export function hasFix(ev: MessageEvent<NavSatFixMsg>): boolean {
  switch (ev.message.status?.status) {
    case NavSatFixStatus.STATUS_GBAS_FIX:
    case NavSatFixStatus.STATUS_SBAS_FIX:
    case NavSatFixStatus.STATUS_FIX:
      return true;
    case NavSatFixStatus.STATUS_NO_FIX:
    case undefined:
    default:
      return false;
  }
}

/**
 * Index range [start, end) of the events received within [currentTimeSec - decayTimeSec,
 * currentTimeSec]; `events` must be sorted by receive time. Events after the current time fall
 * outside the range, so a trail never shows positions not yet reached.
 */
export function decayTimeRange(
  events: readonly MessageEvent[],
  currentTimeSec: number,
  decayTimeSec: number,
): { start: number; end: number } {
  const startSec = currentTimeSec - decayTimeSec;
  return {
    start: firstIndexWhere(events, (event) => toSec(event.receiveTime) >= startSec),
    end: firstIndexWhere(events, (event) => toSec(event.receiveTime) > currentTimeSec),
  };
}

/** Binary search; `predicate` must be false for a prefix of `events` and true for the rest. */
function firstIndexWhere(
  events: readonly MessageEvent[],
  predicate: (event: MessageEvent) => boolean,
): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (predicate(events[mid]!)) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}

export function isGeoJSONMessage(msgEvent: MessageEvent): msgEvent is GeoJsonMessage {
  const datatype = msgEvent.schemaName;
  return (
    datatype === "foxglove_msgs/GeoJSON" ||
    datatype === "foxglove_msgs/msg/GeoJSON" ||
    datatype === "foxglove::GeoJSON" ||
    datatype === "foxglove.GeoJSON"
  );
}

/**
 * Verify that the message is either a GeoJSON message or a NavSatFix message with
 * finite latitude and longitude so we can actually display it.
 */
export function isValidMapMessage(msgEvent: MessageEvent): msgEvent is MapPanelMessage {
  if (isGeoJSONMessage(msgEvent)) {
    return true;
  }

  const message = msgEvent.message as Partial<NavSatFixMsg>;
  return (
    message.latitude != undefined &&
    isFinite(message.latitude) &&
    message.longitude != undefined &&
    isFinite(message.longitude)
  );
}

export function isSupportedSchema(schemaName: string): boolean {
  switch (schemaName) {
    case "sensor_msgs/NavSatFix":
    case "sensor_msgs/msg/NavSatFix":
    case "ros.sensor_msgs.NavSatFix":
    case "foxglove_msgs/LocationFix":
    case "foxglove_msgs/msg/LocationFix":
    case "foxglove.LocationFix":
    case "foxglove::LocationFix":
    case "foxglove_msgs/GeoJSON":
    case "foxglove_msgs/msg/GeoJSON":
    case "foxglove::GeoJSON":
    case "foxglove.GeoJSON":
      return true;
    default:
      return false;
  }
}

/**
 * Parse a geoJSON string into individual GeoJsonObjects, extracting the nonstandard
 * `style` property, if it exists.
 */
export function parseGeoJSON(json: string): Array<{ object: GeoJsonObject; style: PathOptions }> {
  try {
    const parsed = JSON.parse(json) as Parameters<typeof geoJSON>[0];
    const geoJsons = parsed ? (Array.isArray(parsed) ? parsed : [parsed]) : [];
    return geoJsons.flatMap((geoJson) => {
      switch (geoJson.type) {
        case "Feature": {
          const style: PathOptions = (geoJson as Feature).properties?.style ?? {};
          return { object: geoJson, style };
        }
        case "FeatureCollection":
          return ((geoJson as Partial<FeatureCollection>).features ?? []).map((feature) => {
            const style: PathOptions = feature.properties?.style ?? {};
            return { object: feature, style };
          });
        default:
          return { object: geoJson, style: {} };
      }
    });
  } catch (error) {
    console.error(error);
    return [];
  }
}
