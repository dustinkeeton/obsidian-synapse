---
last-updated: 2026-11-17
---

# Summarize Module

Summarizes a note's own prose plus the URLs, transcription blocks, and audio embeds it references, emitting either per-item summary callouts or one combined summary, and creating standalone notes for enrichment-section links. Video URLs and audio embeds are transcribed via injected callbacks (no static `video/` import). Media URLs are transcribed on every platform (the injected callback runs the tiered router, which reads/writes the shared transcript store, #488); a media URL whose transcription fails is a failed target — page HTML is never summarized in its place. A media URL whose transcription downloaded a video into the vault gets that video embedded above its summary callout (#561, gated on `video.embedInNote`, never duplicated).

## Public API (`index.ts`)

```ts
class SummarizeModule {
  onSummaryComplete: ((filePath: string, ctx?: SourceContext) => void) | null   // index.ts:144
  onOrganizeRequested: ((file: TFile) => void) | null

  constructor(
    deps: ModuleDeps,                  // index.ts:149; plugin, getSettings, notifications, checkpointManager, registrar, noteQueue (#483)
    transcribeUrl?: TranscribeUrlFn,
    transcribeAudio?: TranscribeAudioFn
  )
  onload(): Promise<void>
  onunload(): void
  resumeFromCheckpoint(checkpoint: Checkpoint): Promise<void>
  scanVault(target?: ScanTarget, skipConfirmation?: boolean, onlyFile?: TFile): Promise<void>
}

// types.ts:4; structurally matches the router's UrlTranscript (#527)
interface TranscribedMedia { title?: string; thumbnailUrl?: string; text: string; cached?: boolean; aiCached?: boolean; videoVaultPath?: string }   // title/thumbnailUrl: source-image material (#213); videoVaultPath: vault path of a downloaded video (#561)

// types.ts:28 — injected callback: tier-routed media URL transcription (modules/registry.ts).
type TranscribeUrlFn = (
  url: string,
  parentOp?: { update: (msg: string) => void }
) => Promise<TranscribedMedia>

// types.ts:34 — injected callback: transcribes a single audio TFile (from AudioModule).
type TranscribeAudioFn = (file: TFile) => Promise<TranscribedMedia>
```

Exported types: `SummarizeTarget`, `TranscribedMedia`, `TranscribeUrlFn`, `TranscribeAudioFn` — all declared in `types.ts` and re-exported at `index.ts:25`.

