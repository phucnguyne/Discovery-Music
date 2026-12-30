import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const webPort = process.env.BROWSER_WEB_PORT ?? '4421';
const apiPort = process.env.BROWSER_API_PORT ?? '4422';
const web = `http://127.0.0.1:${webPort}`;
const api = `http://127.0.0.1:${apiPort}`;
const env = {
  ...process.env,
  ASTRO_DEPLOY_TARGET: 'node',
  ASTRO_TELEMETRY_DISABLED: '1',
  DATABASE_URL: '',
  UPSTASH_REDIS_REST_URL: '',
  UPSTASH_REDIS_REST_TOKEN: '',
  PUBLIC_API_BASE_URL: api,
  INTERNAL_API_BASE_URL: api,
  WEB_ORIGIN: web,
  VERCEL_ENV: '',
  JWT_SECRET: 'browser-fixture-only',
  HOST: '127.0.0.1',
};
const servers = [];
let temp;
let browser;

function startServer(args, options) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const server = { child, logs: '' };
  const append = (chunk) => { server.logs = (server.logs + chunk.toString()).slice(-3000); };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  servers.push(server);
  return server;
}

async function waitForServer(url, server) {
  for (let attempt = 0; attempt < 160 && server.child.exitCode === null; attempt++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {
      // The expected port is still starting.
    }
    await delay(125);
  }
  assert.fail(`Fixture server unavailable at ${url}\n${server.logs}`);
}

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'discovery-browser-'));
  execFileSync('pnpm', ['--filter', '@music/web', 'build'], { env, stdio: 'inherit', timeout: 90_000 });
  const apiServer = startServer(['--import', 'tsx', 'tests/browser-fixture.mjs'], {
    cwd: 'apps/api',
    env: { ...env, NODE_ENV: 'test', PORT: apiPort, PGLITE_DATA_DIR: join(temp, 'db') },
  });
  await waitForServer(`${api}/ready`, apiServer);
  const webServer = startServer(['apps/web/dist/server/entry.mjs'], { env: { ...env, PORT: webPort, NODE_ENV: 'production' } });
  await waitForServer(`${web}/login`, webServer);
  browser = await chromium.launch({ executablePath: process.env.BROWSER_CHROMIUM_EXECUTABLE });
});

after(async () => {
  await browser?.close();
  await Promise.all(servers.map(async ({ child }) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }));
  if (temp) await rm(temp, { recursive: true, force: true });
});

async function openPage(t) {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  t.after(() => page.close());
  await page.route('**/*', (route) => {
    const url = route.request().url();
    return url.startsWith(web + '/') || url.startsWith(api + '/') ? route.continue() : route.abort();
  });
  return page;
}

test('home recovers slow catalog sections on the first visit without reloading', async (t) => {
  const page = await openPage(t);
  let trendingAttempts = 0;
  let documentLoads = 0;
  page.on('request', (request) => {
    if (request.resourceType() === 'document' && request.url() === web + '/') documentLoads++;
  });
  await page.route('**/home/catalog?section=tracks', (route) => {
    trendingAttempts++;
    return trendingAttempts === 1 ? route.fulfill({ status: 503 }) : route.continue();
  });
  assert.equal((await page.request.post(`${api}/fixture/slow-home`)).status(), 204);

  const home = await page.goto(web + '/');
  assert.equal(home.status(), 200);
  assert.equal(home.headers()['cache-control'], 'no-store');
  const initialHtml = await home.text();
  assert.match(initialHtml, /<home-catalog-panel data-section="tracks"/);
  assert.match(initialHtml, /<home-catalog-panel data-section="albums"/);
  const albums = page.locator('[data-home-catalog-content="albums"]');
  const trending = page.locator('[data-home-catalog-content="tracks"]');
  await albums.getByRole('link', { name: 'Fixture Album', exact: true }).waitFor();
  await trending.getByRole('link', { name: 'Fixture Song 1', exact: true }).waitFor();
  assert.equal(documentLoads, 1);
  assert.equal(trendingAttempts, 2);
  assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).count(), 0);

  const warm = await page.request.get(web + '/');
  assert.equal(warm.status(), 200);
  assert.match(warm.headers()['cache-control'], /s-maxage=/);
  assert.doesNotMatch(await warm.text(), /<home-catalog-panel /);
});

