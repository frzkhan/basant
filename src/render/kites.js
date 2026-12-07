import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';

const LINE_POINTS = 24;
const KITE_SCALE = 2.4;

// Fighter-kite outline: top, right, bottom, left.
const KT = [0, 1.7], KR = [1.45, 0.35], KB = [0, -1.5], KL = [-1.45, 0.35];
const toUV = ([x, y]) => [(x + 1.45) / 2.9, (y + 1.5) / 3.2];
const textureCache = new Map();

// Paints a tissue-paper kite design onto a canvas. Designs echo common fighter-kite patterns:
// split halves, a centre "eye", a sash band, a nested diamond and a top cap.
function kiteTexture(colorHex, design) {
  const key = `${colorHex}|${design}`;
  if (textureCache.has(key)) return textureCache.get(key);
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const P = (pt) => { const [u, v] = toUV(pt); return [u * S, (1 - v) * S]; };
  const main = new THREE.Color(colorHex);
  const css = (col) => `#${col.getHexString()}`;
  const light = css(main.clone().lerp(new THREE.Color('#fffaf0'), 0.75));
  const dark = css(main.clone().multiplyScalar(0.55));
  const accent = css(main.clone().offsetHSL(0.45, 0, 0));
  const base = css(main);

  const diamond = () => { g.beginPath(); [KT, KR, KB, KL].forEach((p, i) => (i ? g.lineTo(...P(p)) : g.moveTo(...P(p)))); g.closePath(); };
  diamond();
  g.save();
  g.clip();
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  const [cx, cy] = P([0, 0.35]);
  if (design === 0) {
    g.fillStyle = light;
    g.fillRect(cx, 0, S, S);
  } else if (design === 1) {
    g.fillStyle = light;
    g.fillRect(0, cy, S, S);
    g.fillStyle = dark;
    g.beginPath(); g.arc(cx, cy, S * 0.13, 0, Math.PI * 2); g.fill();
    g.fillStyle = accent;
    g.beginPath(); g.arc(cx, cy, S * 0.07, 0, Math.PI * 2); g.fill();
  } else if (design === 2) {
    g.fillStyle = light;
    g.translate(cx, cy); g.rotate(-0.75); g.fillRect(-S, -S * 0.09, S * 2, S * 0.18);
    g.fillStyle = accent; g.fillRect(-S, -S * 0.03, S * 2, S * 0.06);
  } else if (design === 3) {
    g.fillStyle = light;
    g.beginPath();
    [KT, KR, KB, KL].forEach((p, i) => { const [x, y] = P(p); const nx = cx + (x - cx) * 0.55, ny = cy + (y - cy) * 0.55; i ? g.lineTo(nx, ny) : g.moveTo(nx, ny); });
    g.closePath(); g.fill();
    g.fillStyle = base;
    g.beginPath(); g.arc(cx, cy, S * 0.05, 0, Math.PI * 2); g.fill();
  } else {
    g.fillStyle = dark;
    g.fillRect(0, 0, S, P([0, 1.0])[1]);
    g.fillStyle = light;
    g.fillRect(0, P([0, -0.6])[1], S, S);
  }
  // Paper grain.
  g.globalAlpha = 0.06;
  for (let i = 0; i < 400; i++) { g.fillStyle = i % 2 ? '#000' : '#fff'; g.fillRect(Math.random() * S, Math.random() * S, 2, 2); }
  g.restore();
  // Trim around the edge.
  diamond();
  g.lineWidth = 7;
  g.strokeStyle = dark;
  g.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  textureCache.set(key, tex);
  return tex;
}

