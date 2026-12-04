// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { produce } from "immer";
import * as _ from "lodash-es";

import { filterMap } from "@lichtblick/den/collection";
import {
  SettingsTreeActionUpdatePayload,
  SettingsTreeFields,
  SettingsTreeNodes,
  Topic,
} from "@lichtblick/suite";
import { lineColors } from "@lichtblick/suite-base/util/plotColors";

import { TiandituTileStatus } from "./tianditu";

/** The "Tile layer" options; MapPanel has a layer for each value. */
const TILE_LAYER_OPTIONS = [
  { label: "Map", value: "map" },
  { label: "Satellite", value: "satellite" },
  { label: "Tianditu map", value: "tianditu-map" },
  { label: "Tianditu satellite", value: "tianditu-satellite" },
  { label: "Custom", value: "custom" },
] as const;

export type TileLayerName = (typeof TILE_LAYER_OPTIONS)[number]["value"];

export function isTiandituLayer(layer: string): boolean {
  return layer === "tianditu-map" || layer === "tianditu-satellite";
}

/** The browser's Tianditu key, and the problem keeping its tiles off the map, if any. */
export type TiandituKeyState = { key: string | undefined; problem: string | undefined };

/** Why the Tianditu tiles are missing, worded for both the map and the key field. */
export function tiandituKeyProblem(
  key: string | undefined,
  tileStatus: TiandituTileStatus,
): string | undefined {
  if (key == undefined) {
    return "Enter your Tianditu key in the panel settings to load the map tiles.";
  }
  if (tileStatus === "failed") {
    return "Tianditu tiles failed to load. Check the Tianditu key in the panel settings.";
  }
  return undefined;
}

// Persisted panel state
export type Config = {
  center?: { lat: number; lon: number };
  customTileUrl: string;
  disabledTopics: string[];
  followTopic: string;
  /**
   * Seconds before the current playback time, by receive time, whose NavSatFix points are drawn as
   * a trail, like the 3D panel's decay time; undefined or 0 draws no trail, leaving only the
   * current position marker. GeoJSON is exempt because it usually carries static map features that
   * are published once and would otherwise disappear.
   */
  decayTime?: number;
  layer: string;
  topicColors: Record<string, string>;
  zoomLevel?: number;
  maxNativeZoom?: number;
};

export function validateCustomUrl(url: string): Error | undefined {
  const placeholders = url.match(/\{.+?\}/g) ?? [];
  const validPlaceholders = ["{x}", "{y}", "{z}"];
  for (const placeholder of placeholders) {
    if (!validPlaceholders.includes(placeholder)) {
      return new Error(`Invalid placeholder ${placeholder}`);
    }
  }

  return undefined;
}

/**
 * The config after an edit in the settings tree, or `config` itself when the edit changes nothing.
 * A field is matched by its node as well as its name, since a topic's node is named after the
 * topic and may share a name with a General field.
 */
export function updateConfig(config: Config, update: SettingsTreeActionUpdatePayload): Config {
  const { input, value } = update;
  const [node, name, topicField] = update.path;
  if (name == undefined) {
    return config;
  }

  if (node === "topics") {
    const topic = name;
    if (input === "boolean") {
      return produce(config, (draft) => {
        draft.disabledTopics =
          value === true
            ? _.difference(draft.disabledTopics, [topic])
            : _.union(draft.disabledTopics, [topic]);
      });
    }
    if (topicField === "coloring") {
      return produce(config, (draft) => {
        if (value === "Custom") {
          draft.topicColors[topic] = lineColors[0]!;
        } else {
          delete draft.topicColors[topic];
        }
      });
    }
    if (topicField === "color" && input === "rgb" && value != undefined) {
      return produce(config, (draft) => {
        draft.topicColors[topic] = value;
      });
    }
    return config;
  }

  if (node !== "general") {
    return config;
  }
  if (name === "layer" && input === "select") {
    return { ...config, layer: String(value) };
  }
  if (name === "customTileUrl" && input === "string") {
    return { ...config, customTileUrl: String(value) };
  }
  if (name === "maxNativeZoom" && input === "select") {
    const zoom = parseInt(String(value));
    return { ...config, maxNativeZoom: isFinite(zoom) ? zoom : config.maxNativeZoom };
  }
  if (name === "followTopic" && input === "select") {
    return { ...config, followTopic: String(value) };
  }
  if (name === "decayTime" && input === "number") {
    return { ...config, decayTime: value };
  }
  return config;
}

