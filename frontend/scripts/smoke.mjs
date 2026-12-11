// Headless Chrome smoke test: loads the replay fixture and screenshots each frame of interest.
// Usage: (dev server running on :5173)  node scripts/smoke.mjs [chrome-path]
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fixture = '/@fs' + path.join(root, 'tests/fixtures/protocol_schema_fixture.json');
const out = path.join(root, '.smoke'); fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: chrome, headless: 'new',
  args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(`http://localhost:5173/?replay=${encodeURIComponent(fixture)}&replay_fps=0.0001`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ro && window.__ro.length > 0, { timeout: 15000 });
const n = await page.evaluate(() => window.__ro.length);
console.log('messages loaded:', n);
const names = ['pad_liftoff', 'ascent', 'high_atmo', 'station_tether_oracle', 'blackhole_far', 'blackhole_close', 'landing', 'landed', 'crashed'];
for (let i = 1; i < n; i++) {
  await page.evaluate((k) => window.__ro.seek(k), i);
  if (i === 7) await page.evaluate(() => window.__ro.toggleMath());
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: path.join(out, `${String(i).padStart(2, '0')}_${names[i - 1] ?? 'f'}.png`) });
}
console.log('frames delivered:', await page.evaluate(() => window.__ro.frames));
console.log('console errors/warnings:', errors.length ? '\n' + errors.join('\n') : 'none');
await browser.close();
process.exit(errors.some((e) => e.startsWith('[pageerror]') || e.includes('[error]')) ? 1 : 0);
