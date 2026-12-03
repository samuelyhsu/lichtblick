/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { setupJestCanvasMock } from "jest-canvas-mock";

import { MessageEvent, SubscribeMessageRangeArgs, Topic } from "@lichtblick/suite";
import { Renderer } from "@lichtblick/suite-base/panels/ThreeDeeRender/Renderer";
import { DEFAULT_SCENE_EXTENSION_CONFIG } from "@lichtblick/suite-base/panels/ThreeDeeRender/SceneExtensionConfig";
import { DEFAULT_CAMERA_STATE } from "@lichtblick/suite-base/panels/ThreeDeeRender/camera";
import { DEFAULT_PUBLISH_SETTINGS } from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/PublishSettings";

import { RendererConfig } from "../IRenderer";
import { LayerSettingsPose, Poses } from "./Poses";
import { RenderableLineStrip } from "./markers/RenderableLineStrip";

jest.mock("three/examples/jsm/libs/draco/draco_decoder.wasm", () => "");

jest.mock("three", () => {
  const ActualTHREE = jest.requireActual("three");
  return {
    ...ActualTHREE,
    WebGLRenderer: function WebGLRenderer() {
      return {
        capabilities: { isWebGL2: true },
        setPixelRatio: jest.fn(),
        setSize: jest.fn(),
        render: jest.fn(),
        clear: jest.fn(),
        setClearColor: jest.fn(),
        readRenderTargetPixels: jest.fn(),
        info: { reset: jest.fn() },
        shadowMap: {},
        dispose: jest.fn(),
        clearDepth: jest.fn(),
        getDrawingBufferSize: () => ({ width: 100, height: 100 }),
      };
    },
  };
});

const TOPIC = "/pose";
const POSE_TOPIC: Topic = { name: TOPIC, schemaName: "geometry_msgs/PoseStamped" };

const defaultRendererConfig: RendererConfig = {
  cameraState: DEFAULT_CAMERA_STATE,
  followMode: "follow-pose",
  followTf: undefined,
  scene: {},
  transforms: {},
  topics: {},
  layers: {},
  publish: DEFAULT_PUBLISH_SETTINGS,
  imageMode: {},
};

