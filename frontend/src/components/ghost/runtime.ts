/**
 * The clock everything on the Ghost Lap page runs from.
 *
 * One mutable object, advanced once per frame before anything draws. The 3D
 * scene, the HUD and the engine note all read the same numbers from it, so they
 * cannot disagree, and none of them re-renders React sixty times a second.
 * React only hears about things a person changed: the mode, the camera, who is
 * on track.
 */

import { Matrix4, type PerspectiveCamera } from "three";

import { getTeamColor } from "@/lib/team-colors";
import { engineOf, type EngineId } from "@/lib/ghost/engines";
import { FINE, isWet, type GhostConditions, type WeatherChoice } from "@/lib/ghost/conditions";
import { emptySample, LapPlayer, type LapSample } from "@/lib/ghost/lap";
import {
  autopilot,
  brakeAdvice,
  calibrate,
  settleGear,
  spawn,
  step,
  type CarSpec,
  type DriveInput,
  type DriveState,
  type DriveWorld,
  type IdealLap,
} from "@/lib/ghost/physics";
import { LapRecorder, slotOnGrid, type GridResult } from "@/lib/ghost/result";
import { emptyPose, Road, type RoadPose } from "@/lib/ghost/road";
import type { GhostLap, GhostPayload } from "@/lib/ghost/types";
import { RACER, SWING, VISITOR, wingAt, wingMoves, WingSwitch, zoneAt, zonesFor } from "@/lib/ghost/wings";
import type { RoadPaint } from "./scene/materials";

/** How many of the five reds are on, `t` seconds before (negative) the line. */
export function lightsLit(t: number): number {
  if (t >= 0) return 0;
  return Math.max(0, Math.min(5, Math.floor((t + 5) / 0.85) + 1));
}

export type Mode = "intro" | "watch" | "countdown" | "drive" | "result";
export type CameraId = "director" | "cinema" | "chase" | "onboard" | "trackside" | "heli" | "map";

/** Seconds of run-up shown before the line in the theatre. */
export const RUN_IN = 3;
/** Seconds the theatre keeps rolling after the slowest car finishes. */
export const RUN_OUT = 3.2;
/** Seconds of approach before a driven lap starts. */
export const COUNTDOWN = 5.6;
const STEP = 1 / 120;
const TRAIL_RATE = 60;
const TRAIL_KEEP = 240;

export interface CarFrame {
  x: number; y: number; z: number;
  /** Unit forward and up. */
  fx: number; fy: number; fz: number;
  ux: number; uy: number; uz: number;
  /** Road-wheel angle, radians, positive right. */
  steer: number;
  pitch: number;
  roll: number;
  /** Metres rolled, for spinning the wheels. */
  rolled: number;
  /** How flat the flaps on each wing are lying, 0 to 1. */
  front: number;
  rear: number;
}

export interface Actor {
  id: string;
  label: string;
  name: string;
  team: string;
  /** In the graphics, where team mates have to be told apart. */
  color: string;
  /** On the car itself. */
  paint: string;
  /** The second car a team has here. */
  second: boolean;
  player: LapPlayer;
  sample: LapSample;
  frame: CarFrame;
  /** Seconds behind the car in focus. Negative is ahead. */
  gap: number;
}

export interface DriveResult {
  seconds: number;
  sectors: [number, number, number] | null;
  grid: GridResult;
  lap: GhostLap;
  assisted: boolean;
  /** Personal best before this lap, if there was one. */
  previousBest: number | null;
  best: boolean;
  /** Times all four wheels went over the line. */
  limits: number;
}

export interface GhostState {
  mode: Mode;
  playing: boolean;
  rate: number;
  hero: string;
  visible: readonly string[];
  camera: CameraId;
  paint: RoadPaint;
  /** The weather to show. It never changes the times or the grip. */
  weather: WeatherChoice;
  /** Which generation's engine to hear. Only the sound changes. */
  engine: EngineId;
  autoBrake: boolean;
  steerHelp: boolean;
  result: DriveResult | null;
  /** The visitor's best lap here, if they have set one. */
  best: GhostLap | null;
  bestAssisted: boolean;
  /** Who the visitor races when driving: pole, or the lap they were sent. */
  target: string;
}

export interface SplitEvent {
  sector: 1 | 2 | 3;
  seconds: number;
  /** Against the pole lap's official sector. */
  delta: number | null;
}

export interface DriveEvents {
  split: (event: SplitEvent) => void;
  impact: (speed: number) => void;
}

type Listener = () => void;

