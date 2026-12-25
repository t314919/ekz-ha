/* Optional local UI smoke test: npm install playwright; provide CHROMIUM_PATH. */
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium}=require("playwright");
(async()=>{
  const browser=await chromium.launch({
    ...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),
    args:["--no-sandbox"]
  });
  try {
    const page=await browser.newPage({viewport:{width:1200,height:900}});
    const errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    await page.setContent('<style>body{font:14px system-ui;margin:0;--primary-text-color:#222;--secondary-text-color:#555;--divider-color:#ddd;--card-background-color:white} ha-card{display:block}</style>');
    await page.addScriptTag({path:path.join(__dirname,"../custom_components/ekz_ha/explorer/ekz-consumption-explorer.js")});
    await page.evaluate(()=>{
      window.calls=[];
      const card=document.createElement("ekz-daily-comparison");
      card.setConfig({installation:"42"});
      card.hass={callWS:async msg=>{
        window.calls.push(msg);
        const rows=[];
        const start=Date.parse(msg.start+"T00:00:00Z"), end=Date.parse(msg.end+"T00:00:00Z");
        for(let t=start;t<=end;t+=86400000){
          const day=new Date(t).toISOString().slice(0,10);
          const ago=(end-t)/86400000;
          rows.push({day,meter:ago<20?60:null,profile:ago<20&&ago!==3?12:null,
            gap:ago<20&&ago!==3?48:null,slots:96,observed_slots:ago<20?(ago===3?95:96):0});
        }
        return {version:1,days:rows};
      }};
      document.body.append(card);
    });
    const card=page.locator("ekz-daily-comparison");
    await card.locator("section").last().waitFor();
    assert.equal(await card.locator("section").count(),7);
    assert.deepEqual(await card.locator("h3").allTextContents(),
      ["7 days","14 days","1 month","3 months","12 months","3 years","15 years"]);
    assert.equal(await page.evaluate(()=>window.calls.length),1);
    assert.equal(await page.evaluate(()=>window.calls[0].type),"ekz_ha/archive/daily_comparison");
    const first=card.locator("section").first();
    assert.match(await first.locator(".metrics").innerText(),/6\/7/);
    const to=await first.locator("input").nth(1).inputValue();
    await first.locator("input").first().fill(to);
    assert.match(await first.locator(".metrics").innerText(),/1\/1/);
    await first.getByRole("button",{name:"Reset zoom"}).click();
    assert.match(await first.locator(".metrics").innerText(),/6\/7/);
    await first.locator("canvas").focus();
    await page.keyboard.press("End");
    assert.match(await first.locator(".detail").innerText(),/Meter 60 kWh.*Profile 12 kWh.*Gap 48 kWh/);
    await card.getByRole("button",{name:"Refresh archive"}).click();
    await page.waitForFunction(()=>window.calls.length===2);
    await page.waitForTimeout(200);
    assert.deepEqual(errors,[]);
    if(process.env.SCREENSHOT) await page.screenshot({path:process.env.SCREENSHOT});
    console.log("Frontend 7 charts, single daily request, date zoom/reset, tooltip, refresh: PASS");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
