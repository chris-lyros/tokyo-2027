#!/usr/bin/env node
// Daily price check for the Tokyo 2027 tracker. Node 18 or later (built-in fetch), no dependencies.
//
//   node scripts/check-prices.mjs --data <dir> [--flight-limit N] [--hotel-limit N] [--no-flights] [--no-hotels] [--force-flights]
//
// Flights are checked only every flights.everyDays days (counted from 1 January 1970, so the
// rhythm never doubles up at a month end); --force-flights checks them on any day (a manual run).
// Hotels are checked on every run.
//
// Flights: Google Flights results via SerpApi. The key is read from SERPAPI_API_KEY, sent only to
// serpapi.com, and never printed, logged or stored. Hotels: Xotelo, which needs no key.
// Only derived fields (dates, price, airline, stops, times) are stored, never raw responses.
// Writes history.json, quota.json, insights.json and README.md into the --data directory.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = process.env.SERPAPI_API_KEY || '';
const PAUSE_MS = 700;

function parseArgs(argv) {
  const args = {
    data: null,
    config: path.join(ROOT, 'config', 'trip.json'),
    flightLimit: Infinity,
    hotelLimit: Infinity,
    flights: true,
    hotels: true,
    forceFlights: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--data') args.data = argv[++i];
    else if (a === '--config') args.config = argv[++i];
    else if (a === '--flight-limit') args.flightLimit = Number(argv[++i]);
    else if (a === '--hotel-limit') args.hotelLimit = Number(argv[++i]);
    else if (a === '--no-flights') args.flights = false;
    else if (a === '--no-hotels') args.hotels = false;
    else if (a === '--force-flights') args.forceFlights = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.data) throw new Error('--data <dir> is required');
  for (const k of ['flightLimit', 'hotelLimit']) {
    if (!(args[k] >= 0)) throw new Error(`--${k === 'flightLimit' ? 'flight' : 'hotel'}-limit must be a number`);
  }
  return args;
}

// Every message that could reach a terminal or a workflow log goes through this.
function redact(text) {
  let s = String(text ?? '');
  if (KEY) s = s.split(KEY).join('***');
  return s.replace(/api_key=[^&\s"']+/gi, 'api_key=***').slice(0, 200);
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// A failed call is described by a fixed code only (timeout, network, http-<status>, not-json,
// source-error). No text from a provider's response is ever stored or printed.
class CheckError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const errorCode = (e) => (e instanceof CheckError ? e.code : 'unexpected');

async function fetchJson(url, timeoutMs = 45000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'user-agent': 'tokyo-2027-price-tracker' },
    });
  } catch (e) {
    throw new CheckError(e.name === 'AbortError' ? 'timeout' : 'network');
  }
  try {
    const body = await res.text();
    if (!res.ok) throw new CheckError(`http-${res.status}`);
    try {
      return JSON.parse(body);
    } catch {
      throw new CheckError('not-json');
    }
  } catch (e) {
    throw e instanceof CheckError ? e : new CheckError(e.name === 'AbortError' ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

const monthOf = (d) => d.toISOString().slice(0, 7);
const nextMonthStart = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

// ---------- flights (SerpApi, Google Flights engine) ----------

async function serpAccountUsage() {
  // The account endpoint is free (VERIFY). Its response includes the key and the account email,
  // so only two numbers are taken from it.
  const json = await fetchJson(`https://serpapi.com/account?api_key=${encodeURIComponent(KEY)}`);
  return { used: num(json.this_month_usage), plan: num(json.searches_per_month) };
}

function flightUrl(cfg, origin, out, back) {
  const f = cfg.flights;
  const params = new URLSearchParams({
    engine: 'google_flights',
    departure_id: origin,
    arrival_id: f.destinations.join(','),
    outbound_date: out,
    return_date: back,
    type: '1',
    travel_class: '1',
    adults: String(f.adults || 1),
    currency: f.currency || 'AUD',
    hl: 'en',
    gl: 'au',
    api_key: KEY,
  });
  return `https://serpapi.com/search.json?${params}`;
}

function describeOption(o) {
  const segs = Array.isArray(o.flights) ? o.flights : [];
  const first = segs[0] || {};
  const last = segs[segs.length - 1] || {};
  const airlines = [...new Set(segs.map((s) => s.airline).filter(Boolean))];
  return {
    price: Math.round(Number(o.price)),
    airline: (airlines.join(' + ') || 'Unknown').replace(/[,|]/g, ' ').slice(0, 80),
    stops: Math.max(0, segs.length - 1),
    durationMin: num(o.total_duration),
    from: first.departure_airport?.id || null,
    to: last.arrival_airport?.id || null,
    depart: first.departure_airport?.time || null,
    arrive: last.arrival_airport?.time || null,
  };
}

function summariseFlights(json) {
  const options = [...(json.best_flights || []), ...(json.other_flights || [])]
    .filter((o) => num(o.price) !== null && Number(o.price) > 0);
  if (!options.length) return null;
  const cheapestOf = (list) => list.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a));
  const cheapest = describeOption(cheapestOf(options));
  const directs = options.filter((o) => Array.isArray(o.flights) && o.flights.length === 1);
  const direct = directs.length ? describeOption(cheapestOf(directs)) : null;
  const pi = json.price_insights || {};
  const typical = Array.isArray(pi.typical_price_range) && pi.typical_price_range.length === 2
    ? pi.typical_price_range.map(Number).filter(Number.isFinite) : [];
  const history = Array.isArray(pi.price_history)
    ? pi.price_history
      .filter((p) => Array.isArray(p) && p.length === 2 && num(p[0]) !== null && num(p[1]) !== null)
      .map(([t, v]) => [Number(t), Number(v)])
    : [];
  return {
    entry: {
      ...cheapest,
      direct: direct ? { price: direct.price, airline: direct.airline, depart: direct.depart, arrive: direct.arrive, durationMin: direct.durationMin } : null,
      level: typeof pi.price_level === 'string' ? pi.price_level.slice(0, 20) : null,
      typical: typical.length === 2 ? typical : null,
    },
    insight: { level: pi.price_level || null, typical: typical.length === 2 ? typical : null, lowest: num(pi.lowest_price), history },
  };
}