const NO_HANDS = (): DriveInput => ({ steer: 0, throttle: 0, brake: 0 });
const CLIP = new Matrix4();

const emptyFrame = (): CarFrame => ({
  x: 0, y: 0, z: 0, fx: 1, fy: 0, fz: 0, ux: 0, uy: 1, uz: 0, steer: 0, pitch: 0, roll: 0, rolled: 0,
  front: 0, rear: 0,
});

/** From the middle of a car to either axle, metres. */
const AXLE_M = 1.7;
/** Nothing that heavy changes direction in less time than this, seconds. */
const SETTLE_S = 0.1;
/** How quickly it comes round, per second. Most of it is over in a quarter of one. */
const SWING_RATE = 15;
/** The short way round from one heading to another. */
const turnFrom = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
/** Seconds a car rolls on for after the line, at the most. */
const AFTER = 12;

export const YOU_COLOR = "#FFAE6A";
export const GUEST_COLOR = "#C9A7FF";
export const GUEST_ID = "GUEST";

/** The second car from a team, told apart by a paler version of its colour. */
function paler(hex: string): string {
  const mix = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(c + (255 - c) * 0.55).toString(16).padStart(2, "0");
  };
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

export class GhostRuntime {
  readonly road: Road;
  readonly spec: CarSpec;
  readonly ideal: IdealLap;
  readonly actors: Actor[];
  readonly pole: Actor;
  /** The visitor's own car: physics when driving, a ghost when replayed. */
  you: Actor | null = null;
  /** A lap somebody sent in a link. */
  guest: Actor | null = null;

  /** Lap clock, seconds. Negative before the line. */
  t = -RUN_IN;
  /** How far into a tunnel the car being watched is, 0 to 1. The scene knows where they are. */
  cover = 0;
  goUnder = (cover: number) => { this.cover = cover; };
  /** Bumped whenever time jumps, so cameras cut instead of swinging. */
  cut = 0;
  /** Wall-clock seconds since the page opened. Never pauses. */
  now = 0;
  /** 1 while the map camera is in use. Set by the camera, read by the scene. */
  mapView = 0;
  /** Where the clock is being wound to, or null when it is just running. */
  private goal: number | null = null;
  private windRate = 0;
  /** Winding far enough that the TV cameras would strobe. */
  rushing = false;
  /** Where the visitor is looking from. Set by the camera, read by sound and labels. */
  readonly view = {
    x: 0, y: 0, z: 0,
    /** Unit right, flat. */
    rx: 1, rz: 0,
    /** On board or right behind, where the wind is loud. */
    close: false,
    /** The shot just changed. Read it with `takeCut`. */
    cut: false,
    /** How many times it has changed, for anybody else who needs to know. */
    cuts: 0,
    /** How exposed the lens is to the rain, 0 to 1. */
    glass: 0,
    /** How shallow the focus is, 0 to 1. Null leaves it to the length of the lens. */
    soft: null as number | null,
    /** How much of the water between the lens and the car in focus to leave out, 0 to 1. */
    clear: 0,
    /** How fast the film is running: under 1 in its slow-motion shots. */
    pace: 1,
    /** World to clip space, column major. */
    matrix: new Float32Array(16),
  };

  car: DriveState | null = null;
  private before: DriveState | null = null;
  /** How far the driven car still has to swing round to where a barrier turned it, and a step ago. */
  private swing = 0;
  private swung = 0;
  private swinging = 0;
  private leftover = 0;
  private recorder: LapRecorder | null = null;
  private world: DriveWorld;
  private limits = 0;
  private wasOff = false;
  private wrongWay = 0;
  /** Whether any help was on at any point of this lap, not just at the flag. */
  private helped = false;
  private splits: number[] = [];
  private startProgress = 0;
  private events: DriveEvents | null = null;
  private input: () => DriveInput = NO_HANDS;
  /** The input as applied, after assists. For the HUD. */
  applied: DriveInput = { steer: 0, throttle: 0, brake: 0 };

  /** Recent positions of the driven car, newest last. */
  private readonly trail = new Float32Array(TRAIL_KEEP * 6);
  private trailCount = 0;
  private trailClock = 0;

  private readonly scratch: RoadPose = emptyPose();
  private readonly ahead: RoadPose = emptyPose();
  private readonly listeners = new Set<Listener>();
  private readonly frames = new Set<(dt: number) => void>();
  private readonly zones: readonly [number, number][];
  private readonly wings = new WeakMap<LapPlayer, ReturnType<typeof wingMoves>>();
  /** The driven car's own switch. */
  private flaps = new WingSwitch(VISITOR);
  /** The camera to go back to after the film. */
  private unfilmed: CameraId = "director";
  private readonly drawn = new Set<(canvas: HTMLCanvasElement) => void>();
  state: GhostState;

