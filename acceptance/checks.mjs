import { checkFreeway } from './freeway-check.mjs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_TRUCK_HEIGHT_M, HEIGHT_MARGIN_M, geocodeQueries } from '../core.js';
import { ROOT, GPS, CheckError, Skip, ensure, reasonOf, readJSON, haversine, createSession, search, choose, navigation, view, screenshot, nominatimQueue, censusScript, parseCensusScript } from './common.mjs';

// Executed in the page; keep this independent of module scope.
function readLabelLayout() {
  const m=document.querySelector('#map').getBoundingClientRect();
  const labels=[...document.querySelectorAll('.restriction-label')].map(e=>({text:e.textContent,featureId:e.dataset.featureId,streetName:e.dataset.streetName,streetRef:e.dataset.streetRef,isHeightPill:e.classList.contains('h-pill'),b:e.getBoundingClientRect().toJSON()}));
  const excluded=[...document.querySelectorAll('.search-dock, #search-results, .map-top, #data-status, .leaflet-control-zoom, #tab-route, .map-actions, #map-disclaimer, #inapp-hint, #alert')]
    .map(e=>e.getBoundingClientRect()).filter(b=>b.width>0 && b.height>0).map(b=>b.toJSON());
  return {labels,excluded,m:m.toJSON(),layers:Object.values(window.__truckMap._layers).filter(l=>['#dc2626','#d97706'].includes(l.options?.color)).length};
}
export function checkLabelLayout(result, minLabels = 1) {
  ensure(result.labels.length<=30,'标签超过 30 张上限');
  ensure(result.labels.length>=minLabels,'中心缺少限行标签');
  ensure(result.excluded.length>0,'浮动 UI 排除矩形列表为空');
  ensure(result.excluded.every(b=>b.width>0 && b.height>0),'浮动 UI 排除矩形宽高必须大于 0');
  const intersects=(a,b)=>a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top;
  for (const [i,l] of result.labels.entries()) {
    ensure(/^(限[高长宽] \d+'\d{1,2}"|(?:限重|轴重) \d+(\.\d)? t \/ [\d,]+ lbs|禁止卡车|条件禁行)$/.test(l.text),'标签文字格式错误');
    ensure(l.b.left>=result.m.left && l.b.right<=result.m.right && l.b.top>=result.m.top && l.b.bottom<=result.m.bottom,'标签越出地图');
    ensure(!result.excluded.some(b=>intersects(l.b,b)),'标签遮挡浮动 UI');
    for(const other of result.labels.slice(i+1)) {
      ensure(!intersects(l.b,other.b),'标签重叠');
      ensure(!l.featureId || l.featureId!==other.featureId,'同一 OSM 要素重复标签');
      const sameStreet = !l.isHeightPill && !other.isHeightPill && /^way\//.test(l.featureId || '') && /^way\//.test(other.featureId || '') &&
        ['streetName','streetRef'].some(key=>typeof l[key]==='string' && l[key].trim() && l[key].trim()===other[key]?.trim());
      ensure(l.text!==other.text || !sameStreet || Math.hypot((l.b.left+l.b.right-other.b.left-other.b.right)/2,(l.b.top+l.b.bottom-other.b.top-other.b.bottom)/2)>=160,'同街道相同文字标签间距不足 160 px');
    }
  }
}

export const titles = ['地址定位准确度', '限高判断', '路线不消失', '缩放与红色', '搜索框与规划键', '画面不抖', '内置钥匙免设置', '限行标注', '备选路线', '导航模式', '高速优先'];
export const budgets = [110000, 35000, 18000, 18000, 45000, 20000, 40000, 45000, 45000, 65000, 60000];
export function makeChecks(browser, base, options, track) {
  const session = async opts => {
    ensure(!options.signal?.aborted, '本项检查已超时');
    const s = await createSession(browser, base, { ...opts, track });
    if (options.signal?.aborted) { s.release(); await s.context.close(); throw new CheckError('本项检查已超时'); }
    return s;
  };
  const polite = nominatimQueue();
  return [
    async report => {
      const data = await readJSON('acceptance/geocode-cases.json');
      const gaps = await readJSON('acceptance/known-gaps.json');
      ensure(Array.isArray(gaps) && gaps.every(g => g.id !== undefined && typeof g.reason === 'string' && g.reason.trim() && Number.isFinite(g.maxMeters) && g.maxMeters > 0), '已知缺口文件格式不正确');
      let failed = 0, skipped = 0, known = 0;
      for (const c of data.cases) {
        ensure(!options.signal?.aborted, '地址检查已超时');
        const row = { id: c.id, query: c.query, truth: c.truth, status: 'fail' };
        let s;
        try {
          let fixture;
          if (!options.liveGeocode) {
            try { await access(path.join(ROOT, `acceptance/fixtures/geocode/${c.id}.json`)); }
            catch { throw new CheckError('缺少录制数据，请先运行 npm run acceptance:record'); }
            fixture = await readJSON(`acceptance/fixtures/geocode/${c.id}.json`);
            for (const q of geocodeQueries(c.query)) for (const p of ['photon', 'pelias', 'nominatim', 'census']) {
              const key = `${p}:${q.trim().replace(/\s+/g, ' ').toLowerCase()}`;
              ensure(Object.hasOwn(fixture[p] || {}, key), '录制数据不完整，请重新运行 npm run acceptance:record');
            }
          }
          s = await session({ provider: async (r, p, state) => {
            if (!options.liveGeocode) {
              const body = fixture[p.provider]?.[p.key];
              if (body === undefined) { state.missing.add(p.key); return r.abort(); }
              return r.fulfill(p.provider === 'census' ? censusScript(r.request().url(), body) : { json: body });
            }
            const fetch = async () => {
              try {
                const response = await r.fetch({ timeout: p.provider === 'census' ? 6500 : 12000, maxRetries: 0, maxRedirects: 0 });
                if (!response.ok()) { state.providerErrors++; if (p.provider === 'census') state.censusErrors = true; }
                if (response.ok() && p.provider === 'census') parseCensusScript(r.request().url(), await response.text());
                return await r.fulfill({ response });
              } catch { state.providerErrors++; if (p.provider === 'census') state.censusErrors = true; return r.abort(); }
            };
            return p.provider.startsWith('nominatim') ? polite(fetch) : fetch();
          }, realConfig: options.liveGeocode });
          await s.ready();
          // Start GPS before search so the provider focus is deterministic.
          await s.page.locator('#follow').click();
          await s.page.waitForFunction(() => Boolean(window.__gpsCallback));
          await search(s.page, c.query);
          ensure(s.state.missing.size === 0, '请求未命中录制数据，请重新运行 npm run acceptance:record');
          if (options.liveGeocode && c.truth === 'census-only' && s.state.censusErrors) {
            if (options.strict) throw new CheckError('Census JSONP 服务不可用，严格模式地址检查失败');
            throw new Skip('Census JSONP 服务不可用，无法核实 Census-only 地址');
          }
          const top = s.page.locator('#search-results button').first();
          if (!await top.count()) {
            if (options.liveGeocode && s.state.providerErrors > 0) throw new Skip('服务限流或网络错误，未得到地址结果');
            throw new CheckError('地址服务没有给出候选结果');
          }
          await top.click();
          const actual = await s.page.evaluate(() => {
            let p;
            window.__truckMap.eachLayer(l => { if (l.options?.draggable && l.getElement()?.querySelector('.end')) { const v = l.getLatLng(); p = [v.lat, v.lng]; } });
            return p;
          });
          ensure(actual?.length === 2, '无法读取第一条候选的终点坐标');
          row.actual = actual; row.distanceMeters = haversine([c.lat, c.lon], actual);
          const meters = row.distanceMeters.toFixed(2);
          if (row.distanceMeters <= data.toleranceMeters) { row.status = 'pass'; row.reason = `偏差 ${meters} 米`; }
          else {
            const gap = gaps.find(g => String(g.id) === String(c.id));
            if (gap && row.distanceMeters <= gap.maxMeters) { row.status = 'known-gap'; row.reason = `偏差 ${meters} 米；${gap.reason}`; known++; }
            else throw new CheckError(`偏差 ${meters} 米，超过 ${data.toleranceMeters} 米`);
          }
        } catch (e) {
          row.status = e instanceof Skip ? 'skip' : 'fail'; row.reason = reasonOf(e);
          if (row.status === 'skip') skipped++; else { failed++; if (s) await screenshot(s.page, `1-address-${c.id}-failed`).catch(() => {}); }
        } finally { if (s) { s.release(); await s.context.close(); } }
        report.addresses.push(row);
        console.log(`  ${{ pass: '✅', fail: '❌', skip: '⏭', 'known-gap': '⚠' }[row.status]} 地址 ${c.id} ${c.query}：${row.reason}（${c.truth}）`);
      }
      ensure(skipped <= 2 && !(options.strict && options.liveGeocode && skipped), `地址跳过 ${skipped} 项，超过允许范围（严格线上模式不允许跳过）`);
      ensure(!failed, `${failed} 个地址未通过；${known} 个已知缺口；${skipped} 个跳过`);
      if (skipped === data.cases.length) throw new Skip('所有地址服务均不可用');
      return `${data.cases.length - skipped - known} 个地址通过；${known} 个已知缺口；${skipped} 个跳过`;
    },
    async () => {
      // Both sides of the boundary, and equality, must use the app's own margin.
      for (const [clearance, blocked] of [['15 ft', false], ['12 ft', true],
        [`${DEFAULT_TRUCK_HEIGHT_M + HEIGHT_MARGIN_M - 0.0001} m`, true],
        [`${DEFAULT_TRUCK_HEIGHT_M + HEIGHT_MARGIN_M} m`, false],
        [`${DEFAULT_TRUCK_HEIGHT_M + HEIGHT_MARGIN_M + 0.0001} m`, false]]) {
        const s = await session({ clearance }); await s.ready();
        ensure(await s.page.locator('#height').inputValue() === `13'6"`, '新用户默认车高不是 13 英尺 6 英寸');
        await choose(s.page);
        await s.page.waitForFunction(() => document.querySelector('#route-heights li') && !document.querySelector('#route-status').classList.contains('route-loading'));
        const text = await s.page.locator('#route-heights').innerText();
        ensure(blocked ? /勿通行/.test(text) : /可通过/.test(text), '沿途限高提醒判断错误');
        if (clearance === '15 ft') ensure(text.includes(`前方限高 15'0"，可通过`), '15 英尺提醒文字错误');
        await view(s.page, 16);
        await s.page.locator(`.h-pill.${blocked ? 'blocked' : 'clear'}`).first().waitFor();
        ensure(await s.page.locator(`.h-pill.${blocked ? 'clear' : 'blocked'}`).count() === 0, '限高提醒同时出现相反状态');
        const color = blocked ? '#dc2626' : '#d97706';
        ensure(await s.page.evaluate(color => Object.values(window.__truckMap._layers).some(l => l.options?.color === color), color), '限高色标颜色错误');
        await s.context.close();
      }
      return '15 英尺黄标可通过、12 英尺红标阻断；余量两侧及等号均正确（提醒文字与地图色标分别检查）';
    },
    async () => {
      const s = await session(); await s.ready(); await choose(s.page); await navigation(s.page);
      for (const zoom of [13, 16, 18]) {
        await view(s.page, zoom);
        for (const pan of [false, true]) {
          if (pan) { await s.page.evaluate(() => window.__truckMap.panBy([25, 20], { animate: false })); await s.page.waitForTimeout(250); }
          const shape = await s.page.evaluate(() => {
            const pane = window.__truckMap.getPane('plannedRoutePane');
            const p = pane?.querySelector('svg path[stroke="#2563eb"]');
            if (!p) return null;
            const b = p.getBoundingClientRect(), m = document.querySelector('#map').getBoundingClientRect();
            let visible = b.right > m.left && b.left < m.right && b.bottom > m.top && b.top < m.bottom;
            for (let e = p; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) visible = false; }
            return { width: b.width, height: b.height, visible: visible && Number(getComputedStyle(p).strokeOpacity) > 0, d: p.getAttribute('d'), opacity: getComputedStyle(p).opacity };
          });
          ensure(shape && shape.width > 2 && shape.height > 2 && shape.visible && shape.opacity !== '0' && shape.d?.length > 10, `缩放 ${zoom}${pan ? ' 平移后' : ''}蓝色路线消失或退化`);
          await screenshot(s.page, `3-route-${zoom}${pan ? '-pan' : ''}`);
        }
      }
      return '蓝色路线在 13、16、18 级及平移后均可见，已截图';
    },
    async report => {
      // Real snapshot measured in Chromium at 390x844 with GPS at the centre: z15=170, z16=90, z17=47 layers.
      // Keep a conservative fixed floor (half the smallest measurement).
      const center = [34.134253, -117.986338], minimumPaths = 22;
      const s = await session({ realSnapshot: true, gps: { latitude: center[0], longitude: center[1], accuracy: 10, heading: null } }); await s.ready();
      for (const zoom of [12, 13, 14, 15, 16, 17]) {
        await view(s.page, zoom, center);
        // The map uses preferCanvas, so restriction lines are Leaflet layers, not SVG paths (same method as tests/browser.mjs).
        const count = await s.page.evaluate(() => Object.values(window.__truckMap._layers).filter(l => ['#dc2626', '#d97706'].includes(l.options?.color)).length);
        ensure(zoom < 15 ? count === 0 : count >= minimumPaths, `缩放 ${zoom} 的限行图层显示门槛错误（图层 ${count} 条）`);
        const png = await s.page.locator('#map').screenshot();
        const red = await s.page.evaluate(async uri => {
          const image = new Image(); image.src = uri; await image.decode();
          const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
          const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
          const d = ctx.getImageData(0, 0, c.width, c.height).data; let n = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] > 130 && d[i] > d[i + 1] * 1.4 && d[i] > d[i + 2] * 1.4) n++;
          return n / (c.width * c.height);
        }, `data:image/png;base64,${png.toString('base64')}`);
        report.redPixels.push({ zoom, overlayCount: count, minimumPaths: zoom < 15 ? 0 : minimumPaths, center, fraction: red });
        ensure(zoom < 15 || red > 0, `缩放 ${zoom} 未检测到真实红色限行线`);
        ensure(red < (zoom < 15 ? 0.03 : 0.15), `缩放 ${zoom} 红色面积占比 ${(red * 100).toFixed(2)}% 超标`);
      }
      return '12–14 级无图层且红色少于 3%；15–17 级真实快照至少 22 条覆盖路径，红色大于 0 且少于 15%';
    },
    async () => {
      for (const height of [664, 844]) for (const safeArea of [false, true]) {
        const s = await session({ height }); await s.ready();
        if (safeArea) {
          // Substitute env() values in the actual stylesheet, preserving its layout rules.
          const css = await s.page.locator('link[href="style.css"]').evaluate(async e => (await fetch(e.href)).text());
          await s.page.addStyleTag({ content: css.replace(/env\(safe-area-inset-(top|bottom|left|right)\)/g, (_, edge) => ({ top: '47px', bottom: '34px', left: '0px', right: '0px' })[edge]) });
        }
        const input = s.page.locator('#search');
        ensure(await input.isVisible(), '搜索框不可见');
        ensure(await input.evaluate(e => {
          const b = e.getBoundingClientRect();
          return b.height >= 40 && b.width > 0 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === e;
        }), `${height} 高度${safeArea ? '含安全区' : ''}搜索框被遮挡、越界或点击区太小`);
        await input.tap(); await s.page.keyboard.type('123 Test Street');
        ensure(await input.inputValue() === '123 Test Street', '搜索框无法点击输入');
        await s.page.locator('#search-btn').tap();
        await s.page.locator('#search-results button').first().tap(); await navigation(s.page);
        for (const mode of ['success', '500', 'hold']) {
          s.state.mode = mode;

          await s.page.evaluate(() => {
            window.__acceptFeedback = false;
            const e = document.querySelector('#route-status');
            const before = { text: e.textContent, classes: e.className };
            const observer = new MutationObserver(() => {
              const changed = e.textContent !== before.text || e.className !== before.classes;
              const loading = e.classList.contains('route-loading') && !before.classes.split(/\s+/).includes('route-loading');
              const error = e.textContent !== before.text && /失败|暂时|错误|无法|超时/.test(e.textContent);
              if (e.getClientRects().length && changed && (loading || error)) window.__acceptFeedback = true;
            });
            window.__acceptObserver?.disconnect(); window.__acceptObserver = observer;
            observer.observe(e, { subtree: true, childList: true, characterData: true, attributes: true });
          });
          const before = s.state.calls;
          if(mode !== 'success') {
            await s.page.locator('#pick-destination').tap();
            await s.page.evaluate(mode => window.__truckMap.fire('click', {latlng:{lat:mode==='500'?34.065:34.07,lng:-118.236}}), mode);
          }
          await s.page.locator('#route-btn').tap();
          await s.page.waitForFunction(() => window.__acceptFeedback, null, { timeout: 1000 });
          if (mode === 'hold') {
            await s.page.waitForFunction(() => document.querySelector('#route-status').classList.contains('route-loading'), null, { timeout: 1000 });
            ensure(s.state.calls > before, '规划键没有发起新的路线请求');
          } else if (mode === '500') {
            await s.page.waitForFunction(() => document.querySelector('#route-status').classList.contains('route-blocked'));
          } else await navigation(s.page);
        }
        s.release(); await s.context.close();
      }
      return '两种手机高度、有无安全区均可输入；正常、500、悬挂请求均在 1 秒内反馈';
    },
    async () => {
      const s = await session(); await s.ready(); await choose(s.page); await navigation(s.page); await s.page.locator('#follow').click();
      await s.page.waitForFunction(() => Boolean(window.__gpsCallback)); await s.page.waitForTimeout(600);
      for (const gpsUpdates of [false, true]) {
        const samples = await s.page.evaluate(async gpsUpdates => {
          const samples = [], selectors = ['#search', '.search-dock', '#route-btn', '#map', '.bottom-chrome', '.route-card', '.map-actions', '.map-top'];
          for (let i = 0; i < 10; i++) {
            if (gpsUpdates) { window.__gps = { ...window.__gps, latitude: 34.05 + i * 0.00001 }; window.__gpsCallback({ coords: window.__gps, timestamp: Date.now() }); }
            samples.push({ boxes: selectors.map(sel => { const b = document.querySelector(sel).getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }),
              viewport: [innerHeight, visualViewport?.height, visualViewport?.width, visualViewport?.offsetTop, visualViewport?.offsetLeft], scrollY });
            if (i < 9) await new Promise(resolve => setTimeout(resolve, 445));
          }
          return samples;
        }, gpsUpdates);
        for (const sample of samples) {
          ensure(sample.scrollY === 0, '页面发生了滚动');
          sample.viewport.forEach((v, i) => ensure(v === samples[0].viewport[i], '窗口或可视视口不稳定'));
        }
        ensure(samples[0].boxes.every(b => b[2] > 0 && b[3] > 0), '导航中的关键元素没有可见尺寸');
        samples[0].boxes.forEach((box, i) => box.forEach((_, j) => {
          const values = samples.map(s => s.boxes[i][j]);
          ensure(Math.max(...values) - Math.min(...values) <= 1, `${gpsUpdates ? 'GPS 更新' : '静止'}时关键元素位置或尺寸变化超过 1 像素`);
        }));
      }
      return '静止和 GPS 更新各采样 10 次约 4 秒；元素漂移不超过 1 像素，无滚动';
    },
    async () => {
      const real = options.target === 'live';
      const s = await session({ realConfig: true, realORS: real, gps: { ...GPS, latitude: 34.0522, longitude: -118.2437 }, dest: [-118.2468, 34.0407], clearance: '30 ft' });
      await s.ready();
      ensure(await s.page.evaluate(() => typeof window.APP_CONFIG?.orsKey === 'string' && window.APP_CONFIG.orsKey.trim().length > 20 && !localStorage.getItem('la-truck:ors-key')), '新用户缺少内置钥匙或存在意外的自设钥匙');
      ensure(await s.page.locator('#goto-ors-settings').isHidden(), '出现要求用户填写钥匙的提示');
      await choose(s.page);
      const deadline = Date.now() + 35000;
      while (!s.state.calls && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      ensure(s.state.calls > 0, '等待 ORS 路线请求超时');
      if (real) {
        await s.page.waitForFunction(() => !document.querySelector('#route-status').classList.contains('route-loading'), null, { timeout: 32000 });
        if ([401, 403].includes(s.state.routeStatus)) throw new CheckError('内置钥匙被真实路线服务拒绝（401/403）');
        if (s.state.networkError) throw new Skip('真实路线服务网络不可用');
        ensure(s.state.routeStatus === 200 && s.state.geometry, '真实路线服务未返回 HTTP 200 和有效路线几何');
      }
      await navigation(s.page);
      ensure(s.state.calls > 0 && s.state.authPresent, '路线请求未携带有效的 Authorization');
      ensure(await s.page.locator('#goto-ors-settings').isHidden(), '规划时出现钥匙设置提示');
      return real ? '空白用户以内置钥匙取得真实 ORS 路线（200、有几何）' : '空白用户无需设置；模拟路线成功，请求已携带 Authorization（仅检查有无）';
    },

    async () => {
      const center = [34.134253, -117.986338];
      const s = await session({ realSnapshot: true, gps: { ...GPS, latitude:center[0], longitude:center[1] } }); await s.ready();
      for (const z of [14,15,16,17]) {
        await view(s.page,z,center);
        const result = await s.page.evaluate(readLabelLayout);
        ensure(z===14 ? !result.labels.length && !result.layers : result.labels.length>0 && result.labels.length<=30, `z${z} 标签/图层数量不正确`);
        await screenshot(s.page, `8-labels-z${z}`);
        checkLabelLayout(result,z===14 ? 0 : 1);
      }
      await s.context.close();
      // Original centre is ban-heavy. Host measured 40 maxheight/maxweight
      // tags here within 400 m in the real snapshot, away from LAX roads.
      const valueCenter = [33.92, -118.21];
      const values = await session({ realSnapshot: true, gps: { ...GPS, latitude:valueCenter[0], longitude:valueCenter[1] } });
      await values.ready();
      for (const z of [15,16,17]) {
        await view(values.page,z,valueCenter);
        const layout = await values.page.evaluate(readLabelLayout);
        checkLabelLayout(layout);
        ensure(layout.labels.some(l=>/限高|限重/.test(l.text)),`z${z} 缺少限高或限重数值标签（第二真实快照中心）`);
        await screenshot(values.page, `8-value-labels-z${z}`);
      }
      await values.context.close();
      for (const kind of ['height','weight']) {
        const snap={elements:[{type:'node',id:990001,lat:34.055,lon:-118.238,tags:kind==='height'?{maxheight:'12 ft'}:{maxweight:'10'}}]};
        const t=await session({snapshot:snap}); await t.ready(); await view(t.page,16);
        const badge=t.page.locator('.restriction-label').first(); await badge.waitFor();
        ensure(await badge.getAttribute('data-color')==='#dc2626','默认车红色错误');
        await badge.tap();
        ensure(await t.page.evaluate(()=>document.querySelectorAll('.leaflet-popup').length===1),'标签点击后必须恰好一个弹窗');
        const popup=await t.page.locator('.leaflet-popup-content').innerText();
        ensure(popup.includes('你的车：') && popup.includes(`13'6"`) && popup.includes('80,000 lbs') && popup.includes('过不去') && popup.includes(kind==='height'?`12'0"`:'10 t'),'弹窗缺限制值、车辆值或通行结论');
        await t.page.locator('.leaflet-popup-close-button').click();
        await t.page.locator('#menu-open').click(); await t.page.locator('[data-tab="vehicle"]').click();
        await t.page.locator(kind==='height'?'#height':'#weight').fill(kind==='height'?`11'6"`:'15000');
        await t.page.locator('#vehicle-form button[type="submit"]').click();
        await t.page.locator('#menu-close').click();
        await t.page.waitForFunction(()=>document.querySelector('.restriction-label')?.dataset.color==='#d97706');
        ensure(await t.page.evaluate(()=>Object.values(window.__truckMap._layers).some(l=>l.options?.color==='#d97706')),'改车后线条没变黄');
        await t.page.locator('.restriction-label').first().tap();
        ensure(await t.page.evaluate(()=>document.querySelectorAll('.leaflet-popup').length===1),'改车后标签点击必须恰好一个弹窗');
        ensure((await t.page.locator('.leaflet-popup-content').innerText()).includes('可通过'),'改车后弹窗未刷新');
        await t.context.close();
      }
      for(const height of [664,844]) {
        const t=await session({height}); await t.ready();
        ensure(await t.page.locator('#map-disclaimer').evaluate(e=>{const b=e.getBoundingClientRect();return /OpenStreetMap/.test(e.textContent)&&/没标不代表能过/.test(e.textContent)&&b.top>=0&&b.bottom<=innerHeight&&getComputedStyle(e).pointerEvents==='none';}),'主地图提示语不可见');
        await choose(t.page); await navigation(t.page);
        for(const sel of ['#search','#route-btn','#stop-nav','#route-options button']) ensure(await t.page.locator(sel).first().evaluate(e=>{e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));}),'提示语遮挡操作');
        await t.context.close();
      }
      return '真实快照 z14–17 数量/格式/碰撞/边界；真实车辆表单即时改色与弹窗；两种高度提示语及点击通过';
    },
    async () => {
      const bodies=[];
      const directions=async(r,body)=>{
        bodies.push(body);
        const [a,b]=body.coordinates;
        const feature=(mid,duration,name)=>({type:'Feature',geometry:{type:'LineString',coordinates:[a,mid,b]},properties:{summary:{distance:1200+duration,duration},segments:[{steps:[{type:11,instruction:name,distance:600,way_points:[0,1]},{type:10,instruction:'Arrive',distance:0,way_points:[2,2]}]}]}});
        const B=feature([-118.245,34.055],180,'Route B');
        return r.fulfill({json:{features:[feature([-118.23,34.055],120,'Route A'),B,feature([-118.238,34.055],240,'Route C'),structuredClone(B)]}});
      };
      const s=await session({height:664,clearance:'12 ft',directions}); await s.ready(); await choose(s.page); await navigation(s.page);
      ensure(/无实时路况.*已通过本地已知限高与禁行校验.*转向文字为 ORS 英文/.test(await s.page.locator('#route-status-text').innerText()),'规划状态缺实时路况/安全校验/英文转向说明');
      const cards=s.page.locator('#route-options button'); ensure(await cards.count()===3,'备选未去重为三张卡片');
      ensure(bodies.length===1 && bodies[0].alternative_routes?.target_count===3,'每次规划应一次请求三条路线');
      const r=bodies[0].options?.profile_params?.restrictions;
      ensure(r.height>=DEFAULT_TRUCK_HEIGHT_M+HEIGHT_MARGIN_M && Math.abs(r.weight-36.2874)<0.01,'默认车辆高重未传入 ORS');
      for(const i of [0,1]) ensure(/mi/.test(await cards.nth(i).innerText()) && /分钟|小时/.test(await cards.nth(i).innerText()) && /沿途无已知限行/.test(await cards.nth(i).innerText()),'安全卡片缺摘要');
      ensure(/卡车不能走.*经过限高 12'0"/.test(await cards.nth(2).innerText()),'危险路线缺原因');
      ensure(await cards.nth(0).getAttribute('aria-pressed')==='true','未默认选 A');
      const shape=()=>s.page.locator('.leaflet-plannedRoute-pane svg path[stroke="#2563eb"]').getAttribute('d');
      const before=await shape(); const boxes=[]; let activeShape=before;
      for(const i of [1,2,0,1]) {
        if(i===2) activeShape=await shape();
        await cards.nth(i).tap();
        ensure(await cards.nth(i===2?1:i).getAttribute('aria-pressed')==='true','卡片选中状态错误');
        ensure((await s.page.locator('#route-status-text').innerText()).includes('无实时路况'),'切换后缺无实时路况');
        await screenshot(s.page, `9-route-${String.fromCharCode(65+i)}-664`);
        boxes.push(await s.page.evaluate(()=>['#search','#map'].map(sel=>{const b=document.querySelector(sel).getBoundingClientRect();return [b.x,b.y,b.width,b.height];})));
        if(i===1) {ensure((await shape())!==before,'选择 B 未换蓝线');ensure((await s.page.locator('#turns').innerText()).includes('Route B'),'转向未刷新 B');ensure(!/12'0"/.test(await s.page.locator('#route-heights').innerText()),'限高提醒未刷新 B');}
        if(i===2) { ensure(await s.page.locator('#stop-nav').isVisible(),'点危险卡片中断了安全导航'); ensure((await shape())===activeShape,'点危险卡片替换了当前安全路线'); ensure(/卡车不能走/.test(await cards.nth(i).innerText())&&!/推荐路线/.test(await cards.nth(i).innerText()) && await cards.nth(i).evaluate(e=>getComputedStyle(e).color==='rgb(220, 38, 38)'),'C 被推荐或未标红'); }
      }
      ensure(await s.page.locator('.leaflet-plannedRoute-pane svg path[stroke="#93c5fd"]').count()===2,'其它路线未淡显');
      for(let i=0;i<2;i++)for(let j=0;j<4;j++)ensure(Math.max(...boxes.map(b=>b[i][j]))-Math.min(...boxes.map(b=>b[i][j]))<=1,'切换路线抖动');
      await s.page.locator('#route-btn').tap(); await navigation(s.page); ensure(bodies.length===1,'相同车辆起终点未命中缓存');
      await s.page.locator('#menu-open').click(); await s.page.locator('[data-tab="vehicle"]').click(); await s.page.locator('#height').fill(`14'0"`); await s.page.locator('#vehicle-form button[type="submit"]').click(); await s.page.locator('#menu-close').click();
      await s.page.locator('#route-btn').tap(); await navigation(s.page); ensure(bodies.length===2,'改车高未重新请求');
      await s.page.locator('#menu-open').click(); await s.page.locator('[data-tab="vehicle"]').click();
      await s.page.locator('#weight').fill('70000');
      await s.page.locator('#vehicle-form button[type="submit"]').click(); await s.page.locator('#menu-close').click();
      await s.page.locator('#route-btn').tap(); await navigation(s.page);
      ensure(bodies.length===3,'改车重未重新请求');
      await s.page.locator('#menu-open').click(); await s.page.locator('[data-tab="vehicle"]').click(); await s.page.locator('#length').fill('65'); await s.page.locator('#length-unit').selectOption('ft'); await s.page.locator('#vehicle-form button[type="submit"]').click(); await s.page.locator('#menu-close').click();
      await s.page.locator('#route-btn').tap(); await navigation(s.page); ensure(bodies.length===4,'改车长未重新请求');
      ensure(Math.abs(bodies[3].options.profile_params.restrictions.weight-31.7515)<0.01 && Math.abs(bodies[3].options.profile_params.restrictions.length-19.812)<0.01,'车重/车长未传入 ORS');
      await s.context.close();
      const fallback=[];
      const t=await session({directions:async(r,body)=>{fallback.push(body); if(body.alternative_routes)return r.fulfill({status:400,json:{error:{message:'alternative_routes distance limit exceeded'}}}); const [a,b]=body.coordinates;return r.fulfill({json:{features:[{geometry:{coordinates:[a,b]},properties:{summary:{distance:120000,duration:7200},segments:[]}}]}});}});
      await t.ready(); await choose(t.page); await navigation(t.page);
      ensure(fallback.length===2 && fallback[0].alternative_routes && !fallback[1].alternative_routes && await t.page.locator('#route-options button').count()===1,'备选拒绝后未只降级重试一次'); await t.context.close();
      let unsafeRequests=0;
      const u=await session({clearance:'12 ft',directions:async(r,body)=>{
        unsafeRequests++; const [a,b]=body.coordinates;
        return r.fulfill({json:{features:[[-118.23,34.053],[-118.245,34.053]].map((mid,i)=>({geometry:{coordinates:[a,mid,[-118.238,34.055],b]},properties:{summary:{distance:1200+i*300,duration:120+i*60},segments:[]}}))}});
      }});
      await u.ready(); await choose(u.page);
      await u.page.waitForFunction(()=>document.querySelectorAll('#route-options button').length>0 && !document.querySelector('#route-status').classList.contains('route-loading'));
      const unsafeCards=u.page.locator('#route-options button');
      ensure(await unsafeCards.count()===2,'全危险路线缺卡片');
      for(let i=0;i<await unsafeCards.count();i++) {
        await unsafeCards.nth(i).tap();
        ensure(await unsafeCards.nth(i).evaluate(e=>e.classList.contains('unsafe')&&getComputedStyle(e).color==='rgb(220, 38, 38)'&&/卡车不能走.*12'0"/.test(e.textContent)),'全危险卡片未标红或缺原因');
        ensure(await u.page.locator('#stop-nav').isHidden(),'危险路线启动导航');
      }
      ensure(await u.page.locator('#route-options button[aria-pressed="true"]').count()===0,'全危险路线仍被默认选中');
      ensure(await u.page.locator('#start-nav').isHidden(),'全危险路线出现开始导航');
      ensure((await u.page.locator('#route-status-text').innerText()).includes('所有备选路线都经过卡车不能走的限行，没有可推荐路线'),'全危险路线状态不明确');
      ensure(unsafeRequests<=2,'全危险规划超出两次请求'); const count=unsafeRequests;
      await u.page.locator('#route-btn').tap();
      await u.page.waitForFunction(()=>!document.querySelector('#route-status').classList.contains('route-loading'));
      ensure(unsafeRequests===count,'重复危险规划未命中缓存'); await u.context.close();
      return '单请求/去重/默认高重/安全推荐/切换几何提醒转向/缓存/改车失效/400 降级/小屏无抖动通过';
    },
    async () => {
      // Always mocked on local AND live; check 7 owns real ORS verification.
      const s = await session({ directions: async (r, body, state) => {
        if(state.calls>1) await new Promise(resolve=>setTimeout(resolve,700));
        const [a,b]=body.coordinates;
        return r.fulfill({json:{features:[{type:'Feature',geometry:{type:'LineString',coordinates:[a,[a[0],(a[1]+b[1])/2],b]},properties:{summary:{distance:1700,duration:200},segments:[{steps:[{type:11,name:'Start Road',way_points:[0,1]},{type:0,name:'Left Road',way_points:[1,2]},{type:1,name:'Right Road',way_points:[2,2]}]}]}}]}});
      }, gps: { ...GPS, latitude:34.05, longitude:-118.24, speed:8, heading:0 }, dest:[-118.24,34.09], clearance:'30 ft' });
      await s.context.route('**/app.js', async r => {
        const response=await r.fetch();
        const body=await response.text();
        await r.fulfill({response,body:body+`\nwindow.__acceptRestrictions = items => {features=items;recomputeOverrides();renderNav();};`});
      });
      await s.context.addInitScript(()=>{
        window.__wake={requests:0,releases:0};
        Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{async request(kind){if(kind!=='screen') throw Error();window.__wake.requests++;let released=false,onrelease;const lock={addEventListener(type,fn){if(type==='release')onrelease=fn;},async release(){if(released)return;released=true;window.__wake.releases++;onrelease?.();}};window.__wake.lock=lock;return lock;}}});
        const realNow=Date.now.bind(Date);window.__clockOffset=0;Date.now=()=>realNow()+window.__clockOffset;
      });
      await s.ready();
      await s.page.locator('#follow').click();
      await s.page.waitForFunction(()=>Boolean(window.__gpsCallback && document.querySelector('.truck-icon')));
      await search(s.page);
      await s.page.locator('#search-results button').first().click();
      await s.page.waitForFunction(() => !document.querySelector('#start-nav').hidden && !document.querySelector('#route-status').classList.contains('route-loading'));
      ensure(!await s.page.evaluate(() => window.__nav?.active), '规划后不应自动导航');
      const beforeMap = await s.page.locator('#map').boundingBox();
      await s.page.evaluate(()=>{const m=window.__truckMap,original=m.setView,pan=m._rawPanBy;window.__cameraCalls=0;window.__panCalls=0;window.__moveEnds=0;m.on('moveend',()=>window.__moveEnds++);m.setView=function(...args){window.__cameraCalls++;return original.apply(this,args);};m._rawPanBy=function(...args){window.__panCalls++;return pan.apply(this,args);};});
      await s.page.locator('#start-nav').click();
      await s.page.waitForFunction(() => window.__nav.active);
      ensure(/左转|右转|直行|环岛|终点|出发|靠左|靠右/.test(await s.page.locator('#nav-instruction').innerText()), '缺少中文转向');
      ensure(/ft|mi/.test(await s.page.locator('#nav-distance').innerText()), '缺少英制转向距离');
      ensure(/ft|mi/.test(await s.page.locator('#nav-remaining').innerText()) && /预计.*到达/.test(await s.page.locator('#nav-eta').innerText()), '缺少剩余距离或 ETA');
      ensure(await s.page.locator('#exit-nav').innerText() === '退出导航', '缺少退出导航');
      const fix = async (latitude, longitude=-118.24, accuracy=10, speed=8) => {
        await s.page.evaluate(({latitude,longitude,accuracy,speed}) => {
          window.__gps = {...window.__gps,latitude,longitude,accuracy,speed,heading:0};
          window.__gpsCallback({coords:window.__gps,timestamp:Date.now()});
        }, {latitude,longitude,accuracy,speed});
        await s.page.waitForTimeout(1050);
      };
      const clearTruck = async () => {
        const layout=await s.page.evaluate(()=>{
          const e=document.querySelector('.truck-icon'),r=e.getBoundingClientRect(),y=r.y+r.height/2;
          const top=document.querySelector('#nav-banner').getBoundingClientRect(),bottom=document.querySelector('#nav-bottom').getBoundingClientRect();
          const hit=document.elementFromPoint(r.x+r.width/2,y);
          return {hit:!!hit && (e.contains(hit) || hit.closest('#map')!==null),y,top:top.bottom,bottom:bottom.top,topHeight:top.height,bottomHeight:bottom.height};
        });
        ensure(layout.hit,'车标中心被覆盖层遮挡');
        ensure(layout.topHeight<=130 && layout.bottomHeight<=84,'导航栏超过高度上限');
        ensure(Math.abs(layout.y-(layout.top+(layout.bottom-layout.top)*2/3))<=1.5,'车标没有位于可见带下三分之一');
        ensure(layout.y+21<layout.bottom,'车标底部被底栏遮挡');
      };
      for (const safe of [0,34]) {
        await s.page.setViewportSize({width:390,height:664});
        await s.page.evaluate(safe=>{document.querySelector('main').style.setProperty('--nav-safe-bottom',safe+'px');document.querySelector('#nav-resume').click();},safe);
        await clearTruck();await screenshot(s.page,`10-nav-664-safe-${safe}`);
      }
      await s.page.setViewportSize({width:390,height:844});
      await s.page.evaluate(()=>{document.querySelector('main').style.removeProperty('--nav-safe-bottom');document.querySelector('#nav-resume').click();});
      // invalidateSize debounces the resize moveend by 200ms; finish that before counting GPS animation events.
      await s.page.waitForTimeout(350);
      const boxes = [], selectors = ['#nav-banner','#nav-bottom','#map'];
      for (let i=1;i<=10;i++) {
        const cameraBefore=await s.page.evaluate(()=>({views:window.__cameraCalls,pans:window.__panCalls,ends:window.__moveEnds}));
        await fix(34.05+i*0.00009);
        const cameraAfter=await s.page.evaluate(()=>({views:window.__cameraCalls,pans:window.__panCalls,ends:window.__moveEnds}));
        ensure(cameraAfter.views===cameraBefore.views && cameraAfter.pans-cameraBefore.pans>1 && cameraAfter.ends-cameraBefore.ends===1 && cameraAfter.pans-cameraBefore.pans<=120, `同缩放定位应多帧平移、不重复 setView，且每次动画仅一次 moveend（样本 ${i}: setView=${cameraAfter.views-cameraBefore.views}, pan=${cameraAfter.pans-cameraBefore.pans}, moveend=${cameraAfter.ends-cameraBefore.ends}）`);
        await clearTruck();
        const state = await s.page.evaluate(selectors => {
          const map = window.__truckMap, box = document.querySelector('.truck-icon').getBoundingClientRect(), rect = document.querySelector('#map').getBoundingClientRect();
          return { following:window.__nav.following, zoom:window.__nav.zoom, x:(box.x+box.width/2-rect.x)/rect.width, y:(box.y+box.height/2-rect.y)/rect.height,
            boxes:selectors.map(sel => { const r=document.querySelector(sel).getBoundingClientRect();return [r.x,r.y,r.width,r.height]; }) };
        }, selectors);
        ensure(state.following && state.zoom===17, '跟随状态或导航缩放错误');
        ensure(state.x>=0.35 && state.x<=0.65 && state.y>=0.55 && state.y<=0.85, '车辆没有稳定处于下半部中央');
        if (i<=5) boxes.push(state.boxes);
      }
      boxes[0].forEach((b,i) => b.forEach((v,j) => ensure(boxes.every(sample=>Math.abs(sample[i][j]-v)<=1), '导航覆盖层或地图漂移超过 1 px')));
      const traveled=await s.page.evaluate(()=>{
        const layers=Object.values(window.__truckMap._layers);
        const gray=layers.find(l=>l.options?.color==='#9ca3af')?.getLatLngs();
        const blue=layers.find(l=>l.options?.color==='#2563eb' && l.options.weight===9)?.getLatLngs();
        return {count:gray?.length || 0,length:gray?.slice(1).reduce((sum,p,i)=>sum+p.distanceTo(gray[i]),0) || 0,gap:gray?.length && blue?.length ? gray.at(-1).distanceTo(blue[0]) : Infinity};
      });
      ensure(traveled.count>=2 && traveled.length>50 && traveled.gap<=1,'灰线必须有至少两点、超过50m并与蓝线相接');
      ensure(await s.page.evaluate(()=>window.__wake.requests===1), '未请求屏幕常亮');
      ensure(await s.page.evaluate(()=>Object.values(window.__truckMap._layers).some(l=>l.options?.color==='#2563eb' && l.options.weight>=8) && Object.values(window.__truckMap._layers).some(l=>['#fff','#ffffff'].includes(l.options?.color) && l.options.weight>=13)), '蓝线或白色描边不够粗');
      // Newly observed restriction after planning; fixture adapter updates data without replacing the selected safe route.
      const alertFixture = latitude => s.page.evaluate(latitude=>{
        window.__acceptRestrictions([{id:'nav-low-bridge',coords:[[latitude,-118.24]],tags:{},restrictions:[{kind:'height',key:'maxheight',value:3.6576,raw:'12 ft'}]}]);
      },latitude);
      // Mock route spans 4 km so both sides of the 2 km boundary are on-route.
      await alertFixture(34.064);
      ensure(await s.page.locator('#nav-ahead').isVisible() && /前方.*(?:mi|ft).*限高 12'0"/.test(await s.page.locator('#nav-ahead').innerText()), '2 km 内缺少红色限高数值提醒');
      ensure(await s.page.locator('#nav-ahead').evaluate(e=>getComputedStyle(e).backgroundColor==='rgb(185, 28, 28)'), '前方限行提醒未标红');
      await screenshot(s.page,'10-nav-alert');
      await alertFixture(34.0734);
      ensure(await s.page.locator('#nav-ahead').isHidden(), '2 km 外仍显示前方提醒');
      await s.page.evaluate(()=>window.__acceptRestrictions([]));
      await s.page.evaluate(async()=>{await window.__wake.lock.release();document.dispatchEvent(new Event('visibilitychange'));});
      await s.page.waitForFunction(()=>window.__wake.requests===2);
      await screenshot(s.page,'10-nav-following');
      const mapBox = await s.page.locator('#map').boundingBox();
      await s.page.mouse.move(mapBox.x+195,mapBox.y+400); await s.page.mouse.down();
      await s.page.mouse.move(mapBox.x+275,mapBox.y+450,{steps:12}); await s.page.mouse.up();
      await s.page.waitForFunction(()=>!window.__nav.following);
      ensure(await s.page.locator('#nav-resume').isVisible(), '拖动后缺少回到导航');
      await screenshot(s.page,'10-nav-paused');
      await s.page.locator('#nav-resume').click();
      ensure(await s.page.evaluate(()=>{const m=window.__truckMap;const layer=Object.values(m._layers).find(l=>l.getElement?.()?.classList.contains('truck-icon'));const p=m.latLngToContainerPoint(layer.getLatLng()),size=m.getSize();return window.__nav.following && [16,17].includes(window.__nav.zoom) && p.x/size.x>=.35 && p.x/size.x<=.65 && p.y/size.y>=.55 && p.y/size.y<=.85;}), '未恢复缩放和下方居中跟随');
      await fix(34.05095,-118.24,10,30);
      ensure(await s.page.evaluate(()=>window.__nav.zoom===16 && window.__nav.following), '高速未缩放到 16');
      await fix(34.071,-118.24);
      ensure(/右转/.test(await s.page.locator('#nav-instruction').innerText()),'走过左转后提示未切换为右转');
      const before = s.state.calls;
      // Allow the existing GPS-quality filter to accept a fresh coarse reading.
      await s.page.evaluate(()=>{window.__clockOffset+=6000;});
      // Coarse fixes must not contribute to the deviation streak.
      for(let i=0;i<3;i++) await fix(34.051,-118.2416,60);
      ensure(s.state.calls===before, '精度大于 50 m 触发重算');
      await fix(34.051,-118.2416,50);
      ensure(await s.page.evaluate(()=>window.__nav.offRouteCount===1),'50m 精度应计入一次偏离');
      await fix(34.051,-118.2416,60);
      ensure(await s.page.evaluate(()=>window.__nav.offRouteCount===1),'低精度应保留偏离计数');
      for(let i=1;i<3;i++) {
        await s.page.evaluate(()=>{window.__gps={...window.__gps,latitude:34.051,longitude:-118.2416,accuracy:50};window.__gpsCallback({coords:window.__gps,timestamp:Date.now()});});
        if(i<2) { await s.page.waitForTimeout(1050); ensure(s.state.calls===before,'未满三次提前重算'); }
      }
      await s.page.waitForFunction(()=>document.querySelector('#nav-message').textContent.includes('已偏离路线，正在重新规划'));
      await s.page.waitForFunction(()=>!document.querySelector('#route-status').classList.contains('route-loading'));
      ensure(s.state.calls === before+1, '偏离三次后未恰好重算一次');
      ensure(await s.page.evaluate(()=>window.__nav.active && window.__nav.reroutes===1), '重算退出导航或计数错误');
      for(let i=0;i<4;i++) await fix(34.051,-118.2432);
      ensure(s.state.calls===before+1, '20 秒内重复重算');
      await s.page.evaluate(()=>{window.__clockOffset+=21000;});
      for(let i=0;i<3;i++) await fix(34.051,-118.2432);
      ensure(s.state.calls===before+2, '20 秒后未允许再次偏离重算');
      s.state.mode='500';
      await s.page.evaluate(()=>{window.__clockOffset+=21000;});
      for(let i=0;i<3;i++) await fix(34.051,-118.245);
      await s.page.waitForFunction(()=>document.querySelector('#nav-message').textContent.includes('重新规划失败'));
      const failed=s.state.calls;
      await s.page.evaluate(()=>{window.__clockOffset+=21000;});
      for(let i=0;i<3;i++) await fix(34.051,-118.245);
      ensure(s.state.calls===failed,'失败60秒退避内重复发请求');
      await s.page.evaluate(()=>{window.__clockOffset+=40000;});
      await fix(34.051,-118.245);
      ensure(s.state.calls===failed+1,'60秒后未允许重试');
      await s.page.evaluate(()=>{window.__clockOffset+=61000;});
      await fix(34.051,-118.245);
      ensure(s.state.calls===failed+1,'第二次失败120秒退避内重复请求');
      await screenshot(s.page,'10-nav-rerouted');
      await s.page.locator('#exit-nav').click();
      ensure(await s.page.evaluate(()=>!window.__nav.active && window.__wake.releases===2), '退出或释放常亮失败');
      ensure(await s.page.locator('#nav-banner').isHidden() && await s.page.locator('#nav-bottom').isHidden(), '退出后覆盖层仍显示');
      const afterMap=await s.page.locator('#map').boundingBox();
      ensure(Object.keys(beforeMap).every(k=>Math.abs(beforeMap[k]-afterMap[k])<=1), '进出导航改变地图大小');
      await s.page.evaluate(()=>{delete navigator.wakeLock;});
      const errors=[];s.page.on('pageerror',()=>errors.push(true));
      await s.page.locator('#start-nav').click();await s.page.locator('#exit-nav').click();
      ensure(errors.length===0,'不支持常亮时发生异常');
      ensure(await s.page.locator('.leaflet-plannedRoute-pane svg path[stroke="#2563eb"]').count()>0, '退出后路线未保留');
      return '10 次 GPS 下方居中跟随；转向/ETA、灰蓝分段、暂停恢复、单次重算和稳定布局通过';
    },
    report => checkFreeway(session,options,report),
  ];
}
