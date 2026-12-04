// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  buildSettingsTree,
  Config,
  TiandituKeyState,
  tiandituKeyProblem,
  updateConfig,
} from "@lichtblick/suite-base/panels/Map/config";
import { lineColors } from "@lichtblick/suite-base/util/plotColors";

const NO_TIANDITU_KEY: TiandituKeyState = { key: undefined, problem: undefined };

describe("tiandituKeyProblem", () => {
  it("asks for a key, then for a check of the key once its tiles all fail", () => {
    expect(tiandituKeyProblem(undefined, "loading")).toMatch(/^Enter your Tianditu key/);
    expect(tiandituKeyProblem("mine", "failed")).toMatch(/^Tianditu tiles failed to load/);
    expect(tiandituKeyProblem("mine", "loading")).toBeUndefined();
    expect(tiandituKeyProblem("mine", "loaded")).toBeUndefined();
  });
});

describe("buildSettingsTree", () => {
  const baseConfig: Config = {
    customTileUrl: "",
    disabledTopics: [],
    followTopic: "",
    layer: "map",
    topicColors: {},
  };

  it("exposes decayTime as an empty number field by default", () => {
    const tree = buildSettingsTree(baseConfig, [], NO_TIANDITU_KEY);

    expect(tree.general?.fields?.decayTime).toMatchObject({
      label: "Decay time",
      input: "number",
      min: 0,
      placeholder: "0 seconds",
      value: undefined,
    });
  });

  it.each([
    "tianditu-map",
    "tianditu-satellite",
  ])("shows the Tianditu key only for the %s layer, with its problem as the error", (layer) => {
    expect(
      buildSettingsTree(baseConfig, [], NO_TIANDITU_KEY).general?.fields?.tiandituKey,
    ).toBeUndefined();

    const tree = buildSettingsTree({ ...baseConfig, layer }, [], {
      key: undefined,
      problem: "no key",
    });
    expect(tree.general?.fields?.layer).toMatchObject({
      options: expect.arrayContaining([expect.objectContaining({ value: layer })]),
    });
    expect(tree.general?.fields?.tiandituKey).toMatchObject({
      input: "string",
      value: undefined,
      error: "no key",
    });

    const withKey = buildSettingsTree({ ...baseConfig, layer }, [], {
      key: "mine",
      problem: undefined,
    });
    expect(withKey.general?.fields?.tiandituKey).toMatchObject({ value: "mine", error: undefined });
  });

  it.each([0, 30])("reflects a configured decayTime of %d", (decayTime) => {
    const tree = buildSettingsTree({ ...baseConfig, decayTime }, [], NO_TIANDITU_KEY);

    expect(tree.general?.fields?.decayTime?.value).toBe(decayTime);
  });

  it("explains that a point's own color overrides the topic coloring, except for GeoJSON", () => {
    const tree = buildSettingsTree(
      baseConfig,
      [
        { name: "/fix", schemaName: "foxglove.LocationFix" },
        { name: "/geojson", schemaName: "foxglove.GeoJSON" },
      ],
      NO_TIANDITU_KEY,
    );
    const coloringHelp = (topic: string) => tree.topics?.children?.[topic]?.fields?.coloring?.help;

    expect(coloringHelp("/fix")).toMatch(/LocationFix point that carries its own color/);
    expect(coloringHelp("/geojson")).toBeUndefined();
  });
});

describe("updateConfig", () => {
  const baseConfig: Config = {
    customTileUrl: "",
    disabledTopics: [],
    followTopic: "",
    layer: "map",
    topicColors: {},
  };

  it.each([
    "layer",
    "followTopic",
  ])("changes only the coloring of a topic named %s, not the General field of that name", (topic) => {
    const updated = updateConfig(baseConfig, {
      path: ["topics", topic, "coloring"],
      input: "select",
      value: "Custom",
    });

    expect(updated).toEqual({ ...baseConfig, topicColors: { [topic]: lineColors[0] } });
  });

  it("sets the tile layer from the General section", () => {
    const updated = updateConfig(baseConfig, {
      path: ["general", "layer"],
      input: "select",
      value: "satellite",
    });

    expect(updated).toEqual({ ...baseConfig, layer: "satellite" });
  });

  it("toggles a topic and leaves the config untouched for an unknown field", () => {
    const disabled = updateConfig(baseConfig, {
      path: ["topics", "/gps", "enabled"],
      input: "boolean",
      value: false,
    });
    expect(disabled.disabledTopics).toEqual(["/gps"]);

    const unknown = { path: ["general", "unknown"], input: "string", value: "x" } as const;
    expect(updateConfig(disabled, unknown)).toBe(disabled);
  });
});
