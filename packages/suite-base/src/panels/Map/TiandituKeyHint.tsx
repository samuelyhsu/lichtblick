// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Typography } from "@mui/material";

import { useStyles } from "./TiandituKeyHint.style";

/** Tells the user, over the map, why the Tianditu tiles are missing. */
export function TiandituKeyHint({ problem }: { problem: string }): React.JSX.Element {
  const { classes } = useStyles();
  return (
    <div className={classes.overlay}>
      <Typography variant="body2" className={classes.notice}>
        {problem}
      </Typography>
    </div>
  );
}
