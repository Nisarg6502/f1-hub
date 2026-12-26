/**
 * The air and the light in it: sun, sky, haze and floodlights.
 *
 * Every surface in the scene is dressed with the same few lines of shader, so
 * the road, the crowd, the car and the spray all sit in the same weather. The
 * sky is drawn once into a texture when the weather changes; after that it is
 * the backdrop, the thing the paint reflects and the light in the shadows, all
 * for the price of a lookup.
 */

import {
  BackSide,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  PMREMGenerator,
  EquirectangularReflectionMapping,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type IUniform,
  type Material,
  type MeshStandardMaterial,
  type WebGLRenderer,
} from "three";

import type { Look } from "@/lib/ghost/conditions";

/** Floodlights near enough to light things one by one. */
export const LAMPS = 10;

export interface AirUniforms {
  [key: string]: IUniform;
  uTime: IUniform<number>;
  uSunDir: IUniform<Vector3>;
  uSunLight: IUniform<Vector3>;
  uHorizon: IUniform<Vector3>;
  uZenith: IUniform<Vector3>;
  uGlow: IUniform<Vector3>;
  uBounce: IUniform<Vector3>;
  uHaze: IUniform<number>;
  uDay: IUniform<number>;
  uWet: IUniform<number>;
  uRain: IUniform<number>;
  uCloud: IUniform<number>;
  /** 0 to 1, how bright the floodlights are. */
  uLampsOn: IUniform<number>;
  /** xyz where the lamp is, w how much it counts. Nearest first. */
  uLamps: IUniform<Vector4[]>;
  /** How many of them to bother with. */
  uLampCount: IUniform<number>;
  /** What is round the car being watched, in all directions, and whether it is known. */
  uProbe: IUniform<Texture | null>;
  uProbeOn: IUniform<number>;
}

export function createAirUniforms(): AirUniforms {
  return {
    uTime: { value: 0 },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uSunLight: { value: new Vector3() },
    uHorizon: { value: new Vector3() },
    uZenith: { value: new Vector3() },
    uGlow: { value: new Vector3() },
    uBounce: { value: new Vector3() },
    uHaze: { value: 0.0005 },
    uDay: { value: 1 },
    uWet: { value: 0 },
    uRain: { value: 0 },
    uCloud: { value: 0 },
    uLampsOn: { value: 0 },
    uLamps: { value: Array.from({ length: LAMPS }, () => new Vector4(0, -100, 0, 0)) },
    uLampCount: { value: LAMPS },
    uProbe: { value: null },
    uProbeOn: { value: 0 },
  };
}

export function applyLook(uniforms: AirUniforms, look: Look) {
  uniforms.uSunDir.value.set(...look.sun);
  uniforms.uSunLight.value.set(...look.sunLight);
  uniforms.uHorizon.value.set(...look.horizon);
  uniforms.uZenith.value.set(...look.zenith);
  uniforms.uGlow.value.set(...look.glow);
  uniforms.uBounce.value.set(...look.bounce);
  uniforms.uHaze.value = look.haze;
  uniforms.uDay.value = look.day;
  uniforms.uWet.value = look.wet;
  uniforms.uRain.value = look.rain;
  uniforms.uCloud.value = look.cloud;
  uniforms.uLampsOn.value = look.lamps;
}

/*
 * `gPow` everywhere, never `pow`. GLSL leaves pow() undefined below zero and
 * drivers return NaN, and one NaN pixel goes through the bloom chain and turns
 * the whole frame black.
 */
export const MATHS = /* glsl */ `
  float gPow(float x, float e) { return pow(max(x, 1e-6), e); }
  float gHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float gNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
      mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }
`;

