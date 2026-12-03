// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Point } from "../ros";
import { AnyFrameId, makePose, TransformTree } from "../transforms";

/** A pose a topic received, reduced to what its trail draws. */
export type PoseTrailPoint = {
  receiveTime: bigint;
  messageTime: bigint;
  frameId: string;
  /** Position in `frameId`. */
  position: Point;
};

type TrailEntry = PoseTrailPoint & {
  /** `position` in the trail's fixed frame; undefined until a transform to it is available. */
  fixedPosition: Point | undefined;
  /**
   * Whether the next update looks the pose up even once it is older than SETTLE_TIME, because it
   * has not been placed yet or transforms that can move it arrived after it was.
   */
  stale: boolean;
};

const tempInput = makePose();
const tempOutput = makePose();

/**
 * How long after its receive time a pose is looked up again on every update. The transforms around
 * a pose's message time can arrive after the pose, and only then is its position final. Transforms
 * that arrive later still, like preloaded ones, are reported with `transformsAdded()`.
 */
const SETTLE_TIME = 1_000_000_000n;

/**
 * The poses a topic received within its decay time, ordered by receive time, drawn as one line
 * through their positions in the fixed frame.
 *
 * Each position is transformed at its own message time, as decayed point clouds are, and cached
 * once it has settled, because a trail can hold thousands of poses and looking all of them up every
 * frame is too slow. The cache belongs to one fixed frame and is dropped when the fixed frame
 * changes.
 */
export class PoseTrail {
  #entries: TrailEntry[] = [];
  #fixedFrameId: AnyFrameId | undefined;
  #linePoints: Point[] = [];
  #changed = false;
  /** The number of stale entries. */
  #staleCount = 0;

  public size(): number {
    return this.#entries.length;
  }

  /**
   * The fixed-frame positions as of the last `update()`, oldest first. Poses whose transform is
   * not available yet are left out.
   */
  public linePoints(): readonly Point[] {
    return this.#linePoints;
  }

  /**
   * Adds a pose in receive-time order. A pose with the same receive and message time as one
   * already present is the same message delivered twice, which happens when a backfilled range
   * overlaps the live messages, and is ignored.
   */
  public insert(point: PoseTrailPoint): void {
    const entries = this.#entries;
    const index = firstIndexAfter(entries, point.receiveTime);
    for (let i = index - 1; i >= 0 && entries[i]!.receiveTime === point.receiveTime; i--) {
      if (entries[i]!.messageTime === point.messageTime) {
        return;
      }
    }
    entries.splice(index, 0, { ...point, fixedPosition: undefined, stale: true });
    this.#staleCount++;
    this.#changed = true;
  }

  /** Drops the poses received before `expireTime`. */
  public expire(expireTime: bigint): void {
    const count = firstIndexAfter(this.#entries, expireTime - 1n);
    if (count > 0) {
      for (const entry of this.#entries.splice(0, count)) {
        if (entry.stale) {
          this.#staleCount--;
        }
      }
      this.#changed = true;
    }
  }

  /**
   * Makes the poses that transforms received at or after `receiveTime` can move stale. Those are
   * the poses received after it, and up to SETTLE_TIME before it, since the transforms on either
   * side of a pose's message time place it.
   */
  public transformsAdded(receiveTime: bigint): void {
    const entries = this.#entries;
    for (
      let i = firstIndexAfter(entries, receiveTime - SETTLE_TIME - 1n);
      i < entries.length;
      i++
    ) {
      const entry = entries[i]!;
      if (!entry.stale) {
        entry.stale = true;
        this.#staleCount++;
      }
    }
  }

  /**
   * Looks up the stale poses and those received within `SETTLE_TIME` before `currentTime` in
   * `fixedFrameId`, and rebuilds `linePoints`.
   * @returns Whether `linePoints` changed since the last call.
   */
  public update(
    transformTree: TransformTree,
    fixedFrameId: AnyFrameId,
    currentTime: bigint,
  ): boolean {
    const entries = this.#entries;
    if (fixedFrameId !== this.#fixedFrameId) {
      this.#fixedFrameId = fixedFrameId;
      for (const entry of entries) {
        entry.fixedPosition = undefined;
        entry.stale = true;
      }
      this.#staleCount = entries.length;
      this.#changed = true;
    }

    // A lookup only fails when no transform connects the frames at all, whatever the time, so one
    // failure per frame and update is enough.
    const unreachableFrameIds = new Set<string>();
    const settleTime = currentTime - SETTLE_TIME;
    let i = entries.length - 1;
    for (; i >= 0 && entries[i]!.receiveTime >= settleTime; i--) {
      this.#resolve(entries[i]!, transformTree, fixedFrameId, unreachableFrameIds);
    }
    for (let j = 0; j <= i && this.#staleCount > 0; j++) {
      if (entries[j]!.stale) {
        this.#resolve(entries[j]!, transformTree, fixedFrameId, unreachableFrameIds);
      }
    }

    if (!this.#changed) {
      return false;
    }
    this.#changed = false;
    const linePoints = this.#linePoints;
    linePoints.length = 0;
    for (const entry of entries) {
      if (entry.fixedPosition) {
        linePoints.push(entry.fixedPosition);
      }
    }
    return true;
  }

  #resolve(
    entry: TrailEntry,
    transformTree: TransformTree,
    fixedFrameId: AnyFrameId,
    unreachableFrameIds: Set<string>,
  ): void {
    if (unreachableFrameIds.has(entry.frameId)) {
      return;
    }
    // The fallback frame returns the output untouched as the identity transform, so the output
    // starts as the input.
    copyPosition(tempInput.position, entry.position);
    copyPosition(tempOutput.position, entry.position);
    // The destination is the root frame itself, so only the source time matters.
    const output = transformTree.apply(
      tempOutput,
      tempInput,
      fixedFrameId,
      fixedFrameId,
      entry.frameId,
      entry.messageTime,
      entry.messageTime,
    );
    if (!output) {
      unreachableFrameIds.add(entry.frameId);
      return;
    }
    const resolved = output.position;
    if (entry.stale) {
      entry.stale = false;
      this.#staleCount--;
    }
    if (!entry.fixedPosition) {
      entry.fixedPosition = { x: resolved.x, y: resolved.y, z: resolved.z };
      this.#changed = true;
    } else if (
      entry.fixedPosition.x !== resolved.x ||
      entry.fixedPosition.y !== resolved.y ||
      entry.fixedPosition.z !== resolved.z
    ) {
      // Updated in place because `linePoints` holds this object.
      copyPosition(entry.fixedPosition, resolved);
      this.#changed = true;
    }
  }
}

function copyPosition(to: Point, from: Readonly<Point>): void {
  to.x = from.x;
  to.y = from.y;
  to.z = from.z;
}

/** Binary search for the first entry received after `time`. */
function firstIndexAfter(entries: readonly TrailEntry[], time: bigint): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid]!.receiveTime > time) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}
