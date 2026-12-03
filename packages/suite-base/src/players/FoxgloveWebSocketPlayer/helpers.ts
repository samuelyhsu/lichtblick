// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { StatusLevel } from "@foxglove/ws-protocol";

import { PlayerAlert } from "@lichtblick/suite-base/players/types";

export function dataTypeToFullName(dataType: string): string {
  const parts = dataType.split("/");
  if (parts.length === 2) {
    return `${parts[0]}/msg/${parts[1]}`;
  }
  return dataType;
}

/**
 * Alert id of the server status with this id. Its prefix and that of `textStatusAlertId()` keep a
 * server status from replacing one of the player's own alerts or a status of the other kind.
 */
export function serverStatusAlertId(statusId: string): string {
  return `status:${statusId}`;
}

/** Alert id of a server status without an id, which only its text tells apart. */
export function textStatusAlertId(message: string): string {
  return `status-text:${message}`;
}

export function statusLevelToAlertSeverity(level: StatusLevel): PlayerAlert["severity"] {
  if (level === StatusLevel.INFO) {
    return "info";
  } else if (level === StatusLevel.WARNING) {
    return "warn";
  } else {
    return "error";
  }
}