function isGeoJSONSchema(schemaName: string) {
  switch (schemaName) {
    case "foxglove_msgs/GeoJSON":
    case "foxglove_msgs/msg/GeoJSON":
    case "foxglove::GeoJSON":
    case "foxglove.GeoJSON":
      return true;
    default:
      return false;
  }
}

export function buildSettingsTree(
  config: Config,
  eligibleTopics: Omit<Topic, "datatype">[],
  tianditu: TiandituKeyState,
): SettingsTreeNodes {
  const topics: SettingsTreeNodes = _.transform(
    eligibleTopics,
    (result, topic) => {
      const coloring = config.topicColors[topic.name];
      result[topic.name] = {
        label: topic.name,
        fields: {
          enabled: {
            label: "Enabled",
            input: "boolean",
            value: !config.disabledTopics.includes(topic.name),
          },
          coloring: {
            label: "Coloring",
            input: "select",
            value: coloring ? "Custom" : "Automatic",
            options: [
              { label: "Automatic", value: "Automatic" },
              { label: "Custom", value: "Custom" },
            ],
            help: isGeoJSONSchema(topic.schemaName)
              ? undefined
              : "Color of the topic's points. A foxglove.LocationFix point that carries its own color is drawn in that color instead.",
          },
          color: coloring
            ? {
                label: "Color",
                input: "rgb",
                value: coloring,
              }
            : undefined,
        },
      };
    },
    {} as SettingsTreeNodes,
  );

  const eligibleFollowTopicOptions = filterMap(eligibleTopics, (topic) =>
    config.disabledTopics.includes(topic.name) || isGeoJSONSchema(topic.schemaName)
      ? undefined
      : { label: topic.name, value: topic.name },
  );
  const followTopicOptions = [{ label: "Off", value: "" }, ...eligibleFollowTopicOptions];
  const generalSettings: SettingsTreeFields = {
    layer: {
      label: "Tile layer",
      input: "select",
      value: config.layer,
      options: [...TILE_LAYER_OPTIONS],
    },
  };

  if (isTiandituLayer(config.layer)) {
    generalSettings.tiandituKey = {
      label: "Tianditu key",
      input: "string",
      value: tianditu.key,
      placeholder: "Required",
      error: tianditu.problem,
      help: "Your Tianditu key. It is saved in this browser for every Map panel and is not saved with the layout.",
    };
  }

  // Only show the custom url input when the user selects the custom layer
  if (config.layer === "custom") {
    let error: string | undefined;
    if (config.customTileUrl.length > 0) {
      error = validateCustomUrl(config.customTileUrl)?.message;
    }

    generalSettings.customTileUrl = {
      label: "Custom map tile URL",
      input: "string",
      value: config.customTileUrl,
      error,
    };

    generalSettings.maxNativeZoom = {
      label: "Max tile level",
      input: "select",
      value: config.maxNativeZoom,
      options: [18, 19, 20, 21, 22, 23, 24].map((num) => {
        return { label: String(num), value: num };
      }),
      help: "Highest zoom supported by the custom map source. See https://leafletjs.com/examples/zoom-levels/ for more information.",
    };
  }

  generalSettings.followTopic = {
    label: "Follow topic",
    input: "select",
    value: config.followTopic,
    options: followTopicOptions,
  };

  generalSettings.decayTime = {
    label: "Decay time",
    input: "number",
    min: 0,
    step: 0.5,
    precision: 3,
    placeholder: "0 seconds",
    value: config.decayTime,
    help: "Draw a trail through the GPS points received within this many seconds before the current time. Leave empty or 0 to draw no trail. GeoJSON is not affected.",
  };

  const settings: SettingsTreeNodes = {
    general: {
      label: "General",
      fields: generalSettings,
    },
    topics: {
      label: "Topics",
      children: topics,
    },
  };

  return settings;
}
