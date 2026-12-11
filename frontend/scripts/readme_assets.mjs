// Renders the README artwork from docs/assets/src/*.html to PNG (2x) with headless Chrome.
// Usage (from frontend/):  node scripts/readme_assets.mjs [chrome-path]
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = path.join(root, 'docs/assets/src');
const out = path.join(root, 'docs/assets');
const chrome = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const jobs = [['banner.html', 'banner.png'], ['architecture.html', 'architecture.png']];

const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox'] });
try {
  for (const [html, png] of jobs) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1800, height: 1400, deviceScaleFactor: 2 });
    await page.goto(pathToFileURL(path.join(src, html)).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await new Promise((r) => setTimeout(r, 300));
    const el = await page.$('#canvas');
    await el.screenshot({ path: path.join(out, png) });
    console.log(`${html} -> docs/assets/${png}`);
    await page.close();
  }
} finally {
  await browser.close();
}
