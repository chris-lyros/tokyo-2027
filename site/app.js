'use strict';
/* Tokyo 2027 price tracker: view-only page. Data comes from data/*.json, built from the data branch.
   Per-player settings live in this browser's localStorage only. Charts are plain SVG. */
(() => {
  const DAY = 86400000;
  const FALLBACK_START = '2027-05-14T10:00:00+09:00';
  const AUD = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 });
  const melTime = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const melDate = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short' });
  const melMonth = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', month: 'long' });
  const parseDay = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const dayLabel = (iso) => new Date(parseDay(iso)).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const shortDay = (iso) => new Date(parseDay(iso)).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric' });
  const nightsBetween = (a, b) => Math.max(0, Math.round((parseDay(b) - parseDay(a)) / DAY));

  // ---------- small DOM helpers ----------
  const $ = (sel) => document.querySelector(sel);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid.nodeType ? kid : String(kid));
    return n;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) n.setAttribute(k, v);
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  }

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or blocked: settings just won't stick */ }
    },
  };

  // ---------- state ----------
  let TRIP = null;
  let HISTORY = { checks: [] };
  let QUOTA = {};
  let INSIGHTS = { pairs: {} };
  let slot = store.get('t27.slot', null);

  const DEFAULTS = { flightLine: 1000, hotelLine: 120, directOnly: false, outDays: null, backDays: null };
  function settings() {
    const s = { ...DEFAULTS, ...store.get(`t27.settings.${slot || 'guest'}`, {}) };
    const outs = TRIP.flights.outboundDates;
    const backs = TRIP.flights.returnDates;
    s.outDays = Array.isArray(s.outDays) ? s.outDays.filter((d) => outs.includes(d)) : [...outs];
    s.backDays = Array.isArray(s.backDays) ? s.backDays.filter((d) => backs.includes(d)) : [...backs];
    if (!s.outDays.length) s.outDays = [...outs];
    if (!s.backDays.length) s.backDays = [...backs];
    return s;
  }
  function saveSettings(s) { store.set(`t27.settings.${slot || 'guest'}`, s); }

  // ---------- data helpers ----------
  const checks = () => (Array.isArray(HISTORY.checks) ? HISTORY.checks : []);
  const lastCheck = () => checks()[checks().length - 1] || null;
  const lastFlightCheck = () => [...checks()].reverse().find((c) => (c.flights || []).length) || null;

  // "Check it" links: plain searches on the booking sites, opened by the viewer (no scraping).
  const flightLink = (pair) => `https://www.google.com/travel/flights?hl=en-AU&gl=AU&curr=AUD&q=${encodeURIComponent(`Flights to TYO from ${pair.origin} on ${pair.out} through ${pair.back}`)}`;
  const hotelLink = (hotel) => `https://www.tripadvisor.com.au/Hotel_Review-${encodeURIComponent(hotel.xoteloKey)}-Reviews.html`;
  const outLink = (href, text, cls) => el('a', { href, class: cls, target: '_blank', rel: 'noopener noreferrer' }, text);

  function pairs() {
    const f = TRIP.flights;
    const list = [];
    for (const origin of f.origins) for (const out of f.outboundDates) for (const back of f.returnDates) list.push({ origin, out, back, key: `${origin}|${out}|${back}` });
    return list;
  }

  function flightPoints(pair, directOnly) {
    const pts = [];
    for (const c of checks()) {
      const e = (c.flights || []).find((x) => x.origin === pair.origin && x.out === pair.out && x.back === pair.back && x.status === 'ok');
      if (!e) continue;
      const price = directOnly ? (e.direct ? e.direct.price : null) : e.price;
      if (price !== null && price !== undefined) pts.push({ t: Date.parse(c.at), v: price, e });
    }
    return pts;
  }

  function hotelPoints(id) {
    const pts = [];
    for (const c of checks()) {
      const e = (c.hotels || []).find((x) => x.id === id && x.status === 'ok');
      if (e) pts.push({ t: Date.parse(c.at), v: e.price, e });
    }
    return pts;
  }

  function statsOf(pts) {
    if (!pts.length) return null;
    const cur = pts[pts.length - 1];
    const prev = pts.length > 1 ? pts[pts.length - 2] : null;
    const prior = pts.slice(0, -1).map((p) => p.v);
    const priorLow = prior.length ? Math.min(...prior) : null;
    const lowest = Math.min(...pts.map((p) => p.v));
    const lc = lastCheck();
    return {
      cur,
      prev,
      change: prev ? cur.v - prev.v : null,
      lowest,
      drop: priorLow !== null && cur.v < priorLow,
      stale: lc ? cur.t < Date.parse(lc.at) : false,
    };
  }

  function ghostFor(pair) {
    const ins = INSIGHTS.pairs ? INSIGHTS.pairs[pair.key] : null;
    if (!ins || !Array.isArray(ins.history)) return { ghost: [], band: null, level: null };
    const ghost = ins.history.map(([t, v]) => ({ t: t < 1e12 ? t * 1000 : t, v }));
    return { ghost, band: Array.isArray(ins.typical) && ins.typical.length === 2 ? ins.typical : null, level: ins.level || null };
  }

  function bestPick(s) {
    let best = null;
    for (const p of pairs()) {
      if (!s.outDays.includes(p.out) || !s.backDays.includes(p.back)) continue;
      const pts = flightPoints(p, s.directOnly);
      const st = statsOf(pts);
      if (!st) continue;
      if (!best || st.cur.v < best.st.cur.v) best = { pair: p, pts, st };
    }
    return best;
  }

  // The night the player's hotel stay starts: the landing day, or the night before for a landing
  // before 6 am (a 1 am arrival needs a bed from the previous night).
  function stayStart(pick, directOnly) {
    if (!pick) return null;
    const e = pick.st.cur.e;
    const arrive = (directOnly && e.direct ? e.direct.arrive : e.arrive) || '';
    const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}))?/.exec(arrive);
    if (!m) return { day: pick.pair.out, early: false, lands: null };
    const early = m[2] !== undefined && Number(m[2]) < 6;
    const day = early ? new Date(parseDay(m[1]) - DAY).toISOString().slice(0, 10) : m[1];
    return { day, early, lands: m[2] !== undefined ? `${m[2]}:${m[3]}` : null, landDay: m[1] };
  }

  const fmtChange = (d) => {
    if (d === null || d === undefined) return el('span', { text: 'first check' });
    if (d === 0) return el('span', { text: 'no change' });
    return el('span', { class: d < 0 ? 'down' : 'up', text: `${d < 0 ? '▼' : '▲'} ${AUD.format(Math.abs(d))}` });
  };

  // ---------- tooltip ----------
  const tip = $('#tooltip');
  function showTip(x, y, lines) {
    tip.replaceChildren(...lines.map((l, i) => el(i === 0 ? 'strong' : 'div', { text: l })));
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x + 12));
    const top = Math.max(8, y - r.height - 12);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  function hideTip() { tip.hidden = true; }

  // ---------- SVG line chart ----------
  // points: our checks [{t,v}]; ghost: Google's own history (dotted); band: typical range; yours: the player's line.
  function lineChart({ points, ghost = [], band = null, yours = null, drop = false, compact = false, label }) {
    // Sized close to a phone's card width, so text renders near its real size.
    const W = compact ? 300 : 360;
    const H = compact ? 48 : 210;
    const pad = compact ? { l: 4, r: 8, t: 8, b: 8 } : { l: 48, r: 10, t: 18, b: 24 };
    const all = [...points, ...ghost];
    if (!all.length) return el('p', { class: 'small', text: 'No price history yet.' });
    let t0 = Math.min(...all.map((p) => p.t));
    let t1 = Math.max(...all.map((p) => p.t));
    if (t1 - t0 < DAY) { t0 -= DAY; t1 += DAY; }
    const vals = all.map((p) => p.v);
    if (band) vals.push(...band);
    if (yours) vals.push(yours);
    let v0 = Math.min(...vals);
    let v1 = Math.max(...vals);
    const span = Math.max(v1 - v0, v1 * 0.08, 20);
    v0 -= span * 0.12;
    v1 += span * 0.12;
    const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
    const y = (v) => pad.t + (1 - (v - v0) / (v1 - v0)) * (H - pad.t - pad.b);
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });

    if (!compact) {
      for (let i = 0; i <= 3; i += 1) {
        const v = v0 + ((v1 - v0) * i) / 3;
        root.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
        root.append(svg('text', { x: pad.l - 6, y: y(v) + 3, 'text-anchor': 'end', class: 'axis' }, AUD.format(Math.round(v / 10) * 10)));
      }
      root.append(svg('text', { x: pad.l, y: H - 6, class: 'axis' }, melDate.format(new Date(t0))));
      root.append(svg('text', { x: W - pad.r, y: H - 6, 'text-anchor': 'end', class: 'axis' }, melDate.format(new Date(t1))));
    }
    if (band) {
      root.append(svg('rect', { x: pad.l, width: W - pad.l - pad.r, y: y(band[1]), height: Math.max(1, y(band[0]) - y(band[1])), fill: 'rgba(169,167,216,0.14)', rx: 3 }));
    }
    if (yours) {
      root.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: y(yours), y2: y(yours), stroke: 'var(--mark-yours)', 'stroke-width': 2, 'stroke-dasharray': '6 5' }));
      if (!compact) root.append(svg('text', { x: pad.l + 4, y: y(yours) - 5, class: 'axis' }, `your line ${AUD.format(yours)}`));
    }
    const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    if (ghost.length > 1) {
      root.append(svg('path', { d: path(ghost), fill: 'none', stroke: 'var(--mark-ghost)', 'stroke-width': 2, 'stroke-dasharray': '2 4', 'stroke-linecap': 'round' }));
    }
    if (points.length > 1) {
      root.append(svg('path', { d: path(points), fill: 'none', stroke: 'var(--mark-line)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    points.forEach((p, i) => {
      const last = i === points.length - 1;
      if (last || (!compact && points.length <= 14)) root.append(svg('circle', { cx: x(p.t), cy: y(p.v), r: last ? 5 : 4, fill: 'var(--mark-line)', stroke: '#17153a', 'stroke-width': 2 }));
    });
    if (drop && points.length) {
      const p = points[points.length - 1];
      root.append(svg('circle', { cx: x(p.t), cy: y(p.v), r: 9, fill: 'none', stroke: 'var(--mark-drop)', 'stroke-width': 2 }));
      if (!compact) root.append(svg('text', { x: x(p.t) - 13, y: y(p.v) + 4, 'text-anchor': 'end', class: 'axis' }, 'new low'));
    }

    // hover layer: crosshair + tooltip on the nearest point (ours or Google's)
    const cross = svg('line', { y1: pad.t, y2: H - pad.b, stroke: 'var(--muted)', 'stroke-width': 1, opacity: 0 });
    root.append(cross);
    const hit = svg('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent' });
    const pickNearest = (evt) => {
      const box = root.getBoundingClientRect();
      const px = ((evt.clientX - box.left) / box.width) * W;
      let best = null;
      for (const p of all) {
        const d = Math.abs(x(p.t) - px);
        if (!best || d < best.d) best = { d, p };
      }
      if (!best) return;
      const ours = points.includes(best.p);
      cross.setAttribute('x1', x(best.p.t));
      cross.setAttribute('x2', x(best.p.t));
      cross.setAttribute('opacity', 0.6);
      showTip(evt.clientX, evt.clientY, [AUD.format(best.p.v), `${melTime.format(new Date(best.p.t))}`, ours ? 'our check' : "Google's price history"]);
    };
    hit.addEventListener('pointermove', pickNearest);
    hit.addEventListener('pointerdown', pickNearest);
    hit.addEventListener('pointerleave', () => { cross.setAttribute('opacity', 0); hideTip(); });
    root.append(hit);
    return root;
  }

  // ---------- buy-or-wait meter (banter) ----------
  const LEVELS = [
    { min: 4, label: 'SEND IT', quip: 'Book it before the bot changes its mind.', pos: 0.93 },
    { min: 2, label: 'Tempting', quip: 'Thumb hovering over the button. Understandable.', pos: 0.72 },
    { min: 1, label: 'Coin flip', quip: 'Could go either way. Put it to the group chat.', pos: 0.52 },
    { min: -1, label: 'Hold', quip: 'Patience. Prices wobble. Grab a konbini snack.', pos: 0.3 },
    { min: -Infinity, label: 'Wait', quip: 'Put the wallet down slowly and back away.', pos: 0.08 },
  ];
  function meterFor(price, st, line, level) {
    let score = 0;
    const why = [];
    const r = price / line;
    if (r <= 0.9) { score += 3; why.push('well under your line'); }
    else if (r <= 1) { score += 2; why.push('under your line'); }
    else if (r <= 1.1) { why.push('just over your line'); }
    else { score -= 2; why.push('over your line'); }
    if (level === 'low') { score += 1; why.push('Google rates the fare low'); }
    if (level === 'high') { score -= 1; why.push('Google rates the fare high'); }
    if (st && st.drop) { score += 1; why.push('new lowest price'); }
    const start = Date.parse((TRIP.event && TRIP.event.start) || FALLBACK_START);
    if (start - Date.now() < 75 * DAY) { score += 1; why.push('the clock is ticking'); }
    const lvl = LEVELS.find((l) => score >= l.min);
    return { ...lvl, why };
  }
  function meterView(m) {
    return el('div', { class: 'meter' },
      el('div', { class: 'head' }, el('span', { class: 'title', text: 'Buy-or-wait meter' }), el('span', { class: 'disclaimer', text: 'banter, not advice' })),
      el('div', { class: 'track', role: 'img', 'aria-label': `Meter reads ${m.label}` }, el('div', { class: 'needle', style: `left:${(m.pos * 100).toFixed(0)}%` })),
      el('div', { class: 'ends' }, el('span', { text: 'Wait' }), el('span', { text: 'Send it' })),
      el('p', { class: 'verdict', text: m.label }),
      el('p', { class: 'quip', text: m.quip }),
      el('p', { class: 'why', text: `Because: ${m.why.join(', ')}.` }));
  }

  // ---------- sections ----------
  function renderPlayers() {
    const box = $('#players');
    box.replaceChildren(...TRIP.crew.map((c) => el('button', {
      type: 'button',
      class: 'chip',
      role: 'radio',
      'aria-checked': String(slot === c.slot),
      onclick: () => { slot = slot === c.slot ? null : c.slot; store.set('t27.slot', slot); renderAll(); },
    }, el('span', { class: 'slot', text: `P${c.slot}` }), c.nickname)));
  }

  function renderSettings() {
    const s = settings();
    const who = slot ? TRIP.crew.find((c) => c.slot === slot) : null;
    const update = (patch) => { saveSettings({ ...s, ...patch }); renderAll(); };
    const range = (id, labelText, value, min, max, step, onInput) => {
      const out = el('span', { class: 'value', text: AUD.format(value) });
      const input = el('input', { id, type: 'range', min, max, step, value });
      input.addEventListener('input', () => { out.textContent = AUD.format(Number(input.value)); });
      input.addEventListener('change', () => onInput(Number(input.value)));
      return el('div', { class: 'field' }, el('label', { for: id }, `${labelText}: `, out), input);
    };
    const dayChips = (label, all, chosen, key) => el('div', { class: 'field' },
      el('span', { class: 'label', text: label }),
      el('div', { class: 'chips' }, all.map((d) => el('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(chosen.includes(d)),
        onclick: () => {
          const next = chosen.includes(d) ? chosen.filter((x) => x !== d) : [...chosen, d].sort();
          if (next.length) update({ [key]: next });
        },
      }, shortDay(d)))));
    const direct = el('input', { type: 'checkbox', id: 'direct-only', checked: s.directOnly });
    direct.addEventListener('change', () => update({ directOnly: direct.checked }));
    $('#settings').replaceChildren(el('div', { class: 'settings' },
      el('p', { class: 'small', text: who ? `Settings for Player ${who.slot} (${who.nickname}).` : 'Browsing as a guest: pick a player to keep your settings.' }),
      range('flight-line', 'Your flight price line (return)', s.flightLine, 500, 2500, 25, (v) => update({ flightLine: v })),
      range('hotel-line', 'Your hotel line (per person, per night)', s.hotelLine, 40, 400, 5, (v) => update({ hotelLine: v })),
      dayChips('Days you could fly out', TRIP.flights.outboundDates, s.outDays, 'outDays'),
      dayChips('Days you could fly home', TRIP.flights.returnDates, s.backDays, 'backDays'),
      el('label', { class: 'toggle', for: 'direct-only' }, direct, 'Direct flights only')));
  }

  function renderFlights() {
    const s = settings();
    const body = $('#flights-body');
    const f = TRIP.flights;
    const lf = lastFlightCheck();
    const intro = el('p', { class: 'hint', text: `From ${f.origins.join(', ')} to Tokyo (${f.destinations.join(' or ')}), ${f.cabin.toLowerCase()} return, per person, checked every ${f.everyDays > 1 ? `${f.everyDays === 2 ? 'second' : `${f.everyDays}th`} day` : 'day'}${lf ? ` (last ${melTime.format(new Date(lf.at))})` : ''}. Tap any price to check it on Google Flights.` });
    if (!checks().length) {
      body.replaceChildren(intro, el('p', { class: 'empty', text: 'No flight prices yet. The first check runs soon.' }));
      return;
    }
    const pick = bestPick(s);
    const kids = [intro];
    if (!pick) {
      kids.push(el('p', { class: 'empty', text: s.directOnly ? 'No direct flights found for your days yet. Try allowing stops.' : 'No prices for your days yet.' }));
    } else {
      const { pair, st, pts } = pick;
      const e = st.cur.e;
      const shown = s.directOnly && e.direct ? { ...e, ...e.direct, stops: 0 } : e;
      const g = ghostFor(pair);
      const under = st.cur.v <= s.flightLine;
      const who = slot ? TRIP.crew.find((c) => c.slot === slot) : null;
      kids.push(el('div', { class: 'pick' },
        el('p', { class: 'who', text: `${who ? `${who.nickname}'s` : 'The'} best pick for your days` }),
        el('p', { class: 'price' }, AUD.format(st.cur.v), ' ',
          st.drop ? el('span', { class: 'flag drop', text: 'PRICE DROP' }) : null, ' ',
          el('span', { class: `flag ${under ? 'under' : 'over'}`, text: under ? 'under your line' : `${AUD.format(st.cur.v - s.flightLine)} over your line` })),
        el('p', { class: 'route', text: `Out ${dayLabel(pair.out)}, home ${dayLabel(pair.back)} · ${shown.airline} · ${shown.stops === 0 ? 'direct' : `${shown.stops} stop${shown.stops === 1 ? '' : 's'}`}` }),
        el('p', { class: 'meta', text: [
          shown.depart && shown.arrive ? `Departs ${shown.depart.slice(11)} ${shown.from || ''}, arrives ${shown.arrive.slice(5, 10).split('-').reverse().join('/')} ${shown.arrive.slice(11)} ${shown.to || ''}` : null,
          g.level ? `Google says prices are ${g.level} right now` : null,
          st.stale ? `last good price ${melTime.format(new Date(st.cur.t))}` : null,
        ].filter(Boolean).join(' · ') }),
        el('div', { class: 'stats' },
          el('div', { class: 'stat' }, el('span', { class: 'k', text: 'Since last check' }), el('span', { class: 'v' }, fmtChange(st.change))),
          el('div', { class: 'stat' }, el('span', { class: 'k', text: 'Lowest seen' }), el('span', { class: 'v', text: AUD.format(st.lowest) })),
          el('div', { class: 'stat' }, el('span', { class: 'k', text: 'Google typical' }), el('span', { class: 'v', text: g.band ? `${AUD.format(g.band[0])}–${AUD.format(g.band[1])}` : '–' }))),
        meterView(meterFor(st.cur.v, st, s.flightLine, g.level)),
        el('p', { class: 'cta' }, outLink(flightLink(pair), 'Check this fare on Google Flights ↗', 'button'))));

      kids.push(el('h3', { text: 'Price trend for your pick' }));
      const legend = [el('span', {}, el('i', { style: 'border-color:var(--mark-line)' }), 'our daily checks')];
      if (g.ghost.length > 1) legend.push(el('span', {}, el('i', { class: 'ghost', style: 'border-color:var(--mark-ghost)' }), "Google's history (before tracking)"));
      if (g.band) legend.push(el('span', {}, el('i', { class: 'band' }), 'Google typical range'));
      legend.push(el('span', {}, el('i', { class: 'yours', style: 'border-color:var(--mark-yours)' }), 'your line'));
      kids.push(el('div', { class: 'chart' },
        lineChart({ points: pts, ghost: g.ghost, band: g.band, yours: s.flightLine, drop: st.drop, label: `Price trend, out ${dayLabel(pair.out)}, home ${dayLabel(pair.back)}. Now ${AUD.format(st.cur.v)}, lowest seen ${AUD.format(st.lowest)}.` }),
        el('div', { class: 'legend' }, legend)));
    }

    // date grid: every tracked pair; days outside the player's window are dimmed
    kids.push(el('h3', { text: s.directOnly ? 'All tracked dates (direct only)' : 'All tracked dates' }));
    const table = el('table', { class: 'dates' });
    table.append(el('thead', {}, el('tr', {}, el('th', { text: 'Out \\ Home' }), f.returnDates.map((b) => el('th', { scope: 'col', text: shortDay(b) })))));
    const tbody = el('tbody');
    for (const origin of f.origins) {
      for (const out of f.outboundDates) {
        const row = el('tr', {}, el('th', { scope: 'row', text: shortDay(out) }));
        for (const back of f.returnDates) {
          const p = { origin, out, back, key: `${origin}|${out}|${back}` };
          const st = statsOf(flightPoints(p, s.directOnly));
          const inWindow = s.outDays.includes(out) && s.backDays.includes(back);
          const isBest = pick && pick.pair.key === p.key;
          const cls = [inWindow ? '' : 'out', isBest ? 'best' : ''].filter(Boolean).join(' ');
          if (!st) {
            row.append(el('td', { class: cls || null }, outLink(flightLink(p), el('span', {}, '–', el('span', { class: 'tiny', text: 'not yet' })), 'cell-link')));
          } else {
            const e = st.cur.e;
            const stops = s.directOnly ? 'direct' : (e.stops === 0 ? 'direct' : `${e.stops} stop${e.stops === 1 ? '' : 's'}`);
            row.append(el('td', { class: cls || null },
              outLink(flightLink(p), el('span', { 'aria-label': `Out ${dayLabel(out)}, home ${dayLabel(back)}: ${AUD.format(st.cur.v)}, opens Google Flights` },
                AUD.format(st.cur.v), st.drop ? ' ▼' : '', st.cur.v <= s.flightLine ? ' ✓' : '',
                el('span', { class: 'tiny', text: stops })), 'cell-link')));
          }
        }
        tbody.append(row);
      }
    }
    table.append(tbody);
    kids.push(el('div', { class: 'grid-wrap' }, table));
    kids.push(el('p', { class: 'small', text: '✓ under your line · ▼ new lowest price · dimmed: outside your days · tap a price to check it' }));
    body.replaceChildren(...kids);
  }

  function renderHotels() {
    const s = settings();
    const h = TRIP.hotels;
    const body = $('#hotels-body');
    const tracked = nightsBetween(h.checkIn, h.checkOut);
    const pick = bestPick(s);
    const start = stayStart(pick, s.directOnly);
    const yourNights = pick ? nightsBetween(start.day, pick.pair.back) : null;
    const intro = el('p', { class: 'hint', text: `Priced for ${dayLabel(h.checkIn)} to ${dayLabel(h.checkOut)} (${tracked} nights), ${h.rooms} twin rooms, split ${h.rooms * h.adultsPerRoom} ways. Prices are ${h.priceBasis}.` });
    if (!checks().length) {
      body.replaceChildren(intro, el('p', { class: 'empty', text: 'No hotel prices yet. The first check runs soon.' }));
      return;
    }
    const rows = h.shortlist.map((hotel) => ({ hotel, pts: hotelPoints(hotel.id) })).map((r) => ({ ...r, st: statsOf(r.pts) }));
    const priced = rows.filter((r) => r.st);
    const cheapest = priced.length ? priced.reduce((a, b) => (b.st.cur.v < a.st.cur.v ? b : a)) : null;
    const card = (r) => {
      const { hotel, st, pts } = r;
      if (!st) {
        return el('div', { class: 'hotel' },
          el('div', { class: 'top' }, el('div', {}, el('p', { class: 'name', text: hotel.name }), el('p', { class: 'note', text: hotel.note })), el('span', { class: 'tier', text: hotel.tier })),
          el('p', { class: 'small' }, 'No price found on the last check. ', outLink(hotelLink(hotel), 'See deals ↗', 'link')));
      }
      const perPerson = st.cur.v / h.adultsPerRoom;
      const under = perPerson <= s.hotelLine;
      return el('div', { class: `hotel${cheapest && cheapest.hotel.id === hotel.id ? ' is-best' : ''}` },
        el('div', { class: 'top' },
          el('div', {}, el('p', { class: 'name', text: hotel.name }), el('p', { class: 'note', text: hotel.note })),
          el('span', { class: 'tier', text: hotel.tier })),
        el('div', { class: 'nums' },
          el('div', {}, el('span', { class: 'k', text: 'Room / night' }), el('span', { class: 'v', text: AUD.format(st.cur.v) })),
          el('div', {}, el('span', { class: 'k', text: `Each, ${tracked} nights` }), el('span', { class: 'v', text: AUD.format(Math.round(perPerson * tracked)) })),
          el('div', {}, el('span', { class: 'k', text: yourNights ? `Each, your ${yourNights}` : 'Each / night' }), el('span', { class: 'v', text: yourNights ? `~${AUD.format(Math.round(perPerson * yourNights))}` : AUD.format(Math.round(perPerson)) }))),
        el('div', { class: 'spark' }, lineChart({ points: pts, compact: true, drop: st.drop, label: `${hotel.name} nightly price trend, now ${AUD.format(st.cur.v)}` })),
        el('div', { class: 'flags' },
          st.drop ? el('span', { class: 'flag drop', text: 'PRICE DROP' }) : null,
          el('span', { class: `flag ${under ? 'under' : 'over'}`, text: under ? `${AUD.format(Math.round(perPerson))} each/night: under your line` : `${AUD.format(Math.round(perPerson))} each/night: over your line` }),
          el('span', {}, 'Change: ', fmtChange(st.change)),
          el('span', { text: `Lowest ${AUD.format(st.lowest)} · via ${st.cur.e.provider}` }),
          outLink(hotelLink(hotel), 'See deals ↗', 'link')));
    };
    const group = (area, title) => {
      const list = rows.filter((r) => r.hotel.area === area);
      return list.length ? [el('h3', { text: title }), el('div', { class: 'hotel-group' }, list.map(card))] : [];
    };
    body.replaceChildren(intro,
      ...group('near-venue', 'Near the venue (walk to the doors)'),
      ...group('central', 'Central Tokyo (about 30 min by train)'),
      el('p', { class: 'small', text: yourNights
        ? `"Your ${yourNights}" uses your best flight pick: check in ${dayLabel(start.day)}${start.early ? ` (it lands ${start.lands} on ${dayLabel(start.landDay)}, so you need that night)` : ''}, fly home ${dayLabel(pick.pair.back)}, at the average nightly rate.`
        : 'Pick flight days to see your own stay estimate.' }));
  }

  function renderCrew() {
    $('#crew-list').replaceChildren(...TRIP.crew.map((c) => el('li', { class: slot === c.slot ? 'me' : null },
      el('span', { class: 'slot', text: `Player ${c.slot}` }), c.nickname, el('span', { class: 'small', text: ` · ${c.home}` }))));
  }

  function renderBanners() {
    const out = [];
    const lc = lastCheck();
    if (!lc) {
      out.push(el('div', { class: 'banner info' }, el('strong', { text: 'No price checks yet' }), 'The price bot usually runs once a day; GitHub often starts it hours late, so the time varies.'));
    } else {
      const ageH = (Date.now() - Date.parse(lc.at)) / 3600000;
      if (ageH > (TRIP.staleAfterHours || 36)) {
        out.push(el('div', { class: 'banner warn' }, el('strong', { text: 'The price bot is asleep' }), `Last check was ${Math.round(ageH / 24)} days ago, so prices below may be out of date. Someone poke the repo.`));
      }
      const fl = lc.flights || [];
      if (fl.length && fl.every((f) => f.status === 'error' || f.status === 'no-results')) {
        out.push(el('div', { class: 'banner warn' }, el('strong', { text: 'The last flight check came back empty' }), 'Showing the most recent good prices.'));
      }
    }
    if (QUOTA && QUOTA.pausedUntil) {
      out.push(el('div', { class: 'banner warn' }, el('strong', { text: 'Flight checks paused' }), `This month's free searches hit the ${TRIP.quota.capPercent}% safety line. Checks restart on ${dayLabel(QUOTA.pausedUntil)}. Hotels still update.`));
    }
    if (lc) {
      const s = settings();
      const pick = bestPick(s);
      if (pick && pick.st.drop && !pick.st.stale) {
        out.push(el('div', { class: 'banner drop' }, el('strong', { text: 'Price drop on your pick!' }), `Out ${dayLabel(pick.pair.out)}, home ${dayLabel(pick.pair.back)} is now ${AUD.format(pick.st.cur.v)}, the lowest seen.`));
      }
    }
    $('#banners').replaceChildren(...out);
  }

  function renderHeader() {
    const lc = lastCheck();
    const ev = TRIP.event;
    $('#event-line').textContent = `Four mates. One con: ${ev.name} at ${ev.venue}, 14–16 May. Prices watched daily so nobody has to.`;
    const lf = lastFlightCheck();
    $('#checked-line').textContent = lc
      ? `Hotels checked ${melTime.format(new Date(lc.at))} · flights ${lf ? melTime.format(new Date(lf.at)) : 'not yet'} (Melbourne time)`
      : 'Waiting for the first price check';
  }

  function renderFooter() {
    const lc = lastCheck();
    const kids = [];
    const lf = lastFlightCheck();
    kids.push(el('p', {}, `Hotels last checked: ${lc ? `${melTime.format(new Date(lc.at))}` : 'not yet'}. Flights last checked: ${lf ? `${melTime.format(new Date(lf.at))}` : 'not yet'}. Melbourne time.`));
    if (QUOTA && QUOTA.plan) {
      const pct = Math.min(100, (QUOTA.used / QUOTA.plan) * 100);
      const capPct = (QUOTA.cap / QUOTA.plan) * 100;
      kids.push(el('p', {}, `Free flight searches used in ${melMonth.format(new Date(`${QUOTA.month}-15T00:00:00Z`))}: ${QUOTA.used} of ${QUOTA.plan}. Checks stop at ${QUOTA.cap} (${TRIP.quota.capPercent}%).`));
      kids.push(el('div', { class: 'quota', role: 'img', 'aria-label': `${QUOTA.used} of ${QUOTA.plan} searches used` },
        el('div', { class: 'used', style: `width:${pct.toFixed(1)}%` }), el('div', { class: 'cap', style: `left:${capPct.toFixed(1)}%` })));
    }
    kids.push(el('p', {}, `Sources: flights from ${TRIP.flights.source}; hotels from ${TRIP.hotels.source}. Prices are indicative, may be out of date and may not include every fee: check with the airline or hotel before booking. The buy-or-wait meter is banter, not advice.`));
    kids.push(el('p', {}, 'Unofficial fan project, not affiliated with or endorsed by the event organisers. Event details: ', el('a', { href: TRIP.event.officialPage, rel: 'noopener noreferrer', target: '_blank', text: 'official event page' }), '.'));
    $('#footer').replaceChildren(...kids);
  }

  function renderHow() {
    const f = TRIP.flights;
    const h = TRIP.hotels;
    const span = (dates) => `${shortDay(dates[0])} to ${shortDay(dates[dates.length - 1])} May`;
    const items = [
      `A bot checks flights every ${f.everyDays === 2 ? 'second day' : (f.everyDays > 1 ? `${f.everyDays} days` : 'day')} and ${h.shortlist.length} hotels every day, and posts the cheapest prices here. It usually runs once a day; GitHub often starts it hours late, so the time varies.`,
      `Flights: ${f.origins.join(', ')} to Tokyo, ${f.adults} adult, ${f.cabin.toLowerCase()}, out ${span(f.outboundDates)}, home ${span(f.returnDates)}. Other dates are not checked.`,
      `Hotels: ${shortDay(h.checkIn)} to ${shortDay(h.checkOut)} May, ${h.priceBasis}. Some hotels show no price until booking sites list May 2027.`,
      'This is a public page, not an app: no logins, and anyone with the link can see it.',
      'The player buttons and ?p= links only put your nickname on the page. Your price lines and days are saved on this phone only: nobody else sees them, and clearing your browser wipes them.',
      'Prices can be a day or two old and leave out bags and seat fees. Tap a price to check it live before you book.',
      'The buy-or-wait meter is banter, not advice.',
    ];
    $('#how-list').replaceChildren(...items.map((t) => el('li', { text: t })));
  }

  function renderAll() {
    renderHow();
    renderHeader();
    renderPlayers();
    renderSettings();
    renderBanners();
    renderFlights();
    renderHotels();
    renderCrew();
    renderFooter();
  }

  // ---------- countdown ----------
  function startCountdown() {
    const box = $('#countdown');
    const tick = () => {
      const start = Date.parse((TRIP && TRIP.event.start) || FALLBACK_START);
      const end = Date.parse((TRIP && TRIP.event.end) || FALLBACK_START);
      const now = Date.now();
      if (now >= end) { box.replaceChildren(el('span', { class: 'done', text: 'That was epic. Same time next year?' })); return; }
      if (now >= start) { box.replaceChildren(el('span', { class: 'done', text: "Doors are open. Go go go!" })); return; }
      let s = Math.floor((start - now) / 1000);
      const d = Math.floor(s / 86400); s -= d * 86400;
      const h = Math.floor(s / 3600); s -= h * 3600;
      const m = Math.floor(s / 60); s -= m * 60;
      const unit = (n, l) => el('span', { class: 'unit' }, el('span', { class: 'num', text: String(n).padStart(2, '0') }), el('span', { class: 'lbl', text: l }));
      box.replaceChildren(unit(d, 'days'), unit(h, 'hrs'), unit(m, 'min'), unit(s, 'sec'));
    };
    tick();
    setInterval(tick, 1000);
  }

  // ---------- skyline (generated, original) ----------
  function drawSkyline() {
    const root = $('#skyline');
    let seed = 20270514;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    root.append(svg('circle', { cx: 345, cy: 30, r: 13, fill: '#ffd27a', opacity: 0.85 }));
    root.append(svg('circle', { cx: 345, cy: 30, r: 22, fill: '#ffd27a', opacity: 0.08 }));
    const lights = ['#ffd27a', '#4ee6ff', '#ff4fa3'];
    let x = -4;
    while (x < 404) {
      const w = 14 + Math.floor(rnd() * 22);
      const h = 26 + Math.floor(rnd() * 70);
      const shade = rnd() < 0.5 ? '#120f33' : '#1a1446';
      root.append(svg('rect', { x, y: 120 - h, width: w, height: h, fill: shade }));
      for (let wy = 120 - h + 6; wy < 116; wy += 7) {
        for (let wx = x + 3; wx < x + w - 3; wx += 6) {
          if (rnd() < 0.22) root.append(svg('rect', { x: wx, y: wy, width: 2.4, height: 3, fill: lights[Math.floor(rnd() * 3)], opacity: 0.55 + rnd() * 0.4 }));
        }
      }
      x += w + 1;
    }
    // a lattice radio tower, generic
    const tx = 92;
    root.append(svg('path', { d: `M${tx - 12} 120 L${tx} 22 L${tx + 12} 120 M${tx - 8} 88 L${tx + 8} 88 M${tx - 5} 60 L${tx + 5} 60 M${tx - 10} 104 L${tx + 10} 104`, stroke: '#ff4fa3', 'stroke-width': 2, fill: 'none', opacity: 0.75 }));
    root.append(svg('circle', { cx: tx, cy: 21, r: 2.2, fill: '#ff4fa3' }));
  }

  // ---------- boot ----------
  async function getJson(name, fallback) {
    try {
      const res = await fetch(`data/${name}`, { cache: 'no-store' });
      if (!res.ok) return fallback;
      return await res.json();
    } catch {
      return fallback;
    }
  }

  async function boot() {
    drawSkyline();
    startCountdown();
    TRIP = await getJson('trip.json', null);
    if (!TRIP) {
      $('#flights-body').replaceChildren(el('p', { class: 'empty', text: 'Could not load the trip settings. Try refreshing.' }));
      return;
    }
    [HISTORY, QUOTA, INSIGHTS] = await Promise.all([
      getJson('history.json', { checks: [] }),
      getJson('quota.json', {}),
      getJson('insights.json', { pairs: {} }),
    ]);
    // A personal link such as ?p=2 opens the page as that player (and remembers it on this phone).
    const fromLink = Number(new URLSearchParams(window.location.search).get('p'));
    if (TRIP.crew.some((c) => c.slot === fromLink)) { slot = fromLink; store.set('t27.slot', slot); }
    if (slot !== null && !TRIP.crew.some((c) => c.slot === slot)) slot = null;
    renderAll();
  }

  boot();
})();
