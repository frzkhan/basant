import * as THREE from 'three';

// The sim's 2D sky plane is tilted back from the rooftops by this angle.
export const SKY_TILT = THREE.MathUtils.degToRad(50);
export const ROOF_HEIGHT = 12;

import { themeFor } from './themes.js';

function rand(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Lambert material that paints windows, ledges and ground shading onto plain boxes,
// so the whole city stays one cheap draw call with no textures.
function makeBuildingMaterial(litWindows = 0.07) {
  const mat = new THREE.MeshLambertMaterial();
  mat.customProgramCacheKey = () => 'building';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLit = { value: 1 - litWindows };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;\nvarying vec3 vWNormal;\nvarying float vHeight;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 bWorld = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorldPos = bWorld.xyz;
        vWNormal = normalize(mat3(instanceMatrix) * normal);
        vHeight = instanceMatrix[1][1];`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldPos; varying vec3 vWNormal; varying float vHeight; uniform float uLit;
        float bHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float ao = mix(0.5, 1.0, smoothstep(0.0, 8.0, vWorldPos.y));
        if (abs(vWNormal.y) < 0.5) {
          float hc = abs(vWNormal.x) > 0.5 ? vWorldPos.z : vWorldPos.x;
          vec2 cell = vec2(floor(hc / 3.2), floor(vWorldPos.y / 3.0));
          vec2 f = vec2(fract(hc / 3.2), fract(vWorldPos.y / 3.0));
          float win = step(0.3, f.x) * step(f.x, 0.72) * step(0.3, f.y) * step(f.y, 0.8);
          win *= step(1.5, vWorldPos.y) * step(vWorldPos.y, vHeight - 1.3);
          float h = bHash(cell + vec2(floor(vWorldPos.x * 0.07), floor(vWorldPos.z * 0.07)) * 13.0);
          win *= step(0.2, h);
          vec3 glass = mix(vec3(0.16, 0.18, 0.24), vec3(1.0, 0.78, 0.45), step(uLit, h));
          float shutter = step(0.75, h) * step(h, uLit) * step(0.8, uLit);
          glass = mix(glass, diffuseColor.rgb * 0.55, shutter);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.9);
          diffuseColor.rgb *= 1.0 - 0.2 * step(vHeight - 0.7, vWorldPos.y) * step(2.5, vHeight);
        } else if (vWNormal.y > 0.5) {
          diffuseColor.rgb *= 1.1;
        }
        diffuseColor.rgb *= ao;`,
      );
  };
  return mat;
}

function cloudTexture(r) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d');
  for (let i = 0; i < 14; i++) {
    const x = 50 + r() * 156, y = 55 + r() * 35, rad = 22 + r() * 30;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, rad, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * The scene: camera and the tilted sky plane stay; the surroundings (sky, light, city, skyline, people)
 * are rebuilt from a location's theme with setTheme(id).
 */
export function createScene(anchors, playerColors, themeId = 'old-city') {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 2500);

  // Everything in the sim lives inside this tilted group: local (x, y, 0) = sim (x, y).
  const skyGroup = new THREE.Group();
  skyGroup.position.set(0, ROOF_HEIGHT + 1.9, 0); // lines start at the flier's raised hands
  skyGroup.rotation.x = SKY_TILT - Math.PI / 2;
  scene.add(skyGroup);

  let env = null;
  let seats = new Map();
  function setTheme(id) {
    if (env && env.id === id) return env.theme;
    if (env) {
      scene.remove(env.group);
      disposeTree(env.group);
    }
    env = buildEnvironment(themeFor(id), anchors, playerColors);
    env.id = id;
    scene.add(env.group);
    scene.fog = env.fog;
    // Lines start at the fliers' raised hands: on a roof, or on the ground for beach and park locations.
    skyGroup.position.y = env.standHeight + 1.9;
    skyGroup.updateMatrixWorld(true);
    env.setSeats(seats);
    return env.theme;
  }
  setTheme(themeId);

  return {
    scene, camera, skyGroup, setTheme,
    get theme() { return env.theme; },
    get standHeight() { return env.standHeight; },
    update: (t) => env.update(t),
    setSeats(map) { seats = map; env.setSeats(map); },
  };
}

function disposeTree(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) { m.map?.dispose(); m.dispose(); }
  });
}

