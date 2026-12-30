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

test('returns from albums to their originating catalog view', async (t) => {
  const page = await openPage(t);
  const address = (path) => {
    const url = new URL(path, web);
    url.searchParams.sort();
    return url.href;
  };
  const sources = [
    ['/', 'Fixture Album', 'Back to home'],
    ['/charts?view=albums&country=vn', 'Fixture Collection', 'Back to charts'],
    ['/genre/pop', 'Fixture Album', 'Back to genre'],
    ['/search?q=fixture', 'Fixture Album', 'Back to search'],
  ];
  for (const [source, name, back] of sources) {
    assert.equal((await page.goto(web + source)).status(), 200);
    await page.getByRole('link', { name, exact: true }).first().click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    const link = page.getByRole('link', { name: back, exact: true });
    assert.equal(address(await link.getAttribute('href')), address(source));
    await link.click();
    await page.waitForURL((url) => address(url) === address(source));
  }

  await page.goto(web + '/search?q=fixture');
  await page.locator('.artist-chip').filter({ hasText: 'Sơn Tùng Fixture' }).click();
  await page.getByLabel('Sort tracks').selectOption('recent');
  await page.waitForURL((url) => url.pathname === '/artist/501' && url.searchParams.get('sort') === 'recent');
  await page.getByRole('link', { name: 'Fixture Album', exact: true }).first().click();
  await page.getByRole('heading', { name: 'Fixture Album' }).waitFor();
  await page.getByRole('link', { name: 'Fixture Song 1', exact: true }).first().click();
  await page.getByRole('link', { name: 'Back to album' }).click();
  await page.getByRole('link', { name: 'Back to artist' }).click();
  await page.waitForURL((url) => url.pathname === '/artist/501' && url.searchParams.get('sort') === 'recent');
  await page.getByRole('link', { name: 'Back to search' }).click();
  await page.waitForURL(web + '/search?q=fixture');
});

test('shows a useful 404 with safe return links for unavailable routes', async (t) => {
  const page = await openPage(t);
  for (const [location, heading] of [
    ['/missing-path', 'Page not found'],
    ['/album/888', 'Album not found'],
    ['/artist/888', 'Artist not found'],
    ['/track/888', 'Track not found'],
    ['/radio/888', 'Song radio'],
    ['/genre/missing-genre', 'Genre not found'],
    ['/playlists/invalid-id', 'Playlist not found'],
  ]) {
    const response = await page.goto(web + location);
    assert.equal(response.status(), 404, location);
    assert.equal(new URL(page.url()).pathname, location);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    const back = await page.locator('.topbar__back').getAttribute('href');
    assert.equal((await page.request.get(new URL(back, web).href)).status(), 200, back);
  }

  await page.goto(web + '/album/601?back=%2F%2Fexample.test%2Foutside');
  assert.equal(await page.getByRole('link', { name: 'Back to home' }).getAttribute('href'), '/');
  await page.goto(web + '/album/601?from=search&q=fixture');
  assert.equal(await page.getByRole('link', { name: 'Back to search' }).getAttribute('href'), '/search?q=fixture');
});

