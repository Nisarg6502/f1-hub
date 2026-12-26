/** The page `shoot.mjs` opens: loads or grows a tree, and draws it flat. */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
// One tree, seen level from `views` sides, drawn as bare colour + cover and as normals.
const gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
gl.outputColorSpace = THREE.LinearSRGBColorSpace; gl.setClearColor(0, 0); document.body.append(gl.domElement);
const unlit = (m, pass) => {
  const map = m.map; if (map) { map.colorSpace = THREE.NoColorSpace; map.anisotropy = 8; }
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide, uniforms: { map: { value: map }, has: { value: map ? 1 : 0 }, tint: { value: m.color ?? new THREE.Color(1,1,1) }, cut: { value: m.alphaTest || 0.35 }, leaf: { value: m.alphaTest > 0 || m.transparent ? 1 : 0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vP; attribute vec3 color; varying vec3 vC; void main(){ vUv = uv; vC = color; vN = normalize(normalMatrix * normal); vec4 p = modelMatrix * vec4(position,1.); vP = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`,
    fragmentShader: `uniform sampler2D map; uniform float has, cut, leaf; uniform vec3 tint; varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying vec3 vC; uniform vec3 mid; uniform vec3 rad;
      void main(){ vec4 t = has > .5 ? texture2D(map, vUv) : vec4(vC,1.); if (t.a < cut) discard; vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
      // A leaf is lit by the crown it is part of more than by the way it happens to hang.
      vec3 round_ = normalize((viewMatrix * vec4(normalize((vP - mid) * vec3(1., .8, 1.)), 0.)).xyz); n = normalize(mix(n, round_, leaf > .5 ? .62 : .25)); if (n.z < 0.05) { n.z = 0.05; n = normalize(n); }
      gl_FragColor = ${pass === "colour" ? "vec4(t.rgb * (has > .5 ? vec3(1.) : tint) * (leaf > .5 ? mix(.42, 1., smoothstep(.22, .86, length((vP - mid) / rad))) : .8), 1.)" : "vec4(n * .5 + .5, 1.)"}; }`,
  });
};
window.load = async (url) => {
  const g = await new GLTFLoader().loadAsync(url);
  const s = new THREE.Scene(); s.add(g.scene); s.updateMatrixWorld(true);
  const names = []; g.scene.traverse((o) => { if (o.isMesh) names.push([o.name, o.geometry.index ? o.geometry.index.count / 3 : 0, o.material.name, o.material.alphaTest, o.material.transparent, !!o.material.map]); });
  for (const k in shelf) delete shelf[k]; window.kept = { s, g }; return JSON.stringify(names.slice(0, 30)) + " n=" + names.length;
};
window.shoot = (pass, turn, w, h, only) => {
  const { s, g } = window.kept; const box = new THREE.Box3();
  g.scene.traverse((o) => { if (o.isMesh) { o.visible = !only || new RegExp(only).test(o.name); if (o.visible) box.expandByObject(o); } });
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  g.scene.traverse((o) => { if (o.isMesh) { o.userData.m ??= o.material; const m = unlit(o.userData.m, pass); m.uniforms.mid = { value: window.kept.mid ?? mid }; m.uniforms.rad = { value: window.kept.rad ?? size.clone().multiplyScalar(.5) }; o.material = m; } });
  const wide = Math.max(size.x, size.z), half = Math.max(wide / 2, (size.y * w) / h / 2) * 1.01, tall = (half * 2 * h) / w;
  const cam = new THREE.OrthographicCamera(-half, half, tall, 0, -100, 200);
  cam.position.set(mid.x + Math.sin(turn) * 60, box.min.y, mid.z + Math.cos(turn) * 60); cam.lookAt(mid.x, box.min.y, mid.z);
  gl.setSize(w, h, false); gl.clear(); gl.render(s, cam);
  return JSON.stringify([size.toArray(), half * 2, tall]) + "|" + gl.domElement.toDataURL("image/png");
};
window.palm = (seed) => {
  // A palm nobody modelled: a leaning trunk and a crown of feathered fronds.
  let r = seed; const rnd = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296);
  const parts = []; const col = (geo, c) => { const n = geo.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const k = .8 + .4 * rnd(); a.set([c[0]*k, c[1]*k, c[2]*k], i * 3); } geo.setAttribute("color", new THREE.BufferAttribute(a, 3)); return geo.index ? geo.toNonIndexed() : geo; };
  const H = 9, lean = .5 + rnd(); const at = (t) => new THREE.Vector3(Math.sin(t * 1.4) * lean, H * t, 0);
  for (let i = 0; i < 60; i++) { const t = i / 60; parts.push(col(new THREE.CylinderGeometry(.17 + .05 * (i % 2) - .05 * t, .2 - .05 * t, H / 58, 10).translate(...at(t).toArray()), i % 2 ? [.42,.35,.27] : [.33,.27,.2])); }
  const top = at(1);
  for (let f = 0; f < 46; f++) {
    const yaw = f * 2.39996, rise = 1.25 - 2.0 * Math.pow(f / 46, .8) + .2 * rnd(), L = 3.1 + rnd() * .9, old = f / 46; const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    let p = top.clone(), a = rise; const pts = []; for (let k = 0; k <= 22; k++) { pts.push(p.clone()); p = p.clone().addScaledVector(dir, Math.cos(a) * L / 22).add(new THREE.Vector3(0, Math.sin(a) * L / 22, 0)); a -= .085 + .03 * rnd(); }
    const c = old > .86 ? [.45,.36,.2] : [.23 + .1 * rnd(), .33 + .1 * rnd(), .12]; const side = new THREE.Vector3(-dir.z, 0, dir.x);
    for (let k = 1; k < 22; k++) for (const w of [-1, 1]) for (let j = 0; j < 3; j++) {
      const q = pts[k].clone().lerp(pts[k + 1] ?? pts[k], j / 3), t = (k + j / 3) / 22, len = .85 * Math.sin(Math.PI * Math.min(1, t * .85 + .15)) + .1, fwd = pts[Math.min(22, k + 1)].clone().sub(pts[k - 1]).normalize();
      const tip = q.clone().addScaledVector(side, w * len * .8).addScaledVector(fwd, len * .5).add(new THREE.Vector3(0, -len * (.25 + .35 * rnd()), 0)); const wide = fwd.clone().multiplyScalar(.035);
      const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute([...q.clone().add(wide).toArray(), ...q.clone().sub(wide).toArray(), ...tip.toArray()], 3)); geo.setAttribute("uv", new THREE.Float32BufferAttribute([0,0,0,0,0,0], 2)); geo.computeVertexNormals(); parts.push(col(geo, c));
    }
  }
  const mesh = new THREE.Mesh(mergeGeometries(parts.map((g) => { for (const k of Object.keys(g.attributes)) if (!["position","normal","uv","color"].includes(k)) g.deleteAttribute(k); return g; })), new THREE.MeshBasicMaterial({ alphaTest: .01 })); const scene = new THREE.Group(); scene.add(mesh); const s = new THREE.Scene(); s.add(scene); s.updateMatrixWorld(true); window.kept = { s, g: { scene } }; return "ok " + parts.length;
};
const shelf = {};
const fetchModel = async (name) => (shelf[name] ??= (await new GLTFLoader().loadAsync(`/models/${name}/${name}_1k.gltf`)).scene);
/** A big tree out of small ones: a trunk, and branches of real foliage set over a crown. */
window.compose = async (seed, spec) => {
  let r = seed; const rnd = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296);
  const all = new THREE.Group();
  const add = async (name, only, matrix) => { const src = await fetchModel(name); src.updateMatrixWorld(true); src.traverse((o) => { if (o.isMesh && new RegExp(only).test(o.material.name)) { const m = new THREE.Mesh(o.geometry, o.material); m.matrixAutoUpdate = false; m.matrix.multiplyMatrices(matrix, o.matrixWorld); all.add(m); } }); };
  const M = (p, q, s) => new THREE.Matrix4().compose(p, q, new THREE.Vector3(s, s, s)), Y = new THREE.Vector3(0, 1, 0);
  if (spec.trunk) await add(spec.trunk.model, spec.trunk.only, M(new THREE.Vector3(0, spec.trunk.down ?? 0, 0), new THREE.Quaternion(), spec.trunk.scale));
  const { at, size, count, bits } = spec.crown; const mid = new THREE.Vector3(0, at, 0), rad = new THREE.Vector3(...size);
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + .5)) / count, a = i * 2.39996 + rnd(), k = Math.sqrt(1 - y * y), deep = i % 5 ? .68 + .2 * rnd() : .3; const bit = bits[Math.floor(rnd() * bits.length)];
    const dir = new THREE.Vector3(Math.cos(a) * k, y, Math.sin(a) * k); if (y < -.45 && !spec.low) dir.y *= .7;
    const p = dir.clone().multiply(rad).multiplyScalar(deep).add(mid); const q = new THREE.Quaternion().setFromUnitVectors(Y, dir.clone().add(new THREE.Vector3(0, .9, 0)).normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(Y, rnd() * 6.28));
    const s = bit.scale * (.85 + .35 * rnd()); await add(bit.model, bit.only, M(p, q, s).multiply(new THREE.Matrix4().makeTranslation(0, -bit.centre, 0)));
  }
  const s = new THREE.Scene(); s.add(all); s.updateMatrixWorld(true); window.kept = { s, g: { scene: all }, mid, rad: rad.clone().multiplyScalar(1.12) }; return "composed " + all.children.length;
};
window.ready = true;
