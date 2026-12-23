/**
 * Keyboard, gamepad and touch, turned into one steering wheel and two pedals.
 *
 * Whichever was used last is in charge. On a phone the car accelerates by
 * itself: with two thumbs and no pedals, holding a throttle button is not a
 * decision, it is a cramp.
 */

import type { DriveInput } from "@/lib/ghost/physics";

export type ControlSource = "keyboard" | "gamepad" | "touch";
export type ControlAction = "recover" | "restart" | "camera" | "pause";

const KEYS: Record<string, "left" | "right" | "go" | "stop"> = {
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right",
  ArrowUp: "go", KeyW: "go",
  ArrowDown: "stop", KeyS: "stop", Space: "stop",
};
const ACTIONS: Record<string, ControlAction> = {
  KeyR: "recover", KeyC: "camera", Escape: "pause", KeyP: "pause", Backspace: "restart",
};
const PAD_ACTIONS: [number, ControlAction][] = [[3, "recover"], [2, "camera"], [9, "pause"], [8, "restart"]];

/** Pixels of drag for full lock. */
export const TOUCH_REACH = 64;

/** Stick position to steering: a dead centre, then gentle before it is sharp. */
export function shapeStick(value: number): number {
  const size = Math.abs(value);
  if (size < 0.07) return 0;
  const u = Math.min(1, (size - 0.07) / 0.9);
  return Math.sign(value) * (0.35 * u + 0.65 * u * u);
}

export class DriveControls {
  source: ControlSource;
  private touchSteer = 0;
  private touchBrake = false;
  private onAction: ((action: ControlAction) => void) | null = null;
  private readonly held = new Set<string>();
  private readonly padHeld = new Set<number>();

  constructor(touchFirst: boolean) {
    this.source = touchFirst ? "touch" : "keyboard";
  }

  /** The on-screen wheel, as a share of full drag: -1..1. */
  steerBy(pull: number) {
    this.source = "touch";
    this.touchSteer = shapeStick(pull);
  }

  brakeBy(pressed: boolean) {
    this.source = "touch";
    this.touchBrake = pressed;
  }

  attach(onAction: (action: ControlAction) => void): () => void {
    this.onAction = onAction;
    const typing = (event: KeyboardEvent) =>
      event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [role=dialog]") !== null;
    const down = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event)) return;
      const action = ACTIONS[event.code];
      if (action) {
        event.preventDefault();
        if (!event.repeat) this.onAction?.(action);
        return;
      }
      if (!(event.code in KEYS)) return;
      event.preventDefault();
      this.source = "keyboard";
      this.held.add(event.code);
    };
    const up = (event: KeyboardEvent) => this.held.delete(event.code);
    const drop = () => this.held.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", drop);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", drop);
      this.onAction = null;
      this.held.clear();
      this.touchSteer = 0;
      this.touchBrake = false;
    };
  }

  private pressed(what: "left" | "right" | "go" | "stop"): number {
    for (const code of this.held) if (KEYS[code] === what) return 1;
    return 0;
  }

  private gamepad(): Gamepad | null {
    const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
    return Array.from(pads).find((entry) => entry?.connected) ?? null;
  }

  /** Look for pad buttons that do something once, like pause. Call every frame. */
  poll() {
    const pad = this.gamepad();
    for (const [button, action] of PAD_ACTIONS) {
      const on = pad?.buttons[button]?.pressed ?? false;
      const fresh = on && !this.padHeld.has(button);
      if (on) this.padHeld.add(button);
      else this.padHeld.delete(button);
      if (fresh) this.onAction?.(action);
    }
  }

  private pad(): DriveInput | null {
    const pad = this.gamepad();
    if (!pad) return null;
    const dpad = (pad.buttons[15]?.pressed ? 1 : 0) - (pad.buttons[14]?.pressed ? 1 : 0);
    const steer = dpad || shapeStick(pad.axes[0] ?? 0);
    const throttle = Math.max(pad.buttons[7]?.value ?? 0, pad.buttons[0]?.pressed ? 1 : 0);
    const brake = Math.max(pad.buttons[6]?.value ?? 0, pad.buttons[1]?.pressed ? 1 : 0);
    if (Math.abs(steer) > 0.1 || throttle > 0.1 || brake > 0.1) this.source = "gamepad";
    return { steer, throttle, brake };
  }

  read = (): DriveInput => {
    const pad = this.pad();
    if (this.source === "gamepad" && pad) return pad;
    if (this.source === "touch") {
      return { steer: this.touchSteer, throttle: this.touchBrake ? 0 : 1, brake: this.touchBrake ? 1 : 0 };
    }
    const brake = this.pressed("stop");
    return {
      steer: this.pressed("right") - this.pressed("left"),
      throttle: brake ? 0 : this.pressed("go"),
      brake,
    };
  };
}
