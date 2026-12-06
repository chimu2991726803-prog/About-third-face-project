'use strict';

const CLAP_SETTINGS = {
  separatedDistance: 1.85, // Average palm widths between centers.
  contactDistance: 1.05,
  minApproachSpeed: 4, // Palm widths per second.
  minApproachStep: 0.24,
  separationMs: 45,
  approachWindowMs: 180,
  cooldownMs: 550,
};

const GRAB_SETTINGS = {
  openConfidence: 0.65,
  fistConfidence: 0.65,
  debounceMs: 55,
  transitionMs: 750,
  cooldownMs: 450,
};

const MAX_HAND_FRAME_GAP_MS = 240;
const PALM_LANDMARKS = [0, 5, 9, 13, 17];

function imageDistance(a, b, aspect) {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

function measurePalm(hand, aspect) {
  const center = { x: 0, y: 0 };
  for (const index of PALM_LANDMARKS) {
    center.x += hand[index].x / PALM_LANDMARKS.length;
    center.y += hand[index].y / PALM_LANDMARKS.length;
  }
  // An edge-on palm narrows in the image. Palm length provides a scale floor.
  const width = Math.max(
    imageDistance(hand[5], hand[17], aspect),
    imageDistance(hand[0], hand[9], aspect) * 0.65,
  );
  return { center, width };
}

class HandGestures {
  constructor() {
    this.reset();
  }

  reset() {
    this.resetClapMotion();
    this.grabHands = new Map();
    this.lastClapAt = -Infinity;
    this.lastGrabAt = -Infinity;
  }

  resetClapMotion() {
    this.clapSample = null;
    this.clapSeparatedAt = null;
    this.clapArmed = false;
    this.clapApproachAt = -Infinity;
  }

  detectClap(hands, aspect, now) {
    if (hands.length !== 2) {
      this.resetClapMotion();
      return false;
    }

    const [first, second] = hands.map((hand) => measurePalm(hand, aspect));
    const scale = (first.width + second.width) / 2;
    if (!Number.isFinite(scale) || scale <= 0) {
      this.resetClapMotion();
      return false;
    }

    const distance = imageDistance(first.center, second.center, aspect) / scale;
    const settings = CLAP_SETTINGS;
    if (!this.clapSample || now - this.clapSample.time > MAX_HAND_FRAME_GAP_MS) {
      this.resetClapMotion();
    }
    const previous = this.clapSample;
    this.clapSample = { distance, time: now };

    if (distance >= settings.separatedDistance) {
      this.clapSeparatedAt ??= now;
      if (now - this.clapSeparatedAt >= settings.separationMs) {
        this.clapArmed = true;
        this.clapApproachAt = -Infinity;
      }
      return false;
    }
    this.clapSeparatedAt = null;
    if (!this.clapArmed || !previous || now <= previous.time) return false;

    const step = previous.distance - distance;
    const approachSpeed = step / ((now - previous.time) / 1000);
    if (step >= settings.minApproachStep && approachSpeed >= settings.minApproachSpeed) {
      this.clapApproachAt = now;
    } else if (step < -settings.minApproachStep) {
      this.clapApproachAt = -Infinity;
    }
    if (distance > settings.contactDistance) return false;

    // Consume the approach even if it was slow or the last clap is cooling down.
    this.clapArmed = false;
    if (now - this.clapApproachAt > settings.approachWindowMs ||
        now - this.lastClapAt < settings.cooldownMs) return false;
    this.lastClapAt = now;
    return true;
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
