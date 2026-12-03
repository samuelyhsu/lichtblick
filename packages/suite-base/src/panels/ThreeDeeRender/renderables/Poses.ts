// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { PoseInFrame } from "@foxglove/schemas";
import { t } from "i18next";
import * as _ from "lodash-es";
import * as THREE from "three";

import Logger from "@lichtblick/log";
import { fromNanoSec, toNanoSec } from "@lichtblick/rostime";
import {
  MessageEvent,
  SettingsTreeAction,
  SettingsTreeField,
  SettingsTreeFields,
  Topic,
} from "@lichtblick/suite";
import type { RosValue } from "@lichtblick/suite-base/players/types";

import { Axis, AXIS_LENGTH } from "./Axis";
import { PoseTrail, PoseTrailPoint } from "./PoseTrail";
import { decayTimeField } from "./pointExtensionUtils";
import type { AnyRendererSubscription, IRenderer } from "../IRenderer";
import { BaseUserData, Renderable } from "../Renderable";
import {
  onlyLastByTopicMessageExcept,
  PartialMessage,
  PartialMessageEvent,
  SceneExtension,
} from "../SceneExtension";
import { SettingsTreeEntry } from "../SettingsManager";
import { makeRgba, rgbaToCssString, stringToRgba } from "../color";
import { POSE_IN_FRAME_DATATYPES } from "../foxglove";
import {
  normalizeHeader,
  normalizeMatrix6,
  normalizePose,
  normalizeTime,
} from "../normalizeMessages";
import {
  Marker,
  PoseWithCovarianceStamped,
  PoseStamped,
  POSE_WITH_COVARIANCE_STAMPED_DATATYPES,
  MarkerAction,
  MarkerType,
  TIME_ZERO,
  POSE_STAMPED_DATATYPES,
  PoseWithCovariance,
  ColorRGBA,
  Point,
} from "../ros";
import { BaseSettings, fieldLineWidth, PRECISION_DISTANCE } from "../settings";
import { topicIsConvertibleToSchema } from "../topicIsConvertibleToSchema";
import { AnyFrameId, makePose } from "../transforms";
import { updatePose } from "../updatePose";
import { RenderableArrow } from "./markers/RenderableArrow";
import { RenderableLineStrip } from "./markers/RenderableLineStrip";
import { RenderableSphere } from "./markers/RenderableSphere";

const log = Logger.getLogger(__filename);

type DisplayType = "axis" | "arrow";

export type LayerSettingsPose = BaseSettings & {
  type: DisplayType;
  axisScale: number;
  arrowScale: [number, number, number];
  /** Color of the arrow, and of the trail line when `decayTime` is set. */
  color: string;
  showCovariance: boolean;
  covarianceColor: string;
  /**
   * Seconds before the current time, by receive time, whose poses are drawn as a trail line
   * ending at the latest pose; 0 draws only the latest pose.
   */
  decayTime: number;
  /** Width of the trail line. */
  lineWidth: number;
};

const DEFAULT_TYPE: DisplayType = "axis";
const DEFAULT_AXIS_SCALE = AXIS_LENGTH;
const DEFAULT_ARROW_SCALE: THREE.Vector3Tuple = [1, 0.15, 0.15];
const DEFAULT_COLOR = { r: 124 / 255, g: 107 / 255, b: 1, a: 1 };
const DEFAULT_SHOW_COVARIANCE = true;
const DEFAULT_COVARIANCE_COLOR = { r: 198 / 255, g: 107 / 255, b: 1, a: 0.25 };
const DEFAULT_DECAY_TIME = 0;
const DEFAULT_LINE_WIDTH = 0.2;

const DEFAULT_COLOR_STR = rgbaToCssString(DEFAULT_COLOR);
const DEFAULT_COVARIANCE_COLOR_STR = rgbaToCssString(DEFAULT_COVARIANCE_COLOR);

