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

/* EKZ Daily Comparison v1 — no external dependencies or EKZ API calls. */
(() => {
  "use strict";
  if (customElements.get("ekz-daily-comparison")) return;
  const DAY = 86400000;
  const periods = [
    ["7d", "7 days", 7, 0], ["14d", "14 days", 14, 0],
    ["1m", "1 month", 0, 1], ["3m", "3 months", 0, 3],
    ["12m", "12 months", 0, 12], ["3y", "3 years", 0, 36],
    ["15y", "15 years", 0, 180],
  ];
  const colors = {meter:"#3785d3", profile:"#009c89", gap:"#e07a35"};
  const dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone:"Europe/Zurich", year:"numeric", month:"2-digit", day:"2-digit"
  });
  const iso = ms => new Date(ms).toISOString().slice(0,10);
  const ms = day => Date.parse(day+"T00:00:00Z");
  const add = (day, n) => iso(ms(day)+n*DAY);
  function today() {
    const p = Object.fromEntries(dateFmt.formatToParts(new Date()).map(x=>[x.type,x.value]));
    return p.year+"-"+p.month+"-"+p.day;
  }
  function startFor(endExclusive, period) {
    if (period[2]) return add(endExclusive,-period[2]);
    const d = new Date(ms(endExclusive)), n = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()-period[3]);
    const last = new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    d.setUTCDate(Math.min(n,last));
    return iso(d.getTime());
  }
  const num = (x, digits=2) => x == null ? "—" : x.toLocaleString("de-CH",{maximumFractionDigits:digits});
  const pct = (n,d) => d ? num(100*n/d,1)+"%" : "—";
  function el(tag, text, attrs={}) {
    const e=document.createElement(tag);
    if(text!=null) e.textContent=text;
    for(const [k,v] of Object.entries(attrs)) e.setAttribute(k,v);
    return e;
  }
  function stats(rows) {
    const paired=rows.filter(r=>r.meter!=null&&r.profile!=null);
    const sum=(rs,key)=>rs.reduce((s,r)=>s+r[key],0);
    const first=rows.find(r=>r.gap!=null&&Math.abs(r.gap)>Math.max(2,Math.abs(r.meter)*0.02));
    return {
      meterDays:rows.filter(r=>r.meter!=null).length,
      profileDays:rows.filter(r=>r.profile!=null).length,
      paired:paired.length, slots:sum(rows,"slots"), observed:sum(rows,"observed_slots"),
      meter:paired.length?sum(paired,"meter"):null,
      profile:paired.length?sum(paired,"profile"):null,
      gap:paired.length?sum(paired,"gap"):null, first:first?.day
    };
  }
  class DailyChart {
    constructor(period, rows, endExclusive) {
      this.period=period; this.rows=rows;
      this.first=startFor(endExclusive,period); this.last=add(endExclusive,-1);
      this.section=el("section");
      const h=el("h3",period[1]); this.section.append(h);
      this.summary=el("div",null,{class:"metrics"});
      this.section.append(this.summary);
      const form=el("div",null,{class:"controls"});
      const fromLabel=el("label","From"), toLabel=el("label","Through");
      this.from=el("input",null,{type:"date",min:this.first,max:this.last,value:this.first});
      this.to=el("input",null,{type:"date",min:this.first,max:this.last,value:this.last});
      this.from.value=this.first; this.to.value=this.last;
      fromLabel.append(this.from); toLabel.append(this.to);
      const reset=el("button","Reset zoom",{type:"button"});
      form.append(fromLabel,toLabel,reset,el("small","Drag across chart to zoom, or select dates."));
      this.section.append(form);
      this.canvas=el("canvas",null,{tabindex:"0",role:"img","aria-label":period[1]+" daily energy and coverage; arrow keys inspect dates"});
      this.detail=el("div","Select a date on the chart to inspect readings.",{class:"detail",role:"status"});
      this.section.append(this.canvas,this.detail);
      this.from.addEventListener("change",()=>this.range());
      this.to.addEventListener("change",()=>this.range());
      reset.addEventListener("click",()=>{this.from.value=this.first;this.to.value=this.last;this.range();});
      this.canvas.addEventListener("pointerdown",e=>{
        if(e.pointerType==="touch"||e.button!==0) return;
        this.drag=this.index(e); this.canvas.setPointerCapture(e.pointerId);
      });
      this.canvas.addEventListener("pointermove",e=>{this.selected=this.index(e);this.draw();});
      this.canvas.addEventListener("pointerup",e=>{
        const i=this.index(e);
        if(this.drag!=null&&Math.abs(i-this.drag)>=2){
          this.from.value=this.visible[Math.min(i,this.drag)].day;
          this.to.value=this.visible[Math.max(i,this.drag)].day;
          this.drag=null;this.range();
        } else {this.drag=null;this.selected=i;this.draw();}
      });
      this.canvas.addEventListener("pointercancel",()=>{this.drag=null;this.draw();});
      this.canvas.addEventListener("pointerleave",()=>{if(this.drag==null){this.selected=null;this.draw();}});
      this.canvas.addEventListener("keydown",e=>{
        if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
        e.preventDefault();
        const last=this.visible.length-1;
        this.selected=e.key==="Home"?0:e.key==="End"?last:
          Math.max(0,Math.min(last,(this.selected??0)+(e.key==="ArrowRight"?1:-1)));
        this.draw();
      });
      this.observer=new ResizeObserver(()=>this.draw());
      this.observer.observe(this.canvas);
      this.range();
    }
    stop(){this.observer.disconnect();}
    range(){
      if(!this.from.value||!this.to.value||this.from.value>this.to.value||
        this.from.value<this.first||this.to.value>this.last){
        this.detail.textContent="Choose a valid date range within this chart.";return;
      }
      this.visible=this.rows.filter(r=>r.day>=this.from.value&&r.day<=this.to.value);
      this.selected=null;this.drag=null;
      const s=stats(this.visible), n=this.visible.length;
      this.summary.replaceChildren(
        ...[
          ["Meter / paired days",num(s.meter)+" kWh"],
          ["15-min profile / paired days",num(s.profile)+" kWh"],
          ["Gap / paired days",num(s.gap)+" kWh"],
          ["Comparable days",s.paired+"/"+n+" · "+pct(s.paired,n)],
          ["Meter days",s.meterDays+"/"+n],
          ["Complete profile days",s.profileDays+"/"+n],
          ["15-min slot coverage",s.observed+"/"+s.slots+" · "+pct(s.observed,s.slots)],
          ["First material gap*",s.first||"—"]
        ].map(([label,val])=>{const x=el("div");x.append(el("small",label),el("strong",val));return x;})
      );
      this.detail.textContent="Select a date on the chart to inspect readings.";
      this.draw();
    }
    index(e){
      const b=this.canvas.getBoundingClientRect();
      return Math.max(0,Math.min(this.visible.length-1,Math.round((e.clientX-b.left-60)/Math.max(1,b.width-78)*(this.visible.length-1))));
    }
    draw(){
      const rows=this.visible;
      if(!rows?.length)return;
      const c=this.canvas, w=c.clientWidth,h=c.clientHeight;
      if(w<100||h<100)return;
      const dpr=Math.min(window.devicePixelRatio||1,2);
      if(c.width!==Math.round(w*dpr)||c.height!==Math.round(h*dpr)){
        c.width=Math.round(w*dpr);c.height=Math.round(h*dpr);
      }
      const ctx=c.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      const style=getComputedStyle(this.section);
      const fg=style.getPropertyValue("--primary-text-color").trim()||"#333";
      const grid=style.getPropertyValue("--divider-color").trim()||"#8884";
      const left=60,right=w-18,top=12,bottom=h-58, n=rows.length;
      const x=i=>n===1?(left+right)/2:left+i/(n-1)*(right-left);
      let lo=0,hi=0,found=false;
      for(const r of rows)for(const key of Object.keys(colors))if(r[key]!=null){
        lo=Math.min(lo,r[key]);hi=Math.max(hi,r[key]);found=true;
      }
      if(hi===lo)hi=lo+1;
      const raw=(hi-lo)/4, magnitude=10**Math.floor(Math.log10(raw));
      const step=([1,2,5,10].find(q=>q*magnitude>=raw)||10)*magnitude;
      lo=Math.floor(lo/step)*step;hi=Math.ceil(hi/step)*step;
      const y=v=>bottom-(v-lo)/(hi-lo)*(bottom-top);
      ctx.font="12px system-ui";ctx.textBaseline="middle";
      for(let v=lo;v<=hi+step/100;v+=step){
        ctx.strokeStyle=grid;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(left,y(v));ctx.lineTo(right,y(v));ctx.stroke();
        ctx.fillStyle=fg;ctx.textAlign="right";ctx.fillText(num(v,1),left-8,y(v));
      }
      ctx.save();ctx.translate(13,(top+bottom)/2);ctx.rotate(-Math.PI/2);
      ctx.textAlign="center";ctx.fillText("kWh / day",0,0);ctx.restore();
      for(const [key,color] of Object.entries(colors)){
        ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=key==="gap"?1.3:1.7;
        ctx.setLineDash(key==="gap"?[4,3]:[]);ctx.beginPath();let active=false;
        rows.forEach((r,i)=>{
          if(r[key]==null){active=false;return;}
          if(active)ctx.lineTo(x(i),y(r[key]));else ctx.moveTo(x(i),y(r[key]));
          active=true;
        });ctx.stroke();ctx.setLineDash([]);
        // Mark isolated data and every point in zoomed views.
        rows.forEach((r,i)=>{if(r[key]!=null&&(n<=100||(rows[i-1]?.[key]==null&&rows[i+1]?.[key]==null))){
          ctx.beginPath();ctx.arc(x(i),y(r[key]),n<=100?2.3:1.5,0,Math.PI*2);ctx.fill();
        }});
      }
      // Daily slot coverage band; grey no observations, amber partial, green complete.
      const band=bottom+12;
      ctx.fillStyle=fg;ctx.textAlign="right";ctx.fillText("Slots",left-8,band+4);
      // A pixel may cover several days at long ranges; show the worst coverage in that pixel.
      const pixels=Math.max(1,Math.floor(right-left));
      for(let p=0;p<pixels;p++){
        const a=Math.floor(p*n/pixels), b=Math.max(a+1,Math.ceil((p+1)*n/pixels));
        let min=1;
        for(let j=a;j<Math.min(n,b);j++) min=Math.min(min,rows[j].observed_slots/rows[j].slots);
        ctx.fillStyle=min===1?"#009c89":min===0?"#9a9a9a":"#e3a536";
        ctx.fillRect(left+p,band,1,8);
      }
      const tickCount=Math.min(n,Math.max(2,Math.floor((right-left)/104)));
      ctx.fillStyle=fg;
      for(let j=0;j<tickCount;j++){
        const i=tickCount===1?0:Math.round(j*(n-1)/(tickCount-1));
        ctx.textAlign=j===0?"left":j===tickCount-1?"right":"center";
        ctx.fillText(rows[i].day,x(i),h-12);
      }
      if(!found){ctx.textAlign="center";ctx.fillText("No comparable energy readings in this range",(left+right)/2,(top+bottom)/2);}
      if(this.selected!=null&&rows[this.selected]){
        const r=rows[this.selected], xx=x(this.selected);
        if(this.drag!=null){ctx.fillStyle="#3785d333";ctx.fillRect(Math.min(xx,x(this.drag)),top,Math.abs(xx-x(this.drag)),bottom-top);}
        ctx.strokeStyle=fg;ctx.lineWidth=1;ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);ctx.stroke();ctx.setLineDash([]);
        this.detail.textContent=r.day+" · Meter "+num(r.meter,3)+" kWh · Profile "+num(r.profile,3)+" kWh · Gap "+num(r.gap,3)+" kWh · Slots "+r.observed_slots+"/"+r.slots;
      }
    }
  }
  class EkzDailyComparison extends HTMLElement {
    setConfig(config){this.config=config;if(!this.shadowRoot)this.build();if(this.isConnected)this.load();}
    set hass(hass){this._hass=hass;if(this.isConnected&&!this.started&&this.config)this.load();}
    connectedCallback(){if(this.config&&this._hass&&!this.started)this.load();this.timer=setInterval(()=>this.load(true),15*60*1000);}
    disconnectedCallback(){clearInterval(this.timer);this.started=false;this.request=(this.request||0)+1;this.loading=false;this.charts?.forEach(c=>c.stop());this.charts=[];}
    getCardSize(){return 20;}
    build(){
      const root=this.attachShadow({mode:"open"});
      root.innerHTML=`
        <style>
        ha-card{padding:clamp(12px,2vw,28px);color:var(--primary-text-color)}
        h2{margin:0 0 8px} h3{margin:0 0 14px;font-size:19px}
        p,small{color:var(--secondary-text-color);line-height:1.5}
        .top,.controls,.legend{display:flex;gap:12px;flex-wrap:wrap;align-items:center}
        .top{justify-content:space-between}
        .legend span{border-left:4px solid;padding-left:6px}
        section{border-top:1px solid var(--divider-color);margin-top:24px;padding-top:20px}
        .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:9px;margin-bottom:16px}
        .metrics div{border:1px solid var(--divider-color);padding:10px;border-radius:8px;display:grid;gap:4px}
        strong{font-size:16px;font-variant-numeric:tabular-nums}
        input,button{font:inherit;background:var(--card-background-color);color:var(--primary-text-color);padding:8px;border:1px solid var(--divider-color);border-radius:6px;min-height:36px;box-sizing:border-box}
        button{cursor:pointer}label{display:grid;gap:4px;font-size:12px;color:var(--secondary-text-color)}
        canvas{display:block;width:100%;height:275px;touch-action:pan-y;margin-top:8px;outline-offset:2px}
        .detail{font-variant-numeric:tabular-nums;min-height:38px;color:var(--secondary-text-color);padding:6px 0}
        </style>
        <ha-card>
          <div class="top"><h2>Daily Consumption Comparison</h2><button id="refresh" type="button">Refresh archive</button></div>
          <p>Independent EKZ daily meter vs complete sum of original 15-minute values. Europe/Zurich · kWh/day · no estimates or Recorder fallback.</p>
          <div class="legend"><span style="border-color:#3785d3">Daily meter</span><span style="border-color:#009c89">15-min sum</span><span style="border-color:#e07a35">Gap (meter − profile)</span></div>
          <p id="status" role="status">Waiting for Home Assistant…</p>
          <div id="charts"></div>
          <p>* Material gap: absolute difference greater than both 2 kWh and 2% of meter. Coverage is valid merged quarter-hour slots / expected slots (92, 96 or 100 per local day). All energy totals use paired, comparable days only. Grey coverage = no usable slots; amber = partial; green = complete. Blank energy values are missing, not zero. Long plots retain daily data; zoom to inspect individual days.</p>
        </ha-card>`;
      this.field=id=>root.getElementById(id);
      this.field("refresh").addEventListener("click",()=>this.load());
    }
    async load(background=false){
      if(!this._hass||!this.config||!this.isConnected||this.loading)return;
      this.started=true;this.loading=true;
      const request=this.request=(this.request||0)+1, endExclusive=today();
      let installation=String(this.config.installation||"");
      const start=startFor(endExclusive,periods[6]),end=add(endExclusive,-1);
      if(!background)this.field("status").textContent="Loading archive…";
      this.field("refresh").disabled=true;
      try {
        if(!installation){
          const available=await this._hass.callWS({type:"ekz_ha/archive/installations"});
          if(!Array.isArray(available)||!available.length)throw Error("No active EKZ installations");
          if(available.length!==1)throw Error("Multiple EKZ installations: specify installation in the card configuration");
          installation=String(available[0]);
        }
        if(request!==this.request||!this.isConnected)return;
        const result=await this._hass.callWS({type:"ekz_ha/archive/daily_comparison",installation,start,end});
        if(request!==this.request||!this.isConnected)return;
        if(result.version!==1||!Array.isArray(result.days)||result.days.length!==Math.round((ms(end)-ms(start))/DAY)+1||
           result.days.some((r,i)=>r.day!==add(start,i)))throw Error("Unexpected archive response");
        const zooms=new Map((this.charts||[]).map(c=>[c.period[0],
          c.from.value===c.first&&c.to.value===c.last?null:[c.from.value,c.to.value]]));
        this.charts?.forEach(c=>c.stop());
        this.charts=periods.map(p=>new DailyChart(p,result.days,endExclusive));
        this.field("charts").replaceChildren(...this.charts.map(c=>c.section));
        for(const c of this.charts){
          const z=zooms.get(c.period[0]);
          if(z&&z[0]>=c.first&&z[1]<=c.last){c.from.value=z[0];c.to.value=z[1];c.range();}
        }
        const observed=result.days.filter(r=>r.meter!=null||r.observed_slots>0);
        this.field("status").textContent="Installation "+installation+" · Archive data: "+(observed.length?observed[0].day+" – "+observed[observed.length-1].day:"none in requested range")+" · Refreshed "+new Date().toLocaleString();
      } catch(error){
        if(request===this.request)this.field("status").textContent="Archive query failed: "+(error.message||error.code||"unknown error")+". "+(this.charts?.length?"Showing previous data.":"Check installation and backend activation.");
      } finally {
        if(request===this.request){this.loading=false;this.field("refresh").disabled=false;}
      }
    }
  }
  customElements.define("ekz-daily-comparison",EkzDailyComparison);
})();
