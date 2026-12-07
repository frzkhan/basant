import * as THREE from 'three';

// Small arrows on the screen edge pointing at kites that are out of view.
// An arrow pulses when that kite's line is crossing yours.
export function createOffscreenMarkers(players, localId) {
  const layer = document.createElement('div');
  layer.id = 'offscreen';
  document.body.appendChild(layer);
  const markers = new Map();

  // Match markers to the people in the room. Names go in as text, never as HTML.
  function sync(list, me = localId) {
    if (me !== localId) { for (const m of markers.values()) m.el.remove(); markers.clear(); localId = me; }
    const ids = new Set(list.map((p) => p.id));
    for (const [id, m] of markers) if (!ids.has(id)) { m.el.remove(); markers.delete(id); }
    for (const p of list) {
      if (p.id === localId || markers.has(p.id)) continue;
      const el = document.createElement('div');
      el.className = 'osm';
      el.style.setProperty('--c', p.color);
      const arrow = document.createElement('span');
      arrow.className = 'osm-arrow';
      const name = document.createElement('span');
      name.className = 'osm-name';
      name.textContent = p.name;
      el.append(arrow, name);
      el.hidden = true;
      layer.appendChild(el);
      markers.set(p.id, { el, arrow, shown: false });
    }
  }
  sync(players);

  const v = new THREE.Vector3();
  const GAP = 40; // min px between markers on the same edge
  function update(world, camera, skyGroup) {
    const w = innerWidth, h = innerHeight;
    const top = 120, bottom = h - (document.body.classList.contains('touch') ? 190 : 80);
    const placed = [];
    for (const p of world.players) {
      const m = markers.get(p.id);
      if (!m) continue;
      let show = false;
      if (world.phase === 'playing' && p.alive && p.kite) {
        skyGroup.localToWorld(v.set(p.kite.pos.x, p.kite.pos.y, 0)).project(camera);
        const behind = v.z > 1;
        let x = behind ? -v.x : v.x, y = behind ? -v.y : v.y;
        if (behind || Math.abs(x) > 1 || Math.abs(y) > 1) {
          show = true;
          // Push the point out to the screen's edge along its direction from the centre.
          const s = 1 / Math.max(Math.abs(x), Math.abs(y), 1e-6);
          x *= s; y *= s;
          placed.push({
            m,
            px: THREE.MathUtils.clamp((x * 0.5 + 0.5) * w, 28, w - 28),
            py: THREE.MathUtils.clamp((-y * 0.5 + 0.5) * h, top, bottom),
            angle: Math.atan2(-y, x),
            fighting: !!p.contact && p.contact.withId === localId,
          });
        }
      }
      if (show !== m.shown) {
        m.el.hidden = !show;
        m.shown = show;
      }
    }

    // Spread out markers that land on top of each other along the same side edge.
    for (const side of [-1, 1]) {
      const group = placed.filter((q) => (side < 0 ? q.px < w / 2 : q.px >= w / 2)).sort((a, b) => a.py - b.py);
      for (let i = 1; i < group.length; i++) {
        if (group[i].py - group[i - 1].py < GAP) group[i].py = group[i - 1].py + GAP;
      }
      const overflow = group.length ? group[group.length - 1].py - bottom : 0;
      if (overflow > 0) for (const q of group) q.py = Math.max(top, q.py - overflow);
    }
    for (const q of placed) {
      q.m.el.style.transform = `translate(${q.px}px, ${q.py}px)`;
      q.m.arrow.style.transform = `rotate(${q.angle}rad)`;
      q.m.el.classList.toggle('fighting', q.fighting);
      q.m.el.classList.toggle('at-left', q.px < 80);
      q.m.el.classList.toggle('at-right', q.px > w - 80);
    }
  }

  function hideAll() {
    for (const m of markers.values()) { m.el.hidden = true; m.shown = false; }
  }

  return { update, hideAll, sync };
}
