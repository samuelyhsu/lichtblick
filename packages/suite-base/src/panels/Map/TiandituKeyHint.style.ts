// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { makeStyles } from "tss-react/mui";

export const useStyles = makeStyles()((theme) => ({
  // Above Leaflet's panes and controls, letting the pointer through to the map.
  overlay: {
    position: "absolute",
    inset: 0,
    zIndex: 1000,
    pointerEvents: "none",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing(2),
  },
  // A background of its own keeps the text readable over the map's fixed light gray, which shows
  // while there are no tiles, in the dark theme too.
  notice: {
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.text.primary,
    padding: theme.spacing(1, 1.5),
    borderRadius: theme.shape.borderRadius,
    boxShadow: theme.shadows[2],
    textAlign: "center",
  },
}));
