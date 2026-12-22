"use strict";
// Older readings come summed up by the hour from data/<sensor>.json (build.py, nightly).
// Newer ones are read from the end of data/<sensor>.csv, which the Pi keeps adding to.

const DAY = 86400;
const REFRESH = 5 * 60 * 1000;
const RANGES = {
  day: { days: 1, detail: "readings" }, week: { days: 7, detail: "readings" }, month: { days: 31, detail: "hours" },
  year: { days: 365, detail: "days" }, all: { days: Infinity, detail: "days" },
};
const CAPTIONS = {
  readings: "Every reading.",
  hours: "The line is the hourly average. The shaded band runs from the lowest to the highest reading in each hour.",
  days: "The line is the daily average. The shaded band runs from the lowest to the highest reading each day.",
};
const $ = (id) => document.getElementById(id);
const date = (options) => new Intl.DateTimeFormat("en-GB", options);
const formats = {
  time: date({ hour: "2-digit", minute: "2-digit" }), day: date({ day: "numeric", month: "short" }),
  weekday: date({ weekday: "short", day: "numeric", month: "short" }), month: date({ month: "short", year: "numeric" }),
  full: date({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
};
const show = (format, seconds) => formats[format].format(seconds * 1000);
const moment = (t) => `${show("weekday", t)}, ${show("time", t)}`;
const degrees = (value) => `${value.toFixed(1).replace("-", "−")} °C`;

let sensors = [], sensor, data, plot, range = "day";

// ---------------------------------------------------------------- data

async function get(url, options) {
  const response = await fetch(url, { cache: "no-cache", ...options });
  if (!response.ok) throw Object.assign(new Error(`${url}: ${response.status}`), { status: response.status });
  return response;
}

function parse(csv, from) {
  const rows = [];
  for (const line of csv.split("\n")) {
    const comma = line.indexOf(",");
    const t = Date.parse(line.slice(0, comma)) / 1000;
    const text = line.slice(comma + 1).trim();
    const value = Number(text);
    if (comma > 0 && t >= from && text && value >= -60 && value <= 150) rows.push([t, value]);
  }
  return rows.sort((a, b) => a[0] - b[0]);
}

async function load(id) {
  const path = `data/${encodeURIComponent(id)}`;
  const old = await (await get(`${path}.json`)).json();
  let csv;
  try {
    csv = await (await get(`${path}.csv`, { headers: { Range: `bytes=${old.offset}-` }, cache: "no-store" })).text();
  } catch (error) {
    if (error.status !== 416) throw error; // 416: nothing after that point, or the file was replaced
    csv = await (await get(`${path}.csv`, { cache: "no-store" })).text();
  }
  const readings = parse(csv, old.split);
  const before = old.time.map((time, i) => ({ time, low: old.low[i], mean: old.mean[i], high: old.high[i], count: old.count[i] }));
  const hours = before.concat(group(readings.map(([time, v]) => ({ time, low: v, mean: v, high: v, count: 1 })),
    (t) => Math.floor(t / 3600) * 3600));
  const days = group(hours, (t) => new Date(t * 1000).setHours(0, 0, 0, 0) / 1000);
  return { readings, hours, days };
}

function group(rows, start) {
  const groups = new Map();
  for (const row of rows) {
    const key = start(row.time);
    const g = groups.get(key);
    if (!g) { groups.set(key, { ...row, time: key }); continue; }
    g.low = Math.min(g.low, row.low);
    g.high = Math.max(g.high, row.high);
    g.mean = (g.mean * g.count + row.mean * row.count) / (g.count + row.count);
    g.count += row.count;
  }
  return [...groups.values()].sort((a, b) => a.time - b.time);
}

// ---------------------------------------------------------------- chart

function columns(rows, gap) {
  // An empty point wherever readings are missing, so the line breaks instead of guessing
  const out = [[], [], [], []];
  let last = null;
  for (const r of rows) {
    if (last !== null && r.time - last > gap) [last + gap / 2, null, null, null].forEach((v, i) => out[i].push(v));
    [r.time, r.mean, r.high, r.low].forEach((v, i) => out[i].push(v));
    last = r.time;
  }
  return out;
}

function tooltip(detail) {
  const tip = Object.assign(document.createElement("div"), { className: "tip", hidden: true });
  return {
    hooks: {
      init: (u) => u.over.append(tip),
      setCursor: (u) => {
        const i = u.cursor.idx;
        tip.hidden = i == null || u.cursor.left < 0 || u.data[1][i] == null;
        if (tip.hidden) return;
        const [t, mean, high, low] = u.data.map((column) => column[i]);
        const when = detail === "days" ? show("full", t) : detail === "hours" ? `${moment(t)} to ${show("time", t + 3600)}` : moment(t);
        const value = document.createElement("b");
        value.textContent = degrees(mean);
        const label = document.createElement("span");
        label.textContent = detail === "readings" ? when : `${low.toFixed(1)} to ${high.toFixed(1)} °C, ${when}`;
        tip.replaceChildren(value, label);
        const left = u.valToPos(t, "x");
        tip.style.left = `${Math.max(0, Math.min(left + 12, u.over.clientWidth - tip.offsetWidth))}px`;
        tip.style.top = "8px";
      },
    },
  };
}

function draw() {
  const { days, detail } = RANGES[range];
  const now = Date.now() / 1000;
  const first = data.days[0].time;
  const from = Math.max(now - days * DAY, days === Infinity ? first : 0);
  const source = detail === "readings" ? data.readings.map(([time, v]) => ({ time, low: v, mean: v, high: v, count: 1 })) : data[detail];
  const rows = source.filter((r) => r.time >= from);

  for (const button of $("ranges").children) button.setAttribute("aria-pressed", button.dataset.range === range);
  plot?.destroy();
  plot = null;
  $("caption").textContent = rows.length ? CAPTIONS[detail] : "There are no readings in this period.";
  for (const id of ["low", "mean", "high"]) $(id).textContent = rows.length ? "" : "–";
  if (!rows.length) return;

  const lowest = rows.reduce((a, b) => (b.low < a.low ? b : a));
  const highest = rows.reduce((a, b) => (b.high > a.high ? b : a));
  const when = (t) => (detail === "days" ? show("full", t) : moment(t));
  const stat = (id, value, note) => {
    $(id).textContent = degrees(value);
    if (note) $(id).append(Object.assign(document.createElement("span"), { textContent: note }));
  };
  stat("low", lowest.low, when(lowest.time));
  stat("high", highest.high, when(highest.time));
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  stat("mean", rows.reduce((sum, r) => sum + r.mean * r.count, 0) / total);

  const css = getComputedStyle(document.documentElement);
  const colour = (name) => css.getPropertyValue(name).trim();
  const font = "12px system-ui, sans-serif";
  const axis = { stroke: colour("--muted"), font, grid: { stroke: colour("--line"), width: 1 }, ticks: { show: false } };
  const gap = { readings: 20 * 60, hours: 2 * 3600, days: 1.5 * DAY }[detail];
  const edge = { width: 0, points: { show: false } };
  plot = new uPlot({
    width: $("chart").clientWidth, height: 320, legend: { show: false },
    cursor: { drag: { x: false, y: false }, points: { size: 9 } },
    scales: {
      // The full period, even where readings are missing
      x: { range: () => [range === "all" || first > from ? Math.max(from, first) : from, now] },
      y: { range: (_, low, high) => { const pad = Math.max((high - low) * 0.1, 2 - (high - low) / 2); return [low - pad, high + pad]; } },
    },
    axes: [
      { ...axis, space: 70, values: (_, ticks, __, ___, step) => ticks.map((t) => {
        if (step >= 28 * DAY) return show("month", t);
        if (step >= DAY) return show("day", t);
        return new Date(t * 1000).getHours() + new Date(t * 1000).getMinutes() ? show("time", t) : show("day", t);
      }) },
      { ...axis, size: 48, values: (_, ticks) => ticks.map((t) => `${+t.toFixed(1)}°`) },
    ],
    series: [{}, { stroke: colour("--accent"), width: 2, points: { show: rows.length < 3 } }, edge, edge],
    bands: detail === "readings" ? [] : [{ series: [2, 3], fill: colour("--band") }],
    plugins: [tooltip(detail)],
  }, columns(rows, gap), $("chart"));
}

// ---------------------------------------------------------------- page

function problem(text) {
  $("problem").textContent = text;
  $("problem").hidden = !text;
}

function render() {
  $("content").hidden = !data.days.length;
  if (!data.days.length) return problem("This sensor has no readings yet.");
  const last = data.readings.at(-1);
  if (last) {
    const minutes = Math.round((Date.now() / 1000 - last[0]) / 60);
    $("current").textContent = degrees(last[1]);
    $("age").textContent = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"} ago` : moment(last[0]);
    problem(minutes > 20 ? `No new readings since ${moment(last[0])}. Check the cron job that records them.` : "");
  } else {
    $("current").textContent = "";
    $("age").textContent = "";
    problem("There have been no readings for over a week. Check the cron job that records them.");
  }
  $("days").replaceChildren(...data.days.slice(-14).reverse().map((day) => {
    const row = document.createElement("tr");
    for (const text of [show("weekday", day.time), degrees(day.low), degrees(day.mean), degrees(day.high)]) row.insertCell().textContent = text;
    return row;
  }));
  draw();
}

async function refresh() {
  try {
    data = await load(sensor.id);
    render();
  } catch (error) {
    console.error(error);
    problem("The readings couldn't be loaded. Check your connection and reload the page.");
  }
}

function choose(id) {
  sensor = sensors.find((s) => s.id === id) || sensors[0];
  $("name").textContent = sensor.name;
  document.title = `${sensor.name} temperature`;
  $("sensor").value = sensor.id;
  $("download").href = `data/${encodeURIComponent(sensor.id)}.csv`;
  return refresh();
}

function remember() {
  history.replaceState(null, "", `?${new URLSearchParams({ sensor: sensor.id, period: range })}`);
}

async function start() {
  const wanted = new URLSearchParams(location.search);
  if (Object.hasOwn(RANGES, wanted.get("period") ?? "")) range = wanted.get("period");
  try {
    sensors = await (await get("data/sensors.json")).json();
  } catch {
    return problem("The list of sensors couldn't be loaded. Reload the page to try again.");
  }
  if (!sensors.length) return problem("There are no sensors yet.");
  $("sensor").append(...sensors.map((s) => new Option(s.name, s.id)));
  $("picker").hidden = sensors.length < 2;
  await choose(wanted.get("sensor"));

  $("sensor").addEventListener("change", (event) => { choose(event.target.value); remember(); });
  $("ranges").addEventListener("click", (event) => {
    if (!event.target.dataset.range) return;
    range = event.target.dataset.range;
    if (data?.days.length) draw();
    remember();
  });
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => data?.days.length && draw());
  new ResizeObserver(() => plot?.setSize({ width: $("chart").clientWidth, height: 320 })).observe($("chart"));
}

start();