// Bends the kite in the vertex shader: the bow flexes so the wings sweep back (away from the
// flier) under tension, and the tissue paper flutters. Shared by paper, tail and sticks so they
// all bend together. +z faces the flier.
function addFlex(material, flex) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, flex);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uBend;\nuniform float uFlutter;\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float wx = transformed.x / 1.45;
        float wy = (transformed.y - 0.35) / 1.6;
        float tailT = max(0.0, -1.45 - transformed.y);
        transformed.z -= uBend * (0.8 * wx * wx + 0.12 * wy * wy);
        transformed.z += sin(uTime * 17.0 + transformed.x * 2.3 + transformed.y * 1.7) * uFlutter * (0.25 + abs(wx));
        transformed.z += sin(uTime * 23.0 + transformed.x * 3.0) * (uFlutter * 2.5 + 0.08) * tailT;`,
      );
  };
  material.customProgramCacheKey = () => 'kite-flex';
}

export function makeKiteMesh(colorHex, design = 0) {
  const group = new THREE.Group();
  const flex = { uBend: { value: 0.4 }, uFlutter: { value: 0.05 }, uTime: { value: 0 } };
  group.userData.flex = flex;

  // A fine grid over the kite's bounds; the texture's transparent corners cut out the diamond.
  const geo = new THREE.PlaneGeometry(2.9, 3.2, 14, 14).translate(0, 0.1, 0);
  const paper = new THREE.MeshBasicMaterial({ map: kiteTexture(colorHex, design), side: THREE.DoubleSide, transparent: true, alphaTest: 0.4, toneMapped: false });
  addFlex(paper, flex);
  group.add(new THREE.Mesh(geo, paper));

  // Small tail flap, subdivided so it can flutter.
  const tailGeo = new THREE.BufferGeometry();
  const tailPos = [];
  const rows = 4;
  for (let i = 0; i < rows; i++) {
    const y0 = -1.45 - (0.85 * i) / rows, y1 = -1.45 - (0.85 * (i + 1)) / rows;
    const w0 = (0.55 * i) / rows, w1 = (0.55 * (i + 1)) / rows;
    tailPos.push(-w0, y0, 0, -w1, y1, 0, w1, y1, 0, -w0, y0, 0, w1, y1, 0, w0, y0, 0);
  }
  tailGeo.setAttribute('position', new THREE.Float32BufferAttribute(tailPos, 3));
  const tailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(colorHex).multiplyScalar(0.6), side: THREE.DoubleSide, toneMapped: false });
  addFlex(tailMat, flex);
  group.add(new THREE.Mesh(tailGeo, tailMat));

  // Bamboo spine and curved bow, subdivided so the bow visibly flexes.
  const bow = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    bow.push(new THREE.Vector3(-1.45 + 2.9 * t, 0.35 + Math.sin(Math.PI * t) * 0.55, 0.02));
  }
  const stickPts = [];
  for (let i = 0; i < 8; i++) stickPts.push(new THREE.Vector3(0, 1.7 - (3.2 * i) / 8, 0.02), new THREE.Vector3(0, 1.7 - (3.2 * (i + 1)) / 8, 0.02));
  for (let i = 0; i < bow.length - 1; i++) stickPts.push(bow[i], bow[i + 1]);
  const stickMat = new THREE.LineBasicMaterial({ color: '#5b3a1e', toneMapped: false });
  addFlex(stickMat, flex);
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(stickPts), stickMat));
  group.scale.setScalar(KITE_SCALE);
  return group;
}

// Moves a kite's bend and flutter toward a target: quick to tighten when pulled, slower to relax.
function easeFlex(state, bendTarget, flutterTarget, dt) {
  const rate = bendTarget > state.bend ? 12 : 4;
  state.bend += (bendTarget - state.bend) * (1 - Math.exp(-rate * dt));
  state.flutter += (flutterTarget - state.flutter) * (1 - Math.exp(-6 * dt));
}

function makeNameTag(text, colorHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = '600 34px system-ui, sans-serif';
  const w = Math.min(240, ctx.measureText(text).width + 36);
  ctx.fillStyle = 'rgba(20, 20, 30, 0.32)';
  ctx.beginPath();
  ctx.roundRect((256 - w) / 2, 8, w, 48, 24);
  ctx.fill();
  ctx.fillStyle = colorHex;
  ctx.beginPath();
  ctx.arc((256 - w) / 2 + 22, 32, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128 + 8, 33);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Fixed on-screen size (about 3% of the screen height) so tags stay small but readable at any distance.
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, opacity: 0.85, sizeAttenuation: false }));
  sprite.scale.set(0.15, 0.0375, 1);
  sprite.center.set(0.5, -0.3); // sit just above the anchor point
  sprite.renderOrder = 10;
  return sprite;
}

function makeLine(colorHex, widthPx) {
  const geo = new LineGeometry();
  geo.setPositions(new Array(LINE_POINTS * 3).fill(0));
  const mat = new LineMaterial({ color: new THREE.Color(colorHex).lerp(new THREE.Color('#ffffff'), 0.35), linewidth: widthPx, transparent: true, opacity: 0.95 });
  const line = new Line2(geo, mat);
  line.frustumCulled = false;
  return line;
}

// Write a sagging curve from anchor to kite straight into the line's GPU buffer.
function writeLine(line, ax, ay, kx, ky, sag, z) {
  const data = line.geometry.attributes.instanceStart.data;
  const arr = data.array;
  const cx = (ax + kx) / 2, cy = (ay + ky) / 2 - sag;
  let px = ax, py = ay;
  for (let i = 1; i < LINE_POINTS; i++) {
    const t = i / (LINE_POINTS - 1), it = 1 - t;
    const x = it * it * ax + 2 * it * t * cx + t * t * kx;
    const y = it * it * ay + 2 * it * t * cy + t * t * ky;
    const o = (i - 1) * 6;
    arr[o] = px; arr[o + 1] = py; arr[o + 2] = z;
    arr[o + 3] = x; arr[o + 4] = y; arr[o + 5] = z;
    px = x; py = y;
  }
  data.needsUpdate = true;
}

export class KiteViews {
  constructor(skyGroup, players, localId) {
    this.group = skyGroup;
    this.localId = localId;
    this.views = new Map();
    this.loose = new Map();
    this.designs = new Map();
    this.resolution = new THREE.Vector2(1, 1);
    this.sparks = new Sparks(skyGroup);
    this.sync(players, localId);
  }

  /** Match the kites on screen to the people in the room: add newcomers, remove leavers. */
  sync(players, localId = this.localId) {
    if (localId !== this.localId) {
      for (const id of [...this.views.keys()]) this.remove(id); // whose kite is "yours" changed
      this.localId = localId;
    }
    const ids = new Set(players.map((p) => p.id));
    for (const id of [...this.views.keys()]) if (!ids.has(id)) this.remove(id);
    players.forEach((p, i) => {
      if (this.views.has(p.id)) return;
      const seat = p.seat ?? i;
      const design = seat % 5;
      this.designs.set(p.id, design);
      const kite = makeKiteMesh(p.color, design);
      const line = makeLine(p.color, p.id === this.localId ? 3 : 2.2);
      line.material.resolution.copy(this.resolution);
      const tag = makeNameTag(p.name, p.color);
      const z = 0.05 * seat;
      this.group.add(kite, line, tag);
      this.views.set(p.id, { kite, line, tag, z, wobble: Math.random() * 10, flex: { bend: 0.4, flutter: 0.05 } });
    });
  }

  remove(id) {
    const v = this.views.get(id);
    if (!v) return;
    this.group.remove(v.kite, v.line, v.tag);
    v.line.geometry.dispose();
    v.line.material.dispose();
    v.tag.material.map?.dispose();
    v.tag.material.dispose();
    this.views.delete(id);
  }

  setResolution(w, h) {
    this.resolution.set(w, h);
    for (const v of this.views.values()) v.line.material.resolution.set(w, h);
  }

  update(world, dt, t, camera) {
    if (camera) camera.getWorldPosition(this.camPos ||= new THREE.Vector3());
    for (const p of world.players) {
      const v = this.views.get(p.id);
      if (!v) continue;
      const visible = p.alive && !!p.kite;
      v.kite.visible = v.line.visible = visible;
      v.tag.visible = visible && p.id !== this.localId; // you know which kite is yours
      if (!visible) continue;
      const k = p.kite;
      v.kite.position.set(k.pos.x, k.pos.y, 0.3 + v.z);
      // Kites face their fliers (and the camera behind them), rolled by their heading.
      if (this.camPos) {
        v.kite.lookAt(this.camPos);
        v.kite.rotateZ(-k.heading);
        v.kite.rotateY(Math.sin(t * 3 + v.wobble) * 0.2);
      } else {
        v.kite.rotation.set(0, Math.sin(t * 3 + v.wobble) * 0.2, -k.heading);
      }

      // Bow flex and paper flutter: pulling loads the bow hard, a taut line holds a gentle curve,
      // a slack line lets the kite go soft and flap. Fighting lines make it shudder.
      const speed = Math.hypot(k.vel.x, k.vel.y);
      let bend, flutter;
      if (p.input.tug) { bend = 1.0; flutter = 0.05 + Math.min(speed, 28) * 0.0035; }
      else if (p.input.release) { bend = 0.55; flutter = 0.12; }
      else if (p.taut) { bend = 0.4; flutter = 0.045; }
      else { bend = 0.1; flutter = 0.17; }
      if (p.contact) flutter += 0.09;
      easeFlex(v.flex, bend, flutter, dt);
      const u = v.kite.userData.flex;
      u.uBend.value = v.flex.bend;
      u.uFlutter.value = v.flex.flutter;
      u.uTime.value = t + v.wobble;
      const dist = Math.hypot(k.pos.x - p.anchor.x, k.pos.y - p.anchor.y);
      const sag = p.taut ? 0.6 : Math.min(14, (p.lineLen - dist) * 0.7 + 1.5);
      writeLine(v.line, p.anchor.x, p.anchor.y, k.pos.x, k.pos.y, sag, v.z);
      // Flash the line red as it gets weak.
      const weak = 1 - p.health / 100;
      v.line.material.opacity = p.invuln > 0 ? 0.45 + 0.4 * Math.abs(Math.sin(t * 10)) : 0.95;
      v.line.material.color.set(p.color).lerp(new THREE.Color('#ffffff'), 0.35).lerp(new THREE.Color('#ff2020'), weak * 0.8);
      v.tag.position.set(k.pos.x, k.pos.y + 4.5, 1);
    }

    // Cut kites tumbling down, available to loot.
    const seen = new Set();
    for (const lk of world.looseKites) {
      seen.add(lk.id);
      let mesh = this.loose.get(lk.id);
      if (!mesh) {
        mesh = makeKiteMesh(lk.color, this.designs.get(lk.ownerId) ?? 0);
        this.group.add(mesh);
        this.loose.set(lk.id, mesh);
      }
      mesh.position.set(lk.pos.x, lk.pos.y, 0.5);
      mesh.rotation.set(Math.sin(t * 4 + lk.id) * 0.8, t * 2, -lk.heading);
      // A cut kite has no tension: bow springs flat, paper flaps hard as it tumbles.
      mesh.userData.flex.uBend.value = 0.05;
      mesh.userData.flex.uFlutter.value = 0.22;
      mesh.userData.flex.uTime.value = t + lk.id;
    }
    for (const [id, mesh] of this.loose) {
      if (!seen.has(id)) {
        this.group.remove(mesh);
        this.loose.delete(id);
      }
    }

    // Sparks wherever two lines are grinding.
    for (const c of world.contacts) this.sparks.emit(c.x, c.y, Math.ceil(dt * 90));
    this.sparks.update(dt);
  }

  burst(x, y, n = 40) {
    this.sparks.emit(x, y, n, 1.8);
  }
}

class Sparks {
  constructor(group) {
    this.max = 300;
    this.items = [];
    this.positions = new Float32Array(this.max * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geo = geo;
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    const g = dot.getContext('2d');
    const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,210,100,1)');
    grad.addColorStop(1, 'rgba(255,120,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
    const map = new THREE.CanvasTexture(dot);
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({ map, color: '#ffb347', size: 1.6, transparent: true, depthWrite: false }));
    this.points.frustumCulled = false;
    group.add(this.points);
  }

  emit(x, y, n, power = 1) {
    for (let i = 0; i < n && this.items.length < this.max; i++) {
      const a = Math.random() * Math.PI * 2, s = (4 + Math.random() * 10) * power;
      this.items.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.3 + Math.random() * 0.4 });
    }
  }

  update(dt) {
    let j = 0;
    for (const s of this.items) {
      s.life -= dt;
      if (s.life <= 0) continue;
      s.vy -= 20 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      this.items[j++] = s;
    }
    this.items.length = j;
    for (let i = 0; i < this.max; i++) {
      const s = this.items[i];
      this.positions[i * 3] = s ? s.x : 0;
      this.positions[i * 3 + 1] = s ? s.y : -9999;
      this.positions[i * 3 + 2] = 1;
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}
