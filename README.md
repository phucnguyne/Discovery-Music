<div align="center">

# 🎵 Discovery Music

**A full-stack music discovery app for exploring songs, albums, artists, and
genres — with previews, favorites, playlists, and recommendations.**

[![Astro](https://img.shields.io/badge/Astro-7-BC52EE?style=flat-square&logo=astro&logoColor=white)](https://astro.build)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript)](https://typescriptlang.org)
[![Hono](https://img.shields.io/badge/Hono-4-E36002?style=flat-square&logo=hono&logoColor=white)](https://hono.dev)
[![pnpm](https://img.shields.io/badge/pnpm-11-F69220?style=flat-square&logo=pnpm&logoColor=white)](https://pnpm.io)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-compatible-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://postgresql.org)

[Getting Started](#-getting-started) · [API Reference](#-api-reference) · [Deployment](#-deployment)

### Live demo

[Open the web app](https://discovery-music-web.vercel.app/) · [Live catalog API](https://discovery-music-api.vercel.app/catalog/charts/trending) · [API health check](https://discovery-music-api.vercel.app/health)

The web app and Hono API are configured as separate Vercel projects. See
[Deployment](#-deployment) for project roots, environment variables, and
cache invalidation.

</div>

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🔎 **Music search** | Search songs, albums, and artists with live suggestions and a full results page |
| ➕ **Load more** | Load 10 additional songs at a time on the search results page |
| 📈 **Charts** | Browse ranked songs, albums, and artists by Apple Music storefront |
| 🎸 **Genres** | Browse the API-provided genre directory and song catalogs |
| 🎵 **Song details** | View a song's artist, album, genre, and duration |
| 👤 **Artist profiles** | View artist details, top tracks, and albums |
| 💿 **Album tracklists** | Open an album to browse its tracks and available previews |
| ▶️ **Music player** | Play 30-second previews and keep playback while navigating |
| ❤️ **Favorites** | Save songs to a personal favorites library |
| 📂 **Playlists** | Create playlists and add or remove songs |
| 🕘 **Listening history** | Remove songs from your recent history and view your personal most-played chart |
| 🔐 **Accounts** | Sign up, log in, manage account details, and use secure session cookies |
| ♿ **Accessible UI** | Keyboard focus styles, skip link, accessible controls, and screen-reader status messages |
| 🔒 **API protections** | Input validation, rate limiting, security headers, origin checks, and request-size limits |

---

## 🏗️ Architecture

```
┌────────────────────────────────────────────────────────────┐
│ Browser · Astro SSR + React islands · Vercel CDN           │
│ Public catalog/detail pages cached; private pages CSR      │
│ Persistent client-side React audio player                  │
└─────────────────────────────┬──────────────────────────────┘
                              │ HTTPS / JSON / session cookies
┌─────────────────────────────▼──────────────────────────────┐
│                  @music/api-client                         │
│               Shared typed API interface                   │
└─────────────────────────────┬──────────────────────────────┘
                              │
┌─────────────────────────────▼──────────────────────────────┐
│                @music/api · Hono Vercel Function           │
│  Auth · Catalog · Favorites · Playlists · Listening history │
└───────────────┬──────────────────┬─────────────────────────┘
                │                  │
┌───────────────▼─────────┐ ┌──────▼────────────────────────┐
│ Drizzle + managed       │ │ Vercel CDN response cache     │
│ PostgreSQL              │ │ Upstash Redis rate limiting   │
└─────────────────────────┘ └──────┬────────────────────────┘
                                   │
                 ┌─────────────────▼───────────────────────┐
                 │ iTunes/Apple catalog + Supabase Storage  │
                 │ for owned media assets only              │
                 └─────────────────────────────────────────┘
```

The API owns the external music-provider integration and maps its responses
to shared `@music/types`. The web app calls the API through the shared typed
client rather than calling iTunes directly. The public home, song, artist,
album, and genre pages use Vercel CDN caching with tag-based invalidation.
Account and library data loads in React islands through private API responses.
Shared packages also contain validation schemas and recommendation logic.

The monorepo is structured so another client, such as a future mobile app,
can reuse the shared API client, types, validation, and domain packages.
There is no mobile application in this repository yet.

---

## 🛠️ Tech Stack

### Frontend

| Tool | Purpose |
|------|---------|
| Astro 7 + Vercel adapter | Server-rendered public pages and application shell |
| React 19 | Interactive islands such as search and music playback |
| TypeScript | Type-safe UI and client code |
| CSS | Shared design tokens, responsive layouts, and component styles |
| Astro Transitions | Client-side navigation while preserving persistent player islands |

### Backend

| Tool | Purpose |
|------|---------|
| Hono | HTTP API and middleware |
| Upstash Redis | Shared rate limits across serverless API instances |
| Drizzle ORM | Database access and schema management |
| PGlite | Embedded PostgreSQL for local development |
| PostgreSQL | Production database option, including Supabase or Neon |
| Supabase Storage | Optional CDN-backed storage for project-owned or licensed media |
| Zod | Shared request validation |
| Node.js crypto | Password hashing and token utilities |

### Monorepo and data

| Tool | Purpose |
|------|---------|
| pnpm workspaces | Package and app management |
| Turborepo | Workspace dev, build, and typecheck tasks |
| iTunes Search API | Song, album, and artist catalog search |
| Apple charts feed | Trending songs and new releases |

---

## 📁 Project Structure

```
music-discovery-monorepo/
├── apps/
│   ├── api/                         # Hono API
│   │   ├── src/
│   │   │   ├── db/                  # Drizzle schema, client, migrations
│   │   │   ├── lib/                 # Auth, cache, providers, rate limiting
│   │   │   ├── routes/              # Auth, catalog, and user routes
│   │   │   ├── index.ts             # Hono app exported to Vercel
│   │   │   └── server.ts            # Local Node server entry point
│   │   └── drizzle/                 # SQL migrations
│   └── web/                         # Astro + React frontend
│       └── src/
│           ├── components/          # Astro components and React islands
│           ├── layouts/             # Shared page layout and metadata
│           ├── lib/                 # API client, cache headers, browser helpers
│           ├── pages/               # Home, search, genre, artist, album, account
│           └── styles/              # Global styles and design tokens
├── packages/
│   ├── api-client/                  # Typed client for @music/api
│   ├── config/                      # Shared ports, origins, and cache TTLs
│   ├── domain/                      # Recommendation and domain logic
│   ├── types/                       # Shared TypeScript types
│   └── validation/                  # Shared Zod schemas
├── pnpm-workspace.yaml
├── turbo.json
└── package.json
```

---

## 🎼 Music Data

The app uses public Apple music catalog endpoints and does not require an API
key for local development.

| Provider | Used for | Notes |
|----------|----------|-------|
| **iTunes Search API** | Search, artist and album lookups, genre results | Catalog entries may not have a preview |
| **Apple charts feed** | Trending songs and new releases | Some chart items do not include preview or artist identifiers |

Song previews are limited to 30 seconds. Genre pages use curated search terms
because the iTunes Search API does not provide a dedicated genre-browse
endpoint.

Previews and catalog artwork continue to use their provider URLs; the app does
not copy those files into its source tree or deployment. If the project later
adds audio or cover art that it owns or is licensed to host, store it in
Supabase Storage and serve it from its CDN. Do not deploy media files with the
Vercel functions or static build output.

---

## 🚀 Getting Started

### Requirements

- Node.js `22.x` (use the latest patch release)
- pnpm `11.24.0` (the version declared in `package.json`)

Enable pnpm through Corepack if it is not already available:

```bash
corepack enable
corepack prepare pnpm@11.24.0 --activate
```

### Local development

```bash
git clone https://github.com/phucnguyne/Discovery-Music.git
cd Discovery-Music
pnpm install
```

Start the services in separate terminals:

```bash
pnpm dev:api
pnpm dev:web
```

Open [the web app](http://localhost:4321) or [the API health check](http://localhost:4322/health).
`pnpm dev` starts both services together. The default setup creates a PGlite
database under `apps/api/data/`, applies the checked-in migrations and generates
a development session secret at startup. The web app defaults to the local API.

Set `JWT_SECRET` in `apps/api/.env` if you want a fixed development secret.
For an external PostgreSQL database, set `DATABASE_URL` in `apps/api/.env` and
explicitly run `pnpm --filter @music/api db:migrate` against that database.
For a different browser-facing API, set `PUBLIC_API_BASE_URL` in `apps/web/.env`.

When changing the schema, run `pnpm --filter @music/api db:generate` and commit
the generated SQL and metadata under `apps/api/drizzle/` with the schema change.

### Docker demo

From the monorepo root, build and start the two demo images:

```bash
docker compose up --build -d --wait
```

The images are `discovery-music-api:demo` and `discovery-music-web:demo`.
Open [the web app](http://localhost:4321) or [the API health check](http://localhost:4322/health).
The API applies its PGlite migrations at startup and stores demo data in the
`demo-data` volume. The web container uses the internal API address for SSR and
the account proxy. Its browser-facing catalog API uses port 4322 on localhost.

Stop the demo with `docker compose down`. The data volume is retained for the
next run. The demo and native dev servers use the same host ports.

### Build and typecheck

```bash
pnpm typecheck
pnpm build
```

---

## 📡 API Reference

The production API base URL is `https://discovery-music-api.vercel.app`.
Open [trending tracks](https://discovery-music-api.vercel.app/catalog/charts/trending)
to see a live catalog response. `/health` checks whether the API is running.

The API is served by `apps/api`. Routes return JSON using the shape
`{ "ok": true, "data": ... }` for success and
`{ "ok": false, "error": "..." }` for errors.

### Catalog

| Method | Route | Description |
|--------|-------|-------------|
| GET | `/health` | Health check |
| GET | `/catalog/search?q=...` | Search songs, albums, and artists |
| GET | `/catalog/search/tracks?q=...&offset=10` | Retrieve a 10-song page for “load more” |
| GET | `/catalog/charts/trending?country=us` | Trending songs |
| GET | `/catalog/charts/new-releases?country=us` | New-release albums |
| GET | `/catalog/tracks/:id` | Song details |
| GET | `/catalog/genres/:slug` | Songs and albums for a known genre |
| GET | `/catalog/genres` | Genre directory from Apple with built-in fallbacks |
| GET | `/catalog/genres/:slug/catalog` | Paginated catalog songs and first-page albums |
| GET | `/catalog/artists/:id` | Artist profile, albums, and top tracks |
| GET | `/catalog/artists/:id/tracks?offset=10` | Retrieve the next 10 artist tracks |
| GET | `/catalog/albums/:id` | Album details and tracklist |

Search requests are rate-limited. The tracks paging endpoint accepts
non-negative offsets in increments of 10; the upstream catalog limits the
maximum number of results.

Artist pages initially show 10 tracks and load additional tracks in batches
of 10. Artist album lookup requests up to 200 albums, the maximum requested
from the iTunes Lookup API.

Selecting an album on an artist page opens the local album detail page,
which retrieves and displays that album’s tracks (up to 200) with available
preview and library controls.

### Authentication

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/auth/signup` | Create an account and start a session |
| POST | `/auth/login` | Log in |
| POST | `/auth/logout` | Revoke the refresh token and clear cookies |
| POST | `/auth/refresh` | Issue a new access token |
| GET | `/auth/me` | Get the current user |

Authentication uses HTTP-only cookies. In production, configure `WEB_ORIGIN`
to the exact public origin of the web app so credentialed CORS requests are
allowed.

### User library (`/me`)

These routes require an authenticated session unless noted by the client:

| Method | Route | Description |
|--------|-------|-------------|
| PATCH | `/me` | Update display name or password |
| POST | `/me/listening-events` | Record a play for listening history |
| GET | `/me/listening-events?limit=50` | Get recent listening events |
| DELETE | `/me/recently-played/:id` | Remove a song from your listening history |
| GET | `/me/most-played` | Read your personal play counts |
| GET | `/me/recommendations` | Discover similar songs from your listening history |
| GET | `/me/recently-played?limit=30` | Get recently played songs |
| GET | `/me/favorites` | List favorite songs |
| POST | `/me/favorites` | Add a song to favorites |
| POST | `/me/favorites/check` | Check which songs are favorites |
| DELETE | `/me/favorites/:trackId` | Remove a favorite |
| GET | `/me/playlists` | List playlists |
| POST | `/me/playlists` | Create a playlist with its first song |
| GET | `/me/playlists/:id` | Get playlist details and tracks |
| DELETE | `/me/playlists/:id` | Delete a playlist |
| POST | `/me/playlists/:id/tracks` | Add a song to a playlist |
| DELETE | `/me/playlists/:id/tracks/:trackId` | Remove a song from a playlist |

---

## 🧪 Validation

See [TESTING.md](TESTING.md) for the QA scope, automated and manual test cases, local setup, and latest results.

Run the local checks with the following commands.

```bash
pnpm typecheck
pnpm build
pnpm test:unit
pnpm test:integration
pnpm exec playwright-core install chromium
pnpm test:browser
```

`pnpm test:integration` runs the migration command twice on a temporary PGlite
database. It then exercises account, library, and catalog routes with fixture
data.

The [CI workflow](.github/workflows/ci.yml) runs these checks on Node 22 for pull
requests and pushes to `main`. It tests account and player interactions in
Chromium and applies the migrations twice to a disposable PostgreSQL database.

Run the smoke tests against the public Vercel deployments.

```bash
WEB_URL=https://discovery-music-web.vercel.app \
API_URL=https://discovery-music-api.vercel.app pnpm test
```

---

## 🚢 Deployment

Discovery Music runs on **Vercel**. The Astro web app and the Hono API deploy
as separate projects from this repository.

| Vercel project | Root directory | Framework | Production link |
|----------------|----------------|-----------|-----------------|
| `discovery-music-web` | `apps/web` | Astro | [Web app](https://discovery-music-web.vercel.app/) |
| `discovery-music-api` | `apps/api` | Hono | [API health check](https://discovery-music-api.vercel.app/health) |

Set the Production Branch to `main` and disable automatic Preview Deployments
on both projects. Both apps declare Node.js `22.x` in their `package.json`.
The API bundles its Hono entry point as `dist/src/index.js` with
`pnpm --filter @music/api build`. The [API configuration](apps/api/vercel.json)
sets the output directory to `dist`. The
[web configuration](apps/web/astro.config.mjs) uses the Astro Vercel adapter.

### Production services and environment

1. Provision managed PostgreSQL (Supabase or Neon) and use its pooled
   connection string for serverless workloads. Apply migrations from a
   trusted local checkout:

   ```bash
   DATABASE_URL="postgresql://..." JWT_SECRET="..." \
     pnpm --filter @music/api db:migrate
   ```

2. Configure the **API Vercel project**:
   - `DATABASE_URL` — pooled PostgreSQL connection string.
   - `JWT_SECRET` — long, random secret.
   - `WEB_ORIGIN` — `https://discovery-music-web.vercel.app`.
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis
     credentials for rate limits shared across function instances. Configure
     them in every Vercel environment used to run the API.

3. Configure the **Web Vercel project**:
   - `PUBLIC_API_BASE_URL` — `https://discovery-music-api.vercel.app`.
   - `PUBLIC_SITE_URL` — `https://discovery-music-web.vercel.app` for canonical
     and Open Graph URLs.

4. Choose a Vercel function region near the PostgreSQL region. Run the
   [deployment smoke tests](#-validation) after confirming both production
   deployments show the expected Git SHA. Check `/ready` for PostgreSQL and Redis,
   then read a storefront chart through the API and web. Compare `X-Vercel-Cache`,
   `Age`, `X-Catalog-Source-Fetched-At` and `X-Catalog-Fresh-Until` on repeated requests.
   Update the environment variables to the final custom domains before switching DNS.

### Rendering and caching

- The home, charts, search results, song, artist, album, and genre pages
  render on the server. Redis and the two Vercel CDNs share a source deadline.
  Catalog source TTLs are one minute for search, 15 minutes for charts and
  genre contents, 30 minutes for song, album, and artist metadata, and 24
  hours for the genre directory. Regional catalog lookups use separate
  cache keys by storefront.
- Responses carry Vercel cache tags such as `artist-<id>`,
  `album-<id>`, `catalog-artists`, and `catalog-albums`. To make updated
  public data visible before its TTL expires, invalidate tags from the
  corresponding linked Vercel project:

  ```bash
  vercel cache invalidate --tag catalog-artists,artist-123
  vercel cache invalidate --tag catalog-albums,album-456
  ```

  Replace the example IDs with the target catalog ID. Run invalidation against
  both web and API projects when refreshing a detail page and its API data.
  Tag invalidation serves stale data while the next request refreshes it.
- Search suggestions and artist Top Songs use React
  islands. Home recommendations load when their section becomes visible.
  Account, profile, and library islands share a browser session check through
  the same-origin `/api` proxy. Personal responses use `Cache-Control: private, no-store`.
- The persistent React audio player stays in the browser. Audio is fetched
  directly from the catalog provider or media storage, never streamed through
  a Vercel function.

### Media storage

The current app displays Apple/iTunes preview and artwork URLs and does not
upload media. For project-owned or licensed audio and cover images, use
Supabase Storage buckets and their CDN URLs (public covers where appropriate;
private audio can use short-lived signed URLs). Keep storage credentials
server-side, and keep all media out of Git, Vercel function bundles, and
deployment artifacts. Do not rehost provider audio or artwork without the
rights to do so.

---

## ⚠️ Known Limitations

- The in-process API cache is only a best-effort per-instance layer; Vercel's
  tagged CDN cache is the shared cache for public catalog responses. Rate
  limits use Upstash Redis and require its credentials in production.
- iTunes results and Apple charts may omit preview URLs, artist IDs, or other
  metadata; the UI handles these fields as optional.
- Previews are 30-second clips, subject to Apple’s catalog availability.
- Recommendations use listening history when available and a cold-start
  selection for accounts without listening events.
- The mobile app is not implemented yet.

---

## 🤝 Contributing

1. Create a branch for your change.
2. Make the change and run `pnpm typecheck` and `pnpm build`.
3. Open a pull request with a summary and validation results.

---

## 📄 License

No license file is currently included in this repository.

---

<div align="center">
  Built for discovering your next favorite song 🎧
</div>
