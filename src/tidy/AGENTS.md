---
last-updated: 2026-12-28
---

# Tidy Module

AI spelling correction and markdown formatting for notes with no content changes, plus single-snapshot undo.

## Public API (`index.ts`)

```ts
class TidyModule {
  constructor(deps: ModuleDeps)        // index.ts:47; keeps plugin, getSettings, notifications, registrar, noteQueue (#483); checkpointManager not retained
  onload(): Promise<void>
  onunload(): void
  scanVault(target?: ScanTarget, skipConfirmation?: boolean, onlyFile?: TFile): Promise<number>
  tidy(file: TFile, batchUses?: CacheUse[]): Promise<void>   // batchUses (#527): push this note's CacheUse and keep the per-note toast plain
  // private undoTidy(file: TFile): Promise<void>
}

interface TidySnapshot {
  id: string            // generateId()
  filePath: string      // source note path
  originalContent: string
  createdAt: string     // ISO timestamp
}

function renderTidySettings(ctx: SettingsSectionContext): void
```

Re-exports from `index.ts`: type `TidySnapshot` (index.ts:10), `renderTidySettings` (index.ts:216).

## Note Queue (#483)

Tidy is the sharpest lost-update case in the codebase: its write is a whole-note replace
(`vault.process(file, () => cleaned)`, index.ts:186) computed from a read taken BEFORE a
multi-second AI call. Unserialized, a tidy silently deletes anything that landed during that
call (its pre-AI snapshot never contained it, and its write replaces everything).

Serialization contract: see `src/shared/AGENTS.md` → `note-operation-queue.ts`. Acquisition sites:

| Site | Key | Wrapped core | onWait |
|------|-----|--------------|--------|
| `tidy(file, batchUses?)` (index.ts:142) | `file.path` | `runTidy(file, op, batchUses)` | `op.update("Waiting for another Synapse operation on <basename>")` |
| `undoTidy(file)` (index.ts:206) | `file.path` | inline restore + snapshot removal | none (silent — the restore is instant) |

`scanVault` calls the PUBLIC `tidy` per file (index.ts:121), so the batch takes one slot per
note, never one per batch. `runTidy` acquires nothing — it already holds the slot.

## File Inventory