function buildEnvironment(theme, anchors, playerColors) {
  const group = new THREE.Group();
  const SKY = theme.sky;
  const SUN_DIR = new THREE.Vector3(...theme.sunDir).normalize();
  const WALL_COLORS = theme.walls;
  const r = rand(theme.seed);
  // Most locations fly from rooftops; 'beach' and 'park' fly from the ground.
  const onGround = !!theme.stand;
  const beach = theme.stand === 'beach';
  const park = theme.stand === 'park';
  const STAND = onGround ? 0 : ROOF_HEIGHT;
  const SHORE = -40; // beach: where the sand meets the water
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const euler = new THREE.Euler();
  const color = new THREE.Color();

  // ---------- Sky: gradient, sun disc and glow ----------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(SKY.top) },
      middle: { value: new THREE.Color(SKY.middle) },
      horizon: { value: new THREE.Color(SKY.horizon) },
      sunColor: { value: new THREE.Color(SKY.sun) },
      sunDir: { value: SUN_DIR },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 middle; uniform vec3 horizon; uniform vec3 sunColor; uniform vec3 sunDir; varying vec3 vDir;
      void main(){
        float h = vDir.y;
        vec3 c = mix(horizon, middle, smoothstep(-0.02, 0.22, h));
        c = mix(c, top, smoothstep(0.22, 0.85, h));
        float s = max(dot(normalize(vDir), sunDir), 0.0);
        c += sunColor * (pow(s, 8.0) * 0.35 + pow(s, 60.0) * 0.5);
        c = mix(c, sunColor, smoothstep(0.9993, 0.9996, s));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 16), skyMat));
  const fog = new THREE.Fog(theme.fog.color, theme.fog.near, theme.fog.far);

  group.add(new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity));
  const sun = new THREE.DirectionalLight(theme.sunLight.color, theme.sunLight.intensity);
  sun.position.copy(SUN_DIR).multiplyScalar(400);
  group.add(sun);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), new THREE.MeshLambertMaterial({ color: theme.ground }));
  ground.rotation.x = -Math.PI / 2;
  group.add(ground);

  // ---------- City ----------
  const buildingMat = makeBuildingMaterial(theme.litWindows);
  const SEA_EDGE = -470; // with a sea, the city stops here and water runs to the horizon
  const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const buildings = [];
  const trees = [];
  if (beach) {
    // The city sits on a headland to the left of the beach, high-rises toward the point.
    for (let gx = -1000; gx <= -440; gx += 16) {
      for (let gz = -680; gz <= 220; gz += 16) {
        if (r() < 0.1) continue;
        const x = gx + (r() - 0.5) * 4, z = gz + (r() - 0.5) * 4;
        const tower = r() < 0.15 + (z < -250 ? 0.25 : 0);
        const w = tower ? 14 + r() * 8 : 10 + r() * 5;
        buildings.push({ x, z, w, d: w * (0.8 + r() * 0.4), h: tower ? 35 + r() * 85 : 6 + r() * 14, color: WALL_COLORS[Math.floor(r() * WALL_COLORS.length)] });
      }
    }
  }
  if (!onGround) for (let gx = -480; gx <= 480; gx += 15) {
    for (let gz = -680; gz <= 140; gz += 15) {
      const x = gx + (r() - 0.5) * 4;
      const z = gz + (r() - 0.5) * 4;
      if (Math.abs(z) < 12 && anchors.some((a) => Math.abs(a - x) < 14)) continue; // fighter rooftops
      if (z > 8 && z < 50 && Math.abs(x) < 24) continue; // keep the camera's view clear
      if (theme.sea && z < SEA_EDGE) continue;
      if (r() < theme.treeChance) {
        if (z < 8) trees.push({ x, z, s: 3 + r() * 2.5 }); // none behind the row, where the camera roams
        continue;
      }
      // Behind the fighters' row buildings stay low so they never hide the rooftops.
      const h = z > 8 ? 3 + r() * 4 : (5 + r() * 13 + (r() < 0.06 ? 8 : 0)) * theme.heightScale;
      buildings.push({ x, z, w: 9 + r() * 5, d: 9 + r() * 5, h, color: WALL_COLORS[Math.floor(r() * WALL_COLORS.length)] });
    }
  }
  const fighterRoofs = anchors.map((a, i) => ({ x: a, z: 0, w: 13, d: 13, h: ROOF_HEIGHT, color: WALL_COLORS[(i * 5 + 2) % WALL_COLORS.length], fighter: true }));
  if (!onGround) buildings.push(...fighterRoofs);
  if (park) {
    // A ring of tall trees around the lawns: a belt behind the fliers, groves at the sides, a far band
    // toward the hills. The middle stays open so kites have room.
    for (let i = 0; i < 520; i++) {
      const band = r();
      let x, z;
      if (band < 0.45) { x = (r() * 2 - 1) * 700; z = -150 - r() * 330; }
      else if (band < 0.75) { x = (r() < 0.5 ? -1 : 1) * (390 + r() * 260); z = -140 + r() * 260; }
      else { x = (r() * 2 - 1) * 900; z = 95 + r() * 120; }
      trees.push({ x, z, s: 3.5 + r() * 3 });
    }
  }

  const city = new THREE.InstancedMesh(boxGeo, buildingMat, buildings.length);
  buildings.forEach((b, i) => {
    city.setMatrixAt(i, m.makeScale(b.w, b.h, b.d).setPosition(b.x, 0, b.z));
    city.setColorAt(i, color.set(b.color));
  });
  group.add(city);

  // Parapets and stair huts on the nearer roofs give every rooftop a lived-in silhouette.
  const near = buildings.filter((b) => b.z > -320);
  const parapets = [];
  const huts = [];
  for (const b of near) {
    const t = 0.45, ph = 1.1;
    const c = color.set(b.color).multiplyScalar(0.85).getHex();
    parapets.push({ x: b.x, y: b.h, z: b.z - b.d / 2 + t / 2, sx: b.w, sy: ph, sz: t, c });
    parapets.push({ x: b.x, y: b.h, z: b.z + b.d / 2 - t / 2, sx: b.w, sy: ph, sz: t, c });
    parapets.push({ x: b.x - b.w / 2 + t / 2, y: b.h, z: b.z, sx: t, sy: ph, sz: b.d, c });
    parapets.push({ x: b.x + b.w / 2 - t / 2, y: b.h, z: b.z, sx: t, sy: ph, sz: b.d, c });
    if (!b.fighter && r() < 0.3) {
      huts.push({ x: b.x + (r() - 0.5) * b.w * 0.4, y: b.h, z: b.z + (r() - 0.5) * b.d * 0.4, sx: 3.2, sy: 2.6, sz: 3.2, c: color.set(b.color).offsetHSL(0, -0.05, 0.06).getHex() });
    }
  }
  const props = [...parapets, ...huts];
  const propMesh = new THREE.InstancedMesh(boxGeo, buildingMat, props.length);
  props.forEach((p, i) => {
    propMesh.setMatrixAt(i, m.makeScale(p.sx, p.sy, p.sz).setPosition(p.x, p.y, p.z));
    propMesh.setColorAt(i, color.setHex(p.c));
  });
  group.add(propMesh);

  // Water tanks: black and white plastic tanks on many roofs.
  const tankGeo = new THREE.CylinderGeometry(1.1, 1.1, 2.1, 12).translate(0, 1.05, 0);
  const tankBuildings = buildings.filter((b) => !b.fighter && r() < theme.tanks);
  const tankMesh = new THREE.InstancedMesh(tankGeo, new THREE.MeshLambertMaterial(), tankBuildings.length);
  tankBuildings.forEach((b, i) => {
    tankMesh.setMatrixAt(i, m.makeTranslation(b.x + (r() - 0.5) * b.w * 0.5, b.h, b.z + (r() - 0.5) * b.d * 0.5));
    tankMesh.setColorAt(i, color.set(r() < 0.7 ? '#2d2d35' : '#e8e4dc'));
  });
  group.add(tankMesh);

  // Trees in the gaps between buildings.
  const treeGeo = new THREE.IcosahedronGeometry(1, 1);
  const treeMesh = new THREE.InstancedMesh(treeGeo, new THREE.MeshLambertMaterial({ flatShading: true }), trees.length);
  trees.forEach((t, i) => {
    treeMesh.setMatrixAt(i, m.makeScale(t.s * 1.4, t.s * 1.2, t.s * 1.4).setPosition(t.x, t.s * 1.3, t.z));
    treeMesh.setColorAt(i, color.set(theme.trees[r() < 0.5 ? 0 : 1]));
  });
  group.add(treeMesh);

  // Distant skyline and landmarks (generic shapes, no real landmark).
  buildSkyline(theme, group, r, buildingMat);
  if (theme.sea) {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(5000, 2400), new THREE.MeshLambertMaterial({ color: theme.sea }));
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(0, 0.3, SEA_EDGE - 1200);
    group.add(sea);
  }

  if (beach) buildBeach(theme, group, r, anchors, SHORE);
  if (park) buildPark(theme, group, r, anchors);

  // Jharokhas: carved wooden balconies jutting from the house fronts that face the fliers.
  if (theme.balconies) {
    const wood = new THREE.MeshLambertMaterial({ color: '#5a3a24' });
    const list = buildings.filter((b) => !b.fighter && b.h > 7 && b.z > -300 && r() < theme.balconies);
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0.5);
    const mesh = new THREE.InstancedMesh(geo, wood, list.length * 2);
    list.forEach((b, i) => {
      const y = 3 + r() * (b.h - 6), w = Math.min(b.w * 0.6, 3 + r() * 3);
      mesh.setMatrixAt(i * 2, m.makeScale(w, 2.4, 1.3).setPosition(b.x + (r() - 0.5) * (b.w - w) * 0.6, y, b.z + b.d / 2));
      mesh.setMatrixAt(i * 2 + 1, m.makeScale(w + 0.6, 0.35, 1.7).setPosition(b.x, y + 2.4, b.z + b.d / 2)); // little roof
    });
    group.add(mesh);
  }

  // ---------- Festival: bunting between the fighters' rooftops ----------
  if (!onGround) {
  const flagGeo = new THREE.BufferGeometry();
  flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.55, 0, 0, 0.55, 0, 0, 0, -1.1, 0], 3));
  flagGeo.computeVertexNormals();
  const flagColors = ['#e63946', '#ffb703', '#06d6a0', '#118ab2', '#f72585', '#ffffff', '#fb8500'];
  const flags = [];
  const stringPts = [];
  const sorted = [...anchors].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) {
    for (const zEdge of [-6.2, 6.2]) {
      const x0 = sorted[i] + 6.5, x1 = sorted[i + 1] - 6.5, y0 = ROOF_HEIGHT + 3.2;
      const n = Math.max(6, Math.floor((x1 - x0) / 2.2));
      let prev = null;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const p = new THREE.Vector3(x0 + (x1 - x0) * t, y0 - Math.sin(Math.PI * t) * 3.5, zEdge);
        if (prev) stringPts.push(prev, p);
        prev = p;
        if (k > 0 && k < n) flags.push({ p, c: flagColors[(k + i) % flagColors.length] });
      }
    }
  }
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(stringPts), new THREE.LineBasicMaterial({ color: '#5a4636' })));
  const flagMesh = new THREE.InstancedMesh(flagGeo, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), flags.length);
  flags.forEach((f, i) => {
    flagMesh.setMatrixAt(i, m.makeTranslation(f.p.x, f.p.y, f.p.z));
    flagMesh.setColorAt(i, color.set(f.c));
  });
  group.add(flagMesh);
  // Bunting posts at the fighters' roof corners.
  const postGeo = new THREE.CylinderGeometry(0.12, 0.12, 3.4, 6).translate(0, 1.7, 0);
  const posts = new THREE.InstancedMesh(postGeo, new THREE.MeshLambertMaterial({ color: '#6b4a2f' }), anchors.length * 4);
  anchors.forEach((a, i) => {
    [[-6.2, -6.2], [6.2, -6.2], [-6.2, 6.2], [6.2, 6.2]].forEach(([dx, dz], j) => posts.setMatrixAt(i * 4 + j, m.makeTranslation(a + dx, ROOF_HEIGHT, dz)));
  });
  group.add(posts);
  }

  // ---------- People ----------
  const skinTones = ['#8d5a3b', '#a8724e', '#c68d64', '#70462c'];
  const clothes = ['#e63946', '#ffb703', '#2a9d8f', '#f4f1de', '#7b2cbf', '#118ab2', '#f72585', '#fb8500', '#3d405b'];
  // Spectators on nearby roofs, bobbing and cheering.
  const spectators = [];
  if (beach) {
    // Families along the waterline and crowds at both ends of the beach.
    for (let i = 0; i < 160; i++) {
      const x = (r() * 2 - 1) * 420, z = SHORE + 4 + r() * 22;
      spectators.push({ x, y: 0, z, phase: r() * 10, speed: 2 + r() * 4, s: 0.75 + r() * 0.35 });
    }
    for (let i = 0; i < 80; i++) {
      const side = r() < 0.5 ? -1 : 1;
      spectators.push({ x: side * (370 + r() * 80), y: 0, z: -10 + r() * 60, phase: r() * 10, speed: 2 + r() * 4, s: 0.8 + r() * 0.3 });
    }
  }
  if (park) {
    // Families spread over the lawns in front of the fliers and along the sides.
    for (let i = 0; i < 220; i++) {
      const x = (r() * 2 - 1) * 380, z = -95 + r() * 80;
      if (anchors.some((a) => Math.abs(a - x) < 4 && z > -10)) continue;
      spectators.push({ x, y: 0, z, phase: r() * 10, speed: 2 + r() * 4, s: 0.75 + r() * 0.35 });
    }
  }
  for (const b of buildings) {
    if (onGround) break;
    if (b.fighter || b.z < -110 || b.z > 45 || r() > 0.35) continue;
    const n = 1 + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) {
      spectators.push({ x: b.x + (r() - 0.5) * b.w * 0.6, y: b.h, z: b.z + (r() - 0.5) * b.d * 0.6, phase: r() * 10, speed: 2 + r() * 4, s: 0.85 + r() * 0.25 });
    }
  }
  const bodyGeo = new THREE.CylinderGeometry(0.42, 0.52, 1.45, 8).translate(0, 0.72, 0);
  const headGeo = new THREE.SphereGeometry(0.34, 10, 8).translate(0, 1.82, 0);
  const specBodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshLambertMaterial(), spectators.length);
  const specHeads = new THREE.InstancedMesh(headGeo, new THREE.MeshLambertMaterial(), spectators.length);
  spectators.forEach((s, i) => {
    specBodies.setColorAt(i, color.set(clothes[Math.floor(r() * clothes.length)]));
    specHeads.setColorAt(i, color.set(skinTones[Math.floor(r() * skinTones.length)]));
  });
  group.add(specBodies, specHeads);

  // Fliers: one with arms up holding the line, a helper beside holding the charkhi (spool).
  const fliers = [];
  anchors.forEach((a, i) => {
    const flier = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, new THREE.MeshLambertMaterial({ color: playerColors[i] }));
    const head = new THREE.Mesh(headGeo, new THREE.MeshLambertMaterial({ color: skinTones[i % skinTones.length] }));
    const armGeo = new THREE.BoxGeometry(0.18, 0.95, 0.18).translate(0, 0.45, 0);
    const armMat = new THREE.MeshLambertMaterial({ color: skinTones[i % skinTones.length] });
    const armL = new THREE.Mesh(armGeo, armMat);
    const armR = new THREE.Mesh(armGeo, armMat);
    armL.position.set(-0.42, 1.35, 0);
    armR.position.set(0.42, 1.35, 0);
    flier.add(body, head, armL, armR);
    flier.position.set(a, STAND, 0);
    group.add(flier);

    const helper = new THREE.Group();
    const hBody = new THREE.Mesh(bodyGeo, new THREE.MeshLambertMaterial({ color: clothes[(i + 3) % clothes.length] }));
    const hHead = new THREE.Mesh(headGeo, new THREE.MeshLambertMaterial({ color: skinTones[(i + 1) % skinTones.length] }));
    const spool = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.5, 12), new THREE.MeshLambertMaterial({ color: '#c8a165' }));
    spool.rotation.z = Math.PI / 2;
    spool.position.set(0, 1.1, -0.45);
    helper.add(hBody, hHead, spool);
    helper.position.set(a + 1.6, STAND, 1.2);
    helper.rotation.y = -0.5;
    helper.scale.setScalar(0.9);
    group.add(helper);
    fliers.push({ armL, armR, flier, helper, body, phase: i * 1.7 });
  });

  // ---------- Clouds ----------
  const clouds = [];
  for (let i = 0; i < theme.clouds.count; i++) {
    const mat = new THREE.SpriteMaterial({ map: cloudTexture(r), color: theme.clouds.color, transparent: true, opacity: theme.clouds.opacity + r() * 0.15, fog: false, depthWrite: false });
    const s = new THREE.Sprite(mat);
    const w = 180 + r() * 200;
    s.scale.set(w, w * 0.45, 1);
    s.position.set((r() * 2 - 1) * 1100, 260 + r() * 260, -700 - r() * 500);
    group.add(s);
    clouds.push({ s, speed: 1.5 + r() * 2 });
  }

  // ---------- Birds: a few pigeon flocks circling over the city ----------
  const flocks = [];
  for (let f = 0; f < 3; f++) {
    const birds = [];
    for (let b = 0; b < 8; b++) birds.push({ ox: (r() - 0.5) * 18, oy: (r() - 0.5) * 6, oz: (r() - 0.5) * 18, phase: r() * 6 });
    flocks.push({ cx: (r() * 2 - 1) * 150, cz: -140 - r() * 160, y: 45 + r() * 35, radius: 50 + r() * 60, speed: 0.12 + r() * 0.08, dir: r() < 0.5 ? 1 : -1, birds });
  }
  const birdCount = flocks.reduce((n, f) => n + f.birds.length, 0);
  const birdPositions = new Float32Array(birdCount * 4 * 3);
  const birdGeo = new THREE.BufferGeometry();
  birdGeo.setAttribute('position', new THREE.BufferAttribute(birdPositions, 3));
  const birdLines = new THREE.LineSegments(birdGeo, new THREE.LineBasicMaterial({ color: '#3b3440' }));
  birdLines.frustumCulled = false;
  group.add(birdLines);

  // ---------- Distant festival kites ----------
  const bgKiteGeo = new THREE.BufferGeometry();
  bgKiteGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 1.4, 0, -1, 0.2, 0, 0, -1.2, 0, 0, 1.4, 0, 0, -1.2, 0, 1, 0.2, 0], 3));
  const bgKites = new THREE.InstancedMesh(bgKiteGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), 40);
  const kiteColors = ['#e63946', '#ffb703', '#2a9d8f', '#7b2cbf', '#118ab2', '#f72585', '#06d6a0', '#ffffff'];
  const bgData = [];
  for (let i = 0; i < bgKites.count; i++) {
    const x = (r() * 2 - 1) * 750, z = -320 - r() * 520;
    // Each distant kite is flown from a rooftop below and in front of it.
    bgData.push({ x, y: 110 + r() * 200, z, s: 3.5 + r() * 3, phase: r() * 10, sway: 0.5 + r(), ax: x + (r() - 0.5) * 60, az: z + 90 + r() * 80, ay: 14 });
    if (onGround) { const k = bgData[bgData.length - 1]; k.ax = x * 0.5; k.az = -40 + r() * 60; k.ay = 2; }
    bgKites.setColorAt(i, color.set(kiteColors[i % kiteColors.length]).lerp(new THREE.Color(SKY.middle), 0.2));
  }
  group.add(bgKites);
  const bgStringPos = new Float32Array(bgData.length * 6);
  const bgStringGeo = new THREE.BufferGeometry();
  bgStringGeo.setAttribute('position', new THREE.BufferAttribute(bgStringPos, 3));
  const bgStrings = new THREE.LineSegments(bgStringGeo, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35 }));
  bgStrings.frustumCulled = false;
  group.add(bgStrings);

  function update(t) {
    bgData.forEach((k, i) => {
      pos.set(k.x + Math.sin(t * 0.3 * k.sway + k.phase) * 12, k.y + Math.sin(t * 0.7 + k.phase) * 5, k.z);
      q.setFromEuler(euler.set(0, 0, Math.sin(t * k.sway + k.phase) * 0.5));
      m.compose(pos, q, sc.setScalar(k.s));
      bgKites.setMatrixAt(i, m);
      bgStringPos.set([pos.x, pos.y - k.s, pos.z, k.ax, k.ay, k.az], i * 6);
    });
    bgKites.instanceMatrix.needsUpdate = true;
    bgStringGeo.attributes.position.needsUpdate = true;

    spectators.forEach((s, i) => {
      const hop = Math.max(0, Math.sin(t * s.speed + s.phase)) * 0.35;
      m.compose(pos.set(s.x, s.y + hop, s.z), q.identity(), sc.setScalar(s.s));
      specBodies.setMatrixAt(i, m);
      specHeads.setMatrixAt(i, m);
    });
    specBodies.instanceMatrix.needsUpdate = true;
    specHeads.instanceMatrix.needsUpdate = true;

    for (const f of fliers) {
      const w = Math.sin(t * 2.2 + f.phase) * 0.12;
      f.armL.rotation.set(-0.85 + w, 0, 0.3);
      f.armR.rotation.set(-1.0 - w, 0, -0.3);
      f.flier.rotation.y = Math.sin(t * 0.6 + f.phase) * 0.15;
    }

    for (const c of clouds) {
      c.s.position.x += c.speed * 0.016;
      if (c.s.position.x > 1200) c.s.position.x = -1200;
    }

    let o = 0;
    for (const f of flocks) {
      const a = t * f.speed * f.dir;
      const cx = f.cx + Math.cos(a) * f.radius, cz = f.cz + Math.sin(a) * f.radius;
      const hx = -Math.sin(a) * f.dir, hz = Math.cos(a) * f.dir; // heading
      for (const b of f.birds) {
        const x = cx + b.ox, y = f.y + b.oy + Math.sin(t * 0.8 + b.phase) * 2, z = cz + b.oz;
        const flap = Math.sin(t * 11 + b.phase) * 0.7;
        const span = 1.1;
        // wing tips perpendicular to heading
        const px = -hz * span, pz = hx * span;
        const wing = [x - px, y + flap, z - pz, x, y, z, x, y, z, x + px, y + flap, z + pz];
        for (let k = 0; k < 12; k++) birdPositions[o++] = wing[k];
      }
    }
    birdGeo.attributes.position.needsUpdate = true;
  }

  /** Show a flier (in the player's colour) only on rooftops with someone flying. seat -> colour. */
  function setSeats(occupied) {
    fliers.forEach((f, seat) => {
      const c = occupied.get(seat);
      f.flier.visible = f.helper.visible = !!c;
      if (c) f.body.material.color.set(c);
    });
  }

  return { group, fog, theme, update, setSeats, standHeight: STAND };
}