test('anonymous charts skip favorites and support pagination', async (t) => {
  const page = await openPage(t);
  const accountRequests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) accountRequests.push(path);
  });
  const response = await page.goto(`${web}/charts?country=vn`);
  const originResponse = await fetch(`${api}/catalog/charts/rankings?kind=songs&country=vn&offset=0`);
  for (const header of ['x-catalog-source-fetched-at', 'x-catalog-fresh-until']) {
    assert.ok(response.headers()[header]);
    assert.equal(response.headers()[header], originResponse.headers.get(header));
  }
  await page.locator('.account-menu__link').waitFor();
  await page.getByRole('link', { name: 'Load more songs' }).click();
  await page.getByText('Fixture Song 25', { exact: true }).waitFor();
  assert.deepEqual(accountRequests, ['/api/auth/me']);
});

test('genre displays catalog songs without fetching listening rankings', async (t) => {
  const page = await openPage(t);
  const rankingRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/catalog/genres/pop/tracks')) rankingRequests.push(request.url());
  });
  await page.goto(`${web}/genre/pop`);
  const tracks = page.locator('[data-deferred-tracks]');
  await tracks.getByRole('button', { name: 'Load more songs' }).waitFor();
  await tracks.getByRole('link', { name: 'Fixture Song 1', exact: true }).waitFor();
  assert.equal(await page.getByRole('navigation', { name: 'Listening period' }).count(), 0);
  assert.deepEqual(rankingRequests, []);
});

