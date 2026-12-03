import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const web = new URL('../apps/web/', import.meta.url);
const basenames = ['/', '/aceptacion-lv/', '/aceptacion-lv/recorrido/'];

test('the installed LV Ride shortcut opens Ride under each web base', async () => {
  const manifest = JSON.parse(await readFile(new URL('public/manifest.webmanifest', web), 'utf8'));
  const shortcut = manifest.shortcuts.find(({ name }) => name === 'LV Ride');
  assert.ok(shortcut, 'LV Ride shortcut is present');

  for (const basename of basenames) {
    const base = new URL(basename, 'https://portal.example.invalid');
    const manifestUrl = new URL('manifest.webmanifest', base);
    assert.equal(new URL(shortcut.url, manifestUrl).href, new URL('ride', base).href);
  }
});

test('the public booking Home link resolves under each router basename', async () => {
  const appRequire = createRequire(new URL('package.json', web));
  const { build } = createRequire(appRequire.resolve('vite'))('esbuild');
  const { createElement } = appRequire('react');
  const { renderToStaticMarkup } = appRequire('react-dom/server');
  const { Route, Routes, StaticRouter } = appRequire('react-router-dom');
  const result = await build({
    entryPoints: [fileURLToPath(new URL('src/pages/PublicBooking.tsx', web))],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
    external: ['react', 'react/*', 'react-router-dom'],
    define: { 'import.meta.env': '{}' },
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(appRequire, module, module.exports);
  const { default: PublicBooking } = module.exports;

  for (const basename of basenames) {
    const markup = renderToStaticMarkup(createElement(StaticRouter, { basename, location: `${basename}booking` },
      createElement(Routes, null, createElement(Route, { path: '/booking', element: createElement(PublicBooking) })),
    ));
    const homeHref = markup.match(/<a\b[^>]*\bhref="([^"]*)"[^>]*>← LV Transport<\/a>/)?.[1];
    assert.equal(homeHref, basename);
  }
});
