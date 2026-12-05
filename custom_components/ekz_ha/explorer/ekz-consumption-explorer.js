const zone = "Europe/Zurich";
const colors = ["#008b86", "#785ac8", "#db681f", "#527494"];
const dateInZurich = new Intl.DateTimeFormat("sv-SE", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
});
const instantLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  timeZoneName: "shortOffset",
});
const number = value => value == null ? "—" : value.toLocaleString(undefined, {
  maximumFractionDigits: 3,
});
const localLabel = utc => instantLabel.format(utc * 1000);
const CHART_MODES = {
  overlay: "Power overlay",
  energy: "15-minute energy",
  tariffs: "HT and NT energy",
  hourly: "Hourly energy",
  difference: "Hourly difference",
  switching: "15-minute load changes",
  night: "Night load (00:00–06:00)",
};

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function table(headers, rows) {
  const container = element("div", null, { class: "scroll" });
  const result = element("table");
  const head = result.createTHead().insertRow();
  for (const header of headers) head.append(element("th", header, { scope: "col" }));
  const body = result.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((value, index) => {
      if (index === 0) tr.append(element("th", value, { scope: "row" }));
      else tr.insertCell().textContent = value;
    });
  }
  container.append(result);
  return container;
}

function chart(title, unit, labels, series, step = false) {
  const section = element("section");
  section.append(element("h3", title));
  const all = series.flatMap(item => item.values.filter(value => value != null));
  if (!all.length) {
    section.append(element("p", "No readings for the selected dates."));
    return section;
  }
  const legend = element("div", null, { class: "legend" });
  series.forEach(({ name }, index) => {
    const item = element("span", name);
    item.style.borderColor = colors[index];
    legend.append(item);
  });
  const canvas = element("canvas", null, {
    role: "img", "aria-label": title + " (" + unit + ")", tabindex: "0",
  });
  const detail = element("p", "Move across the chart or use the arrow keys to inspect readings.", {
    class: "chart-detail",
  });
  let cursor = 0;
  let geometry;
  const draw = (highlight = false) => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    const left = 56, top = 16, right = width - 16, bottom = height - 30;
    const min = Math.min(0, ...all), max = Math.max(0, ...all);
    const increment = (right - left) / Math.max(1, labels.length - (step ? 0 : 1));
    const x = index => left + increment * index;
    const y = value => bottom - (bottom - top) * (value - min) / (max - min || 1);
    geometry = { left, increment };
    const style = getComputedStyle(canvas);
    ctx.font = "11px system-ui";
    ctx.fillStyle = style.color;
    ctx.strokeStyle = style.getPropertyValue("--divider-color").trim() || "#8b929855";
    for (let i = 0; i <= 4; i++) {
      const value = min + (max - min) * i / 4;
      const level = top + (bottom - top) * (4 - i) / 4;
      ctx.fillText(number(value), 3, level + 4, left - 8);
      ctx.beginPath();
      ctx.moveTo(left, level);
      ctx.lineTo(right, level);
      ctx.stroke();
    }
    ctx.fillText(unit, 3, height - 6);
    ctx.fillText(labels[0], left, height - 6, Math.max(20, (right - left) / 2 - 5));
    ctx.textAlign = "right";
    ctx.fillText(labels.at(-1), right, height - 6, Math.max(20, (right - left) / 2 - 5));
    series.forEach(({ values }, index) => {
      ctx.strokeStyle = ctx.fillStyle = colors[index];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let previous = null;
      values.forEach((value, i) => {
        if (value != null) {
          const pos = y(value);
          if (previous == null) {
            ctx.fillRect(x(i) - 1, pos - 1, 2, 2);
            ctx.moveTo(x(i), pos);
          } else {
            ctx.lineTo(x(i), pos);
          }
          if (step) ctx.lineTo(x(i + 1), pos);
        }
        previous = value;
      });
      ctx.stroke();
    });
    if (highlight) {
      ctx.strokeStyle = style.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x(cursor), top);
      ctx.lineTo(x(cursor), bottom);
      ctx.stroke();
    }
  };
  const inspect = index => {
    cursor = Math.max(0, Math.min(labels.length - 1, index));
    detail.textContent = [labels[cursor], ...series.map(
      item => item.name + " " + number(item.values[cursor]) + " " + unit,
    )].join(" · ");
    draw(true);
  };
  canvas.addEventListener("pointermove", event => {
    if (geometry) inspect(Math.round((event.offsetX - geometry.left) / geometry.increment));
  });
  canvas.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      inspect(cursor + (event.key === "ArrowRight" ? 1 : -1));
    }
  });
  const observer = new ResizeObserver(() => draw());
  section.stopChart = () => observer.disconnect();
  observer.observe(canvas);
  section.append(legend, canvas, detail);
  return section;
}

