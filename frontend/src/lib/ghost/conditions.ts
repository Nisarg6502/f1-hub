/**
 * What the light and the weather were, turned into numbers a renderer can use.
 *
 * The payload records where the sun stood when the pole lap began and what the
 * weather station and the tyres said. From that comes one `Look`: every colour
 * and strength in the 3D scene is worked out here, so day, dusk, night and rain
 * are the same scene under different light rather than four sets of art.
 *
 * Cloud is the one thing nobody recorded. It is chosen, never claimed.
 */

export interface GhostConditions {
  /** When the pole lap began, UTC. */
  start: string;
  /** Degrees; azimuth clockwise from north. */
  sun: { azimuth: number; elevation: number };
  compound: string | null;
  /** The road was wet. */
  wet: boolean;
  /** It was raining at the time. */
  rain: boolean;
  air_c: number | null;
  track_c: number | null;
  humidity: number | null;
  wind_ms: number | null;
  /** Degrees the wind blew from, clockwise from north. */
  wind_from: number | null;
}

/** `real` is what happened; the other two are for looking at. */
export type WeatherChoice = "real" | "dry" | "rain";

export type Rgb = [number, number, number];

/**
 * A colourist's four controls: gain per channel, lift per channel, gamma per
 * channel and saturation. `green` is the share of colour left in foliage, which
 * no camera shows as bright as it is.
 */
export interface Grade {
  gain: Rgb;
  lift: Rgb;
  gamma: Rgb;
  saturation: number;
  green: number;
}

export interface Look {
  /** Unit vector towards the main light, world axes (x east, y up, z south). */
  sun: Rgb;
  /** Linear colour times strength of that light. */
  sunLight: Rgb;
  /** 1 in full daylight, 0 at night. */
  day: number;
  /** How wet the road is, 0 to 1. */
  wet: number;
  /** How hard it is raining, 0 to 1. */
  rain: number;
  /** Cloud cover, 0 to 1. */
  cloud: number;
  /** How bright the floodlights are, 0 to 1. */
  lamps: number;
  zenith: Rgb;
  horizon: Rgb;
  /** Light round the sun, low in the sky. */
  glow: Rgb;
  /** Light coming back up off the ground. */
  bounce: Rgb;
  /** Share of light lost to the air per metre. */
  haze: number;
  exposure: number;
  /** How the picture is finished, once it is a picture. */
  grade: Grade;
  /** Rubber: colour of the ring on the tyre. */
  compound: string;
}

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const smooth = (from: number, to: number, value: number) => {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];
const scale = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k];