| File | Class/Export | Purpose |
|------|-------------|---------|
| `index.ts` | `TidyModule`, `TidySnapshot` (re-export), `renderTidySettings` (re-export) | Orchestrator: commands, AI call, undo, vault scan |
| `types.ts` | `TidySnapshot` | Snapshot type for undo (types.ts:2) |
| `tidy-store.ts` | `TidyStore` | One pre-tidy snapshot per file path |
| `settings-section.ts` | `renderTidySettings` | Tidy settings accordion (toggle only, no options) |
| `tidy-store.test.ts` | Tests | TidyStore tests |
| `tidy-module.test.ts` | Tests | TidyModule tests |
| `tidy-transcription-race.test.ts` | Tests | Regression (#483): a tidy submitted while an audio transcription is in flight for the same note serializes behind it, writes second (`writeOrder === ['transcription','tidy']`), tidies the transcript-inclusive body, and preserves the transcript. CONTROL case drives the identical interleaving with `AudioModule`/`TidyModule` on SEPARATE `NoteOperationQueue` instances (pre-#483 topology) and asserts the transcript IS lost — that is what makes the other assertions meaningful |
| `settings-section.test.ts` | Tests | Settings section tests |

## TidyStore (`tidy-store.ts`, internal)

```ts
class TidyStore {
  constructor(app: App, getSettings: () => SynapseSettings)
  init(): Promise<void>                                  // ensureFolder(folderPath)
  save(snapshot: TidySnapshot): Promise<void>            // adapter.write (overwrite)
  load(filePath: string): Promise<TidySnapshot | null>   // null if path is folder/missing
  remove(filePath: string): Promise<void>                // fileManager.trashFile (recoverable)
  // private folderPath(): string                        // settings.tidy.snapshotFolderPath
  // private snapshotPath(filePath: string): string
}
```

- Storage folder: `settings.tidy.snapshotFolderPath` (default `.synapse/tidy-snapshots`).
- One snapshot per file path; re-tidy overwrites the previous one.
- Filename (tidy-store.ts:54): `filePath` with `/` and `\` → `__`, trailing `.md` stripped, `.json` appended.
- Write via `vault.adapter.write()` (overwrites regardless of prior existence).
- Delete via `app.fileManager.trashFile()` (respects user "Deleted files" preference; recoverable).

## Data Flow — tidy(file, batchUses?) (index.ts:137)

```
startOperation("Tidying <basename>", "tidy-<path>")
noteQueue.run(file.path, () => runTidy(file, op, batchUses), { onWait })   -- index.ts:142
  |
  v  runTidy(file, op, batchUses?)  (index.ts:148, holds the slot for the whole cycle)
1. vault.read(file) -> content
2. snapshot { id: generateId(), filePath, originalContent: content, createdAt: ISO }
   store.save(snapshot)                       -- snapshot taken before any write
3. parseFrontmatter(content) -> { frontmatter, body }
4. if !body.trim(): op.finish("Nothing to tidy — note is empty"); return
5. withRetry(() => aiClient.complete(body, SYSTEM_PROMPT, trackAiCache(use)), 3, 2000)   // use: CacheUse (#527)
     SYSTEM_PROMPT (index.ts:12) constrains AI to:
       - spelling correction only (no grammar/word-choice/meaning changes)
       - markdown formatting (lists, quotes, headers, code blocks, emphasis)
       - no content add/remove/rephrase; preserve frontmatter/links/tags/embeds
       - return raw markdown, no code fence, no commentary
6. sanitizeAIResponse(tidiedBody) -> stripUntrustedMarkers() -> stripCodeFences()
   -> drop a leading `---` line the note body did not start with (LEADING_RULE, index.ts:36) -> cleaned
7. vault.process(file, data => {
     fm = parseFrontmatter(data).frontmatter
     return fm ? serializeFrontmatter(fm, cleaned) : cleaned
   })                                         -- atomic; frontmatter re-parsed from fresh content
8. op.finish(withCacheReport("Note tidied", [use]))   // plain "Note tidied" when called with batchUses (#527)
catch: op.error("Tidy failed — <msg>")
```

## Data Flow — undoTidy(file) (index.ts:198, private)

```
1. store.load(file.path) -> snapshot | null
2. if !snapshot: notifications.info("No tidy to undo for this note"); return
3. noteQueue.run(file.path, ...)              -- index.ts:206, silent (no onWait)
     3a. vault.process(file, () => snapshot.originalContent)
     3b. store.remove(file.path)              -- trashes snapshot (recoverable)
     3c. notifications.success("Tidy undone")
```

Reachable in code only via the `undo-tidy` command, which is gated off (registry status `disabled`); not invokable from the palette today.

## Data Flow — scanVault(target?, skipConfirmation?, onlyFile?) (index.ts:86)

```
1. getMarkdownFiles(app, target) -> allFiles
2. if onlyFile: filter to f.path === onlyFile.path        (per-file scoping, #111)
3. if allFiles.length === 0: return 0
4. if !skipConfirmation: confirm("Found N notes to tidy. Proceed?",
     { proceedLabel: "Tidy", cancelLabel: "Cancel" })
     if declined: info("Tidy scan skipped"); return 0
5. startOperation("Tidying notes" | "Tidying notes in <scanScopeLabel(target)>" (non-recursive), "tidy-vault")
6. for each file:
     if op.cancelled: break
     op.progress(i+1, total, "Tidying notes")
     if isPathExcluded(path, "tidy", settings): continue   (silent skip, #307)
     try { tidy(file, cacheUses); tidied++ } catch { console.warn(...) }
        (public tidy => one queue slot per note, index.ts:121)
7. if !op.cancelled: op.finish(withCacheReport("Tidied N notes", cacheUses, 'note'))   // one aggregated cache line (#527)
8. return tidied
```

Note: tidy does NOT use `CheckpointManager`. The vault scan has no resume/checkpoint capability.

## Commands

Registry entries live in `src/commands/registry.ts`. Source ids are bare; Obsidian namespaces the runtime id as `synapse:<id>`. `TidyModule.onload()` calls `registrar.register(...)` for the two palette ids; the registrar only reaches `addCommand` when the registry status is `active`, the flow includes `palette`, and `tidy.enabled` is true.

| Id | Name | Status | Flow | Context | Handler | Registered when |
|----|------|--------|------|---------|---------|-----------------|
| `tidy-current-note` | Tidy current note | active | palette | note | editorCallback → `tidy(file)` | `tidy.enabled` true |
| `undo-tidy` | Undo last tidy on current note | disabled | palette | note | editorCallback → `undoTidy(file)` | never (gated off by status) |
| `tidy-vault` | Scan folder for notes to tidy | active | fire-synapse | vault | pipeline → `scanVault()` | synthetic; never passed to `register()` |

- `tidy-current-note` editorCallback (index.ts:59): if `findMatchingRule(path, "tidy", settings)` matches, shows a Notice naming the rule pattern and skips; otherwise runs `tidy(file)`.
- `undo-tidy` is attempted in `onload()` (index.ts:75) but its registry status is `disabled`, so `addCommand` is never called.
- `tidy-vault` (`commands/registry.ts:71`) is pipeline-only with `pipelineKey: 'tidy'`; Fire Synapse runs `scanVault()` vault-wide. It has no matching palette command (the palette `tidy-current-note` runs `tidy()` on one note — a different operation).

## Configuration

`TidySettings` (`settings.ts:343`), under `settings.tidy`:

| Key | Type | Default | Controls |
|-----|------|---------|----------|
| `enabled` | `boolean` | `true` | Module + palette command activation |
| `snapshotFolderPath` | `string` | `.synapse/tidy-snapshots` | Snapshot storage folder |

Path exclusion is centralized in `settings.exclusions: ExclusionRule[]` (#307). Tidy has no per-module `excludeFolders`/`excludeTags` field. Checked via `isPathExcluded(path, 'tidy', settings)` (batch, silent skip) and `findMatchingRule(path, 'tidy', settings)` (single-note, Notice) from `../shared`.

Settings UI: `renderTidySettings` (settings-section.ts:7) renders an accordion with the enable toggle and a static empty-note placeholder — no configurable options.

## Error States

| Condition | Handling |
|-----------|----------|
| Empty note body | `op.finish("Nothing to tidy — note is empty")`; snapshot still saved, no write |
| AI call failure | `withRetry` 3 attempts / 2000ms backoff; on final failure `op.error("Tidy failed — <msg>")` |
| Per-file tidy failure in scan | caught; `console.warn`; scan continues to next file |
| `undoTidy` with no snapshot | `notifications.info("No tidy to undo for this note")` |
| Excluded single note | Notice naming the matched rule pattern; `tidy()` skipped |
| Excluded note in batch scan | silently skipped (`isPathExcluded`) |

## Dependencies

| Imports | From |
|---------|------|
| `Plugin`, `TFile`, `App` | `obsidian` |
| `AIClient`, `NotificationManager`, `NoteOperationQueue`, `getMarkdownFiles`, `parseFrontmatter`, `sanitizeAIResponse`, `stripCodeFences`, `serializeFrontmatter`, `withRetry`, `generateId`, `isPathExcluded`, `findMatchingRule`, `trackAiCache`, `withCacheReport`, `scanScopeLabel`, `toScanScope`, `ScanTarget` (type) (index.ts:4); `ensureFolder` (tidy-store.ts); `SettingsSectionContext` (settings-section.ts) | `../shared` |
| `CacheUse`, `OperationHandle`, `ModuleDeps`, `FeatureModule` | `../shared` (type-only, index.ts:6) |
| `CommandRegistrar` | `../commands` |
| `SynapseSettings` | `../settings` |
| `TidyStore` | `./tidy-store` |
| `TidySnapshot` | `./types` |

No `CheckpointManager` dependency. No `TidySettings` import (only `SynapseSettings`). No per-module exclusion fields.
