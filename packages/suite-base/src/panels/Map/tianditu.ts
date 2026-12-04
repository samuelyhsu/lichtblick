// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LayerGroup, TileLayer, TileLayerOptions } from "leaflet";

import { MAX_ZOOM } from "./constants";

/** `vec` and `img` are the base layers; `cva` and `cia` are the labels drawn over each. */
export type TiandituLayerName = "vec" | "img" | "cva" | "cia";

/**
 * The WMTS GetTile URL template of a layer in Tianditu's "w" tile matrix set, which is Web
 * Mercator on the same tile grid as Leaflet's zoom levels.
 */
export function tiandituTileUrl(layer: TiandituLayerName, key: string): string {
  return (
    `https://t{s}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles` +
    `&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${encodeURIComponent(key)}`
  );
}

const TILE_OPTIONS: TileLayerOptions = {
  attribution: '&copy; <a href="https://www.tianditu.gov.cn/">Tianditu</a>',
  // t0 to t7 serve the same tiles.
  subdomains: "01234567",
  // The "w" matrix set starts at level 1, so the zoom 0 view shrinks level 1 tiles to fit.
  minNativeZoom: 1,
  maxNativeZoom: 18,
  maxZoom: MAX_ZOOM,
};

/**
 * How the latest load of the base tiles went. It is "failed" only when every tile failed, which is
 * how a rejected key shows: Tianditu answers it with HTTP 403, and an image load only reports an
 * error.
 */
export type TiandituTileStatus = "loading" | "loaded" | "failed";

/**
 * A Tianditu base layer with its label layer on top, switched on and off as one tile layer
 * option, since the base tiles carry no place or road names.
 */
export class TiandituLayer {
  public readonly layer = new LayerGroup();

  readonly #tiles: readonly (readonly [TiandituLayerName, TileLayer])[];
  readonly #onTileStatus: (status: TiandituTileStatus) => void;

  public constructor(
    base: "vec" | "img",
    labels: "cva" | "cia",
    key: string | undefined,
    onTileStatus: (status: TiandituTileStatus) => void,
  ) {
    const baseTiles = new TileLayer("", { ...TILE_OPTIONS, zIndex: 1 });
    this.#tiles = [
      [base, baseTiles],
      [labels, new TileLayer("", { ...TILE_OPTIONS, zIndex: 2 })],
    ];
    this.#onTileStatus = onTileStatus;
    this.#applyKey(key);

    let loaded = 0;
    let failed = 0;
    baseTiles.on({
      loading: () => {
        loaded = 0;
        failed = 0;
      },
      tileload: () => {
        loaded++;
      },
      tileerror: () => {
        failed++;
      },
      load: () => {
        this.#onTileStatus(loaded === 0 && failed > 0 ? "failed" : "loaded");
      },
    });
  }

  /** Reloads the tiles with `key`. */
  public setKey(key: string | undefined): void {
    this.#applyKey(key);
    this.#onTileStatus("loading");
  }

  /**
   * Without a key the layer holds no tiles, since Tianditu rejects every request that lacks one.
   */
  #applyKey(key: string | undefined): void {
    for (const [name, tiles] of this.#tiles) {
      if (key == undefined) {
        this.layer.removeLayer(tiles);
      } else {
        tiles.setUrl(tiandituTileUrl(name, key));
        this.layer.addLayer(tiles);
      }
    }
  }
}
