# Changelog

All notable changes to `@staix/vault-mem-ui` go here. Entries are grouped under a version heading that carries the
release date, in the shape `## [x.y.z] - YYYY-MM-DD`, and the release workflow publishes only a version with such a
section. `## [Unreleased]` holds the work that no release has shipped yet.

## [Unreleased]

## [0.5.1] - 2026-12-05

Requires `@staix/vault-mem` 0.14.0.

### Changed

- The built-in colours used when no console supplies its tokens (the standalone host, which maru opens) follow maru's hanji-ink palette in light and dark: warm paper and ink with a vermilion accent instead of cool white and blue. Console tokens still take priority, now also in dark mode when the panel follows the console; only a light/dark choice that differs from the console's mode uses the built-in palette.

## [0.5.0] - 2026-12-05

Requires `@staix/vault-mem` 0.14.0.

### Added

- `VaultGraphSurface` takes optional host hooks: `focus` to select, center and inspect a note, `onSelectionChange`, `marks` for badges on node labels, and `inspectorActions` for host content in the inspector. Their types (`GraphHostHooks`, `GraphFocusRequest`, `GraphNodeMark`) are exported from `./graph-client`.
- On static multi-node `acon` hosts the graph lays out through the console's module worker. When that worker cannot start, ForceAtlas2 runs on the main thread in 8 ms frame slices for up to 2,500 visible notes, and the toolbar shows the layout mode (`worker`, `bounded` or `cached`). A layout of a filtered subset is not saved to the position cache.

## [0.4.0] - 2026-12-04

Requires `@staix/vault-mem` 0.14.0.

### Changed

- The graph canvas fills the panel's remaining width and height, with the inspector, filters, insights and legend in a scrolling column beside it (stacked below the canvas when the graph is narrower than 760px). The inspector now comes first.
- The standalone host fills the browser window and uses the system sans-serif font; panels scroll inside it.

## [0.3.0] - 2026-12-02

Requires `@staix/vault-mem` 0.14.0.

### Added

- `vmem-ui --no-open --json` prints one readiness line with `url`, `origin` and `pid`; in JSON mode the idle shutdown notice goes to stderr.
- `GET /healthz` on the standalone host answers `204` without a session, leaving the sign-in ticket and idle deadline intact.
- The `@staix/vault-mem-ui/graph-client` export (`VaultGraphSurface` with `onOpenNote`, `initialLayout`, `onLayoutSave` and `layoutWorkerUrl`) and the `@staix/vault-mem-ui/panel.css` stylesheet export.

## [0.2.0] - 2026-11-23

Requires `@staix/vault-mem` 0.14.0.

### Added

- Similar notes in the graph inspector and an optional weighted semantic graph layout for enrichment-enabled vaults.
- Inferred links are distinguished from extracted links and can be hidden from the graph and export.

### Changed

- The import boundary check refuses loader names, computed keys on known owners and global aliases by name; runtime-assembled names on other objects and global aliases outside the asset reader remain stated limits.

### Fixed

- Semantic layouts keep the canvas and camera, avoid writing semantic positions to the plain layout cache, and recover from stale graph revisions.
- Markdown heading and inline code-span scans run in linear time on long inputs.
- The import boundary check handles default parameter destructuring without refusing ordinary object keys, while retaining assignment-target protections.
- Semantic layout waits for a live layout worker; history does not offer a cursor reset for an unknown vault.

## [0.1.0] - 2026-11-22

Requires `@staix/vault-mem` 0.13.1.

### Added

- The `acon` console plugin that keeps `@staix/vault-mem/ui-plugin` as its provider and serves this package's own panel bundle.
- The client panels for vmem's overview, search, note, promote, lint, log, settings, proposals, assertions and history, the note body rendered as Markdown, and the graph view with its search, filters, legend, inspector and insights, local view, shortest path, pins and level of detail.
- The graph's decision chains mode, ordering notes along the provider's `supersedes` and `superseded_by` relations.
- Typed link authoring from the graph inspector through the provider's two-step `link` action.
- Offline export of the filtered graph as one self-contained HTML file.
- The standalone `vmem-ui` host and its `bin` entry, serving the same bundle on loopback through the provider.
- The import boundary check that keeps `src/` on the provider, and the third-party notices check on the bundle's inputs.
- The tag-driven release workflow, its release scripts, and this changelog.
