import { readFile, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const LIVE = 'https://wxb3527830-cmyk.github.io/la-truck-map/';
export const GPS = { latitude: 34.05, longitude: -118.24, accuracy: 10, heading: null };
export const DEST = [-118.236, 34.06];
export class CheckError extends Error {}
export class Skip extends Error {}
export function ensure(ok, reason) { if (!ok) throw new CheckError(reason); }
// Never serialize arbitrary Playwright/network exceptions: they can contain request details.
export const reasonOf = e => e instanceof CheckError || e instanceof Skip ? e.message
  : e?.name === 'TimeoutError' ? '等待页面状态超时，请查看失败截图'
  : '执行异常（详情未输出，以免泄露请求信息）';
export const readJSON = async name => JSON.parse(await readFile(path.join(ROOT, name), 'utf8'));
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export function nominatimQueue() {
  let tail = Promise.resolve(), last = 0;
  return task => {
    const next = tail.then(async () => {
      await delay(Math.max(0, 1100 - (Date.now() - last))); last = Date.now();
      return task();
    });
    tail = next.catch(() => {}); return next;
  };
}
export function providerRequest(raw) {
  const u = new URL(raw);
  const provider = u.origin === 'https://photon.komoot.io' && /^\/api\/?$/.test(u.pathname) ? 'photon'
    : u.origin === 'https://nominatim.openstreetmap.org' && u.pathname === '/search' ? (u.searchParams.has('street') ? 'nominatimStructured' : 'nominatim')
    : u.origin === 'https://api.heigit.org' && u.pathname === '/pelias/v1/search' ? 'pelias'
    : u.origin === 'https://geocoding.geo.census.gov' && u.pathname === '/geocoder/locations/onelineaddress' ? 'census' : null;
  if (!provider) return null;
  // Keys depend only on query fields, never transport/options such as dedupe.
  // Structured key: normalized street|city|state, independent of URL parameter order.
  if (provider === 'nominatimStructured') {
    const query = ['street','city','state'].map(k => (u.searchParams.get(k) || '').trim().replace(/\s+/g, ' ').toLowerCase()).join('|');
    return {provider, query, key:`${provider}:${query}`};
  }
  const query = (u.searchParams.get(provider === 'census' ? 'address' : provider === 'pelias' ? 'text' : 'q') || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return { provider, query, key: `${provider}:${query}` };
}
export function haversine(a, b) {
  const rad = n => n * Math.PI / 180;
  const x = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
export function censusScript(raw, json) {
  const callback = new URL(raw).searchParams.get('callback');
  ensure(/^__censusCb_\d+_[a-z0-9]+$/.test(callback || ''), 'Census JSONP 回调格式无效');
  return { contentType: 'application/javascript', body: `/**/${callback}(${JSON.stringify(json)})` };
}
export function parseCensusScript(raw, text) {
  const callback = new URL(raw).searchParams.get('callback');
  const prefix = `/**/${callback}(`;
  text = text.trim();
  ensure(text.startsWith(prefix) && /\);?$/.test(text), 'Census JSONP 响应格式无效');
  const data = JSON.parse(text.slice(prefix.length).replace(/\);?$/, ''));
  ensure(data && typeof data === 'object' && Array.isArray(data.result?.addressMatches), 'Census JSONP 响应缺少地址数组');
  return data;
}
async function listening(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.setTimeout(700); s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false)); s.once('timeout', () => { s.destroy(); resolve(false); });
  });
}
export async function verifyLocalServer(base = 'http://127.0.0.1:5173/') {
  for (const file of ['sw.js', 'core.js', 'app.js']) {
    let matches = false;
    try {
      const response = await fetch(new URL(file, base), { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      matches = response.ok && Buffer.from(await response.arrayBuffer()).equals(await readFile(path.join(ROOT, file)));
    } catch {}
    ensure(matches, `127.0.0.1:5173 服务的 ${file} 与本地不一致或无法读取，拒绝复用；请由宿主检查服务目录和版本`);
  }
}
export async function baseServer(options) {
  if (options.url && options.target === 'local') await verifyLocalServer(options.url);
  if (options.url) return { url: options.url, close: async () => {} };
  if (options.target === 'live') return { url: LIVE, close: async () => {} };
  if (await listening(5173)) {
    await verifyLocalServer();
    return { url: 'http://127.0.0.1:5173/', close: async () => {} };
  }
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer(); s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), HTTPS: '0' }, stdio: 'ignore' });
  let failed = false; child.on('error', () => { failed = true; });
  const close = async () => {
    if (child.exitCode !== null || failed) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGTERM'); await exited;
  };
  for (let i = 0; i < 50; i++) {
    if (await listening(port)) return { url: `http://127.0.0.1:${port}/`, close };
    if (failed || child.exitCode !== null) break;
    await delay(100);
  }
  await close(); throw new CheckError('本地服务器启动失败');
}
export async function launchBrowser() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(ROOT, '.playwright');
  const { chromium } = await import('@playwright/test');
  return chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
}
export function snapshot(clearance = '15 ft', overlay = false) {
  return { snapshot: { fetchedAt: '2026-12-04T00:00:00Z' }, elements: [
    { type: 'node', id: 990001, lat: 34.055, lon: -118.238, tags: { highway: 'traffic_signals', maxheight: clearance } },
    { type: 'way', id: 990002, tags: { highway: 'primary', name: 'Acceptance Road', maxheight: clearance },
      geometry: [{ lat: 34.0545, lon: -118.2382 }, { lat: 34.0555, lon: -118.2378 }] },
    ...(overlay ? [{ type: 'way', id: 990003, tags: { highway: 'primary', hgv: 'no' },
      geometry: [{ lat: 34.054, lon: -118.239 }, { lat: 34.056, lon: -118.239 }] }] : []),
  ] };
}
export const mockGeocode = dest => ({ features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: dest },
  properties: { name: '123 Test Street', housenumber: '123', street: 'Test Street', city: 'Los Angeles', locality: 'Los Angeles', state: 'California', region: 'CA', layer: 'address', osm_key: 'place' } }] });