test('refills an exhausted queue after failed prefetches and automatically plays the next preview', async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() => {
    const NativeAudio = window.Audio;
    window.Audio = function (...args) {
      const audio = new NativeAudio(...args);
      window.queueTestAudio = audio;
      return audio;
    };
  });
  const terminal = Promise.withResolvers();
  t.after(terminal.resolve);
  let lastTrackRequests = 0;
  await page.route('**/catalog/tracks/1000/related', async (route) => {
    if (++lastTrackRequests === 1) {
      await route.fulfill({ status: 503, json: { ok: false, error: 'Temporary fixture failure' },
        headers: { 'Access-Control-Allow-Origin': web } });
      return;
    }
    await terminal.promise;
    await route.continue();
  });

  async function finishPreview() {
    await page.waitForFunction(() => !window.queueTestAudio?.paused && Number.isFinite(window.queueTestAudio?.duration));
    await page.evaluate(() => { window.queueTestAudio.playbackRate = 16; });
  }
  await page.goto(`${web}/search`);
  await page.getByRole('combobox', { name: 'Search songs and artists' }).fill('fixture');
  const player = page.locator('.player');
  const firstPrefetch = page.waitForResponse(`${api}/catalog/tracks/1000/related`);
  await page.getByRole('option', { name: /Play preview: Fixture Song 1 by/ }).click();
  assert.equal((await firstPrefetch).status(), 503);
  await player.getByRole('button', { name: 'Open queue' }).click();
  const queue = page.getByRole('dialog', { name: 'Queue' });
  await queue.getByText('No tracks queued.').waitFor();

  const [refillRequest] = await Promise.all([
    page.waitForRequest(`${api}/catalog/tracks/1000/related`), finishPreview(),
  ]);
  assert.equal(refillRequest.method(), 'POST');
  assert.deepEqual(refillRequest.postDataJSON(), { excludedIds: ['1000'], recentArtistIds: ['501'] });
  await queue.getByText('Finding related songs…').waitFor();
  terminal.resolve();
  await player.getByText('Fixture Discovery 1', { exact: true }).waitFor();
  await player.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.waitForFunction(() => !window.queueTestAudio.paused && window.queueTestAudio.currentTime < 5);
  await queue.getByText('Fixture Discovery 2', { exact: true }).waitFor();
  assert.equal(lastTrackRequests, 2);
});

test('preserves explicit album playback order before automatic recommendations', async (t) => {
  const page = await openPage(t);
  await page.goto(`${web}/album/601`);
  await page.locator('.track-list [data-play-button][data-track-id="1000"]').click();
  const player = page.locator('.player');
  await player.getByRole('button', { name: 'Open queue' }).click();
  const queue = page.getByRole('dialog', { name: 'Queue' });
  await queue.locator('.queue-row').first().getByText('Fixture Song 2', { exact: true }).waitFor();
  assert.equal(await queue.getByText('Fixture Discovery 1', { exact: true }).count(), 0);
  await player.getByRole('button', { name: 'Next track' }).click();
  await player.getByText('Fixture Song 2', { exact: true }).waitFor();
});

test('fills the queue from a song, changes artwork cleanly and opens radio and compact controls', async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() => { Object.defineProperty(window, 'documentPictureInPicture', { value: undefined }); });
  let finishImage;
  const imagePending = new Promise((resolve) => { finishImage = resolve; });
  t.after(finishImage);
  await page.route('**/fixture/cover.png?song=1101', async (route) => {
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
  await queue.getByText('Fixture Discovery 1', { exact: true }).waitFor();
  assert.equal(await queue.locator('.queue-row').first().getByText('Fixture Discovery 1', { exact: true }).count(), 1);
  await queue.getByLabel('More options for Fixture Discovery 1', { exact: true }).click();
  const radio = new URL(await queue.getByRole('link', { name: 'Go to song radio' }).getAttribute('href'), web);
  assert.equal(radio.pathname, '/radio/1100');
  assert.equal(radio.searchParams.get('back'), '/radio/1000');
  const album = new URL(await queue.getByRole('link', { name: 'Go to album' }).getAttribute('href'), web);
  assert.equal(album.pathname, '/album/601');
  assert.equal(album.searchParams.get('back'), '/radio/1000');
  await queue.getByRole('button', { name: 'Remove from queue' }).click();
  assert.equal(await queue.getByText('Fixture Discovery 1', { exact: true }).count(), 0);
  await queue.getByRole('button', { name: 'Close queue' }).click();
  await player.getByRole('button', { name: 'Next track' }).click();
  await player.getByText('Fixture Discovery 2', { exact: true }).waitFor();
  const art = player.locator('.player__art img');
  assert.match(await art.getAttribute('src'), /song=1101/);
  assert.equal(await art.getAttribute('data-loaded'), 'false');
  finishImage();
  await player.locator('.player__art img[data-loaded="true"]').waitFor();
  const barGeometry = () => player.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const gutter = parseFloat(getComputedStyle(document.querySelector('.app-shell')).paddingLeft);
    return {
      left: Math.round(bounds.left),
      right: Math.round(innerWidth - bounds.right),
      gutter: Math.round(gutter),
      height: Math.round(bounds.height),
      minHeight: parseFloat(style.minHeight),
      bottomGap: Math.round(innerHeight - bounds.bottom),
      upperCorners: [style.borderTopLeftRadius, style.borderTopRightRadius],
      lowerCorners: [style.borderBottomLeftRadius, style.borderBottomRightRadius],
    };
  });
  const desktopBar = await barGeometry();
  assert.equal(desktopBar.left, desktopBar.gutter);
  assert.equal(desktopBar.right, desktopBar.gutter);
  assert.equal(desktopBar.height, 94);
  assert.equal(desktopBar.bottomGap, 0);
  assert.deepEqual(desktopBar.upperCorners, ['24px', '24px']);
  assert.deepEqual(desktopBar.lowerCorners, ['0px', '0px']);
  await player.getByRole('button', { name: 'Open miniplayer' }).click();
  await page.locator('.player--mini').waitFor();
  await player.getByRole('button', { name: 'Restore player' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileBar = await barGeometry();
  assert.equal(mobileBar.left, mobileBar.gutter);
  assert.equal(mobileBar.right, mobileBar.gutter);
  assert.equal(mobileBar.minHeight, 135);
  assert.ok(mobileBar.height >= mobileBar.minHeight);
  assert.equal(mobileBar.bottomGap, 0);
  assert.deepEqual(mobileBar.upperCorners, desktopBar.upperCorners);
  assert.deepEqual(mobileBar.lowerCorners, desktopBar.lowerCorners);
  await player.getByRole('button', { name: 'Enter fullscreen' }).click();
  await page.locator('.player--expanded').waitFor();
  await player.getByRole('button', { name: 'Exit fullscreen' }).click();
  await page.locator('.player--expanded').waitFor({ state: 'hidden' });
});