  constructor(readonly payload: GhostPayload) {
    this.road = new Road(payload.track);
    this.zones = zonesFor(payload.wings);
    const seen = new Set<string>();
    this.actors = payload.laps.map((lap) => {
      const base = getTeamColor(lap.team).hex;
      const second = seen.has(lap.team);
      seen.add(lap.team);
      return {
        ...this.actor(lap.code, lap.code, `${lap.given} ${lap.family}`, lap.team, second ? paler(base) : base, lap),
        paint: base,
        second,
      };
    });
    this.pole = this.actors.reduce((a, b) => (b.player.seconds < a.player.seconds ? b : a));
    const top = Math.max(...payload.laps.map((lap) => Math.max(...lap.v)));
    const { spec, ideal } = calibrate(this.road, this.pole.player, top);
    this.spec = spec;
    this.ideal = ideal;
    this.world = { road: this.road, spec, ratios: payload.gearRatios };
    this.state = {
      mode: "intro",
      playing: true,
      rate: 1,
      hero: this.pole.id,
      visible: this.actors.slice(0, 3).map((actor) => actor.id),
      camera: "director",
      paint: "none",
      weather: "real",
      engine: engineOf(payload.season),
      autoBrake: true,
      steerHelp: true,
      result: null,
      best: null,
      bestAssisted: false,
      target: this.pole.id,
    };
    this.refresh(0);
  }

  private actor(id: string, label: string, name: string, team: string, color: string, lap: GhostLap): Actor {
    return {
      id, label, name, team, color, paint: color, second: false,
      player: new LapPlayer(lap, this.payload.dt, this.payload.track.length_m, this.payload.gearRatios),
      sample: emptySample(),
      frame: emptyFrame(),
      gap: 0,
    };
  }

  /* ---------------- React side ---------------- */

