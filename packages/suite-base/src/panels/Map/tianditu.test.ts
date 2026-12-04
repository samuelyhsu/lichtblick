/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { TileLayer } from "leaflet";

import { TiandituLayer, tiandituTileUrl } from "@lichtblick/suite-base/panels/Map/tianditu";

describe("tiandituTileUrl", () => {
  it("builds the WMTS GetTile URL of the layer on subdomain t{s}", () => {
    expect(tiandituTileUrl("vec", "abc").replace("{s}", "0")).toBe(
      "https://t0.tianditu.gov.cn/vec_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=vec&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=abc",
    );
  });

  it("escapes the key so it cannot add URL placeholders or parameters", () => {
    expect(tiandituTileUrl("img", "a{z}&b")).toMatch(/&tk=a%7Bz%7D%26b$/);
  });
});

describe("TiandituLayer", () => {
  function tileLayers(tianditu: TiandituLayer): TileLayer[] {
    return tianditu.layer.getLayers() as TileLayer[];
  }

  // Without a map the zoom is unknown, so only the layer and key parts of the URL are checked.
  function tileUrl(tiles: TileLayer): string {
    return tiles.getTileUrl({ x: 1, y: 2, z: 3 } as Parameters<TileLayer["getTileUrl"]>[0]);
  }

  it("draws the labels above the base tiles", () => {
    const [base, labels] = tileLayers(new TiandituLayer("vec", "cva", "mine", jest.fn()));

    expect(tileUrl(base!)).toContain("LAYER=vec&");
    expect(tileUrl(labels!)).toContain("LAYER=cva&");
    expect(labels!.options.zIndex).toBeGreaterThan(base!.options.zIndex!);
  });

  it("holds tiles only while it has a key, loaded with that key", () => {
    const tianditu = new TiandituLayer("img", "cia", undefined, jest.fn());
    const urls = () => tileLayers(tianditu).map(tileUrl);
    expect(urls()).toEqual([]);

    tianditu.setKey("first");
    expect(urls()).toEqual([
      expect.stringMatching(/LAYER=img&.*&tk=first$/),
      expect.stringMatching(/LAYER=cia&.*&tk=first$/),
    ]);

    tianditu.setKey("second");
    expect(urls()).toEqual([
      expect.stringMatching(/&tk=second$/),
      expect.stringMatching(/&tk=second$/),
    ]);

    tianditu.setKey(undefined);
    expect(urls()).toEqual([]);
  });

  it("reports a load of the base tiles as failed only when every tile failed", () => {
    const onTileStatus = jest.fn();
    const tianditu = new TiandituLayer("vec", "cva", "wrong", onTileStatus);
    const [base, labels] = tileLayers(tianditu);
    const load = (tiles: TileLayer, events: ("tileload" | "tileerror")[]) => {
      tiles.fire("loading");
      for (const event of events) {
        tiles.fire(event);
      }
      tiles.fire("load");
    };
    expect(onTileStatus).not.toHaveBeenCalled();

    load(base!, ["tileerror", "tileerror"]);
    expect(onTileStatus).toHaveBeenLastCalledWith("failed");

    // The labels do not count: their tiles fail along with the base ones.
    load(labels!, ["tileload"]);
    expect(onTileStatus).toHaveBeenCalledTimes(1);

    tianditu.setKey("right");
    expect(onTileStatus).toHaveBeenLastCalledWith("loading");

    load(base!, ["tileerror", "tileload"]);
    expect(onTileStatus).toHaveBeenLastCalledWith("loaded");
  });
});