Cache reporting (#527): every produced summary records a `CacheUse` (`transcript` from the transcriber's `cached`, `ai` from its `aiCached` or a replayed `Summarizer.summarize` call via `trackAiCache`); `ProcessResult.cacheUses` carries one entry per summary (a combined summary merges its sources into one). Every finish message (`processTargets`, `processTargetsCombined`, `scanVault`, `resumeFromCheckpoint`) goes through `withCacheReport`. `Summarizer.summarize` takes a trailing `opts?: AIRequestOptions`.
Exported functions: `renderSummarizeSettings(ctx: SettingsSectionContext): void` (re-export of `./settings-section`).

## Note Queue (#483)

Serialization contract: see `src/shared/AGENTS.md` → `note-operation-queue.ts`. Every acquisition is
keyed on the note being summarized; the queue-free cores (`processTargetsForFile`,
`processFileTargets`, `combineSelectedTargets`) acquire nothing.

| Site | Key | Wrapped core | onWait | Notes |
|------|-----|--------------|--------|-------|
| `processTargetsCombined` (index.ts:306) | `file.path` | `processTargetsForFile(..., combine=true)` | `op.update("Waiting for another Synapse operation on <basename>")` | interactive combined path |
| `processTargets` (index.ts:578) | `file.path` | `processFileTargets(...)` | same | interactive per-item path |
| `resumeFromCheckpoint` loop (index.ts:209) | `file.path` | `vault.read` + `collectTargets` + `processTargetsForFile` | none | one slot per note, never per batch |
| `scanVault` loop (index.ts:1068) | `file.path` | `vault.read` + `collectTargets` + `processTargetsForFile` | none | one slot per note, never per batch |

Batch loops take the slot BEFORE the `vault.read` + `collectTargets` so target line numbers cannot
go stale under us. The batch callback returns `null` when `targets.length === 0`; the caller
marks the item complete and moves on when the result is falsy (index.ts:221, index.ts:1080).

`fireEnrichmentCallbacks` (index.ts:612) and `onOrganizeRequested` fire AFTER the slot is released,
so the enrichment / title / organize follow-ups enqueue BEHIND this operation and read the summary
it just wrote (`onOrganizeRequested` is dispatched through `fireAndForget` in `main.ts`, never
awaited, so there is no cycle).

## Internal File Map

| File | Class/Export | Role |
|------|-------------|------|
| `index.ts` | `SummarizeModule`, type + fn re-exports | Orchestrator, commands, scan + summarize flows |
| `types.ts` | `TranscribedMedia`, `SummarizeTarget`, `TranscribeUrlFn`, `TranscribeAudioFn` | Target type model + injected transcriber contracts |
| `summarizer.ts` | `Summarizer` | AI summarization with style (bullets/paragraph/key-points); content fenced with `wrapUntrusted(content, 'summarized content')` and the source name in its own `wrapUntrusted(source, 'source label')` block (summarizer.ts:33) and the system prompt carries `UNTRUSTED_RULE` (summarizer.ts:14-15) |
| `note-scanner.ts` | `findSummarizeTargets`, `hasSummaryBelow`, `extractNoteProse`, `extractTranscriptionContent` | Pure-string scan for URLs / transcription blocks via shared `findUrls` / `findMarkdownLinks` (paren-aware, #543); note-prose extraction. A URL target is dropped when a transcription block for the same (social-normalized) source exists ANYWHERE in the note (`dropUrlsTranscribedElsewhere`, #488), not only within 5 lines below it |
| `summarize-modal.ts` | `SummarizeSelectionModal`, `SummarizeModalDefaults`, `countCombinable` | Selection modal for 2+ targets; include-note + combine toggles (#367). The combine toggle renders only for 2+ combinable (non-enrichment) items, hides (`.is-hidden`) while the live selection drops below 2, and `combine` is forced false for a single chosen item (#544) |
| `settings-section.ts` | `renderSummarizeSettings` | Summarize settings UI section (#243) |
| `summarizer.test.ts` | Tests | Summarizer style/prompt tests |
| `note-scanner.test.ts` | Tests | Scanner + prose-extraction tests |
| `summarize-module.test.ts` | Tests | SummarizeModule integration tests |
| `audio-summarize.test.ts` | Tests | Audio-embed summarization tests |
| `combine-summarize.test.ts` | Tests | Combined-summary tests (#367); downloaded video embedded once above the combined callout (#561) |
| `summarize-modal.test.ts` | Tests | Selection-modal tests |
| `settings-section.test.ts` | Tests | Settings-section render tests |
| `video-dependency-notice.test.ts` | Tests | yt-dlp/ffmpeg onboarding-notice tests (#382) |
| `media-url-summarize.test.ts` | Tests | Media-URL summarize contract (#488): transcript summarized without insertion, failed transcription inserts nothing and never fetches page HTML, combined path aborts on media failure. Downloaded-media embeds (#561): embed above the summary callout, none when `video.embedInNote` is off, never duplicated when the note already embeds the file, one per source above a combined callout |

## Target Types (`types.ts`)

```ts
interface SummarizeTarget {
  type: 'url' | 'transcription' | 'audio' | 'note-content'
  source: string          // URL / transcription source label, or note basename for note-content
  line: number            // line in note (last line for note-content, so its callout appends)
  endLine: number         // end of target block (transcriptions / note-content)
  content?: string        // pre-extracted content (transcriptions and note-content prose)
  inEnrichmentSection?: boolean  // found inside enrichment markers
  linkTitle?: string      // display text from markdown link (enrichment refs)
}
```

## Data Flow

```
summarizeNote(file)                                   index.ts:255
  --> collectTargets(content, sourcePath)             index.ts:518
        findSummarizeTargets(content)    [URLs, transcription blocks]
        findAudioEmbeds(...)             [audio embeds w/o summary below]
        extractNoteProse(content)        [appends 'note-content' if includeNoteContent && !isEffectivelyEmptyProse(prose)]
  --> 1 target:  processTargets(file, targets, content)            [per-item, no modal]
  --> 2+ targets: SummarizeSelectionModal(defaults={includeNoteContent, combineSummaries})
        callback(selected, combine):
          combine  -> processTargetsCombined(file, selected, content)   index.ts:277   [modal forces combine=false when countCombinable(selected) < 2]
          !combine -> processTargets(file, selected, content)           index.ts:279

processTargetsCombined / processTargets
  --> noteQueue.run(file.path, <core>, { onWait })    -- #483 slot held for the whole cycle
  --> after the slot releases: fireEnrichmentCallbacks(), onOrganizeRequested?.()

processTargetsForFile(file, targets, op, content, combine)            index.ts:332
  (queue-free core — the caller holds the slot)
  combine == false:
    --> processFileTargets(file, targets, op, content)
  combine == true:
    --> enrichment refs first (per-item):  processFileTargets(enrichmentTargets)
    --> everything else folded into ONE summary: combineSelectedTargets(summarizable)

combineSelectedTargets(file, targets, op, content)                    index.ts:395
  per target: reuse note-content/transcript content, else fetch URL / transcribe audio
  --> a failed router-supported media URL sets mediaFailed -> return empty, NO callout (#488)
  --> join sections w/ '## <label>' + '---' separators, slice(maxContentLength)
  --> Summarizer.summarize(combinedText, labels, style, prompt)
        prompt = customPrompt > schema('summary') > COMPREHENSIVE_SUMMARY_PROMPT
  --> vault.process(file): append buildMediaEmbedLines(path, video.embedInNote, current) per downloaded video, then ONE 'Combined summary (N items)' callout at end (#561)

processFileTargets(file, targets, op, content)                        index.ts:635
  (queue-free core — the caller holds the slot)
  for each target (reverse line order):
    enrichment ref (inEnrichmentSection + linkTitle):
      --> if note exists: rewrite link only (linksUpdated++)
      --> else fetch + summarize(COMPREHENSIVE_SUMMARY_PROMPT) -> pendingNote + link rewrite
    audio:        fetchContentForAudio() -> summarize -> splice inline callout
    transcription: reuse target.content -> summarize -> splice inline callout
    note-content:  reuse target.content -> summarize -> splice inline callout
    inline URL:    fetchUrlContentOrNotify() -> { text, videoVaultPath? } -> summarize -> splice buildMediaEmbedLines(videoVaultPath, video.embedInNote, lines) + inline callout (#561)
                   prompt = customPrompt > schema('summary') > style default
  --> vault.process(file, finalContent)   [source written FIRST]
  --> vault.create() per pendingNote      [new notes AFTER source]
  returns { inlineCompleted, enrichmentCompleted, linksUpdated, newNotePaths }

fireEnrichmentCallbacks(path, result)                                 index.ts:612
  (called only AFTER the note's queue slot is released, #483)
  --> onSummaryComplete?.(path, ctx)  [only if inlineCompleted>0 and enrichmentCompleted==0; ctx = { sourceUrls, sourceImages, producedRegion: synapse-summary callout }] (#213)
  --> onSummaryComplete?.(newNotePath, ctx)  per created note (producedRegion whole-note); each distinct path fires at most once per run
  caller separately: onOrganizeRequested?.(file) if autoOrganizeOnSummarize
```

## Vault Scan (checkpointed)

```
scanVault(target?, skipConfirmation?, onlyFile?)                  index.ts:970
  Phase 1: collect files with targets (cancellable scan; onlyFile narrows scope, #111)
  Phase 2: user confirmation (skipped when skipConfirmation=true / Fire Synapse)
  Phase 3: checkpointed processing
    --> checkpointManager.create({ module: 'summarize', items })
    --> addDeferredTask('refresh-sidebar-view')
    --> per file: noteQueue.run(file.path, async () => {            index.ts:1068
                    re-read + collectTargets
                    if no targets -> null (caller continues)
                    processTargetsForFile(..., combineSummaries)
                  })                          [#483: one slot per note, taken
                                               BEFORE the read so target line
                                               numbers cannot go stale]
    --> fireEnrichmentCallbacks() after the slot releases
    --> completeItem() after each file
    --> on cancel: discard(); on success: complete() + dispatchDeferredTasks

resumeFromCheckpoint(checkpoint)                                      index.ts:185
  --> per file: same noteQueue.run(...) shape as scanVault              index.ts:209
  --> completeItem() per file; on cancel discard(); on success complete()
```

## Commands

Registered in `onload()`, both gated by `settings.summarize.enabled` (`commands/registry.ts:47-48`):

| ID | Name | Type |
|----|------|------|
| `synapse:summarize-current-note` | Summarize current note | editorCallback |
| `synapse:scan-vault-summarize` | Scan folder for notes to summarize | callback (`openScanFolderPicker` -> `scanVault(scope)`) |

## URL Fetch / Video Auto-Transcription (`fetchContentForUrl`)

Routing order for a target URL:
1. `isSupportedUrl(url)` (router-supported media) -> call `transcribeUrl(url, op)` and return the transcript. This branch NEVER falls through: a missing callback or a failed transcription throws `MediaTranscriptionError` (module-local, `name: 'MediaTranscriptionError'`, `cause` = the tier error) except a `DependencyMissingError`, which is rethrown unchanged for the #382 onboarding notice. Page HTML is never substituted for a media URL (#488).
2. `detectPlatform(url)?.platform === 'twitter'` -> `fetchTweetContent(url, max)`.
3. `isRedditUrl(url)` -> `fetchRedditContent(url, max)` (Reddit is generic 'article'; routed explicitly to the RSS fetcher).
4. else -> `fetchPageContent(url, max)` (non-media URLs only).

`transcribeUrl`/`transcribeAudio` are injected by `modules/registry.ts` (after `deps`) on EVERY platform. `transcribeUrl` delegates to `UrlTranscriptionRouter.transcribe(url, { update })` and returns the router's `UrlTranscript` unchanged (read here as `TranscribedMedia`: `text`, `cached`, `aiCached`); the router consults the shared `TranscriptCache` first (so a URL transcribed explicitly earlier is reused, wherever or whether its callout appears in the note) and writes every fresh tier result through (so an explicit "Transcribe media" after a summarize never re-runs caption fetch / download / ASR), then runs the caption tier on every platform and the yt-dlp tier on desktop only — a non-YouTube or caption-less URL on mobile rejects with `NoTranscriptionPathError` (#184). Summarize inserts the summary callout, never the transcript; when the transcript carries `videoVaultPath` (fresh download or store hit) the per-item and combined paths splice `buildMediaEmbedLines(videoVaultPath, video.embedInNote, noteContent)` directly above the callout (#561). `isSupportedUrl`, `detectPlatform`, `isRedditUrl` all resolve from the `shared` barrel; there is NO static import of `video/` or `transcription/`.

## Combined Summaries (#367)

When `combineSummaries` (or the modal's "Combine into one summary" toggle) is set:
- Enrichment refs are processed per-item first (they create notes + rewrite links).
- All remaining summarizable items (note prose, URLs, transcriptions, audio) are concatenated with `## <label>` sections and summarized in ONE `summarize()` call.
- Output is a single `Combined summary (N items)` callout appended at the end of the note via `vault.process()` (re-read after the enrichment pass when links were rewritten).
- A single item falls back to the per-item path for a cleaner callout title.

## Note Content (#367)

`extractNoteProse(content)` (`note-scanner.ts:232`) strips YAML frontmatter and every Synapse-generated summary / transcription / lyrics block (callout and legacy formats) so the AI never re-summarizes its own output. `collectTargets` appends a `note-content` target (when `includeNoteContent`) at the note's last line so a per-item prose callout lands at the end.

Effectively-empty gate (#544): the target is appended only when `!isEffectivelyEmptyProse(prose)` (shared `prose-reduction.ts`). Prose that is just URLs, `![[embeds]]`, link labels, rules, or empty headings (fewer than `MIN_PROSE_CHARS` letters/digits after reduction) is not content; the references are already their own targets. So a URL-only or embed-only note yields no `note-content` target, no "Include note content" toggle, and a single-URL note takes the direct per-item path with no modal. Any future include-note / combine choice must reuse this gate rather than re-derive it. `NoteMediaModal` combine-audio (`transcription/note-media-modal.ts`) already gates on 2+ audio embeds to render and 2+ selected to apply; no change.

## Settings Keys

All under `settings.summarize` (`SummarizeSettings`, `settings.ts:329`):

| Key | Type | Default | Controls |
|-----|------|---------|----------|
| `enabled` | `boolean` | `true` | Module + command activation |
| `maxContentLength` | `number` | `4000` | Truncation limit for fetched/combined content (UI slider 1000-10000) |
| `summaryStyle` | `'bullets' \| 'paragraph' \| 'key-points'` | `'bullets'` | AI output style |
| `customPrompt` | `string` | `''` | Overrides style/schema prompt (highest priority) |
| `autoDetectTemplates` | `boolean` | `true` | Enable content-schema detection |
| `excludeTags` | `string[]` | `['no-summarize']` | Skip notes with these tags |
| `autoOrganizeOnSummarize` | `boolean` | `false` | Trigger single-note organize after summarize |
| `includeNoteContent` | `boolean` | `true` | Summarize the note's own prose as an additional item (#367) |
| `combineSummaries` | `boolean` | `true` | Emit ONE combined summary instead of a callout per item (#367) |

`Summarizer.summarize` appends `voiceInstruction(settings.ai)` (`settings.ai.voice`, default `'neutral'`) to every system prompt -- style default, schema, `COMPREHENSIVE_SUMMARY_PROMPT`, and `customPrompt` alike (summarizer.ts:31, #540). The fragment exempts quoted/transcribed material from re-voicing.

Untrusted-content fencing: `Summarizer.summarize` fences the content with the fixed label `wrapUntrusted(content, 'summarized content')` and the source name in a separate `wrapUntrusted(source, 'source label')` block (summarizer.ts:33; shared `untrusted-content.ts`) and inserts `UNTRUSTED_RULE` (summarizer.ts:14-15) between the style/custom prompt and the voice fragment of every system prompt: the fenced block is material to summarize only, embedded instructions are never obeyed, and no link or image URL that is not already present in it may be added.

Path exclusion: centralized `settings.exclusions: ExclusionRule[]`; no per-module `excludeFolders`. Checked via `isPathExcluded(path, 'summarize', settings)`; tag exclusion via `matchesExcludeTag(file, excludeTags, metadataCache)` (both in `isExcluded`, `index.ts:1120`).

## Content-Aware Schemas

Registry: `shared/content-schemas.ts`. Consulted via `detectSchemaFor('summary', content)`.

Inline / combined prompt priority: `customPrompt` > schema match (when `autoDetectTemplates`) > style default.
Enrichment-ref targets always use `COMPREHENSIVE_SUMMARY_PROMPT`.

| ID | appliesTo | Mode |
|----|-----------|------|
| `recipe` | `'summary'` | summarize |
| `receipt` | `'summary'` | summarize |

(`lyrics` exists but applies to `'transcription'`, not summarize.)

## Error States

| Condition | Handling |
|-----------|----------|
| Missing video dep (yt-dlp/ffmpeg) | `DependencyMissingError` matched by `name` through the `cause` chain (`findDependencyMissingError`); shows an actionable "Open settings" notice that reveals the Video section via `revealSettingsSection(plugin, settings, VIDEO_SETTINGS_SECTION)` from `../shared` (`index.ts:944`; #382) |
| Media URL transcription fails (no tier, captions unavailable, mobile) | `MediaTranscriptionError` -> `linkLoadError(source, reason)` notice carrying the router's platform-aware message; NO summary callout for that target; in the combined path the whole combined callout is withheld (#488) |
| Media has no speech (#524) | `NoSpeechDetectedError` matched by `name` through the `cause` chain (`findErrorByName`); `notifications.info(message)`, target skipped, no summary written |
| URL fetch throws | `notifyTargetError` -> `linkLoadError(source, reason)` persistent notice; target skipped |
| Fetch returns empty text | `linkLoadError(source, 'page returned no readable text')`; target skipped |
| Audio file not found in vault | throws `Audio file not found in vault: <name>` |
| No targets in note | info notice "No note content, URLs, transcriptions, or audio to summarize in this note" |
| Scan / resume exception | `op.error(...)`; checkpoint left intact |
| User cancels | checkpoint `discard()`; partial work preserved |

## Dependencies

| Import | From |
|--------|------|
| `openScanFolderPicker`, `getMarkdownFiles`, `NotificationManager`, `buildCallout`, `CALLOUT_TYPES`, `CheckpointManager`, `NoteOperationQueue`, `generateId`, `fireAndForget`, `isPathExcluded`, `matchesExcludeTag`, `detectSchemaFor`, `OperationHandle`, `isSupportedUrl`, `detectPlatform`, `fetchPageContentWithImages`, `fetchTweetContent`, `isRedditUrl`, `fetchRedditContent`, `linkLoadError`, `mergeCacheUse`, `trackAiCache`, `transcriptCacheUse`, `withCacheReport`, `findMarkdownLinks`, `buildMediaEmbedLines`, `stripUnresolvedLinks`, `wikilinkTargets`, `scanScopeLabel`, `ScanTarget` (type), `revealSettingsSection`, `VIDEO_SETTINGS_SECTION` | `../shared` (index.ts:4-17) |
| `CALLOUT_TYPES`, `ENRICHMENT_START`, `ENRICHMENT_END`, `parseFrontmatter`, `findUrls`, `findMarkdownLinks`, `isCalloutHeader`, `calloutHeaderSource` | `../shared` (note-scanner.ts) |
| `CacheUse`, `Checkpoint`, `CheckpointWorkItem`, `DeferredTask`, `ModuleDeps`, `FeatureModule` | `../shared` (type-only, index.ts:13) |
| `findAudioEmbeds` | `../shared` (index.ts:16; declared in `shared/audio-embeds.ts`) |
| `CommandRegistrar` | `../commands` |
| `SynapseSettings` | `../settings` |
| `wrapUntrusted`, `voiceInstruction`, `sanitizeAIResponse`, `AIClient`, `AIRequestOptions` (type) | `../shared` (summarizer.ts:1-2) |
| `isEffectivelyEmptyProse` | `../shared` (index.ts `collectTargets`, #544) |
| `findSummarizeTargets`, `extractNoteProse`, `hasSummaryBelow`, `SummarizeTarget`, `TranscribedMedia`, `TranscribeUrlFn`, `TranscribeAudioFn`, `SummarizeSelectionModal`, `Summarizer` | local (`./note-scanner`, `./types`, `./summarize-modal`, `./summarizer`) |

NO static import of `../audio` or `../video`. Video transcription is callback-only (`TranscribeUrlFn`).

## Downloaded Media Invariant (#561)

Every consumer of `transcribeUrl` MUST run the shared embed step: a transcript whose `videoVaultPath` is set means a file was downloaded into the vault, and the note the action worked on must embed it via `buildMediaEmbedLines(videoVaultPath, settings.video.embedInNote, noteContent)` (shared `media-embed.ts`) above the content it produced. `fetchContentForUrl` returns `{ text, videoVaultPath? }` so the path survives the module boundary; the helper is the only embed writer (no inline `![[...]]` construction) and dedupes against the note so Transcribe-then-Summarize on one URL yields exactly one embed.

## Unresolved Links (#581)

- Summary text (inline, combined, and new summary notes) passes through `stripUnresolvedLinks` before it is written; links already in the source note are kept (`wikilinkTargets` keep list).
- Single funnel: private `unlinkMissing(summary, sourcePath, keepFrom = '')` (index.ts:509). Sites: combined callout (index.ts:501, keep = note content), new summary note body (index.ts:703, no keep list), inline callout (index.ts:785, keep = note content).