const DEFAULT_SETTINGS: LayerSettingsPose = {
  type: DEFAULT_TYPE,
  visible: false,
  axisScale: DEFAULT_AXIS_SCALE,
  arrowScale: DEFAULT_ARROW_SCALE,
  color: DEFAULT_COLOR_STR,
  showCovariance: DEFAULT_SHOW_COVARIANCE,
  covarianceColor: DEFAULT_COVARIANCE_COLOR_STR,
  decayTime: DEFAULT_DECAY_TIME,
  lineWidth: DEFAULT_LINE_WIDTH,
};

const ALL_POSE_DATATYPES = new Set<string>([
  ...POSE_STAMPED_DATATYPES,
  ...POSE_IN_FRAME_DATATYPES,
  ...POSE_WITH_COVARIANCE_STAMPED_DATATYPES,
]);

export type PoseUserData = BaseUserData & {
  settings: LayerSettingsPose;
  topic: string;
  poseMessage: PoseStamped | PoseWithCovarianceStamped;
  originalMessage: Record<string, RosValue>;
  axis?: Axis;
  arrow?: RenderableArrow;
  sphere?: RenderableSphere;
};

export class PoseRenderable extends Renderable<PoseUserData> {
  public override dispose(): void {
    this.userData.axis?.dispose();
    this.userData.arrow?.dispose();
    this.userData.sphere?.dispose();
    super.dispose();
  }

  public override details(): Record<string, RosValue> {
    return this.userData.originalMessage;
  }
}

/** The line through a topic's recent poses; clicking it would only show the internal marker. */
class PoseTrailLine extends RenderableLineStrip {
  public override readonly pickable = false;
}

type TopicTrail = {
  trail: PoseTrail;
  line: PoseTrailLine;
  /** The settings `line` was last drawn with. */
  lineSettings: LayerSettingsPose | undefined;
  cancelBackfill: (() => void) | undefined;
  /** Whether the backfill waits for the fixed frame, which decides whether the topic gets one. */
  backfillDeferred: boolean;
};

export class Poses extends SceneExtension<PoseRenderable> {
  public static extensionId = "foxglove.Poses";

  #trails = new Map<string, TopicTrail>();

