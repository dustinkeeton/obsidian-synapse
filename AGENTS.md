---
last-updated: 2026-12-28
---

# Synapse — Agent Reference

AI-powered Obsidian plugin: stub note elaboration, audio/video transcription (caption-first URL tier on every platform, #184), image OCR, note enrichment (tags, links, references), summarization, note tidying, semantic organization, recursive deep dive note generation, REM wikilink discovery, media insertion (licensed photos, Mermaid diagrams, note-data charts), intake-folder auto-processing, Fire Synapse multi-phase pipeline, and checkpoint-based operation resumability.

## Build and Test

```sh
npm run build          # tsc -noEmit -skipLibCheck && node esbuild.config.mjs production
npm run dev            # esbuild watch
npm test               # vitest run
npm run test:watch     # vitest watch
npm run test:coverage  # vitest run --coverage
npm run lint           # eslint src (flat config: eslint.config.mjs; includes custom synapse/no-unredacted-console rule)
npx tsc --noEmit --skipLibCheck  # type-check only
```

Output: `main.js` (single bundle, Obsidian loads this)

## Module Registry

| Module | Path | Purpose | Public API |
|--------|------|---------|------------|
| main | `src/main.ts` | Plugin entry (lifecycle glue only, #496/#504): settings load/save, service construction, registry-driven module lifecycle, view/ribbon/command registration, cross-module callback injection | `SynapsePlugin` (default) |
| modules | `src/modules/` | Feature-module registry (#504): ordered factory list; construct / settings-gated load / reverse unload loops; per-entry platform gating | `MODULE_FACTORIES`, `constructFeatureModules`, `listFeatureModules`, `loadFeatureModules`, `followRenameInModules`, `unloadFeatureModules`, types (`FeatureModules`, `FeatureModuleKey`, `ModuleEntry`, `ModuleFactoryContext`, `ModuleWiring`) |
| checkpoints | `src/checkpoints/` | Checkpoint recovery UX (#496): startup interrupted-operation prompt, `manage-checkpoints` command, sidebar resume/discard; resume dispatch via injected per-module handlers | `CheckpointRecoveryModule`, `STARTUP_CHECK_DELAY_MS`, `CheckpointRecoveryDeps`, `CheckpointResumeHandler`, `CheckpointResumeHandlers` |
| api | `src/api/` | Versioned public API for external agents (#623) at `app.plugins.plugins.synapse.api`: `capabilities()`, `status()`, modal-free verbs (`elaborate`, `scanFolder`, `deepDive.run` / `continue` / `regenerate`, `proposals.list` / `accept` / `reject`; accept maps each module's `AcceptResult`, #633), long and generating verbs as jobs (`jobs.get` / `wait` / `cancel` / `commit` / `list`, #624); the activity log through `events.since` (#627); per-call or per-feature billing with external generation answered through `jobs.commit`, a per-job call cap and usage total (#626); each verb declares JSON Schemas for its params and its `result` (#628); every verb resolves to a structured result and never throws; stable from 1.7.0, `API_VERSION` (`api/types.ts:12`, now 1) bumps on any breaking change | `createSynapseApi`, `API_VERSION`, `VERB_DEFINITIONS`, `JobRegistry`, `MAX_FINISHED_JOBS`, `FINISHED_JOB_TTL_MS`, `DEFAULT_WAIT_MS`, `MAX_WAIT_MS`, `JobGeneration`, `ExternalRequests`, `EXTERNAL_REPLY_TIMEOUT_MS`, types (`ApiJob`, `ApiJobStart`, `ApiJobStatus`, `ApiJobWait`, `ApiJobUsage`, `ApiEventPage`, `ApiBilling`, `ApiGenerationOptions`, `ApiGenerationRequest`, `ApiGenerationOutput`, `ApiContinuableDeepDive`, `ApiDeepDiveEndReason`, `ApiDeepDiveContinueOptions`, `SynapseApi`, `SynapseApiDeps`, `ApiResult`, `DeepDiveRunResult`, `ScanFolderResult`, `ApiStatus`, `ApiCapabilities`, `ApiVerbSpec`, `ApiParamSpec`, `ApiProposal`, `ApiAcceptOptions`, `ApiAcceptResult`, `ApiKeySource`, …) |
| settings | `src/settings.ts` | Settings interfaces, defaults, model options | `SynapseSettings` (`settings.ts:514`), `DEFAULT_SETTINGS` (`:550`), `AIProvider` (`:20`), `MODEL_OPTIONS` (`:23`), `EffortLevel` (`:64`), `EFFORT_OPTIONS` (`:81`), `TranscriptionProvider` (`:115`), `TRANSCRIPTION_MODEL_OPTIONS` (`:125`), `SYSTEM_ONE_MODEL_OPTIONS` (`:164`), `DeepDiveNestingMode` (`:363`), `AutoAcceptSettings` (`:512`), `IllustrateRunAfterKey` (type re-export from `illustrate/types`, `:11`), one `<Feature>Settings` interface per section (`IllustrateSettings` is declared in `illustrate/types.ts:87`) |
| settings-ui | `src/settings-ui/` | Obsidian settings UI; section registry, cross-feature sections, per-feature model rows (`ai-overrides.ts`), voice card (`voice-setting.ts`, #540), System 1 rows, funding tiles (`funding.ts`) | `SynapseSettingTab` (barrel); internal: `SETTINGS_SECTIONS`, `renderVoiceSetting`, `renderSystemOneCredentials`, `FUNDING_LINKS` / `FundingLink` |
| commands | `src/commands/` | Command registry: developer source of truth + master control (status/flow/context gating), central registrar, drift audit, palette-action derivation | `CommandRegistrar`, `COMMAND_REGISTRY`, `REGISTRY_BY_ID`, `REGISTRY_BY_PIPELINE_KEY`, `isInFlow`, `isPipelineKeyInFlow`, `listPaletteActions`, `FEATURE_ICONS`, `resolveActionIcon`, `auditCommands`, types (`CommandDefinition`, `CommandContext`, `CommandFlow`, `CommandStatus`, `FeatureKey`) |
| pipeline | `src/pipeline/` | Fire Synapse orchestration: ordered multi-phase run over a folder (recursive or top-level-only `ScanTarget`, #589) or single note; table-driven post-op hook builders (enrich -> title check, deep-dive REM #581, illustrate #213, auto-organize; #496) | `SynapseRunner`, `SYNAPSE_PIPELINE`, `buildPostOpHook`, `buildAutoOrganizeHook`, `PipelineModuleKey`, `PipelineModuleMap`, `PipelinePhase`, `PipelineScanFn`, `PostOpHookDeps`, `PostOpSource`, `PostOpTrigger`, `PostOpContext`, `PostOpHook`, `AutoOrganizeTrigger` |
| intake | `src/intake/` | Watches intake folder, auto-routes + pipeline-processes new notes (#111); opt-in adoption of root-level shared captures (#455); a per-device frontmatter claim keeps two synced devices off the same note | `IntakeModule`, `IntakeDispatcher`, `IntakeDeps`, `IntakeRoute`, `SYNAPSE_PROCESSED_FLAG`, `SYNAPSE_PROCESSED_AT_FLAG`, `SYNAPSE_PROCESSING_PREFIX`, `renderIntakeSettings` |
| rem | `src/rem/` | REM: discover linkable references, propose in-place `[[wikilink]]` insertions | `RemModule`, `renderRemSettings`, types |
| illustrate | `src/illustrate/` | Insert Media (#213): AI-chosen spots get a licensed reference photo (Wikimedia Commons / Openverse), an AI Mermaid diagram, or a chart built from the note's own numbers; per-item sidebar review; accept downloads into the attachment folder + inserts embed/callout at the anchor | `IllustrateModule`, `WikimediaProvider`, `OpenverseProvider`, `SourceProvider`, `fetchLinkedPageImages`, `normalizeLicense`, `isLicenseAllowed`, `LICENSE_NAMES`, `DEFAULT_LICENSE_FILTER`, `validateMermaid`, `buildXyChart`, `parseChartData`, `renderIllustrateSettings`, `ILLUSTRATE_FEATURE_TOOLTIP`, types (incl. `MediaProvider`) (placement via `shared/insertion-point.ts`) |
| elaboration | `src/elaboration/` | Stub note detection, AI full-body rewrite proposals (#552: accept replaces the note body under the byte-for-byte preserved frontmatter, `elaboration/index.ts:561-567`; stale-body guard `:541-552`, `ConfirmModal` unless `onStale` says skip/replace, #623), image analysis for proposals | `ElaborationModule`, `renderElaborationSettings`, types (incl. `ElaborationOutcome`, #623; `ElaborationJobOptions`, #626; `ImageAnalyzer` is internal to `image-analyzer.ts`, not barrel-exported) |
| audio | `src/audio/` | Audio transcription (Whisper, Deepgram, local), post-processing | `AudioModule`, `findAudioEmbeds` / `AUDIO_EXTENSIONS` / `AUDIO_EMBED_REGEX` / `AudioEmbed` (re-exported from `shared/audio-embeds.ts`, `audio/index.ts:19-20`), `renderAudioSettings`, `renderTranscriptionSetting`, types |
| video | `src/video/` | Video download (YouTube/TikTok), audio extraction, transcription | `VideoModule`, `AudioExtractor`, `createFfmpegAvailability`, `findVideoUrls` / `VideoUrlEmbed` (re-exported from `shared/video-urls.ts`, `video/index.ts:25,28`), `renderVideoSettings`, types (URL platform helpers `detectPlatform` / `isSupportedUrl` are NOT re-exported here since the module-boundary refactor; import them from `shared`) |
| image | `src/image/` | Image OCR via multi-modal AI (vision models), batch extraction with checkpoints | `ImageModule`, `findImageEmbeds` / `IMAGE_EXTENSIONS` / `IMAGE_EMBED_REGEX` / `ImageEmbed` (re-exported from `shared/image-embeds.ts`, `image/index.ts:12-13`), `renderImageSettings`, types (`ImageExtractor` is internal, not barrel-exported; `preprocessImage` / `arrayBufferToBase64` moved to `shared`) |
| transcription | `src/transcription/` | Unified transcription/OCR UI modals, duration detection, time-range modal, tiered URL-transcription router (#184: YouTube captions → desktop yt-dlp/ffmpeg) | `UnifiedTranscriptionModal`, `NoteMediaModal`, `TimeRangeSlider`, `TimeRangeModal`, `UrlTranscriptionRouter`, `createUrlTranscriptionRouter`, `CaptionStrategy`, `LocalExtractionStrategy`, `NoTranscriptionPathError`, `buildUrlTranscriptBlock`, `fetchYouTubeTranscript`, `insertUrlTranscript`, `appendUrlTranscript`, `transcribeNoteMedia`, `openUnifiedTranscriptionModal`, `detectLocalFileDuration`, `detectUrlDuration`, `formatTimestamp`, `MIN_SLIDER_DURATION`, types (`UrlTranscriptionStrategy`, `UrlTranscript`, `UrlTranscriptOptions`, `TranscriptStore`, `DurationResult`, `YouTubeTranscript`, `ProcessedTranscript`, `ProcessTranscript`, `LocalExtractionDelegate`, `InsertUrlTranscriptDeps`, `UrlTranscriptionRouterDeps`, `NoteMediaTranscriptionDeps`, `UnifiedTranscriptionDeps`, `TimeRangeChoice`, `TimeRangeModalOptions`, `TimeRangeSliderOptions` — all declared in `transcription/types.ts`) |
| enrichment | `src/enrichment/` | Metadata classification, topic extraction, link resolution, external refs, frontmatter | `EnrichmentModule`, `renderEnrichmentSettings`, types |
| summarize | `src/summarize/` | URL and transcription summarization, standalone summary notes, audio-embed summarization | `SummarizeModule`, `renderSummarizeSettings`, `TranscribeUrlFn`, `TranscribeAudioFn` (both return `Promise<TranscribedMedia>`, declared `summarize/types.ts:28-36`), types (`SummarizeTarget`, `TranscribedMedia { text; cached?; aiCached? }`) |
| tidy | `src/tidy/` | Spelling correction and markdown formatting via AI | `TidyModule` (`tidy(file, batchUses?: CacheUse[])`), `renderTidySettings`, `TidySnapshot` |
| organize | `src/organize/` | AI-powered semantic directory structuring for notes; every relocation is a proposal (`proposalKind: 'move' | 'new-directory'`), moved only on accept or under `autoAccept.organize`; pending proposals follow vault renames (`followRename`, #654); intake-owned folders are never a destination (#655); "Undo last organize run" reverts a whole run through `vault.rename` | `OrganizeModule` (incl. `suggestDirectory(text, aiOpts?)`, `organize/index.ts:83` — the folder-suggestion seam the registry hands to deep-dive; `undoOrganizeRun()`), `buildSummaryPath`, `renderOrganizeSettings`, types (`OrganizeProposal`, `OrganizeProposalKind`, `OrganizeSnapshot`, `OrganizeResult`, `ContentAnalysis`, `DirectoryScore`, `NoteTopic`, `OrganizeAction`, `OrganizeProposalStatus`, `Placement*`); `ContentAnalyzer` / `DirectoryMatcher` are internal (no longer barrel-exported) |
| deep-dive | `src/deep-dive/` | Recursive topic extraction and child note generation; modal-free `run` + `regenerate` (#623); run end reasons, capped runs kept and continued (`continueRun`, `listContinuableRuns`, `discardContinuation`, #625); accepted notes, sources, run roots and syllabus notes follow vault renames and moves (`followRename`, #632) | `DeepDiveModule`, `buildDeepDivePath`, `renderDeepDiveSettings`, syllabus-navigator helpers (`computeTraversalOrder`, `buildNavigationContext`, `renderNavigationBlock`, `renderSyllabusContent`, `buildTreeFromNodes`, `syllabusTitle`, `syllabusPath`, `injectNavigationBlock`), types (`DeepDiveRunOptions`, `DeepDiveJobOptions`, `DeepDiveOutcome`, `DeepDiveRegenerateTarget`, `DeepDiveEndReason`, `ContinuableDeepDiveRun`, `DeepDiveProposal`, `DeepDiveRun`, `ExtractedTopic`, `QualityScore`, `DeepDiveProposalStatus`, `DeepDiveRunStatus`, `TraversalNode`, `NavigationContext`; the `SuggestDirectory` injection type lives in `deep-dive/types.ts:158` and is NOT barrel-exported) |
| title | `src/title/` | AI title suggestions for untitled/mismatched notes | `TitleModule`, `isUntitled` (re-export), `renderTitleSettings`, types (`TitleProposal`, `TitleProposalTrigger`, `TitleProposalStatus`, `TitleDuplicateStrategy`) |
| shared | `src/shared/` | AI client (multi-modal + opt-in response cache), file utils, validation, notifications, callouts, frontmatter, checkpoints, per-note operation queue, credential metadata + validation, secret redaction, settings migrations + defaults merge, data-folder migration, content hashing, untrusted-content wrapping, review-toast gate, update check, title predicates, feature-module lifecycle contract (#504), no-speech outcome (#524), cache-hit reporting (#527), unresolved-wikilink guard (#581), collision-aware link targets, in-progress operation registry (#577) | `AIClient`, `AIRequestOptions` (`{ bypassCache?; onCacheHit?; model?; onResponse?; beforeCall?; external? }`; `onResponse(info: AIResponseInfo)` reports provider, wire model, stop reason and token usage of every returned reply, #625; `beforeCall` runs before every dispatch or external request and may refuse it, `external: ExternalGenerator` hands the final messages to the caller instead of a provider, #626; `combineAIOptions` (`shared/ai-options.ts`) joins option sets, chaining callbacks; `replyMeta` reads them from a provider response — `model` is a per-call override, `shared/ai-client.ts:34`; `settings.ai.model` is never mutated; `ANTHROPIC_API_VERSION` `shared/ai-client.ts:140` is module-exported only, not barrel-exported), per-feature AI config (`shared/ai-config.ts`, #619; re-exported `shared/index.ts:4-5`): `resolveAIConfig` / `ResolvedAIConfig`, `aiOverrideFor`, `apiKeyForProvider`, `visionModelOverride`, `switchDefaultProvider`, `effortFor`, `effortStepsFor`, `effortWireValue`, `hasEffortControl`, `anthropicMaxTokens`, `aiRequestTimeoutMs`, `LONG_AI_REQUEST_TIMEOUT_MS` (600000), `EFFORT_LEVELS`, `AI_FEATURE_IDS`, `extraProviders`, `transcriptionKeyProvider`; `DEFAULT_REQUEST_TIMEOUT_MS` (`shared/safe-request.ts`), settings-tab reveal (`shared/settings-section.ts`; re-exported `shared/index.ts:155-156,163`): `revealSettingsSection(plugin, settings, section): void` (feature-detected undocumented `app.setting`), `VIDEO_SETTINGS_SECTION`, `SettingsSectionRef { key; title }`, `preprocessImage` / `PreprocessResult` (`shared/image-preprocess.ts`, moved from `image/`), `arrayBufferToBase64`, `base64EncodedLength`, `NotificationManager` (incl. `setActivitySink`, #627; `readonly inProgress`, `startOperation(label, id?, meta?: InProgressMeta)`, `trackInProgress(label, meta)`; #577), `ActivityLog` / `ActivityEntry` / `ActivityPage` (`shared/activity-log.ts`, #627: `.synapse/activity.jsonl`, redacted, rotated at 512 KB, paged by `since(cursor, limit)`), `settleOnThrow` (settles a tracked op on any throw in its lifetime, `shared/notifications.ts:23`), `InProgressRegistry` / `InProgressEntry` / `InProgressKind` / `InProgressListener` / `InProgressMeta` (`shared/in-progress-registry.ts`, #577; re-exported `shared/index.ts:65-66`), `CheckpointManager`, `NoteOperationQueue`, `TranscriptCache`, `validateCredentials`, `PROVIDER_METADATA`, `decorateCredentialField`, `redactSecrets`, `redactError`, `reviewAction`, `migrateSettings`, `deepMergeSettings`, `migrateDataFolder`, `hashString`/`contentKey`, `wrapUntrusted` / `withUntrustedPolicy` / `stripUntrustedMarkers` / `UNTRUSTED_CONTENT_POLICY`, `findAvailableVaultPath`, `ModuleDeps`, `FeatureModule`, `FeatureSettingsKey`, `UpdateChecker`, `isNewerVersion`, `isUntitled`, `isGenericTitle`, `voiceInstruction` / `VOICE_OPTIONS` / `VoiceMode` / `VoiceSettings` (`shared/voice.ts`, #540; re-exported `shared/index.ts:192-193`), `NoSpeechDetectedError`, `isNoSpeechError`, `hasSpeechContent`, `isWorthPostProcessing`, `noSpeechNotice`, `NO_SPEECH_MESSAGE`, `MIN_TRANSCRIPT_CHARS_FOR_AI`, `CacheUse` (`{ transcript?; ai?; systemOne? }`), `mergeCacheUse`, `transcriptCacheUse`, `trackAiCache`, `withCacheReport` (`usedCache` is module-internal), `DecisionClient` / `DecisionLaneError` / `choice` / `score` / `noul` / `answerConfidence` / `chunkQuestions` / `DecisionRequestOptions` (`shared/decision-client.ts`, #558), `routeByConfidence` / `partitionByConfidence` (`shared/confidence-router.ts`), `safeRequest` / `ApiRequestError` (`shared/safe-request.ts`), `stripUnresolvedLinks` / `wikilinkTargets` / `linkResolves` / `LinkResolver` / `StripLinksOptions` (`shared/link-guard.ts`, #581; re-exported `shared/index.ts:100-101`), `linkpathFor(app, path): string | null` / `LinkpathFor` (`shared/linkpath.ts`: bare basename while no other note shares it, else the folder-qualified path; null when that path holds `#` `^` `|` `[` `]`; re-exported `shared/index.ts:102-103`), `jobOpId` / `jobIdOf` / `JOB_OP_MARKER` / `JobOperationLog` / `JobOperation` / `JobOperationState` (`shared/job-operations.ts`, #624; `NotificationManager.jobOps`, `.cancelJob(jobId)`), `OperationOutcome` / `OperationStatus` (`shared/operation-outcome.ts`, #624: status completed / failed / cancelled, message, proposalIds, writtenPaths, cacheUse), `noteIsGone` / `runUnlessGone` (`shared/vanished-note.ts`: a batch skips a note deleted or moved away mid-run), `NoteProposalStore` / `NoteProposal` / `MovePath` / `isNoteProposal` / `proposalFileStem` (`shared/note-proposal-store.ts`, #654: base of every proposal store but deep dive's; proposals follow vault renames), `AcceptResult` / `AcceptStatus` / `acceptApplied` / `acceptNotApplied` / `acceptWrote` / `PROPOSAL_NOT_FOUND` / `PROPOSAL_NOT_PENDING` / `SOURCE_NOTE_MISSING` (`shared/accept-result.ts`, #633: what every module's `acceptProposal` did — status applied / partial / skipped / conflict / failed, the vault paths written, a reason; a write error still throws), `openScanFolderPicker` / `ScanFolderPickerModal` / `ScanFolderSuggestion` / `toScanScope` / `scanScopeLabel` / `ScanScope` / `ScanTarget` (folder-scan scope, recursive or top-level-only; #589; re-exported `shared/index.ts:75,81-84`), `generateId` / `isValidCheckpointId` / `randomToken` (`shared/id-utils.ts`; `randomToken(bytes = 8): string` is CSPRNG hex for OS-temp file names, `shared/id-utils.ts:16`; re-exported `shared/index.ts:205`), `findAudioEmbeds` / `AUDIO_EXTENSIONS` / `AUDIO_EMBED_REGEX` / `AudioEmbed` (`shared/audio-embeds.ts`, audio-embed scan incl. the already-transcribed skip; re-exported `shared/index.ts:243-244` and by the `audio` barrel), `findVideoUrls` / `VideoUrlEmbed` (`shared/video-urls.ts`, video-URL scan incl. the already-transcribed skip; re-exported `shared/index.ts:245-246` and by the `video` barrel), `findImageEmbeds` / `IMAGE_EXTENSIONS` / `IMAGE_EMBED_REGEX` / `ImageEmbed` (`shared/image-embeds.ts`, image-embed scan incl. the already-extracted skip; re-exported `shared/index.ts:247-248` and by the `image` barrel), `sanitizePublicUrl` / `isPrivateHost` / `assertVaultRelativePath` (`shared/validation.ts`: `sanitizePublicUrl(url)` = `sanitizeUrl` + rejects loopback / private-network / link-local / multicast / reserved / unqualified hosts via `isPrivateHost(hostname)`; `assertVaultRelativePath(path)` rejects an empty or absolute path, a `..` segment, a null byte; re-exported `shared/index.ts:249`), file/validation utils, callout registry |
| views | `src/views/` | Unified proposal/checkpoint/in-progress sidebar (#577) + registry-driven Synapse actions sidebar; sidebar activation/refresh + registry command dispatch helpers (#496) | `UnifiedProposalView`, `UNIFIED_VIEW_TYPE`, `UnifiedItem`, `SynapseActionsView`, `SYNAPSE_ACTIONS_VIEW_TYPE`, `activateUnifiedView`, `activateSynapseActionsView`, `refreshUnifiedView`, `watchInProgress`, `UnifiedViewSources`, `activeMarkdownFile`, `runRegisteredCommand`, `PROPOSAL_KINDS`, `ProposalKind`, `UnifiedViewCallbacks`, `SynapseActionsCallbacks`, proposal-styles (`SYNAPSE_COLOR_TOKENS`, `FEATURE_COLOR_TOKENS`, `cardClass`, `badgeClass`, `reviewPaneLabelClass`, `actionsGroupClass`) |
| onboarding | `src/onboarding/` | First-run welcome gate + required-API-key emphasis (#89) | `needsApiKey`, `planFirstRun`, `runFirstRunOnboarding`, `applyApiKeyEmphasis`, `FirstRunPlan`, `FirstRunDeps`, `EmphasisTarget`, `WELCOME_MESSAGE`, `WELCOME_NOTICE_DURATION_MS`, `REQUIRED_FIELD_CLASS`, `API_KEY_DESC`, `API_KEY_REQUIRED_DESC`, `API_KEY_NO_SUBSCRIPTION_NOTE` |
| brand-icons | `src/brand-icons/` | Registers Synapse SVG icons (S-Signal identity mark + feature glyphs) | `registerSynapseIcons`, `SYNAPSE_ICONS`, `SYNAPSE_ICON_SVG` |
| changelog | `src/changelog/` | In-app "What's new" modal; parses build-inlined `CHANGELOG.md` (#375) | `parseChangelog`, `renderChangelog`, `stripInlineMarkdown`, `ChangelogEntry`, `ChangelogSection`, `ChangelogModal` |
| properties-fold | `src/properties-fold/` | Auto-fold a note's Properties panel on open (#381) | `registerPropertiesAutoFold`, `applyPropertiesFold`, `foldActiveNoteProperties`, `foldPropertiesIn`, `METADATA_CONTAINER_SELECTOR`, `PROPERTIES_COLLAPSED_CLASS`, `PROPERTIES_COLLAPSE_INDICATOR_SELECTOR` |

## MCP shim (`mcp/`, #628)

A separate Node package (`synapse-mcp`, own `package.json` / lock, runtime dependency `@modelcontextprotocol/sdk` only; never bundled into `main.js`). An MCP client launches it over stdio; it calls the plugin's public API through `obsidian eval` (desktop, Obsidian 1.12+ CLI). The plugin opens no port.

| File | Role |
|------|------|
| `mcp/src/bridge.ts` | `ObsidianBridge.call(verb, args)`: runs `obsidian eval code=<expr> [vault=]` (`execFile`, no shell); `buildExpression` checks the verb path against `^[A-Za-z]+(\.[A-Za-z]+)?$` and own members of the api object, passes arguments as a JSON string literal, or over `INLINE_ARGS_MAX_CHARS` (8 KB) through a 0600 file in the OS temp folder or `SYNAPSE_MCP_TEMP_DIR` (`tempDir`) the expression reads and deletes (argv caps: Windows 32,767 chars, Linux 128 KiB); `parseOutput` reads the CLI's `=> ` line; `BridgeError` for CLI / plugin-missing failures, its message redacted by the shim's own `redactSecrets` (a copy of `shared/redact.ts`'s pattern) |
| `mcp/src/tools.ts` | `toolsFromCapabilities`: one tool per available verb (`.` -> `_`), named arguments from `params`, output schema from `result` (long verbs: the `jobs.wait` result; non-object results wrapped as `{ value }`); `positionalArgs` refuses unknown names; `destructiveHint` on verbs that write notes or delete proposals (incl. `proposals.reject`), `openWorldHint` on long verbs, `proposals.accept` and `jobs.commit` |
| `mcp/src/jobs.ts` | `runJob`: start a long verb, follow it with `jobs.wait` in `pollMs` (5 s) slices up to `maxWaitMs` (10 min), progress notifications on each new status line plus a heartbeat every `pollMs` (sampling included, so a client resetting its timeout on progress never cancels a slow job), `jobs.cancel` on the call's abort (including one that landed during the start call), `awaiting-output` answered through sampling + `jobs.commit` (or handed back); a failed bridge call after the start returns `{ ok: false, jobId, job, error }`, never cancelling |
| `mcp/src/sampling.ts` | `toSamplingParams` (system messages -> `systemPrompt`, one sampling message per content block, `maxTokens` 16384), `toGenerationOutput` (`maxTokens` stop -> `truncated`) |
| `mcp/src/resources.ts` | `synapse://status`, `synapse://proposals`, `synapse://jobs`, `synapse://deep-dives/continuable` |
| `mcp/src/server.ts` | `createServer({ call, maxWaitMs?, pollMs?, sampling?, samplingTimeoutMs? })`: low-level SDK `Server`; sampling requests time out after `DEFAULT_SAMPLING_TIMEOUT_MS` (25 min, under the plugin's 30-min request expiry; the SDK default is 60 s); tools re-listed from `capabilities()` on every `tools/list`; a call to a cached-unavailable verb re-reads capabilities first, and a changed available set sends `tools/list_changed`; `ok: false` -> `isError` with structured content |
| `mcp/src/index.ts` | stdio entry; env `SYNAPSE_VAULT`, `OBSIDIAN_CLI`, `SYNAPSE_MCP_MAX_WAIT_MS`, `SYNAPSE_MCP_SAMPLING=off`, `SYNAPSE_MCP_SAMPLING_TIMEOUT_MS`, `SYNAPSE_MCP_TEMP_DIR` |

Tests (`mcp/src/*.test.ts`, vitest): `server.test.ts` connects a real SDK `Client` over `InMemoryTransport` to tools generated from the plugin's real `VERB_DEFINITIONS` (loaded from `../src` by `__fixtures__/plugin.ts`, `obsidian` aliased to the plugin's mock), so the client enforces every output schema. CI job `mcp` (`.github/workflows/ci.yml`) runs typecheck, test and build. Setup docs: `mcp/README.md`.

## Dependency Graph

```
main.ts
  |-- settings.ts  (type-only: ProposalKind from views/types, ExclusionRule + FeatureId from shared/exclusions (settings.ts:6), TitleDuplicateStrategy from title/types, IllustrateSettings + IllustrateRunAfterKey from illustrate/types (settings.ts:10), VoiceMode from shared/voice (settings.ts:13) — all erased; PLUS runtime value CURRENT_SETTINGS_VERSION from shared/settings-migrations, the sanctioned settings->shared edge — no cycle: settings-migrations imports only shared/exclusions, which imports only shared/frontmatter-utils (obsidian-only))
  |-- modules/ --> every feature barrel (runtime; the only file besides settings-ui that imports them all), shared/ (ModuleDeps / FeatureModule / FeatureSettingsKey types), settings.ts (types), obsidian Platform
  |-- settings-ui/ --> settings.ts, shared/, views/, every feature barrel's render<Feature>Settings, onboarding/, properties-fold/, changelog/ (type-only edge to main)
  |-- onboarding/ --> settings.ts (type-only), shared/ (redactError runtime; NotificationManager type)
  |-- checkpoints/ --> shared/ (redactError runtime; CheckpointManager/NotificationManager/Checkpoint types), commands/ (CommandRegistrar type, checkpoints/types.ts:2); resume dispatch via injected CheckpointResumeHandlers (never imports a feature module)
  |-- api/ --> shared/ (redactSecrets, resolveAIConfig, AI_FEATURE_IDS, transcriptionKeyProvider, generateId; JobOperation / OperationOutcome types), pipeline/ (SYNAPSE_PIPELINE runtime; PipelineModuleMap type), views/ (PROPOSAL_KINDS runtime; ProposalKind type), settings.ts + modules/ (types only); feature modules reached only through the injected `FeatureModules` record and scan table (never imports a feature barrel)
  |-- brand-icons/ --> obsidian only
  |-- changelog/ --> CHANGELOG.md (build-inlined text); type-only edge to main
  |-- properties-fold/ --> settings.ts (type-only); type-only edge to main
  |-- commands/   (depends on NOTHING in src/ — never in a cycle)
  |-- shared/     (base layer: depends on NO feature module; owns url-detector; ONE type-only edge to commands/ — CommandRegistrar in feature-module.ts, erased at compile time; TWO runtime value edges to settings.ts — DEFAULT_SETTINGS in shared/settings-reset.ts:1 and EFFORT_OPTIONS in shared/ai-config.ts:1 — plus interface-only imports from settings.ts in shared/ai-client.ts:2, shared/ai-config.ts:3, shared/decision-client.ts:1, shared/feature-module.ts:2, shared/provider-metadata.ts:10, shared/settings-reset.ts:2, shared/settings-section.ts:3, shared/update-checker.ts:3; no cycle because settings.ts reaches shared only through shared/settings-migrations.ts -> shared/exclusions.ts -> shared/frontmatter-utils.ts, which imports obsidian alone)
  |-- pipeline/ --> commands/ (isPipelineKeyInFlow), shared/ (fireAndForget; SourceContext type), settings.ts (type-only: IllustrateRunAfterKey — pipeline/post-op-hooks.ts:3; SynapseSettings — pipeline/types.ts:3); modules injected via PipelineModuleMap / PostOpHookDeps
  |-- views/ --> type-only: elaboration, enrichment, organize, deep-dive, title, rem, illustrate, shared (Checkpoint, NotificationManager, InProgressKind, InProgressEntry, InProgressRegistry), commands (CommandDefinition, FeatureKey);
  |            runtime: shared (fireAndForget, views/unified-proposal-view.ts:10 + views/view-activation.ts:2 + views/command-runner.ts:4; describeInsertion, views/unified-proposal-view.ts:10), commands (FEATURE_ICONS, views/synapse-actions-view.ts:3; REGISTRY_BY_ID, views/command-runner.ts:3), obsidian MarkdownView (views/command-runner.ts:1)
  |-- elaboration/ --> shared/, commands/ (ImageAnalyzer uses shared AIClient + shared preprocessImage; NO image/ edge)
  |-- audio/ --> shared/, settings.ts (runtime value TRANSCRIPTION_MODEL_OPTIONS, audio/transcription-models.ts:1) (no commands import: the registrar arrives through ModuleDeps; no video edge: the ffmpeg clip/concat surface is the structural `AudioClipper` interface in audio/types.ts:36)
  |-- video/ --> shared/ (CheckpointManager, url-detector, video-urls), commands/, audio/ (AudioModule runtime value edge — reuses transcription pipeline; plus `import type { AudioClipper }` in video/ffmpeg-availability.ts:1)
  |-- image/ --> shared/ (CheckpointManager, AIClient, preprocessImage, image-embeds, callouts, validation) (no commands import: the registrar arrives through ModuleDeps)
  |-- transcription/ --> audio/ (type-only: TranscriptionResult, transcription/types.ts:6 — NO runtime feature import), settings.ts (type-only), shared/ (audio-embeds, video-urls, image-embeds scanners + AudioEmbed/VideoUrlEmbed/ImageEmbed types; url-detector incl. detectPlatform, validation, callouts, redact, json-utils, node-loader; TimeRange/NotificationManager/NoteOperationQueue types)
  |-- enrichment/ --> shared/, commands/
  |-- summarize/ --> shared/ (incl. isSupportedUrl/detectPlatform), commands/ (findAudioEmbeds resolves from shared/audio-embeds, summarize/index.ts:16); URL transcription injected at runtime (modules/registry.ts summarize entry -> ModuleWiring.transcribeUrl -> UrlTranscriptionRouter.transcribe; NO static audio/video/transcription import edge)
  |-- tidy/ --> shared/, commands/
  |-- organize/ --> shared/, commands/
  |-- deep-dive/ --> shared/, commands/ (NO organize import: folder suggestion arrives as the registry-injected `SuggestDirectory` callback, modules/registry.ts:114)
  |-- title/ --> shared/, settings.ts (SynapseSettings interface only)
  |-- rem/ --> shared/, commands/
  |-- illustrate/ --> shared/ (barrel only), commands/ (type-only CommandRegistrar); providers/ via requestUrl only
  +-- intake/ --> shared/ + settings.ts (SynapseSettings interface only, intake/index.ts:3); no feature module (cross-module work via injected IntakeDeps.fireOnFile / transcribeUrlToNote)
```

Key constraints:
- ACYCLIC. `shared` and `commands` are base layers depending on no feature module. The former
  `shared ⇄ video` cycle was eliminated by moving `url-detector.ts` into `shared`; the edge is now
  one-directional `video → shared` (correct layering).
- `commands` imports nothing in `src/`; `pipeline` imports `commands` + `shared` but never the feature modules
  (they are injected via `PipelineModuleMap` / `PostOpHookDeps` in main.ts). `checkpoints` likewise reaches
  feature modules only through the injected `CheckpointResumeHandlers`.
- `intake` imports only `obsidian`, `src/shared/*` and the `SynapseSettings` interface from `settings.ts` (`intake/index.ts:3`, erased); all cross-module work goes through `IntakeDeps`.
- `modules/registry.ts` (#504) is the one place that names every feature module: `MODULE_FACTORIES` order = construction = load order, unload is the reverse. Every module constructor takes `ModuleDeps` (`plugin`, `getSettings`, `notifications`, `checkpointManager`, `registrar`, `noteQueue`) first; module-specific inputs (auto-accept getter, an `AudioClipper` for audio — a `video/AudioExtractor` instance on desktop, `undefined` elsewhere, `modules/registry.ts:80`; `AudioModule` for video; organize's `suggestDirectory` lambda for deep-dive, `modules/registry.ts:114`; summarize transcribe callbacks; `IntakeDeps`) follow positionally and are supplied by the entry's `create`. Platform gating is the entry's `platform` predicate (video: `Platform.isDesktop`), never a `main.ts` special case. Disabled modules are still constructed (reachable by views/hooks), only their `onload()` is skipped. `registry.test.ts` asserts every `src/<feature>/index.ts` `export class *Module` is constructed by the registry.
- `video` depends on `audio` (runtime `AudioModule` import plus `import type { AudioClipper }`, `video/ffmpeg-availability.ts:1`); `audio` imports nothing from `video` — `AudioClipper` (`audio/types.ts:36`) is the structural clip/concat/checkDependencies surface that `AudioExtractor` satisfies. The only remaining type-only back-edge (erased at compile time, no runtime cycle) is `shared/settings-section.ts:1 → main` (`import type SynapsePlugin`)
- `transcription` owns the URL-transcription tier router (#184: `CaptionStrategy` on every platform, `LocalExtractionStrategy` desktop-only via an injected `VideoModule.processUrl` delegate) plus the modals; media decoding/AI work stays in `audio`, `video`, `image`
- `summarize` has NO static import of `audio`, `video` or `transcription`; URL-platform helpers (`isSupportedUrl`/`detectPlatform`) resolve from `shared/url-detector` and `findAudioEmbeds` from `shared/audio-embeds`. It receives a URL-transcription callback (delegating to `UrlTranscriptionRouter.transcribe`, on every platform) and an audio transcribe callback via constructor injection. A router-supported media URL is only ever transcribed — never page-fetched — and a failed transcription inserts no summary (#488)
- Every URL-transcription path (unified modal, note-media batch, summarize, intake) shares ONE `UrlTranscriptionRouter` constructed over `SynapsePlugin.transcriptCache` (`shared/transcript-cache.ts`, #488): tier results are written through and later requests for the same canonical URL (+ time range) are served from the store unless `forceRefresh` is set. `forceRefresh` also dispatches the tier's AI post-processing fresh (#527; `UrlTranscriptOptions.forceRefresh`, `transcription/types.ts:18`); `UrlTranscript.aiCached` (`transcription/types.ts:49`) is never persisted — `toCachedTranscript` (`transcription/url-transcription.ts:95-98`) drops it, and a store hit sets `cached: true` (`:105`)
- Cache use is reported, never silent (#527): `AIRequestOptions.onCacheHit` (`shared/ai-client.ts:32`) fires only on a response-cache replay (`shared/ai-client.ts:459`), never on a dispatch or a coalesced join. The response-cache key is `contentKey([messages, provider, model, effort])` over the feature's `resolveAIConfig` result (`shared/ai-client.ts:433-438`); a per-call `opts.model` replaces the model and re-clamps effort through `effortFor` (`:427-429`), so a vision-model call never replays a default-model response. `trackAiCache(use)` builds the option that flips `CacheUse.ai`; `transcriptCacheUse(result)` maps a router result's `cached`/`aiCached`; `mergeCacheUse` folds per-note uses; `withCacheReport(message, uses, unit?)` (`shared/cache-notice.ts:70`) appends the finish-line note — one item names the cache(s) used, a batch reports `N of M <unit>s served from cache`. Every AI-calling module's operation toast and the URL inserts (`transcription/insert-url-transcript.ts:62,94`) finish through it
- No speech is a typed outcome (#524): `NoSpeechDetectedError` (`shared/no-speech.ts`) is thrown at the `Transcriber` seam and re-checked by `AudioModule.transcribe`, the extraction tier, and the router; write sites notify and write nothing, the transcript store never receives it, and blank transcripts never reach an AI prompt
- `deep-dive` reuses `organize` for auto-organize nesting mode ONLY through the injected `SuggestDirectory` callback (`deep-dive/types.ts:158`; registry passes `(text, aiOpts) => organize.suggestDirectory(text, aiOpts)`); the score floor `SUGGEST_DIRECTORY_MIN_SCORE = 0.6` lives in `organize/index.ts:44`
- Per-feature models: every `new AIClient(getSettings, feature)` names its `AIFeatureId`; `chat()` resolves provider/model/key per call via `resolveAIConfig(settings, feature)` (`shared/ai-config.ts`) and keys the response cache on the resolved provider + model. A non-default provider's key comes from `ai.providerKeys`; Ollama shares `ai.ollamaEndpoint`. Elaboration and title dedup keys use the resolved pair. Transcription is the first row of the same per-feature list (`audio.transcriptionProvider` + `audio.transcriptionModel`) and shares the vendor keys (`apiKeyForProvider`; Deepgram in `ai.providerKeys.deepgram`); the `audio` feature id is transcript post-processing
- Request shape (#596): no provider receives `temperature`, `top_p`, `top_k`, or an Anthropic `thinking` field. Only Anthropic receives an output cap: `max_tokens = anthropicMaxTokens(effort)` (`shared/ai-config.ts`) = 16384 for Default/Low/Medium, 21333 for High/Max (non-streaming requests past ~10 min are refused; streaming is #614); every chat request's client timeout is `aiRequestTimeoutMs(provider, model, effort)` (`shared/ai-config.ts`) = 600s for a model with an effort control at any step but Low (Default counts as reasoning), else `DEFAULT_REQUEST_TIMEOUT_MS` 120s; `anthropic-version: 2026-10-21` (`ANTHROPIC_API_VERSION`, `shared/ai-client.ts`). OpenAI stays on Chat Completions with system messages sent as role `developer`. Effort is one user scale, Default / Low / Medium / High / Max (`EffortLevel`; Default sends nothing); `EFFORT_OPTIONS` (`settings.ts`) is the internal clamp table mapping each step to the wire value via `effortWireValue`: Anthropic `output_config.effort` and OpenAI `reasoning_effort` as-is; Gemini `thinkingConfig.thinkingLevel` LOW/MEDIUM/HIGH (Max -> HIGH); Ollama gpt-oss `think` low/medium/high (Max -> high); other Ollama thinking models (qwen3.x, gemma4, deepseek-r1) `think: false` at Low only. Truncation throws before any text is returned or cached: OpenAI `finish_reason: length`, Anthropic `stop_reason: max_tokens` / `model_context_window_exceeded`, Gemini `MAX_TOKENS` / `CONTINUATION`, Ollama `done_reason: length`. The response-cache key is `[messages, provider, model, effort]`; caching follows `ai.cacheResponses` only (AIClient and DecisionClient). `shared/ai-config.ts` imports the `EFFORT_OPTIONS` value from `settings.ts` (a runtime `shared -> settings` edge like `settings-reset.ts`; `settings.ts` never imports `ai-config`, so no cycle). Changing the default provider goes through `switchDefaultProvider(ai, provider)` (`shared/ai-config.ts`), which moves the old default's `apiKey` into `providerKeys` and the new default's saved key into `apiKey`. Title and elaboration reject keys hash provider + model, not effort
- `image` module uses multi-modal `AIClient.chat()` with `ContentBlock[]` for vision; both `image/extractor.ts` and `elaboration/image-analyzer.ts` use the `image` feature client and pass `visionModelOverride(settings)` as `AIRequestOptions.model` (`image.visionModel`, superseded by an `image` override) — no module mutates `settings.ai.model`
- `elaboration` module includes `ImageAnalyzer` for analyzing images in notes during proposal generation
- All feature modules depend on `shared`; no circular dependencies
- Modules with resumable scans (elaboration, enrichment, audio, video, image, summarize, organize, deep-dive, rem, illustrate) retain `CheckpointManager` from `ModuleDeps`; `tidy`, `title`, `intake` receive the bundle but do not keep it; `transcription` is not a module
- Every feature whose write follows read -> AI -> write receives the single `NoteOperationQueue` (#483): audio, video, image, elaboration, enrichment, title, summarize, tidy, organize, deep-dive, illustrate, rem (single-note `remScanNote` only, #585) — plus `transcription/insert-url-transcript` via `InsertUrlTranscriptDeps.noteQueue`. Public entry points take the note's slot exactly ONCE and delegate to a queue-free private core; acquiring twice (the same key or a second one) would deadlock. Batch scans take one slot per note, never one per batch. Writes to OTHER notes while holding a key stay unqueued by design (title backlink remediation + merge targets, deep-dive syllabus/sibling nav, organize summary notes).
- Unqueued by design, because they re-derive inside the atomic callback instead of writing a pre-computed snapshot: `rem` accept/undo (`rem/index.ts:449,531` — `vault.process` validates scan-time offsets against fresh content, re-locates stale ones, drops what cannot be found) and `intake` stamp/move/breadcrumb (`intake/index.ts:552,624` `vault.process`, `:645` `fileManager.renameFile` — frontmatter stamps and a separate log note, run after every pipeline phase has finished). `SynapseRunner.fireOnFile` awaits its phases in sequence, so each phase acquires and releases the note's slot in turn
- `views` imports feature modules as types only; its runtime imports are `fireAndForget` + `describeInsertion` (`shared`), `FEATURE_ICONS` + `REGISTRY_BY_ID` (`commands`), and `MarkdownView` (`obsidian`). Sidebar activation/refresh (`view-activation.ts`) reads proposals through the injected `UnifiedViewSources`
- In-progress rows (#577): `NotificationManager.inProgress` (`shared/notifications.ts:172`) is the single `InProgressRegistry`. Opt-in only: `startOperation(label, id, meta)` (`:228`) -> cancellable row ended by finish/error/cancel; `trackInProgress(label, meta)` (`:382`) -> non-cancellable row for toast-less work (illustrate post-op, REM single-note, title suggest/mismatch). `startOperation` opt-in sites: elaboration, enrichment, organize (not `organize-undo-run`), deep-dive, illustrate, rem; summarize, tidy, audio, video, image, intake pass no meta. Sidebar Cancel -> `onCancelInProgress` -> `NotificationManager.cancelOperation(id)` (`:435`), same path as the toast's Cancel. `views.watchInProgress` re-runs `refreshUnifiedView` on an id-set change and pushes rows only on a progress tick
- Public-API jobs (#624): `api.scanFolder`, `api.elaborate`, `api.deepDive.run`, `api.deepDive.continue` (#625) and `api.deepDive.regenerate` (#626) return `{ ok, jobId }` at once (`api/jobs.ts` `JobRegistry`). The job id rides `ScanScope.jobId` / `DeepDiveRunOptions.jobId` (never persisted) into the module, which names its scan / generate ops `jobOpId(base, scope)` = `<base>@job:<jobId>` (`shared/job-operations.ts`). `NotificationManager.jobOps` records every tagged op (progress, end state); job status = cancelled (a tagged op actually ended cancelled) > failed (result `ok: false` or a tagged op errored) > completed. `jobs.cancel` -> `NotificationManager.cancelJob` -> `cancelOperation` on each tagged op, the toast's Cancel path, returning the count stopped; ops a cancelled job starts later are cancelled at once. Finished jobs are kept 1 h / last 50, in memory. Exclusion rules apply to agent runs: `elaborate`, `deepDive.run` / `continue` / `regenerate` on an excluded note start a job that fails before any model call (`elaboration/index.ts:429`, `deep-dive/index.ts:503,643,413`; `regenerate` checks `sourceNotePath` and, for an accepted proposal, `proposedPath`)
- External generation (#626): `elaborate` and the `deepDive` verbs run as jobs whose billing is `options.billing` ?? the feature's `agentBilling` setting (`elaboration.agentBilling`, `deepDive.agentBilling`, default `plugin-key`). The api's `JobGeneration` (`api/external.ts`) builds `AIRequestOptions` (`beforeCall` call cap via `maxCalls`, `onResponse` usage total, and with `external` billing `ExternalRequests.generate`) that ride `{ jobId, ai }` into `ElaborationModule.scanNote` / `DeepDiveModule.run` / `continueRun` / `regenerate`, which join them into every model call with `combineAIOptions`. An external request pauses the job (`status: 'awaiting-output'`, `requests` with the final fenced messages) until `jobs.commit` answers it; the text then takes the same post-processing and queue-held write as a provider reply. Unanswered requests fail after `EXTERNAL_REPLY_TIMEOUT_MS` (30 min); `jobs.cancel`, a toast / sidebar Cancel (`JobOperationLog.onCancelled`) and job finish fail pending requests. External calls skip the response cache and coalescing. A refused call (cap, cancel, expired request) is a `JobCallRefusedError` (`shared/ai-options.ts`) that every AI-failure fallback on the job's path rethrows, so the job stops rather than producing less. Commands run in Obsidian, folder scans, other features, post-op hooks after an accept, and the System 1 lane always bill their own keys
- Stop reasons and run end reasons are recorded (#625): `AIRequestOptions.onResponse` (`shared/ai-client.ts:36`) receives an `AIResponseInfo` (provider, wire model, provider-native `stopReason`, `usage`, `cached`) for every returned reply; the response cache stores it with the text, so a replay reports the original dispatch's values with `cached: true`; a coalesced join reports the shared request's values with `joined: true`. `usage.outputTokens` includes reasoning tokens for every provider. A truncated reply still throws and reports nothing. Elaboration and deep-dive proposals persist it as `generation`. `DeepDiveRun.endReason` is `cap` | `exhausted` | `cancelled` | `error`; a `cap` run keeps `pending`, and `DeepDiveModule.continueRun` generates the rest under a fresh cap from the finish toast's Continue, the sidebar's "Capped deep dives" banner, or `api.deepDive.continue`; `api.status().continuableDeepDives` lists such runs
- Path exclusion is centralized (#307): the single `settings.exclusions: ExclusionRule[]` (model + matcher in `shared/exclusions.ts`) replaces the former per-module `excludeFolders` fields. Modules gate via `isPathExcluded(path, FeatureId, settings)` / `findMatchingRule`. Tag exclusion (`excludeTags`) stays per-module. `main.loadSettings()` runs a one-time `buildMigratedExclusions()` migration for upgraders whose persisted data has no `exclusions` key
- No dangling wikilinks (#581): every write of AI-generated or fetched text runs `stripUnresolvedLinks(text, metadataCache, notePath, { keep? })` (`shared/link-guard.ts`) so a `[[link]]` to a missing note becomes plain text. Sites: audio (single/batch/combined), video batch, image OCR (single/batch), intake article append, `transcription/insert-url-transcript` (`insertUrlTranscript`, `appendUrlTranscript`), summarize (private `unlinkMissing`, 3 sites), elaboration accept (keep = note's existing links + user-typed review-edit links), deep-dive accept, illustrate accept (captions + blocks), enrichment (`linkResolves` filter on Related Notes + frontmatter strings). Deep-dive generation asks for no `[[wikilinks]]`; REM proposes links only to existing notes. Title remediation (deterministic, no AI text) keeps folder-qualified links pointing at the moved note (`title/backlink-remediation.ts:84`)

Sanctioned exceptions:
- `shared/in-progress-registry.ts:4` `InProgressKind` duplicates `views/types` `ProposalKind` (`shared` cannot import `views`); `views/types.ts:55-61` guards equality in both directions.
- `settings.ts` type-only imports from feature internal type files: `title/types` (`TitleDuplicateStrategy`, `settings.ts:8`) and `illustrate/types` (`IllustrateSettings`, `IllustrateRunAfterKey`, `settings.ts:10`). Erased at compile time; no runtime cycle.

Cross-feature import edges in non-test source (complete list; `modules/`, `settings-ui/`, `main.ts` excluded — they import every barrel). The only runtime edge is `video → audio`, the one `codebase-architecture` rule 1 names; every other edge is type-only (erased at compile time):

| From | To | Kind | Site |
|------|----|------|------|
| video | audio | runtime (`AudioModule`) + type (`TranscriptionResult`, `AudioClipper`) | `video/index.ts:5`, `video/ffmpeg-availability.ts:1` |
| transcription | audio | type-only (`TranscriptionResult`) | `transcription/types.ts:6` |
| views | elaboration, enrichment, organize, deep-dive, title, rem, illustrate | type-only | `views/types.ts:1-7`, `views/unified-proposal-view.ts:2-8`, `views/view-activation.ts:4-10` |

## Plugin Lifecycle (main.ts)

`src/main.ts` (329 lines, #496/#504) owns only: settings load/save, single-instance service construction, the registry-driven module lifecycle, view/ribbon/command registration, and the injection of cross-module callbacks. It names no module in its lifecycle: `modules/registry.ts` constructs, loads and unloads them (see `src/modules/AGENTS.md`); `main.ts` only destructures the typed `FeatureModules` record (`main.ts:90`) to wire views, hooks and commands.

```
onload()
  |-- loadSettings()  (main.ts:306; #93 version-stamped migrations: readSettingsVersion(raw) -> migrateSettings(raw, from) replays every migration with to>from [v1 excludeFolders -> exclusions #307, v2 drop inert rem.semanticMatching, v3 audio.whisperModel -> audio.transcriptionModel #521, v4 retired model ids -> vendor replacements (RETIRED_MODEL_REPLACEMENTS) across ai.model / audio.transcriptionModel / image.visionModel / video.frameExtraction.visionModel, v5 drop ai.temperature + ai.maxTokens (#596; temperature 0 -> cacheResponses true), v6 replay the retired-model remap (gpt-4o / gpt-4o-mini -> gpt-6-luna), v7 audio.whisperApiKey / geminiApiKey / deepgramApiKey -> ai.providerKeys (or an empty ai.apiKey for the default vendor; one key per vendor, so an existing main key wins), v8 effort none / minimal -> low and xhigh -> high, for ai.effort and every override] -> deepMergeSettings(DEFAULT_SETTINGS, migrated) (shared/settings-merge.ts; fills keys added without a migration, e.g. ai.voice / ai.voiceCustom / illustrate) -> stamp settingsVersion = CURRENT_SETTINGS_VERSION -> saveData once on upgrade)
  |-- registerSynapseIcons()  (brand-icons/; registers all synapse-* glyphs before any ribbon/setIcon/view use)
  |-- new NotificationManager(); migrateDataFolder(vault.adapter, notifications)  (shared/data-folder-migration.ts; .auto-notes -> .synapse, one-time; main.ts:55-56)
  |-- activityLog = new ActivityLog(vault.adapter); notifications.setActivitySink(activityLog.record)  (#627; main.ts:57-58; every operation end and shown toast -> .synapse/activity.jsonl)
  |-- addSettingTab; status bar attached on desktop only
  |-- new CheckpointManager(app), new NoteOperationQueue(), transcriptCache = new TranscriptCache(app), new CommandRegistrar(this)  (single instances, main.ts:63-67)
  |-- deps: ModuleDeps = { plugin, getSettings, notifications, checkpointManager, registrar, noteQueue }  (main.ts:68-75)
  |-- modules = modules.constructFeatureModules(deps, wiring)  (main.ts:77-88; #504; MODULE_FACTORIES order, audio before video, video only when Platform.isDesktop; every module constructed, disabled ones included)
  |     wiring.transcribeUrl -> this.urlTranscription.transcribe (set as video.urlTranscriber + summarize transcribeUrl by the registry)
  |     wiring.intake = { fireOnFile -> this.synapseRunner.fireOnFile, transcribeUrlToNote -> transcription.appendUrlTranscript }  (closures resolve the two fields built next; they only run at operation time)
  |-- this.urlTranscription = createUrlTranscriptionRouter({ getSettings, processTranscriptText: audio.processTranscriptText(raw, opts), extract?, store: transcriptCache })  (#184/#488; main.ts:92-99; extraction tier only when video exists; extract forwards `bypassCache: opts.forceRefresh` into video.processUrl, main.ts:96, #527)
  |-- build PipelineModuleMap (main.ts:100-108; illustrate -> illustrate.scanVault) + this.synapseRunner = new SynapseRunner(...)  (main.ts:109)
  |-- new UpdateChecker({ currentVersion, app, notifications, getSettings, saveSettings })  (#365; main.ts:110-116)
  |-- viewSources: UnifiedViewSources (main.ts:118-129; seven proposal readers incl. illustrate + checkpoints + inProgress -> notifications.inProgress.snapshot(), :128); refreshView = views.refreshUnifiedView(workspace, viewSources); openProposalView = fireAndForget(views.activateUnifiedView(...))
  |-- resumeHandlers: CheckpointResumeHandlers (main.ts:134-147; video entry notifies "not available on mobile" when VideoModule is null; illustrate entry main.ts:146); checkpoints = new CheckpointRecoveryModule({ checkpointManager, notifications, registrar, resumeHandlers, refreshView })  (main.ts:148)
  |-- registerView(UNIFIED_VIEW_TYPE) (main.ts:156-177; incl. onIllustrateAcceptSelected / onIllustrateReject, :170-171; onCancelInProgress -> notifications.cancelOperation, :176); this.register(views.watchInProgress(workspace, viewSources, notifications.inProgress)) (main.ts:178; #577); registerView(SYNAPSE_ACTIONS_VIEW_TYPE) (main.ts:181; runAction -> views.runRegisteredCommand, isNoteActive -> views.activeMarkdownFile); active-leaf-change -> SynapseActionsView.refresh() (main.ts:186-189)
  |-- registerPropertiesAutoFold(this, getSettings)  (#381; main.ts:190)
  |-- for each modules.listFeatureModules(modules): assign onViewRefreshNeeded / onOpenProposalView where the slot exists (main.ts:192-195; the seven proposal modules: elaboration, enrichment, organize, deep-dive, title, rem, illustrate)
  |-- vault 'rename' -> modules.followRenameInModules(modules, oldPath, newPath)  (#654; stored proposals follow a renamed or moved note or folder in every module, disabled ones included)
  |-- await modules.loadFeatureModules(modules, settings)  (main.ts:196; onload() per settings.<key>.enabled entry, registry order, intake included)
  |-- post-op hooks (main.ts:199-216): postOpDeps (main.ts:199-207; remNote -> rem.remScanNote(path, { postOp: true }), :206); pipeline.buildPostOpHook(postOpDeps, source) per source (incl. enrichment.onEnrichmentApplied, :213); buildAutoOrganizeHook for deep-dive / summarize
  |-- openUnifiedModal = transcription.openUnifiedTranscriptionModal(deps) (main.ts:218-226); isFfmpegAvailable = video.createFfmpegAvailability(audio.extractor) (main.ts:227)
  |-- addRibbonIcon x3 (main.ts:229-233); registrar.register('review-proposals') (main.ts:235-237)
  |-- checkpoints.onload()  (registers manage-checkpoints; arms the 3s startup interrupted-operation check; main.ts:238)
  |-- updateCheckTimeout = setTimeout(updateChecker.maybeCheck, 5000)  (#365; self-gated, once/day; main.ts:239)
  |-- registrar.register('transcribe-media' -> openUnifiedModal, 'transcribe-note-media' -> transcription.transcribeNoteMedia(deps, ctx.file))  (main.ts:242-261)
  |-- registrar.register('fire' -> synapseRunner.fire); auditCommands(registrar.getAttempted())  (logs drift; main.ts:263-271)
  |-- this.api = api.createSynapseApi({ app, pluginVersion, getSettings, modules, scanFns: moduleMap, notifications, checkpointManager, activityLog, register })  (#623; main.ts:272-282; register -> this.register, so unload runs JobRegistry.dispose; `plugin.api` is null until here)
  +-- runFirstRunOnboarding({ getSettings, isFreshInstall, markSeen, notifications })  (#89; onboarding/; main.ts:283-291)

onunload()  (main.ts:294)
  |-- api = null
  |-- clearTimeout(updateCheckTimeout)
  |-- checkpoints?.onunload()
  |-- modules.unloadFeatureModules(modules)  (reverse registry order; skipped when construction never ran)
  |-- notifications.dispose()  (tears down in-flight operation ellipsis intervals + hides notices so a
                                disable mid-operation never leaks an orphaned 400ms setInterval on a detached toast; also clears inProgress)
  +-- Component.register cleanups (run by Obsidian on unload): api JobRegistry.dispose() cancels running jobs' operations and fails pending external requests, clearing their 30-min timers (api/jobs.ts:118-123; wired api/index.ts:111)
```

Cluster -> destination map (#496):

| Former `main.ts` cluster | Now |
|--------------------------|-----|
| Post-op hook table (enrich / title check / deep-dive REM / illustrate / auto-organize) | `pipeline/post-op-hooks.ts` — `buildPostOpHook`, `buildAutoOrganizeHook` |
| Checkpoint UX (discard / resume / startup check / manage) | `checkpoints/checkpoint-recovery.ts` — `CheckpointRecoveryModule` |
| View activation + refresh; actions-sidebar command dispatch | `views/view-activation.ts`, `views/command-runner.ts` |
| `openUnifiedModal`, `transcribeMediaFromNote`, intake URL append, router assembly | `transcription/open-unified-modal.ts`, `note-media-transcription.ts`, `insert-url-transcript.ts` (`appendUrlTranscript`), `create-url-router.ts` |
| `isFfmpegAvailable` | `video/ffmpeg-availability.ts` — `createFfmpegAvailability` |
| `migrateDataFolder`, `deepMerge` | `shared/data-folder-migration.ts`, `shared/settings-merge.ts` |
| `runFirstRunOnboarding` | `onboarding/onboarding.ts` — `runFirstRunOnboarding` |
| `dispatchDeferredTasks` (no callers) | removed |
| Per-module fields, construction block, enabled-gated `onload()` list, `onunload()` list (#504) | `modules/registry.ts` — `MODULE_FACTORIES`, `constructFeatureModules`, `loadFeatureModules`, `unloadFeatureModules` |

## Command Registry

Source of truth: `src/commands/registry.ts` (mirrored here). 26 registry entries + 1 synthetic pipeline-only entry. Only `status: active` entries register/run; 6 ship `disabled` as a developer master switch (gated out of registration). Flows: `p`=palette, `f`=fire-synapse, `s`=startup. `pipelineKey` links an entry to a Fire Synapse phase. Each entry also carries a `context` (`note` | `vault` | `global`); the Synapse actions sidebar (`listPaletteActions`) uses it to disable per-note (`note`) buttons when no note is active.

| ID | Name | Type | Module | Flows | Status | pipelineKey |
|----|------|------|--------|-------|--------|-------------|
| `synapse:review-proposals` | Open proposal review sidebar | callback | main | p | active | |
| `synapse:manage-checkpoints` | Manage interrupted operations | callback | main (registered by `checkpoints/`) | p | active | |
| `synapse:transcribe-media` | Transcribe media | callback | main | p | disabled | |
| `synapse:transcribe-note-media` | Transcribe current note | editorCallback | main | p | active | |
| `synapse:fire` | Run all features on a folder | callback | main | p | active | |
| `synapse:scan-vault` | Scan folder for stub notes | callback | elaboration | p, f, s | active | elaboration |
| `synapse:scan-current-note` | Elaborate current note | editorCallback | elaboration | p | active | |
| `synapse:clear-proposals` | Clear all pending proposals | callback | elaboration | p | disabled | |
| `synapse:enrich-current-note` | Enrich current note | editorCallback | enrichment | p | active | |
| `synapse:scan-vault-enrichment` | Scan folder for enrichment | callback | enrichment | p, f | active | enrichment |
| `synapse:undo-enrichment` | Undo last enrichment on current note | editorCallback | enrichment | p | disabled | |
| `synapse:organize-current-note` | Organize current note | editorCallback | organize | p | active | |
| `synapse:scan-directory-organize` | Scan folder for organization | callback | organize | p, f | active | organize |
| `synapse:undo-organize` | Undo last organize on current note | editorCallback | organize | p | disabled | |
| `synapse:undo-organize-run` | Undo last organize run | callback | organize | p | active | |
| `synapse:deep-dive` | Deep dive current note | editorCallback | deep-dive | p | active | |
| `synapse:clear-deep-dive` | Clear deep dive proposals | callback | deep-dive | p | disabled | |
| `synapse:summarize-current-note` | Summarize current note | editorCallback | summarize | p | active | |
| `synapse:scan-vault-summarize` | Scan folder for notes to summarize | callback | summarize | p, f | active | summarize |
| `synapse:tidy-current-note` | Tidy current note | editorCallback | tidy | p | active | |
| `synapse:undo-tidy` | Undo last tidy on current note | editorCallback | tidy | p | disabled | |
| `synapse:rem-current-note` | REM: discover links in current note | editorCallback | rem | p | active | |
| `synapse:rem-directory` | Scan folder for links | callback | rem | p, f | active | rem |
| `synapse:illustrate-current-note` | Illustrate current note | editorCallback | illustrate | p | active | |
| `synapse:illustrate-folder` | Scan folder for notes to illustrate | callback | illustrate | p, f | active | illustrate |
| `synapse:check-dependencies` | Check external tool availability | callback | video | p | active | |
| `synapse:tidy-vault` | Scan folder for notes to tidy | (synthetic) | tidy | f | active | tidy |

`synapse:tidy-vault` is synthetic and pipeline-only: it gates the tidy Fire Synapse phase independently of any palette command and is never passed to `registrar.register()`. Fire Synapse phase order: elaboration → summarize → enrichment → rem → illustrate → tidy → organize.

## Ribbon Icons

All ribbon glyphs are custom Synapse brand icons registered by `registerSynapseIcons()` (`src/brand-icons/`).

| Icon | Label | Action |
|------|-------|--------|
| `synapse` | Review proposals | Opens unified proposal sidebar |
| `synapse-transcribe` | Transcribe media | Opens unified transcription modal (every platform since #184; `main.ts:230` -> `transcription.openUnifiedTranscriptionModal`) |
| `synapse-actions` | Synapse actions | Opens registry-driven actions sidebar |

## View Types

| View Type ID | Class | Location |
|--------------|-------|----------|
| `synapse-proposals` | `UnifiedProposalView` | `src/views/unified-proposal-view.ts` |
| `synapse-actions` | `SynapseActionsView` | `src/views/synapse-actions-view.ts` |

## Callout Types

All AI-generated content uses Obsidian callouts written as `> [!<base>|<identity>]` (#554): the type slot is a native base (`summary` / `info` / `quote` / `note`) so theme styling applies; the metadata slot is the `synapse-*` identity (`data-callout-metadata`). Registry in `src/shared/callouts.ts`: `CALLOUT_TYPES` (identities, the value consumers pass around) + `CALLOUT_BASES` (`Record<CalloutType, CalloutBase>`, `shared/callouts.ts:30`). The legacy bare form `> [!synapse-*]` is read-only: `calloutIdentity` / `isCalloutHeader` / `calloutHeaderSource` accept both spellings, `calloutHeaderLine` writes only the new one, no vault migration (rewrite on touch). `styles.css:114-159` layers the Synapse icon via `.callout[data-callout="<base>"][data-callout-metadata~="<identity>"]` and keeps bare selectors as the legacy fallback.

| Key | Identity | Base | Usage |
|-----|----------|------|-------|
| summary | `synapse-summary` | `summary` | Inline URL/transcription summaries |
| transcription | `synapse-transcription` | `quote` | Audio/video transcriptions |
| lyrics | `synapse-lyrics` | `quote` | Transcripts reformatted by the lyrics schema (#234; `calloutForTranscriptionResult`, `shared/callouts.ts:50-58`); the summarize note-scanner never re-condenses it into a summary (`shared/callouts.ts:44-49`); the audio-embed scanner counts it as already transcribed (`shared/audio-embeds.ts:55`) |
| verse | `synapse-verse` | `note` | Registered only (`shared/callouts.ts:14`); no write site in `src/` — the lyrics schema prompt emits `[!verse]` (`shared/content-schemas.ts:330-333`) |
| chorus | `synapse-chorus` | `note` | Registered only (`shared/callouts.ts:15`); no write site in `src/` — the lyrics schema prompt emits `[!chorus]` (`shared/content-schemas.ts:330-336`) |
| enrichment | `synapse-enrichment` | `info` | Enrichment sections |
| elaboration | `synapse-elaboration` | `note` | Legacy: no write site in `src/` since #552 (accept rewrites the body, `elaboration/index.ts:561-567`); registered (`shared/callouts.ts:17`) + styled (`styles.css:151-154`, bare selector only) to render pre-#552 notes |
| deepDive | `synapse-deep-dive` | `note` | Deep dive content |
| nav | `synapse-nav` | `note` | Deep dive navigation blocks (`deep-dive/syllabus-navigator.ts` writes via `calloutHeaderLine`, removes via `calloutHeaderSource`) |
| ocr | `synapse-ocr` | `quote` | Image OCR extraction results |
| illustrate | `synapse-illustrate` | `note` | Caption + source/license/attribution under an inserted photo embed or Mermaid block (#213) |

## Settings Schema

```ts
SynapseSettings {
  settingsVersion: number                           // #93; persisted schema version, stamped to CURRENT_SETTINGS_VERSION (8, shared/settings-migrations.ts:25) on save; drives the migration runner
  ai: AISettings {
    provider: 'openai' | 'anthropic' | 'gemini' | 'ollama'   // AIProvider, default: 'anthropic' (new installs only; saved settings keep their provider)
    apiKey: string                                  // default: '' (key for the default provider)
    providerKeys: Partial<Record<'openai' | 'anthropic' | 'gemini' | 'deepgram', string>>  // KeyedProvider; default: {}; keys for non-default vendors used by feature overrides or transcription
    overrides: Partial<Record<AIFeatureId, { provider; model; effort? }>>  // default: {}; per-feature provider/model (AIFeatureId = elaboration | enrichment | summarize | tidy | organize | deep-dive | title | rem | illustrate | audio | image); absent = default; resolved by shared/ai-config.ts resolveAIConfig
    ollamaEndpoint: string                          // default: 'http://localhost:11434'
    model: string                                   // default: 'opus' (Anthropic alias -> claude-opus-5-5) (dropdown values per provider in MODEL_OPTIONS)
    effort: EffortLevel | ''                        // default: '' (Default: no effort field sent); EffortLevel = low | medium | high | max; clamped per model by EFFORT_OPTIONS (settings.ts); the dropdown offers only steps with a wire value (effortStepsFor); a model absent there shows no effort control
    cacheResponses: boolean                         // default: false (#397; opt-in AI response cache; the only cache gate since #596)
    voice: VoiceMode                                // default: 'neutral' (#540; 'neutral' | 'match-note' | 'first-person' | 'custom', shared/voice.ts; settings.ts:214, default :561); prose voice for elaboration, deep dive, summarize via voiceInstruction()
    voiceCustom: string                             // default: '' (settings.ts:216, default :562); used only when voice === 'custom'; blank -> neutral
    systemOne: SystemOneSettings {                  // #558; System 1 decision lane (TypeSafe Jev) — interface settings.ts:172, defaults settings.ts:563
      enabled: boolean                              // default: false (note text leaves the vault; opt-in)
      apiKey: string                                // default: '' (CredentialProvider 'typesafe'; Test button via a minimal POST probe)
      model: string                                 // default: 'jev-latest' (dropdown over SYSTEM_ONE_MODEL_OPTIONS, settings.ts:164: jev-latest | jev-1.14.0 | jev-1.13.0 | jev-preview)
      confidenceFloor: number                       // default: 0.6 (routing floor ONLY for seats without a feature-level threshold — the tag vocabulary and frontmatter-value seats; organize and REM use their own knobs)
    }
  }
  elaboration: ElaborationSettings {
    enabled: boolean                                // default: true
    proposalFolderPath: string                      // default: '.synapse/proposals'
    scanOnStartup: boolean                          // default: false
    autoScanInterval: number                        // default: 0 (disabled, minutes)
    detection: DetectionSettings {
      minWordThreshold: number                      // default: 50
      detectTodoMarkers: boolean                    // default: true
      detectEmptySections: boolean                  // default: true
      detectSparseLinks: boolean                    // default: true
      excludeTags: string[]                         // default: ['no-elaborate']
    }
    agentBilling: 'plugin-key' | 'external'          // AgentBilling; default: 'plugin-key' (#626; who writes the text when an agent runs elaboration through the API; toggle "Agents generate the text"; commands always use the key)
    proposal: ProposalSettings {
      maxProposalsPerNote: number                   // default: 3
      preserveFrontmatter: boolean                  // default: true; declared only (settings.ts:230,584), no read site -- accept always keeps frontmatter (#552)
      includeSourceContext: boolean                  // default: true
      includeBacklinkContext: boolean                // default: true (#500; backlink excerpts + tag siblings in the elaboration prompt)
    }
  }
  audio: AudioSettings {
    enabled: boolean                                // default: true
    transcriptionProvider: 'whisper-api' | 'deepgram' | 'gemini' | 'local-whisper'  // default: 'whisper-api'
    transcriptionModel: string                      // default: 'whisper-1' (per-provider, TRANSCRIPTION_MODEL_OPTIONS)
    localWhisperPath: string                        // default: ''
    language: string                                // default: ''
    autoFormatLyrics: boolean                       // default: true (auto-detect song transcripts, format as lyrics, #234)
    postProcessing: PostProcessingSettings {
      enabled: boolean                              // default: true
      removeFiller: boolean                         // default: false (#465; opt-in per vault)
      addStructure: boolean                         // default: true
      extractKeyPoints: boolean                     // default: false
      customPrompt: string                          // default: ''
    }
  }
  video: VideoSettings {
    enabled: boolean                                // default: true
    ytDlpPath: string                               // default: 'yt-dlp'
    ffmpegPath: string                              // default: 'ffmpeg'
    tempFolder: string                              // default: '.synapse/temp'
    downloadFolder: string                          // default: 'Media'
    embedInNote: boolean                            // default: true
    captionsFirst: boolean                          // default: true (#184; prefer the YouTube caption tier; off = always download+transcribe on desktop)
    frameExtraction: FrameExtractionSettings {       // declared only (settings.ts:270-275, defaults :616): no read site in any feature; visionModel is touched solely by the v4 retired-model migration, replayed as v6 (shared/settings-migrations.ts:130,255,258)
      enabled: boolean                              // default: false
      intervalSeconds: number                       // default: 30
      visionModel: string                           // default: 'opus'
      maxFrames: number                             // default: 20
    }
  }
  image: ImageSettings {
    enabled: boolean                                // default: true
    visionModel: string                             // default: '' (falls back to ai.model)
    language: string                                // default: ''
    maxImageSizeMb: number                          // default: 5 (auto-downscale threshold)
  }
  enrichment: EnrichmentSettings {
    enabled: boolean                                // default: true
    autoEnrich: boolean                             // default: true
    maxTags: number                                 // default: 5
    maxInternalLinks: number                        // default: 15
    maxExternalLinks: number                        // default: 3
    maxTopicLinks: number                           // default: 10
    suggestNewNotes: boolean                        // default: true
    tagVocabulary: TagVocabularyEntry[]              // default: 3 entries (Status, Type, Source)
    internalLinkThreshold: number                   // default: 0.3
    weights: EnrichmentWeightSettings               // sameFolder, siblingFolder, cousinFolder, distantFolder, decayPerLevel, minWeight
    enrichmentFolderPath: string                    // default: '.synapse/enrichments'
    excludeTags: string[]                           // default: ['no-enrich']
    relatedNotesHeading: string                     // default: 'Related Notes'
    referencesHeading: string                       // default: 'References'
  }
  summarize: SummarizeSettings {
    enabled: boolean                                // default: true
    maxContentLength: number                        // default: 4000
    summaryStyle: 'bullets' | 'paragraph' | 'key-points'  // default: 'bullets'
    customPrompt: string                            // default: ''
    autoDetectTemplates: boolean                    // default: true
    excludeTags: string[]                           // default: ['no-summarize']
    autoOrganizeOnSummarize: boolean                // default: false
    includeNoteContent: boolean                     // default: true (summarize the note's own prose as an extra item, #367)
    combineSummaries: boolean                       // default: true (emit one combined summary instead of a callout per item, #367)
  }
  tidy: TidySettings {
    enabled: boolean                                // default: true
    snapshotFolderPath: string                      // default: '.synapse/tidy-snapshots'
  }
  organize: OrganizeSettings {
    enabled: boolean                                // default: true
    proposalFolderPath: string                      // default: '.synapse/organize/proposals'
    snapshotFolderPath: string                      // default: '.synapse/organize/snapshots'
    excludeTags: string[]                           // default: ['no-organize']
    organizeConfidenceThreshold: number             // default: 0.9 (confidence before a NEW folder is proposed, both lanes; never the existing-folder floor — #558/#565)
  }
  deepDive: DeepDiveSettings {
    enabled: boolean                                // default: true
    proposalFolderPath: string                      // default: '.synapse/deep-dive'
    maxDepth: number                                // default: 3
    qualityThreshold: number                        // default: 0.4
    maxNotesPerRun: number                          // default: 50
    noteOutputFolder: string                        // default: 'Deep Dives'
    nestingMode: 'nested' | 'flat' | 'auto-organize'  // DeepDiveNestingMode, default: 'nested'
    excludeTags: string[]                           // default: ['no-deep-dive']
    autoEnrichOnAccept: boolean                     // default: true
    autoOrganizeOnAccept: boolean                   // default: false
    agentBilling: 'plugin-key' | 'external'          // AgentBilling; default: 'plugin-key' (#626; as elaboration.agentBilling, for agent-run deep dives)
    autoRemOnAccept: boolean                        // default: true (#581; settings.ts:378, default :689; REM-scan each accepted note, gated with rem.enabled; no migration, deepMergeSettings fills it)
  }
  title: TitleSettings {
    enabled: boolean                                // default: true
    proposalFolderPath: string                      // default: '.synapse/title-proposals'
    checkAfterOperations: boolean                   // default: true
    duplicateHandling: 'iterate' | 'merge'          // TitleDuplicateStrategy, default: 'iterate' (#408; resolve a proposed title colliding with an existing file)
  }
  rem: RemSettings {
    enabled: boolean                                // default: true
    titleMatchWeight: number                        // default: 0.6 (weight for literal title/alias matches)
    confidenceThreshold: number                     // default: 0.5 (semantic matches only)
    maxLinksPerNote: number                         // default: 20
    remFolderPath: string                           // default: '.synapse/rem'
  }
  illustrate: IllustrateSettings {                  // #213; interface illustrate/types.ts:87, defaults settings.ts:706-718; opt-in (search terms leave the vault)
    enabled: boolean                                // default: false
    providers: Record<'wikimedia' | 'openverse', boolean>   // default: { wikimedia: true, openverse: true }
    mermaid: boolean                                // default: false (AI Mermaid diagrams + note-data charts; off = photo spots only)
    runAfter: Record<IllustrateRunAfterKey, boolean>  // keys elaboration | transcription | summarize | enrichment | deepDive; all default false; read live by the post-op illustrate leg
    fetchLinkedPages: boolean                       // default: false (one request per linked page for source images)
    maxLinkedPagesPerNote: number                   // default: 3
    maxItemsPerNote: number                         // default: 3
    licenseFilter: string[]                         // default: ['CC0', 'Public domain', 'CC BY', 'CC BY-SA']
    preferDownload: boolean                         // default: true (off = embed the remote URL)
    proposalFolderPath: string                      // default: '.synapse/illustrate'
    excludeTags: string[]                           // default: ['no-illustrate']
  }
  intake: IntakeSettings {
    enabled: boolean                                // default: true
    intakeFolder: string                            // default: 'Inbox'
    markProcessed: boolean                          // default: true
    moveWhenDone?: string                           // default: '' (fallback mover)
    settleSeconds: number                           // default: 5 (debounce settle window)
    captureLog: boolean                             // default: true
    captureLogFolder: string                        // default: '_captured'
    adoptSharedCaptures: boolean                    // default: false (#455; also watch newly created root-level bare-URL notes and move them into intakeFolder)
  }
  ui: UISettings {
    collapsedSections: Record<string, boolean>      // default: {} (settings accordion state, #235)
    autoFoldProperties: boolean                     // default: false (fold note Properties panel on open, #381)
  }
  autoAccept: AutoAcceptSettings {                  // Record<ProposalKind, boolean>, all default false
    elaboration: boolean                            // default: false
    enrichment: boolean                             // default: false
    organize: boolean                               // default: false
    'deep-dive': boolean                            // default: false
    title: boolean                                  // default: false
    rem: boolean                                    // default: false (NOTE: rewrites note body)
    illustrate: boolean                             // default: false (settings.ts:740)
  }
  onboarding: OnboardingSettings {
    hasSeenWelcome: boolean                         // default: false (first-run welcome gate, #89)
  }
  updates: UpdateSettings {                          // in-app "newer release available" check (#365)
    enableUpdateNotifications: boolean              // default: true (master toggle)
    lastUpdateCheck?: number                        // epoch ms of last GitHub check (success or failure); absent until first check
    dismissedUpdateVersion?: string                 // newest version already notified; absent until first notice
  }
  exclusions: ExclusionRule[]                        // centralized per-path exclusion (#307); default 2 rules (see below)
}
```

Centralized path exclusion (#307). `ExclusionRule` and the glob matcher live in
`src/shared/exclusions.ts`; type-only-imported into `settings.ts`:

```ts
type FeatureId = 'elaboration' | 'enrichment' | 'summarize' | 'tidy' | 'organize'
               | 'deep-dive' | 'audio' | 'video' | 'title' | 'image' | 'rem' | 'intake' | 'illustrate'   // shared/exclusions.ts:16
interface ExclusionRule { pattern: string; features: 'all' | FeatureId[] }
// ALL_FEATURE_IDS (exclusions.ts) is a compile-time exhaustiveness guard over this union.
```

Default `exclusions`: `[{ pattern: '.synapse/**', features: 'all' }, { pattern: 'templates/**', features: 'all' }]`.
Modules gate paths via `isPathExcluded(path, featureId, settings)` / `findMatchingRule`. The legacy
per-module `excludeFolders` fields were removed; `main.loadSettings()` runs a one-time
`buildMigratedExclusions()` migration for upgraders whose persisted data lacks an `exclusions` key.

Provider model dropdowns: `MODEL_OPTIONS: Record<AIProvider, Record<id, label>>` in `src/settings.ts`.
openai: gpt-6-astra, gpt-6.1-sol, gpt-6.1-terra, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna.
anthropic: fable, opus, sonnet, haiku (resolved to claude-fable-5-2 / claude-opus-5-5 /
claude-sonnet-5-5 / claude-haiku-5-5 in `ai-client.ts`). gemini: gemini-4-argon, gemini-3.8-flash,
gemini-3.6-flash, gemini-3.5-flash-lite. ollama: gemma4, qwen3.8, qwen3.6, gpt-oss, deepseek-r1, llama3.2
(a saved Ollama tag not listed keeps working: `providerModelOptions` / `modelChoiceOptions` in `settings-ui/ai-overrides.ts` add it as an extra entry).
Retired ids (o3, o3-mini, o4-mini, gemini-2.5-pro, gemini-2.5-flash, gemini-3.5-flash, gpt-4o, gpt-4o-mini, gemini-3.1-flash-lite) are remapped by the v4 migration (default model fields and `ai.overrides`), replayed as v6 for the ids added since (gpt-4o / gpt-4o-mini -> gpt-6-luna, gemini-3.1-flash-lite -> gemini-3.5-flash-lite).

`ProposalKind` (`src/views/types.ts`) is the single source of truth for `PROPOSAL_KINDS` and keys of `autoAccept`:
`'elaboration' | 'enrichment' | 'organize' | 'deep-dive' | 'title' | 'rem' | 'illustrate'`. A compile-time guard asserts it
matches the `UnifiedItem` union exactly.

## Data Storage

| Purpose | Path | Format |
|---------|------|--------|
| Elaboration proposals | `.synapse/proposals/*.json` | `Proposal` JSON |
| Enrichment proposals | `.synapse/enrichments/*.json` | `EnrichmentProposal` JSON |
| Tidy snapshots | `.synapse/tidy-snapshots/*.json` | `TidySnapshot` JSON |
| Organize proposals | `.synapse/organize/proposals/*.json` | `OrganizeProposal` JSON |
| Organize snapshots | `.synapse/organize/snapshots/*.json` | `OrganizeSnapshot` JSON |
| Organize summaries | `.synapse/organize/summaries/*-organize-summary.md`, `*-undo-summary.md` | Mermaid move diagrams; undo runs list moved-back and needs-attention paths |
| Deep dive proposals | `.synapse/deep-dive/*.json` | `DeepDiveProposal` JSON |
| Deep dive runs | `.synapse/deep-dive/runs/*.json` | `DeepDiveRun` JSON (`endReason`; `pending` kept on `cap`, #625; `syllabusPath` pinned after a root or syllabus rename, #632) |
| Title proposals | `.synapse/title-proposals/*.json` | `TitleProposal` JSON |
| REM proposals | `.synapse/rem/*.json` | `RemProposal` JSON |
| Illustrate proposals | `.synapse/illustrate/*.json` | `IllustrateProposal` JSON |
| Downloaded illustrations | Obsidian attachment folder (via `fileManager.getAvailablePathForAttachment`) | Image files |
| Intake breadcrumbs | `‹intakeFolder›/_captured/*.md` (configurable) | Dated wiki-link breadcrumb notes |
| Checkpoints | `.synapse/checkpoints/*.json` | `Checkpoint` JSON |
| Activity log | `.synapse/activity.jsonl` (+ `activity.1.jsonl` after rotation) | JSON lines `{ seq, at, level, message, opId?, label?, jobId? }`, redacted (#627); rotates at 512 KB, one previous file kept; read by `api.events.since` |
| Transcript cache | `.synapse/transcript-cache.json` | `{ version: 1, entries: Record<key, TranscriptCacheEntry> }` (#488); key = canonical media URL (+ `#t=start-end`); LRU-capped at 200 entries / 4M chars; cleared from Video settings |
| Temp video/audio | `.synapse/temp/` | Binary (auto-cleaned) |
| Downloaded videos | `Media/` (configurable) | Video files |

## Cross-Module Callbacks (wired in main.ts)

Post-op hooks are built by `pipeline/post-op-hooks.ts` (`buildPostOpHook(postOpDeps, source)` / `buildAutoOrganizeHook(postOpDeps, trigger)`, `main.ts:199-216`); `PostOpHookDeps` (`main.ts:199-207`) injects `enrichment.enrich`, `title.checkTitle`, `organize.organizeNote`, `illustrate.illustrateNote` (`:205`), `remNote` = `rem.remScanNote(filePath, { postOp: true })` (`:206`, #581/#585).

```
// #552: elaboration fires after the whole body is rewritten; ctx.producedRegion = { kind: 'whole-note' } (elaboration/index.ts:574)
elaboration.onProposalAccepted(filePath) --> enrichment.enrich(filePath, 'elaboration')
audio.onTranscriptionComplete(filePath)  --> enrichment.enrich(filePath, 'transcription')
video.onTranscriptionComplete(filePath)  --> enrichment.enrich(filePath, 'transcription')
image.onExtractionComplete(filePath)     --> enrichment.enrich(filePath, 'transcription')
summarize.onSummaryComplete(filePath)    --> enrichment.enrich(filePath, 'summarization')
deepDive.onNoteAccepted(filePath)        --> enrichment.enrich(filePath, 'deep-dive')
deepDive.onNoteAccepted(filePath)        --> rem.remScanNote(filePath, { postOp: true })   // #581 REM leg, pipeline/post-op-hooks.ts:57-60; gated rem.enabled && deepDive.autoRemOnAccept
deepDive.onOrganizeRequested(file)       --> organize.organizeNote(file)
summarize.onOrganizeRequested(file)      --> organize.organizeNote(file)

// Title checks (after enrichment or standalone when enrichment disabled)
elaboration.onProposalAccepted(filePath) --> title.checkTitle(filePath)
audio.onTranscriptionComplete(filePath)  --> title.checkTitle(filePath)
video.onTranscriptionComplete(filePath)  --> title.checkTitle(filePath)
image.onExtractionComplete(filePath)     --> title.checkTitle(filePath)
summarize.onSummaryComplete(filePath)    --> title.checkTitle(filePath)
deepDive.onNoteAccepted(filePath)        --> title.checkTitle(filePath)

// Illustrate leg (#213; pipeline/post-op-hooks.ts:62-69): wired when illustrate.enabled; fires only when illustrate.runAfter[key] is true LIVE
<source hook>(filePath, ctx)             --> illustrate.illustrateNote(filePath, ctx)   // key: elaboration | transcription (audio/video/image) | summarize | deepDive | enrichment
enrichment.onEnrichmentApplied(filePath, ctx) = buildPostOpHook(postOpDeps, 'enrichment')  (main.ts:213; illustrate leg only, never re-enrichment)

elaboration.onViewRefreshNeeded()        --> views.refreshUnifiedView(workspace, viewSources)
enrichment.onViewRefreshNeeded()         --> views.refreshUnifiedView(workspace, viewSources)
organize.onViewRefreshNeeded()           --> views.refreshUnifiedView(workspace, viewSources)
deepDive.onViewRefreshNeeded()           --> views.refreshUnifiedView(workspace, viewSources)
title.onViewRefreshNeeded()              --> views.refreshUnifiedView(workspace, viewSources)
rem.onViewRefreshNeeded()                --> views.refreshUnifiedView(workspace, viewSources)
illustrate.onViewRefreshNeeded()         --> views.refreshUnifiedView(workspace, viewSources)
<module>.onOpenProposalView()            --> views.activateUnifiedView(workspace, viewSources)   // "Review" toast action (#340)

// Intake (IntakeDeps = ModuleWiring.intake, main.ts:80-87, handed to IntakeModule by the registry)
intake.deps.fireOnFile(file)             --> SynapseRunner.fireOnFile(file)   // whole pipeline on one note
intake.deps.transcribeUrlToNote(url, _, file) --> transcription.appendUrlTranscript(deps, url, file) (main.ts:82-86): urlTranscription.transcribe(url) + buildUrlTranscriptBlock -> vault.process append; rethrows so the note stays un-stamped/retriable

// Per-proposal-type auto-accept (#228): each module gets a live getter, built by modules/registry.ts (autoAccept(deps, kind))
<module>.shouldAutoAccept()              --> () => settings.autoAccept[kind]

// Set by modules/registry.ts at construction (ModuleWiring.transcribeUrl = main.ts:78-79 -> urlTranscription.transcribe)
video.urlTranscriber(url, parentOp)      --> wiring.transcribeUrl(url, parentOp)
summarize.transcribeUrl(url, parentOp)   --> wiring.transcribeUrl(url, parentOp)   // full UrlTranscript passed through as TranscribedMedia { text, cached?, aiCached? } (modules/registry.ts:99)
summarize.transcribeAudio(file)          --> vault.readBinary(file) -> audio.transcribe(data, file.name) -> { text: processed || raw, aiCached } (modules/registry.ts:100-104)
```

Enrichment callbacks wired when `enrichment.enabled && enrichment.autoEnrich` (evaluated once at wire time).
Deep-dive enrichment wired when `deepDive.autoEnrichOnAccept`.
Deep-dive REM wired when `rem.enabled && deepDive.autoRemOnAccept` (wire time only; independent of `autoEnrichOnAccept`).
Deep-dive organize wired when `deepDive.autoOrganizeOnAccept && organize.enabled`.
Summarize organize wired when `summarize.autoOrganizeOnSummarize && organize.enabled`.
Title checks wired when `title.enabled && title.checkAfterOperations` — read LIVE per call under auto-enrich, once at wire time for the standalone (enrichment-off) hook. A source whose gates all fail keeps a `null` hook.
Illustrate leg wired when `illustrate.enabled` (wire time); `illustrate.enabled && illustrate.runAfter[key]` re-read LIVE per call.
Auto-accept getters wired for elaboration, enrichment, organize, deep-dive, title, rem, illustrate (default `false`).

All callbacks are dispatched through `fireAndForget` (never awaited, `pipeline/post-op-hooks.ts`). For the queued modules (elaboration, audio, video, image) the callback fires from INSIDE the primary operation's `NoteOperationQueue` slot, so the chained `enrichment.enrich` / `title.checkTitle` enqueue BEHIND the primary write and run against the content it produced — nothing awaits them, so there is no cycle and no deadlock (#483). `title.acceptProposal` holds the PRE-rename key; work already queued under the old path runs afterwards, finds no file and exits early.

Automatic post-op enrich, title and REM calls pass `{ postOp: true }` (`enrichment.enrich(path, trigger, { postOp: true })`, `title.checkTitle(path, { postOp: true })`, `rem.remScanNote(path, { postOp: true })`) so the secondary auto-run never surfaces an extra "Review" toast — the centralized `reviewAction` gate (#366) suppresses the affordance on post-op runs; REM's post-op scan also drops its info notices, result toast and auto-accept notices (#585). `onTitleAccept(id, resolution?)` forwards the user's duplicate-resolution choice (`'iterate'` | `'merge'`, #408) into `title.acceptProposal`.

## Checkpoint System

All vault-scan operations (elaboration, enrichment, audio, video, image, summarize, organize, deep-dive, rem, illustrate) use `CheckpointManager` for resumable operations:

```
main.ts creates single CheckpointManager, injected into all modules
  |
  |-- On vault scan: module creates checkpoint with work items
  |-- After each file: module calls completeItem()
  |-- On completion: module calls complete(), dispatches deferred tasks
  |-- On cancel/error: module calls discard()
  |
  |-- On startup (STARTUP_CHECK_DELAY_MS = 3s): CheckpointRecoveryModule.checkForIncomplete()  (checkpoints/)
  |     Lists active checkpoints, offers Review/Dismiss; Review opens manage()
  |
  |-- synapse:manage-checkpoints command (registered by CheckpointRecoveryModule.onload): manage()
  |     Per checkpoint: Resume / More options -> Discard / Keep
  |
  |-- UnifiedProposalView: shows checkpoint banner with Resume/Discard buttons
  |     -> CheckpointRecoveryModule.resume(id) / discard(id)
  |-- resume(id): checkpointManager.resume -> resumeHandlers[checkpoint.module](checkpoint)  (map built in main.ts:134-147; each entry is <module>.resumeFromCheckpoint) -> refreshView()
```

Checkpoint cleanup: completed/discarded checkpoints older than 7 days are auto-removed at every startup, whether or not anything was interrupted. A scan skips a note that vanishes mid-run (`runUnlessGone`) instead of ending with its checkpoint active.

## Multi-Modal AI Support

`AIClient.chat()` accepts `ChatMessage[]` where `content` can be `string | ContentBlock[]`:

```ts
type ContentBlock = TextContentBlock | ImageContentBlock
interface TextContentBlock { type: 'text'; text: string }
interface ImageContentBlock { type: 'image'; data: string; mediaType: string }
```

Provider-specific format conversion:
- OpenAI: `image_url` with `data:` URI
- Anthropic: `image` source with `base64` type
- Gemini: `inline_data` with `mime_type` + base64 `data` (REST snake_case); system role routed to `system_instruction`
- Ollama: separate `images` array on the message

Used by: `image/extractor.ts` (OCR), `elaboration/image-analyzer.ts` (image analysis for proposals)

Gemini responses are parsed via `extractGeminiResponseText()` (exported from `shared/ai-client.ts`),
which throws descriptive errors for blocked/empty HTTP-200 shapes (`promptFeedback.blockReason`)
and for truncated replies (`finishReason: MAX_TOKENS` / `CONTINUATION`, even with partial text) instead of crashing. Shared by `AIClient.callGemini()` and
`audio/transcriber.ts` (Gemini transcription provider).

## System 1 Decision Lane (#558)

A second lane beside `AIClient` for classification seats, off by default (`ai.systemOne.enabled`). `shared/decision-client.ts` posts `{ state, model, questions }` to TypeSafe `POST https://api.typesafe.ai/v1/systemone` (`Authorization: Bearer ai.systemOne.apiKey`) over `safeRequest` — no npm dependency — and returns typed answers with calibrated `confidence`. Not an `AIProvider`: Jev cannot serve `complete()`/`chat()`.

| Seat | Question | State | Floor | Fallback (unchanged generative path) |
|------|----------|-------|-------|--------------------------------------|
| Tag vocabulary (`enrichment/metadata-classifier.ts:115`) | one `choice` per `TagVocabularyEntry` over its tags + `<none>` | body[0:3000] + existing tags | `ai.systemOne.confidenceFloor` | `getClassificationsFromAI` restricted to uncertain categories |
| Frontmatter attributes (`enrichment/prompt-builder.ts:154`) | one `choice` per lane key (category, type, status, topics, related-projects) the note lacks, over its existing vault values (<= 254 by frequency, `enrichment/vault-analyzer.ts:29`) + `<new-value>` | body[0:3000] + current frontmatter | `ai.systemOne.confidenceFloor` | `suggestFrontmatter` prompt restricted to `<new-value>`, sub-floor, and no-values keys; full prompt on lane error |
| Directory placement (`organize/placement-decider.ts:60`, `organize/content-analyzer.ts:81`) | round 1: one `choice` per 252 eligible folders (hidden + organize-excluded + the note's own folder dropped), each described by up to 5 note titles it holds, + `<new-directory>` / `<keep-current>` / `<none>`; runoff: one `choice` over the top 5 (coalesced on canonical basename) + the same escapes | body[0:3000] + "Current folder: X" + tags | P(`<new-directory>`) >= `organize.organizeConfidenceThreshold` -> new folder requested; else an escape beating every folder -> keep (terminal); else top folder runoff >= `PLACEMENT_MAJORITY` 0.5 AND first-round mass >= `FIRST_ROUND_SUPPORT` 0.25 -> existing (a `move` PROPOSAL, never a direct move); else undecided | `extractTopics` + `determineAction(allowNewDirectory: kind !== 'undecided')` — an undecided lane never yields a new folder; `propose-new-directory` never targets an existing path (#565) |
| REM (`rem/semantic-matcher.ts:153`) | one `score` per included title (already-linked and `isUntitled` targets excluded, folder in the question) over `RELEVANCE_LEVELS`; relevance = P(strongly related) only; then one `choice` per survivor over the note's sentences outside Synapse metadata callouts + `<none>` for the anchor (`<none>` drops it) | content[0:4000] | `rem.confidenceThreshold` | none: lane-only, zero `complete()` calls; a lane error skips the note with a warning (#566); the generative prompt runs only with the lane off |

Routing: `routeByConfidence` / `partitionByConfidence` (`shared/confidence-router.ts:27,53`) for the binary seats (tags, frontmatter) — the fallback runs exactly once, on lane off, a null answer, confidence below the floor, or any lane error (`console.warn` via `redactError`); the placement seat is four-way (`existing` | `new-directory` | `keep` | `undecided`) and maps its `Placement.kind` in plain code (`organize/content-analyzer.ts`). Threshold semantics: each feature keeps ONE knob with ONE meaning — `organizeConfidenceThreshold` = confidence before a NEW folder in either lane; existing-folder acceptance is a fixed majority rule, not a setting; `rem.confidenceThreshold` = minimum relevance for a semantic link in either lane (lane: P(strongly related)). `chunkQuestions` (`shared/decision-client.ts:124`) splits a question map under 80% of the 64k-token request limit (32k for state + one question; chars/4). Retries only 429/529 (x3, 1s base), plus `safeRequest`'s dropped-connection retry; 401/422 are `DecisionLaneError` (`unauthorized` / `invalid-request`). Cache rule and key shape mirror `AIClient` (`contentKey([state, JSON(chunk), model])`). Lane attribution: a seat calls `aiOpts.onSystemOne()` -> `CacheUse.systemOne` -> `withCacheReport` appends "decided by the System 1 lane" / "N of M notes decided by the System 1 lane" (`shared/cache-notice.ts:54`). Invariant: the lane never creates a folder, tag, or value that does not already exist; only a `<new-*>` option reaches the generative path.

## External Dependencies (Runtime)

| Tool | Required By | Detection |
|------|-------------|-----------|
| yt-dlp | video module | `synapse:check-dependencies` command |
| ffmpeg | video module | `synapse:check-dependencies` command |

No npm runtime dependencies. Uses Obsidian `requestUrl`, `execFile` (argument arrays, no shell), and browser `fetch`.

## Test Infrastructure

| Component | Path |
|-----------|------|
| Config | `vitest.config.ts` |
| Setup | `src/__test-utils__/setup.ts` |
| Obsidian mock | `src/__mocks__/obsidian.ts` (`SuggestModal` stubs `scope.register`/`unregister` + `setInstructions` as `vi.fn()`, `:320-321`; stub-element, `Notice` and `Setting` / `ToggleComponent` / `ButtonComponent` methods are plain functions that record state, not spies, #635) |
| Mock factories | `src/__test-utils__/mock-factories.ts` |
| Test files | `src/**/*.test.ts` |
| Lint config | `eslint.config.mjs` (flat, type-aware) |
| Custom lint rules | `scripts/eslint-rules/no-unredacted-console.mjs` (redactError contract gate, #418) |

Framework: Vitest, globals enabled, node environment.

## Security Notes

- URLs validated via `sanitizeUrl()` before external tool invocation
- Paths validated via `sanitizePath()` (rejects `..`, null bytes, shell metacharacters)
- AI output sanitized via `sanitizeAIResponse()` before vault writes
- Secret redaction centralized in `shared/redact.ts` (`redactSecrets`); the AI client (`ai-client.ts`, upstream error bodies), the notification manager (`notifications.ts` — every error sink: the operation-error `console.error`, `showErrorNotice`, and the `NotificationManager.notifyError` method), the activity log (`activity-log.ts`, every entry's message and label, #627), credential validation (`credential-validator.ts`, probe error bodies), the credential Test-button chip (`credential-field.ts`, validation-catch message), and the update checker's fetch-failure log (`update-checker.ts`) all route through it — single source of truth, re-exported from `ai-client` and the `shared` barrel. Covers `sk-`/`sk-ant-`, `key-`, Deepgram `dg-`, `Bearer `/`Token ` headers, `anthropic-`, and Google `AIza` keys; TypeSafe keys (#558) document no prefix and are caught by the `Bearer ` arm only (`shared/decision-client.ts` wraps every lane error through `redactSecrets`/`DecisionLaneError`, and `safeRequest` redacts upstream bodies). `redactError(value)` (also `shared/redact.ts`) extends this to raw caught errors: every direct error console sink (`main.ts` settings-migration path, `onboarding/onboarding.ts` first-run catch, `checkpoints/checkpoint-recovery.ts` incomplete-checkpoint catch, `shared/data-folder-migration.ts`, `update-checker.ts` unexpected-error catch, audio, rem/semantic-matcher, elaboration/image-analyzer + proposer, shared/image-preprocess downscale fallback, the clipboard-copy catches in notifications + video/settings-section, shared/fire-and-forget) renders the error through it so a secret echoed into an error message/stack never reaches the console verbatim. The contract is lint-enforced (#418): custom type-aware rule `synapse/no-unredacted-console` (`scripts/eslint-rules/no-unredacted-console.mjs`, registered in `eslint.config.mjs`) errors on any `console.*` argument that is not statically string-like or routed through `redactError`/`redactSecrets`; scoped to shipped code (`src/**/*.ts`, excluding `*.test.ts`, `src/__mocks__/`, `src/__test-utils__/`)
- Credential validation (`shared/credential-validator.ts`, `validateCredentials`) probes each provider with a single minimal GET — POST for `typesafe`, one `noul` over the state `ping`, since Jev has no GET surface (#558) — (probe specs in `shared/provider-metadata.ts`); every result message routes through `redactSecrets`, so a key echoed in a 401/400 body cannot reach the status chip. One-shot (no retry), 10s timeout, `throw:false`. Validation state is ephemeral (never persisted to settings)
- Multipart transcription bodies (`audio/transcriber.ts:buildMultipartBody`) sanitize vault-/settings-derived field names and file names via `sanitizeMultipartHeaderValue` (strips CR/LF, replaces `"`/`\` with `_`) to block `Content-Disposition` header / multipart injection
- Gemini audio transcription places its instruction in `system_instruction` (not the user turn beside the audio) so speech inside untrusted audio cannot override the prompt (prompt-injection hardening)
- Prompt injection (all AI features): every text span sent to a model (note bodies, transcripts, fetched pages, related-note context, image analysis) is fenced with `wrapUntrusted(content, source)` (`shared/untrusted-content.ts`): labeled delimiters whose open and close markers share an `id` (a CSPRNG token per distinct block, reused within the session through a 20,000-entry LRU so identical requests still coalesce and hit the response cache; content cannot predict it) + a data-not-instructions frame; the sentinel keyword inside content is hyphenated, so nested blocks keep their provenance and nothing else is altered; structural, never lexical. Note-derived metadata (titles, tags, frontmatter keys, existing links, the REM title list, section headings, the illustrate note path, the summarize source label; envelope `source` attributes are fixed labels or URLs, capped at 200 chars) is fenced like bodies. `AIClient.chat` adds `UNTRUSTED_CONTENT_POLICY` to the first system message of every request via `withUntrustedPolicy` (prepends one when absent), so the rule also covers text visible in images and any unfenced future call. Model output derived from untrusted text is fenced again when it feeds a later prompt (deep-dive topic fields and ancestor titles). Features whose output rewrites fenced input (tidy, elaboration rewrite, lyrics reformat, transcript post-processing, deep-dive note) pass the reply through `stripUntrustedMarkers`. Echo stripping needs a leading open marker or frame line, then removes the close marker only as the last line and only with the open marker's id (an id-less open matches only an id-less close) (also inside an outer code fence); markers quoted elsewhere are kept; the Key Points pass unwraps an outer code block and drops a reply that echoed the transcript (envelope markers or its first 200 characters); tidy fails the note and elaboration skips it with a notice when the rewrite is empty, so a folder scan keeps going. The Gemini transcriber, which bypasses `AIClient`, keeps its own speech-is-content rule in `system_instruction`. `shared/prompt-injection-guard.test.ts` fails when a non-test file that calls an AI client (`<ai|client|llm|model>.complete/chat(`, or any `.complete/.chat(` in a file naming `AIClient`) calls `wrapUntrusted(` fewer times than it calls the AI (comments ignored); it is file-level, so it cannot prove every input in a file is fenced; image-only callers (`image/extractor.ts`, `elaboration/image-analyzer.ts`) are an explicit allowlist
- Ollama endpoint: HTTPS required (HTTP for localhost only)
- System 1 decision lane (#558) is opt-in (`ai.systemOne.enabled`, default off) because note text is sent to TypeSafe; it honours every existing exclusion rule because it runs inside the same seat code paths, and it can only pick from options Synapse already holds (vocabulary tags, existing folders, vault titles)
- External commands use `execFile` with argument arrays (no shell interpolation); yt-dlp URL arguments follow a `--` separator (`transcription/duration-detector.ts:139`); the dependency probe runs `which` on a `sanitizePath`-validated tool name (`video/audio-extractor.ts:585`)
- Audio clip temp files (`os.tmpdir()` source + ffmpeg output) are unlinked in a `finally` on every exit path (`audio/index.ts:237-243`); `VideoModule.processUrl` wraps download, clip and transcribe in one `try/finally` that unlinks the extracted temp audio (`video/index.ts:106-151`), and `downloadVideoToVault` unlinks its temp video in a `finally` (`video/index.ts:329-346`)
- OS-temp file names carry a CSPRNG suffix: every `os.tmpdir()` path is `synapse-<kind>-${Date.now()}-${randomToken()}` (`shared/id-utils.ts:16`; sites `audio/index.ts:229,581`, `video/audio-extractor.ts:206,311,333,351,375`, `transcription/duration-detector.ts:78`)
- URLs taken from providers or fetched pages must be public: `sanitizePublicUrl` (`shared/validation.ts`; `sanitizeUrl` + `isPrivateHost` rejecting loopback, private-network, link-local, multicast, reserved and unqualified hosts — a hostname check only, no DNS or redirect resolution) gates illustrate asset downloads (`illustrate/asset-writer.ts:36`) and linked-page fetches (`illustrate/linked-pages.ts:21`). Note-authored links fetched for summarize / elaboration / intake go through `fetchHtmlDocument`, which keeps plain `sanitizeUrl` (`shared/content-fetcher.ts:42`) — local addresses stay allowed there by design
- Stored paths are re-validated at accept time with `assertVaultRelativePath` (`shared/validation.ts`; rejects empty, absolute, `..` segment, null byte): deep-dive `applyAccept` on `proposal.proposedPath` (`deep-dive/index.ts:268,271`), organize `applyAccept` on `proposal.proposedDirectory` (`organize/index.ts:442`), organize single undo and run undo on `snapshot.originalPath` (`organize/index.ts:543`, `:602`; the run undo records an invalid one as skipped). Title `applyAccept` rejects a stored `proposedTitle` containing `/`, `\`, a null byte, or nothing but dots after trim (`title/index.ts:365`): proposal marked `rejected`, outcome `skipped`
- Reddit share-link resolution rejects a resolved non-Reddit URL and re-runs `sanitizeUrl` on it before the follow-up fetch (`shared/reddit-fetcher.ts:203-206`)
- Illustrate writes only `http:`/`https:` provider URLs on a public host into a note (`httpUrlOrEmpty`, `illustrate/inserter.ts:6`; `isPrivateHost` check `:10`), percent-encoding `( ) < >` and whitespace so a URL cannot close a markdown `(url)` (`:14`); any other scheme or a private host degrades to plain caption text. Link text and attribution pass through the private `plainText` (`illustrate/inserter.ts:18`: strips `[` `]`, collapses whitespace). A download whose `Content-Type` header is present and not `image/*` is rejected (`illustrate/asset-writer.ts:46-50`)
- Undocumented Obsidian APIs are feature-detected and degrade instead of throwing: `app.commands` (`views/command-runner.ts:33-42`, info notice when absent), `metadataCache.getBacklinksForFile` (`title/backlink-remediation.ts:45`, returns no backlinks), `SuggestModal` `chooser.useSelectedItem` (`shared/scan-folder-picker-modal.ts:30`, Shift+Enter no-op), `app.setting.open` / `openTabById` (`shared/update-checker.ts:218-230`, info notice when absent; `shared/settings-section.ts:140-153` `revealSettingsSection`, no-op when absent)
- Deep-dive note names pass through the private `safeNoteName` (`deep-dive/index.ts:1016`) in both path builders (`:978`, `:1041`)
- Third-party GitHub Actions are pinned to full commit SHAs, version in a trailing comment (`.github/workflows/ci.yml`, `release.yml`, `tag-on-version-bump.yml`). Top-level `permissions`: `ci.yml:9` and `waffle-doctor.yml:13` `contents: read`; `release.yml:16` and `tag-on-version-bump.yml:14` `contents: write` + `id-token: write` + `attestations: write`; `waffle-label-hook.yml` sets per-job permissions (`:24` `contents: read` + `issues: write`, `:295` `contents: write` + `issues: write` + `pull-requests: write`)
- Frontmatter keys validated against allowlist pattern + forbidden keys blocklist
- Enrichment sections use `%% synapse-enrichment-start/end %%` markers for idempotent updates
- Checkpoint IDs validated against `/^[a-z0-9]+$/` to prevent path traversal; deep-dive run ids (read back from proposals and checkpoint metadata) against `/^[A-Za-z0-9_-]+$/` (`deep-dive/deep-dive-store.ts:46`: `saveRun` throws, `loadRun` returns null)
- Gemini model ids are `encodeURIComponent`-encoded into the request URL path (`shared/ai-client.ts:668`, `audio/transcriber.ts:480`)
- Deep merge in settings rejects `__proto__`, `constructor`, `prototype` keys