  get = (): GhostState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(patch: Partial<GhostState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  /** Run something every frame, after the world has moved. */
  onFrame(listener: (dt: number) => void): () => void {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }

  /** Where driving input comes from. Returns the way to let go of the wheel. */
  takeWheel(input: () => DriveInput): () => void {
    this.input = input;
    return () => {
      if (this.input === input) this.input = NO_HANDS;
    };
  }

  /** Be told about sector lines and barriers during a drive. */
  onDriveEvents(events: DriveEvents): () => void {
    this.events = events;
    return () => {
      if (this.events === events) this.events = null;
    };
  }

  /** What the light and the weather were. */
  get conditions(): GhostConditions {
    return this.payload.conditions ?? FINE;
  }

  /** Whether the road is wet in the weather being shown. */
  get wet(): boolean {
    return isWet(this.conditions, this.state.weather);
  }

  /** Called by the camera once it has settled for this frame. */
  setView(camera: PerspectiveCamera, shot: {
    close: boolean; cut: boolean; map: boolean; glass: number; soft: number | null; clear: number; pace: number;
  }) {
    const { view } = this;
    view.x = camera.position.x;
    view.y = camera.position.y;
    view.z = camera.position.z;
    const e = camera.matrixWorld.elements;
    const flat = Math.hypot(e[0], e[2]) || 1;
    view.rx = e[0] / flat;
    view.rz = e[2] / flat;
    view.close = shot.close;
    view.glass = shot.glass;
    view.soft = shot.soft;
    view.clear = shot.clear;
    view.pace = shot.pace;
    if (shot.cut) {
      view.cut = true;
      view.cuts += 1;
    }
    this.mapView = shot.map ? 1 : 0;
    CLIP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray(view.matrix);
  }

  /** True once after each change of shot. */
  takeCut(): boolean {
    const { cut } = this.view;
    this.view.cut = false;
    return cut;
  }

  /* ---------------- Who is where ---------------- */

  find(id: string): Actor | null {
    if (this.you?.id === id) return this.you;
    if (this.guest?.id === id) return this.guest;
    return this.actors.find((actor) => actor.id === id) ?? null;
  }

  get hero(): Actor {
    return this.find(this.state.hero) ?? this.pole;
  }

  /** Everyone on track right now, the car in focus first. */
  onTrack(): Actor[] {
    const { hero } = this;
    const rest = this.state.visible
      .filter((id) => id !== hero.id)
      .map((id) => this.find(id))
      .filter((actor): actor is Actor => actor !== null);
    return [hero, ...rest];
  }

  get driving(): boolean {
    return this.state.mode === "countdown" || this.state.mode === "drive";
  }

  /**
   * The lap clock as it is being shown. The physics moves `t` in whole steps, and
   * the picture is part of a step behind it; anything that moves on screen should
   * go by this, or it would stutter against the display.
   */
  get clock(): number {
    return this.state.mode === "drive" ? this.t + this.leftover - STEP : this.t;
  }

  /** On the way to somewhere else in the lap, much faster than anybody drove it. */
  get winding(): boolean {
    return this.goal !== null;
  }

  /** The cars nearest the camera, each with its place in `onTrack`. */
  nearest(count: number): { actor: Actor; index: number }[] {
    const { view } = this;
    const cars = this.onTrack().map((actor, index) => ({ actor, index }));
    if (cars.length <= count) return cars;
    const away = ({ actor: { frame } }: { actor: Actor }) =>
      (frame.x - view.x) ** 2 + (frame.y - view.y) ** 2 + (frame.z - view.z) ** 2;
    return cars.sort((a, b) => away(a) - away(b)).slice(0, count);
  }

  /** The last moment worth showing in the theatre. */
  get end(): number {
    return Math.max(...this.onTrack().map((actor) => actor.player.seconds)) + RUN_OUT;
  }

  /* ---------------- Theatre controls ---------------- */

  watch(options: { hero?: string; visible?: readonly string[]; from?: number } = {}) {
    // A drive given up part-way leaves nothing to show but an earlier best.
    if (this.car) this.you = this.state.best ? this.visitor(this.state.best) : null;
    this.car = null;
    const hero = options.hero ?? this.state.hero;
    this.set({
      mode: "watch",
      playing: true,
      rate: 1,
      hero: this.find(hero) ? hero : this.pole.id,
      visible: options.visible ?? this.state.visible,
      result: null,
    });
    this.seek(options.from ?? -RUN_IN);
  }

  seek(t: number) {
    this.stopWinding();
    this.t = Math.max(-RUN_IN, Math.min(this.end, t));
    this.cut += 1;
    this.refresh(0);
  }

  private stopWinding() {
    this.goal = null;
    this.rushing = false;
  }

  /**
   * Run the lap forwards or backwards to `t`, rather than jumping there, in
   * about `within` seconds. A drag or a held key calls this over and over, so
   * the pace may rise on the way but never drops.
   */
  windTo(t: number, within = 1.6) {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      this.seek(t);
      return;
    }
    const pace = this.goal === null ? 12 : this.windRate;
    this.goal = Math.max(-RUN_IN, Math.min(this.end, t));
    const far = Math.abs(this.goal - this.t);
    this.windRate = Math.max(pace, far / within);
    this.rushing ||= far > 4;
  }

  /** Wind on from wherever it is already winding to, so held keys add up. */
  windBy(seconds: number) {
    this.windTo((this.goal ?? this.t) + seconds, 0.25);
  }

  /** Go to a place on the lap rather than a time. */
  windToPlace(s: number, within?: number) {
    this.windTo(this.hero.player.timeAt(s), within);
  }

  private wind(dt: number) {
    const left = this.goal! - this.t;
    // Flat out, then easing in, but never so slowly that it crawls.
    const step = Math.min(this.windRate, Math.max(3, Math.abs(left) * 5)) * dt;
    if (step >= Math.abs(left)) {
      this.t = this.goal!;
      this.stopWinding();
    } else {
      this.t += Math.sign(left) * step;
    }
  }

  togglePlay() {
    if (this.state.playing) {
      this.stopWinding();
      this.set({ playing: false });
      return;
    }
    if (this.t >= this.end - 0.05) this.seek(-RUN_IN);
    this.set({ playing: true });
  }

  focus(id: string) {
    const { visible } = this.state;
    this.set({ hero: id, visible: visible.includes(id) ? visible : [...visible, id] });
    this.cut += 1;
    this.refresh(0);
  }

  toggleVisible(id: string) {
    const { visible, hero } = this.state;
    if (id === hero) return;
    this.set({
      visible: visible.includes(id) ? visible.filter((other) => other !== id) : [...visible, id],
    });
  }

  /* ---------------- Driving ---------------- */

  private visitor(lap: GhostLap): Actor {
    return this.actor("YOU", "YOU", "You", "", YOU_COLOR, lap);
  }

  /** Bring back a lap driven on an earlier visit. */
  setBest(lap: GhostLap, assisted: boolean) {
    this.you = this.visitor(lap);
    this.set({ best: lap, bestAssisted: assisted });
  }