  public constructor(renderer: IRenderer, name: string = Poses.extensionId) {
    super(name, renderer);
    renderer.on("preloadedMessagesAdded", this.#handlePreloadedMessages);
  }

  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    const filterQueue = this.#filterQueue.bind(this);
    return [
      {
        type: "schema",
        schemaNames: POSE_STAMPED_DATATYPES,
        subscription: { handler: this.#handlePoseStamped, filterQueue },
      },
      {
        type: "schema",
        schemaNames: POSE_IN_FRAME_DATATYPES,
        subscription: { handler: this.#handlePoseInFrame, filterQueue },
      },
      {
        type: "schema",
        schemaNames: POSE_WITH_COVARIANCE_STAMPED_DATATYPES,
        subscription: { handler: this.#handlePoseWithCovariance, filterQueue },
      },
    ];
  }

  #filterQueue<T>(msgs: MessageEvent<T>[]): MessageEvent<T>[] {
    // A trail needs every pose, not only the last one of each frame.
    return onlyLastByTopicMessageExcept(msgs, (topic) => {
      const userSettings = (this.renderer.config.topics[topic] ?? {}) as Partial<LayerSettingsPose>;
      return (userSettings.decayTime ?? DEFAULT_DECAY_TIME) > 0;
    });
  }

  public override settingsNodes(): SettingsTreeEntry[] {
    const configTopics = this.renderer.config.topics;
    const handler = this.handleSettingsAction;
    const entries: SettingsTreeEntry[] = [];
    for (const topic of this.renderer.topics ?? []) {
      const isPoseStamped = topicIsConvertibleToSchema(topic, POSE_STAMPED_DATATYPES);
      const isPoseInFrame = topicIsConvertibleToSchema(topic, POSE_IN_FRAME_DATATYPES);
      const isPoseWithCovarianceStamped = isPoseStamped
        ? false
        : topicIsConvertibleToSchema(topic, POSE_WITH_COVARIANCE_STAMPED_DATATYPES);
      if (!(isPoseStamped || isPoseWithCovarianceStamped || isPoseInFrame)) {
        continue;
      }
      const config = (configTopics[topic.name] ?? {}) as Partial<LayerSettingsPose>;
      const type = config.type ?? DEFAULT_TYPE;
      const decayTime = config.decayTime ?? DEFAULT_DECAY_TIME;
      const colorField: SettingsTreeField = {
        label: t("threeDee:color"),
        input: "rgba",
        value: config.color ?? DEFAULT_COLOR_STR,
      };

      const fields: SettingsTreeFields = {
        type: {
          label: t("threeDee:type"),
          input: "select",
          options: [
            { label: t("threeDee:poseDisplayTypeAxis"), value: "axis" },
            { label: t("threeDee:poseDisplayTypeArrow"), value: "arrow" },
          ],
          value: type,
        },
      };
      if (type === "axis") {
        fields["axisScale"] = {
          label: t("threeDee:scale"),
          input: "number",
          step: 0.5,
          min: 0,
          precision: PRECISION_DISTANCE,
          value: config.axisScale ?? DEFAULT_AXIS_SCALE,
        };
      } else {
        fields["arrowScale"] = {
          label: t("threeDee:scale"),
          input: "vec3",
          labels: ["X", "Y", "Z"],
          step: 0.5,
          precision: PRECISION_DISTANCE,
          value: config.arrowScale ?? DEFAULT_ARROW_SCALE,
        };
        fields["color"] = colorField;
      }

      if (isPoseWithCovarianceStamped) {
        const showCovariance = config.showCovariance ?? DEFAULT_SHOW_COVARIANCE;
        const covarianceColor = config.covarianceColor ?? DEFAULT_COVARIANCE_COLOR_STR;

        fields["showCovariance"] = {
          label: t("threeDee:covariance"),
          input: "boolean",
          value: showCovariance,
        };
        if (showCovariance) {
          fields["covarianceColor"] = {
            label: t("threeDee:covarianceColor"),
            input: "rgba",
            value: covarianceColor,
          };
        }
      }

      fields["decayTime"] = {
        ...decayTimeField(config.decayTime),
        help: t("threeDee:poseDecayTimeHelp"),
      };
      if (decayTime > 0) {
        fields["lineWidth"] = fieldLineWidth(
          t("threeDee:lineWidth"),
          config.lineWidth,
          DEFAULT_LINE_WIDTH,
        );
        // Arrows already show the color field above.
        if (type === "axis") {
          fields["color"] = colorField;
        }
      }

      entries.push({
        path: ["topics", topic.name],
        node: {
          label: topic.name,
          icon: "Flag",
          fields,
          visible: config.visible ?? DEFAULT_SETTINGS.visible,
          order: topic.name.toLocaleLowerCase(),
          handler,
        },
      });
    }
    return entries;
  }

  public override handleSettingsAction = (action: SettingsTreeAction): void => {
    const path = action.payload.path;
    if (action.action !== "update" || path.length !== 3) {
      return;
    }

    this.saveSetting(path, action.payload.value);

    // Update the renderable
    const topicName = path[1]!;
    const renderable = this.renderables.get(topicName);
    if (renderable) {
      const prevDecayTime = renderable.userData.settings.decayTime;
      const settings = this.renderer.config.topics[topicName];
      this.#updatePoseRenderable(
        renderable,
        renderable.userData.poseMessage,
        renderable.userData.originalMessage,
        renderable.userData.receiveTime,
        { ...DEFAULT_SETTINGS, ...settings },
      );
      this.#updateTrailForSettings(renderable, prevDecayTime);
    }
  };

  public override startFrame(
    currentTime: bigint,
    renderFrameId: AnyFrameId,
    fixedFrameId: AnyFrameId,
  ): void {
    super.startFrame(currentTime, renderFrameId, fixedFrameId);

    for (const [topic, topicTrail] of this.#trails) {
      const settings = this.renderables.get(topic)?.userData.settings;
      if (settings?.visible !== true || settings.decayTime <= 0) {
        this.#removeTrail(topic);
        continue;
      }

      if (topicTrail.backfillDeferred && this.renderer.fixedFrameId != undefined) {
        this.#backfillTrail(topic, topicTrail, settings.decayTime);
      }

      const { trail, line } = topicTrail;
      trail.expire(currentTime - BigInt(Math.round(settings.decayTime * 1e9)));
      const pointsChanged = trail.update(this.renderer.transformTree, fixedFrameId, currentTime);
      if (pointsChanged || topicTrail.lineSettings !== settings) {
        line.update(createTrailMarker(trail.linePoints(), settings), undefined);
        topicTrail.lineSettings = settings;
      }

      // The trail is resolved into the fixed frame, so only the fixed frame has to be placed in the
      // render frame. A missing transform is reported by the pose itself in super.startFrame().
      updatePose(
        line,
        this.renderer.transformTree,
        renderFrameId,
        fixedFrameId,
        fixedFrameId,
        currentTime,
        currentTime,
      );
    }
  }

  public override removeAllRenderables(): void {
    for (const topic of [...this.#trails.keys()]) {
      this.#removeTrail(topic);
    }
    super.removeAllRenderables();
  }

  public override dispose(): void {
    this.renderer.off("preloadedMessagesAdded", this.#handlePreloadedMessages);
    for (const topic of [...this.#trails.keys()]) {
      this.#removeTrail(topic);
    }
    super.dispose();
  }

  /** The preloaded messages are transforms, which can be older than the poses a trail placed. */
  #handlePreloadedMessages = (oldestReceiveTime: bigint): void => {
    for (const { trail } of this.#trails.values()) {
      trail.transformsAdded(oldestReceiveTime);
    }
  };

  #handlePoseStamped = (messageEvent: PartialMessageEvent<PoseStamped>): void => {
    const poseMessage = normalizePoseStamped(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPose(messageEvent.topic, poseMessage, messageEvent.message, receiveTime);
  };

  #handlePoseInFrame = (messageEvent: PartialMessageEvent<PoseInFrame>): void => {
    const poseMessage = normalizePoseInFrameToPoseStamped(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPose(messageEvent.topic, poseMessage, messageEvent.message, receiveTime);
  };

  #handlePoseWithCovariance = (
    messageEvent: PartialMessageEvent<PoseWithCovarianceStamped>,
  ): void => {
    const poseMessage = normalizePoseWithCovarianceStamped(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPose(messageEvent.topic, poseMessage, messageEvent.message, receiveTime);
  };

  #addPose(
    topic: string,
    poseMessage: PoseStamped | PoseWithCovarianceStamped,
    originalMessage: Record<string, RosValue>,
    receiveTime: bigint,
  ): void {
    let renderable = this.renderables.get(topic);
    if (!renderable) {
      // Set the initial settings from default values merged with any user settings
      const userSettings = this.renderer.config.topics[topic];
      const settings = { ...DEFAULT_SETTINGS, ...userSettings };

      renderable = new PoseRenderable(topic, this.renderer, {
        receiveTime,
        messageTime: toNanoSec(poseMessage.header.stamp),
        frameId: this.renderer.normalizeFrameId(poseMessage.header.frame_id),
        pose: makePose(),
        settingsPath: ["topics", topic],
        settings,
        topic,
        poseMessage,
        originalMessage,
        axis: undefined,
        arrow: undefined,
        sphere: undefined,
      });

      this.add(renderable);
      this.renderables.set(topic, renderable);
    }

    this.#updatePoseRenderable(
      renderable,
      poseMessage,
      originalMessage,
      receiveTime,
      renderable.userData.settings,
    );

    const { settings } = renderable.userData;
    if (settings.visible && settings.decayTime > 0) {
      this.#getOrCreateTrail(topic, settings.decayTime).trail.insert(
        this.#trailPoint(poseMessage, receiveTime),
      );
    }
  }