export const AIR = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunLight;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uGlow;
  uniform vec3 uBounce;
  uniform float uHaze;
  uniform float uDay;
  uniform float uWet;
  uniform float uRain;
  uniform float uCloud;
  uniform float uLampsOn;
  uniform vec4 uLamps[${LAMPS}];
  uniform int uLampCount;
  const vec3 LAMP_TINT = vec3(1.0, 0.965, 0.90);
  const float LAMP_POWER = 1080.0;

  /** Colour of the air itself, looking along \`dir\`. */
  vec3 airColour(vec3 dir) {
    float towards = max(dot(dir, uSunDir), 0.0);
    return mix(uHorizon, uZenith, clamp(dir.y, 0.0, 1.0) * 0.7)
      + uGlow * uDay * 0.35 * gPow(towards, 7.0);
  }

  /** Light from the lamps scattered towards us by a point in the air. */
  vec3 lampScatter(vec3 at) {
    float sum = 0.0;
    for (int i = 0; i < ${LAMPS}; i++) {
      if (i >= uLampCount) break;
      vec3 to = uLamps[i].xyz - at;
      sum += uLamps[i].w / (18.0 + dot(to, to));
    }
    return LAMP_TINT * sum * LAMP_POWER * uLampsOn;
  }

  vec3 throughAir(vec3 colour, vec3 at) {
    vec3 ray = at - cameraPosition;
    float far = length(ray);
    vec3 dir = ray / max(far, 1e-3);
    float lost = 1.0 - exp(-far * uHaze);
    return mix(colour, airColour(dir), lost);
  }
`;

interface Dressing {
  /** Unique per variant: three shares programs between materials by this. */
  key: string;
  vertexHead?: string;
  /** Runs after \`transformed\` exists, and may change it. */
  vertexMain?: string;
  head?: string;
  colour?: string;
  rough?: string;
  normal?: string;
  emissive?: string;
  /** After the material struct is filled in, before any light. */
  material?: string;
  /** Once the light from all round is known, before it lands on anything. */
  around?: string;
  /** After all light has been added up. */
  shade?: string;
  /** On the way out, before the air. */
  out?: string;
  /** Share of the direct glint kept in the dry. Stone and grass have none to speak of. */
  glint?: number;
  /** Leave out the lamp loop where nobody would miss it. */
  lamps?: boolean;
}

type Patch = Parameters<MeshStandardMaterial["onBeforeCompile"]>[0];

/** Put a standard material in the scene's weather, with its own surface. */
export function dress<M extends MeshStandardMaterial>(material: M, uniforms: Record<string, IUniform>, parts: Dressing): M {
  material.fog = false;
  // Where there are no lamps, do not make the graphics driver compile them.
  if (uniforms.uLampCount?.value === 0) material.defines = { ...material.defines, NO_LAMPS: "" };
  material.customProgramCacheKey = () => `ghost-${parts.key}`;
  material.onBeforeCompile = (shader: Patch) => {
    Object.assign(shader.uniforms, uniforms);
    const swap = (source: "vertexShader" | "fragmentShader", chunk: string, after: string, instead = false) => {
      shader[source] = shader[source].replace(
        `#include <${chunk}>`, instead ? after : `#include <${chunk}>\n${after}`,
      );
    };
    swap("vertexShader", "common", `varying vec3 vWorld;\n${parts.vertexHead ?? ""}`);
    if (parts.vertexMain) swap("vertexShader", "begin_vertex", parts.vertexMain);
    swap("vertexShader", "project_vertex", /* glsl */ `
      {
        vec4 at = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          at = instanceMatrix * at;
        #endif
        vWorld = (modelMatrix * at).xyz;
      }`);
    swap("fragmentShader", "common", `varying vec3 vWorld;\nuniform float uTime;\n${MATHS}\n${AIR}\n${parts.head ?? ""}`);
    if (parts.colour) swap("fragmentShader", "color_fragment", parts.colour);
    if (parts.rough) swap("fragmentShader", "metalnessmap_fragment", parts.rough);
    if (parts.normal) swap("fragmentShader", "normal_fragment_maps", parts.normal);
    if (parts.emissive) swap("fragmentShader", "emissivemap_fragment", parts.emissive);
    if (parts.material) swap("fragmentShader", "lights_physical_fragment", parts.material);
    if (parts.lamps !== false) {
      swap("fragmentShader", "lights_fragment_begin", /* glsl */ `
      #ifndef NO_LAMPS
      if (uLampsOn > 0.0) {
        IncidentLight lamp;
        lamp.visible = true;
        for (int i = 0; i < ${LAMPS}; i++) {
          if (i >= uLampCount) break;
          vec3 to = (viewMatrix * vec4(uLamps[i].xyz, 1.0)).xyz - geometryPosition;
          float d2 = dot(to, to);
          lamp.direction = to * inversesqrt(d2);
          lamp.color = LAMP_TINT * (LAMP_POWER * uLampsOn * uLamps[i].w / (d2 + 20.0));
          RE_Direct(lamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        }
      }
      #endif`);
    }
    if (parts.around) swap("fragmentShader", "lights_fragment_maps", parts.around);
    // Through cloud the sun is a direction light mostly comes from, not a disc
    // to see in a puddle. Lamps are only ever lit when that is not the light.
    swap("fragmentShader", "aomap_fragment", /* glsl */ `
      // Shade is blue, but every lit wall across the street takes some of that out of it.
      reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(1.05, 1.0, 0.90), uDay * (1.0 - smoothstep(0.5, 0.9, uCloud)));
      if (uLampsOn <= 0.0) reflectedLight.directSpecular *= 1.0 - 0.96 * smoothstep(0.6, 0.95, uCloud);
      ${parts.glint === undefined ? "" : `reflectedLight.directSpecular *= mix(${parts.glint.toFixed(2)}, 1.0, uWet);`}
      ${parts.shade ?? ""}`);
    swap("fragmentShader", "fog_fragment", `${parts.out ?? ""}\ngl_FragColor.rgb = throughAir(gl_FragColor.rgb, vWorld);`, true);
  };
  return material;
}