// What's on the horizon, by theme.
function buildSkyline(theme, group, r, buildingMat) {
  const m = new THREE.Matrix4();
  const color = new THREE.Color();
  const mat = new THREE.MeshLambertMaterial({ color: theme.skylineColor });
  const add = (geo, material, items, place) => {
    const mesh = new THREE.InstancedMesh(geo, material, items.length);
    items.forEach((it, i) => { place(it, m); mesh.setMatrixAt(i, m); });
    group.add(mesh);
    return mesh;
  };
  const domeGeo = new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  const drumGeo = new THREE.CylinderGeometry(1, 1, 1, 16).translate(0, 0.5, 0);
  const minaretGeo = new THREE.CylinderGeometry(0.8, 1, 1, 10).translate(0, 0.5, 0);
  const capGeo = new THREE.ConeGeometry(1, 1.6, 10).translate(0, 0.8, 0);

  if (theme.skyline === 'domes') {
    // Mosque silhouettes: domes on drums flanked by minarets.
    const domes = [], minarets = [];
    for (let i = 0; i < 9; i++) {
      const x = (r() * 2 - 1) * 650, z = -620 - r() * 200, rad = 14 + r() * 12;
      domes.push({ x, z, rad, drum: 16 + r() * 10 });
      minarets.push({ x: x - rad - 10, z, h: 45 + r() * 25 }, { x: x + rad + 10, z, h: 45 + r() * 25 });
    }
    for (let i = 0; i < 6; i++) minarets.push({ x: (r() * 2 - 1) * 700, z: -560 - r() * 260, h: 40 + r() * 30 });
    add(drumGeo, mat, domes, (d, mm) => mm.makeScale(d.rad * 1.05, d.drum, d.rad * 1.05).setPosition(d.x, 0, d.z));
    add(domeGeo, mat, domes, (d, mm) => mm.makeScale(d.rad, d.rad * 1.1, d.rad).setPosition(d.x, d.drum, d.z));
    add(minaretGeo, mat, minarets, (mn, mm) => mm.makeScale(2.4, mn.h, 2.4).setPosition(mn.x, 0, mn.z));
    add(capGeo, mat, minarets, (mn, mm) => mm.makeScale(2.6, 3, 2.6).setPosition(mn.x, mn.h, mn.z));
  } else if (theme.skyline === 'shrines') {
    // Octagonal brick shrines with turquoise-tiled domes.
    const octGeo = new THREE.CylinderGeometry(1, 1.1, 1, 8).translate(0, 0.5, 0);
    const tileMat = new THREE.MeshLambertMaterial({ color: theme.domeColor });
    const shrines = [];
    for (let i = 0; i < 7; i++) shrines.push({ x: (r() * 2 - 1) * 600, z: -430 - r() * 180, rad: 16 + r() * 14, h: 26 + r() * 22 });
    add(octGeo, mat, shrines, (d, mm) => mm.makeScale(d.rad * 1.3, d.h, d.rad * 1.3).setPosition(d.x, 0, d.z));
    add(octGeo, mat, shrines, (d, mm) => mm.makeScale(d.rad, d.h * 0.45, d.rad).setPosition(d.x, d.h, d.z));
    add(domeGeo, tileMat, shrines, (d, mm) => mm.makeScale(d.rad * 0.95, d.rad * 1.05, d.rad * 0.95).setPosition(d.x, d.h * 1.45, d.z));
    const turrets = shrines.flatMap((d) => [-1, 1].map((sx) => ({ x: d.x + sx * d.rad * 1.3, z: d.z, h: d.h * 1.25 })));
    add(minaretGeo, mat, turrets, (t, mm) => mm.makeScale(2.6, t.h, 2.6).setPosition(t.x, 0, t.z));
    add(domeGeo, tileMat, turrets, (t, mm) => mm.makeScale(3, 3.2, 3).setPosition(t.x, t.h, t.z));
  } else if (theme.skyline === 'towers') {
    // A waterfront of high-rises; the building shader gives them lit windows.
    const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const towers = [];
    for (let i = 0; i < 26; i++) towers.push({ x: (r() * 2 - 1) * 700, z: -400 - r() * 60, w: 16 + r() * 16, h: 50 + r() * 90 });
    const mesh = add(boxGeo, buildingMat, towers, (t, mm) => mm.makeScale(t.w, t.h, t.w * 0.8).setPosition(t.x, 0, t.z));
    const tones = ['#d8d4e0', '#b8c0d0', '#e8dcd0', '#a8b4c8', '#f0e8e0'];
    towers.forEach((t, i) => mesh.setColorAt(i, color.set(tones[i % tones.length])));
  } else if (theme.skyline === 'hills') {
    // Rolling green ridges, layered so the far ones fade into the mist.
    const hillGeo = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const rows = theme.hills || [[-560, 0, 9, 70, 90], [-720, 0.25, 7, 70, 90]]; // [z, fog tint, count, min height, extra height]
    for (const [z, tint, n, hMin, hVar] of rows) {
      const hills = [];
      for (let i = 0; i < n; i++) hills.push({ x: -900 + (i + r() * 0.5) * (1800 / n), sx: 160 + r() * 120, h: hMin + r() * hVar, sz: 90 + r() * 60 });
      const hm = new THREE.MeshLambertMaterial({ color: new THREE.Color(theme.skylineColor).lerp(new THREE.Color(theme.fog.color), tint) });
      add(hillGeo, hm, hills, (h, mm) => mm.makeScale(h.sx, h.h, h.sz).setPosition(h.x, 0, z));
    }
  } else if (theme.skyline === 'mountains') {
    // Bare, jagged ranges: a near brown ridge and a taller, hazier one behind with snow on the highest peaks.
    const peakGeo = new THREE.ConeGeometry(1, 1, 5).translate(0, 0.5, 0);
    const snowGeo = new THREE.ConeGeometry(1, 1, 5).translate(0, 0.5, 0);
    for (const [z, n, hMin, hVar, tint] of [[-1000, 26, 45, 70, 0.15], [-1250, 20, 110, 130, 0.4]]) {
      const peaks = [];
      for (let i = 0; i < n; i++) peaks.push({ x: -1300 + (i + r() * 0.6) * (2600 / n), w: 200 + r() * 160, h: hMin + r() * hVar, rot: r() * Math.PI, dz: (r() - 0.5) * 80 });
      const pm = new THREE.MeshLambertMaterial({ color: new THREE.Color(theme.skylineColor).lerp(new THREE.Color(theme.fog.color), tint), flatShading: true });
      const pq = new THREE.Quaternion(), pp = new THREE.Vector3(), ps = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      add(peakGeo, pm, peaks, (p, mm) => mm.compose(pp.set(p.x, 0, z + p.dz), pq.setFromAxisAngle(up, p.rot), ps.set(p.w, p.h, p.w * 0.7)));
      const snowy = peaks.filter((p) => p.h > 190);
      if (snowy.length) {
        const sm = new THREE.MeshLambertMaterial({ color: '#f4f2ee', flatShading: true });
        // The top 22% of the same cone, slightly fattened so it sits over the rock.
        add(snowGeo, sm, snowy, (p, mm) => mm.compose(pp.set(p.x, p.h * 0.78, z + p.dz), pq.setFromAxisAngle(up, p.rot), ps.set(p.w * 0.23, p.h * 0.225, p.w * 0.7 * 0.23)));
      }
    }

  }
}