  #updatePoseRenderable(
    renderable: PoseRenderable,
    poseMessage: PoseStamped | PoseWithCovarianceStamped,
    originalMessage: Record<string, RosValue>,
    receiveTime: bigint,
    settings: LayerSettingsPose,
  ): void {
    renderable.userData.receiveTime = receiveTime;
    renderable.userData.messageTime = toNanoSec(poseMessage.header.stamp);
    renderable.userData.frameId = this.renderer.normalizeFrameId(poseMessage.header.frame_id);
    renderable.userData.poseMessage = poseMessage;
    renderable.userData.originalMessage = originalMessage;

    // Default the covariance sphere to hidden. If showCovariance is set and a valid covariance
    // matrix is present, it will be shown
    if (renderable.userData.sphere) {
      renderable.userData.sphere.visible = false;
    }

    const { topic, settings: prevSettings } = renderable.userData;
    const axisOrArrowSettingsChanged =
      settings.type !== prevSettings.type ||
      settings.axisScale !== prevSettings.axisScale ||
      !_.isEqual(settings.arrowScale, prevSettings.arrowScale) ||
      settings.color !== prevSettings.color ||
      (!renderable.userData.arrow && !renderable.userData.axis);

    renderable.userData.settings = settings;

    if (axisOrArrowSettingsChanged) {
      if (renderable.userData.settings.type === "axis") {
        if (renderable.userData.arrow) {
          renderable.remove(renderable.userData.arrow);
          renderable.userData.arrow.dispose();
          renderable.userData.arrow = undefined;
        }

        // Create an AxisRenderable if needed
        if (!renderable.userData.axis) {
          const axis = new Axis(topic, this.renderer);
          renderable.userData.axis = axis;
          renderable.add(axis);
        }

        const scale = renderable.userData.settings.axisScale * (1 / AXIS_LENGTH);
        renderable.userData.axis.scale.set(scale, scale, scale);
      } else {
        if (renderable.userData.axis) {
          renderable.remove(renderable.userData.axis);
          renderable.userData.axis.dispose();
          renderable.userData.axis = undefined;
        }

        const color = stringToRgba(makeRgba(), settings.color);
        const arrowMarker = createArrowMarker(settings.arrowScale, color);

        // Create a RenderableArrow if needed
        if (!renderable.userData.arrow) {
          const arrow = new RenderableArrow(topic, arrowMarker, undefined, this.renderer);
          renderable.userData.arrow = arrow;
          renderable.add(arrow);
        }

        renderable.userData.arrow.update(arrowMarker, undefined);
      }
    }

    if ("covariance" in poseMessage.pose) {
      renderable.userData.pose = poseMessage.pose.pose;

      const poseWithCovariance = poseMessage as PoseWithCovarianceStamped;
      const sphereMarker = createSphereMarker(poseWithCovariance, renderable.userData.settings);
      if (sphereMarker) {
        if (!renderable.userData.sphere) {
          renderable.userData.sphere = new RenderableSphere(
            renderable.userData.topic,
            sphereMarker,
            undefined,
            this.renderer,
          );
          renderable.add(renderable.userData.sphere);
        }
        renderable.userData.sphere.visible = renderable.userData.settings.showCovariance;
        renderable.userData.sphere.update(sphereMarker, undefined);
      } else if (renderable.userData.sphere) {
        renderable.userData.sphere.visible = false;
      }
    } else {
      renderable.userData.pose = poseMessage.pose;
    }
  }

  #updateTrailForSettings(renderable: PoseRenderable, prevDecayTime: number): void {
    const { topic, settings, poseMessage, receiveTime } = renderable.userData;
    if (!settings.visible || settings.decayTime <= 0) {
      this.#removeTrail(topic);
      return;
    }
    const existing = this.#trails.get(topic);
    if (existing) {
      // A shorter window only drops poses, which startFrame() does; a longer one reaches back
      // past the poses the trail kept.
      if (settings.decayTime > prevDecayTime) {
        this.#backfillTrail(topic, existing, settings.decayTime);
      }
      return;
    }
    // Start from the pose already shown, which a backfill does not always deliver.
    this.#getOrCreateTrail(topic, settings.decayTime).trail.insert(
      this.#trailPoint(poseMessage, receiveTime),
    );
  }

  #getOrCreateTrail(topic: string, decayTime: number): TopicTrail {
    let topicTrail = this.#trails.get(topic);
    if (!topicTrail) {
      const line = new PoseTrailLine(
        topic,
        createTrailMarker([], DEFAULT_SETTINGS),
        undefined,
        this.renderer,
      );
      this.add(line);
      topicTrail = {
        trail: new PoseTrail(),
        line,
        lineSettings: undefined,
        cancelBackfill: undefined,
        backfillDeferred: false,
      };
      this.#trails.set(topic, topicTrail);
      // A trail is created after a seek or when it is switched on, when it holds no earlier poses.
      this.#backfillTrail(topic, topicTrail, decayTime);
    }
    return topicTrail;
  }

  #removeTrail(topic: string): void {
    const topicTrail = this.#trails.get(topic);
    if (!topicTrail) {
      return;
    }
    topicTrail.cancelBackfill?.();
    this.remove(topicTrail.line);
    topicTrail.line.dispose();
    this.#trails.delete(topic);
  }

  /**
   * Reads the poses received within `decayTime` before the current time into the trail, since live
   * playback only delivers poses from now on.
   */
  #backfillTrail(topic: string, topicTrail: TopicTrail, decayTime: number): void {
    topicTrail.cancelBackfill?.();
    topicTrail.cancelBackfill = undefined;
    topicTrail.backfillDeferred = false;

    const subscribeMessageRange = this.renderer.subscribeMessageRange;
    const topicInfo = this.renderer.topicsByName?.get(topic);
    if (!subscribeMessageRange || !topicInfo) {
      return;
    }

    // Without preloading, a seek leaves only the transforms at the seek time, which would place
    // every earlier pose of another frame as if it were received now. Such a trail accumulates
    // from the seek instead.
    const transformsPreloaded = this.renderer.config.scene.transforms?.enablePreloading === true;
    if (!transformsPreloaded) {
      const fixedFrameId = this.renderer.fixedFrameId;
      if (fixedFrameId == undefined) {
        // The first poses after loading are handled before the frame that sets the fixed frame.
        topicTrail.backfillDeferred = true;
        return;
      }
      if (this.renderables.get(topic)?.userData.frameId !== fixedFrameId) {
        return;
      }
    }

    const end = this.renderer.currentTime;
    const start = end - BigInt(Math.round(decayTime * 1e9));
    // The iterator may still yield a batch that was in flight when the read was cancelled.
    let cancelled = false;
    const cancelRead = subscribeMessageRange({
      topic,
      convertTo: poseConvertTo(topicInfo),
      start: fromNanoSec(start > 0n ? start : 0n),
      end: fromNanoSec(end),
      onNewRangeIterator: async (batches) => {
        for await (const batch of batches) {
          if (cancelled) {
            return;
          }
          for (const event of batch) {
            const poseMessage = normalizeToPoseStamped(event);
            if (poseMessage) {
              topicTrail.trail.insert(
                this.#trailPoint(poseMessage, toNanoSec(event.receiveTime)),
              );
            }
          }
          this.renderer.queueAnimationFrame();
        }
      },
    });
    topicTrail.cancelBackfill = () => {
      cancelled = true;
      cancelRead();
    };
  }

  #trailPoint(
    poseMessage: PoseStamped | PoseWithCovarianceStamped,
    receiveTime: bigint,
  ): PoseTrailPoint {
    const pose = "covariance" in poseMessage.pose ? poseMessage.pose.pose : poseMessage.pose;
    return {
      receiveTime,
      messageTime: toNanoSec(poseMessage.header.stamp),
      frameId: this.renderer.normalizeFrameId(poseMessage.header.frame_id),
      position: pose.position,
    };
  }
}

