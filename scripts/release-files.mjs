import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const deploy = path.join(root, 'site-deploy');
const withConfig = process.argv.includes('--with-config');
const command = process.argv[2];
const fixed = ['index.html', 'app.js', 'core.js', 'storage.js', 'viewport.js', 'style.css', 'sw.js',
  'manifest.webmanifest', 'data/osm-snapshot.json', 'data/truck-ok-roads.json', 'server.mjs',
  'package.json', 'package-lock.json', 'ACCEPTANCE.md', '.gitignore',
  'scripts/release.sh', 'scripts/install-hooks.sh', 'scripts/release-files.mjs'];
const allowed = name => fixed.includes(name) || (withConfig && name === 'config.js') ||
  /^acceptance\/(?:[a-z][a-z-]*\.(?:mjs|json)|fixtures\/geocode\/[0-9]+\.json|fixtures\/routes\/L[1-9][0-9]*\.json)$/.test(name) ||
  /^tests\/[a-z][a-z0-9.-]*\.mjs$/.test(name) ||
  /^scripts\/[a-z][a-z0-9-]*\.py$/.test(name) ||
  /^\.github\/workflows\/acceptance\.yml$/.test(name) ||
  /^vendor\/(?:leaflet\.(?:css|js)|LEAFLET-LICENSE|images\/[a-z0-9-]+\.png)$/.test(name) ||
  /^icons\/icon-(?:192|512|maskable)\.png$/.test(name);
function fail(message) { console.error(`❌ ${message}`); process.exit(1); }
function noLinks(base, relative) {
  let p = base;
  if (fs.lstatSync(base).isSymbolicLink()) fail('发布目录不得使用符号链接');
  for (const part of relative.split('/')) {
    p = path.join(p, part);
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) fail('发布文件不得经过符号链接');
  }
}
function checkChanges() {
  const raw = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: deploy, encoding: 'utf8' }).split('\0');
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i]) continue;
    const status = raw[i].slice(0, 2), name = raw[i].slice(3);
    if (!allowed(name)) fail('发布目录存在白名单之外的改动，请先单独处理');
    if (/[RC]/.test(status) && !allowed(raw[++i] || '')) fail('发布目录存在白名单之外的重命名或复制');
  }
}
function list(sourceOnly = false) {
  const files = [...fixed];
  function walk(dir) {
    if (!fs.existsSync(path.join(root, dir))) return;
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) fail('发布来源不得包含符号链接');
      if (entry.isDirectory()) walk(rel);
      else if (allowed(rel)) files.push(rel);
    }
  }
  for (const dir of ['acceptance', 'tests', 'scripts', '.github', 'vendor', 'icons']) walk(dir);
  if (withConfig) {
    noLinks(root, 'config.js');
    if (!sourceOnly) noLinks(deploy, 'config.js');
    // Compare bytes silently; never print or retain the key in a manifest/report.
    if (sourceOnly || !fs.existsSync(path.join(deploy, 'config.js')) || !fs.readFileSync(path.join(root, 'config.js')).equals(fs.readFileSync(path.join(deploy, 'config.js')))) files.push('config.js');
  }
  for (const file of files) { noLinks(root, file); if (!sourceOnly) noLinks(deploy, file); if (!fs.statSync(path.join(root, file)).isFile()) fail('发布来源缺少必需文件'); }
  return [...new Set(files)].sort();
}
function fingerprint() {
  return JSON.stringify(list(true).map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
}
function scan(files, base = root, read = file => fs.readFileSync(path.join(base, file))) {
  // Configuration is evaluated only in-process, never logged, serialized or written.
  noLinks(root, 'config.js');
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'config.js'), 'utf8'), sandbox, { timeout: 1000 });
  const key = sandbox.window.APP_CONFIG?.orsKey;
  if (typeof key !== 'string' || key.trim().length <= 20) fail('无法安全取得内置钥匙，已停止发布扫描');
  for (const file of files) {
    if (withConfig && file === 'config.js') continue;
    noLinks(base, file);
    if (read(file).includes(Buffer.from(key))) fail('待发布文件包含内置钥匙，已中止（不输出内容）');
  }
}
try {
  if (command === 'fingerprint') {
    fs.writeFileSync(process.argv[3], fingerprint(), { mode: 0o600 });
  } else if (command === 'verify-source') {
    if (fs.readFileSync(process.argv[3], 'utf8') !== fingerprint()) fail('白名单来源文件在测试后发生变化，拒绝同步，请重新测试');
  } else if (command === 'scan') {
    scan(list(true));
    console.log('✅ 待发布来源文件已完成钥匙内容扫描（含地址录制数据）');
  } else if (command === 'check' || command === 'initial') {
    checkChanges();
    if (command === 'initial') {
      try { execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: deploy, stdio: 'ignore' }); }
      catch { fail('发布仓库已有暂存改动，请先处理，避免夹带提交'); }
    }
  }
  else if (command === 'staged') {
    const manifest = new Set(fs.readFileSync(process.argv[3], 'utf8').split('\0').filter(Boolean));
    const tested = new Map(JSON.parse(fs.readFileSync(process.argv[4], 'utf8')));
    const blobs = new Map();
    for (const file of manifest) {
      const blob = execFileSync('git', ['show', `:${file}`], { cwd: deploy, maxBuffer: 100 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      if (createHash('sha256').update(blob).digest('hex') !== tested.get(file)) fail('暂存内容与测试前来源摘要不一致，拒绝提交');
      blobs.set(file, blob);
    }
    scan([...manifest], deploy, file => blobs.get(file));
    const staged = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], { cwd: deploy, encoding: 'utf8' }).split('\0').filter(Boolean);
    if (staged.some(file => !manifest.has(file))) fail('暂存区夹带了本次清单之外的文件');
  }
  else if (command === 'cache') {
    const source = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const old = fs.readFileSync(path.join(deploy, 'sw.js'), 'utf8');
    const cache = text => text.match(/\bconst\s+CACHE\s*=\s*['"]([^'"]+)['"]/)?.[1];
    if (!cache(source) || !cache(old)) fail('无法识别服务缓存版本');
    if (cache(source) === cache(old) && !process.argv.includes('--no-sw-bump')) fail('sw.js 的 CACHE 未更新，请由宿主更新后再发布');
    if (cache(source) === cache(old)) console.error('⚠ 已显式跳过服务缓存版本更新检查');
    process.stdout.write(cache(source));
  } else if (command === 'sync' || command === 'plan') {
    checkChanges();
    const files = list();
    if (command === 'plan') { console.log(`✅ 演练检查通过：将同步 ${files.length} 个白名单文件，然后暂存、提交、推送及线上验收；本次未同步。`); process.exit(0); }
    for (const file of files) { const dst = path.join(deploy, file); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(root, file), dst); }
    checkChanges();
    fs.writeFileSync(process.argv[3], files.map(f => `${f}\0`).join(''));
    console.log(`✅ 已按白名单同步 ${files.length} 个文件；未同步测试产物和钥匙文件`);
  } else fail('发布辅助命令无效');
} catch { fail('发布文件检查或同步失败（未输出文件内容）'); }
