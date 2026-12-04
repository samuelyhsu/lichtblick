// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Feature } from "geojson";
import {
  CircleMarker,
  FeatureGroup,
  geoJSON,
  LatLngBounds,
  Layer,
  LayerGroup,
  Map as LeafMap,
  TileLayer,
} from "leaflet";
import * as _ from "lodash-es";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useResizeDetector } from "react-resize-detector";
import { useDebounce, useDebouncedCallback } from "use-debounce";

import { filterMap } from "@lichtblick/den/collection";
import { compare, toSec } from "@lichtblick/rostime";
import {
  MessageEvent,
  PanelExtensionContext,
  SettingsTreeAction,
  Subscription,
  Topic,
} from "@lichtblick/suite";
import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import EmptyState from "@lichtblick/suite-base/components/EmptyState";
import Stack from "@lichtblick/suite-base/components/Stack";
import { useAppConfigurationValue } from "@lichtblick/suite-base/hooks/useAppConfigurationValue";
import FilteredPointLayer from "@lichtblick/suite-base/panels/Map/FilteredPointLayer";
import { MAX_ZOOM, POINT_MARKER_RADIUS } from "@lichtblick/suite-base/panels/Map/constants";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { darkColor, lightColor, lineColors } from "@lichtblick/suite-base/util/plotColors";

import { NavTrailLayer } from "./NavTrailLayer";
import { TiandituKeyHint } from "./TiandituKeyHint";
import {
  buildSettingsTree,
  Config,
  isTiandituLayer,
  tiandituKeyProblem,
  TileLayerName,
  updateConfig,
  validateCustomUrl,
} from "./config";
import { messagePointStyle } from "./pointStyle";
import {
  GeoJsonMessage,
  hasFix,
  decayTimeRange,
  isGeoJSONMessage,
  isSupportedSchema,
  isValidMapMessage,
  parseGeoJSON,
} from "./support";
import { TiandituLayer, TiandituTileStatus } from "./tianditu";
import { MapPanelMessage, NavSatFixMsg, Point } from "./types";

type MapPanelProps = {
  context: PanelExtensionContext;
};

type NavSatFixEvent = MessageEvent<NavSatFixMsg>;

type IndexRange = { start: number; end: number };

const EMPTY_NAV_EVENTS: readonly NavSatFixEvent[] = [];
const EMPTY_RANGE: IndexRange = { start: 0, end: 0 };

