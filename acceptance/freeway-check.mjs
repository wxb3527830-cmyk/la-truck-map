import { freewayTable, assertFreewayTable, freewayTableText, saveFreewayTable, assertSafetyTable, safetyCounterexample, saveSafetyTable } from './freeway.mjs';
import { GPS, readJSON, ensure, choose, screenshot, censusScript, haversine } from './common.mjs';

export async function checkFreeway(session, options, report) {
  const table=await freewayTable();
  report.freewayTable=table;
  await saveFreewayTable(table);
  assertSafetyTable(table);
  const counterexample=await safetyCounterexample();
  report.safetyTable=table.map(r=>({lane:r.lane,...r.safety}));
  report.safetyCounterexample=counterexample;
  await saveSafetyTable(table,counterexample);
  const text=freewayTableText(table);
  console.log(`  高速样本：${text}`);
  report.freewayAverage=table.reduce((sum,r)=>sum+(r.recommended?.highway || 0),0)/table.length;
  report.freewayBaselineAverage=table.reduce((sum,r)=>sum+r.baseline.highway,0)/table.length;
  report.freewayAverageGain=report.freewayAverage-report.freewayBaselineAverage;
  // Keep browser coverage and the table available even if an aggregate assertion fails.
  const cases=(await readJSON('acceptance/geocode-cases.json')).cases;
  const setup=async(lane,extras=true,live=false,slow=false)=>{
    const fixture=await readJSON(`acceptance/fixtures/routes/${lane}.json`);
    const start=cases.find(c=>c.id===fixture.originCase),end=cases.find(c=>c.id===fixture.destinationCase);
    const geocode=await readJSON(`acceptance/fixtures/geocode/${end.id}.json`);
    let releaseSlow;
    const slowGate=new Promise(resolve=>{releaseSlow=resolve;});
    const response=structuredClone(fixture.response);
    if(!extras) for(const f of response.features) delete f.properties.extras;
    const s=await session({height:664,realSnapshot:true,realORS:live,realConfig:live,orsTimeout:90000,
      gps:{...GPS,latitude:start.lat,longitude:start.lon},
      provider:async(r,p)=>{
        const value=geocode[p.provider]?.[p.key];
        ensure(value!==undefined,'高速验收缺少地址录制数据');
        return r.fulfill(p.provider==='census' ? censusScript(r.request().url(),value) : {json:value});
      }, directions:async r=>{if(slow) await slowGate;return r.fulfill({json:response});}});
    s.context.once('close',releaseSlow);
    const errors=[];s.page.on('pageerror',()=>errors.push(true));
    await s.ready();await s.page.locator('#follow').click();
    await s.page.waitForFunction(()=>Boolean(window.__gpsCallback));
    await choose(s.page,end.query);
    if(slow) {
      const before=await s.page.locator('#route-status').boundingBox();
      await s.page.waitForFunction(()=>document.querySelector('#route-status-text').textContent.includes('长途路线备选计算较慢'),null,{timeout:10000});
      const after=await s.page.locator('#route-status').boundingBox();
      releaseSlow();
      ensure(Math.abs(before.height-after.height)<=1,'8秒慢提示改变状态栏高度');
    }
    await s.page.waitForFunction(()=>document.querySelectorAll('#route-options button').length>0 || document.querySelector('#route-status').classList.contains('route-blocked'),null,{timeout:live?90000:15000});
    ensure(await s.page.locator('#route-options button').count()>0,`${lane} 无路线：${await s.page.locator('#route-status-text').innerText()}`);
    ensure(!errors.length,`${lane} 页面报错`);
    return s;
  };
  // Check actual DOM styling/default selection against every validated candidate.
  for(const row of table) {
    const s=await setup(row.lane);
    const cards=s.page.locator('#route-options button');
    ensure(await cards.count()===row.safety.routes.length,`${row.lane} 页面候选数与快照校验不符`);
    for(const [i,r] of row.safety.routes.entries()) {
      const actual=await cards.nth(i).evaluate(e=>({red:e.classList.contains('unsafe') && getComputedStyle(e).color==='rgb(220, 38, 38)',text:e.textContent,selected:e.getAttribute('aria-pressed')==='true'}));
      ensure(actual.red===r.red && actual.text===r.text,`${row.lane} 第${i+1}张卡危险文字/标红与阻断数不符`);
      ensure(actual.selected===(i===0) && (!actual.selected || r.blocking===0),`${row.lane} 默认卡片选择错误或有阻断`);
      r.observedRed=actual.red;
    }
    ensure(await s.page.locator('#start-nav').isVisible(),`${row.lane} 安全推荐不能开始导航`);
    await s.context.close();
  }
  await saveSafetyTable(table,counterexample);
  for(const extras of [true,false]) {
    const s=await setup('L2',extras);
    const cards=s.page.locator('#route-options button');
    const text=await cards.first().innerText();
    if(extras) {
      const expectedHighway=Math.round(table.find(row=>row.lane==='L2').recommended.highway*100);
      ensure(new RegExp(`高速 ${expectedHighway}%`).test(text) && /大路 \d+%/.test(text),'路线卡缺高速/大路占比');
      ensure(/推荐路线（高速优先）/.test(text) && await cards.first().getAttribute('aria-pressed')==='true','第一张卡未推荐高速优先');
      const boxes=[];
      for(const i of [0,1,0,1]) {
        await cards.nth(i).tap();
        ensure(await cards.nth(i).getAttribute('aria-pressed')==='true','路线切换未生效');
        boxes.push(await s.page.evaluate(()=>['#map','#search','.route-card'].map(sel=>{const b=document.querySelector(sel).getBoundingClientRect();return [b.x,b.y,b.width,b.height];})));
      }
      for(let i=0;i<3;i++)for(let j=0;j<4;j++)ensure(Math.max(...boxes.map(b=>b[i][j]))-Math.min(...boxes.map(b=>b[i][j]))<=1,'高速路线切换抖动超过 1px');
      await screenshot(s.page,'11-freeway-L2');
    } else ensure(!/高速|大路/.test(await s.page.locator('#route-options').innerText()),'无 extras 时显示了占比');
    ensure(s.state.calls===1,'离线高速验收意外重复规划');
    await s.context.close();
  }
  const slow=await setup('L2',true,false,true);await slow.context.close();
  report.freewayBrowser={status:'pass',shares:true,recommendedFirst:true,switchDriftMaxPx:1,noExtras:true,slowStatusStable:true};
  report.liveFreeway=[];
  if(options.target==='live') {
    for(const [lane,min] of [['L2',40],['L1',85],['L4',85],['L7',80]]) {
      const started=Date.now(),s=await setup(lane,true,true);
      const text=await s.page.locator('#route-options button').first().innerText();
      const selected=s.page.locator('#route-options button[aria-pressed="true"]');
      ensure(await selected.count()===1 && await selected.evaluate(e=>!e.classList.contains('unsafe') && !e.textContent.includes('卡车不能走')) && await selected.evaluate(e=>e===e.parentElement.firstElementChild) && await s.page.locator('#start-nav').isVisible(),`${lane} 默认选中危险卡片或不能开始导航`);
      const share=Number(text.match(/高速 (\d+)%/)?.[1]);
      ensure(Number.isFinite(share) && share>=min,`${lane} 真实 ORS 高速占比不足 ${min}%`);
      ensure(s.state.geometry && s.state.routeStatus===200,`${lane} 非真实 ORS 成功路线`);
      ensure(s.state.calls<=2,`${lane} 请求超过首次加一次降级`);
      let destinationErrorMeters;
      if(lane==='L7') {
        const truth=cases.find(c=>c.id===26);
        const actual=await s.page.evaluate(()=>{
          let point;
          window.__truckMap.eachLayer(l=>{if(l.options?.draggable && l.getElement()?.querySelector('.end')) {const p=l.getLatLng();point=[p.lat,p.lng];}});
          return point;
        });
        ensure(actual?.length===2,'L7 无法读取搜索终点');
        destinationErrorMeters=haversine([truth.lat,truth.lon],actual);
        ensure(destinationErrorMeters<=150,'L7 搜索终点偏差超过 150 m');
      }
      report.liveFreeway.push({lane,highwayPercent:share,durationMs:Date.now()-started,requests:s.state.calls,destinationErrorMeters});
      await screenshot(s.page,`11-freeway-live-${lane}`);await s.context.close();
    }
  } else report.liveFreeway={status:'skip',reason:'线上专用'};
  try { assertFreewayTable(table); } catch(e) { e.message+=`；${text}`;throw e; }
  return `${text}；浏览器卡片/排序/切换/无 extras 通过；${options.target==='live'?'真实 4 条线路通过':'线上部分跳过：线上专用'}`;
}
