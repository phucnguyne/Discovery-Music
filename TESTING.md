# Discovery Music — QA & Testing

[Scope](#scope) · [Test strategy](#test-strategy) · [Test cases](#test-cases) · [Run locally](#run-locally) · [CI and release checks](#ci-and-release-checks) · [Results](#results)

## Scope

- **Application** — Guests can browse the catalog, search, view charts and play previews. Signed-in listeners can manage favorites, playlists, listening history and their account.
- **Stack** — Astro and React on the web, Hono and Drizzle in the API, PostgreSQL in production, PGlite in local fixtures, optional Upstash Redis, Apple/iTunes metadata, and ReccoBeats track descriptors for Next Up. The web and API deploy separately on Vercel.
- **In scope** — The catalog, storefronts, preview playback and queue, session and permissions, favorites, playlists, avatar, history, error handling, cache behavior, and Chromium desktop and narrow viewport layouts. Search fixtures include Vietnamese diacritics with an English UI.
- **Out of scope for this run** — Physical-device and assistive-technology audits, other browser engines, real Apple preview availability, live cache latency, and live account mutations. Queue similarity compares tempo, energy, valence, danceability, acousticness and instrumentalness. Direct note-by-note melody comparison is outside this scoring model.

## Test strategy

| Type | What to check | Runner and dependencies | When it runs |
| --- | --- | --- | --- |
| Unit | Next Up acoustic distance and genre fallback, artist tie-breaking, exclusions, sparse pools and input validation | Node test runner and `tsx`, with in-memory track objects and feature values | Local and CI |
| UI component, UX and accessibility | Search history, error messages, player layout, overflow, menu exclusivity, Escape, accessible names, queue continuity | Playwright on the built Astro app with a local fixture API | Local and CI |
| API and contract | Status, JSON shape, cache headers, storefront validation, authorization, transient failures | Hono handler requests, PGlite, controlled Apple responses | Local and CI |
| Integration | Migrations, session revocation, database persistence, grouped playlist counts, retry and cache behavior | Node test runner, disposable PGlite, provider and Redis fixtures | Local and CI |
| Browser smoke | Search, catalog routes, 404 recovery and basic playback | Playwright and local API | Local and CI |
| End-to-end | Login, save and retrieve a favorite, create or modify a playlist, remove history, play through an exhausted queue | Chromium, built Astro web, running Hono API and migrated PGlite | Local and CI |
| Compatibility | Desktop and narrow viewport, overflowing labels, compact player | Chromium viewport emulation; separate manual cases for other platforms | Local and CI for Chromium; manual for other platforms |
| Release and performance | Web and API HTTP smoke, readiness, deployed revision, cache and route latency | Root smoke suite, Vercel deployment checks and timed HTTP requests | On demand and after an authorized deployment |

### Environment and test data

| Environment | Build and URL | Database and external dependencies | Notes |
| --- | --- | --- | --- |
| Local browser QA | `dev` working tree based on `62d0432`, web `http://127.0.0.1:4521`, API `http://127.0.0.1:4522` | Temporary migrated PGlite. The fixture returns Apple metadata and a silent 30-second WAV. | Ubuntu 26.04.1 LTS x86-64, Node 22.24.0, Google Chrome 158.0.8127.107. Chromium uses 1280×720 by default and 390×844 for narrow layout checks. |
| Local API QA | Same working tree, in-process Hono requests | A fresh PGlite database migrates twice. Apple and ReccoBeats responses and Redis scenarios are controlled by tests. | The runner uses a temporary working directory to avoid loading workspace `.env` files. |
| Local PostgreSQL QA | Same working tree, localhost port 45432 during the run | Disposable PostgreSQL 16.16 initialized for the migration check | The temporary PostgreSQL server was stopped after both migration runs. |
| GitHub Actions | Pull requests and `main` pushes on `ubuntu-latest` with Node 22 | Disposable PGlite and PostgreSQL 16 service; Playwright's Chromium | [`CI` workflow](.github/workflows/ci.yml). Record the workflow run and commit SHA for release evidence. |
| Vercel production | [Web](https://discovery-music-web.vercel.app/) and [API](https://discovery-music-api.vercel.app/) | Configured PostgreSQL, optional Redis and live Apple metadata | Run public read-only smoke checks and record the deployed SHA. Use a dedicated account for any approved production write flow. |

The fixtures include guest and signed-in sessions, isolated test accounts, Vietnam and US storefronts, a 25-song single-artist catalog, and matching-genre previews by six other artists. Tests cover valid records, missing metadata, empty results, provider `503` responses and delayed resources. The API and browser suites tear down temporary databases and browser/server processes. Narrow viewport checks emulate layout on desktop Chromium; physical touch and rotation are separate cases.

## Test cases

### Functional, API, and integration cases

| ID | Type | Preconditions | Steps | Expected result | Source or method |
| --- | --- | --- | --- | --- | --- |
| UNIT-01 | Unit | Numeric IDs and storefront rules are loaded | Try valid IDs, invalid IDs, unsupported storefronts and out-of-range offsets. | Valid inputs parse; invalid values are rejected. | [Unit suite](apps/api/tests/queue-recommendations.unit.mjs) |
| UNIT-02 | Unit | Seed, recent artists, features and excluded IDs are supplied | Compare candidates with opposite title labels and acoustic measurements, then repeat with sparse or missing metadata. | Measured similarity leads the ranking and distant tracks are filtered. Without feature matches, the catalog fallback is limited to the same genre. Excluded IDs stay out of the queue. | [Unit suite](apps/api/tests/queue-recommendations.unit.mjs) |
| FUNC-01 | Functional | Test account exists | Log in, update profile, upload an avatar and change password. Try old access and refresh sessions. | Profile changes persist, avatar is visible and the old sessions are revoked. The user can sign in with the new password. | [API suite](apps/api/tests/integration.test.mjs), [browser suite](tests/browser.test.mjs) |
| API-01 | API and permissions | Guest and authenticated sessions | Read a private library route with both sessions and with a second listener's session. | Guest receives `401`. Each signed-in user reads their own data. | [API suite](apps/api/tests/integration.test.mjs) |
| API-02 | API and contract | Storefront and audio metadata fixtures | Request Song Radio and Next Up with conflicting title labels and feature values, replay with exclusions and try invalid input. | Next Up uses the measured match and resolves the correct recording in the storefront. Radio retains its catalog behavior, Next Up uses `no-store` and invalid input returns `400`. | [API suite](apps/api/tests/integration.test.mjs) |
| API-03 | API and contract | Provider can return missing, delayed and failed results | Request search, album, track and artist sections, then retry. | Missing resources return `404`, temporary failures return `503`, and successful empty results retain the expected shape. | [API suite](apps/api/tests/integration.test.mjs) |
| INT-01 | Integration | Fresh migrated PGlite | Create and count playlist tracks, save and remove favorites, replay a listening-event ID, then read history. | Counts and stored states agree. A replayed event is counted once. | [API suite](apps/api/tests/integration.test.mjs) |
| INT-02 | Integration | Redis and provider fixtures can stall or fail | Request a stale snapshot concurrently, simulate a stalled cache read and recheck source deadlines. | One refresh is shared, stale data preserves its deadline, and source data remains available when the cache stalls. | [Cache suite](apps/api/tests/catalog-cache.test.mjs) |
| INT-03 | Integration | Disposable database | Apply migrations twice and probe `/ready` with a working and failed connection. | Both migration runs succeed and readiness distinguishes a failed dependency from process liveness. | [API suite](apps/api/tests/integration.test.mjs), [PostgreSQL CI step](.github/workflows/ci.yml) |
| E2E-01 | End-to-end | Built web, running API, fixture login | Sign in, create a playlist, toggle a favorite during a delayed write and navigate to the library. | The stored playlist and final favorite state are visible after navigation. | [Browser suite](tests/browser.test.mjs) |
| E2E-02 | End-to-end | Searches and charts contain same-artist tracks | Start a preview from suggestions or charts, open Next Up and compare it with the source list. | Queue is built from compatible catalog tracks. Playing an album follows its displayed order. | [Browser suite](tests/browser.test.mjs) |
| E2E-03 | End-to-end | The first recommendation request returns `503` | Play the current preview to its end and release the retry response. | Queue shows the lookup state, appends related previews and starts the next one automatically. | [Browser suite](tests/browser.test.mjs) |
| E2E-04 | End-to-end | An authenticated user has a saved playlist | Add the current song to favorites and a playlist through the playbar menu, then remove a different song from the queue. | The current song is saved and the selected queue item is removed. | [Browser suite](tests/browser.test.mjs) |

### UI, accessibility, and compatibility cases

| ID | Environment | Steps | Expected result | Source or method |
| --- | --- | --- | --- | --- |
| UX-01 | Desktop Chromium | Open two queue menus in sequence, switch to the playbar menu and use Escape. | Exactly one named menu is open, rows retain their positions and Escape dismisses the menu while the queue stays open. | [Browser suite](tests/browser.test.mjs) |
| UX-02 | Desktop Chromium | Hover a long title; navigate through sparse, slow and missing catalog data. | Long titles reveal without horizontal scrolling. Controls and retry links stay usable during empty and error states. | [Browser suite](tests/browser.test.mjs) |
| UX-03 | Desktop Chromium | Start playback during delayed hydration, pause, navigate and resume. | Early Play is honored, the seek time persists and the player resumes. | [Browser suite](tests/browser.test.mjs) |
| UX-04 | Keyboard and assistive technology | Tab through menu controls, verify focus return, then audit names, reading order and contrast. | Controls have meaningful labels, operate from the keyboard and remain discoverable with assistive technology. | Manual audit |
| PLATFORM-01 | Ubuntu desktop Chromium, 1280×720 | Run the chart, catalog, queue and library workflows. | Main controls and navigation work at desktop width. | [Browser suite](tests/browser.test.mjs) |
| PLATFORM-02 | Chromium narrow viewport, 390×844 | Open the playbar menu and playlist picker; inspect layout and player position. | Controls fit in the viewport and the player stays flush with the bottom of the screen. | [Browser suite](tests/browser.test.mjs) |
| PLATFORM-03 | Firefox, WebKit and physical iOS/Android | Run login, queue refill, menu and preview playback, then rotate a device. | Layout, session and media controls remain usable with the target engine and touch input. | Manual compatibility run |
| REL-01 | Running web and API | Request the web home page, `/health` and `/ready`. | Web and health return `200`, health identifies `@music/api`, and readiness reflects dependencies. | [Smoke suite](tests/smoke.test.mjs), API test, `/ready` probe |
| PERF-01 | Local fixture and approved Vercel build | Time queue POSTs. On Vercel measure web/API routes with storefront, region and web/API cache status recorded. | Samples distinguish first request from warmed requests. Production records p50, p95, status counts and CDN HIT/MISS separately. | Timed HTTP requests and response headers |

### Automated suite inventory

| Source file | Type | Scenario or case IDs | Uses real dependencies or mocks | CI job |
| --- | --- | --- | --- | --- |
| [queue-recommendations.unit.mjs](apps/api/tests/queue-recommendations.unit.mjs) | Unit | UNIT-01, UNIT-02 | In-memory catalog tracks and validators | `validate` |
| [catalog-cache.test.mjs](apps/api/tests/catalog-cache.test.mjs) | Integration | INT-02 | Redis mock and controlled refreshes | `validate` |
| [integration.test.mjs](apps/api/tests/integration.test.mjs) | API / integration | FUNC-01, API-01–03, INT-01, INT-03 | Real embedded PGlite and mocked provider responses | `validate` |
| [browser.test.mjs](tests/browser.test.mjs) | UI, smoke and E2E | E2E-01–04, UX-01–03, PLATFORM-01–02 | Browser, built web, API server, PGlite and [fixtures](apps/api/tests/browser-fixture.mjs) | `validate` |
| [smoke.test.mjs](tests/smoke.test.mjs) | HTTP smoke | REL-01 | Running web and API origins supplied by the caller | On demand |

<details>
<summary>Unit · 6 cases</summary>

- uses only matching genre when acoustic metadata is unavailable
- uses artist variety to break equal style matches and caps consecutive tracks
- ranks measured sound ahead of title labels and artist and rejects distant candidates
- omits played, removed, duplicate and non-playable tracks and caps repeated artists
- handles a missing genre and removes another catalog copy of the same recording
- validates numeric track IDs, storefront and chart page boundaries

</details>

<details>
<summary>Cache integration · 2 cases</summary>

- returns an expired snapshot with its original deadline while doing one refresh
- stops a stalled Redis read and returns the source value before the shared write finishes

</details>

<details>
<summary>API and database integration · 25 cases</summary>

- creates an account, signs in, and updates its profile
- revokes access and refresh sessions on every device after a password change
- readiness distinguishes a failed database probe from liveness
- requires an external database on Vercel production
- persists favorites, followed artists, listening history, and playlist tracks for the account
- paginates playlist summaries with one grouped query and exact counts
- interleaves genre keywords and keeps each track once across pages
- returns genre albums when there are no songs
- serves and paginates genre catalog while the listening database is unavailable
- serves available genre and artist sections while slow source requests warm the cache
- reports an upstream 503 for search and track pages, then serves a retry
- separates an album lookup outage from a missing catalog item
- reports an upstream timeout for search and track pages
- returns successful empty results when Apple finds no matches
- loads chart metadata in one ID lookup and skips unused album track lookups
- caches successful track details and distinguishes upstream failures from missing tracks
- serves artist suggestions and reuses song and artist results on full search
- lists Apple genres and paginates beyond the previous two-hundred-song limit
- uses Apple Music artist ranking for popular sort and keeps favorites counted per account
- serves the artist profile while Top Songs is unavailable
- keeps one source freshness deadline on cache hits and refreshes storefronts independently
- refills the queue with diverse genre matches and reuses storefront metadata
- ranks measured acoustic similarity before title labels and resolves the exact storefront recording
- ranks plays privately, deduplicates playback retries, and recommends related unplayed songs
- paginates regional song and album charts in provider order and ranks artists from all chart songs

</details>

<details>
<summary>Browser, UI and end-to-end · 15 cases</summary>

- home recovers slow catalog sections on the first visit without reloading
- anonymous charts skip favorites and support pagination
- genre displays catalog songs without fetching listening rankings
- logs in, creates a playlist and shows saved favorites after Astro navigation
- uploads an avatar and removes a song from personal listening history
- returns from albums to their originating catalog view
- shows a useful 404 with safe return links for unavailable routes
- refills an exhausted queue after failed prefetches and automatically plays the next preview
- preserves explicit album playback order before automatic recommendations
- fills the queue from a song, changes artwork cleanly and opens radio and compact controls
- opens only one track options menu without shifting the queue and saves the current song
- reveals long queue titles without horizontal scrolling
- remembers completed searches on this browser and clears them
- honors an early Play click, keeps seek time when paused and preserves the player
- shares artwork with search results and recovers artist tracks through Newest first

</details>

<details>
<summary>HTTP smoke · 2 cases</summary>

- deployed web app responds successfully
- deployed API health endpoint reports the API service

</details>

## Run locally

Use Node 22 and pnpm 11.24.0 from the repository root. Integration and browser tests provide their own database, migrations and fixtures. Browser startup selects the Astro Node adapter and sets `PUBLIC_API_BASE_URL`, `INTERNAL_API_BASE_URL`, `WEB_ORIGIN` and `JWT_SECRET` for the local servers. `BROWSER_WEB_PORT`, `BROWSER_API_PORT` and `BROWSER_CHROMIUM_EXECUTABLE` can override the browser runner defaults. No production secrets are required.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test:unit
pnpm test:integration
pnpm exec playwright-core install chromium
pnpm test:browser
```

Use the Node runner's TAP output as the report. The following command isolates one case after installing Chromium.

```bash
pnpm exec node --test --test-name-pattern='refills an exhausted queue' tests/browser.test.mjs
```

Set `DATABASE_URL` to a disposable PostgreSQL database and `JWT_SECRET` to a test value before reproducing the CI migration check.

```bash
pnpm --filter @music/api db:migrate
pnpm --filter @music/api db:migrate
```

For a running fixture, staging or approved deployed environment, set `WEB_URL` and `API_URL` to its two origins. With either variable unset, its smoke case is skipped. The smoke runner leaves the origins running. Shut down the local servers and remove any database created manually after testing.

```bash
pnpm test
curl --fail --silent --show-error "$API_URL/ready"
```

<details>
<summary>Start the HTTP smoke fixtures locally</summary>

Start the API from the repository root in one terminal. The fixture applies migrations before serving requests.

```bash
discovery_smoke_db=$(mktemp -d)
printf 'Fixture database directory %s\n' "$discovery_smoke_db"
cd apps/api
DATABASE_URL='' PGLITE_DATA_DIR="$discovery_smoke_db" JWT_SECRET=fixture-only \
WEB_ORIGIN=http://127.0.0.1:4531 VERCEL_ENV='' PORT=4532 NODE_ENV=test \
UPSTASH_REDIS_REST_URL='' UPSTASH_REDIS_REST_TOKEN='' \
node --import tsx tests/browser-fixture.mjs
```

Build and start the web app from the repository root in a second terminal.

```bash
ASTRO_DEPLOY_TARGET=node PUBLIC_API_BASE_URL=http://127.0.0.1:4532 \
INTERNAL_API_BASE_URL=http://127.0.0.1:4532 pnpm --filter @music/web build
HOST=127.0.0.1 PORT=4531 NODE_ENV=production INTERNAL_API_BASE_URL=http://127.0.0.1:4532 \
node apps/web/dist/server/entry.mjs
```

Run the smoke tests from a third terminal, then stop both fixture servers and remove the printed temporary database directory. For the queue baseline, run the POST once against a fresh API process, then repeat it 20 times and compute the p50 and p95 of the warmed samples.

```bash
WEB_URL=http://127.0.0.1:4531 API_URL=http://127.0.0.1:4532 pnpm test
curl --silent --show-error --output /dev/null --write-out 'HTTP %{http_code} %{time_total}s\n' \
  --header 'Content-Type: application/json' --data '{"excludedIds":["1000"],"recentArtistIds":["501"]}' \
  'http://127.0.0.1:4532/catalog/tracks/1000/related?country=vn'
```

</details>

## CI and release checks

1. **Trigger** — Run `CI / validate` for pull requests and pushes to `main`.
2. **Setup** — Install frozen dependencies on Node 22 and provide disposable PostgreSQL 16 and Playwright Chromium.
3. **Run** — Check types and build, run unit, API/integration and Chromium tests, then apply PostgreSQL migrations twice.
4. **Evidence** — Use TAP and the GitHub Actions job log. The workflow currently publishes no HTML report, coverage artifact or automatic failure trace.
5. **After deploy** — Confirm the web and API deployment SHAs, then run `pnpm test` and `/ready`. Check catalog navigation and one queue refill with an approved fixture or test account. Record storefront, region, response codes and cache status if measuring latency.

## Results

Record actual outcomes separately from expectations. The results below apply to the local `dev` working tree based on `62d0432`.

| Date and build | Scope and environment | Passed | Failed | Skipped | Report |
| --- | --- | --- | --- | --- | --- |
| 2026-12-31, local changes on `62d0432` | Unit, Node 22.24.0 | 6 | 0 | 0 | `pnpm test:unit` TAP |
| 2026-12-31, same working tree | Integration and cache, disposable PGlite | 27 | 0 | 0 | `pnpm test:integration` TAP |
| 2026-12-31, same working tree | Chromium desktop and 390×844 viewport | 15 | 0 | 0 | `pnpm test:browser` TAP |
| 2026-12-31, same working tree | HTTP smoke, local fixture servers on ports 4531 and 4532 | 2 | 0 | 0 | `pnpm test` TAP |
| 2026-12-31, same working tree | Typecheck and web/API build with Vercel adapter | 2 commands | 0 | 0 | `pnpm typecheck`, `pnpm build` |
| 2026-12-31, same working tree | PostgreSQL 16.16 migrations on a disposable database | 2 runs | 0 | 0 | `pnpm --filter @music/api db:migrate` twice |

| Case | Environment | Actual result | Status | Evidence or issue |
| --- | --- | --- | --- | --- |
| UNIT-01–02 | Node 22.24.0 | Measured features selected the closer track despite its opposite title label. Distant, duplicate and non-playable tracks were filtered. | Pass | [Unit suite](apps/api/tests/queue-recommendations.unit.mjs) |
| API-01–03, INT-01–03 | Local fixture and PGlite | The nearest recording was matched in the storefront, a version with a different duration was skipped, and a provider outage used same-genre results. Auth, pagination, deduplication, migrations and readiness checks passed. | Pass | [API suite](apps/api/tests/integration.test.mjs), [cache suite](apps/api/tests/catalog-cache.test.mjs) |
| INT-03 | Disposable PostgreSQL 16.16 | The first migration applied the schema and the second completed on the already migrated database. | Pass | PostgreSQL migration command output |
| E2E-01–04 | Chromium and fixture servers | Library writes survived navigation. Search and chart selections started the queue with catalog recommendations. Explicit album order was preserved, and a retry after `503` resumed playback. | Pass | [Browser suite](tests/browser.test.mjs) |
| UX-01–03, PLATFORM-01–02 | Chromium desktop and narrow viewport | Menus switched without shifting rows. Escape closed the menu. Long titles, slow hydration, pause/resume, playbar position and narrow viewport menu bounds passed. | Pass | [Browser suite](tests/browser.test.mjs) |
| UX-04, PLATFORM-03 | Assistive technology, Firefox, WebKit and physical devices | No full accessibility audit or separate device/browser run was recorded. | Not run | Manual cases above |
| REL-01 | Local web and API fixtures | Web home, API `/health` and the `/ready` startup probe returned `200`. | Pass | [Smoke suite](tests/smoke.test.mjs), startup probe |
| API-02 | Live catalog metadata, local API code, `vn` | Four acoustic matches for “Chúng Ta Của Hiện Tại” resolved to playable entries in the Apple catalog. The probe requested JSON metadata only. | Pass | [ReccoBeats audio features](https://reccobeats.com/docs/apis/get-audio-features), [adapter](apps/api/src/lib/recording-similarity.ts) |
| PERF-01 | Local fixture, `vn`, loopback HTTP | With the acoustic provider stubbed, the first queue POST took 18.5 ms. Across 20 warm POSTs, p50 was 4.9 ms and p95 was 7.0 ms, with zero failed responses. | Pass | Local fixture commands above |
| REL-01, PERF-01 | Vercel | This local working tree has no Vercel deployment and no production samples. | Not run | Release checks above |
