// Turns keyboard, mouse and touch into the sim's input: { tug, release, steer }.
export function createInput() {
  const keys = new Set();
  const state = { mouseTug: false, mouseRelease: false, touchTug: false, touchRelease: false, joyX: 0 };
  const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  const TUG_KEYS = ['Space', 'KeyW', 'ArrowUp'];
  const RELEASE_KEYS = ['ShiftLeft', 'ShiftRight', 'KeyS', 'ArrowDown'];
  const GAME_KEYS = new Set([...TUG_KEYS, ...RELEASE_KEYS, 'KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight']);

  // Typing in a text box (the nickname) is typing, not flying.
  const typing = (e) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

  addEventListener('keydown', (e) => {
    if (typing(e)) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => {
    keys.clear();
    Object.assign(state, { mouseTug: false, mouseRelease: false, touchTug: false, touchRelease: false, joyX: 0 });
  });

  const canvasArea = document.getElementById('app');
  canvasArea.addEventListener('contextmenu', (e) => e.preventDefault());
  canvasArea.addEventListener('mousedown', (e) => {
    if (e.button === 0) state.mouseTug = true;
    if (e.button === 2) state.mouseRelease = true;
  });
  addEventListener('mouseup', (e) => {
    if (e.button === 0) state.mouseTug = false;
    if (e.button === 2) state.mouseRelease = false;
  });

  // Touch: a joystick on the left, PULL and RELEASE buttons on the right.
  const controls = document.getElementById('touch-controls');
  if (isTouch) {
    controls.hidden = false;
    holdButton(document.getElementById('btn-pull'), (v) => (state.touchTug = v));
    holdButton(document.getElementById('btn-release'), (v) => (state.touchRelease = v));
    setupJoystick(document.getElementById('joy'), document.getElementById('joy-knob'), (x) => (state.joyX = x));
  }

  function read() {
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = keys.has('KeyD') || keys.has('ArrowRight');
    const steer = (right ? 1 : 0) - (left ? 1 : 0) || state.joyX;
    const tug = TUG_KEYS.some((k) => keys.has(k)) || state.mouseTug || state.touchTug;
    const release = RELEASE_KEYS.some((k) => keys.has(k)) || state.mouseRelease || state.touchRelease;
    return { tug, release, steer };
  }

  return { read, isTouch };
}

function holdButton(el, set) {
  const on = (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); el.classList.add('down'); set(true); };
  const off = () => { el.classList.remove('down'); set(false); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('lostpointercapture', off);
}

function setupJoystick(base, knob, set) {
  let id = null;
  const radius = 48;
  const move = (e) => {
    const r = base.getBoundingClientRect();
    let dx = e.clientX - (r.left + r.width / 2);
    dx = Math.max(-radius, Math.min(radius, dx));
    knob.style.transform = `translate(${dx}px, 0)`;
    const v = dx / radius;
    set(Math.abs(v) < 0.15 ? 0 : v);
  };
  base.addEventListener('pointerdown', (e) => { e.preventDefault(); id = e.pointerId; base.setPointerCapture(id); move(e); });
  base.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  const end = (e) => { if (e.pointerId !== id) return; id = null; knob.style.transform = ''; set(0); };
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
}