/* ------------------------------------------------------------------ */
/* Sky                                                                 */
/* ------------------------------------------------------------------ */

const FULL = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const SKY = /* glsl */ `
  varying vec2 vUv;
  ${MATHS}
  ${AIR}
  uniform float uSeed;
  /** 1 when drawn for things to reflect, where the trackside matters. */
  uniform float uMirror;
  /** 1 to make up some hills, for a circuit whose own are not known. */
  uniform float uHills;

  /**
   * How many layers of noise. A uniform only so that the compiler has to keep
   * the loop: unrolled nine times over, it took a second to build.
   */
  uniform int uLayers;

  float fbm(vec2 p) {
    float sum = 0.0, size = 0.5;
    for (int i = 0; i < 8; i++) {
      if (i >= uLayers) break;
      sum += size * gNoise(p);
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
      size *= 0.5;
    }
    return sum;
  }
  float ridge(float a, float detail) {
    // Wrapped, so there is no seam where the circle closes.
    vec2 ring = vec2(cos(a), sin(a));
    return fbm(ring * detail + uSeed);
  }

  void main() {
    float across = (vUv.x - 0.5) * 6.2831853;
    float up = (vUv.y - 0.5) * 3.14159265;
    vec3 dir = vec3(cos(up) * cos(across), sin(up), cos(up) * sin(across));
    float h = max(dir.y, 0.0);
    float towards = max(dot(dir, uSunDir), 0.0);

    vec3 sky = mix(uHorizon, uZenith, 1.0 - exp(-h * 3.4));
    float open = 1.0 - 0.94 * smoothstep(0.55, 1.0, uCloud);
    sky += uGlow * uDay * (gPow(towards, 5.0) * 0.16 + gPow(towards, 40.0) * 0.42) * exp(-h * 1.2);
    sky += uGlow * uDay * open * (gPow(towards, 900.0) * 5.0 + (1.0 - uMirror) * smoothstep(0.99994, 0.99998, towards) * 160.0);
    // A town's worth of light under a night sky.
    float west = 0.5 + 0.5 * cos(across - 2.4 - uSeed);
    sky += uGlow * (1.0 - uDay) * exp(-h * 6.0) * (0.35 + 0.65 * west);

    if (dir.y > 0.0) {
      vec2 p = dir.xz / (h + 0.14);
      vec2 drift = vec2(fbm(p * 0.7 + uSeed), fbm(p * 0.7 + uSeed + 9.0)) * 1.1;
      vec2 q = p * vec2(1.15, 1.5) + drift + uSeed;
      float n = fbm(q);
      float thicker = fbm(q + uSunDir.xz * 0.16);
      float from = mix(0.66, 0.05, uCloud);
      float cover = smoothstep(from, from + 0.3, n) * smoothstep(0.0, 0.10, h);
      float lit = clamp(0.55 + (n - thicker) * 3.2, 0.0, 1.0);
      vec3 dark = mix(uZenith, uHorizon, 0.55) * mix(0.62, 0.8, uCloud);
      vec3 bright = uHorizon * 0.9 + uSunLight * 0.075 * uDay + uGlow * 0.35 * uDay * gPow(towards, 4.0);
      // Under a night sky it is the ground that lights the cloud.
      bright = mix(uHorizon * 1.25 + uGlow * 0.25, bright, uDay);
      sky = mix(sky, mix(dark, bright, lit), cover * mix(0.82, 0.96, uCloud));
    }

    // Hills on the skyline, most of the way to being air.
    float far = 0.012 + 0.052 * ridge(across, 2.6);
    float near = 0.004 + 0.030 * ridge(across + 2.0, 6.0) + 0.006 * ridge(across, 60.0);
    vec3 air = airColour(normalize(vec3(dir.x, 0.02, dir.z)));
    vec3 land = vec3(0.045, 0.062, 0.035) * (uBounce * 2.0 + uSunLight * 0.12);
    float edge = 0.0016;
    if (uHills > 0.5 || uMirror > 0.5) {
      sky = mix(mix(land, air, 0.80 + 0.18 * uCloud), sky, smoothstep(far - edge, far + edge, dir.y));
      sky = mix(mix(land, air, 0.52 + 0.40 * smoothstep(0.6, 1.0, uCloud)), sky, smoothstep(near - edge, near + edge, dir.y));
    }

    if (uMirror > 0.5) {
      // What stands beside a circuit, for the paint to pick up: a dark line of
      // trees and stands, and the lit hoardings below them.
      float tops = 0.10 + 0.13 * ridge(across, 5.0);
      vec3 stands = vec3(0.10, 0.105, 0.10) * (uBounce * 1.6 + uSunLight * 0.10) + uLampsOn * 0.012;
      sky = mix(stands, sky, smoothstep(tops - 0.03, tops + 0.02, dir.y));
      float board = smoothstep(-0.03, -0.02, dir.y) * (1.0 - smoothstep(0.028, 0.040, dir.y));
      float panel = step(0.35, gHash(vec2(floor(across * 9.0), 4.0)));
      sky = mix(sky, (uBounce + uSunLight * 0.12) * 0.30 + uLampsOn * vec3(0.26, 0.27, 0.29), board * panel * 0.85);
      float row = exp(-abs(dir.y - 0.30) * 90.0) * step(0.86, fract(across * 7.0));
      sky += LAMP_TINT * row * uLampsOn * 5.0;
    }
    vec3 floorLight = uBounce * 0.5 + uSunLight * 0.032 * max(uSunDir.y, 0.0) + uLampsOn * vec3(0.022);
    floorLight = mix(floorLight, mix(uHorizon, uZenith, 0.4) * 0.45, uWet * 0.6);
    // Seen past the edge of the country, the ground is as lost in the air as the
    // last of the country itself.
    if (uMirror < 0.5) floorLight = mix(land * 1.4, air, 1.0 - exp(-2200.0 * uHaze));
    sky = mix(floorLight, sky, smoothstep(-0.012, 0.0, dir.y));
    gl_FragColor = vec4(max(sky, 0.0), 1.0);
  }
`;