function profileChart(view, mode) {
  const q = view.quarters, hours = view.hours;
  const hourly = new Map(hours.map(hour => [hour.utc, hour]));
  const series = (name, values) => ({ name, values });
  const field = (rows, key) => rows.map(row => row[key]);
  const power = q.map(({ kwh }) => kwh == null ? null : kwh * 4);
  const quarterLabels = q.map(({ utc }) => localLabel(utc));
  const hourLabels = hours.map(({ utc }) => localLabel(utc));
  switch (mode) {
    case "energy":
      return chart(CHART_MODES[mode], "kWh", quarterLabels, [series("EKZ", field(q, "kwh"))], true);
    case "tariffs":
      return chart(CHART_MODES[mode], "kWh", quarterLabels, [
        series("HT", field(q, "ht")), series("NT", field(q, "nt")),
      ], true);
    case "hourly":
      return chart(CHART_MODES[mode], "kWh", hourLabels, [
        series("Calculated", field(hours, "calculated")), series("HA Recorder", field(hours, "recorded")),
      ], true);
    case "difference":
      return chart(CHART_MODES[mode], "kWh", hourLabels,
        [series("HA Recorder − calculated", field(hours, "difference"))], true);
    case "night":
      return chart(CHART_MODES[mode], "kW", quarterLabels, [series("EKZ 15 min",
        power.map((value, i) => q[i].local.slice(11, 16) < "06:00" ? value : null),
      )], true);
    case "switching":
      return chart(CHART_MODES[mode], "kW", quarterLabels, [series("Change from previous interval",
        power.map((value, i) => value == null || power[i - 1] == null ? null : value - power[i - 1]),
      )], true);
    default:
      return chart("15-minute power and hourly averages", "kW", quarterLabels, [
        series("EKZ 15 min", power),
        ...[["Calculated hourly", "calculated"], ["HA Recorder hourly", "recorded"]].map(
          ([name, key]) => series(name, q.map(({ utc }) => hourly.get(utc - utc % 3600)?.[key] ?? null)),
        ),
      ], true);
  }
}

function clockSlots(view) {
  const seen = new Set();
  return new Map(view.quarters.map(q => {
    const time = q.local.slice(11, 16);
    const repeated = seen.has(time);
    seen.add(time);
    return [repeated ? time + " (second)" : time, q.kwh == null ? null : q.kwh * 4];
  }));
}

function comparisonChart(first, second) {
  const a = clockSlots(first), b = clockSlots(second);
  const labels = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => {
    const clockOrder = label => {
      const minute = Number(label.slice(0, 2)) * 60 + Number(label.slice(3, 5));
      return (minute >= 180 || label.endsWith("(second)") ? minute + 60 : minute);
    };
    return clockOrder(x) - clockOrder(y);
  });
  return chart("Historical day comparison", "kW", labels, [
    { name: first.days[0].day, values: labels.map(label => a.get(label) ?? null) },
    { name: second.days[0].day, values: labels.map(label => b.get(label) ?? null) },
  ], true);
}

function heatmap(view) {
  const section = element("section");
  section.append(element("h3", "Consumption heatmap"));
  const max = Math.max(0, ...view.quarters.map(q => q.kwh ?? 0));
  section.append(element("p", "Quarter-hours follow elapsed time from Zürich midnight. Hover a cell for its local time and offset."));
  const grid = element("div", null, { class: "scroll" });
  let index = 0;
  for (const day of view.days) {
    const row = element("div", null, { class: "heat-row" });
    row.append(element("span", day.day, { class: "heat-date" }));
    for (const q of view.quarters.slice(index, index + day.slots)) {
      const cell = element("span", null, {
        class: "heat-cell", title: localLabel(q.utc) + " · " + number(q.kwh) + " kWh",
      });
      if (q.kwh != null) {
        cell.style.background = "rgba(0,139,134," + (0.15 + 0.85 * Math.max(0, q.kwh / (max || 1))) + ")";
      }
      row.append(cell);
    }
    index += day.slots;
    grid.append(row);
  }
  section.append(grid, element("p", "Grey = missing · Teal = 0 to " + number(max) + " kWh"));
  return section;
}

class EkzConsumptionExplorer extends HTMLElement {
  setConfig(config) {
    this.config = config;
    if (!this.shadowRoot) this.build();
    this.initialize();
  }

  set hass(hass) {
    this._hass = hass;
    this.initialize();
  }

  connectedCallback() {
    if (this.view) this.render();
    this.initialize();
  }

  disconnectedCallback() {
    this.cleanupCharts();
  }

  getCardSize() { return 12; }

