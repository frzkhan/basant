// The lobby card: nickname, locations with live seat counts, quick join, practice, leaderboards.
// Everything from the server goes into the page as text, never as HTML.
import { cleanName } from './net/protocol.js';
import { themeFor } from './render/themes.js';

const $ = (id) => document.getElementById(id);

export function createLobby({ httpBase, onPractice, onJoin }) {
  // ?guest=2 gives this tab its own identity, so two tabs on one machine can play each other.
  const guest = new URLSearchParams(location.search).get('guest');
  const storage = guest ? sessionStorage : localStorage;
  const tokenKey = `basant.token${guest ? `.${guest}` : ''}`;
  const nameKey = `basant.name${guest ? `.${guest}` : ''}`;
  // The game used to be called Pathang: carry an existing identity over to the new keys.
  for (const key of [tokenKey, nameKey]) {
    const old = storage.getItem(key.replace(/^basant/, 'pathang'));
    if (old !== null && storage.getItem(key) === null) storage.setItem(key, old);
  }

  const nick = $('nick');
  nick.value = storage.getItem(nameKey) || (guest ? `Guest ${guest}` : '');
  let locations = [];
  let online = false;
  let busy = false;
  let pollTimer = null;
  let board = { period: 'week', location: '' };

  function message(text, kind = 'bad') {
    const el = $('lobby-msg');
    el.textContent = text || '';
    el.dataset.kind = kind;
    el.hidden = !text;
  }

  async function api(path, init) {
    const r = await fetch(`${httpBase}${path}`, init);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  // A free-tier server sleeps when nobody is playing and takes up to a minute to wake; the first request
  // wakes it. Until it has answered once, say it's waking up rather than "unreachable".
  let everOnline = false;
  let wakingSince = Date.now();
  let inflight = false;
  async function refreshLocations() {
    if (inflight) return; // a waking server can hold a request for a while: don't pile them up
    inflight = true;
    try {
      const r = await fetch(`${httpBase}/api/locations`, { signal: AbortSignal.timeout(75000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      locations = await r.json();
      online = everOnline = true;
    } catch {
      online = false;
      locations = [];
    } finally {
      inflight = false;
    }
    renderStatus();
    renderLocations();
  }

  function renderStatus() {
    const el = $('offline');
    el.hidden = online;
    if (online) return;
    const waking = !everOnline && Date.now() - wakingSince < 90000;
    el.textContent = waking
      ? 'Waking up the game server… This can take up to a minute when nobody has played for a while.'
      : "The game server isn't reachable right now. You can still practise against bots.";
    el.classList.toggle('waking', waking);
  }

  let renderedKey = '';
  function renderLocations() {
    const list = $('locations');
    // Only rebuild when something changed, so a poll never swallows a click.
    const key = JSON.stringify([online, busy, locations.map((l) => [l.id, l.humans, l.seats])]);
    if (key === renderedKey) return;
    renderedKey = key;
    $('quick').disabled = !online || busy;
    list.replaceChildren(...locations.map((loc) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'loc';
      const sky = themeFor(loc.id).sky; // a strip of the location's sky
      b.style.setProperty('--sky', `linear-gradient(90deg, ${sky.top}, ${sky.middle}, ${sky.horizon})`);
      b.disabled = busy || loc.humans >= loc.seats;
      const title = document.createElement('span');
      title.className = 'loc-name';
      title.textContent = loc.name;
      const blurb = document.createElement('span');
      blurb.className = 'loc-blurb';
      blurb.textContent = loc.blurb || '';
      const seats = document.createElement('span');
      seats.className = 'loc-seats';
      seats.textContent = loc.humans >= loc.seats ? 'Full' : loc.humans ? `${loc.humans}/${loc.seats} flying` : 'Empty: bots waiting';
      if (loc.humans) seats.classList.add('live');
      b.append(title, blurb, seats);
      b.addEventListener('click', () => join(loc.id));
      return b;
    }));
    const sel = $('board-loc');
    if (sel.options.length <= 1 && locations.length) {
      for (const loc of locations) sel.append(new Option(loc.name, loc.id));
    }
  }

  async function refreshBoard() {
    const list = $('leaderboard');
    try {
      const q = new URLSearchParams({ period: board.period, ...(board.location ? { location: board.location } : {}) });
      const rows = await api(`/api/leaderboard?${q}`);
      if (!rows.length) {
        const li = document.createElement('li');
        li.className = 'empty';
        li.textContent = board.period === 'week' ? 'No rounds played this week yet. Be the first!' : 'No rounds played yet.';
        list.replaceChildren(li);
        return;
      }
      const me = storage.getItem(nameKey);
      list.replaceChildren(...rows.map((r, i) => {
        const li = document.createElement('li');
        if (r.name === me) li.className = 'me';
        const cell = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };
        li.append(cell('rank', i + 1), cell('name', r.name), cell('wins', `${r.wins} wins`), cell('pts', r.points));
        return li;
      }));
    } catch {
      list.replaceChildren();
    }
  }

  async function join(locationId) {
    const name = cleanName(nick.value);
    if (!name) {
      message('Pick a nickname first (2 to 16 letters or numbers).');
      nick.focus();
      return;
    }
    busy = true;
    renderLocations();
    message('Joining…', 'info');
    try {
      const s = await api('/api/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: storage.getItem(tokenKey), name }),
      });
      storage.setItem(tokenKey, s.token);
      storage.setItem(nameKey, s.name);
      nick.value = s.name;
      await onJoin(locationId, s.token);
      message('');
    } catch (err) {
      const why = { full: 'That location is full. Try another one.', auth: 'Could not sign you in. Try again.', unreachable: 'Could not reach the game server.', unavailable: 'The game server is having trouble right now. Try again in a moment.', 'HTTP 503': 'The game server is having trouble right now. Try again in a moment.' };
      message(why[err.message] || `Could not join (${err.message}).`);
      refreshLocations();
    } finally {
      busy = false;
      renderLocations();
    }
  }

  // Quick join: the busiest location with a free seat, so people end up together.
  function quickJoin() {
    const open = locations.filter((l) => l.humans < l.seats).sort((a, b) => b.humans - a.humans);
    if (open.length) join(open[0].id);
  }

  $('quick').addEventListener('click', quickJoin);
  $('practice').addEventListener('click', onPractice);
  nick.addEventListener('keydown', (e) => { if (e.key === 'Enter') quickJoin(); });
  for (const tab of document.querySelectorAll('[data-period]')) {
    tab.addEventListener('click', () => {
      board.period = tab.dataset.period;
      document.querySelectorAll('[data-period]').forEach((t) => t.classList.toggle('active', t === tab));
      refreshBoard();
    });
  }
  $('board-loc').addEventListener('change', (e) => { board.location = e.target.value; refreshBoard(); });

  return {
    show() {
      if (!everOnline) { wakingSince = Date.now(); renderStatus(); }
      refreshLocations();
      refreshBoard();
      clearInterval(pollTimer);
      // Every poll is a billed request on the free hosting plan: only while the lobby is on screen.
      pollTimer = setInterval(() => { if (!document.hidden) refreshLocations(); }, 10000);
    },
    hide() {
      clearInterval(pollTimer);
      message('');
    },
    message,
  };
}