// Beach locations: surf line, open sea to the horizon (catching the low sun), umbrellas and food stalls.
function buildBeach(theme, group, r, anchors, SHORE) {
  const m = new THREE.Matrix4();
  const color = new THREE.Color();
  const HEADLAND = -430; // the city's land to the left
  const seaMat = new THREE.MeshPhongMaterial({ color: theme.seaColor, specular: theme.sunLight.color, shininess: 30 });
  const plane = (w, d, x, z, y, material) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
    p.rotation.x = -Math.PI / 2;
    p.position.set(x, y, z);
    group.add(p);
    return p;
  };
  const far = -2600;
  plane(3100, SHORE - far, HEADLAND + 1550, (SHORE + far) / 2, 0.3, seaMat); // in front of the beach
  plane(2600, -700 - far, HEADLAND - 1300, (-700 + far) / 2, 0.3, seaMat); // beyond the headland's point
  plane(3100, 10, HEADLAND + 1550, SHORE + 5, 0.05, new THREE.MeshLambertMaterial({ color: new THREE.Color(theme.ground).multiplyScalar(0.78) })); // wet sand
  plane(3100, 2.5, HEADLAND + 1550, SHORE - 0.5, 0.35, new THREE.MeshBasicMaterial({ color: '#fff6ec', transparent: true, opacity: 0.75 }));
  // A promenade wall where the beach meets the headland.
  const wall = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 900).translate(0, 1.5, 0), new THREE.MeshLambertMaterial({ color: '#c8b89a' }));
  wall.position.set(HEADLAND - 3, 0, -250);
  group.add(wall);

  // Umbrellas near the water, avoiding the fliers' spots.
  const canopyColors = ['#e63946', '#ffb703', '#2ec4b6', '#ffffff', '#5bc0eb', '#f72585'];
  const spots = [];
  for (let i = 0; i < 40; i++) {
    const x = (r() * 2 - 1) * 400, z = SHORE + 8 + r() * 26;
    if (anchors.some((a) => Math.abs(a - x) < 5)) continue;
    spots.push({ x, z, c: canopyColors[i % canopyColors.length] });
  }
  const poleGeo = new THREE.CylinderGeometry(0.08, 0.08, 2.6, 6).translate(0, 1.3, 0);
  const canopyGeo = new THREE.ConeGeometry(2, 0.8, 8).translate(0, 2.8, 0);
  const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: '#efe6d8' }), spots.length);
  const canopies = new THREE.InstancedMesh(canopyGeo, new THREE.MeshLambertMaterial(), spots.length);
  spots.forEach((s, i) => {
    m.makeTranslation(s.x, 0, s.z);
    poles.setMatrixAt(i, m);
    canopies.setMatrixAt(i, m);
    canopies.setColorAt(i, color.set(s.c));
  });
  group.add(poles, canopies);

  // Chai and corn stalls in the gaps between fliers, low enough that the camera sees over them.
  const stalls = [];
  const sorted = [...anchors].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) if (r() < 0.6) stalls.push({ x: (sorted[i] + sorted[i + 1]) / 2 + (r() - 0.5) * 6, z: 8 + r() * 10 });
  const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const counters = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial({ color: '#8a5a3a' }), stalls.length);
  const roofs = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial(), stalls.length);
  stalls.forEach((s, i) => {
    counters.setMatrixAt(i, m.makeScale(3.6, 1.2, 2.2).setPosition(s.x, 0, s.z));
    roofs.setMatrixAt(i, m.makeScale(4.4, 0.25, 3).setPosition(s.x, 2.6, s.z));
    roofs.setColorAt(i, color.set(canopyColors[i % canopyColors.length]));
  });
  group.add(counters, roofs);
}