  /** Put a lap from a link on track, and make it the one to beat. */
  setGuest(lap: GhostLap, initials: string) {
    this.guest = this.actor(GUEST_ID, initials, initials, "", GUEST_COLOR, lap);
    this.set({ target: GUEST_ID, visible: [this.pole.id, GUEST_ID] });
  }

  /** The car being raced against. */
  get target(): Actor {
    return this.find(this.state.target) ?? this.pole;
  }

  /** Put the visitor on the run down to the line, alongside the pole car. */
  startDrive() {
    const { best } = this.state;
    // While driving, `you` is the physics car; its player is only there so the
    // rest of the page always has one to read.
    this.you = this.visitor(best ?? this.pole.player.lap);
    this.helped = false;
    this.recorder = new LapRecorder(this.payload.dt);
    this.splits = [];
    this.limits = 0;
    this.wasOff = false;
    this.wrongWay = 0;
    this.trailCount = 0;
    this.leftover = 0;
    this.flaps = new WingSwitch(VISITOR);
    this.stopWinding();
    this.t = -COUNTDOWN;
    this.startProgress = 0;
    this.placeOnApproach();
    this.set({
      mode: "countdown",
      playing: true,
      rate: 1,
      hero: "YOU",
      visible: Array.from(new Set([this.target.id, "YOU"])),
      camera: this.state.camera === "onboard" ? "onboard" : "chase",
      paint: "guide",
      result: null,
    });
    this.cut += 1;
    this.refresh(0);
  }

  /** On the approach the car is on rails, so everyone crosses the line together. */
  private placeOnApproach() {
    const { player } = this.target;
    // The speed the car alongside comes down to the line at, to the centimetre.
    const speed = player.inSpeed;
    const line = player.lateralAt(0);
    const i = this.road.indexAt(0);
    // Whichever side of the pole car has more road.
    const side = this.road.halfRight[i] - line > this.road.halfLeft[i] + line ? 1 : -1;
    const lat = Math.max(
      -this.road.halfLeft[i] + 1.2,
      Math.min(this.road.halfRight[i] - 1.2, line + side * 2.7),
    );
    const car = spawn(this.road, 0, lat, speed);
    settleGear(car, this.payload.gearRatios);
    const s = speed * this.t;
    this.road.pose(s, lat, this.scratch);
    car.x = this.scratch.x;
    car.y = this.scratch.y;
    car.z = this.scratch.z;
    car.heading = Math.atan2(this.scratch.tz, this.scratch.tx);
    car.s = s;
    car.progress = s;
    car.lat = lat;
    car.index = this.road.indexAt(s);
    car.throttle = 1;
    this.car = car;
    this.before = { ...car };
    this.swing = this.swung = this.swinging = 0;
  }

  /** Back on the road, pointing the right way, clock still running. */
  recover() {
    const { car } = this;
    if (!car || this.state.mode !== "drive") return;
    const i = car.index;
    const placed = spawn(this.road, car.s, this.ideal.line[i], Math.min(28, this.ideal.speed[i] * 0.6));
    placed.progress = car.progress;
    settleGear(placed, this.payload.gearRatios);
    this.car = placed;
    this.before = { ...placed };
    this.swing = this.swung = this.swinging = 0;
    this.wrongWay = 0;
    this.trailCount = 0;
    this.cut += 1;
  }

  private assisted(car: DriveState): DriveInput {
    const raw = this.input();
    const input = { ...raw };
    const { autoBrake, steerHelp } = this.state;
    if (autoBrake || steerHelp) this.helped = true;
    if (steerHelp) {
      // Leans the wheel towards the racing line. The visitor's own steering
      // counts for more; letting go gets them round, wide and slow.
      const guide = autopilot(car, this.world, this.ideal).steer;
      input.steer =
        Math.abs(raw.steer) < 0.05
          ? guide * 0.62
          : raw.steer * (Math.sign(raw.steer) === Math.sign(guide) || Math.abs(guide) < 0.1 ? 0.78 : 0.6) +
            guide * 0.3;
      input.steer = Math.max(-1, Math.min(1, input.steer));
    }
    if (autoBrake) {
      const advice = brakeAdvice(this.road, this.spec, this.ideal, car.s, car.speed, 0.95);
      if (advice > 0.03) {
        input.brake = Math.max(input.brake, advice);
        input.throttle = 0;
      }
    }
    return input;
  }

