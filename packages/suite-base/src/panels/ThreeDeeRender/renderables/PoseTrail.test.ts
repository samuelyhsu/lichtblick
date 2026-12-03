// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ObjectPool } from "@lichtblick/den/collection";

import { PoseTrail, PoseTrailPoint } from "./PoseTrail";
import { CoordinateFrame, Transform, TransformTree } from "../transforms";

const SEC = 1_000_000_000n;
/** A current time at which every pose of these tests was received recently. */
const NOW = 0n;

function pointAt(
  receiveTime: bigint,
  x: number,
  { messageTime = receiveTime, frameId = "map" }: { messageTime?: bigint; frameId?: string } = {},
): PoseTrailPoint {
  return { receiveTime, messageTime, frameId, position: { x, y: 0, z: 0 } };
}

function makeTree(): TransformTree {
  const tree = new TransformTree(new ObjectPool(Transform.Empty));
  tree.getOrCreateFrame("map");
  return tree;
}

function xs(trail: PoseTrail): number[] {
  return trail.linePoints().map((point) => point.x);
}

describe("PoseTrail", () => {
  it("orders poses by receive time whatever order they arrive in", () => {
    const trail = new PoseTrail();
    trail.insert(pointAt(30n, 3));
    trail.insert(pointAt(10n, 1));
    trail.insert(pointAt(20n, 2));

    trail.update(makeTree(), "map", NOW);

    expect(xs(trail)).toEqual([1, 2, 3]);
  });

  it("ignores a pose delivered twice", () => {
    const trail = new PoseTrail();
    trail.insert(pointAt(10n, 1));
    trail.insert(pointAt(10n, 1));

    expect(trail.size()).toBe(1);
  });

  it("keeps different messages received at the same time", () => {
    const trail = new PoseTrail();
    trail.insert(pointAt(10n, 1, { messageTime: 5n }));
    trail.insert(pointAt(10n, 2, { messageTime: 6n }));

    expect(trail.size()).toBe(2);
  });

  it("drops poses received before the expire time and keeps the one at it", () => {
    const trail = new PoseTrail();
    trail.insert(pointAt(10n, 1));
    trail.insert(pointAt(20n, 2));
    trail.insert(pointAt(30n, 3));

    trail.expire(20n);
    trail.update(makeTree(), "map", NOW);

    expect(xs(trail)).toEqual([2, 3]);
  });

  it("reports a change only when the line points changed", () => {
    const tree = makeTree();
    const trail = new PoseTrail();
    trail.insert(pointAt(10n, 1));

    expect(trail.update(tree, "map", NOW)).toBe(true);
    expect(trail.update(tree, "map", NOW)).toBe(false);

    trail.expire(5n);
    expect(trail.update(tree, "map", NOW)).toBe(false);

    trail.expire(11n);
    expect(trail.update(tree, "map", NOW)).toBe(true);
    expect(trail.linePoints()).toEqual([]);
  });

  it("transforms each pose into the fixed frame at its own message time", () => {
    const tree = makeTree();
    tree.addTransform("odom", "map", 0n, new Transform([10, 0, 0], [0, 0, 0, 1]));
    tree.addTransform("odom", "map", 100n, new Transform([20, 0, 0], [0, 0, 0, 1]));
    const trail = new PoseTrail();
    trail.insert(pointAt(0n, 1, { frameId: "odom" }));
    trail.insert(pointAt(100n, 1, { frameId: "odom" }));

    trail.update(tree, "map", NOW);

    expect(xs(trail)).toEqual([11, 21]);
  });

  it("leaves out poses until their transform is available", () => {
    const tree = makeTree();
    tree.getOrCreateFrame("odom");
    const trail = new PoseTrail();
    trail.insert(pointAt(0n, 1, { frameId: "odom" }));

    expect(trail.update(tree, "map", NOW)).toBe(true);
    expect(trail.linePoints()).toEqual([]);

    tree.addTransform("odom", "map", 0n, new Transform([10, 0, 0], [0, 0, 0, 1]));
    expect(trail.update(tree, "map", NOW)).toBe(true);
    expect(xs(trail)).toEqual([11]);
  });

  it("re-resolves every pose when the fixed frame changes", () => {
    const tree = makeTree();
    tree.addTransform("odom", "map", 0n, new Transform([10, 0, 0], [0, 0, 0, 1]));
    const trail = new PoseTrail();
    trail.insert(pointAt(0n, 1, { frameId: "map" }));
    trail.update(tree, "map", NOW);

    expect(trail.update(tree, "odom", NOW)).toBe(true);

    expect(xs(trail)).toEqual([-9]);
  });

  it("keeps positions unchanged in the fallback frame", () => {
    const trail = new PoseTrail();
    trail.insert(pointAt(0n, 4));

    trail.update(makeTree(), CoordinateFrame.FALLBACK_FRAME_ID, NOW);

    expect(xs(trail)).toEqual([4]);
  });

  it("follows a later transform for a recent pose and keeps a settled one", () => {
    const tree = makeTree();
    tree.addTransform("odom", "map", 0n, new Transform([10, 0, 0], [0, 0, 0, 1]));
    const trail = new PoseTrail();
    trail.insert(pointAt(10n * SEC, 1, { frameId: "odom" }));
    trail.update(tree, "map", 10n * SEC);
    expect(xs(trail)).toEqual([11]);

    // The transform after the pose arrives while the pose is recent: it is interpolated now.
    tree.addTransform("odom", "map", 20n * SEC, new Transform([30, 0, 0], [0, 0, 0, 1]));
    expect(trail.update(tree, "map", 10n * SEC)).toBe(true);
    expect(xs(trail)).toEqual([21]);

    // Once settled, a newer transform no longer moves it.
    tree.addTransform("odom", "map", 15n * SEC, new Transform([0, 0, 0], [0, 0, 0, 1]));
    expect(trail.update(tree, "map", 20n * SEC)).toBe(false);
    expect(xs(trail)).toEqual([21]);
  });

  it("looks up settled poses again once transforms received around them are added", () => {
    // GIVEN poses received at 1 s and 10 s, settled with the only transform known, at 0 s
    const tree = makeTree();
    tree.addTransform("odom", "map", 0n, new Transform([10, 0, 0], [0, 0, 0, 1]));
    const trail = new PoseTrail();
    trail.insert(pointAt(1n * SEC, 1, { frameId: "odom" }));
    trail.insert(pointAt(10n * SEC, 1, { frameId: "odom" }));
    trail.update(tree, "map", 100n * SEC);
    expect(xs(trail)).toEqual([11, 11]);

    // WHEN transforms received at 9 s and 11 s are added late, as preloaded ones are after a seek
    tree.addTransform("odom", "map", 9n * SEC, new Transform([20, 0, 0], [0, 0, 0, 1]));
    tree.addTransform("odom", "map", 11n * SEC, new Transform([20, 0, 0], [0, 0, 0, 1]));
    expect(trail.update(tree, "map", 100n * SEC)).toBe(false);
    trail.transformsAdded(9n * SEC);
    const apply = jest.spyOn(tree, "apply");

    // THEN the pose they surround moves, and the one received long before them is not looked up
    expect(trail.update(tree, "map", 100n * SEC)).toBe(true);
    expect(xs(trail)).toEqual([11, 21]);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("looks up an unreachable frame once per update however many poses it has", () => {
    const tree = makeTree();
    tree.getOrCreateFrame("island");
    const apply = jest.spyOn(tree, "apply");
    const trail = new PoseTrail();
    for (let i = 0n; i < 5n; i++) {
      trail.insert(pointAt(i * SEC, 1, { frameId: "island" }));
    }

    trail.update(tree, "map", 100n * SEC);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(trail.linePoints()).toEqual([]);
  });
});