test('logs in, creates a playlist and shows saved favorites after Astro navigation', async (t) => {
  const page = await openPage(t);
  const credentials = { email: 'browser@example.test', password: 'browser-password-2026' };
  const created = await fetch(`${api}/auth/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...credentials, displayName: 'Browser Listener' }),
  });
  assert.equal(created.status, 201);
  await page.goto(`${web}/login`);
  await page.getByLabel('Email').fill(credentials.email);
  await page.getByLabel('Password', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(`${web}/`);
  await page.getByRole('button', { name: 'Open account menu for Browser Listener' }).waitFor();

  const meRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/auth/me') meRequests.push(request.url());
  });
  const nav = page.getByRole('navigation', { name: 'Primary' });
  const firstTrack = { trackId: '1001', title: 'Fixture Song 2', artistId: '501', artistName: 'Sơn Tùng Fixture' };
  for (let i = 1; i <= 21; i++) {
    const response = await page.request.post(`${web}/api/me/playlists`, { data: { name: `Fixture playlist ${i}`, track: firstTrack } });
    assert.equal(response.status(), 201);
  }
  await nav.getByRole('link', { name: 'Playlists' }).click();
  assert.equal(await page.getByRole('link', { name: /^Fixture playlist 1\b/ }).count(), 0);
  await page.getByRole('button', { name: 'Load more playlists' }).click();
  await page.getByRole('link', { name: /^Fixture playlist 1\b/ }).waitFor();
  await page.getByPlaceholder('New playlist name').fill('Local browser playlist');
  assert.equal(await page.getByRole('button', { name: 'Create playlist', exact: true }).isDisabled(), true);
  await page.getByRole('searchbox', { name: 'Search for a first song' }).fill('fixture');
  await page.getByRole('button', { name: 'Find song' }).click();
  await page.getByRole('combobox', { name: 'First song', exact: true }).selectOption('1000');
  await page.getByRole('button', { name: 'Create playlist', exact: true }).click();
  await page.getByRole('link', { name: /Local browser playlist/ }).waitFor();
  await nav.getByRole('link', { name: 'Charts' }).click();
  const heart = page.locator('[data-favorite-button][data-track-id="1000"]').first();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const slowWrite = async (route) => {
    if (route.request().method() === 'POST') await gate.promise;
    await route.continue();
  };
  await page.route('**/api/me/favorites', slowWrite);
  const removed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/me/favorites/1000'
    && response.request().method() === 'DELETE' && response.ok());
  await heart.click();
  assert.equal(await heart.getAttribute('aria-pressed'), 'true');
  await heart.click();
  assert.equal(await heart.getAttribute('aria-pressed'), 'false');
  gate.resolve();
  await removed;
  await page.unroute('**/api/me/favorites', slowWrite);
  const saved = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/me/favorites'
    && response.request().method() === 'POST' && response.ok());
  await heart.click();
  await saved;
  await nav.getByRole('link', { name: 'Favorite songs' }).click();
  await page.getByText('Fixture Song 1', { exact: true }).waitFor();
  const checked = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/me/favorites/check' && response.ok());
  await nav.getByRole('link', { name: 'Charts' }).click();
  await checked;
  await page.locator('[data-favorite-button][data-track-id="1000"][aria-pressed="true"]').first().waitFor();
  await page.locator('[data-add-to-playlist-button][data-track-id="1000"]').first().click();
  const picker = page.locator('.atp-modal');
  await picker.getByRole('button', { name: 'Load more playlists' }).click();
  await picker.getByRole('button', { name: /^Fixture playlist 1\b/ }).click();
  await picker.getByText('Added ✓').waitFor();
  assert.equal(meRequests.length, 0);
});

test('uploads an avatar and removes a song from personal listening history', async (t) => {
  const page = await openPage(t);
  const credentials = { email: 'profile-browser@example.test', password: 'browser-password-2026', displayName: 'Profile Listener' };
  assert.equal((await page.request.post(`${web}/api/auth/signup`, { data: credentials })).status(), 201);
  await page.goto(`${web}/account`);
  await page.getByLabel('Upload a photo').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMQmNAARAwQCgAdzgSBHWZqAwAAAABJRU5ErkJggg==', 'base64'),
  });
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.getByText('Saved.', { exact: true }).waitFor();
  await page.getByRole('link', { name: /View profile/ }).click();
  assert.match(await page.locator('.profile-hero__avatar img').getAttribute('src'), /^data:image\/jpeg;base64,/);

  const listen = { trackId: '1000', title: 'Fixture Song 1', artistId: '501', artistName: 'Sơn Tùng Fixture' };
  assert.equal((await page.request.post(`${web}/api/me/listening-events`, { data: listen })).status(), 201);
  await page.getByRole('link', { name: /Your most played/ }).click();
  await page.getByText('1 play', { exact: true }).waitFor();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Recently played' }).click();
  await page.getByRole('button', { name: 'Remove Fixture Song 1 from recently played' }).click();
  await page.getByText(/Nothing played yet/).waitFor();
});

test('fills the queue from a song, changes artwork cleanly and opens radio and compact controls', async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() => { Object.defineProperty(window, 'documentPictureInPicture', { value: undefined }); });
  let finishImage;
  const imagePending = new Promise((resolve) => { finishImage = resolve; });
  t.after(finishImage);
  await page.route('**/fixture/cover.png?song=1002', async (route) => {
    await imagePending;
    await route.continue();
  });
  await page.goto(`${web}/radio/1000`);
  await page.getByRole('heading', { name: 'Fixture Song 1 radio' }).waitFor();
  const start = page.getByRole('region', { name: 'Songs in this radio' }).locator('[data-play-button][data-track-id="1000"]');
  // Start from one searched preview so related tracks must come from the API.
  const search = page.getByRole('combobox', { name: 'Search songs and artists' });
  await start.waitFor();
  await search.fill('fixture');
  const suggestion = page.getByRole('option', { name: /Play preview: Fixture Song 1 by/ });
  const related = page.waitForResponse((response) => new URL(response.url()).pathname === '/catalog/tracks/1000/related');
  await suggestion.click();
  assert.equal((await related).status(), 200);
  const player = page.locator('.player');
  await player.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.getByRole('region', { name: 'Next in queue' }).waitFor();
  await player.getByRole('button', { name: 'Open queue' }).click();
  const queue = page.getByRole('dialog', { name: 'Queue' });
  await queue.getByText('Fixture Song 6', { exact: true }).waitFor();
  await queue.getByLabel('More options for Fixture Song 2', { exact: true }).click();
  assert.equal(await queue.getByRole('link', { name: 'Go to song radio' }).getAttribute('href'), '/radio/1001');
  assert.equal(await queue.getByRole('link', { name: 'Go to album' }).getAttribute('href'), '/album/601');
  await queue.getByRole('button', { name: 'Remove from queue' }).click();
  assert.equal(await queue.getByText('Fixture Song 2', { exact: true }).count(), 0);
  await queue.getByRole('button', { name: 'Close queue' }).click();
  await player.getByRole('button', { name: 'Next track' }).click();
  await player.getByText('Fixture Song 3', { exact: true }).waitFor();
  const art = player.locator('.player__art img');
  assert.match(await art.getAttribute('src'), /song=1002/);
  assert.equal(await art.getAttribute('data-loaded'), 'false');
  finishImage();
  await player.locator('.player__art img[data-loaded="true"]').waitFor();
  await player.getByRole('button', { name: 'Open miniplayer' }).click();
  await page.locator('.player--mini').waitFor();
  await player.getByRole('button', { name: 'Restore player' }).click();
  await player.getByRole('button', { name: 'Enter fullscreen' }).click();
  await page.locator('.player--expanded').waitFor();
  await player.getByRole('button', { name: 'Exit fullscreen' }).click();
  await page.locator('.player--expanded').waitFor({ state: 'hidden' });
});

test('remembers completed searches on this browser and clears them', async (t) => {
  const page = await openPage(t);
  await page.goto(`${web}/search`);
  const input = page.getByRole('combobox', { name: 'Search songs and artists' });
  await input.fill('Sơn Tùng');
  await input.press('Enter');
  await page.waitForURL(/\/search\?q=/);
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  const recent = page.getByRole('listbox', { name: 'Recent searches' });
  await recent.getByRole('option', { name: 'Sơn Tùng' }).waitFor();
  await page.getByRole('button', { name: 'Clear all searches' }).click();
  await recent.waitFor({ state: 'hidden' });
  await page.reload();
  await input.focus();
  assert.equal(await recent.count(), 0);
});

test('honors an early Play click, keeps seek time when paused and preserves the player', async (t) => {
  const page = await openPage(t);
  let releaseScripts;
  const allowScripts = new Promise((resolve) => { releaseScripts = resolve; });
  t.after(releaseScripts);
  await page.route('**/_astro/**', async (route) => {
    if (route.request().resourceType() === 'script') await allowScripts;
    await route.continue();
  });
  await page.goto(`${web}/charts?country=vn`, { waitUntil: 'commit' });
  const play = page.locator('[data-play-button][data-track-id="1000"]').first();
  await play.click();
  assert.equal(await play.getAttribute('data-early-play'), '');
  releaseScripts();

  const player = page.locator('.player');
  await player.getByText('Fixture Song 1', { exact: true }).waitFor();
  const seek = player.getByRole('slider', { name: 'Seek' });
  await page.waitForFunction(() => Number(document.querySelector('.player__range')?.value) >= 0.5);
  await player.getByRole('button', { name: 'Pause', exact: true }).click();
  const paused = Number(await seek.inputValue());
  assert.ok(paused >= 0.5);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Search' }).click();
  await page.waitForURL(`${web}/search`);
  assert.equal(Number(await seek.inputValue()), paused);
  await player.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction((time) => Number(document.querySelector('.player__range')?.value) > time, paused);
});

test('shares artwork with search results and recovers artist tracks through Newest first', async (t) => {
  const page = await openPage(t);
  const artworkRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/catalog/artists/artwork') artworkRequests.push(request.url());
  });
  await page.goto(`${web}/search`);
  const input = page.getByRole('combobox', { name: 'Search songs and artists' });
  await input.fill('Sơn Tùng');
  await page.getByRole('option', { name: 'Sơn Tùng Fixture', exact: true }).locator('img').waitFor();
  assert.equal(await page.getByRole('option', { name: 'Sơn Tùng Demo', exact: true }).locator('img').count(), 0);
  await input.press('Enter');
  const withCover = page.locator('.artist-chip').filter({ hasText: 'Sơn Tùng Fixture' });
  const noCover = page.locator('.artist-chip').filter({ hasText: 'Sơn Tùng Demo' });
  await withCover.locator('img').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.artist-chip img')].some((img) => img.naturalWidth > 0));
  assert.equal(await noCover.locator('.artist-chip__avatar').textContent().then((value) => value.trim()), 'S');
  assert.equal(artworkRequests.length, 1);

  await withCover.click();
  await page.getByRole('heading', { name: 'Sơn Tùng Fixture' }).waitFor();
  await page.getByText('Fixture Album', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  await page.getByLabel('Sort tracks').selectOption({ label: 'Newest first' });
  await page.getByText('Fixture Song 25', { exact: true }).waitFor();
});