const skyTarget = (width: number, height: number, mipmaps: boolean) => {
  const target = new WebGLRenderTarget(width, height, {
    type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: mipmaps,
    minFilter: mipmaps ? LinearMipmapLinearFilter : LinearFilter, magFilter: LinearFilter,
  });
  target.texture.mapping = EquirectangularReflectionMapping;
  target.texture.wrapS = RepeatWrapping;
  return target;
};

/** Paints the sky for a set of conditions, and keeps the results. */
export class Sky {
  readonly backdrop: WebGLRenderTarget;
  private readonly mirror: WebGLRenderTarget;
  private environment: WebGLRenderTarget | null = null;
  private readonly material: ShaderMaterial;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly generator: PMREMGenerator;

  constructor(private readonly gl: WebGLRenderer, uniforms: AirUniforms, seed: number, width: number, hills: boolean) {
    this.backdrop = skyTarget(width, width / 2, true);
    this.mirror = skyTarget(512, 256, false);
    this.material = new ShaderMaterial({
      uniforms: { ...uniforms, uSeed: { value: (seed % 997) / 61 }, uMirror: { value: 0 }, uHills: { value: hills ? 1 : 0 }, uLayers: { value: 6 } },
      vertexShader: FULL, fragmentShader: SKY, depthTest: false, depthWrite: false,
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    // The slowest shader there is to build. Ask for it now, and the driver works
    // on it while the circuit is being put together.
    const before = gl.getRenderTarget();
    gl.setRenderTarget(this.backdrop);
    gl.compile(this.scene, this.camera);
    gl.setRenderTarget(before);
    this.generator = new PMREMGenerator(gl);
    this.generator.compileEquirectangularShader();
  }

  /** Repaint for the current uniforms. Returns what the scene should reflect. */
  paint(): Texture {
    const { gl } = this;
    const before = gl.getRenderTarget();
    const tone = gl.toneMapping;
    gl.toneMapping = NoToneMapping;
    for (const [target, mirror] of [[this.backdrop, 0], [this.mirror, 1]] as const) {
      this.material.uniforms.uMirror.value = mirror;
      gl.setRenderTarget(target);
      gl.render(this.scene, this.camera);
    }
    gl.setRenderTarget(before);
    const next = this.generator.fromEquirectangular(this.mirror.texture);
    this.environment?.dispose();
    this.environment = next;
    gl.toneMapping = tone;
    return next.texture;
  }

  dispose() {
    this.backdrop.dispose();
    this.mirror.dispose();
    this.environment?.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
    this.generator.dispose();
  }
}

export const skyLookup = /* glsl */ `
  uniform sampler2D uSky;
  vec3 skyAt(vec3 dir, float blur) {
    vec2 at = vec2(atan(dir.z, dir.x) * 0.15915494 + 0.5, asin(clamp(dir.y, -1.0, 1.0)) * 0.31830989 + 0.5);
    // The seam behind you would otherwise be filtered across the whole picture.
    return textureLod(uSky, at, blur).rgb;
  }
`;

/** The dome behind everything. Centred on the camera: the sky has no parallax. */
/** `hidden` puts the sky out, for looking straight down at a map. */
export function backdropMaterial(sky: Sky, hidden: IUniform<number> = { value: 0 }): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide, depthWrite: false, fog: false,
    uniforms: { uSky: { value: sky.backdrop.texture }, uHidden: hidden },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = (projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0)).xyww;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float uHidden;
      ${skyLookup}
      void main() { gl_FragColor = vec4(skyAt(normalize(vDir), 0.0) * (1.0 - 0.985 * uHidden), 1.0); }`,
  });
}

/** Unfiltered random bytes, for breaking up banding. */
export function grainTexture(size = 128): DataTexture {
  const data = new Uint8Array(size * size * 4);
  let state = 1234567;
  for (let i = 0; i < data.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = state >>> 24;
  }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export const disposeAll = (materials: Iterable<Material>) => {
  for (const material of materials) material.dispose();
};
