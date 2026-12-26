/**
 * Trees: pictures of real ones, turned to face whoever is looking.
 *
 * Each picture comes with a second that says which way every leaf faces, so a
 * tree has a lit side and a dark side and they change with the sun.
 */

import { DoubleSide, MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, Vector4, type Texture } from "three";

import art from "@/lib/ghost/art.json";
import { dress } from "./air";
import { DIM, type WorldUniforms } from "./materials";

export type TreeKind = keyof typeof art.trees.cells;

const CELLS = (Object.entries(art.trees.cells) as [TreeKind, number[][]][])
  .flatMap(([kind, list]) => list.map(([x, y, w, h, tall]) => ({ kind, x, y, w, h, tall })));

/** Which picture for a tree of this kind, and how big its card has to be. */
export function cardFor(kind: TreeKind, roll: number, height: number): { cell: number; wide: number; tall: number } {
  const own = CELLS.flatMap((cell, index) => (cell.kind === kind ? [index] : []));
  const cell = own[Math.floor(roll * own.length) % own.length];
  const { w, h, tall } = CELLS[cell];
  // The tree does not reach the top of its picture.
  const card = height / tall;
  return { cell, wide: (card * w) / h, tall: card };
}

/** How tall each kind stands, against the 8 to 16 metres it was planted at. */
export const STATURE: Record<TreeKind, number> = { oak: 0.95, beech: 1.1, fir: 1.5, poplar: 1.45, palm: 0.85, gum: 0.95, olive: 0.62, bush: 0.24 };

/** Turn a flat card to face whoever is looking, leaning back as they climb. */
const TURN = /* glsl */ `
  {
    vec3 root = instanceMatrix[3].xyz;
    vec3 to = FACING;
    vec3 side = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-4, 0.0, 0.0));
    vec3 back = normalize(vec3(-to.x, 0.0, -to.z) + vec3(1e-4, 0.0, 0.0));
    float lean = clamp(to.y / max(length(to), 1e-3), 0.0, 1.0) * 0.8;
    transformed = side * position.x + (vec3(0.0, 1.0, 0.0) * sqrt(1.0 - lean * lean) + back * lean) * position.y;
    transformed.y += lean * 0.10;
  }
`;
/** Where on the sheet. Half the trees are the other way round. */
const CARD = /* glsl */ `
  {
    vec4 cell = uCells[int(aTree.x + 0.5)];
    float across = fract(aTree.y * 7.31) > 0.5 ? uv.x : 1.0 - uv.x;
    vCard = cell.xy + vec2(across, 1.0 - uv.y) * cell.zw;
  }
`;

export function treeMaterials(uniforms: WorldUniforms, colour: Texture, slope: Texture): { material: MeshStandardMaterial; shadow: MeshDepthMaterial } {
  const own = {
    ...uniforms, uTreeC: { value: colour }, uTreeN: { value: slope },
    uCells: { value: CELLS.map(({ x, y, w, h }) => new Vector4(x, y, w, h).divideScalar(art.trees.sheet)) },
  };
  const sheet = (art.trees.sheet).toFixed(1);
  const material = dress(new MeshStandardMaterial({ roughness: 1, side: DoubleSide, alphaTest: 0.36 }), own, {
    key: "tree",
    glint: 0.04,
    vertexHead: `attribute vec2 aTree; uniform vec4 uCells[${CELLS.length}]; varying vec2 vCard; varying float vTone; varying vec3 vSide; varying vec3 vTo; varying float vMirror; varying float vUpTree;`,
    vertexMain: /* glsl */ `
      ${TURN.replace("FACING", "cameraPosition - root")}
      ${CARD}
      vTone = aTree.y;
      vMirror = fract(aTree.y * 7.31) > 0.5 ? 1.0 : -1.0;
      vUpTree = uv.y;
      {
        vec3 to = cameraPosition - instanceMatrix[3].xyz;
        vSide = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-4, 0.0, 0.0));
        vTo = normalize(vec3(to.x, 0.0, to.z) + vec3(1e-4, 0.0, 0.0));
      }`,
    head: /* glsl */ `
      uniform sampler2D uTreeC; uniform sampler2D uTreeN; uniform float uMap;
      varying vec2 vCard; varying float vTone; varying vec3 vSide; varying vec3 vTo; varying float vMirror; varying float vUpTree;`,
    colour: /* glsl */ `
      {
        // From straight above, a card leaning back would lie across the road.
        if (uMap > 0.6) discard;
        vec4 leaf = texture2D(uTreeC, vCard);
        // Held at the same cover however small it gets, or woods thin out with distance.
        float px = max(length(fwidth(vCard)) * ${sheet}, 1.0);
        // No two the same green, and none of them as green as you remember.
        vec3 col = mix(vec3(dot(leaf.rgb, vec3(0.3, 0.6, 0.1))), leaf.rgb, 0.80);
        col *= mix(vec3(1.05, 1.12, 1.02), vec3(1.62, 1.42, 1.05), vTone * vTone) * (0.80 + 0.45 * fract(vTone * 13.7));
        diffuseColor = vec4(col, clamp((leaf.a - 0.5) * (1.0 + log2(px) * 0.12) + 0.5 + log2(px) * 0.045, 0.0, 1.0));
      }`,
    normal: /* glsl */ `
      {
        vec3 n = texture2D(uTreeN, vCard).rgb * 2.0 - 1.0;
        vec3 facing = normalize(vSide * n.x * vMirror + vec3(0.0, 1.0, 0.0) * (n.y + 0.12) + vTo * max(n.z, 0.05));
        normal = normalize((viewMatrix * vec4(facing, 0.0)).xyz);
      }`,
    shade: /* glsl */ `
      {
        // Light comes through leaves as well as off them.
        vec3 view = normalize(vWorld - cameraPosition);
        float through = gPow(max(dot(view, uSunDir), 0.0), 3.0) * 0.30 + 0.10;
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.05, 1.1, 0.55) * uSunLight * through * 0.55 * uDay * smoothstep(0.15, 0.5, vUpTree);
        // The sky does not reach in under the crown.
        reflectedLight.indirectDiffuse *= 0.42 + 0.72 * smoothstep(0.0, 0.85, vUpTree);
        reflectedLight.indirectSpecular *= 0.12;
      }`,
    out: DIM,
  });
  const shadow = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, alphaTest: 0.4, side: DoubleSide });
  shadow.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, own);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec2 aTree; varying vec2 vCard; uniform vec3 uSunDir; uniform vec4 uCells[${CELLS.length}];`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${TURN.replace("FACING", "uSunDir * vec3(1.0, 0.0, 1.0)")}\n${CARD}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uTreeC; varying vec2 vCard;")
      .replace("#include <alphatest_fragment>", "diffuseColor.a = texture2D(uTreeC, vCard).a;\n#include <alphatest_fragment>");
  };
  shadow.customProgramCacheKey = () => "ghost-tree-shadow-2";
  return { material, shadow };
}