/** World direction of something at a compass bearing and height, in degrees. */
export function direction(azimuth: number, elevation: number): Rgb {
  const a = (azimuth * Math.PI) / 180;
  const e = (elevation * Math.PI) / 180;
  // x is east and z is south, so north is -z.
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

const COMPOUNDS: Record<string, string> = {
  SOFT: "#e3242b", MEDIUM: "#f2c400", HARD: "#e9e9e6", INTERMEDIATE: "#2fa84f", WET: "#2f74d0",
};

const SUNNY: Grade = { gain: [1.03, 1.015, 1.0], lift: [-0.026, -0.025, -0.018], gamma: [1.08, 1.075, 1.055], saturation: 1.16, green: 0.72 };
const GOLDEN: Grade = { gain: [1.09, 1.0, 0.885], lift: [-0.020, -0.023, -0.012], gamma: [1.02, 1.055, 1.11], saturation: 1.14, green: 0.78 };
const SOAKED: Grade = { gain: [0.975, 1.0, 1.03], lift: [-0.010, -0.004, 0.006], gamma: [1.05, 1.02, 0.985], saturation: 0.9, green: 0.66 };
const NIGHT: Grade = { gain: [1.03, 1.0, 1.01], lift: [-0.016, -0.011, 0.002], gamma: [1.06, 1.03, 0.975], saturation: 1.08, green: 0.8 };

const blend = (a: Grade, b: Grade, t: number): Grade => ({
  gain: mix(a.gain, b.gain, t), lift: mix(a.lift, b.lift, t), gamma: mix(a.gamma, b.gamma, t),
  saturation: a.saturation + (b.saturation - a.saturation) * t, green: a.green + (b.green - a.green) * t,
});

/** Assumed for a round baked before conditions were recorded: a fine afternoon. */
export const FINE: GhostConditions = {
  start: "", sun: { azimuth: 245, elevation: 34 }, compound: null, wet: false, rain: false,
  air_c: null, track_c: null, humidity: null, wind_ms: null, wind_from: null,
};

/** Whether the road is wet under a choice of weather. */
export const isWet = (conditions: GhostConditions, choice: WeatherChoice): boolean =>
  choice === "real" ? conditions.wet : choice === "rain";

/** Whether it is raining under a choice of weather. A shower the cars stayed on slicks for does not count. */
export const isRaining = (conditions: GhostConditions, choice: WeatherChoice): boolean =>
  choice === "real" ? conditions.wet && conditions.rain : choice === "rain";

/** Said wherever the weather on screen is not the weather there was. */
export const forShow = (choice: WeatherChoice): string | null =>
  choice === "real" ? null : choice === "rain" ? "Rain for show" : "Dry road for show";

/** The weather on screen, for somebody who cannot see it. */
export function weatherWords(conditions: GhostConditions, choice: WeatherChoice): string {
  if (choice === "dry") return " on a dry road, for show";
  if (isRaining(conditions, choice)) return choice === "real" ? " in the rain" : " in rain added for show";
  return isWet(conditions, choice) ? " on a wet road" : "";
}

/** What there is to compare the real thing with: rain on a dry lap, a dry road on a wet one. */
export const otherWeather = (conditions: GhostConditions): WeatherChoice => (conditions.wet ? "dry" : "rain");

export function lookFor(conditions: GhostConditions, choice: WeatherChoice, cloudiness = 0.35): Look {
  const wet = isWet(conditions, choice);
  const rain = isRaining(conditions, choice);
  const { azimuth, elevation } = conditions.sun;
  const day = smooth(-7, 5, elevation);
  const cloud = rain ? 1 : wet ? 0.85 : cloudiness;
  const grey = smooth(0.55, 1, cloud);

  // The lower the sun, the more air its light has come through.
  const height = clamp(Math.sin((Math.max(elevation, 0.5) * Math.PI) / 180), 0.03, 1);
  const thickness = 1 / (height + 0.06);
  const through: Rgb = [
    Math.exp(-0.045 * thickness), Math.exp(-0.105 * thickness), Math.exp(-0.235 * thickness),
  ];
  const sunLight = scale(through, 12.5 * day * (1 - 0.93 * grey));

  const low = 1 - smooth(4, 32, elevation);
  const clearZenith: Rgb = mix([0.135, 0.265, 0.53], [0.15, 0.225, 0.4], low);
  const clearHorizon: Rgb = mix([0.52, 0.7, 0.95], [0.95, 0.72, 0.52], low);
  // Overcast: the light comes from everywhere and has no colour of its own.
  const dull = 0.3 + 0.5 * smooth(5, 45, elevation);
  const greyZenith: Rgb = scale([0.42, 0.455, 0.5], dull);
  const greyHorizon: Rgb = scale([0.6, 0.63, 0.67], dull);
  const nightZenith: Rgb = rain ? [0.0125, 0.0147, 0.0165] : [0.0022, 0.0031, 0.0062];
  const nightHorizon: Rgb = rain ? [0.027, 0.031, 0.0335] : [0.0125, 0.0125, 0.0175];

  const zenith = mix(nightZenith, mix(clearZenith, greyZenith, grey), day);
  const horizon = mix(nightHorizon, mix(clearHorizon, greyHorizon, grey), day);
  const glow = mix(
    rain ? [0.02, 0.021, 0.023] : [0.03, 0.022, 0.016],
    scale(mix([1.0, 0.86, 0.66], [2.2, 1.02, 0.42], low), 1 - 0.95 * grey),
    day,
  );
  const dusk = 1 - smooth(-2, 12, elevation);
  const lamps = Math.max(dusk, rain ? 0.55 : 0);

  return {
    // At night the main light is the glow of all the floodlights together, from
    // high up: it is what puts a shadow under the car.
    sun: day > 0.02 ? direction(azimuth, Math.max(elevation, 3)) : direction(azimuth, 62),
    sunLight: day > 0.02 ? sunLight : scale([1.0, 0.97, 0.92], rain ? 0.36 : 0.36),
    day, wet: wet ? 1 : 0, rain: rain ? 1 : 0, cloud, lamps,
    zenith, horizon, glow,
    bounce: scale(mix(horizon, zenith, 0.5), 0.34 + 0.3 * day * (1 - grey)),
    haze: rain ? (day > 0.5 ? 0.0024 : 0.0038) : wet ? 0.0013 : 0.00026 + 0.0003 * low * day,
    exposure: day > 0.02 ? (grey > 0.5 ? 1.1 + 0.5 * (1 - dull) : 0.72 + 0.2 * low) : 1,
    grade: blend(blend(blend(SUNNY, GOLDEN, 1 - smooth(8, 24, elevation)), NIGHT, 1 - day), SOAKED, wet ? 0.85 : 0),
    compound: COMPOUNDS[
      choice === "real" ? (conditions.compound ?? "SOFT") : wet ? "INTERMEDIATE" : "SOFT"
    ] ?? COMPOUNDS.SOFT,
  };
}

/** Local time at the circuit when the lap began, from the sun rather than a clock. */
export function timeOfDay(conditions: GhostConditions): "night" | "dusk" | "evening" | "day" {
  const { elevation } = conditions.sun;
  if (elevation < -8) return "night";
  if (elevation < 3) return "dusk";
  return elevation < 18 ? "evening" : "day";
}