test('opens only one track options menu without shifting the queue and saves the current song', async (t) => {
  const page = await openPage(t);
  const credentials = { email: 'player-options@example.test', password: 'browser-password-2026' };
  assert.equal((await page.request.post(`${api}/auth/signup`, {
    data: { ...credentials, displayName: 'Player Listener' },
  })).status(), 201);
  assert.equal((await page.request.post(`${web}/api/auth/login`, { data: credentials })).status(), 200);
  assert.equal((await page.request.post(`${web}/api/me/playlists`, {
    data: { name: 'Player favorites', track: { trackId: '1001', title: 'Fixture Song 2', artistId: '501', artistName: 'Sơn Tùng Fixture' } },
  })).status(), 201);

  await page.goto(`${web}/charts?country=vn`);
  await page.locator('[data-play-button][data-track-id="1000"]').first().click();
  const player = page.locator('.player');
  await player.getByRole('button', { name: 'Pause', exact: true }).click();
  await player.getByRole('button', { name: 'Open queue' }).click();
  const queue = page.getByRole('dialog', { name: 'Queue' });
  const second = queue.getByRole('button', { name: 'More options for Fixture Discovery 1', exact: true });
  const third = queue.getByRole('button', { name: 'More options for Fixture Discovery 2', exact: true });
  const secondMenu = queue.getByRole('group', { name: 'Actions for Fixture Discovery 1' });
  const thirdMenu = queue.getByRole('group', { name: 'Actions for Fixture Discovery 2' });
  await third.waitFor();
  assert.equal(await queue.locator('.queue-row').first().getByText('Fixture Discovery 1', { exact: true }).count(), 1);
  const thirdRow = third.locator('xpath=..');
  const rowBefore = await thirdRow.boundingBox();
  await second.click();
  await secondMenu.waitFor();
  assert.deepEqual(await thirdRow.boundingBox(), rowBefore);
  assert.equal(await secondMenu.getByRole('button', { name: 'Remove from queue' }).count(), 1);
  await third.click();
  await thirdMenu.waitFor();
  await secondMenu.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await thirdMenu.waitFor({ state: 'hidden' });
  assert.equal(await queue.isVisible(), true);

  await second.click();
  await secondMenu.waitFor();
  const current = player.getByRole('button', { name: 'More options for Fixture Song 1', exact: true });
  const currentMenu = player.getByRole('group', { name: 'Actions for Fixture Song 1' });
  await current.click();
  await currentMenu.waitFor();
  await secondMenu.waitFor({ state: 'hidden' });
  assert.equal(await currentMenu.getByRole('button', { name: 'Remove from queue' }).count(), 0);
  assert.ok((await currentMenu.getByRole('link', { name: 'View credits' }).getAttribute('href')).endsWith('#credits'));
  const [saved] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/me/favorites'
      && response.request().method() === 'POST'),
    currentMenu.getByRole('button', { name: 'Add to favorite songs' }).click(),
  ]);
  assert.equal(saved.status(), 201);
  assert.equal(saved.request().postDataJSON().trackId, '1000');

  await queue.getByRole('button', { name: 'Close queue' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await current.click();
  await currentMenu.waitFor();
  const [menuBounds, buttonBounds] = await Promise.all([currentMenu.boundingBox(), current.boundingBox()]);
  assert.ok(menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 390);
  assert.ok(menuBounds.y >= 0 && menuBounds.y + menuBounds.height <= buttonBounds.y);
  await currentMenu.getByRole('button', { name: 'Add to playlist' }).click();
  await currentMenu.waitFor({ state: 'hidden' });
  const picker = page.locator('.atp-modal');
  await picker.getByText(/Fixture Song 1/).waitFor();
  await picker.getByRole('button', { name: /^Player favorites/ }).click();
  await picker.getByText('Added ✓').waitFor();
});