  private simulate(dt: number) {
    if (this.state.mode === "countdown") {
      this.t += dt;
      if (this.t < 0) {
        this.placeOnApproach();
        return;
      }
      // Lights out. The clock and the car start from exactly the line.
      this.leftover = this.t;
      this.t = 0;
      this.placeOnApproach();
      this.startProgress = 0;
      this.recorder?.push(0, this.car!);
      this.set({ mode: "drive" });
    } else {
      this.leftover += dt;
    }
    while (this.leftover >= STEP) {
      this.leftover -= STEP;
      this.advance();
      if (this.state.mode !== "drive") return;
    }
  }

  private advance() {
    const car = this.car!;
    this.before = { ...car };
    this.applied = this.assisted(car);
    const from = car.progress;
    const facing = car.heading;
    step(car, this.applied, this.world, STEP);
    this.swung = this.swing;
    // A barrier turns it to face down the road at once. It is seen to come round.
    if (car.impact > 0) this.swing += turnFrom(car.heading, facing);
    this.swinging -= (2 * this.swinging + this.swing * SWING_RATE) * SWING_RATE * STEP;
    this.swing += this.swinging * STEP;
    const start = this.t;
    this.t += STEP;
    const { length } = this.road;

    if (car.impact > 4) this.events?.impact(car.impact);
    if (car.onGrass && !this.wasOff) this.limits += 1;
    this.wasOff = car.onGrass;

    // Facing backwards, or parked: put them back rather than make them ask.
    const i = car.index;
    const along =
      Math.cos(car.heading) * this.road.tangent[i * 3] + Math.sin(car.heading) * this.road.tangent[i * 3 + 2];
    this.wrongWay = along < -0.15 ? this.wrongWay + STEP : 0;
    if (this.wrongWay > 1.1) this.recover();

    const crossing = (s: number) =>
      from < s && car.progress >= s ? start + (STEP * (s - from)) / Math.max(1e-6, car.progress - from) : null;
    const lines = this.payload.sectorLines;
    const official = this.pole.player.lap.sectors;
    if (lines) {
      for (const k of [0, 1] as const) {
        const at = this.splits.length === k ? crossing(lines[k]) : null;
        if (at === null) continue;
        const seconds = at - (this.splits[k - 1] ?? 0);
        this.splits.push(at);
        this.events?.split({
          sector: (k + 1) as 1 | 2,
          seconds,
          delta: official ? seconds - official[k] : null,
        });
      }
    }
    const finish = crossing(length);
    if (finish !== null) {
      this.complete(finish);
      return;
    }
    this.recorder?.push(this.t, car);
  }

  private complete(seconds: number) {
    const rounded = Math.round(seconds * 1000) / 1000;
    const [one, two] = this.splits;
    const sectors: [number, number, number] | null =
      this.splits.length === 2 ? [one, two - one, rounded - two] : null;
    const lap = this.recorder!.finish(rounded, this.road.length, this.car!, sectors);
    const previous = this.state.best;
    const best = !previous || rounded < previous.seconds;
    const assisted = this.helped;
    const official = this.pole.player.lap.sectors;
    if (sectors) {
      this.events?.split({ sector: 3, seconds: sectors[2], delta: official ? sectors[2] - official[2] : null });
    }
    // From here the lap you drove is a ghost like any other.
    this.you = this.visitor(lap);
    this.t = rounded;
    this.car = null;
    this.set({
      mode: "result",
      playing: true,
      camera: "director",
      paint: "none",
      result: {
        seconds: rounded,
        sectors,
        grid: slotOnGrid(rounded, this.payload.grid),
        lap,
        assisted,
        previousBest: previous?.seconds ?? null,
        best,
        limits: this.limits,
      },
      ...(best ? { best: lap, bestAssisted: assisted } : {}),
    });
  }

  /** Seconds behind the car being raced, at the driven car's position. */
  driveDelta(): number {
    if (!this.car) return 0;
    return this.t - this.target.player.timeAt(Math.max(0, this.car.progress));
  }

  /* ---------------- The frame ---------------- */

  /** How fast the lap is running, against the real thing. A film keeps its own time. */
  get pace(): number {
    return this.driving ? 1 : this.state.camera === "cinema" ? this.view.pace : this.state.rate;
  }

  /** Into the film, or back out to whichever camera it was. */
  film(on = this.state.camera !== "cinema") {
    if (on === (this.state.camera === "cinema")) return;
    if (on) this.unfilmed = this.state.camera;
    this.set(on ? { camera: "cinema", playing: true } : { camera: this.unfilmed });
  }

  /** Called with the canvas once each frame has been drawn on it. */
  onDrawn(listener: (canvas: HTMLCanvasElement) => void) {
    this.drawn.add(listener);
    return () => { this.drawn.delete(listener); };
  }