async function checkFlights(cfg, args, quota, check, insights) {
  const pairs = [];
  for (const origin of cfg.flights.origins) {
    for (const out of cfg.flights.outboundDates) {
      for (const back of cfg.flights.returnDates) pairs.push({ origin, out, back });
    }
  }
  const planned = Number.isFinite(args.flightLimit) ? pairs.slice(0, args.flightLimit) : pairs;
  if (!KEY) {
    check.notes.push('flights skipped: SERPAPI_API_KEY is not set');
    for (const p of planned) check.flights.push({ ...p, status: 'skipped' });
    return;
  }
  try {
    const acct = await serpAccountUsage();
    if (acct.used !== null) {
      quota.used = acct.used;
      quota.usedSource = 'account';
    }
    if (acct.plan !== null) quota.planReported = acct.plan;
  } catch (e) {
    check.notes.push(`account usage unavailable (${errorCode(e)}); using own count`);
  }
  for (const p of planned) {
    if (quota.used + 1 > quota.cap) {
      check.flights.push({ ...p, status: 'paused' });
      continue;
    }
    try {
      const json = await fetchJson(flightUrl(cfg, p.origin, p.out, p.back));
      // Errored and failed searches are not counted by SerpApi; a successful one is.
      if (json.search_metadata?.status === 'Success') quota.used += 1;
      if (json.error) throw new CheckError('source-error');
      const s = summariseFlights(json);
      if (!s) {
        check.flights.push({ ...p, status: 'no-results' });
      } else {
        check.flights.push({ ...p, status: 'ok', ...s.entry });
        insights.pairs[`${p.origin}|${p.out}|${p.back}`] = { at: check.at, ...s.insight };
      }
    } catch (e) {
      check.flights.push({ ...p, status: 'error', error: errorCode(e) });
    }
    await sleep(PAUSE_MS);
  }
}

// ---------- hotels (Xotelo) ----------

function hotelUrl(cfg, hotel) {
  const h = cfg.hotels;
  const params = new URLSearchParams({
    hotel_key: hotel.xoteloKey,
    chk_in: h.checkIn,
    chk_out: h.checkOut,
    currency: h.currency || 'AUD',
    rooms: '1',
    adults: String(h.adultsPerRoom || 2),
  });
  return `https://data.xotelo.com/api/rates?${params}`;
}

function summariseHotel(json) {
  if (json.error) throw new CheckError('source-error');
  const rates = (json.result?.rates || []).filter((r) => num(r.rate) !== null && Number(r.rate) > 0);
  if (!rates.length) return null;
  const best = rates.reduce((a, b) => (Number(b.rate) < Number(a.rate) ? b : a));
  return {
    price: Math.round(Number(best.rate)),
    provider: String(best.name || best.code || 'Unknown').replace(/[,|]/g, ' ').slice(0, 40),
    offers: rates.length,
  };
}

