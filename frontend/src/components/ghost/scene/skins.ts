/**
 * Scanned surfaces: tarmac, grass, gravel, concrete, roofs.
 *
 * All of them live in two array textures, colour in one and slope with
 * roughness in the other, because a material may only look at sixteen pictures
 * and the ground alone needs six surfaces.
 */

import {
  DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, SRGBColorSpace, Texture,
  type IUniform, type WebGLRenderer,
} from "three";

import art from "@/lib/ghost/art.json";
import type { GhostArt } from "../scenery";

export type SkinName = "tarmac" | "worn" | "lawn" | "meadow" | "gravel" | "litter" | "concrete" | "pavers" | "plaster" | "sheet" | "tiles" | "sand";

/** Pictures straight onto the graphics card: reading them back first would take a second. */
function stack(gl: WebGLRenderer, pictures: readonly ImageBitmap[], colour: boolean, side: number): DataArrayTexture {
  const depth = Math.max(1, pictures.length);
  const texture = new DataArrayTexture(null, side, side, depth);
  texture.format = RGBAFormat;
  texture.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = Math.min(16, gl.capabilities.getMaxAnisotropy());
  texture.generateMipmaps = true;
  // Only asks for the room. The pictures follow.
  texture.source.dataReady = false;
  texture.needsUpdate = true;
  const fill = () => {
    gl.initTexture(texture);
    const context = gl.getContext() as WebGL2RenderingContext;
    const { __webglTexture: handle } = gl.properties.get(texture) as { __webglTexture?: WebGLTexture };
    if (!handle) return;
    gl.state.activeTexture(context.TEXTURE0);
    gl.state.bindTexture(context.TEXTURE_2D_ARRAY, handle);
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
    context.pixelStorei(context.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    context.pixelStorei(context.UNPACK_ALIGNMENT, 4);
    pictures.forEach((picture, layer) => {
      context.texSubImage3D(context.TEXTURE_2D_ARRAY, 0, 0, 0, layer, side, side, 1, context.RGBA, context.UNSIGNED_BYTE, picture);
    });
    context.generateMipmap(context.TEXTURE_2D_ARRAY);
    gl.state.unbindTexture();
  };
  fill();
  // A phone that took the graphics card away took these with it.
  const again = () => { texture.needsUpdate = true; fill(); };
  gl.domElement.addEventListener("webglcontextrestored", again);
  texture.addEventListener("dispose", () => gl.domElement.removeEventListener("webglcontextrestored", again));
  return texture;
}

/** A picture used as it is. */
export function sheetOf(gl: WebGLRenderer, picture: ImageBitmap, colour: boolean, repeat = false): Texture {
  const texture = new Texture(picture);
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
  if (repeat) texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export interface Skins {
  uniforms: { uSkinC: IUniform<DataArrayTexture>; uSkinN: IUniform<DataArrayTexture>; uFrontC: IUniform<DataArrayTexture>; uFrontN: IUniform<DataArrayTexture> };
  dispose(): void;
}

/** Plain colour, for a visitor whose photographs never arrived. */
function plain(layers: readonly (readonly number[])[], colour: boolean): DataArrayTexture {
  const side = 4;
  const data = new Uint8Array(side * side * 4 * layers.length);
  layers.forEach((layer, k) => {
    for (let i = 0; i < side * side; i += 1) data.set(layer, (k * side * side + i) * 4);
  });
  const texture = new DataArrayTexture(data, side, side, layers.length);
  texture.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

const byte = (linear: number) => Math.round(255 * Math.min(1, 1.055 * linear ** (1 / 2.4) - 0.055));

export function createSkins(gl: WebGLRenderer, pictures: GhostArt | null): Skins {
  if (!pictures) {
    const flat = [128, 128, 217, 255], glass = [128, 128, 0, 255];
    const all = [
      plain(art.skins.map(({ mean }) => [...mean.map(byte), 255]), true), plain(art.skins.map(() => flat), false),
      plain(art.fronts.map(() => [150, 146, 138, 200]), true), plain(art.fronts.map(() => glass), false),
    ];
    return {
      uniforms: { uSkinC: { value: all[0] }, uSkinN: { value: all[1] }, uFrontC: { value: all[2] }, uFrontN: { value: all[3] } },
      dispose: () => all.forEach((texture) => texture.dispose()),
    };
  }
  const side = pictures.skins.colour[0].width, front = pictures.fronts.colour[0].width;
  const all = [
    stack(gl, pictures.skins.colour, true, side), stack(gl, pictures.skins.slope, false, side),
    stack(gl, pictures.fronts.colour, true, front), stack(gl, pictures.fronts.slope, false, front),
  ];
  return {
    uniforms: { uSkinC: { value: all[0] }, uSkinN: { value: all[1] }, uFrontC: { value: all[2] }, uFrontN: { value: all[3] } },
    dispose: () => all.forEach((texture) => texture.dispose()),
  };
}

const float = (value: number) => value.toFixed(4);

/**
 * How the shaders get at them. Needs `uGrit` declared before it.
 *
 * Colour comes back relative to the surface's own average, so that a lawn can
 * be Belgian or Bahraini with the same blades in it.
 */
export const SKIN = /* glsl */ `
  precision highp sampler2DArray;
  uniform sampler2DArray uSkinC;
  uniform sampler2DArray uSkinN;
  struct Skin { vec3 tint; vec2 slope; float rough; };
  /**
   * A surface at a point given in metres, looked at with these derivatives. The
   * slope comes back along the same two axes as the point. Pictures hang with
   * their tops towards minus y, which on the ground is north. Two
   * copies, turned and shifted, take turns by a slow noise: the eye finds the
   * repeat of a single one at once.
   */
  Skin skinAt(float layer, vec2 p, vec2 dx, vec2 dy, float metres, vec3 mean) {
    vec2 a = p / metres, ax = dx / metres, ay = dy / metres;
    const mat2 turn = mat2(0.7986, 0.6018, -0.6018, 0.7986);
    vec2 b = turn * a * 0.83 + 0.37, bx = turn * ax * 0.83, by = turn * ay * 0.83;
    float swap = smoothstep(0.42, 0.58, textureGrad(uGrit, p / 19.0, dx / 19.0, dy / 19.0).g);
    vec3 colour = vec3(0.0), slope = vec3(0.0);
    if (swap < 0.999) {
      colour += textureGrad(uSkinC, vec3(a, layer), ax, ay).rgb * (1.0 - swap);
      vec3 n = textureGrad(uSkinN, vec3(a, layer), ax, ay).rgb;
      slope += vec3(vec2(n.x - 0.502, 0.502 - n.y) * 2.0, n.z) * (1.0 - swap);
    }
    if (swap > 0.001) {
      colour += textureGrad(uSkinC, vec3(b, layer), bx, by).rgb * swap;
      vec3 n = textureGrad(uSkinN, vec3(b, layer), bx, by).rgb;
      // Turned back the way the copy was turned.
      slope += vec3(vec2(n.x - 0.502, 0.502 - n.y) * 2.0 * turn, n.z) * swap;
    }
    return Skin(colour / mean, slope.xy, slope.z);
  }
  /** One copy, kept the way up it was photographed. */
  Skin skinFlat(float layer, vec2 p, vec2 dx, vec2 dy, float metres, vec3 mean) {
    vec3 at = vec3(p / metres, layer);
    vec3 n = textureGrad(uSkinN, at, dx / metres, dy / metres).rgb;
    return Skin(textureGrad(uSkinC, at, dx / metres, dy / metres).rgb / mean, vec2(n.x - 0.502, 0.502 - n.y) * 2.0, n.z);
  }
`;

/** A call for one surface. `scale` stretches it. */
export function skin(name: SkinName, at: string, dx: string, dy: string, options: { scale?: number; flat?: boolean } = {}): string {
  const index = art.skins.findIndex((entry) => entry.name === name);
  const { metres, mean } = art.skins[index];
  return `${options.flat ? "skinFlat" : "skinAt"}(${index}.0, ${at}, ${dx}, ${dy}, ${float(metres * (options.scale ?? 1))}, vec3(${mean.map((v) => float(Math.max(0.004, v))).join(", ")}))`;
}
