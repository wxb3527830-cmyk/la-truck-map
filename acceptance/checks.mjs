import { access } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_TRUCK_HEIGHT_M, HEIGHT_MARGIN_M, geocodeQueries } from '../core.js';
import { ROOT, GPS, CheckError, Skip, ensure, reasonOf, readJSON, haversine, createSession, search, choose, navigation, view, screenshot, nominatimQueue, censusScript, parseCensusScript } from './common.mjs';

export const titles = ['地址定位准确度', '限高判断', '路线不消失', '缩放与红色', '搜索框与规划键', '画面不抖', '内置钥匙免设置'];
export const budgets = [110000, 35000, 18000, 18000, 45000, 20000, 40000];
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
            return p.provider === 'nominatim' ? polite(fetch) : fetch();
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
  ];
}
