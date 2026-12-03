// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { onlyLastByTopicMessageExcept } from "./SceneExtension";

describe("onlyLastByTopicMessageExcept", () => {
  const eventOn = (topic: string, sec: number) =>
    MessageEventBuilder.messageEvent({ topic, receiveTime: { sec, nsec: 0 } });

  it("keeps every message of the selected topics and the last of the others", () => {
    const a1 = eventOn("/a", 1);
    const b1 = eventOn("/b", 1);
    const a2 = eventOn("/a", 2);
    const b2 = eventOn("/b", 2);

    const result = onlyLastByTopicMessageExcept([a1, b1, a2, b2], (topic) => topic === "/a");

    expect(result).toEqual([a1, a2, b2]);
  });

  it("returns an empty queue unchanged", () => {
    expect(onlyLastByTopicMessageExcept([], () => true)).toEqual([]);
  });
});