  show(canvas: HTMLCanvasElement) {
    this.drawn.forEach((listener) => listener(canvas));
  }

  tick(elapsed: number) {
    // A tab that was asleep should not teleport anybody.
    const dt = Math.min(0.05, Math.max(0, elapsed));
    this.now += dt;
    if (this.driving) {
      if (this.state.playing) this.simulate(dt);
    } else if (this.goal !== null) {
      // By the real clock, so a slow machine waits no longer than a fast one.
      this.wind(Math.min(0.25, Math.max(0, elapsed)));
    } else if (this.state.playing) {
      this.t += dt * this.pace;
      if (this.t >= this.end) {
        if (this.state.mode === "watch" && this.state.camera !== "cinema") {
          this.t = this.end;
          this.set({ playing: false });
        } else {
          // Behind the title and the result card, and as a film, the lap just
          // keeps coming round.
          this.t = -RUN_IN;
          this.cut += 1;
        }
      }
    }
    this.refresh(dt);
    this.frames.forEach((listener) => listener(dt));
  }

  private refresh(dt: number) {
    const hero = this.hero;
    for (const actor of this.onTrack()) {
      if (actor === this.you && this.car) this.poseDriven(actor, dt);
      else this.poseGhost(actor);
    }
    const s = hero.sample.s;
    for (const actor of this.onTrack()) {
      if (actor === hero) actor.gap = 0;
      else if (this.car && hero === this.you) {
        actor.gap = actor.player.timeAt(Math.max(0, s)) - Math.max(0, this.t);
      } else {
        const clock = Math.min(Math.max(this.t, 0), hero.player.seconds);
        actor.gap = actor.player.timeAt(hero.player.distanceAt(clock)) - clock;
      }
    }
  }

  /** When a car's wings moved, worked out once for each lap. */
  private wingsOf({ id, player }: Actor) {
    let known = this.wings.get(player);
    if (!known) {
      const foot = id === "YOU" || id === GUEST_ID ? VISITOR : RACER;
      known = wingMoves(player, this.zones, -RUN_IN - 1, player.seconds + AFTER, foot);
      this.wings.set(player, known);
    }
    return known;
  }

  /** Straight Mode is allowed somewhere on this circuit. */
  get hasWingZones(): boolean {
    return this.zones.length > 0;
  }

  private poseGhost(actor: Actor) {
    const { player, sample, frame } = actor;
    const t = this.clock;
    player.sample(t, sample);
    const speed = sample.speed / 3.6;
    // Both axles are on the line it drove, so it points from one to the other.
    // At speed, over a little longer than that: the road is known to 10 cm, and
    // at 300 km/h that much unevenness would have it shaking its head.
    const h = Math.max(AXLE_M / Math.max(6, speed), SETTLE_S);
    const front = this.road.pose(player.distanceAt(t + h), player.lateralAt(t + h), this.ahead);
    let fx = front.x, fy = front.y, fz = front.z;
    const back = this.road.pose(player.distanceAt(t - h), player.lateralAt(t - h), this.ahead);
    fx -= back.x; fy -= back.y; fz -= back.z;
    const here = this.road.pose(sample.s, sample.lat, this.scratch);
    // As it comes to a stop the two are in the same place, and say nothing. It
    // goes by the road instead, more and more over its last length.
    const apart = Math.hypot(fx, fy, fz), sure = Math.min(1, apart / AXLE_M);
    const own = apart > 1e-6 ? sure / apart : 0;
    fx = fx * own + here.tx * (1 - sure);
    fy = fy * own + here.ty * (1 - sure);
    fz = fz * own + here.tz * (1 - sure);
    const accel = (player.speedAt(t + 0.12) - player.speedAt(t - 0.12)) / 3.6 / 0.24;
    const bend = this.road.curvatureAt(sample.s + 2);
    this.write(frame, here, fx, fy, fz, bend, speed, accel);
    frame.rolled = sample.s;
    frame.front = this.zones.length ? wingAt(this.wingsOf(actor), t) : 0;
    frame.rear = this.payload.wings?.slippery ? 0 : frame.front;
  }

