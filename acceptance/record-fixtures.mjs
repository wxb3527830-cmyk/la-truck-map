import { mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, ensure, reasonOf, readJSON, baseServer, launchBrowser, createSession, search, delay, nominatimQueue, parseCensusScript } from './common.mjs';
import { parseArgs } from './run.mjs';
import { geocodeQueries } from '../core.js';

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log('录制真实地址响应（不保存请求头）：npm run acceptance:record -- [--url <本地地址>] [--target live]'); return; }
  const wanted = process.env.RECORD_IDS ? new Set(process.env.RECORD_IDS.split(',').map(Number)) : null;
  const cases = (await readJSON('acceptance/geocode-cases.json')).cases.filter((c) => !wanted || wanted.has(c.id));
  const dir = path.join(ROOT, 'acceptance/fixtures/geocode'); await mkdir(dir, { recursive: true });
  const polite = nominatimQueue();
  let server, browser, saved = 0, failed = 0;
  try {
    server = await baseServer(options); browser = await launchBrowser();
    for (const c of cases) {
      const fixture = { photon: {}, pelias: {}, nominatim: {}, nominatimStructured: {}, census: {} }; let errors = 0, s;
      try {
        s = await createSession(browser, server.url, { realConfig: true, provider: async (r, p) => {
          const fetch = async () => {
            try {
              // route.fetch passes through the app's request; only the parsed body is saved.
              const response = await r.fetch({ timeout: 12000, maxRetries: 0, maxRedirects: 0 });
              if (response.ok()) {
                if (p.provider === 'census') {
                  fixture.census[p.key] = parseCensusScript(r.request().url(), await response.text());
                } else fixture[p.provider][p.key] = await response.json();
              } else errors++;
              await r.fulfill({ response });
            } catch { errors++; await r.abort().catch(() => {}); }
          };
          return p.provider.startsWith('nominatim') ? polite(fetch) : fetch();
        } });
        await s.ready(); await s.page.locator('#follow').click();
        await s.page.waitForFunction(() => Boolean(window.__gpsCallback));
        await search(s.page, c.query);
        ensure(!errors, '部分地址请求失败，本次不覆盖录制文件');
        for (const q of geocodeQueries(c.query)) for (const p of ['photon', 'pelias', 'nominatim', 'census']) {
          ensure(Object.hasOwn(fixture[p], `${p}:${q.trim().replace(/\s+/g, ' ').toLowerCase()}`), '地址请求不完整，本次不覆盖录制文件');
        }
        const file = path.join(dir, `${c.id}.json`), temporary = `${file}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify(fixture, null, 2)}\n`); await rename(temporary, file);
        saved++; console.log(`✅ 已保存地址 ${c.id}：${Object.values(fixture).reduce((n, group) => n + Object.keys(group).length, 0)} 个响应正文`);
      } catch (e) { failed++; console.log(`❌ 地址 ${c.id}：${reasonOf(e)}`); }
      finally { if (s) { s.release(); await s.context.close(); } }
      await delay(1100);
    }
  } finally { await browser?.close(); await server?.close(); }
  console.log(`录制结束：已保存 ${saved}/${cases.length} 个地址，失败 ${failed} 个；未保存任何请求头。`);
  if (failed) process.exitCode = 1;
}
try { await main(); } catch { console.error('❌ 录制未完成（未输出请求详情）'); process.exitCode = 1; }
