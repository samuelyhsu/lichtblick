// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import tinycolor from "tinycolor2";

import { messagePointStyle } from "@lichtblick/suite-base/panels/Map/pointStyle";
import { NavSatFixMsg } from "@lichtblick/suite-base/panels/Map/types";

describe("messagePointStyle", () => {
  const withColor = (color: NavSatFixMsg["color"]): NavSatFixMsg => ({
    latitude: 0,
    longitude: 0,
    color,
  });

  it("draws the point in the message color with its alpha as the opacity", () => {
    const style = messagePointStyle(withColor({ r: 0.9, g: 0.2, b: 0.2, a: 0.5 }));

    expect(style).toMatchObject({ color: "#e63333", opacity: 0.5 });
  });

  it.each([
    ["no color", undefined],
    ["a null color, as protobuf decodes an unset one", null],
    ["a fully transparent color", { r: 1, g: 0, b: 0, a: 0 }],
    ["a color without a numeric alpha", { r: 1, g: 0, b: 0, a: NaN }],
    ["a color with a non-numeric channel", { r: NaN, g: 0, b: 0, a: 1 }],
  ])("gives no style for %s", (_description, color) => {
    expect(messagePointStyle(withColor(color))).toBeUndefined();
  });

  it("clamps channels and alpha into [0, 1]", () => {
    const style = messagePointStyle(withColor({ r: 2, g: -1, b: 1, a: 3 }));

    expect(style).toMatchObject({ color: "#ff00ff", opacity: 1 });
  });

  it("hovers in a darker shade of the color", () => {
    const style = messagePointStyle(withColor({ r: 0.1, g: 0.7, b: 0.2, a: 1 }))!;

    expect(tinycolor(style.hoverColor).getBrightness()).toBeLessThan(
      tinycolor(style.color).getBrightness(),
    );
  });

  it("hovers in a lighter shade of a color too dark to darken", () => {
    const style = messagePointStyle(withColor({ r: 0, g: 0, b: 0, a: 1 }))!;

    expect(tinycolor(style.hoverColor).getBrightness()).toBeGreaterThan(
      tinycolor(style.color).getBrightness(),
    );
  });
});
