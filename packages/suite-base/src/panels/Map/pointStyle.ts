// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";
import tinycolor from "tinycolor2";

import { NavSatFixMsg, PointStyle } from "./types";

/**
 * A darker shade of `color` for its hovered point, like `darkColor()` of the topic colors. A color
 * too dark to darken by the full amount gets a lighter shade instead, so the hovered point still
 * stands out.
 */
function hoverColorOf(color: string): string {
  const shade = tinycolor(color);
  return (shade.toHsl().l >= 0.3 ? shade.darken(30) : shade.lighten(30)).toHexString();
}

/**
 * The style a message's own color gives its point, or undefined when it has none. A color with an
 * alpha of 0 counts as none because it would hide the point, and so does one with a channel that
 * is not a finite number.
 */
export function messagePointStyle(message: NavSatFixMsg): PointStyle | undefined {
  const { color } = message;
  if (color == undefined || !(color.a > 0)) {
    return undefined;
  }
  const { r, g, b, a } = color;
  if (![r, g, b].every(Number.isFinite)) {
    return undefined;
  }
  // tinycolor would read a channel above 1 as a 0-255 value.
  const cssColor = tinycolor
    .fromRatio({ r: _.clamp(r, 0, 1), g: _.clamp(g, 0, 1), b: _.clamp(b, 0, 1) })
    .toHexString();
  return { color: cssColor, hoverColor: hoverColorOf(cssColor), opacity: Math.min(a, 1) };
}