/**
 * The schema to read a topic's range in: its own if it is a pose, else the first pose schema it
 * converts to, mirroring how the panel subscribes to it.
 */
function poseConvertTo(topic: Topic): string | undefined {
  if (ALL_POSE_DATATYPES.has(topic.schemaName)) {
    return undefined;
  }
  return topic.convertibleTo?.find((schemaName) => ALL_POSE_DATATYPES.has(schemaName));
}

function normalizeToPoseStamped(
  event: MessageEvent,
): PoseStamped | PoseWithCovarianceStamped | undefined {
  const { schemaName, message } = event;
  if (POSE_STAMPED_DATATYPES.has(schemaName)) {
    return normalizePoseStamped(message as PartialMessage<PoseStamped>);
  }
  if (POSE_IN_FRAME_DATATYPES.has(schemaName)) {
    return normalizePoseInFrameToPoseStamped(message as PartialMessage<PoseInFrame>);
  }
  if (POSE_WITH_COVARIANCE_STAMPED_DATATYPES.has(schemaName)) {
    return normalizePoseWithCovarianceStamped(message as PartialMessage<PoseWithCovarianceStamped>);
  }
  log.warn(`Unexpected schema ${schemaName} when backfilling the pose trail of ${event.topic}`);
  return undefined;
}