async function checkHotels(cfg, args, check) {
  const list = Number.isFinite(args.hotelLimit) ? cfg.hotels.shortlist.slice(0, args.hotelLimit) : cfg.hotels.shortlist;
  for (const hotel of list) {
    try {
      const s = summariseHotel(await fetchJson(hotelUrl(cfg, hotel)));
      check.hotels.push(s ? { id: hotel.id, status: 'ok', ...s } : { id: hotel.id, status: 'no-results' });
    } catch (e) {
      check.hotels.push({ id: hotel.id, status: 'error', error: errorCode(e) });
    }
    await sleep(PAUSE_MS);
  }
}

// ---------- outputs ----------

const AUD = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 });
const MEL = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', dateStyle: 'medium', timeStyle: 'short' });
const dayLabel = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const nightsBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

function seriesFor(checks, pick) {
  return checks.map((c) => pick(c)).filter((v) => v !== null);
}

function trendCells(series) {
  if (!series.length) return { now: '-', change: '-', lowest: '-' };
  const cur = series[series.length - 1];
  const prev = series.length > 1 ? series[series.length - 2] : null;
  const lowest = Math.min(...series);
  const diff = prev === null ? null : cur - prev;
  let change = 'first check';
  if (diff !== null) change = diff === 0 ? 'no change' : `${diff < 0 ? 'down' : 'up'} ${AUD.format(Math.abs(diff))}`;
  const priorLow = series.length > 1 ? Math.min(...series.slice(0, -1)) : null;
  const drop = priorLow !== null && cur < priorLow ? ' (new low)' : '';
  return { now: AUD.format(cur), change: change + drop, lowest: AUD.format(lowest) };
}

function renderReadme(cfg, history, quota) {
  const checks = history.checks;
  const last = checks[checks.length - 1];
  const lastFlights = [...checks].reverse().find((c) => (c.flights || []).length);
  const lines = [];
  lines.push('# Latest prices', '');
  lines.push(`Hotels last checked: ${MEL.format(new Date(last.at))} Melbourne time. Flights last checked: ${lastFlights ? `${MEL.format(new Date(lastFlights.at))} Melbourne time` : 'not yet'} (every ${cfg.flights.everyDays || 1} days). Prices are indicative and change constantly: check before you book.`, '');
  lines.push(`## Flights: Melbourne to Tokyo (Narita or Haneda), ${cfg.flights.cabin.toLowerCase()} return, 1 adult`, '');
  lines.push('| Out | Back | Cheapest now | Airline | Stops | Since last check | Lowest seen |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const origin of cfg.flights.origins) {
    for (const out of cfg.flights.outboundDates) {
      for (const back of cfg.flights.returnDates) {
        const pick = (c) => {
          const f = (c.flights || []).find((x) => x.origin === origin && x.out === out && x.back === back && x.status === 'ok');
          return f ? f.price : null;
        };
        const t = trendCells(seriesFor(checks, pick));
        const latest = [...checks].reverse().map((c) => (c.flights || []).find((x) => x.origin === origin && x.out === out && x.back === back && x.status === 'ok')).find(Boolean);
        const stops = latest ? (latest.stops === 0 ? 'direct' : String(latest.stops)) : '-';
        lines.push(`| ${dayLabel(out)} | ${dayLabel(back)} | ${t.now} | ${latest ? latest.airline : '-'} | ${stops} | ${t.change} | ${t.lowest} |`);
      }
    }
  }
  const h = cfg.hotels;
  const nights = nightsBetween(h.checkIn, h.checkOut);
  lines.push('', `## Hotels: ${dayLabel(h.checkIn)} to ${dayLabel(h.checkOut)} (${nights} nights), one twin room for ${h.adultsPerRoom}`, '');
  lines.push(`| Hotel | Area | Per room per night | Each, for ${nights} nights | Since last check | Lowest seen |`);
  lines.push('|---|---|---|---|---|---|');
  for (const hotel of h.shortlist) {
    const series = seriesFor(checks, (c) => {
      const x = (c.hotels || []).find((y) => y.id === hotel.id && y.status === 'ok');
      return x ? x.price : null;
    });
    const t = trendCells(series);
    const each = series.length ? AUD.format(Math.round((series[series.length - 1] / h.adultsPerRoom) * nights)) : '-';
    const area = hotel.area === 'near-venue' ? 'Near the venue' : 'Central Tokyo';
    lines.push(`| ${hotel.name} | ${area} | ${t.now} | ${each} | ${t.change} | ${t.lowest} |`);
  }
  lines.push('');
  const paused = quota.pausedUntil ? ` Flight checks are paused until ${quota.pausedUntil}.` : '';
  lines.push(`Free flight searches used this month: ${quota.used} of ${quota.plan} (checks stop at ${quota.cap}, which is ${cfg.quota.capPercent}%).${paused}`, '');
  lines.push(`Sources: flights from ${cfg.flights.source}; hotels from ${h.source}, ${h.priceBasis}.`, '');
  lines.push('This file is rewritten by every price check. The buy-or-wait meter on the site is banter, not advice.', '');
  return lines.join('\n');
}