  build() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        ha-card {padding:clamp(14px,3vw,28px)}
        h2,h3 {margin:0 0 12px}
        p {line-height:1.5;margin:8px 0;color:var(--secondary-text-color)}
        form,.legend {display:flex;align-items:end;gap:12px;flex-wrap:wrap}
        label {display:grid;gap:5px;color:var(--secondary-text-color)}
        input,select,button {font:inherit;color:var(--primary-text-color);background:var(--card-background-color);
          border:1px solid var(--divider-color);border-radius:6px;padding:8px;min-height:36px;box-sizing:border-box}
        button {cursor:pointer;color:var(--text-primary-color,#fff);background:var(--primary-color)}
        section {margin-top:24px;border-top:1px solid var(--divider-color);padding-top:18px}
        .legend span {border-left:4px solid;padding-left:6px}
        canvas {display:block;width:100%;height:235px;touch-action:pan-y}
        .chart-detail {min-height:2.7em;font-variant-numeric:tabular-nums}
        .scroll {overflow:auto}
        table {width:100%;border-collapse:collapse;text-align:right;font-variant-numeric:tabular-nums}
        th,td {padding:8px;border-bottom:1px solid var(--divider-color);white-space:nowrap}
        th:first-child {text-align:left}
        th[scope=row] {font-weight:normal}
        .heat-row {display:flex;gap:2px;align-items:center;min-width:max-content;margin:3px 0}
        .heat-date {width:90px;font-size:12px}
        .heat-cell {width:7px;height:15px;background:var(--divider-color,#7774)}
      </style>
      <ha-card>
        <h2>EKZ Consumption Explorer</h2>
        <form>
          <label>Installation<select id="installation" required></select></label>
          <label>From<input id="start" type="date" required></label>
          <label>Through<input id="end" type="date" required></label>
          <label>Compare first day with<input id="compare" type="date"></label>
          <button type="submit">Load</button>
        </form>
        <p id="status" role="status"></p>
        <label>Profile display<select id="mode"></select></label>
        <div id="results"></div>
      </ha-card>`;
    this.field = id => root.getElementById(id);
    const now = Date.now();
    this.field("start").value = dateInZurich.format(now - 7 * 86400000);
    this.field("end").value = dateInZurich.format(now - 2 * 86400000);
    for (const [mode, name] of Object.entries(CHART_MODES)) {
      this.field("mode").append(element("option", name, { value: mode }));
    }
    this.field("mode").addEventListener("change", () => this.render());
    root.querySelector("form").addEventListener("submit", event => {
      event.preventDefault();
      this.load();
    });
  }

  async initialize() {
    if (!this._hass || !this.field || !this.config || this.initialized) return;
    this.initialized = true;
    try {
      const installs = await this._hass.callWS({ type: "ekz_ha/archive/installations" });
      for (const id of installs) this.field("installation").append(element("option", id, { value: id }));
      if (installs.includes(String(this.config.installation))) {
        this.field("installation").value = String(this.config.installation);
      }
      if (installs.length) await this.load();
      else this.field("status").textContent = "No active EKZ installations.";
    } catch (error) {
      this.field("status").textContent = error.message || "Could not open the EKZ archive.";
    }
  }

  async load() {
    const request = this.request = (this.request || 0) + 1;
    const installation = this.field("installation").value;
    const start = this.field("start").value, end = this.field("end").value;
    const compare = this.field("compare").value;
    const query = (from, through) => this._hass.callWS({
      type: "ekz_ha/archive/query", installation, start: from, end: through,
    });
    this.field("status").textContent = "Loading archive…";
    this.view = null;
    this.cleanupCharts();
    this.field("results").replaceChildren();
    try {
      const [view, first, second] = await Promise.all([
        query(start, end), compare ? query(start, start) : null, compare ? query(compare, compare) : null,
      ]);
      if (request !== this.request) return;
      this.view = view;
      this.comparison = first && second ? [first, second] : null;
      this.field("status").textContent = "Europe/Zurich · EKZ timestamps treated as provisional interval starts."
        + (view.recorder_available ? "" : " HA Recorder is unavailable.");
      this.render();
    } catch (error) {
      if (request !== this.request) return;
      this.field("status").textContent = error.message || "The archive query failed.";
    }
  }

  cleanupCharts() {
    this.field?.("results").querySelectorAll("section").forEach(section => section.stopChart?.());
  }

  render() {
    if (!this.view || !this.isConnected) return;
    this.cleanupCharts();
    const view = this.view;
    const summaries = element("section");
    const dailyChart = chart("Daily energy by source", "kWh", view.days.map(day => day.day),
      [["15-minute sum", "profile"], ["EKZ EDM", "edm"], ["EKZ Meter", "meter"],
       ["HA Recorder", "recorded"]].map(([name, key]) => ({
        name, values: view.days.map(day => day[key]),
      })),
    );
    summaries.append(element("h3", "Daily totals, peaks and night load"));
    summaries.append(table(
      ["Date", "15 min Σ kWh", "EDM kWh", "Meter kWh", "HA kWh", "Slots", "Peak kW", "Peak time", "Night kW"],
      view.days.map(day => [
        day.day, number(day.profile), number(day.edm), number(day.meter),
        number(day.recorded) + (day.recorded_daily_fallback && day.recorded != null ? " †" : ""),
        day.observed_slots + "/" + day.slots, number(day.peak_kw),
        day.peak_local ? day.peak_local.slice(11, 16) + " " + day.peak_local.slice(-6) : "—",
        number(day.night_kw),
      ]),
    ), element("p", "† HA daily fallback · Peak uses available quarters · Night average covers 00:00–06:00."));
    const results = this.field("results");
    results.replaceChildren(profileChart(view, this.field("mode").value), dailyChart, summaries, heatmap(view));
    if (this.comparison) results.append(comparisonChart(...this.comparison));
  }
}
if (!customElements.get("ekz-consumption-explorer")) {
  customElements.define("ekz-consumption-explorer", EkzConsumptionExplorer);
}