// Park locations: lawns with walking tracks, benches and lamp posts, picnic mats on the grass.
function buildPark(theme, group, r, anchors) {
  const m = new THREE.Matrix4();
  const color = new THREE.Color();
  const pathMat = new THREE.MeshLambertMaterial({ color: '#d8d0c0' });
  const strip = (w, d, x, z, rot = 0) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), pathMat);
    p.rotation.set(-Math.PI / 2, 0, rot);
    p.position.set(x, 0.04, z);
    group.add(p);
  };
  // A long track in front of the fliers, one behind, and cross paths between them.
  strip(900, 4, 0, -105);
  strip(900, 4, 0, 30);
  for (const x of [-300, -120, 120, 300]) strip(4, 135, x, -37);
  // Mown stripes on the lawn so the grass reads as grass.
  const stripeMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(theme.ground).offsetHSL(0, 0.02, 0.04), transparent: true, opacity: 0.6 });
  for (let i = 0; i < 12; i++) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(8, 130), stripeMat);
    p.rotation.x = -Math.PI / 2;
    p.position.set(-385 + i * 70, 0.02, -37);
    group.add(p);
  }

  const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // Benches along the tracks, lamp posts every so often.
  const benches = [], lamps = [];
  for (let x = -420; x <= 420; x += 30) {
    if (r() < 0.7) benches.push({ x: x + (r() - 0.5) * 8, z: -101 });
    if (r() < 0.5) benches.push({ x: x + (r() - 0.5) * 8, z: 34 });
    if (Math.abs(x) % 60 < 1) lamps.push({ x: x + 2, z: -102.5 }, { x: x + 2, z: 32.5 });
  }
  const benchMesh = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial({ color: '#7a5236' }), benches.length);
  benches.forEach((b, i) => benchMesh.setMatrixAt(i, m.makeScale(2.6, 0.9, 0.9).setPosition(b.x, 0, b.z)));
  const lampGeo = new THREE.CylinderGeometry(0.08, 0.1, 4.2, 6).translate(0, 2.1, 0);
  const lampMesh = new THREE.InstancedMesh(lampGeo, new THREE.MeshLambertMaterial({ color: '#3a3a40' }), lamps.length);
  const bulbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.35, 8, 6), new THREE.MeshBasicMaterial({ color: '#fff4d8' }), lamps.length);
  lamps.forEach((l, i) => {
    lampMesh.setMatrixAt(i, m.makeTranslation(l.x, 0, l.z));
    bulbMesh.setMatrixAt(i, m.makeTranslation(l.x, 4.3, l.z));
  });
  group.add(benchMesh, lampMesh, bulbMesh);

  // Picnic mats on the grass.
  const matColors = ['#e63946', '#ffb703', '#2a9d8f', '#f4f1de', '#118ab2', '#f72585', '#fb8500'];
  const mats = [];
  for (let i = 0; i < 60; i++) {
    const x = (r() * 2 - 1) * 380, z = -95 + r() * 80;
    if (anchors.some((a) => Math.abs(a - x) < 5 && z > -12)) continue;
    mats.push({ x, z, rot: r() * Math.PI, c: matColors[i % matColors.length] });
  }
  const matMesh = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial(), mats.length);
  const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  mats.forEach((mt, i) => {
    matMesh.setMatrixAt(i, m.compose(p.set(mt.x, 0.02, mt.z), q.setFromAxisAngle(up, mt.rot), s.set(3, 0.06, 2.2)));
    matMesh.setColorAt(i, color.set(mt.c));
  });
  group.add(matMesh);
}