function historyText(history) {
  // One check per line, so the data branch's diffs read as one new row per check.
  return `{"version":${history.version},"checks":[\n${history.checks.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = JSON.parse(await readFile(args.config, 'utf8'));
  await mkdir(args.data, { recursive: true });
  const file = (name) => path.join(args.data, name);

  const history = await readJson(file('history.json'), { version: 1, checks: [] });
  const insights = await readJson(file('insights.json'), { version: 1, pairs: {} });
  const now = new Date();
  const plan = cfg.quota.serpapiMonthly;
  const cap = Math.floor((plan * cfg.quota.capPercent) / 100);
  let quota = await readJson(file('quota.json'), null);
  if (!quota || quota.month !== monthOf(now)) quota = { month: monthOf(now), used: 0, usedSource: 'own count' };
  quota.plan = plan;
  quota.cap = cap;

  const check = { at: now.toISOString().replace(/\.\d{3}Z$/, 'Z'), flights: [], hotels: [], notes: [] };
  const every = Math.max(1, Math.floor(Number(cfg.flights.everyDays) || 1));
  const flightsDue = args.forceFlights || Math.floor(now.getTime() / 86400000) % every === 0;
  if (args.flights && !flightsDue) check.notes.push(`flights not due today (checked every ${every} days)`);
  if (args.flights && flightsDue) await checkFlights(cfg, args, quota, check, insights);
  if (args.hotels) await checkHotels(cfg, args, check);

  quota.pausedUntil = quota.used >= cap || check.flights.some((f) => f.status === 'paused') ? nextMonthStart(now) : null;
  quota.updatedAt = check.at;
  history.checks.push(check);

  await writeFile(file('history.json'), historyText(history));
  await writeFile(file('quota.json'), `${JSON.stringify(quota, null, 2)}\n`);
  await writeFile(file('insights.json'), `${JSON.stringify(insights)}\n`);
  await writeFile(file('README.md'), renderReadme(cfg, history, quota));

  const count = (list, status) => list.filter((x) => x.status === status).length;
  console.log(`Checked at ${check.at}`);
  console.log(`Flights: ${count(check.flights, 'ok')} ok, ${count(check.flights, 'no-results')} no results, ${count(check.flights, 'error')} errors, ${count(check.flights, 'paused')} paused, ${count(check.flights, 'skipped')} skipped`);
  for (const f of check.flights) {
    const what = f.status === 'ok' ? `${AUD.format(f.price)} ${f.airline}, ${f.stops === 0 ? 'direct' : `${f.stops} stop(s)`}` : f.status + (f.error ? ` (${f.error})` : '');
    console.log(`  ${f.origin} ${f.out} to ${f.back}: ${what}`);
  }
  console.log(`Hotels: ${count(check.hotels, 'ok')} ok, ${count(check.hotels, 'error')} errors`);
  for (const h of check.hotels) {
    console.log(`  ${h.id}: ${h.status === 'ok' ? `${AUD.format(h.price)} per room per night (${h.provider})` : h.status + (h.error ? ` (${h.error})` : '')}`);
  }
  for (const n of check.notes) console.log(`Note: ${n}`);
  console.log(`Flight searches used this month: ${quota.used} of ${plan} (cap ${cap}, counted by ${quota.usedSource})${quota.pausedUntil ? `; paused until ${quota.pausedUntil}` : ''}`);
}

main().catch((e) => {
  console.error(`check-prices failed: ${redact(e.message)}`);
  process.exit(1);
});