function poseEvent(sec: number, x: number, frameId = "map"): MessageEvent {
  return {
    topic: TOPIC,
    schemaName: "geometry_msgs/PoseStamped",
    receiveTime: { sec, nsec: 0 },
    sizeInBytes: 0,
    message: {
      header: { frame_id: frameId, stamp: { sec, nsec: 0 } },
      pose: { position: { x, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    },
  };
}

/** A preloaded transform from map to odom, received at its stamp. */
function odomTransformEvent(sec: number, x: number): MessageEvent {
  return {
    topic: "/tf",
    schemaName: "foxglove.FrameTransform",
    receiveTime: { sec, nsec: 0 },
    sizeInBytes: 0,
    message: {
      timestamp: { sec, nsec: 0 },
      parent_frame_id: "map",
      child_frame_id: "odom",
      translation: { x, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  };
}

function trailXs(poses: Poses): number[] | undefined {
  const line = poses.children.find((child) => child instanceof RenderableLineStrip);
  return line?.userData.marker.points.map((point) => point.x);
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Poses", () => {
  let renderer: Renderer;
  let poses: Poses;
  let rangeBatches: MessageEvent[][];
  let cancelRead: jest.Mock;
  let subscribeMessageRange: jest.Mock<() => void, [SubscribeMessageRangeArgs]>;

  function setTopicSettings(settings: Partial<LayerSettingsPose>): void {
    renderer.updateConfig((draft) => {
      draft.topics[TOPIC] = settings;
    });
  }

  function renderAt(sec: number, events: MessageEvent[] = []): void {
    for (const event of events) {
      renderer.addMessageEvent(event);
    }
    renderer.setCurrentTime(BigInt(Math.round(sec * 1e9)));
    renderer.animationFrame();
  }

  function updateSetting(field: keyof LayerSettingsPose, value: unknown): void {
    poses.handleSettingsAction({
      action: "update",
      payload: { path: ["topics", TOPIC, field], input: "number", value: value as number },
    });
  }

  beforeEach(() => {
    setupJestCanvasMock();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });

    rangeBatches = [];
    cancelRead = jest.fn();
    subscribeMessageRange = jest.fn((args: SubscribeMessageRangeArgs) => {
      const batches = rangeBatches;
      void args.onNewRangeIterator(
        (async function* () {
          for (const batch of batches) {
            yield batch;
          }
        })(),
      );
      return cancelRead;
    });

    const parent = document.createElement("div");
    const canvas = document.createElement("canvas");
    parent.appendChild(canvas);
    renderer = new Renderer({
      canvas,
      config: defaultRendererConfig,
      interfaceMode: "3d",
      fetchAsset: jest.fn(),
      subscribeMessageRange,
      sceneExtensionConfig: DEFAULT_SCENE_EXTENSION_CONFIG,
      testOptions: {},
      customCameraModels: new Map(),
    });
    renderer.setTopics([POSE_TOPIC]);
    renderer.setFollowFrameId("map");
    poses = renderer.sceneExtensions.get(Poses.extensionId) as Poses;
  });

  afterEach(() => {
    renderer.dispose();
    // The renderer warns about the missing coordinate frames of a bare scene and its disposal.
    (console.warn as jest.Mock).mockClear();
  });

  describe("settings", () => {
    it("offers a decay time and shows the trail fields only once it is set", () => {
      setTopicSettings({ visible: true });

      const fields = poses.settingsNodes()[0]!.node.fields!;

      expect(fields.decayTime).toMatchObject({ input: "number", min: 0, value: undefined });
      expect(fields.lineWidth).toBeUndefined();
      expect(fields.color).toBeUndefined();

      setTopicSettings({ visible: true, decayTime: 2 });

      const trailFields = poses.settingsNodes()[0]!.node.fields!;
      expect(trailFields.decayTime?.value).toBe(2);
      expect(trailFields.lineWidth).toMatchObject({ input: "number" });
      expect(trailFields.color).toMatchObject({ input: "rgba" });
    });
  });

  describe("without a decay time", () => {
    it("shows only the latest pose and draws no trail", () => {
      setTopicSettings({ visible: true });

      renderAt(3, [poseEvent(1, 1), poseEvent(2, 2), poseEvent(3, 3)]);

      expect(poses.renderables.get(TOPIC)?.userData.pose.position.x).toBe(3);
      expect(trailXs(poses)).toBeUndefined();
      expect(subscribeMessageRange).not.toHaveBeenCalled();
    });
  });

  describe("with a decay time", () => {
    it("draws every pose received within the decay time, dropping older ones as time moves on", () => {
      setTopicSettings({ visible: true, decayTime: 2 });

      renderAt(3, [poseEvent(1, 1), poseEvent(2, 2), poseEvent(3, 3)]);
      expect(trailXs(poses)).toEqual([1, 2, 3]);

      renderAt(4.5);
      expect(trailXs(poses)).toEqual([3]);
    });

    it("backfills the poses received before the trail started", async () => {
      setTopicSettings({ visible: true, decayTime: 2 });
      rangeBatches = [[poseEvent(1, 1), poseEvent(2, 2), poseEvent(3, 3)]];

      renderAt(3, [poseEvent(3, 3)]);

      expect(subscribeMessageRange).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: TOPIC,
          convertTo: undefined,
          start: { sec: 1, nsec: 0 },
          end: { sec: 3, nsec: 0 },
        }),
      );
      await flushPromises();
      renderAt(3);
      expect(trailXs(poses)).toEqual([1, 2, 3]);
    });

    it("reads a converted topic in the pose schema it converts to", () => {
      renderer.setTopics([
        { name: TOPIC, schemaName: "nav_msgs/Odometry", convertibleTo: ["foxglove.PoseInFrame"] },
      ]);
      setTopicSettings({ visible: true, decayTime: 2 });

      renderAt(3, [
        {
          topic: TOPIC,
          schemaName: "foxglove.PoseInFrame",
          receiveTime: { sec: 3, nsec: 0 },
          sizeInBytes: 0,
          message: {
            timestamp: { sec: 3, nsec: 0 },
            frame_id: "map",
            pose: { position: { x: 3, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          },
        },
      ]);

      expect(subscribeMessageRange).toHaveBeenCalledWith(
        expect.objectContaining({ convertTo: "foxglove.PoseInFrame" }),
      );
    });

    it("stops the backfill and drops the trail when the scene is cleared by a seek", async () => {
      setTopicSettings({ visible: true, decayTime: 2 });
      rangeBatches = [[poseEvent(1, 1)]];
      renderAt(3, [poseEvent(3, 3)]);

      renderer.clear();
      await flushPromises();
      renderAt(3);

      expect(cancelRead).toHaveBeenCalled();
      expect(trailXs(poses)).toBeUndefined();
    });

    it("starts a trail from the shown pose when the decay time is switched on", () => {
      setTopicSettings({ visible: true });
      renderAt(3, [poseEvent(3, 3)]);

      updateSetting("decayTime", 2);
      renderAt(3);

      expect(trailXs(poses)).toEqual([3]);
      expect(subscribeMessageRange).toHaveBeenCalledTimes(1);
    });

    it("backfills again only when the decay time grows", () => {
      setTopicSettings({ visible: true, decayTime: 2 });
      renderAt(10, [poseEvent(10, 10)]);

      updateSetting("decayTime", 1);
      expect(subscribeMessageRange).toHaveBeenCalledTimes(1);

      updateSetting("decayTime", 5);
      expect(subscribeMessageRange).toHaveBeenCalledTimes(2);
      expect(subscribeMessageRange).toHaveBeenLastCalledWith(
        expect.objectContaining({ start: { sec: 5, nsec: 0 }, end: { sec: 10, nsec: 0 } }),
      );
    });

    describe("in a frame other than the fixed frame", () => {
      function renderOdomPose(): void {
        // A first frame makes "map" the fixed frame before the pose arrives.
        renderer.addCoordinateFrame("map");
        renderAt(1);
        renderAt(3, [poseEvent(3, 3, "odom")]);
      }

      it("does not backfill without transform preloading", () => {
        setTopicSettings({ visible: true, decayTime: 2 });

        renderOdomPose();

        expect(subscribeMessageRange).not.toHaveBeenCalled();
      });

      it("does not backfill a pose handled before the first frame set the fixed frame", () => {
        // GIVEN map as the parent of odom, before any frame set the fixed frame
        setTopicSettings({ visible: true, decayTime: 2 });
        renderer.addTransform("map", "odom", 0n, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });

        // WHEN an odom pose arrives in the first frame, which makes map the fixed frame
        renderAt(3, [poseEvent(3, 3, "odom")]);

        // THEN the trail is not backfilled, as for any pose outside the fixed frame
        expect(subscribeMessageRange).not.toHaveBeenCalled();
      });

      it("backfills with transform preloading", () => {
        renderer.updateConfig((draft) => {
          draft.scene.transforms = { enablePreloading: true };
        });
        setTopicSettings({ visible: true, decayTime: 2 });

        renderOdomPose();

        expect(subscribeMessageRange).toHaveBeenCalledTimes(1);
      });

      it("places settled poses again with preloaded transforms read after them", () => {
        // GIVEN an odom pose settled with the only transform known, at 0 s, as after a seek past
        // the transforms preloaded so far
        renderer.updateConfig((draft) => {
          draft.scene.transforms = { enablePreloading: true };
        });
        setTopicSettings({ visible: true, decayTime: 30 });
        renderer.addTransform("map", "odom", 0n, { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
        renderAt(1);
        renderAt(20, [poseEvent(5, 1, "odom")]);
        expect(trailXs(poses)).toEqual([11]);

        // WHEN the preloaded transforms around it are read
        renderer.handleAllFramesMessages([odomTransformEvent(4, 20), odomTransformEvent(6, 20)]);
        renderAt(20);

        // THEN the pose is placed with them
        expect(trailXs(poses)).toEqual([21]);
      });
    });

    it("removes the trail when the decay time is cleared", () => {
      setTopicSettings({ visible: true, decayTime: 2 });
      renderAt(3, [poseEvent(2, 2), poseEvent(3, 3)]);

      updateSetting("decayTime", undefined);
      renderAt(3);

      expect(trailXs(poses)).toBeUndefined();
    });
  });
});
