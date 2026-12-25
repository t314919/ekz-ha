/* Dependency-free tests of the actual UI date/summary helper functions. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const bundle=fs.readFileSync(path.join(__dirname,"../custom_components/ekz_ha/explorer/ekz-consumption-explorer.js"),"utf8");
const source=bundle.slice(bundle.indexOf("/* EKZ Daily Comparison v1"));
const marker='  customElements.define("ekz-daily-comparison",EkzDailyComparison);';
assert.ok(source.includes(marker));
const ctx={customElements:{get:()=>undefined},HTMLElement:class{},console};
vm.runInNewContext(source.replace(marker,"  globalThis.helpers={periods,startFor,add,stats};"),ctx);
const {periods,startFor,add,stats}=ctx.helpers;
assert.equal(startFor("2026-12-25",periods[0]),"2026-12-18");
assert.equal(startFor("2026-12-25",periods[1]),"2026-12-11");
assert.equal(startFor("2026-03-31",periods[2]),"2026-02-28");
assert.equal(startFor("2024-03-31",periods[2]),"2024-02-29");
assert.equal(startFor("2026-12-25",periods[6]),"2011-12-25");
assert.equal(add("2026-10-25",1),"2026-10-26");
const s=stats([
 {day:"2026-12-01",meter:60,profile:12,gap:48,slots:96,observed_slots:96},
 {day:"2026-12-02",meter:40,profile:null,gap:null,slots:96,observed_slots:95},
 {day:"2026-12-03",meter:null,profile:null,gap:null,slots:96,observed_slots:0},
 {day:"2026-12-04",meter:0,profile:0,gap:0,slots:96,observed_slots:96}
]);
assert.equal(s.paired,2);
assert.equal(s.meterDays,3);assert.equal(s.profileDays,2);
assert.equal(s.meter,60);assert.equal(s.profile,12);assert.equal(s.gap,48);
assert.equal(s.slots,384);assert.equal(s.observed,287);
assert.equal(s.first,"2026-12-01");
assert.equal(stats([]).gap,null);
console.log("Frontend calendar, gap, paired totals, coverage: PASS");
