<div align="center">

<img src="packages/homestead-site/public/homestead-icon.png" alt="Homestead" width="116" />

# Homestead Apps

**Personal apps, React UI, and application layer built on top of [myhomestead/homestead](https://github.com/myhomestead/homestead)**

[website](https://myhomestead.dev)&nbsp; · &nbsp;[install](#install)&nbsp; · &nbsp;[architecture](#architecture)&nbsp; · &nbsp;[apps](#included-apps)&nbsp; · &nbsp;[docs](packages/homestead-site/docs/guides/index.md)&nbsp; · &nbsp;[development](#development)

</div>

---

This repository is the personal-app layer for [**myhomestead/homestead**](https://github.com/myhomestead/homestead).

`myhomestead/homestead` provides the core backend-as-a-service (SQLite vault, AEP-compliant REST API, authentication & OAuth 2.1, Permissions v2, blob storage, SSE change feed, hybrid FTS5/vector search, durable hooks/Pull Workers, encrypted backups, and MCP). This repo layers a React SPA, 15 household apps, an AI assistant, crons, pull syncs, push notifications, and app-specific custom methods on top of it.

## Install

macOS or Linux, x64 or arm64. Requires:

- [**myhomestead/homestead**](https://github.com/myhomestead/homestead) (`homestead` binary on `PATH`, or a running instance pointed to via `MYHOMESTEAD_URL`)
- [**Node.js**](https://nodejs.org) 22.13 or newer

```bash
npm install -g @rambleraptor/homestead-cli
```

Prefer not to install globally? Run it on demand with `npx`:

```bash
npx @rambleraptor/homestead-cli init my-home
```

### Connecting to `myhomestead/homestead`

`homestead-server` supports two modes out of the box:

- **External backend (recommended for production):** set `MYHOMESTEAD_URL` (or `HOMESTEAD_BACKEND_URL`) to your running `myhomestead` server URL, along with `MYHOMESTEAD_ADMIN_TOKEN` (or `MYHOMESTEAD_SUPERUSER_EMAIL` / `MYHOMESTEAD_SUPERUSER_PASSWORD`).
- **Managed local backend (default for dev/tests):** if `MYHOMESTEAD_URL` is unset, `homestead-server` automatically spawns and supervises the `myhomestead` binary (`MYHOMESTEAD_BIN` or `homestead` on `PATH`), storing its data under `<dataDir>/myhomestead`.

## Architecture

| Layer | Responsibility |
| --- | --- |
| [**myhomestead/homestead**](https://github.com/myhomestead/homestead) | Single-binary Rust BaaS: SQLite storage, AEP CRUD (top-level & nested collections), users/groups/passkeys/OAuth 2.1, Permissions v2 CEL policies & grants, `/v1/blobs`, `/v1/changes:stream` SSE, hybrid FTS5 + semantic `/v1/search`, durable `after_*` hooks & Pull Workers, backups/restore, and MCP server. |
| **rambleraptor/homestead** (this repo) | Thin BFF & `homestead-layer` Pull Worker (`packages/homestead-server`), React SPA & offline cache (`packages/homestead-app`, `packages/homestead-core`), 15 personal apps (`packages/homestead-apps`), field-level encryption & write-only secrets, AEP-136 custom methods, AI chat assistant, crons, inbound pull syncs, and web push notifications. |

## Features

An app is a folder with an `app.config.ts`. Declare the resources it stores and `homestead-server` syncs their schemas and policies into `myhomestead/homestead`, wiring up the typed client hooks, AI tools, and UI plumbing automatically:

- **[Resources](packages/homestead-site/docs/guides/resources.md)** — declare your fields and access model; schemas and Permissions v2 policies sync automatically into `myhomestead` on boot.
- **[Authentication & Access](packages/homestead-site/docs/guides/access.md)** — backed by `myhomestead` users, groups, attenuated personal access tokens, and OAuth 2.1.
- **[Offline support](packages/homestead-site/docs/guides/offline.md)** — edits queue locally in the browser and sync when you're back online.
- **[AI](packages/homestead-site/docs/guides/ai.md)** — an optional household assistant backed by OpenAI, Anthropic, or Gemini, using `myhomestead` hybrid search and live resource tools.
- **[Push notifications](packages/homestead-site/docs/guides/notifications.md)** — nudge the whole house, or just yourself.
- **[Bulk import & export](packages/homestead-site/docs/guides/bulk-import.md)** — CSV/JSON import and export for any app, by configuration only.
- **[Dashboard widgets](packages/homestead-site/docs/guides/widgets.md)** — apps can contribute widgets to the homepage, personalized per user.
- **Field encryption & secrets** — optional AES-256-GCM field encryption and write-only secret credentials layered cleanly on top of `myhomestead` storage.

## Included Apps

All personal apps ship in `@rambleraptor/homestead-apps`:

- Todos and projects
- Groceries with notifications and image processing
- People, households, and shared personal data
- Recipes
- Gift card tracking
- Credit card perk tracking
- HSA receipt upload & document classification
- Calendar, events, notes, bookmarks, home & health trackers
- Games and small social scorekeepers

Each is an opt-in **app** — turn it on by editing `homestead.config.ts`. Want a different mix, or your own custom app? See the **[docs](packages/homestead-site/docs/guides/index.md)**. The `create-app` skill scaffolds a new app end-to-end (resources, hooks, components, config wiring, and e2e fixtures).

## Docs

- [Quick Start](packages/homestead-site/docs/guides/quick-start.md)
- [Installation](packages/homestead-site/docs/guides/installation.md)
- [Defining Resources](packages/homestead-site/docs/guides/resources.md)
- [State Management](packages/homestead-site/docs/guides/state-management.md)
- [Dashboard Widgets](packages/homestead-site/docs/guides/widgets.md)
- [Notifications](packages/homestead-site/docs/guides/notifications.md)
- [AI Support](packages/homestead-site/docs/guides/ai.md)
- [Creating Users](packages/homestead-site/docs/guides/users.md)
- [Access & Tags](packages/homestead-site/docs/guides/access.md)

## Development

Working on this repo requires:

- **Node.js 22.13+ and npm** — builds the SPA and runs Vitest / VM tests
- **Bun** — runs and compiles the server + CLI ([install](https://bun.sh))
- **`myhomestead/homestead` binary** — built from [`myhomestead/homestead`](https://github.com/myhomestead/homestead) and placed on `PATH` or pointed to via `MYHOMESTEAD_BIN` (required for running the dev stack, live adapter tests, and VM tests)

```bash
git clone https://github.com/rambleraptor/homestead.git
cd homestead
npm install
make homestead          # builds ./bin/homestead for your current platform
make release            # cross-compiles release binaries
```

Use `make start` to build and run the source checkout in one step. The full contributor workflow and make targets (`make ci`, `make test`, `make test-node`, `make test-vm`, `make test-e2e`) live in [CLAUDE.md](CLAUDE.md).

## License

MIT License