test('reveals long queue titles without horizontal scrolling', async (t) => {
  const page = await openPage(t);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const longTitle = 'Fixture Song 2 with a deliberately long title that does not fit in either of the available queue cards';
  await page.route('**/catalog/tracks/1000/related', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.tracks[0].title = longTitle;
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${web}/search`);
  await page.getByRole('combobox', { name: 'Search songs and artists' }).fill('fixture');
  await page.getByRole('option', { name: /Play preview: Fixture Song 1 by/ }).click();

  const next = page.getByRole('region', { name: 'Next in queue' });
  const button = next.locator('.queue-row__play');
  const title = next.locator('.queue-track-title');
  await title.getByText(longTitle, { exact: true }).waitFor();
  assert.equal(await title.evaluate((element) => getComputedStyle(element).textOverflow), 'ellipsis');
  const initialWidth = await button.evaluate((element) => element.clientWidth);
  await button.hover();
  await page.waitForFunction(() =>
    document.querySelector('.np__card .queue-track-title > span')?.getAnimations().length > 0);

  const motion = await title.locator('span').evaluate((text) => {
    const animation = text.getAnimations()[0];
    const { duration, iterations } = animation.effect.getTiming();
    animation.pause();
    const offsetAt = (progress) => {
      animation.currentTime = Number(duration) * progress;
      return new DOMMatrixReadOnly(getComputedStyle(text).transform).m41;
    };
    return {
      iterations,
      endOffset: offsetAt(0.7),
      restartedOffset: offsetAt(1),
      overflow: Math.ceil(text.getBoundingClientRect().width - text.parentElement.getBoundingClientRect().width),
    };
  });
  assert.equal(motion.iterations, Infinity);
  assert.equal(motion.endOffset, -motion.overflow);
  assert.equal(motion.restartedOffset, 0);
  assert.equal(await button.evaluate((element) => element.scrollWidth), initialWidth);

  await next.getByRole('button', { name: 'View queue' }).click();
  const queue = page.getByRole('dialog', { name: 'Queue' });
  await queue.locator('.queue-row__play').filter({ hasText: longTitle }).hover();
  const nextTitle = queue.locator('.queue-track-title').filter({ hasText: longTitle });
  assert.equal(await nextTitle.locator('span').evaluate((text) => getComputedStyle(text).animationName), 'queue-title-reveal');
  assert.equal(await queue.evaluate((element) => element.scrollWidth - element.clientWidth), 0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await nextTitle.evaluate((element) => getComputedStyle(element).textOverflow), 'ellipsis');
  assert.equal(await nextTitle.locator('span').evaluate((text) => text.getAnimations().length), 0);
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
