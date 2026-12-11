// Loads the page with no backend running and screenshots the LINK LOST overlay.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = await puppeteer.launch({ executablePath: process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new',
  args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--no-sandbox'], defaultViewport: { width: 1280, height: 720 } });
const page = await browser.newPage();
await page.goto('http://localhost:5173/', { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 2500));
const on = await page.evaluate(() => document.getElementById('link').classList.contains('on'));
console.log('link overlay visible:', on);
await page.screenshot({ path: path.join(root, '.smoke', 'link_lost.png') });
await browser.close();