function createTrailMarker(points: readonly Point[], settings: LayerSettingsPose): Marker {
  return {
    header: { frame_id: "", stamp: TIME_ZERO },
    ns: "",
    id: 0,
    type: MarkerType.LINE_STRIP,
    action: MarkerAction.ADD,
    pose: makePose(),
    scale: { x: settings.lineWidth, y: 1, z: 1 },
    color: stringToRgba(makeRgba(), settings.color),
    lifetime: TIME_ZERO,
    frame_locked: true,
    points: points.slice(),
    colors: [],
    text: "",
    mesh_resource: "",
    mesh_use_embedded_materials: false,
  };
}

export function createArrowMarker(arrowScale: [number, number, number], color: ColorRGBA): Marker {
  const [x, y, z] = arrowScale;
  return {
    header: { frame_id: "", stamp: { sec: 0, nsec: 0 } },
    ns: "",
    id: 0,
    type: MarkerType.ARROW,
    action: MarkerAction.ADD,
    pose: makePose(),
    scale: { x, y, z },
    color,
    lifetime: TIME_ZERO,
    frame_locked: true,
    points: [],
    colors: [],
    text: "",
    mesh_resource: "",
    mesh_use_embedded_materials: false,
  };
}

function createSphereMarker(
  poseMessage: PoseWithCovarianceStamped,
  settings: LayerSettingsPose,
): Marker | undefined {
  // Covariance is a 6x6 matrix for position and rotation (XYZ, RPY)
  // We currently only visualize position variance so extract the upper-left
  // 3x1 diagonal
  // [X, -, -, -, -, -]
  // [-, Y, -, -, -, -]
  // [-, -, Z, -, -, -]
  // [-, -, -, -, -, -]
  // [-, -, -, -, -, -]
  // [-, -, -, -, -, -]
  const K = poseMessage.pose.covariance;
  const scale = { x: Math.sqrt(K[0]), y: Math.sqrt(K[7]), z: Math.sqrt(K[14]) };

  return {
    header: poseMessage.header,
    ns: "",
    id: 1,
    type: MarkerType.SPHERE,
    action: MarkerAction.ADD,
    pose: makePose(),
    scale,
    color: stringToRgba(makeRgba(), settings.covarianceColor),
    lifetime: TIME_ZERO,
    frame_locked: true,
    points: [],
    colors: [],
    text: "",
    mesh_resource: "",
    mesh_use_embedded_materials: false,
  };
}

function normalizePoseStamped(pose: PartialMessage<PoseStamped>): PoseStamped {
  return {
    header: normalizeHeader(pose.header),
    pose: normalizePose(pose.pose),
  };
}

function normalizePoseInFrameToPoseStamped(pose: PartialMessage<PoseInFrame>): PoseStamped {
  return {
    header: { stamp: normalizeTime(pose.timestamp), frame_id: pose.frame_id ?? "" },
    pose: normalizePose(pose.pose),
  };
}

function normalizePoseWithCovariance(
  pose: PartialMessage<PoseWithCovariance> | undefined,
): PoseWithCovariance {
  const covariance = normalizeMatrix6(pose?.covariance as number[] | undefined);
  return { pose: normalizePose(pose?.pose), covariance };
}

function normalizePoseWithCovarianceStamped(
  message: PartialMessage<PoseWithCovarianceStamped>,
): PoseWithCovarianceStamped {
  return {
    header: normalizeHeader(message.header),
    pose: normalizePoseWithCovariance(message.pose),
  };
}
