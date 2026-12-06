'use strict';

const GRAB_SETTINGS = {
  openConfidence: 0.65,
  fistConfidence: 0.65,
  debounceMs: 55,
  transitionMs: 750,
  cooldownMs: 450,
};

const MAX_HAND_FRAME_GAP_MS = 240;

class HandGestures {
  constructor() {
    this.reset();
  }

  reset() {
    this.grabHands = new Map();
    this.lastGrabAt = -Infinity;
  }

  detectGrab(results, now) {
    const settings = GRAB_SETTINGS;
    const handedness = results.handedness ?? results.handednesses ?? [];
    const sides = results.landmarks.map((_, index) => handedness[index]?.[0]?.categoryName);
    const currentHands = new Map();
    let closedFromOpen = false;

    for (const [index, side] of sides.entries()) {
      // A result's array order can change. Never transfer an open palm to another hand.
      if (!side || sides.indexOf(side) !== sides.lastIndexOf(side)) continue;
      const prior = this.grabHands.get(side);
      const state = prior && now - prior.seenAt <= MAX_HAND_FRAME_GAP_MS
        ? prior : { openAt: -Infinity, pose: null, poseSince: now };
      state.seenAt = now;
      currentHands.set(side, state);

      const top = results.gestures?.[index]?.[0];
      let pose = null;
      if (top?.categoryName === 'Open_Palm' && top.score >= settings.openConfidence) pose = 'open';
      if (top?.categoryName === 'Closed_Fist' && top.score >= settings.fistConfidence) pose = 'fist';
      if (pose !== state.pose) {
        state.pose = pose;
        state.poseSince = now;
      }
      if (!pose || now - state.poseSince < settings.debounceMs) continue;

      if (pose === 'open') {
        state.openAt = now;
      } else {
        closedFromOpen ||= now - state.openAt <= settings.transitionMs;
        state.openAt = -Infinity;
      }
    }

    this.grabHands = currentHands;
    if (!closedFromOpen || now - this.lastGrabAt < settings.cooldownMs) return false;
    this.lastGrabAt = now;
    return true;
  }
}