export function mockRoute(body) {
  const [a, b] = body.coordinates;
  return { features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b] },
    properties: { summary: { distance: 1200, duration: 120 }, segments: [{ steps: [
      { instruction: 'Head north', distance: 600, type: 11, way_points: [0, 1] },
      { instruction: 'Turn right', distance: 600, type: 1, way_points: [1, 2] },
      { instruction: 'Arrive', distance: 0, type: 10, way_points: [2, 2] },
    ] }] } }] };
}
export async function createSession(browser, base, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: opts.height || 844 }, serviceWorkers: 'block', isMobile: true, hasTouch: true });
  opts.track?.(context);
  context.setDefaultTimeout(6000); context.setDefaultNavigationTimeout(15000);
  const state = { mode: opts.routeMode, calls: 0, authPresent: false, routeStatus: null, geometry: false, networkError: false, providerErrors: 0, missing: new Set() };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  context.once('close', release);
  const origin = new URL(base).origin;
  // One allowlist router; offline mode cannot silently reach external services.
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = providerRequest(req.url());
    if (p) {
      if (opts.provider) return opts.provider(route, p, state);
      if (p.provider === 'census') return route.fulfill(censusScript(req.url(), { result: { addressMatches: [] } }));
      return route.fulfill({ json: p.provider.startsWith('nominatim') ? [] : mockGeocode(opts.dest || DEST) });
    }
    if (u.origin === 'https://api.heigit.org' && u.pathname.startsWith('/openrouteservice/v2/directions/')) {
      state.calls++;
      // This boolean is the only request-header information retained.
      state.authPresent = Boolean(await req.headerValue('authorization'));
      if (opts.realORS) {
        try {
          const response = await route.fetch({ timeout: opts.orsTimeout || 25000, maxRetries: 0, maxRedirects: 0 });
          state.routeStatus = response.status();
          if (response.ok()) { const data = await response.json(); state.geometry = Boolean(data.features?.[0]?.geometry?.coordinates?.length > 1); }
          return await route.fulfill({ response });
        } catch { state.networkError = true; return route.abort(); }
      }
      if (state.mode === 'hold') { await gate; return route.abort().catch(() => {}); }
      if (state.mode === '500') return route.fulfill({ status: 500, json: { error: { message: '验收模拟服务失败' } } });
      if (opts.directions) return opts.directions(route, req.postDataJSON(), state);
      return route.fulfill({ json: mockRoute(req.postDataJSON()) });
    }
    if (u.origin === origin) {
      if (u.pathname.endsWith('/config.js') && !opts.realConfig) return route.fulfill({ contentType: 'text/javascript', body: 'window.APP_CONFIG={orsKey:"acceptance-placeholder-key-not-a-secret"};' });
      if (opts.realSnapshot && /\/data\/(osm-snapshot|truck-ok-roads)\.json$/.test(u.pathname)) {
        return route.fulfill({ contentType: 'application/json', body: await readFile(path.join(ROOT, 'data', path.basename(u.pathname))) });
      }
      if (u.pathname.endsWith('/data/osm-snapshot.json')) return route.fulfill({ json: opts.snapshot || snapshot(opts.clearance, opts.overlay) });
      return route.continue();
    }
    return route.abort();
  });
  await context.addInitScript(gps => {
    window.__gps = gps;
    Object.defineProperty(navigator, 'geolocation', { value: {
      watchPosition(ok) { window.__gpsCallback = ok; setTimeout(() => ok({ coords: window.__gps, timestamp: Date.now() }), 0); return 1; },
      getCurrentPosition(ok) { setTimeout(() => ok({ coords: window.__gps, timestamp: Date.now() }), 0); }, clearWatch() {},
    } });
    speechSynthesis.speak = () => {}; speechSynthesis.cancel = () => {};
  }, opts.gps || GPS);
  const page = await context.newPage();
  return { context, page, state, release,
    async ready() {
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__truckMap && document.querySelector('#data-status').textContent.includes('段'));
    },
  };
}
export async function search(page, query = '123 Test Street', timeout = 30000) {
  await page.locator('#search').fill(query);
  await page.locator('#search-btn').click();
  await page.waitForFunction(() => !document.querySelector('#search-btn').disabled, null, { timeout });
}
export async function choose(page, query) {
  await search(page, query);
  await page.locator('#search-results button').first().click();
}
export async function navigation(page) {
  await page.waitForFunction(() => !document.querySelector('#stop-nav').hidden && document.querySelector('#route-btn').textContent === '规划卡车路线');
}
export async function view(page, zoom, center = [34.055, -118.238]) {
  await page.evaluate(({ zoom, center }) => { const m = window.__truckMap; m.fire('dragstart'); m.setView(center, zoom, { animate: false }); }, { zoom, center });
  await page.waitForTimeout(300);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
export async function screenshot(page, name) {
  const dir = path.join(ROOT, 'test-results/acceptance'); await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), mask: [page.locator('#ors-key')] });
}
