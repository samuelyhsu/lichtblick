// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { RemoveStatusMessages, StatusLevel, StatusMessage } from "@foxglove/ws-protocol";

import FoxgloveWebSocketPlayer from "@lichtblick/suite-base/players/FoxgloveWebSocketPlayer";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { PlayerAlert } from "@lichtblick/suite-base/players/types";

type MockHandler = (event: unknown) => void;
/** The player's connection to the server, through which a test delivers server messages. */
type MockClient = { emit: (name: string, event?: unknown) => void };
const mockClients: MockClient[] = [];

jest.mock("@foxglove/ws-protocol", () => {
  const actual = jest.requireActual("@foxglove/ws-protocol");
  class MockFoxgloveClient {
    public static SUPPORTED_SUBPROTOCOL = actual.FoxgloveClient.SUPPORTED_SUBPROTOCOL;
    readonly #handlers = new Map<string, MockHandler[]>();

    public constructor() {
      mockClients.push(this);
    }

    public on(name: string, handler: MockHandler): void {
      this.#handlers.set(name, [...(this.#handlers.get(name) ?? []), handler]);
    }

    public emit(name: string, event?: unknown): void {
      for (const handler of this.#handlers.get(name) ?? []) {
        handler(event);
      }
    }

    public close(): void {}
  }
  return { ...actual, FoxgloveClient: MockFoxgloveClient };
});

/** The console calls the player makes for every server status and every alert it raises. */
function isExpectedLog([first]: unknown[]): boolean {
  return (
    first === "Player alert" ||
    (typeof first === "string" && first.startsWith("FoxgloveWebSocket: "))
  );
}

describe("FoxgloveWebSocketPlayer server status", () => {
  // Node 20 only has a global WebSocket behind a flag, so it is replaced rather than spied on.
  const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  let player: FoxgloveWebSocketPlayer | undefined;

  beforeEach(() => {
    mockClients.length = 0;
    // The mocked client never uses the socket the player opens for it.
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: jest.fn(() => ({})),
    });
  });

  afterEach(() => {
    player?.close();
    player = undefined;
    if (originalWebSocket) {
      Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
    } else {
      delete (globalThis as { WebSocket?: unknown }).WebSocket;
    }

    const consoleMocks = [console.error, console.warn] as jest.Mock[];
    const unexpectedLogs = consoleMocks.flatMap((mock) =>
      mock.mock.calls.filter((args: unknown[]) => !isExpectedLog(args)),
    );
    for (const mock of consoleMocks) {
      mock.mockClear();
    }
    if (unexpectedLogs.length > 0) {
      throw new Error(`Unexpected console calls: ${JSON.stringify(unexpectedLogs)}`);
    }
  });

  /** A connected player and the alerts of the player state it emits last. */
  const setup = async () => {
    player = new FoxgloveWebSocketPlayer({
      url: "ws://localhost:8765",
      metricsCollector: new NoopMetricsCollector(),
      sourceId: "foxglove-websocket",
    });
    let alerts: PlayerAlert[] = [];
    const listener = jest.fn(async ({ alerts: emitted }: { alerts?: PlayerAlert[] }) => {
      alerts = emitted ?? [];
    });
    player.setListener(listener);
    const client = mockClients[0]!;
    client.emit("open");

    // A state emitted while the listener runs waits for its promise.
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const status = async (message: Omit<StatusMessage, "op">) => {
      client.emit("status", { op: "status", ...message });
      await settle();
    };
    const removeStatus = async (statusIds: string[]) => {
      client.emit("removeStatus", { op: "removeStatus", statusIds } satisfies RemoveStatusMessages);
      await settle();
    };
    await settle();
    return { alerts: () => alerts, listener, status, removeStatus };
  };

  it("keeps only the latest status with an id", async () => {
    const { alerts, status } = await setup();

    await status({ id: "op:start", level: StatusLevel.ERROR, message: "start failed: busy" });
    await status({ id: "op:start", level: StatusLevel.ERROR, message: "start failed: timeout" });

    expect(alerts()).toEqual([{ severity: "error", message: "start failed: timeout" }]);
  });

  it("removes the statuses named by removeStatus and emits the new state", async () => {
    const { alerts, listener, status, removeStatus } = await setup();
    await status({ id: "op:start", level: StatusLevel.ERROR, message: "start failed" });
    await status({ id: "param:rate", level: StatusLevel.WARNING, message: "rate rejected" });
    await status({ id: "params:save", level: StatusLevel.WARNING, message: "save failed" });
    listener.mockClear();

    await removeStatus(["op:start", "params:save"]);

    expect(listener).toHaveBeenCalled();
    expect(alerts()).toEqual([{ severity: "warn", message: "rate rejected" }]);
  });

  it("emits no state for a removeStatus that names no shown status", async () => {
    const { listener, removeStatus } = await setup();
    listener.mockClear();

    await removeStatus(["op:start"]);

    expect(listener).not.toHaveBeenCalled();
  });

  it("keys a status without an id by its text", async () => {
    const { alerts, status, removeStatus } = await setup();
    await status({ level: StatusLevel.WARNING, message: "low battery" });
    await status({ level: StatusLevel.WARNING, message: "low battery" });

    // An id equal to the text of a status without one does not reach it.
    await removeStatus(["low battery"]);

    expect(alerts()).toEqual([{ severity: "warn", message: "low battery" }]);
  });

  it("keeps a status without an id apart from the status whose alert id its text spells", async () => {
    // GIVEN a status with id "op:start", and one without an id whose text is its alert id
    const { alerts, status, removeStatus } = await setup();
    await status({ id: "op:start", level: StatusLevel.ERROR, message: "start failed" });
    await status({ level: StatusLevel.WARNING, message: "status:op:start" });
    expect(alerts()).toHaveLength(2);

    // WHEN the server removes the status with the id
    await removeStatus(["op:start"]);

    // THEN only that one is gone
    expect(alerts()).toEqual([{ severity: "warn", message: "status:op:start" }]);
  });

  it("does not let a server status reach an alert of the player itself", async () => {
    // GIVEN the player's own alert "unadvertise:5", and server statuses with that id and that text
    const { alerts, status, removeStatus } = await setup();
    mockClients[0]!.emit("unadvertise", [5]);
    await status({ id: "unadvertise:5", level: StatusLevel.INFO, message: "server note" });
    await status({ level: StatusLevel.INFO, message: "unadvertise:5" });
    expect(alerts()).toHaveLength(3);

    // WHEN the server removes its status
    await removeStatus(["unadvertise:5"]);

    // THEN the player's alert stays
    expect(alerts()).toEqual([
      expect.objectContaining({ message: "Server unadvertised channel 5 that was not advertised" }),
      { severity: "info", message: "unadvertise:5" },
    ]);
  });

  it("adds a tip to the send buffer limit status", async () => {
    const { alerts, status } = await setup();

    await status({
      id: "buffer",
      level: StatusLevel.WARNING,
      message: "Send buffer limit reached",
    });

    expect(alerts()).toEqual([
      expect.objectContaining({ message: "Send buffer limit reached", tip: expect.any(String) }),
    ]);
  });
});