function MapPanel(props: MapPanelProps): React.JSX.Element {
  const { context } = props;
  const [colorScheme, setColorScheme] = useState<"dark" | "light">("light");

  const mapContainerRef = useRef<HTMLDivElement>(ReactNull);

  const [config, setConfig] = useState<Config>(() => {
    const initialConfig = props.context.initialState as Partial<Config>;
    return {
      center: initialConfig.center,
      customTileUrl: initialConfig.customTileUrl ?? "",
      disabledTopics: initialConfig.disabledTopics ?? [],
      followTopic: initialConfig.followTopic ?? "",
      decayTime: initialConfig.decayTime,
      layer: initialConfig.layer ?? "map",
      topicColors: initialConfig.topicColors ?? {},
      zoomLevel: initialConfig.zoomLevel,
      maxNativeZoom: initialConfig.maxNativeZoom ?? 18,
    };
  });

  const [tileLayer] = useState(
    () =>
      new TileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="http://osm.org/copyright">OpenStreetMap</a> contributors',
        maxNativeZoom: 18,
        maxZoom: MAX_ZOOM,
      }),
  );

  const [satelliteLayer] = useState(
    () =>
      new TileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        {
          attribution:
            "&copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community",
          maxNativeZoom: 18,
          maxZoom: MAX_ZOOM,
        },
      ),
  );

  const [customLayer] = useState(
    () =>
      new TileLayer("https://example.com/{z}/{y}/{x}", {
        attribution: "",
        maxNativeZoom: 18,
        maxZoom: MAX_ZOOM,
      }),
  );

  const [tiandituKey, setTiandituKey] = useAppConfigurationValue<string>(AppSetting.TIANDITU_KEY);
  // Reloading the tiles on every keystroke would request them with each partial key.
  const [debouncedTiandituKey] = useDebounce(tiandituKey, 500);

  const [tiandituTileStatus, setTiandituTileStatus] = useState<TiandituTileStatus>("loading");
  const [tiandituMapLayer] = useState(
    () => new TiandituLayer("vec", "cva", tiandituKey, setTiandituTileStatus),
  );
  const [tiandituSatelliteLayer] = useState(
    () => new TiandituLayer("img", "cia", tiandituKey, setTiandituTileStatus),
  );
  const tianditu = useMemo(
    () => ({ key: tiandituKey, problem: tiandituKeyProblem(tiandituKey, tiandituTileStatus) }),
    [tiandituKey, tiandituTileStatus],
  );

  const tileLayers = useMemo(
    (): Record<TileLayerName, Layer> => ({
      map: tileLayer,
      satellite: satelliteLayer,
      "tianditu-map": tiandituMapLayer.layer,
      "tianditu-satellite": tiandituSatelliteLayer.layer,
      custom: customLayer,
    }),
    [customLayer, satelliteLayer, tileLayer, tiandituMapLayer, tiandituSatelliteLayer],
  );

  // Panel state management to update our set of messages
  // We use state to trigger a render on the panel
  const [allMapMessages, setAllMapMessages] = useState<MapPanelMessage[]>([]);
  const [currentMapMessages, setCurrentMapMessages] = useState<MapPanelMessage[]>([]);

  const [allGeoMessages, allNavMessages] = useMemo(
    () => _.partition(allMapMessages, isGeoJSONMessage),
    [allMapMessages],
  );

  const [currentGeoMessages, currentNavMessages] = useMemo(
    () => _.partition(currentMapMessages, isGeoJSONMessage),
    [currentMapMessages],
  );

  // Panel state management to track the list of available topics
  const [topics, setTopics] = useState<readonly Topic[]>([]);

  // Panel state management to track the current preview time
  const [previewTime, setPreviewTime] = useState<number | undefined>();

  // Stays undefined until a decay time starts watching currentTime.
  const [currentTime, setCurrentTime] = useState<number | undefined>();

  const { decayTime } = config;
  const decayTimeEnabled = (decayTime ?? 0) > 0;

  // Sorted by receive time so the decay time can binary-search each topic.
  const navMessagesByTopic = useMemo(() => {
    const byTopic = new Map<string, NavSatFixEvent[]>();
    for (const message of allNavMessages) {
      const events = byTopic.get(message.topic);
      if (events) {
        events.push(message);
      } else {
        byTopic.set(message.topic, [message]);
      }
    }
    for (const events of byTopic.values()) {
      events.sort((a, b) => compare(a.receiveTime, b.receiveTime));
    }
    return byTopic;
  }, [allNavMessages]);

  // The part of each topic's events drawn as its trail; a topic without a range draws none.
  const trailRanges = useMemo(() => {
    const ranges = new Map<string, IndexRange>();
    if (decayTime == undefined || decayTime <= 0 || currentTime == undefined) {
      return ranges;
    }
    for (const [topic, events] of navMessagesByTopic) {
      ranges.set(topic, decayTimeRange(events, currentTime, decayTime));
    }
    return ranges;
  }, [currentTime, decayTime, navMessagesByTopic]);

  const [currentMap, setCurrentMap] = useState<LeafMap | undefined>(undefined);

  // Use a debounce and 0 refresh rate to avoid triggering a resize observation while handling
  // an existing resize observation.
  // https://github.com/maslianok/react-resize-detector/issues/45
  const {
    width: panelWidth,
    height: panelHeight,
    ref: sizeRef,
  } = useResizeDetector({
    refreshRate: 0,
    refreshMode: "debounce",
  });

  useEffect(() => {
    // We depend on changes in the resized panel dimensions to tell the Leaflet map to
    // recalculate its size. We do this inside a separate useEffect instead of directly
    // in the map's change callbacks to avoid a react error from calling setState
    // during a render.
    void { panelWidth, panelHeight };
    currentMap?.invalidateSize();
  }, [panelWidth, panelHeight, currentMap]);

  // panel extensions must notify when they've completed rendering
  // onRender will setRenderDone to a done callback which we can invoke after we've rendered
  const [renderDone, setRenderDone] = useState<() => void>(() => () => {});

  const eligibleTopics = useMemo(() => {
    return filterMap(topics, (topic) => {
      if (isSupportedSchema(topic.schemaName)) {
        return topic;
      }

      if (topic.convertibleTo) {
        for (const schemaName of topic.convertibleTo) {
          if (isSupportedSchema(schemaName)) {
            return { name: topic.name, schemaName };
          }
        }
      }
      return undefined;
    });
  }, [topics]);

  const settingsActionHandler = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action !== "update") {
        return;
      }
      const { path, input, value } = action.payload;
      if (path[0] === "general" && path[1] === "tiandituKey" && input === "string") {
        // Trimmed, and removed when blank, so that undefined is the only "no key" value.
        const key = value?.trim() ?? "";
        void setTiandituKey(key.length > 0 ? key : undefined);
        return;
      }
      setConfig((oldConfig) => updateConfig(oldConfig, action.payload));
    },
    [setTiandituKey],
  );

  useEffect(() => {
    if (!currentMap) {
      return;
    }
    for (const [layerName, layer] of Object.entries(tileLayers)) {
      if (layerName === config.layer) {
        currentMap.addLayer(layer);
      } else {
        currentMap.removeLayer(layer);
      }
    }
  }, [config.layer, currentMap, tileLayers]);

  useEffect(() => {
    tiandituMapLayer.setKey(debouncedTiandituKey);
    tiandituSatelliteLayer.setKey(debouncedTiandituKey);
  }, [debouncedTiandituKey, tiandituMapLayer, tiandituSatelliteLayer]);

  useEffect(() => {
    if (config.layer === "custom") {
      // validate URL to avoid leaflet map placeholder variable error
      // Ignore urls with an error - the settings tree will inform the user that their valid is invalid
      if (validateCustomUrl(config.customTileUrl)) {
        return;
      }

      customLayer.setUrl(config.customTileUrl);
    }
  }, [config.layer, config.customTileUrl, customLayer]);

  useEffect(() => {
    customLayer.options.maxNativeZoom = config.maxNativeZoom;
    // The tiles on the map keep the level they were loaded at until a redraw.
    customLayer.redraw();
  }, [config.maxNativeZoom, customLayer]);

  // Subscribe to eligible and enabled topics
  useEffect(() => {
    const subscriptions: Subscription[] = [];
    for (const topic of eligibleTopics) {
      if (config.disabledTopics.includes(topic.name)) {
        continue;
      }

      subscriptions.push({
        topic: topic.name,
        convertTo: topic.schemaName,
        preload: false,
      });
    }

    context.subscribe(subscriptions);

    return () => {
      context.unsubscribeAll();
    };
  }, [config.disabledTopics, context, eligibleTopics]);

  useEffect(() => {
    context.updatePanelSettingsEditor({
      actionHandler: settingsActionHandler,
      nodes: buildSettingsTree(config, eligibleTopics, tianditu),
    });
  }, [config, context, eligibleTopics, settingsActionHandler, tianditu]);

  // Watching currentTime renders the panel on every playback tick instead of only when new GPS
  // messages arrive, so only start once a decay time needs it. The extension API has no
  // unwatch, so it stays on for the panel's lifetime.
  useEffect(() => {
    if (decayTimeEnabled) {
      context.watch("currentTime");
    }
  }, [context, decayTimeEnabled]);

  // Subscribe to eligible and enabled topics for range messages
  useLayoutEffect(() => {
    // Clear previous messages when subscriptions change
    setAllMapMessages([]);

    const unsubscriptions: (() => void)[] = [];
    for (const topic of eligibleTopics) {
      if (config.disabledTopics.includes(topic.name)) {
        continue;
      }
      const unsubscribe = context.unstable_subscribeMessageRange({
        topic: topic.name,
        convertTo: topic.schemaName,
        onNewRangeIterator: async (batchIterator) => {
          for await (const messages of batchIterator) {
            const validMessages = messages.filter(isValidMapMessage);
            setAllMapMessages((prev) => [...prev, ...validMessages]);
          }
        },
      });
      unsubscriptions.push(unsubscribe);
    }

    return () => {
      for (const unsubscribe of unsubscriptions) {
        unsubscribe();
      }
    };
  }, [config.disabledTopics, context, eligibleTopics]);

  type TopicGroups = {
    baseColor: string;
    topicGroup: LayerGroup;
    currentFrame: FeatureGroup;
    // GeoJSON and the NavSatFix trail live in separate groups so the trail can follow the decay
    // time without re-parsing GeoJSON.
    allGeoFrames: FeatureGroup;
    navTrail: FeatureGroup;
  };

  // topic layers is a map of topic -> feature groups for all GeoJSON messages, the NavSatFix
  // trail, and the current frame markers
  const topicLayers = useMemo(() => {
    const topicLayerMap = new Map<string, TopicGroups>();
    let i = 0;
    for (const topic of eligibleTopics) {
      const allGeoFrames = new FeatureGroup();
      const navTrail = new FeatureGroup();
      const currentFrame = new FeatureGroup();
      const topicGroup = new LayerGroup([allGeoFrames, navTrail, currentFrame]);
      topicLayerMap.set(topic.name, {
        topicGroup,
        allGeoFrames,
        navTrail,
        currentFrame,
        baseColor: config.topicColors[topic.name] ?? lineColors[i]!,
      });
      i = (i + 1) % lineColors.length;
    }
    return topicLayerMap;
  }, [config.topicColors, eligibleTopics]);

  useLayoutEffect(() => {
    if (!currentMap) {
      return;
    }

    const topicLayerEntries = [...topicLayers.entries()];
    for (const [topic, featureGroups] of topicLayerEntries) {
      // if the topic does not appear in the disabled topics list, add to map so it displays
      if (!config.disabledTopics.includes(topic)) {
        currentMap.addLayer(featureGroups.topicGroup);
      }
    }

    return () => {
      for (const [_topic, featureGroups] of topicLayerEntries) {
        currentMap.removeLayer(featureGroups.topicGroup);
      }
    };
  }, [config.disabledTopics, currentMap, topicLayers]);

  // During the initial mount we setup our context render handler
  useLayoutEffect(() => {
    if (!mapContainerRef.current) {
      return;
    }

    // Bounds the zoom also while no tile layer is on the map, such as Tianditu without a key.
    const map = new LeafMap(mapContainerRef.current, { maxZoom: MAX_ZOOM });

    // Remove default prefix from the attribution control
    map.attributionControl.setPrefix(false);

    // the map must be initialized with some view before other features work
    map.setView(
      config.center ? [config.center.lat, config.center.lon] : [0, 0],
      config.zoomLevel ?? 10,
    );

    setCurrentMap(map);

    // tell the context we care about updates on these fields
    context.watch("topics");
    context.watch("currentFrame");
    context.watch("previewTime");
    context.watch("colorScheme");

    // The render event handler updates the state for our messages an triggers a component render
    //
    // The panel must call the _done_ function passed to render indicating the render completed.
    // The panel will not receive render calls until it calls done.
    context.onRender = (renderState, done) => {
      setRenderDone(() => done);
      setPreviewTime(renderState.previewTime);

      if (renderState.currentTime) {
        setCurrentTime(toSec(renderState.currentTime));
      }

      if (renderState.topics) {
        // Changing the topic list clears all map layers so we try to preserve reference identity
        // if the contents of the topic list haven't changed.
        setTopics((oldTopics) => {
          return _.isEqual(oldTopics, renderState.topics) ? oldTopics : (renderState.topics ?? []);
        });
      }

      // Only update the current frame if we have new messages.
      if (renderState.currentFrame && renderState.currentFrame.length > 0) {
        setCurrentMapMessages(renderState.currentFrame.filter(isValidMapMessage));
      }

      if (renderState.colorScheme) {
        setColorScheme(renderState.colorScheme);
      }
    };

    return () => {
      map.remove();
      context.onRender = undefined;
    };
  }, [config.center, config.zoomLevel, context]);

  const onHover = useCallback(
    (messageEvent?: MessageEvent) => {
      context.setPreviewTime(
        messageEvent == undefined ? undefined : toSec(messageEvent.receiveTime),
      );
    },
    [context],
  );

  const onClick = useCallback(
    (messageEvent: MessageEvent) => {
      context.seekPlayback?.(messageEvent.receiveTime);
    },
    [context],
  );

  /// --- the remaining code is unrelated to the extension api ----- ///

  const [center, setCenter] = useState<Point | undefined>(config.center);
  const [filterBounds, setFilterBounds] = useState<LatLngBounds | undefined>();

  const addGeoFeatureEventHandlers = useCallback(
    (feature: Feature, message: MessageEvent, layer: Layer) => {
      const featureName = feature.properties?.name;
      if (typeof featureName === "string" && featureName.length > 0) {
        layer.bindTooltip(featureName);
      }
      layer.on("mouseover", () => {
        onHover(message);
        layer.openTooltip();
      });
      layer.on("mouseout", () => {
        onHover(undefined);
        layer.closeTooltip();
      });
      layer.on("click", () => {
        onClick(message);
      });
    },
    [onClick, onHover],
  );

  const addGeoJsonMessage = useCallback(
    (message: GeoJsonMessage, group: FeatureGroup) => {
      const parsed = parseGeoJSON(message.message.geojson);
      for (const { object, style } of parsed) {
        geoJSON(object, {
          onEachFeature: (feature: Feature, layer) => {
            addGeoFeatureEventHandlers(feature, message, layer);
          },
          style: config.topicColors[message.topic]
            ? { color: config.topicColors[message.topic], ...style }
            : style,
        }).addTo(group);
      }
    },
    [addGeoFeatureEventHandlers, config.topicColors],
  );

  // calculate center point from blocks if we don't have a center point
  useEffect(() => {
    setCenter((old) => {
      if (!config.followTopic) {
        // When not following a topic center the map from the first message at startup
        if (old) {
          return old;
        }
      }

      for (const messages of [currentNavMessages, allNavMessages]) {
        for (const message of messages) {
          // When re-centering to follow topic, only use the messages of the matching topic
          if (config.followTopic && old) {
            if (message.topic !== config.followTopic) {
              continue;
            }
          }
          return {
            lat: message.message.latitude,
            lon: message.message.longitude,
          };
        }
      }

      return old;
    });
  }, [allNavMessages, currentNavMessages, config]);

  useEffect(() => {
    if (!currentMap) {
      return;
    }

    for (const [topic, topicLayer] of topicLayers) {
      topicLayer.allGeoFrames.clearLayers();
      for (const message of allGeoMessages) {
        if (message.topic === topic) {
          addGeoJsonMessage(message, topicLayer.allGeoFrames);
        }
      }
    }
  }, [addGeoJsonMessage, allGeoMessages, currentMap, topicLayers]);

  // Everything a trail layer is built from besides its own messages.
  const trailLayerInputs = useMemo(
    () => ({ map: currentMap, bounds: filterBounds, onClick, onHover }),
    [currentMap, filterBounds, onClick, onHover],
  );

  // Each topic's trail layer and what it was built from. A change to any of these builds a new
  // layer; a moving range alone only updates the layer, which happens on every playback tick.
  const builtTrailsRef = useRef(
    new Map<
      string,
      {
        inputs: typeof trailLayerInputs;
        topicLayer: TopicGroups;
        events: readonly NavSatFixEvent[];
        trail: NavTrailLayer;
      }
    >(),
  );

  useEffect(() => {
    const { map, bounds } = trailLayerInputs;
    if (!map) {
      return;
    }

    const builtTrails = builtTrailsRef.current;
    for (const topic of builtTrails.keys()) {
      if (!topicLayers.has(topic)) {
        builtTrails.delete(topic);
      }
    }
    for (const [topic, topicLayer] of topicLayers) {
      const events = navMessagesByTopic.get(topic) ?? EMPTY_NAV_EVENTS;
      const range = trailRanges.get(topic) ?? EMPTY_RANGE;
      let built = builtTrails.get(topic);
      if (
        built?.inputs !== trailLayerInputs ||
        built.topicLayer !== topicLayer ||
        built.events !== events
      ) {
        topicLayer.navTrail.clearLayers();
        const trail = new NavTrailLayer({
          map,
          bounds: bounds ?? map.getBounds(),
          events,
          fallbackStyle: {
            color: lightColor(topicLayer.baseColor),
            hoverColor: darkColor(topicLayer.baseColor),
            opacity: 1,
          },
          onHover: trailLayerInputs.onHover,
          onClick: trailLayerInputs.onClick,
        });
        topicLayer.navTrail.addLayer(trail.layer);
        built = { inputs: trailLayerInputs, topicLayer, events, trail };
        builtTrails.set(topic, built);
      }
      built.trail.setRange(range.start, range.end);
    }
  }, [navMessagesByTopic, topicLayers, trailLayerInputs, trailRanges]);

  // create a filtered marker layer for the current nav messages
  // this effect is added after the allNavMessages so the layer appears above
  useEffect(() => {
    if (!currentMap) {
      return;
    }

    const navByTopic = _.groupBy(currentNavMessages, (msg) => msg.topic);
    for (const [topic, messages] of Object.entries(navByTopic)) {
      const topicLayer = topicLayers.get(topic);
      if (!topicLayer) {
        continue;
      }

      topicLayer.currentFrame.clearLayers();
      const [fixEvents, noFixEvents] = _.partition(messages, hasFix);

      const pointLayerNoFix = FilteredPointLayer({
        map: currentMap,
        navSatMessageEvents: noFixEvents,
        bounds: filterBounds ?? currentMap.getBounds(),
        fallbackStyle: {
          color: darkColor(topicLayer.baseColor),
          hoverColor: darkColor(topicLayer.baseColor),
          opacity: 1,
        },
        showAccuracy: true,
      });

      const pointLayerFix = FilteredPointLayer({
        map: currentMap,
        navSatMessageEvents: fixEvents,
        bounds: filterBounds ?? currentMap.getBounds(),
        fallbackStyle: {
          color: topicLayer.baseColor,
          hoverColor: darkColor(topicLayer.baseColor),
          opacity: 1,
        },
        showAccuracy: true,
      });

      topicLayer.currentFrame.addLayer(pointLayerNoFix);
      topicLayer.currentFrame.addLayer(pointLayerFix);
    }

    const geoByTopic = _.groupBy(currentGeoMessages, (msg) => msg.topic);
    for (const [topic, messages] of Object.entries(geoByTopic)) {
      const topicLayer = topicLayers.get(topic);
      if (topicLayer) {
        topicLayer.currentFrame.clearLayers();
        for (const message of messages) {
          addGeoJsonMessage(message, topicLayer.currentFrame);
        }
      }
    }
  }, [
    addGeoJsonMessage,
    currentGeoMessages,
    currentMap,
    currentNavMessages,
    filterBounds,
    topicLayers,
  ]);

  // create a marker for the closest gps message to our current preview time
  useEffect(() => {
    if (!currentMap || previewTime == undefined) {
      return;
    }

    // Find the point occuring most recently before or at preview time but not after
    // preview time.
    const prevNavMessages = allNavMessages.filter(
      (message) => toSec(message.receiveTime) <= previewTime,
    );
    const event = _.minBy(prevNavMessages, (message) => previewTime - toSec(message.receiveTime));
    if (!event) {
      return;
    }

    const topicLayer = topicLayers.get(event.topic);

    // Drawn like the hovered point of the event.
    const messageStyle = messagePointStyle(event.message);
    const marker = new CircleMarker([event.message.latitude, event.message.longitude], {
      radius: POINT_MARKER_RADIUS,
      color: messageStyle?.hoverColor ?? (topicLayer ? darkColor(topicLayer.baseColor) : undefined),
      stroke: false,
      fillOpacity: messageStyle?.opacity ?? 1,
      interactive: false,
    });

    marker.addTo(currentMap);
    return () => {
      marker.remove();
    };
  }, [allNavMessages, currentMap, previewTime, topicLayers]);

  // persist panel config on zoom changes
  useEffect(() => {
    if (!currentMap) {
      return;
    }

    const moveChange = () => {
      context.saveState({
        center: { lat: currentMap.getCenter().lat, lon: currentMap.getCenter().lng },
      });
    };

    const zoomChange = () => {
      context.saveState({ zoomLevel: currentMap.getZoom() });
    };

    currentMap.on("move", moveChange);
    currentMap.on("zoom", zoomChange);
    return () => {
      currentMap.off("move", moveChange);
      currentMap.off("zoom", zoomChange);
    };
  }, [context, currentMap]);

  useEffect(() => {
    context.saveState(config);
  }, [context, config]);

  // we don't want to invoke filtering on every user map move so we rate limit to 100ms
  const moveHandler = useDebouncedCallback(
    (map: LeafMap) => {
      setFilterBounds(map.getBounds());
    },
    100,
    // maxWait equal to debounce timeout makes the debounce act like a throttle
    // Without a maxWait - invocations of the debounced invalidate reset the countdown
    // resulting in no invalidation when scales are constantly changing (playback)
    { leading: false, maxWait: 100 },
  );

  // setup handler for map move events to re-filter points
  // this also handles zoom changes
  useEffect(() => {
    if (!currentMap) {
      return;
    }

    const handler = () => moveHandler(currentMap);
    currentMap.on("move", handler);
    return () => {
      currentMap.off("move", handler);
    };
  }, [currentMap, moveHandler]);

  // Update the map view to focus on the centerpoint when it changes
  // Zoom is reset only once
  const didResetZoomRef = useRef(false);
  useEffect(() => {
    if (!center) {
      return;
    }

    // If center updates when following a topic we don't want to keep resetting the zoom.
    const zoom = didResetZoomRef.current ? currentMap?.getZoom() : (config.zoomLevel ?? 10);
    currentMap?.setView([center.lat, center.lon], zoom);
    didResetZoomRef.current = true;
  }, [center, config.zoomLevel, currentMap]);

  // Indicate render is complete - the effect runs after the dom is updated
  useEffect(() => {
    renderDone();
  }, [renderDone]);

  return (
    <ThemeProvider isDark={colorScheme === "dark"}>
      <Stack ref={sizeRef} fullHeight fullWidth position="relative">
        {!center && <EmptyState>Waiting for first GPS point...</EmptyState>}
        <Stack
          position="absolute"
          ref={mapContainerRef}
          style={{
            inset: 0,
            cursor: "auto",
            visibility: center ? "visible" : "hidden",
          }}
        />
        {center && isTiandituLayer(config.layer) && tianditu.problem != undefined && (
          <TiandituKeyHint problem={tianditu.problem} />
        )}
      </Stack>
    </ThemeProvider>
  );
}

export default MapPanel;
