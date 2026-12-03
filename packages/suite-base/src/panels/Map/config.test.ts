// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { buildSettingsTree, Config } from "@lichtblick/suite-base/panels/Map/config";

describe("buildSettingsTree", () => {
  const baseConfig: Config = {
    customTileUrl: "",
    disabledTopics: [],
    followTopic: "",
    layer: "map",
    topicColors: {},
  };

  it("exposes decayTime as an empty number field by default", () => {
    const tree = buildSettingsTree(baseConfig, []);

    expect(tree.general?.fields?.decayTime).toMatchObject({
      label: "Decay time",
      input: "number",
      min: 0,
      placeholder: "0 seconds",
      value: undefined,
    });
  });

  it.each([0, 30])("reflects a configured decayTime of %d", (decayTime) => {
    const tree = buildSettingsTree({ ...baseConfig, decayTime }, []);

    expect(tree.general?.fields?.decayTime?.value).toBe(decayTime);
  });

  it("explains that a point's own color overrides the topic coloring, except for GeoJSON", () => {
    const tree = buildSettingsTree(baseConfig, [
      { name: "/fix", schemaName: "foxglove.LocationFix" },
      { name: "/geojson", schemaName: "foxglove.GeoJSON" },
    ]);
    const coloringHelp = (topic: string) => tree.topics?.children?.[topic]?.fields?.coloring?.help;

    expect(coloringHelp("/fix")).toMatch(/LocationFix point that carries its own color/);
    expect(coloringHelp("/geojson")).toBeUndefined();
  });
});