  private poseDriven(actor: Actor, dt: number) {
    const car = this.car!;
    const before = this.before ?? car;
    const blend = this.state.mode === "drive" ? Math.min(1, this.leftover / STEP) : 1;
    const lerp = (a: number, b: number) => a + (b - a) * blend;
    const { sample, frame } = actor;
    sample.s = car.progress;
    sample.lat = car.lat;
    sample.speed = car.speed * 3.6;
    sample.throttle = car.throttle * 100;
    sample.braking = car.brake > 0.1;
    sample.gear = car.gear;
    const ratio = this.payload.gearRatios[String(car.gear)] ?? 40;
    const rpm = Math.min(12_400, Math.max(4200, sample.speed * ratio));
    // The note should fall into the next gear, not jump there.
    sample.rpm = dt > 0 ? sample.rpm + (rpm - sample.rpm) * (1 - Math.exp(-dt * 38)) : rpm;
    sample.finished = false;

    const here = this.road.pose(car.s, car.lat, this.scratch);
    here.x = lerp(before.x, car.x);
    here.y = lerp(before.y, car.y);
    here.z = lerp(before.z, car.z);
    const was = before.heading + this.swung;
    const heading = was + turnFrom(was, car.heading + this.swing) * blend;
    const fx = Math.cos(heading), fz = Math.sin(heading);
    // Climb with the road, whichever way the nose is pointing.
    const slope = here.ty * (fx * here.tx + fz * here.tz) + here.ry * (fx * here.rx + fz * here.rz);
    const accel = (car.speed - before.speed) / STEP;
    const bend = car.steer * Math.min(0.16, (this.spec.grip * 24) / Math.max(car.speed ** 2, 80));
    this.write(frame, here, fx, slope, fz, bend, car.speed, accel * 0.6);
    if (car.onGrass) frame.y += Math.sin(car.progress * 1.9) * 0.025 + Math.sin(car.progress * 3.1) * 0.02;
    frame.rolled = car.progress;

    // Paused, the wings stay where they are, and standing still is not
    // somewhere the car has been.
    if (!this.state.playing) return;
    this.flaps.step(zoneAt(this.zones, sample.s, this.road.length), sample.throttle, sample.braking);
    const swing = dt / SWING;
    frame.front = Math.max(0, Math.min(1, frame.front + (this.flaps.open ? swing : -swing)));
    frame.rear = this.payload.wings?.slippery ? 0 : frame.front;
    this.trailClock += dt;
    while (this.trailClock >= 1 / TRAIL_RATE) {
      this.trailClock -= 1 / TRAIL_RATE;
      this.trail.copyWithin(0, 6);
      this.trail.set([frame.x, frame.y, frame.z, -frame.fz, 0, frame.fx], (TRAIL_KEEP - 1) * 6);
      this.trailCount = Math.min(TRAIL_KEEP, this.trailCount + 1);
    }
  }

  private write(
    frame: CarFrame, here: RoadPose, fx: number, fy: number, fz: number,
    bend: number, speed: number, accel: number,
  ) {
    frame.x = here.x; frame.y = here.y; frame.z = here.z;
    const length = Math.hypot(fx, fy, fz) || 1;
    frame.fx = fx / length; frame.fy = fy / length; frame.fz = fz / length;
    frame.ux = here.nx; frame.uy = here.ny; frame.uz = here.nz;
    frame.steer = Math.atan(3.4 * bend) * 1.25;
    frame.pitch = Math.max(-0.022, Math.min(0.016, accel * 0.0005));
    frame.roll = Math.max(-0.03, Math.min(0.03, bend * speed * speed * 0.0007));
  }

  /**
   * Where a car was `back` seconds ago, and which way was right.
   *
   * For a recorded lap this is a lookup, so trails are correct the instant you
   * scrub. For the driven car it comes from the last few seconds of history.
   */
  trailAt(actor: Actor, back: number, out: RoadPose): RoadPose {
    if (actor === this.you && this.car) {
      const age = Math.min(this.trailCount - 1, back * TRAIL_RATE);
      if (age < 0) {
        out.x = actor.frame.x; out.y = actor.frame.y; out.z = actor.frame.z;
        out.rx = -actor.frame.fz; out.ry = 0; out.rz = actor.frame.fx;
        return out;
      }
      const at = TRAIL_KEEP - 1 - age;
      const i = Math.floor(at);
      const j = Math.min(TRAIL_KEEP - 1, i + 1);
      const u = at - i;
      const get = (k: number) => this.trail[i * 6 + k] + (this.trail[j * 6 + k] - this.trail[i * 6 + k]) * u;
      out.x = get(0); out.y = get(1); out.z = get(2);
      out.rx = get(3); out.ry = get(4); out.rz = get(5);
      return out;
    }
    const t = this.clock - back;
    return this.road.pose(actor.player.distanceAt(t), actor.player.lateralAt(t), out);
  }
}
