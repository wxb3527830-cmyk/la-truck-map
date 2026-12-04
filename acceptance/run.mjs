import { mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, CheckError, Skip, ensure, reasonOf, baseServer, launchBrowser, screenshot } from './common.mjs';
import { titles, budgets, makeChecks } from './checks.mjs';

export function parseArgs(args) {
  const o = { target: 'local', liveGeocode: false, strict: false, only: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], json: 'test-results/acceptance-report.json' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') { o.help = true; continue; }
    if (a === '--strict') { o.strict = true; continue; }
    if (a === '--live-geocode') { o.liveGeocode = true; continue; }
    ensure(['--target', '--url', '--only', '--json'].includes(a) && args[i + 1] && !args[i + 1].startsWith('--'), '参数不正确，请查看 --help');
    const v = args[++i];
    if (a === '--target') o.target = v;
    if (a === '--url') o.url = v;
    if (a === '--json') o.json = v;
    if (a === '--only') {
      ensure(/^(?:1[01]|[1-9])(?:,(?:1[01]|[1-9]))*$/.test(v), '--only 只接受 1 到 11 的逗号列表');
      o.only = [...new Set(v.split(',').map(Number))];
    }
  }
  ensure(['local', 'live'].includes(o.target), '--target 只接受 local 或 live');
  if (o.target === 'live') o.url ||= process.env.ACCEPT_URL;
  const output = path.resolve(ROOT, o.json), relative = path.relative(ROOT, output);
  ensure(output.endsWith('.json') && (relative.startsWith('test-results' + path.sep) || relative.startsWith('..' + path.sep)), '报告请写入 test-results/ 或项目以外的 JSON 文件，避免覆盖项目文件');
  if (o.url) {
    let u; try { u = new URL(o.url); } catch { throw new CheckError('网址无效'); }
    ensure(['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash, '网址必须是无认证、无查询参数的 HTTP 地址');
    if (o.target === 'local') ensure(['localhost', '127.0.0.1', '[::1]'].includes(u.hostname), '本地目标只允许 localhost；线上请使用 --target live');
    o.url = u.href.endsWith('/') ? u.href : `${u.href}/`;
  }
  return o;
}
export async function main(args = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(args); } catch (e) { console.error(`❌ ${reasonOf(e)}`); return 1; }
  if (options.help) {
    console.log('合格清单：node acceptance/run.mjs [--target local|live] [--url <地址>] [--live-geocode] [--strict] [--only <1,2>] [--json <路径>]\n--strict：所选项目不允许跳过；线上地址不允许跳过。默认本地离线；线上真实地址服务需加 --live-geocode；第 7 项及第 11 项的线上部分使用真实路线服务。');
    return 0;
  }
  const report = { version: 1, target: options.target, liveGeocode: options.liveGeocode, strict: options.strict, startedAt: new Date().toISOString(), checks: [] };
  let server, browser, startupError;
  try {
    try { server = await baseServer(options); browser = await launchBrowser(); }
    catch (e) { startupError = reasonOf(e); }
    console.log('合格清单｜编号｜检查｜结果');
    for (let n = 1; n <= 11; n++) {
      const row = { id: n, title: titles[n - 1], status: 'skip', reason: '未在 --only 中选择', addresses: [], redPixels: [] };
      if (options.only.includes(n)) {
        const started = Date.now(), contexts = new Set(), controller = new AbortController();
        let timer;
        try {
          ensure(!startupError, startupError || '浏览器启动失败');
          const checks = makeChecks(browser, server.url, { ...options, signal: controller.signal }, c => contexts.add(c));
          row.reason = await Promise.race([
            checks[n - 1](row),
            new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new CheckError('本项检查超时，已继续其余项目')); }, n === 1 && options.liveGeocode ? 480000 : n === 11 && options.target === 'live' ? 330000 : n === 7 && options.target === 'live' ? 100000 : budgets[n - 1]); }),
          ]);
          ensure(!options.strict || !row.addresses.some(a => a.status === 'skip'), '严格模式：地址存在跳过，验收未完成');
          row.status = 'pass';
        } catch (e) {
          row.status = e instanceof Skip && !options.strict ? 'skip' : 'fail'; row.reason = options.strict && e instanceof Skip ? `严格模式不允许跳过：${reasonOf(e)}` : reasonOf(e);
          if (row.status === 'fail') {
            for (const [i, c] of [...contexts].entries()) for (const p of c.pages()) {
              await screenshot(p, `${n}-failed-${i}`).catch(() => {});
            }
          }
        } finally {
          clearTimeout(timer); controller.abort();
          await Promise.allSettled([...contexts].map(c => c.close()));
          row.durationMs = Date.now() - started;
        }
      }
      report.checks.push(row);
      console.log(`${{ pass: '✅', fail: '❌', skip: '⏭' }[row.status]}｜${n}｜${row.title}｜${row.reason}`);
    }
  } finally {
    await browser?.close(); await server?.close();
  }
  report.finishedAt = new Date().toISOString();
  report.passed = report.checks.every(c => c.status !== 'fail');
  const out = path.resolve(ROOT, options.json); await mkdir(path.dirname(out), { recursive: true });
  const temporary = `${out}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`); await rename(temporary, out);
  console.log(report.passed ? '✅ 所有未跳过项目均通过' : '❌ 合格清单未通过，禁止发布');
  console.log(`报告：${path.relative(ROOT, out)}`);
  return report.passed ? 0 : 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch { console.error('❌ 合格清单执行失败（未输出请求详情）'); process.exitCode = 1; }
}
