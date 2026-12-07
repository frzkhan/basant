import { CONFIG } from './sim/config.js';
import { standings } from './sim/world.js';

const $ = (id) => document.getElementById(id);

export function createHud(localId) {
  const setLocal = (id) => { localId = id; last = {}; };
  const el = {
    score: $('score'), lives: $('lives'), timer: $('timer'), board: $('board'),
    health: $('health-fill'), spool: $('spool-fill'), spoolText: $('spool-text'),
    pech: $('pech'), pechMove: $('pech-move'), banner: $('banner'), status: $('status'),
  };
  let last = {};
  let bannerTimer = 0;

  function set(key, value, apply) {
    if (last[key] === value) return;
    last[key] = value;
    apply(value);
  }

  function update(world, dt) {
    const me = world.players.find((p) => p.id === localId);
    if (!me) return;
    const secs = Math.max(0, Math.ceil(world.phase === 'countdown' ? world.roundSeconds ?? CONFIG.roundSeconds : world.roundTime));
    set('timer', secs, (s) => (el.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`));
    set('score', me.score, (s) => (el.score.textContent = s));
    set('lives', me.lives, (n) => (el.lives.innerHTML = Array.from({ length: CONFIG.livesPerRound }, (_, i) => `<span class="life ${i < n ? '' : 'used'}"></span>`).join('')));

    const health = me.alive ? Math.max(0, me.health) : 0;
    set('health', Math.round(health), (h) => {
      el.health.style.width = `${h}%`;
      el.health.classList.toggle('low', h < 35);
    });
    const spoolPct = me.alive ? Math.round((me.lineLen / CONFIG.line.maxLength) * 100) : 0;
    set('spool', spoolPct, (s) => (el.spool.style.width = `${s}%`));
    set('spoolText', me.alive ? Math.round(me.lineLen) : 0, (m) => (el.spoolText.textContent = `${m} m`));

    const order = standings(world);
    // Long rooms only show the top of the table, plus you.
    let shown = order.slice(0, 8);
    if (!shown.includes(me)) shown = [...order.slice(0, 7), me];
    const boardKey = shown.map((p) => `${p.id}:${p.name}:${p.score}:${p.alive}:${p.lives}`).join(',');
    set('board', boardKey, () => {
      el.board.replaceChildren(...shown.map((p) => {
        const li = document.createElement('li');
        if (p.id === localId) li.classList.add('me');
        if (!p.alive && p.lives <= 0) li.classList.add('out');
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.background = p.color;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = p.name;
        const pts = document.createElement('span');
        pts.className = 'pts';
        pts.textContent = p.score;
        li.append(dot, name, pts);
        return li;
      }));
    });

    // Pech hint: tells the player which move is strong right now.
    const pechKey = me.alive && me.contact ? me.contact.goodMove : '';
    set('pech', pechKey, (m) => {
      el.pech.hidden = !m;
      el.pechMove.textContent = m === 'pull' ? 'PULL!' : 'RELEASE!';
      el.pech.dataset.move = m;
    });

    // Status line under the meters.
    let status = '';
    if (world.phase === 'playing' && !me.alive) {
      status = me.lives > 0 ? `New kite in ${Math.ceil(me.respawnTimer)}…` : 'Out of kites: watching until the round ends';
    } else if (me.alive && me.invuln > 0) status = 'Launching: your line is protected';
    set('status', status, (s) => { el.status.textContent = s; el.status.hidden = !s; });

    if (bannerTimer > 0) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) el.banner.className = 'banner';
    }
  }

  function banner(text, kind = '', seconds = 1.6) {
    el.banner.textContent = text;
    el.banner.className = 'banner show ' + kind;
    bannerTimer = seconds;
  }

  function reset() {
    last = {};
  }

  return { update, banner, reset, setLocal };
}
