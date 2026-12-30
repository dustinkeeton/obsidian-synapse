# Architecture Overview

**Last updated**: 2026-11-20 · **Version**: 1.6.0 (the agent control surface, epic #629, is merged but unreleased)

Synapse is an Obsidian plugin that layers AI-powered features over a vault: note elaboration (a full-body rewrite of stub notes, with image analysis), audio transcription, video transcription, image OCR, note enrichment, summarization, note tidying, semantic organization, recursive deep-dive note generation, title proposals, in-place wikilink discovery (REM), and Illustrate (licensed reference photos, optionally Mermaid diagrams and charts, #213). Two coordination layers tie them together — a **Fire Synapse pipeline** that runs the features in a fixed order over a folder or note, and an **intake** watcher that auto-processes notes dropped into an inbox. A third entry point is for **agents**: a versioned API object inside the plugin, and a separate `synapse-mcp` server (`mcp/`) that lets an MCP client call it. It runs on both desktop and mobile. YouTube URLs transcribe from their captions on every platform (#184); downloading video with yt-dlp/ffmpeg (captionless YouTube, TikTok, Instagram) and time-range clipping are desktop-only.

The codebase has **26 modules under `src/`** (api, audio, brand-icons, changelog, checkpoints, commands, deep-dive, elaboration, enrichment, illustrate, image, intake, modules, onboarding, organize, pipeline, properties-fold, rem, settings-ui, shared, summarize, tidy, title, transcription, video, views) plus top-level glue: `main.ts` (329 lines) and `settings.ts`. Five of those are thin folders behind an `index.ts`: `settings-ui/` (Obsidian settings tab), `onboarding/` (pure first-run welcome, #89), `brand-icons/` (Synapse SVG icons), `changelog/` (in-app "What's new", #375), and `properties-fold/` (auto-fold note Properties, #381). Two are lifecycle helpers added in 1.1.0: `modules/` (the feature-module registry, #504) and `checkpoints/` (checkpoint recovery UX, #496). `api/` (#623) is the public API that external agents call; `mcp/` beside `src/` is its MCP server, a separate Node package never bundled into `main.js` (#628). `illustrate/` (#213) is the newest feature module, shipped in 1.3.0.

> **Note**: This plugin was previously named "Auto Notes" and was rebranded to "Synapse" in March 2026. The data folder was renamed from `.auto-notes/` to `.synapse/`, with automatic one-time migration on load.

### How the pieces fit (plain language)

- **Feature modules** do the actual work (transcribe, enrich, summarize…). Each one is self-contained in `src/<feature>/` and exposes its public surface through a single `index.ts` barrel.
- **`modules/registry.ts` is the one list of feature modules** (#504). `main.ts` never names a module in its lifecycle: it builds one `ModuleDeps` bundle (plugin, settings getter, notifications, checkpoint manager, command registrar, note queue), hands it to the registry, and the registry constructs every module in order, calls `onload()` on the enabled ones, and unloads them in reverse. Every module constructor takes `ModuleDeps` first. Adding a module is one registry entry plus an `enabled`-flagged settings section — leaving either out is a compile error.
- **`shared/`** is the foundation everything stands on — the AI client and its per-feature config (`ai-config.ts`, #619), validation, checkpoints, callouts, URL detection, the transcript cache, image preprocessing, structure-aware insertion points, and the cache-hit / no-speech helpers. It depends on no feature module. Anything two features both need lives here, never in one feature for the other to import — the 2026-10-06 audit moved `preprocessImage` here for exactly that reason.
- **Callouts are native types with a Synapse tag** (#554). Every AI block is written as `> [!<base>|synapse-<identity>]` — `[!quote|synapse-transcription]`, `[!summary|synapse-summary]`, `[!info|synapse-enrichment]` — so the user's theme styles it and Synapse only adds an icon. The old bare `[!synapse-x]` spelling is still read, never written, and never bulk-migrated.
- **`commands/`** is a developer-level master switch for every command, sitting *above* user settings. It also depends on nothing else in `src/`.
- **`pipeline/`** runs features in order; **`intake/`** decides what to feed the pipeline. Neither imports a feature module directly — `main.ts` injects the features into them. This is what keeps the dependency graph acyclic.
- **`views/`** holds the two sidebars: the **unified proposal view** (review/accept every proposal type, with an **In progress** section listing the operations still producing proposals, #577) and the **Synapse actions view** (registry-driven, touch-friendly buttons so mobile users reach any command without the palette).
- **`transcription/`** holds the transcription modals and the **URL tier router** (#184): YouTube captions over plain HTTP first, desktop yt-dlp/ffmpeg second. It reaches `audio` and `video` only through callbacks injected by `main.ts`. Every URL path shares one router built over a **persistent transcript cache** (`shared/transcript-cache.ts`, #488), so a URL is transcribed once and reused by the modal, summarize, and intake.
- **`api/`** is the versioned public API at `app.plugins.plugins.synapse.api` (#623). An agent or script calls `status()`, `capabilities()` and modal-free verbs (deep dive run, continue and regenerate, elaborate, folder scans, proposal list, accept and reject). Every verb that runs for long or calls a model starts a **job** and returns its id; `jobs.wait`, `jobs.get` and `jobs.cancel` follow it (#624). Each verb returns a structured result and never throws. Like `checkpoints/`, it reaches the features only through what `main.ts` hands it. See [Agent Control Surface](#agent-control-surface-epic-629).
- **`checkpoints/`** owns the checkpoint *recovery* UX (#496) — the delayed startup "interrupted operations" prompt, the `manage-checkpoints` command, and the sidebar's resume/discard buttons. Persistence stays in `shared/checkpoint-manager.ts`; resume reaches a feature module only through an injected handler map.
- **No links to missing notes** (#581). Every write of AI-generated or fetched text passes through `stripUnresolvedLinks` (`shared/link-guard.ts`), which turns a `[[link]]` to a note that doesn't exist into plain text (alias kept as the visible text). Embeds and code are left alone, and an elaboration accept keeps links already in the note and links the user typed during review.
- **One note, one operation at a time.** A single `NoteOperationQueue` (`shared/note-operation-queue.ts`, #483) is injected into every module that reads a note, calls the AI, and writes it back, so two features never interleave writes on the same note.
- **Cache use is never silent** (#527). When a result came from the transcript cache or the AI response cache, the operation's finish message says so — one shared wording in `shared/cache-notice.ts`, and a single "N of M notes served from cache" line for batches.
- **Mobile safety**: the plugin ships `isDesktopOnly: false`. Anything that needs Node.js (yt-dlp, ffmpeg, the filesystem) is funneled through one guarded loader (`shared/node-loader.ts`) that refuses to run off-desktop, so the bundle loads cleanly on mobile and desktop-only features degrade gracefully.

---

## System Diagram

**Interactive version:** [`docs/diagrams/synapse-system.html`](docs/diagrams/synapse-system.html) (self-contained HTML; open it in a browser). It shows `main.ts` handing one `ModuleDeps` bundle to `modules/registry.ts`, the registry constructing the note and media feature modules, every feature standing on the `shared/` + `commands/` base layer, the coordination layers reaching features only by injection, the agent path (an MCP client → `synapse-mcp` → `api/` → the feature modules), the outside services Synapse reaches — AI providers, the opt-in TypeSafe Jev decision lane, transcription APIs, YouTube captions / yt-dlp, and the two photo libraries — and the `.synapse/` JSON it keeps on disk. Its source is [`docs/diagrams/synapse-system.json`](docs/diagrams/synapse-system.json).

The same topology, inline:

```mermaid
graph TB
    subgraph Obsidian["Obsidian"]
        Main["main.ts<br/>SynapsePlugin (lifecycle glue)"]
        Registry["modules/registry.ts<br/>(constructs · loads · unloads features)"]
        Settings["Settings + Tab"]
        Sidebar["Unified Proposal View<br/>(sidebar)"]
        Actions["Synapse Actions View<br/>(registry-driven sidebar)"]
        CkptMgr["CheckpointManager<br/>(shared, singleton)"]
        CkptUX["Checkpoint recovery<br/>(checkpoints/)"]
        TCache["TranscriptCache<br/>(shared, .synapse/transcript-cache.json)"]

        subgraph Coord["Coordination Layers"]
            Pipe["Pipeline<br/>(Fire Synapse runner)"]
            Intake["Intake<br/>(folder watcher)"]
        end

        subgraph Features["Feature Modules"]
            Elab["Elaboration<br/>(+ ImageAnalyzer)"]
            Audio["Audio"]
            Video["Video"]
            Image["Image OCR"]
            Trans["Transcription<br/>(modals + URL tier router)"]
            Enrich["Enrichment"]
            Summ["Summarize"]
            Tidy["Tidy"]
            Org["Organize"]
            DD["Deep Dive"]
            Title["Title"]
            Rem["REM<br/>(wikilinks)"]
            Ill["Illustrate<br/>(licensed photos · Mermaid)"]
        end

        Api["api/<br/>(public verbs · jobs · events)"]
        Commands["Commands<br/>(registry · base layer)"]
        Shared["Shared Layer<br/>AIClient · DecisionClient + confidence router (#558) · NoteOperationQueue · Notifications · Validation<br/>Callouts (native bases) · Insertion points · Image preprocessing · URL Detection"]
    end

    subgraph External["External Services"]
        AI["AI Providers<br/>OpenAI · Anthropic · Gemini · Ollama"]
        S1["TypeSafe Jev<br/>(System 1 decisions · opt-in)"]
        TransAPI["Transcription APIs<br/>Whisper · Deepgram · Gemini"]
        Caps["YouTube captions<br/>(HTTP · no install)"]
        Tools["CLI Tools<br/>yt-dlp · ffmpeg"]
        Photos["Photo libraries<br/>Wikimedia Commons · Openverse"]
    end

    subgraph AgentSide["Agent side (outside Obsidian)"]
        Agent["MCP client / agent"]
        MCP["synapse-mcp (mcp/)<br/>stdio · opens no port"]
    end

    Main --> Settings
    Main --> Sidebar
    Main --> Actions
    Main --> CkptMgr
    Main --> CkptUX
    Main --> TCache
    Main --> Commands
    Main --> Coord
    Main --> Registry
    Registry -->|ModuleDeps-first constructors| Features
    Registry -.->|organize.suggestDirectory| DD
    Registry -.->|AudioExtractor as AudioClipper| Audio
    CkptUX -.->|injected resume handlers| Features
    Trans --> TCache
    Commands -.->|derives buttons| Actions
    Pipe -.->|injected modules| Features
    Pipe -.->|post-op illustrate leg| Ill
    Pipe -.->|post-op REM leg for deep-dive| Rem
    Intake -.->|injected fireOnFile| Pipe
    Features --> Shared
    Features --> Commands
    Features --> CkptMgr
    Shared --> AI
    Shared -.->|ai.systemOne.enabled| S1
    Shared -.->|running operations, #577| Sidebar
    Audio --> TransAPI
    Video --> Tools
    Video --> Audio
    Video --> Shared
    Image --> AI
    Ill --> Photos
    Trans --> Audio
    Trans --> Video
    Trans --> Image
    Trans --> Caps
    Summ -.->|URL transcription injected| Trans
    Intake -.->|injected transcribeUrlToNote| Trans
    Main --> Api
    Agent -->|MCP tools| MCP
    MCP -->|obsidian eval · JSON args| Api
    Api -.->|module public entry points| Features

    style Trans fill:#f9f,stroke:#333
    style Sidebar fill:#bbf,stroke:#333
    style Actions fill:#bbf,stroke:#333
    style CkptMgr fill:#ffd,stroke:#333
    style CkptUX fill:#ffd,stroke:#333
    style TCache fill:#ffd,stroke:#333
    style Registry fill:#fde,stroke:#333
    style Commands fill:#fde,stroke:#333
    style Shared fill:#def,stroke:#333
    style Image fill:#e8f5e9,stroke:#333
    style Api fill:#fde,stroke:#333
```

Both `shared/` and `commands/` are **base layers**: every feature may depend on them, but they depend on no feature module. `pipeline/`, `intake/`, `checkpoints/`, and `api/` reach the features only through dependencies injected by `main.ts`, never by importing them. `modules/registry.ts` is the one file (besides the settings tab) that imports every feature barrel — it sits at the top, so the whole graph stays acyclic.

---

## Module Map

```
src/
├── main.ts                 # Plugin entry — lifecycle glue only (329 lines, #496/#504): settings load/save, service construction, registry-driven module lifecycle, view/ribbon/command registration, callback injection
├── settings.ts             # Type definitions, defaults, MODEL_OPTIONS + TRANSCRIPTION_MODEL_OPTIONS (#521) + SYSTEM_ONE_MODEL_OPTIONS (#558); type-only imports (ProposalKind, ExclusionRule, TitleDuplicateStrategy, IllustrateSettings, VoiceMode)
├── settings-ui/            # SynapseSettingTab — declarative SETTINGS_SECTIONS list (#506); cross-feature sections in global-sections.ts; voice card (voice-setting.ts, #540); System 1 rows (system-one-credentials.ts, #558); About support tiles from FUNDING_LINKS (funding.ts, #529)
├── onboarding/             # Pure first-run welcome logic (#89): planFirstRun, needsApiKey, runFirstRunOnboarding
├── brand-icons/            # registerSynapseIcons(): S-Signal mark + per-feature glyphs (before any ribbon/setIcon use)
├── changelog/              # parseChangelog/renderChangelog + ChangelogModal over the build-inlined CHANGELOG.md (#375)
├── properties-fold/        # registerPropertiesAutoFold(): auto-fold note Properties panel on open (#381)
│
├── modules/                # Feature-module registry (#504) — the one list of feature modules
│   ├── registry.ts         #   MODULE_FACTORIES (ordered) + constructFeatureModules / loadFeatureModules / unloadFeatureModules
│   └── index.ts            #   Barrel export
│
├── api/                    # Public API for external agents (#623): app.plugins.plugins.synapse.api
│   ├── index.ts            #   createSynapseApi: verbs, feature gate, never-throw wrapper
│   ├── capabilities.ts     #   VERB_DEFINITIONS (name, JSON-schema params) + capabilities()
│   ├── status.ts           #   status(): resolved provider/model/effort, key source, in-progress, checkpoints
│   ├── proposals.ts        #   Per-kind accept/reject/list adapters
│   ├── jobs.ts             #   JobRegistry: long verbs as jobs (#624); status/progress from the ops a job tags; dispose() on unload
│   ├── external.ts         #   JobGeneration + ExternalRequests: external billing, per-job call cap and usage total (#626)
│   ├── validate.ts         #   Argument checks against VERB_DEFINITIONS schemas
│   └── types.ts            #   SynapseApi, ApiResult, VerbDefinition, API_VERSION
│
├── checkpoints/            # Checkpoint recovery UX (#496)
│   ├── checkpoint-recovery.ts # CheckpointRecoveryModule: startup prompt (3 s), manage-checkpoints command, resume/discard
│   ├── types.ts            #   CheckpointRecoveryDeps + CheckpointResumeHandlers — per-module resume map injected by main.ts
│   └── index.ts            #   Barrel export
│
├── commands/               # Command registry (base layer; imports nothing in src/)
│   ├── registry.ts         #   COMMAND_REGISTRY source of truth + flow/status/context gates
│   ├── registrar.ts        #   Single wiring point to plugin.addCommand
│   ├── audit.ts            #   Registry <-> handler drift detection
│   ├── actions.ts          #   listPaletteActions — buttons for the actions sidebar
│   ├── icons.ts            #   FEATURE_ICONS / resolveActionIcon
│   ├── types.ts            #   CommandDefinition, CommandContext, CommandFlow, CommandStatus, FeatureKey
│   └── index.ts            #   Barrel export
│
├── pipeline/               # Fire Synapse: ordered multi-phase runner
│   ├── synapse-runner.ts   #   Sequential phase executor (fire / fireOnFile)
│   ├── post-op-hooks.ts    #   buildPostOpHook / buildAutoOrganizeHook — enrich → title check, deep-dive REM leg (#581), illustrate leg, auto-organize (#496)
│   ├── types.ts            #   SYNAPSE_PIPELINE phase list + scan-fn contract + post-op hook contracts (PostOpHookDeps, PostOpContext)
│   └── index.ts            #   Barrel export
│
├── intake/                 # Inbox watcher: auto-process dropped notes (#111)
│   ├── claim.ts            #   Per-device claim, so two synced devices don't process one note
│   ├── intake-dispatcher.ts#   Route a note (article / media / general); bareUrl() reused by adoption
│   ├── settings-section.ts #   Settings accordion incl. adoptSharedCaptures (#455)
│   ├── types.ts            #   Route + IntakeDeps types, processed-flag constants
│   └── index.ts            #   IntakeModule (debounce, idempotency, fireOnFile, transcribeUrlToNote, shared-capture adoption, startup catch-up scan #462)
│
├── rem/                    # In-place [[wikilink]] discovery
│   ├── mention-scanner.ts  #   Literal title/alias matches (down-weighted by titleMatchWeight, #380)
│   ├── semantic-matcher.ts #   Always-on AI semantic matches (#380)
│   ├── overlaps.ts         #   Drop overlapping anchors; higher-ranked candidate wins (#566)
│   ├── skip-regions.ts     #   Unlinkable ranges (frontmatter, code, links, Synapse metadata callouts: summary, nav, enrichment, illustrate, deep-dive) shared by scanner, applier, semantic filter (#575, #612)
│   ├── rem-applier.ts      #   Re-validate each link position against the live note, then insert wikilinks (#575)
│   ├── rem-store.ts        #   Proposal persistence
│   └── index.ts            #   RemModule orchestrator
│
├── elaboration/            # Stub note detection + AI full-body rewrite proposals (image-aware); accept replaces the body under preserved frontmatter (#552)
│   ├── detector.ts         #   PlaceholderDetector (short notes, TODOs, empty sections)
│   ├── proposer.ts         #   ProposalGenerator (context gathering — backlinks > outbound links > tag siblings under a 6000-char budget (#500) — + asks the model for the complete rewritten body, frontmatter stripped (#552))
│   ├── image-analyzer.ts   #   Multi-modal image analysis for proposal enrichment
│   ├── proposal-store.ts   #   JSON file persistence
│   └── index.ts            #   ElaborationModule orchestrator; accept = in-place body rewrite + stale-body ConfirmModal (#552)
│
├── audio/                  # Audio transcription
│   ├── transcriber.ts      #   Whisper / Deepgram / Gemini / local routing; vendor key from ai.providerKeys (#619); Gemini model id URL-encoded; manual multipart w/ sanitized headers; no-speech detection (#524)
│   ├── post-processor.ts   #   AI transcript cleanup — single call within a fixed 2,048-token budget, otherwise sectioned (#467); transcript fenced via wrapUntrusted
│   ├── transcript-segmenter.ts # Pure splitter: paragraph → line → sentence → word boundaries, word-aligned overlap (#467)
│   ├── transcription-models.ts # Resolve audio.transcriptionModel against the active provider's registry (#521)
│   ├── transcription-credentials.ts # Provider + model dropdowns + key fields rendered inside AI Configuration
│   ├── types.ts            #   AudioClipper — structural clip/concat/checkDependencies surface that video's AudioExtractor satisfies (audio never imports video); TranscribeOptions, TranscriptionResult
│   └── index.ts            #   AudioModule orchestrator; clip temp files unlinked in a finally on every exit path
│
├── video/                  # Video download + transcription
│   ├── audio-extractor.ts  #   yt-dlp + ffmpeg via execFile (`--` before every URL positional, #501); temp outputs carry a random suffix
│   ├── ffmpeg-availability.ts # createFfmpegAvailability — memoized ffmpeg probe (#496)
│   ├── settings-section.ts #   Video settings incl. captionsFirst + "Clear transcript cache" (#488)
│   └── index.ts            #   VideoModule orchestrator (delegates to Audio); temp audio/video removed in a finally on every exit path
│                           #   NOTE: url-detector.ts moved to shared/ (decycling, 2026-06-08); the video-URL scanner moved to shared/video-urls.ts (2026-11-09)
│
├── image/                  # Image OCR via multi-modal AI (vision models)
│   ├── extractor.ts        #   ImageExtractor (base64 + ContentBlock[] -> AI vision); vision model passed per call via AIRequestOptions.model; downscale via shared/image-preprocess
│   ├── types.ts            #   OCRResult (the image-embed scanner + ImageEmbed moved to shared/image-embeds.ts, 2026-11-09)
│   └── index.ts            #   ImageModule orchestrator (batch + checkpoint)
│
├── transcription/          # Transcription UI (issue #20) + URL tier router (#184)
│   ├── types.ts            #   Every router/tier/caption/duration contract (UrlTranscript, TranscriptStore, UrlTranscriptionStrategy, ProcessTranscript, YouTubeTranscript, DurationResult …) + the dependency bundles and time-range modal/slider options
│   ├── unified-modal.ts    #   File picker + URL input with duration + time-range prompt
│   ├── note-media-modal.ts #   Selection modal for media in current note
│   ├── time-range-slider.ts#   Dual-handle range slider (pure DOM component)
│   ├── time-range-modal.ts #   TimeRangeModal — what to transcribe; dismiss = cancelled (#464)
│   ├── duration-detector.ts#   Media duration via ffprobe (local) / yt-dlp (URL)
│   ├── url-transcription.ts#   UrlTranscriptionRouter (read-/write-through the transcript store, #488) + strategy contract + NoTranscriptionPathError + buildUrlTranscriptBlock
│   ├── create-url-router.ts#   createUrlTranscriptionRouter — assembles the tiers over the store (#496)
│   ├── caption-strategy.ts #   Tier 1: YouTube captions (every platform); post-process via injected AudioModule callback
│   ├── local-extraction-strategy.ts # Tier 2: desktop yt-dlp/ffmpeg via injected VideoModule.processUrl delegate
│   ├── youtube-captions.ts #   Caption fetch (Innertube ANDROID → watch page), host allowlist + size bounds + escaping (#501), deterministic formatting (#469)
│   ├── insert-url-transcript.ts # insertUrlTranscript (modal) + appendUrlTranscript (intake): route, append, report cache use (queued, #483)
│   ├── note-media-transcription.ts # transcribeNoteMedia — "Transcribe current note" entry point (#496)
│   ├── open-unified-modal.ts #  openUnifiedTranscriptionModal — ribbon/command entry point (#496)
│   └── index.ts            #   Barrel export
│
├── enrichment/             # Tags, links, refs, frontmatter
│   ├── metadata-classifier.ts  # AI tag classification against vocabulary
│   ├── topic-extractor.ts      # AI topic extraction -> link candidates
│   ├── link-resolver.ts        # Graph-based link resolution + merge
│   ├── vault-analyzer.ts       # Cached vault tag index + link graph
│   ├── weight-calculator.ts    # Proximity weight scoring (pure function)
│   ├── prompt-builder.ts       # External links + frontmatter suggestions
│   ├── enrichment-applier.ts   # Apply/undo enrichments with markers; never writes a self-link
│   ├── self-link.ts            # isSelfLink / withoutSelfLinks — drop candidates that resolve to the note itself (#610)
│   ├── enrichment-store.ts     # JSON file persistence
│   └── index.ts                # EnrichmentModule orchestrator
│
├── summarize/              # URL + transcription summarization
│   ├── summarizer.ts       #   AI summarization (bullets/paragraph/key-points); the content is fenced via wrapUntrusted and the prompt forbids obeying it or adding new links
│   ├── content-fetcher.ts  #   HTTP fetch + HTML-to-text + JSON-LD extraction
│   ├── note-scanner.ts     #   Find summarizable targets in notes
│   ├── types.ts            #   SummarizeTarget, TranscribedMedia, TranscribeUrlFn / TranscribeAudioFn (the injected transcribe callbacks)
│   └── index.ts            #   SummarizeModule orchestrator
│
├── tidy/                   # Spelling + formatting correction
│   ├── tidy-store.ts       #   Snapshot storage for undo
│   └── index.ts            #   TidyModule orchestrator
│
├── organize/               # AI-powered directory structuring; every relocation is a proposal, moved only on accept / auto-accept
│   ├── content-analyzer.ts #   System 1 placement first, AI topic extraction as the fallback
│   ├── placement-decider.ts#   Jev choice over rubric-described folders + escape options; runoff; two-condition rule (#558)
│   ├── directory-matcher.ts#   Match topics to directories
│   ├── organize-store.ts   #   Proposal + snapshot persistence
│   ├── undo-run.ts         #   "Undo last organize run": run selection (runId / checkpoint window) + undo summary
│   ├── run-summary.ts      #   Scan counters: "N proposals (M to existing folders, K new folders)"
│   └── index.ts            #   OrganizeModule orchestrator; suggestDirectory(text, aiOpts) is the one seam the registry hands to deep-dive (null under the 0.6 score floor)
│
├── deep-dive/              # Recursive topic exploration
│   ├── topic-analyzer.ts   #   AI topic extraction from note content
│   ├── note-generator.ts   #   AI content generation for topics — plain prose, no [[wikilinks]] (#581)
│   ├── quality-scorer.ts   #   Local heuristic quality scoring
│   ├── syllabus-navigator.ts # Traversal ordering, syllabus index, navigation; links via linkpathFor, folder-qualified on a name clash (#611)
│   ├── deep-dive-store.ts  #   Proposal + run persistence; run ids must match /^[A-Za-z0-9_-]+$/ (2026-11-17); mayReference path index for rename following (#632)
│   ├── types.ts            #   Proposal/run/topic types (incl. the saved resume queue, #595), TraversalNode / NavigationContext, + the SuggestDirectory injection contract (no organize import)
│   └── index.ts            #   DeepDiveModule orchestrator; auto-organize nesting calls the injected suggestDirectory callback; an interrupted run resumes from its saved queue (#595); modal-free run / regenerate (#623), continueRun for capped runs (#625), followRename (#632); AI-chosen titles pass through safeNoteName
│
├── illustrate/             # Insert Media (#213): licensed photos + opt-in Mermaid diagrams/charts (#549); opt-in module
│   ├── note-analyzer.ts    #   One AI call -> validated spots (photo | diagram | chart); photo-only prompt when illustrate.mermaid is off
│   ├── providers/          #   wikimedia.ts + openverse.ts (keyless search via requestUrl), source.ts (images from the acted-on material; zero-overlap images dropped; imageRelevance)
│   ├── linked-pages.ts     #   Opt-in linked-page image pooling for chained runs
│   ├── license.ts          #   normalizeLicense / isLicenseAllowed; default allow-list CC0 · Public domain · CC BY · CC BY-SA
│   ├── diagram.ts          #   validateMermaid (known first token, no fences/scripts, <= 4000 chars)
│   ├── chart.ts            #   parseChartData / buildXyChart — xychart-beta from the note's own numbers only
│   ├── inserter.ts         #   Photo / Mermaid block builders; only http(s) provider URLs are ever written, percent-encoded so they cannot close a markdown link; link text and attribution flattened to plain text
│   ├── asset-writer.ts     #   requestUrl -> vault.createBinary in the attachment folder (15 MB cap); a non-image Content-Type is rejected
│   ├── proposal-store.ts   #   JSON files in illustrate.proposalFolderPath
│   ├── note-scanner.ts     #   Batch eligibility (>= 80 words, no existing illustrate callout)
│   ├── settings-section.ts #   Providers, Mermaid toggle, license chips, runAfter toggles, empty-config helper
│   └── index.ts            #   IllustrateModule: commands, scan/resume, post-op illustrateNote(ctx), one image per note (#583), accept = download + one vault.process
│
├── title/                  # Note title suggestions
│   ├── index.ts            #   TitleModule: title checking, proposal lifecycle, collision resolution (iterate/merge, #408)
│   ├── title-suggester.ts  #   AI title generation + mismatch detection
│   ├── title-store.ts      #   JSON persistence
│   ├── content-key.ts      #   titleContentKey() — input-keyed dedup so a rejected title isn't re-proposed (#408)
│   ├── backlink-remediation.ts # Snapshot inbound links before a rename, rewrite them after with display text preserved (#485)
│   ├── settings-section.ts #   Settings UI: enabled toggle + duplicate-handling dropdown
│   ├── types.ts            #   TitleProposal, trigger/status types, TitleDuplicateStrategy
│   └── title-detector.ts   #   Re-exports isUntitled from ../shared (canonical home is shared/)
│
├── shared/                 # Cross-cutting utilities (base layer)
│   ├── ai-client.ts        #   Multi-provider AI (OpenAI, Anthropic, Gemini, Ollama); per-instance LRU response cache + in-flight coalescing (#397); onCacheHit signal (#527); adds the untrusted-content policy to every request (#620); re-exports redactSecrets
│   ├── ai-config.ts        #   resolveAIConfig (per-feature provider/model/effort), effort wire values, Anthropic output cap, request timeouts, switchDefaultProvider (#619)
│   ├── linkpath.ts         #   linkpathFor() — bare basename while unique, folder-qualified on a clash (#611, #612)
│   ├── safe-request.ts     #   safeRequest + ApiRequestError — requestUrl with throw:false, timeout, redacted typed status error (#558; shared by both clients); retries a dropped connection once the app is back in the foreground (#595)
│   ├── decision-client.ts  #   DecisionClient — System 1 lane over TypeSafe /v1/systemone (choice · score · noul), budget chunking, 429/529 retry (#558)
│   ├── confidence-router.ts#   routeByConfidence / partitionByConfidence — act above the floor, generative fallback exactly once (#558)
│   ├── redact.ts           #   redactSecrets() (strings) + redactError() (raw caught errors) — single source of truth for API-key/token redaction
│   ├── activity-log.ts     #   ActivityLog — redacted .synapse/activity.jsonl, rotated at 512 KB, paged by since(cursor) (#627)
│   ├── job-operations.ts   #   jobOpId / JobOperationLog — ops tagged <id>@job:<jobId>; labels and messages redacted (#624)
│   ├── operation-outcome.ts#   OperationOutcome — completed / failed / cancelled, proposal ids, written paths (#624)
│   ├── accept-result.ts    #   AcceptResult — what every module's acceptProposal did: applied / partial / skipped / conflict / failed (#633)
│   ├── ai-options.ts       #   combineAIOptions, replyMeta, JobCallRefusedError (#625, #626)
│   ├── note-operation-queue.ts # NoteOperationQueue — path-keyed FIFO so read → AI → write cycles on one note never interleave (#483)
│   ├── feature-module.ts   #   ModuleDeps + FeatureModule + FeatureSettingsKey — the contract every feature module implements (#504)
│   ├── transcript-cache.ts #   TranscriptCache — persistent media-URL transcript store, LRU-capped at 200 entries / 4M chars (#488)
│   ├── cache-notice.ts     #   CacheUse + withCacheReport — one wording for "served from cache" / "decided by the System 1 lane" finish lines (#527, #558)
│   ├── no-speech.ts        #   NoSpeechDetectedError + hasSpeechContent/isWorthPostProcessing — typed no-speech outcome (#524)
│   ├── settings-merge.ts   #   deepMergeSettings — prototype-safe deep merge over DEFAULT_SETTINGS (#496)
│   ├── data-folder-migration.ts # migrateDataFolder — one-time .auto-notes → .synapse rename (#496)
│   ├── settings-migrations.ts # Version-stamped migration runner (#93): migrateSettings/readSettingsVersion/CURRENT_SETTINGS_VERSION (now 8)
│   ├── hash-utils.ts       #   hashString/contentKey — dependency-free input-keyed hashing for idempotency (#395)
│   ├── vanished-note.ts    #   runUnlessGone(): a batch skips a note that disappears mid-run
│   ├── untrusted-content.ts#   wrapUntrusted() / stripUntrustedMarkers() / UNTRUSTED_CONTENT_POLICY — prompt-injection fence with a per-block random id, used by every AI feature (#398, #620)
│   ├── review-action.ts    #   reviewAction() — centralized "Review" completion-toast gate (#366)
│   ├── node-loader.ts      #   loadNodeModules/assertDesktop/DesktopOnlyError/shellEnv — the ONE guarded Node-builtin site
│   ├── exclusions.ts       #   Centralized path-exclusion model + glob matcher (#307); tag-exclusion helper
│   ├── credential-validator.ts # validateCredentials() — one minimal authenticated probe per provider (#335)
│   ├── provider-metadata.ts#   Per-provider get-key URL, placeholder, probe spec (#335)
│   ├── credential-field.ts #   Settings decorator: "Get an API key →" link + Test button + status chip (#335)
│   ├── encoding.ts         #   arrayBufferToBase64 / base64EncodedLength (shared by audio/image/elaboration)
│   ├── image-preprocess.ts #   preprocessImage — downscale/re-encode oversized vision payloads (moved here from image/ in the 2026-10-06 audit)
│   ├── insertion-point.ts  #   resolveInsertionPoint / applyInsertion / locateRegion — structure-aware placement that never splits a paragraph, list, fence, or table (#213)
│   ├── link-guard.ts       #   stripUnresolvedLinks() — unresolved [[links]] become plain text on every AI/fetched write; keeps embeds, code, and kept linkpaths (#581)
│   ├── source-context.ts   #   SourceContext / SourceImage — the material a completed action processed, handed to post-op legs (#213)
│   ├── voice.ts            #   voiceInstruction() — the one narrative-voice fragment for elaboration, deep dive, and summarize prompts; verbatim material exempt (#540)
│   ├── audio-embeds.ts     #   findAudioEmbeds() — find audio embeds in note content (skips already-transcribed ones); AUDIO_EXTENSIONS, AudioEmbed; re-exported by the audio barrel
│   ├── video-urls.ts       #   findVideoUrls() — find video URLs in note content (skips already-transcribed ones); VideoUrlEmbed; re-exported by the video barrel
│   ├── image-embeds.ts     #   findImageEmbeds() — find image embeds in note content (skips already-extracted ones); IMAGE_EXTENSIONS, ImageEmbed; re-exported by the image barrel
│   ├── media-embed.ts      #   buildMediaEmbedLines() — one embed builder for every action that downloads media into the vault (#561)
│   ├── prose-reduction.ts  #   reduceToProse / isEffectivelyEmptyProse — "is there real prose here?" shared by elaboration and summarize (#544)
│   ├── build-info.ts       #   BUILD_INFO stamped by esbuild on every (re)build; drives the dev-build banner in settings (#542)
│   ├── url-detector.ts     #   YouTube/TikTok/Instagram URL parsing (moved here 2026-06-08)
│   ├── checkpoint-manager.ts #  Checkpoint/resume for long-running operations
│   ├── checkpoint-types.ts #   Checkpoint type definitions
│   ├── id-utils.ts         #   ID generation and validation; randomToken() — CSPRNG hex suffix for OS-temp file names
│   ├── notifications.ts    #   Centralized notifications: progress, cancellation, action buttons, dispose() teardown
│   ├── in-progress-registry.ts # InProgressRegistry — running proposal-producing operations, owned by NotificationManager (#577)
│   │                       #   every error sink routes through redactSecrets; equal-message throttle for one-shot toasts (#396)
│   ├── fire-and-forget.ts  #   fireAndForget() — rejection handling for un-awaited promises; sinks route through redactError
│   ├── update-checker.ts   #   UpdateChecker/isNewerVersion — once/24h GitHub Releases poll, sticky notice (#365)
│   ├── title-detector.ts   #   isUntitled/isGenericTitle predicates — canonical home; title/ re-exports isUntitled
│   ├── validation.ts       #   URL, path, AI response sanitization
│   ├── file-utils.ts       #   Vault file operations
│   ├── frontmatter-utils.ts#   YAML frontmatter parsing/serialization + splitRawFrontmatter (leading block byte-for-byte, no YAML round-trip, #552)
│   ├── callouts.ts         #   Callout registry (CALLOUT_TYPES + CALLOUT_BASES), calloutHeaderLine writer, dual-format matcher (#554)
│   ├── diagram-generator.ts#   Mermaid diagram generation
│   ├── slider-helper.ts    #   Settings UI helper for range sliders
│   ├── folder-picker-modal.ts # Modal for folder selection
│   ├── open-scan-folder-picker.ts # Unified scan-folder picker; Enter-on-open = whole vault (1.0.9, #416)
│   ├── scan-folder-picker-modal.ts # ScanFolderPickerModal — top-level-only root row + Shift+Enter = this folder only (#589)
│   ├── scan-scope.ts       #   ScanScope {folder?, recursive} / ScanTarget; toScanScope + scanScopeLabel for toast copy (#589)
│   ├── confirm-modal.ts    #   ConfirmModal — settle-once yes/no; dismiss = false (#420); settings reset + elaboration stale-body guard (#552)
│   ├── settings-reset.ts   #   Per-section + global reset-to-defaults helpers (1.0.10); the one runtime shared → settings import (DEFAULT_SETTINGS)
│   ├── api-utils.ts        #   Retry logic + error handling helpers
│   ├── json-utils.ts       #   Safe JSON parse + record/string-array guards + readJsonFile
│   ├── content-fetcher.ts  #   HTTP fetch + HTML-to-text + JSON-LD recipe extraction
│   ├── tweet-fetcher.ts    #   Tweet/X content fetch (untrusted-wrapped by callers)
│   ├── reddit-fetcher.ts   #   Reddit post fetch + canonical-URL extraction
│   ├── url-classifier.ts   #   Classify a URL (article / media / unknown) for intake routing; findUrls is the single URL extractor, balanced parentheses kept (#543)
│   ├── content-schemas.ts  #   Content-type detection registry (recipe / receipt / lyrics)
│   ├── collapsible-section.ts # Settings UI: collapsible accordion section
│   ├── feature-chip-select.ts # Settings UI: multi-feature chip selector (exclusions)
│   ├── settings-section.ts #   Settings UI: shared per-section context + collapse persistence (type-only import of SynapsePlugin); revealSettingsSection opens the tab at one section
│   ├── markdown.d.ts       #   Ambient `declare module '*.md'` so esbuild can inline CHANGELOG.md (#375)
│   └── index.ts            #   Barrel export
│
└── views/                  # UI components
    ├── unified-proposal-view.ts  # Single sidebar for all proposal types + in-progress rows (#577) + checkpoints
    ├── synapse-actions-view.ts   # Registry-driven action buttons sidebar (mobile-friendly)
    ├── view-activation.ts        # activateUnifiedView / activateSynapseActionsView / refreshUnifiedView (#496) / watchInProgress (#577)
    ├── command-runner.ts         # runRegisteredCommand — per-note commands invoke their editorCallback directly (#352); shows a notice when Obsidian's undocumented app.commands is missing
    ├── proposal-styles.ts        # Semantic color tokens + card/badge class helpers
    ├── types.ts                  # UnifiedItem, UnifiedViewCallbacks
    └── index.ts                  # Barrel export

mcp/                            # synapse-mcp (#628): separate Node package, own lock file + CI job; never bundled into main.js
├── src/bridge.ts               #   ObsidianBridge: one fixed `obsidian eval` expression per call (execFile, no shell); args as JSON, over 8 KB via a 0600 temp file; BridgeError messages redacted
├── src/tools.ts                #   One MCP tool per available verb, from capabilities(); read-only / destructive / open-world hints
├── src/jobs.ts                 #   runJob: follow a job with jobs.wait, progress + heartbeat, cancel on abort
├── src/sampling.ts             #   External-billing requests answered through MCP sampling
├── src/resources.ts            #   synapse://status, proposals, jobs, deep-dives/continuable
├── src/server.ts               #   createServer: re-lists tools on every tools/list
└── src/index.ts                #   stdio entry; SYNAPSE_VAULT, OBSIDIAN_CLI and other env settings
```

---

## Dependency Graph

The graph is **acyclic**. `shared/` and `commands/` form the base layer (bottom); feature modules depend down onto them; the coordination layers (`pipeline/`, `intake/`, `checkpoints/`) sit on top and receive features only by injection from `main.ts`. `modules/registry.ts` is the single place that imports every feature barrel.

```mermaid
graph TD
    Main["main.ts"]
    Registry["modules/registry.ts<br/>(imports every feature barrel)"]

    subgraph Coordination["Coordination (top — features injected, never imported)"]
        Pipe["pipeline/"]
        Intake["intake/"]
        Ckpts["checkpoints/"]
    end

    subgraph FeatureLayer["Feature Modules"]
        Elab["elaboration/"]
        Audio["audio/"]
        Video["video/"]
        Image["image/"]
        Trans["transcription/"]
        Enrich["enrichment/"]
        Summ["summarize/"]
        Tidy["tidy/"]
        Org["organize/"]
        DD["deep-dive/"]
        Title["title/"]
        Rem["rem/"]
        Ill["illustrate/"]
        Views["views/"]
    end

    subgraph BaseLayer["Base Layer (depends on no feature module)"]
        Shared["shared/"]
        Commands["commands/"]
    end

    Main --> Pipe
    Main --> Intake
    Main --> Ckpts
    Main --> Registry
    Main --> BaseLayer
    Registry --> FeatureLayer
    Registry --> Shared

    Pipe --> Commands
    Pipe --> Shared
    Pipe -. injected modules .-> FeatureLayer
    Ckpts --> Shared
    Ckpts -. injected resume handlers .-> FeatureLayer
    Intake --> Shared
    Intake -. injected fireOnFile .-> Pipe

    Video --> Audio
    Video --> Shared
    Trans --> Audio
    Trans --> Video
    Trans --> Image
    Summ -. URL transcription injected .-> Trans
    Intake -. injected transcribeUrlToNote .-> Trans
    Summ --> Audio
    Registry -. organize.suggestDirectory injected .-> DD

    Ill --> Shared
    Ill --> Commands
    Elab --> Shared
    Audio --> Shared
    Image --> Shared
    Enrich --> Shared
    Summ --> Shared
    Tidy --> Shared
    Org --> Shared
    DD --> Shared
    Title --> Shared
    Rem --> Shared
    Views -. types only .-> FeatureLayer
    Views --> Shared
    Views --> Commands
    Shared -. type only .-> Main
    Shared -. DEFAULT_SETTINGS (settings-reset) .-> Main

    Elab --> Commands
    Video --> Commands
    Enrich --> Commands
    Summ --> Commands
    Tidy --> Commands
    Org --> Commands
    DD --> Commands
    Rem --> Commands

    style Shared fill:#def,stroke:#333
    style Commands fill:#fde,stroke:#333
    style Pipe fill:#ffd,stroke:#333
    style Intake fill:#ffd,stroke:#333
    style Ckpts fill:#ffd,stroke:#333
    style Registry fill:#fde,stroke:#333
```

Key constraints:
- **Acyclic graph.** `shared` and `commands` are base layers depending on no feature module. The former `shared ⇄ video` cycle was removed on 2026-06-08 by moving `url-detector.ts` into `shared` — the edge is now one-directional `video → shared`.
- **`settings` → `shared` is one sanctioned edge.** `settings.ts` imports the runtime value `CURRENT_SETTINGS_VERSION` from `shared/settings-migrations.ts` (#93), which depends only on `shared/exclusions.ts` and never on `../settings` — so `settings → settings-migrations → exclusions` stays acyclic. (`settings.ts` also type-only-imports `ProposalKind`, `ExclusionRule`, `TitleDuplicateStrategy`, `IllustrateSettings`, `IllustrateRunAfterKey`, and `VoiceMode`, all erased at compile time.)
- **`shared` → `settings` is the mirror-image sanctioned edge.** `shared/settings-reset.ts:1` imports the runtime value `DEFAULT_SETTINGS` from `settings.ts` (the reset-to-defaults helpers). There is no cycle because `settings.ts` never reaches `settings-reset.ts` — its only path into `shared` is `settings-migrations.ts → exclusions.ts`. Several other `shared/` files import `SynapseSettings`/`AIProvider` as interfaces only (erased).
- **`modules/registry.ts` is the one feature-module list** (#504). It imports every feature barrel and constructs each module with `ModuleDeps` first; per-entry `platform` predicates (video: `Platform.isDesktop`) replace `main.ts` special cases. Disabled modules are still constructed — only their `onload()` is skipped. A test asserts every `src/<feature>/index.ts` module class is constructed by the registry.
- **`commands` imports nothing in `src/`.** `pipeline` imports `commands` (for flow gating) and `shared` but never the feature modules — `main.ts` injects them via `PipelineModuleMap` / `PostOpHookDeps`. `checkpoints` likewise reaches feature modules only through injected `CheckpointResumeHandlers`.
- **`intake` imports no feature module.** It imports `obsidian`, `shared`, and the `SynapseSettings` interface from `settings.ts` (erased at compile time). All cross-module work routes through an injected `IntakeDeps` (notably `fireOnFile`).
- **Video depends on Audio** — reuses the transcription pipeline (runtime edge `video → audio`). It is the only feature → feature runtime import; the full list of edges is in the table below.
- **Audio and Image import no `commands/` code.** Their command registrar arrives through `ModuleDeps`. Audio does import one runtime value from `settings.ts`: `TRANSCRIPTION_MODEL_OPTIONS` (`audio/transcription-models.ts:1`).
- **One type-only back-edge, no runtime cycle.** `shared/settings-section.ts:1` does `import type SynapsePlugin from '../main'`, erased at compile time. The former `audio → video` type edge is gone (2026-10-06 audit): `audio/types.ts:36` declares a structural `AudioClipper` (`clipAudio`, `concatAudio`, `checkDependencies`) that `video/AudioExtractor` satisfies; the registry hands audio an instance on desktop and `undefined` elsewhere (`modules/registry.ts:80`), and `video/ffmpeg-availability.ts:1` imports the type from audio instead.
- **Transcription owns the URL tier router** (#184) — `CaptionStrategy` runs on every platform; `LocalExtractionStrategy` is appended only when `VideoModule` exists (desktop) and calls it through an injected `processUrl` delegate. Media decoding and AI calls stay in Audio, Video, and Image; the modals reach them via callbacks.
- **Elaboration uses ImageAnalyzer** — analyzes embedded images during proposal generation. It takes `preprocessImage` from `shared/image-preprocess.ts`, so there is no elaboration → image edge; both it and `image/extractor.ts` pass the vision model per call (`AIRequestOptions.model`) and never write to `settings.ai.model`.
- **Illustrate imports nothing from another feature.** `shared/` (AIClient, `wrapUntrusted`, insertion points, callouts) plus a type-only `commands/` import; Wikimedia Commons and Openverse are reached through `requestUrl` only, so the module is mobile-safe.
- **Summarize and Intake receive URL transcription by injection only** — the registry hands summarize (and `video.urlTranscriber`) a callback that delegates to `UrlTranscriptionRouter.transcribe`, and intake gets `transcribeUrlToNote`; neither has a static import of `audio`, `video` or `transcription`. URL-platform helpers and the audio-embed scanner (`findAudioEmbeds`, `shared/audio-embeds.ts`) resolve from `shared`. A router-supported media URL is only ever transcribed, never page-fetched, and a failed transcription inserts no summary (#488).
- **One router, one transcript store** (#488). Every URL path (unified modal, note-media batch, summarize, intake) shares a single `UrlTranscriptionRouter` built over `SynapsePlugin.transcriptCache`. Tier results are written through; later requests for the same canonical URL (+ time range) are served from the store unless `forceRefresh` is set — which also bypasses the AI response cache for post-processing (#527).
- **No speech is a typed outcome** (#524). `NoSpeechDetectedError` (`shared/no-speech.ts`) is thrown at the transcriber seam and re-checked by `AudioModule`, the extraction tier, and the router. Write sites notify and write nothing; the transcript store never receives it; blank text never reaches an AI prompt.
- **Shared utilities are imported via the `../shared` barrel** — never through a sibling feature module or an internal `shared/` file. Canonical homes (`url-detector`, `redact`, `encoding`) live in `shared/` and re-export elsewhere only for back-compat.
- **Deep Dive reuses Organize by injection only.** `modules/registry.ts:110-116` wraps `OrganizeModule.suggestDirectory(text, aiOpts)` (`organize/index.ts:81`; `null` under the 0.6 score floor) in a lambda for `DeepDiveModule`'s `auto-organize` nesting mode. `deep-dive` has no `../organize` import, and organize precedes deep-dive in `MODULE_FACTORIES` for this reason; `ContentAnalyzer` and `DirectoryMatcher` are internal to organize.
- **Views imports feature modules as types only** (including REM and Illustrate). Its runtime imports are `fireAndForget` and `describeInsertion` from `shared`, `FEATURE_ICONS` and `REGISTRY_BY_ID` from `commands`, and `MarkdownView` from `obsidian`.
- **One shared `NoteOperationQueue`** (#483) arrives in every module via `ModuleDeps` and is used by audio, video, image, elaboration, enrichment, title, summarize, tidy, organize, deep-dive, illustrate, single-note REM (#585), and `transcription/insert-url-transcript`. A public entry point takes the note's slot exactly once and delegates to a queue-free private core; acquiring twice would deadlock.
- **CheckpointManager is a singleton** — created in `main.ts` and delivered through `ModuleDeps`; modules with resumable scans (elaboration, enrichment, audio, video, image, summarize, organize, deep-dive, rem, illustrate) keep it. `tidy`, `title`, and `intake` receive the bundle but do not use it; `transcription` is not a module.

### Feature-to-feature imports (complete list)

Every import from one feature folder into another, outside tests. `modules/`, `settings-ui/`, and `main.ts` are left out because they import every feature barrel by design.

| From | To | Kind | What crosses |
|------|----|------|--------------|
| `video` | `audio` | Runtime + type | `AudioModule` (reuses the transcription pipeline); `TranscriptionResult`, `AudioClipper` |
| `transcription` | `audio` | Type only | `TranscriptionResult` (`transcription/types.ts:6`) |
| `views` | elaboration, enrichment, organize, deep-dive, title, rem, illustrate | Type only | Proposal types (`views/types.ts:1-7`) |

> **Note:** `video → audio` is the only runtime row, and the one feature → feature edge the `codebase-architecture` rule sanctions. Every other row is type-only and erased at compile time. The note scanners `transcription` needs (`findAudioEmbeds`, `findVideoUrls`, `findImageEmbeds`) live in `shared/`.

---

## Fire Synapse Pipeline

"Fire Synapse" runs the AI features over a folder (or a single note) in a fixed, deliberate order. The `pipeline/` module owns a `SynapseRunner` that executes each phase sequentially, isolating failures so one bad phase doesn't abort the run.

> This diagram expands subgraph **c (Fire Synapse)** of the master command-pipeline overview in [`README.md` → How it all fits together](README.md#how-it-all-fits-together), which is the canonical birds-eye view.

```mermaid
graph LR
    Elab["1 · Elaboration"] --> Summ["2 · Summarize"] --> Enrich["3 · Enrichment"] --> Rem["4 · REM"] --> Ill["5 · Illustrate"] --> Tidy["6 · Tidy"] --> Org["7 · Organize"]
    style Org fill:#e8f5e9,stroke:#333
```

- **Order matters.** Content-generating phases run first; **organize runs last** because it is the content-aware mover — it should only relocate a note after all its content exists.
- **Illustrate sits after REM and before Tidy** (#213) so the text and links it illustrates already exist. The module is opt-in (`illustrate.enabled`, default off), so a default install's run skips the phase.
- **Gating.** A phase runs only if its feature is `enabled` *and* the command registry lists it in the `fire-synapse` flow.
- **Decoupling.** The runner never imports the feature modules. `main.ts` builds a `PipelineModuleMap` (phase key → scan function) and injects it, so the runner stays independent of concrete features.
- **Two entry points.** `fire(target?)` scans a folder — with its subfolders, or top level only (#589, see Folder Scan Scope below); `fireOnFile(file)` scopes every phase to a single note (this is what the intake watcher calls).
- **Post-op hooks live here too** (`pipeline/post-op-hooks.ts`, #496). `buildPostOpHook(deps, source)` produces the follow-up each feature fires after it writes: enrich then check the title, the REM scan after a deep-dive accept (#581), and the illustrate leg; `buildAutoOrganizeHook` produces the optional organize step for deep-dive and summarize. `main.ts` builds them once and assigns them to the modules — the gating rules are in the Cross-Module Communication section below.

---

## Intake: Auto-Processing Inbox (Issue #111)

The `intake/` module turns a watched folder into a hands-off inbox. Drop a note — or a note containing an article/media URL — and Synapse processes it automatically.

> This diagram expands subgraph **d (Intake)** of the master command-pipeline overview in [`README.md` → How it all fits together](README.md#how-it-all-fits-together), which is the canonical birds-eye view.

```mermaid
graph TB
    Event["Vault create/modify in intake folder<br/>(or root-level create when adoptSharedCaptures is on, #455)"] --> Guard["Cheap guards:<br/>is .md? enabled? in folder or adoption candidate? not in-flight?"]
    Guard --> Debounce["Per-path debounce<br/>(wait for note to settle)"]
    Debounce --> Adopt{"Outside the intake folder?"}
    Adopt -->|"yes — bare media/article URL"| Move0["Move into intake folder, re-queue"]
    Adopt -->|no| Idem{"Already stamped, or<br/>held by another device?"}
    Idem -->|Yes| Skip["Skip (a held note is<br/>checked again later)"]
    Idem -->|No| Claim["Claim the note for this device,<br/>wait 15 s for sync, check again"]
    Claim --> Bare{"Body is essentially<br/>one bare URL?"}
    Bare -->|"no — general / mixed / text"| Fire["deps.fireOnFile(note)<br/>(full pipeline on one note)"]
    Bare -->|yes| Classify{"Classify URL"}
    Classify -->|article| Article["Fetch article content<br/>+ deps.fireOnFile(note)"]
    Classify -->|"video / audio"| Media["deps.transcribeUrlToNote (tier router, #184)<br/>+ deps.fireOnFile(note)"]
    Classify -->|unknown| Fire
    Article --> Stamp
    Media --> Stamp
    Fire --> Stamp["Stamp synapse-processed<br/>(before any move)"]
    Media -.->|"throws (no tier / failure)"| Retry["Note left un-stamped —<br/>a synced desktop vault retries"]
    Stamp --> Move["Organize moved it?<br/>else optional fallback move"]
    Move --> Log["If it left the inbox:<br/>write dated capture-log breadcrumb (#224)"]
```

- **Settle-then-process.** A per-path debounce waits until the note stops changing, so notes aren't reprocessed mid-edit.
- **Idempotency.** A `synapse-processed` frontmatter flag is stamped *before* any relocation, so the move's rename echo can't trigger reprocessing.
- **One device per note.** Devices syncing one vault all see a new note. Each writes a `synapse-processing-<device id>` property, waits 15 s for sync, and goes on only if its claim is the earliest. The stamp removes the claims; a failed run releases its own, so another device can try. A claim older than 30 minutes no longer counts.
- **Leaf of the graph.** Intake imports only `obsidian`, `shared`, and the `SynapseSettings` interface; the pipeline and URL transcription arrive via injected `IntakeDeps` (`fireOnFile`, `transcribeUrlToNote`).
- **Media branch.** `transcribeUrlToNote` (`transcription.appendUrlTranscript`, wired in `main.ts:74-78`) runs the URL tier router, appends the transcript block, then the full pipeline runs. It **rethrows on failure** so the note stays un-stamped and retriable — on mobile, a TikTok/Instagram URL has no tier, and a synced desktop vault's watcher finishes it. A **no-speech** result is different: it is final, so the note is stamped rather than re-downloaded on every catch-up (#524).
- **Startup catch-up scan (#462).** Events never fire for notes that synced in while Obsidian was closed or whose earlier run threw. So `onload` arms a one-shot scan 7 s after layout is ready (after the 3 s checkpoint and 5 s update checks): un-stamped notes inside the intake folder are queued oldest-first, at most 10 per session, staggered 2 s apart so a backlog never bursts AI calls. Paths already pending are left alone. A note that keeps failing toasts once per session; repeats only log.
- **Shared-capture adoption (#455, off by default).** Obsidian's mobile share receiver creates notes at the vault root. With `intake.adoptSharedCaptures` on, a newly created root-level note whose body is one bare media/article URL is moved into the intake folder and queued. Prose, multiple URLs, and unknown links are left where the user created them.

---

## Plugin Lifecycle

```mermaid
sequenceDiagram
    participant O as Obsidian
    participant M as main.ts
    participant R as modules/registry.ts
    participant Reg as CommandRegistrar
    participant Mod as Feature Modules
    participant CK as CheckpointManager
    participant CR as checkpoints/ (recovery)

    O->>M: onload()
    M->>M: loadSettings() (version-stamped migrateSettings replay → deepMergeSettings → stamp settingsVersion, #93; v1 excludeFolders→exclusions #307, v2 drop rem.semanticMatching, v3 whisperModel→transcriptionModel #521, v4 retired model ids → vendor replacements, v5–v8 request standard + per-vendor keys #619)
    M->>M: registerSynapseIcons() (brand S-Signal mark + feature glyphs, before any ribbon/setIcon use)
    M->>M: NotificationManager() (status bar on desktop only); migrateDataFolder() (.auto-notes -> .synapse)
    M->>M: addSettingTab()
    M->>CK: new CheckpointManager(app)
    M->>M: new NoteOperationQueue() (#483), new TranscriptCache(app) (#488), new CommandRegistrar(plugin) — one instance each
    M->>R: constructFeatureModules(ModuleDeps, wiring)<br/>(MODULE_FACTORIES order: elaboration, audio, video (desktop only), image, enrichment, summarize, tidy, organize, deepDive, title, rem, illustrate, intake — every module constructed, disabled ones included)
    R->>Mod: new <Module>(deps, …extras) — audio gets a video AudioExtractor as its AudioClipper (desktop only); deepDive gets organize.suggestDirectory; wiring.transcribeUrl → video.urlTranscriber + summarize.transcribeUrl; wiring.intake → IntakeDeps
    M->>M: createUrlTranscriptionRouter({ processTranscriptText, extract?, store: transcriptCache }) (#184/#488; extraction tier only when Video exists)
    M->>M: new SynapseRunner(PipelineModuleMap); new UpdateChecker(...) (#365)
    M->>CR: new CheckpointRecoveryModule({ checkpointManager, notifications, registrar, resumeHandlers, refreshView })
    M->>M: registerView(UnifiedProposalView) + registerView(SynapseActionsView)
    M->>M: registerPropertiesAutoFold(plugin, () => settings) (#381)
    M->>Mod: assign onViewRefreshNeeded / onOpenProposalView on the seven proposal modules
    M->>R: loadFeatureModules(modules, settings) — onload() per settings.<key>.enabled, registry order (registers commands via registrar)
    M->>Mod: assign post-op hooks (pipeline.buildPostOpHook / buildAutoOrganizeHook)
    M->>M: addRibbonIcon x3 (synapse; synapse-transcribe; synapse-actions — all platforms since #184)
    M->>Reg: registrar.register(review-proposals, transcribe-media, transcribe-note-media, fire)
    M->>CR: checkpoints.onload() — registers manage-checkpoints; arms the 3 s interrupted-operation check
    M->>M: updateCheckTimeout = updateChecker.maybeCheck() (delayed 5s, self-gated once/day, #365)
    M->>Reg: auditCommands(attempted) — warn on drift
    M->>M: runFirstRunOnboarding() (#89, fresh installs only)

    O->>M: onunload()
    M->>M: clearTimeout(updateCheckTimeout)
    M->>CR: checkpoints.onunload() (clears the startup timer)
    M->>R: unloadFeatureModules(modules) — onunload() in reverse registry order
    M->>M: notifications.dispose() (tear down ellipsis timers + hide notices)
```

---

## Desktop Gating Model

Synapse ships `isDesktopOnly: false` in `manifest.json`, so the **single bundle must load on Obsidian mobile** — which has no `os`, `path`, `fs`, or `child_process`. esbuild marks those Node builtins as `external`, so any *top-level* `require('fs')` would throw on mobile at module-load time, before any platform check could run. The plugin closes that hole structurally:

```mermaid
graph TB
    Caller["Audio / Video / Duration detector<br/>(needs ffmpeg / yt-dlp / fs)"]
    Caller --> Guard["assertDesktop()<br/>throws DesktopOnlyError off-desktop"]
    Guard --> Load["loadNodeModules()<br/>lazy require os/path/fs/execFile (inside the fn body)"]
    Load --> Env["shellEnv()<br/>allowlisted PATH/HOME/TMPDIR/proxy for subprocesses"]
    Env --> Tools["execFile yt-dlp / ffmpeg / ffprobe"]

    style Guard fill:#fde,stroke:#333
    style Load fill:#def,stroke:#333
```

- **One sanctioned site.** `shared/node-loader.ts` is the *only* place Node builtins are required, and it's the only file allowed to disable the `no-var-requires` lint rule. Every desktop-only path routes through it.
- **Explicit assertion, not truthiness.** Code paths call `assertDesktop()` (which throws a descriptive `DesktopOnlyError`) rather than relying on a `this.extractor` being defined.
- **Construction-time gating too.** The video registry entry declares `platform: () => Platform.isDesktop` (#504), so `VideoModule` and the `AudioExtractor` exist only on desktop and the slot is `null` elsewhere; the URL router gets its extraction tier only when `VideoModule` exists. The `synapse-transcribe` ribbon, both transcription commands, and the settings-tab video section render on every platform (binary-path rows are hidden on mobile, `video/settings-section.ts:180`).
- **Graceful degradation.** On mobile, YouTube URLs transcribe through the caption tier; any other URL raises a platform-aware `NoTranscriptionPathError`; duration detection returns undefined so the modal skips the time-range step and transcribes the full file. All non-Node features (elaboration, enrichment, summarize, tidy, organize, deep-dive, title, REM, audio API transcription, image OCR) run on both platforms.

---

## Path Exclusions (#307)

A single `settings.exclusions` list controls which folders each feature may touch, replacing the old per-module `excludeFolders` fields. The model and matcher live in `shared/exclusions.ts`.

```ts
interface ExclusionRule { pattern: string; features: 'all' | FeatureId[] }
// FeatureId is a closed 13-member union with an ALL_FEATURE_IDS exhaustiveness guard.
```

- **First-match-wins.** `findMatchingRule(path, featureId, settings)` walks `exclusions` in order and returns the first rule that applies to the feature *and* matches the path; `isPathExcluded(...)` is the boolean wrapper.
- **Glob forms.** `dir/**` (folder + all descendants), `dir/*` (direct children), a bare token (recursive prefix), or an exact `dir/file.md` path. Patterns are normalized and anchored; `.` is escaped so `.synapse/**` can't over-match.
- **Defaults.** Fresh installs get `[{ pattern: '.synapse/**', features: 'all' }, { pattern: 'templates/**', features: 'all' }]`.
- **One-time migration.** The `excludeFolders → exclusions` fold now runs as **migration v1** of the version-stamped settings framework (#93, below), still guarded so a user who deliberately cleared exclusions to `[]` keeps `[]`.
- **Tags stay per-module.** `excludeTags` remains per feature but routes through a shared `matchesExcludeTag` helper (handles inline + frontmatter tags, case-insensitively).

---

## Folder Scan Scope (#589)

Every folder scan can cover a folder **and its subfolders** (the default) or **that folder only**. The scope model is `ScanScope { folder?, recursive }` in `shared/scan-scope.ts`; `folder` undefined means the vault root.

```ts
type ScanTarget = string | ScanScope;   // a bare path still means "recursive", so old callers are unchanged
```

**Picking a scope** — the scan picker (`ScanFolderPickerModal`, opened by `openScanFolderPicker`):

| Input | Scans |
|-------|-------|
| Enter as soon as the picker opens | Whole vault (unchanged, #416) |
| Second row, `/ (vault root — top level only)` | Notes directly in the vault root |
| Enter on any folder | That folder and its subfolders |
| Shift+Enter or Shift+click on any folder | That folder only |

- **Only the work list narrows.** `getMarkdownFiles(app, target)` picks which notes a scan processes. Lookups that find *candidates* — REM link targets, elaboration's related notes, deep-dive's topic notes — still read the whole vault through `getIncludedMarkdownFiles`. A top-level-only REM scan can still link to a note in a subfolder.
- **Where scope applies.** Organize, summarize, illustrate, enrichment, REM, elaboration, and tidy scans, plus Fire Synapse (`SynapseRunner.fire`), all accept a `ScanTarget`. Tidy has no picker of its own; it gets scope through Fire Synapse.
- **Toasts name it.** `scanScopeLabel` adds a "(top level)" suffix — for example "vault root (top level)" — to progress toasts and checkpoint labels. A recursive whole-vault scan keeps its existing "vault" wording.

> **Caveat**: Shift+Enter relies on `SuggestModal.chooser.useSelectedItem`, an undocumented Obsidian internal. If a future Obsidian drops it, Shift+Enter does nothing; the top-level root row and Shift+click still work.

---

## Settings Migrations (#93)

Settings evolve through a version-stamped, append-only migration chain in `shared/settings-migrations.ts`, replacing the old scattered presence-guarded one-offs.

- **One stamp, ordered replay.** A persisted `settingsVersion` records the schema version of `data.json`. On load, `migrateSettings(raw, from)` clones the raw object once and applies every migration whose `to > from` in ascending order, *before* the deep-merge over `DEFAULT_SETTINGS`. `main.loadSettings()` then stamps `settingsVersion = CURRENT_SETTINGS_VERSION` and saves once on upgrade.
- **Pure & tested.** Each step is a pure `Record<string, unknown> → Record<string, unknown>` function; a drift-guard test asserts `CURRENT_SETTINGS_VERSION` equals the highest migration `to`.
- **Current chain (v8):**

  | Step | What it does |
  |------|--------------|
  | `v1` | Folds legacy `excludeFolders` into `exclusions` (#307) |
  | `v2` | Drops the inert `rem.semanticMatching` flag left by the always-on REM change (#380) |
  | `v3` | Renames the Whisper-only `audio.whisperModel` to the provider-agnostic `audio.transcriptionModel` (#521), carrying the user's value across and never overwriting an existing `transcriptionModel` |
  | `v4` | Repoints a saved model id the vendor has retired (`o3`, `o3-mini`, `o4-mini`, `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-3.5-flash`) to its replacement, across `ai.model`, `audio.transcriptionModel`, `image.visionModel`, and `video.frameExtraction.visionModel` |
  | `v5` | Drops `ai.temperature` and `ai.maxTokens` (#619); a saved temperature of 0 turns on `ai.cacheResponses`, which kept caching on |
  | `v6` | Replays the retired-model remap for ids retired since (`gpt-4o` / `gpt-4o-mini` → `gpt-6-luna`, `gemini-3.1-flash-lite` → `gemini-3.5-flash-lite`) |
  | `v7` | Moves the old per-provider transcription keys into `ai.providerKeys` — one key per vendor, so an existing main key wins |
  | `v8` | Maps effort `none` / `minimal` to Low and `xhigh` to High, for `ai.effort` and every override |

- **Layering.** Lives in `shared/`, imports only `shared/exclusions.ts`, never `../settings` — so the sanctioned `settings → settings-migrations → exclusions` edge stays acyclic.

---

## Synapse Actions Sidebar (#289)

A second sidebar (`SynapseActionsView`, `synapse-actions` view, opened by the `synapse-actions` ribbon icon) gives mobile users — where the command palette is hardest to reach — a touch-friendly button for every enabled command.

- **Registry-derived.** Buttons come from `listPaletteActions(registrar.getRegistered())`; no command behavior is re-declared. Vault and global buttons dispatch the already-registered command via Obsidian's `executeCommandById`.
- **Per-note buttons run on the first click (#352).** The sidebar holds focus, so there is no active editor and `executeCommandById` silently no-ops `editorCallback` commands. `views/command-runner.ts` therefore looks up the registered command and invokes its `editorCallback(view.editor, view)` directly, using the `MarkdownView` whose file is the active markdown note — no leaf re-activation, no focus change, so the panel is not torn down mid-click. A note command falls back to `executeCommandById` only when no `editorCallback` or no matching view exists.
- **Context-aware.** Every registry entry carries a `context` (`note` | `vault` | `global`). Per-note buttons disable when no note is active.

---

## Checkpoint/Resume System

Long-running operations (vault scans, batch transcriptions) can be interrupted by plugin reload or Obsidian restart. The checkpoint system preserves progress:

```mermaid
graph TB
    Start["Module starts operation"] --> Create["CheckpointManager.create()<br/>Record all work items"]
    Create --> Work["Process items one at a time"]
    Work --> Complete["completeItem(id)<br/>Move to completedItems"]
    Complete --> More{More items?}
    More -->|Yes| Work
    More -->|No| Finish["complete()<br/>Fire deferred tasks"]

    Work -->|"Interrupted!"| Persist["Checkpoint saved to<br/>.synapse/checkpoints/{id}.json"]
    Persist --> Reload["Plugin reloads"]
    Reload --> Detect["checkForIncompleteCheckpoints()<br/>Notify user"]
    Detect --> Resume["resume(id)<br/>Return remaining items"]
    Resume --> Work
```

- Checkpoints are stored as JSON in `.synapse/checkpoints/`
- Each module implements `resumeFromCheckpoint(checkpoint)` to continue work
- **Deep dive resumes from a saved queue** (#595). The run file keeps the remaining generation tasks (`DeepDiveRun.pending`), so a run cut off by a dropped connection continues under the same checkpoint. A checkpoint from before this change, or one whose root note is gone, is discarded with a notice. Image OCR still discards its checkpoint and asks the user to re-run.
- Users can also discard checkpoints (completed items are kept, remaining items abandoned)
- The unified sidebar shows a banner for any incomplete checkpoints
- **Recovery UX is its own module** (`checkpoints/`, #496): `CheckpointRecoveryModule` arms the 3 s startup "interrupted operations" prompt, registers `manage-checkpoints`, and backs the sidebar's Resume/Discard buttons. It reaches a feature module only through an injected `CheckpointResumeHandlers` map (on mobile the `video` entry reports "not available on mobile" instead).

---

## Transcription Architecture (Issue #20, #184)

The transcription system is a **UI layer + URL tier router + backend modules**:

```mermaid
graph TB
    subgraph UI["Transcription UI (src/transcription/)"]
        UM["UnifiedTranscriptionModal<br/>File picker + URL input"]
        NM["NoteMediaModal<br/>Scan note -> select media"]
        TRM["TimeRangeModal<br/>selection / full / cancelled (#464)"]
    end

    subgraph Router["URL tier router (src/transcription/url-transcription.ts, #184)"]
        R["UrlTranscriptionRouter<br/>tiers in array order"]
        C["1 · CaptionStrategy<br/>every platform"]
        L["2 · LocalExtractionStrategy<br/>desktop only"]
    end

    subgraph Backend["Backend Modules"]
        Audio["AudioModule<br/>transcribeFileToActiveNote()<br/>transcribeAndInsert()<br/>processTranscriptText()"]
        Video["VideoModule<br/>processUrl()<br/>transcribeAndInsert()"]
        Image["ImageModule<br/>extractFromFile()<br/>extractAndInsert()"]
    end

    subgraph Providers["Transcription/OCR Providers"]
        Caps["YouTube captions<br/>(HTTP, json3)"]
        Whisper["Whisper API"]
        Deepgram["Deepgram"]
        Gemini["Gemini audio"]
        YtDlp["yt-dlp + ffmpeg"]
        Vision["Vision Models<br/>(image feature model or image.visionModel)"]
    end

    Ribbon["Ribbon icon (synapse-transcribe)"] --> UM
    Cmd1["transcribe-media command"] --> UM
    Cmd2["transcribe-note-media command"] --> NM
    UM -->|desktop, duration >= 10s| TRM

    UM -->|onTranscribeFile| Audio
    UM -->|onTranscribeUrl → insertUrlTranscript| R
    NM -->|onTranscribeAudio| Audio
    NM -->|onTranscribeVideo → urlTranscriber| R
    NM -->|onExtractImages| Image
    Summ["Summarize transcribeUrl (injected)"] --> R
    Intake["Intake transcribeUrlToNote (injected)"] --> R

    R --> C
    R --> L
    C --> Caps
    C -->|post-process| Audio
    L -->|processUrl delegate| Video

    Audio --> Whisper
    Audio --> Deepgram
    Audio --> Gemini
    Video --> YtDlp
    Video -->|delegates| Audio
    Image --> Vision
```

The two modals replaced four modal files across audio/ and video/; `NoteMediaModal` also handles image OCR. All callbacks and the router are wired in `main.ts`.

### URL Tier Router (#184)

Every URL transcription path — the unified modal, "Transcribe media" in a note, summarize, and intake — goes through one `UrlTranscriptionRouter`. Its unit of exchange is a **transcript**, not extracted audio, which is why the caption tier fits.

| Tier | Runs when | What it does | On miss |
|------|-----------|--------------|---------|
| 1 · `captions` | No time range set, `video.captionsFirst` on (default), URL is YouTube | Fetches the caption track over HTTP (Innertube ANDROID client first, watch page fallback), cleans json3, formats speaker turns / linked chapter headings / pause paragraphs deterministically (#469), then post-processes plain ASR through `AudioModule.processTranscriptText` | Returns `null` → next tier |
| 2 · `local-extraction` | Desktop and `isSupportedUrl(url)` | Delegates to `VideoModule.processUrl` (yt-dlp download → ffmpeg → Whisper/Deepgram/Gemini) | Real failures throw, so the `DependencyMissingError` onboarding notice (#382) still fires |
| 3 · `server-extraction` | *Planned* — `video.serverEndpoint` set | POSTs the URL to a user-operated, self-hosted extraction service and hands the audio to `AudioModule.transcribe` ([ADR 001](docs/adr/001-self-hosted-extractor-tier.md), #181) | Not shipped |

- **Contract.** `canHandle` is a cheap gate (no network). `transcribe` returns `null` to fall through and throws only on real failures. When every tier declines, the router throws a platform-aware `NoTranscriptionPathError`.
- **A time range forces extraction.** Captions cannot be clipped, so a set `timeRange` makes the caption tier decline and desktop clipping is unchanged.
- **Mobile.** Only the caption tier exists, so YouTube works and TikTok/Instagram raise `NoTranscriptionPathError` until the self-hosted extractor (#181) ships.
- **Caption fetch is hardened (#501).** Track URLs must be `https:` on `youtube.com`/`googlevideo.com` (or a subdomain) with no embedded credentials — anything else drops the track. Player JSON is capped at 8 MiB and the json3 track body at 16 MiB before parsing. Chapter titles and cue text are escaped at the render boundary so a crafted caption cannot inject a wikilink, embed, image beacon, or HTML tag into the note.
- **Guard rails.** Strongly structured caption output skips AI post-processing entirely; long plain transcripts are post-processed in sections (below) rather than skipped.

### Transcript Cache (#488)

Every routed transcription is written to `.synapse/transcript-cache.json` and read back before any tier runs, so a URL is transcribed once — whether the first request came from the modal, "Transcribe current note", summarize, or intake.

- **Key.** Canonical media URL (`youtu.be`, shorts, and `m.youtube.com` collapse onto one watch URL; TikTok/Instagram share params stripped) plus `#t=start-end` for clipped requests.
- **Bounded.** LRU-capped at 200 entries / 4M characters; never throws (a corrupt file is an empty store, a failed write only warns). "Clear transcript cache" lives in the Video settings section on every platform.
- **Fresh on demand.** The "Fetch a fresh transcript" toggle in the Transcribe media dialog sets `forceRefresh`, which bypasses the store, overwrites the entry, and — since #527 — also bypasses the AI response cache for the transcript's post-processing.
- **Media URLs are transcribe-only.** Summarize never page-fetches a router-supported media URL; when every tier fails, the router's actionable message is shown and no summary callout is inserted.

### Sectioned Post-Processing (#467)

A transcript that fits one call's budget (a fixed 2,048 tokens, `CALL_TOKEN_BUDGET` in `audio/post-processor.ts`) runs in one call. A longer one is split by `audio/transcript-segmenter.ts` and cleaned section by section:

- **Budget.** A section body is 60% of that budget at 4 chars/token, leaving headroom for a rewrite that grows.
- **Boundaries.** Paragraph first, then line, sentence, word; a hard cut only for a whitespace-free run. A line is never split unless it alone exceeds the budget, so speaker lines, timestamps, and headings stay intact.
- **Overlap.** Each section carries the word-aligned tail (10% of the budget) of the previous raw section as a "Preceding context" block the model is told not to repeat; a verbatim repeat is trimmed on rejoin.
- **Fallback.** A section whose call throws, comes back empty, or hits the token cap keeps its raw slice; the rest still run, and one notice reports "kept k of n sections raw". Key points, when enabled, are one extra pass over the rejoined text.

### No Speech (#524)

"No speech" is a typed outcome, not an empty string that flows into a prompt. `NoSpeechDetectedError` (`shared/no-speech.ts`) is thrown at the transcriber seam for a blank or annotation-only (`[Music]`, `♪`) result from any provider; Whisper `whisper-1` additionally treats a transcript whose every segment has `no_speech_prob ≥ 0.8` as hallucinated over silence, and Gemini is asked for an explicit `[NO_SPEECH]` sentinel. Write sites (audio single/batch/combined, video batch, URL insert, intake append, summarize) notify "No speech detected in <subject> — nothing to transcribe" and write nothing; the transcript store never receives it; post-processing makes zero AI calls for text with fewer than 10 letters/digits.

### Time-Range Clipping (#464)

On desktop, when a user selects an audio file or enters a URL, the modal detects duration via ffprobe (local) or yt-dlp (URLs). If the duration is at least 10 seconds — or unknown — a `TimeRangeModal` asks what to transcribe. Clipping uses ffmpeg on the extracted audio; on mobile the modal skips this step and transcribes the full file.

```
File/URL selected --> detectDuration() --> duration known and < 10s?
  |-- Yes --> Full file transcription (no prompt)
  |-- No  --> TimeRangeModal.openAndChoose()
              |-- known duration   --> TimeRangeSlider (dual handles, live timestamps)
              |-- unknown duration --> manual start/end inputs (HH:MM:SS or MM:SS)
              "Transcribe selection" --> { kind: 'selection', range }  (untouched full range --> 'full')
              "Full file"           --> { kind: 'full' }
              Escape / click-away   --> { kind: 'cancelled' } --> nothing happens
```

The choice is a first-class modal because it blocks the operation: dismissing it **cancels** rather than silently transcribing the whole file (the old toast did the latter).

### Supported Platforms

URL detection (`shared/url-detector.ts`) recognizes:
- **YouTube**: `youtube.com/watch`, `youtu.be`, `youtube.com/shorts`, `music.youtube.com`
- **TikTok**: `tiktok.com/@user/video/id`, `tiktok.com/t/...`, `vm.tiktok.com`, `vt.tiktok.com`
- **Instagram**: `instagram.com/reel/{id}`, `instagram.com/p/{id}` (Reels)

---

## Cross-Module Communication

All inter-module communication flows through nullable callback assignments made in `main.ts`. No event bus, no pub-sub. The hook functions themselves are built by `pipeline/post-op-hooks.ts` (`buildPostOpHook`, `buildAutoOrganizeHook`, #496) from an injected `PostOpHookDeps` (`enrichment.enrich`, `title.checkTitle`, `organize.organizeNote`, `illustrate.illustrateNote`, and `remNote`, which runs `rem.remScanNote` as a post-op scan, #581/#585); the URL-transcription and intake callbacks are attached by `modules/registry.ts` at construction (#504). Elaboration's hook fires after the whole body has been rewritten, so its `SourceContext.producedRegion` is `{ kind: 'whole-note' }` (#552).

> This diagram is the wiring-level detail behind the per-note cascade — subgraph **a** of the master command-pipeline overview in [`README.md` → How it all fits together](README.md#how-it-all-fits-together), which is the canonical birds-eye view. The setting names and defaults on the edges below match that diagram.

```mermaid
graph LR
    subgraph Triggers["Enrichment + Title Triggers"]
        Elab["Elaboration<br/>onProposalAccepted"]
        Audio["Audio<br/>onTranscriptionComplete"]
        Video["Video<br/>onTranscriptionComplete"]
        Img["Image<br/>onExtractionComplete"]
        Summ["Summarize<br/>onSummaryComplete"]
        DDa["Deep Dive<br/>onNoteAccepted"]
    end

    Enrich["Enrichment.enrich()<br/>gated by enrichment.autoEnrich (default ON)"]
    TitleChk["Title.checkTitle()<br/>gated by title.checkAfterOperations (default ON)"]
    RemScan["REM.remScanNote()<br/>(in the note's queue slot)"]

    Elab -->|"'elaboration'"| Enrich
    Audio -->|"'transcription'"| Enrich
    Video -->|"'transcription'"| Enrich
    Img -->|"'transcription'"| Enrich
    Summ -->|"'summarization'"| Enrich
    DDa -->|"'deep-dive' · deepDive.autoEnrichOnAccept (default ON)"| Enrich

    Elab --> TitleChk
    Audio --> TitleChk
    Video --> TitleChk
    Img --> TitleChk
    Summ --> TitleChk
    DDa --> TitleChk
    DDa -->|"deepDive.autoRemOnAccept (default ON) · rem.enabled"| RemScan

    DD2["Deep Dive<br/>onOrganizeRequested"] -->|"deepDive.autoOrganizeOnAccept (default OFF)"| Org["Organize.organizeNote()"]
    Summ2["Summarize<br/>onOrganizeRequested"] -->|"summarize.autoOrganizeOnSummarize (default OFF)"| Org

    ElabR["Elaboration"] & EnrichR["Enrichment"] & OrgR["Organize"] & DDR["Deep Dive"] & TitleR["Title"] & RemR["REM"] & IllR["Illustrate"] -->|onViewRefreshNeeded| Refresh["views.refreshUnifiedView()"]
```

> **Deep Dive caveat.** When global enrichment is on (`enrichment.autoEnrich` ON) but `deepDive.autoEnrichOnAccept` is OFF, accepting a deep-dive note wires *neither* the enrich nor the title callback — so the title check is effectively gated behind `deepDive.autoEnrichOnAccept` too. The standalone title-only fallback (each trigger → `Title.checkTitle()` with no enrich) is wired only when `enrichment.autoEnrich` is OFF.

> **Deep-dive REM leg (#581).** Accepting a deep-dive note also REM-scans it when `rem.enabled` and `deepDive.autoRemOnAccept` (default ON) are both on at wiring time — independent of `autoEnrichOnAccept`. Deep-dive generation writes no wikilinks, so this scan is what links the new note to notes that already exist. It runs as a post-op scan (`{ postOp: true }`, #585), so it raises no info notices, result toast, auto-accept notices, or "Review" button of its own.

> **Illustrate leg (#213).** The same `buildPostOpHook` chains `illustrate.illustrateNote(filePath, ctx)` after the enrich/title step when `illustrate.enabled` is on at wiring time and the source's `illustrate.runAfter.<key>` toggle (`elaboration`, `transcription` for audio/video/image, `summarize`, `enrichment`, `deepDive` — all default OFF) is on, read live at fire time. `ctx` is the `SourceContext` the action produced (its URLs, images, and the callout region it wrote), so the visual is sourced from that material first and placed inside that region.

---

## Per-Note Operation Queue (#483)

Every feature that reads a note, calls the AI, and writes the result back goes through one shared `NoteOperationQueue` (`shared/note-operation-queue.ts`). Before it existed, "Transcribe current note" followed by "Elaborate current note" let elaboration read the note before the transcript landed — producing a hallucinated expansion, a duplicate callout, and a stale title check.

- **Path-keyed FIFO.** Operations on the same note run in submission order; different notes run independently. A failing operation releases its slot and cannot poison the chain.
- **Acquire once.** Public entry points (`transcribeAndInsert`, `scanNote`, `enrich`, `acceptProposal`, …) take the slot and delegate to a queue-free private core. Nesting would self-deadlock, so writes to *other* notes made while holding a key (title backlink remediation, merge targets, deep-dive syllabus, organize summaries) stay unqueued.
- **Post-op chains line up behind.** The automatic enrichment and title checks fired from inside a slot are never awaited, so they simply enqueue behind the primary write and read what it produced.
- **Single-note REM takes the slot itself** (#585). `rem.remScanNote` runs inside `noteQueue.run(path, …)`, so the post-op scan after a deep-dive accept lines up behind the accept that created the note (#581). Folder REM scans and REM accept/undo stay unqueued.
- **Visible only when it matters.** User-invoked work passes `onWait`, which updates its operation toast to "Waiting for another Synapse operation on <note>"; automatic follow-ups wait silently.
- **Unqueued by design.** REM accept/undo and intake stamp/move/breadcrumb write inside atomic `vault.process` callbacks that re-derive from fresh content. REM accept re-checks every scan-time link position against the note as it is now, re-finds moved text, and drops what it cannot find (#575).

---

## Proposal System Architecture

Seven modules generate proposals that appear in the unified sidebar (`PROPOSAL_KINDS`, `views/types.ts`). Each has a different review workflow:

| Module | Proposal Type | Review UX | Accept Behavior |
|--------|--------------|-----------|-----------------|
| Elaboration | Full-body rewrite of the note (image-aware) | Editable textarea ("Proposed rewrite") | **Replaces the note body in place** (#552); frontmatter kept byte-for-byte; if the note changed since generation, a confirm modal ("Replace" / dismiss = cancel) gates the write |
| Enrichment | Tags, links, refs, frontmatter | Per-item checkboxes | Cherry-pick items, apply with markers |
| Organize | New directory suggestion | Directory path + AI reasoning | Create directory, move file |
| Deep Dive | Generated child note | Read-only content preview | Create note at proposed path; links to missing notes become plain text, then an auto-REM scan adds links to existing notes (#581) |
| Title | Rename suggestion (distinct state on collision) | Current vs proposed title + reasoning | Rename file; on filename collision resolve via `iterate`/`merge` (#408); inbound links rewritten with display text preserved (#485) |
| REM | `[[wikilink]]` insertions | Per-match checkboxes | **Rewrites note body** (snapshot kept for undo); each link is re-located against the live note or skipped with a "Skipped N link(s)" notice; if none apply, the note is untouched and the proposal stays pending (#575) |
| Illustrate | Photo / diagram / chart items, each with a placement preview | Per-item checkboxes; remote thumbnail + license + attribution shown before accept (nothing downloaded yet) | Downloads accepted photos into the attachment folder and inserts the embed + `synapse-illustrate` caption callout (or a Mermaid fence) at the re-resolved anchor, in one `vault.process` (#213); a photo whose remote URL is already in the note is skipped (#583) |

### Proposal States

```
Generated --> Pending --+--> Accepted
                        +--> Rejected
                        +--> Partially Accepted (enrichment, REM)
```

### Auto-Accept (Issue #228)

Each proposal kind has an `autoAccept.{kind}` setting (all default `false`). When on, a freshly generated proposal is accepted in full as generated, skipping the sidebar. **Elaboration and REM are the cautionary cases**: elaboration's accept replaces the whole note body (#552) and REM's rewrites note prose (inserting wikilinks), whereas the others only add a separate section — so enabling either auto-accept is a more consequential choice. Batch elaboration auto-accept skips a note edited since its proposal was generated and leaves the proposal pending; single-note auto-accept asks first.

Tidy, Summarize, and Image do NOT use proposals — they apply changes immediately (tidy has undo via snapshots; image OCR inserts callouts inline).

### Idempotency & the Review gate

- **Dedup by content key (#395).** Stores record each proposal's `contentKey` (hashed from inputs: note path + content hash + detection/AI settings). Re-scanning an unchanged note skips re-proposing the same item, so "scan twice" no longer duplicates proposals; the per-note `maxProposalsPerNote` cap is now enforced. Editing the note changes the hash and allows a fresh proposal.
- **No marker in the note (#552).** Elaboration writes nothing to say "already elaborated" — no callout, no HTML comment, no frontmatter field. The content key alone decides; a rewritten body has a new key, so the note can be elaborated again.
- **Centralized Review toast (#366).** A completion toast shows its "Review" button only when something was generated, auto-accept is off for that kind, and the run is not an automatic post-op side effect — decided in one shared `reviewAction()` gate so all seven flows behave consistently.

### In Progress Section (#577)

**The review pane shows work that is still running, not just finished proposals.** An **In progress** section sits at the top of the unified sidebar, above the checkpoint banner, and is hidden when nothing runs.

| Row part | What it shows |
|----------|---------------|
| Kind chip | Which feature is running — same labels and colors as proposal cards |
| Label + target | The operation's toast text, plus the note path or folder ("Whole vault" for a whole-vault scan; none for a resume) |
| Progress | `current/total` with a filling bar when the total is known, otherwise an indeterminate track |
| Cancel | Only on toast-backed rows; calls `NotificationManager.cancelOperation(id)`, the same path as the toast's Cancel |

How it is wired:

- **One registry.** `InProgressRegistry` (`shared/in-progress-registry.ts`) is owned by `NotificationManager.inProgress`. It holds entries in start order and notifies subscribers on every change.
- **Opt-in per call.** An operation joins by passing `{ kind, target }` to `startOperation(label, id, meta)` (cancellable row; finish, error, or cancel removes it). Work with no toast — title suggestions and checks, single-note REM, post-op illustrate — calls `trackInProgress(label, meta)` and ends the row in a `finally`. Operations that pass no meta, such as undoing an organize run, never appear.
- **The pane follows the registry.** `refreshUnifiedView` takes one registry snapshot alongside proposals and checkpoints, so opening the pane mid-run shows what is running. `watchInProgress` (registered in `main.ts`) handles changes between refreshes: a progress tick re-renders only the rows, and a start or finish runs one full refresh, so a finished row gives way to its new proposals in the same render.
- **Kinds stay in sync.** `InProgressKind` repeats the seven `ProposalKind` values because `shared` cannot import `views`; a two-way compile-time guard in `views/types.ts` keeps them equal.

### Deep Dive: Cascade Rejection

Rejecting a parent automatically rejects all descendants:

```
Root Note
  +-- Topic A (rejected)
  |   +-- Subtopic A1 (auto-rejected)
  |   +-- Subtopic A2 (auto-rejected)
  +-- Topic B (pending)
      +-- Subtopic B1 (pending)
```

---

## Deep Dive: Recursive Generation

```mermaid
graph TB
    Start["User triggers deep dive"] --> Depth["DepthSelectorModal<br/>Choose max depth (1-5)"]
    Depth --> Phase1["Phase 1: Extract Topics<br/>TopicAnalyzer.extractTopics()"]
    Phase1 --> Filter["Filter: skip existing vault notes"]
    Filter --> Phase2["Phase 2: User Confirmation<br/>'Found N new topics. Generate?'"]
    Phase2 --> BFS["Phase 3: BFS Generation Loop"]

    BFS --> Gen["NoteGenerator.generateContent()"]
    Gen --> Extract["TopicAnalyzer.extractTopics()<br/>(if depth+1 < maxDepth)"]
    Extract --> Score["scoreQuality()<br/>(local heuristic, no AI)"]
    Score --> Decision{Score >= threshold<br/>AND depth < max?}
    Decision -->|Yes| Queue["Queue children"]
    Queue --> BFS
    Decision -->|No| Stop["Stop branch"]

    BFS --> Phase4["Phase 4: Present in Sidebar"]
```

### Quality Scoring (Local, No AI)

```
Score = topicCount x 0.3    min(1.0, childTopics / 3)
      + wordCount  x 0.2    min(1.0, words / 200)
      + generic    x 0.2    penalty for "Introduction", "Overview", etc.
      + overlap    x 0.2    penalty for child topics matching ancestors
      + depthDecay x 0.1    linear decay toward max depth

Below qualityThreshold (default 0.4) -> stop recursion for this branch
```

### Renamed notes stay tracked (#632)

**A deep dive follows its notes when you rename or move them.** A vault `rename` listener updates every stored record that points at the old path: an accepted note's path, each source note path, the run's root note, and its syllabus. A whole folder move is matched by prefix. A still-pending proposal's path moves only with its folder. Renames that touch no deep-dive record are skipped through a path index, and each matched record is re-read before it is saved, so a stale copy never overwrites the move.

### Capped runs continue (#625)

A run that stops at `maxNotesPerRun` ends with `endReason: cap` and keeps its queue. **Continue** — on the finish toast, the sidebar's "Capped deep dives" banner, or `api.deepDive.continue` — generates the rest under a fresh cap in the same run.

---

## Enrichment Architecture

```mermaid
graph TB
    Note["Note Content"] --> MC["MetadataClassifier.classify()<br/>AI -> vocabulary-validated tags"]
    Note --> TE["TopicExtractor.extractTopics()<br/>AI -> 5-15 key concepts"]
    Note --> LR["LinkResolver.findInternalLinks()<br/>Graph hops + shared tags + proximity"]
    Note --> PB1["PromptBuilder.suggestExternalLinks()<br/>AI -> relevant URLs"]
    Note --> PB2["PromptBuilder.suggestFrontmatter()<br/>System 1 over existing values, AI for the rest -> validated metadata keys"]

    TE --> Matched["Matched topics<br/>-> [[internal link]] candidates"]
    TE --> Unmatched["Unmatched topics<br/>-> accumulated for cross-note resolution"]

    LR --> Merge["LinkResolver.mergeTopicCandidates()<br/>Topic relevance dominates"]
    Matched --> Merge

    MC & Merge & PB1 & PB2 --> Proposal["EnrichmentProposal<br/>-> Unified Sidebar -> User Review"]
```

### Vault-Wide Scan (4-Phase)

| Phase | Action | Cost |
|-------|--------|------|
| 1. Scan | Collect eligible files, warm caches | Cheap |
| 2. Confirm | User approval before AI calls | Free (gates cost) |
| 3. Generate | Per-file enrichment, accumulate topics | Expensive (AI calls) |
| 4. Resolve | Topics with 2+ references -> new-note suggestions | Cheap |

---

## Summarize: Content-Aware Templates

The summarize module detects content type and applies specialized templates. Supports recipe pages (via JSON-LD schema data) and receipt images (via OCR keyword scoring):

```
Note with URL --> content-fetcher.ts
  |-- Fetch HTML
  |-- Extract JSON-LD structured data (Recipe, Article, etc.)
  |-- Extract plain text
  |
  v
summarizer.ts
  |-- Detect content type from JSON-LD or heuristics
  |-- Select template (recipe: ingredients + steps; default: bullets/paragraph/key-points)
  |-- AI summarization with template-specific prompt
  |-- Output: structured summary with amalgamated ingredients, step images, etc.
```

- **Prose follows the voice setting** (#540). Every summarize system prompt — built-in styles and a user's custom prompt alike — ends with the shared `voiceInstruction()`, so a first-person source does not produce a first-person summary. Quoted and transcribed passages keep their original wording.
- **Downloaded media gets embedded, once** (#561). When transcribing a media URL downloads a video into the vault, summarize places `![[video]]` above the summary (one embed per downloaded source in a combined summary). It honors `video.embedInNote` and skips a file the note already embeds — the same `buildMediaEmbedLines()` the transcription paths use.

---

## Agent Control Surface (epic #629)

**An agent drives Synapse through the same module code a user does, never through a port.** Epic #629 added a public API object inside the plugin (`src/api/`) and an MCP server outside it (`mcp/`). Both ship in 1.7.0. From that release on, the API is stable: `API_VERSION` goes up only for a change that would break an existing caller.

> **Note**: `API_VERSION` (`src/api/types.ts`) starts counting breaking changes only from the first release that ships the API.

### How a call travels

```mermaid
sequenceDiagram
    participant Agent as MCP client / agent
    participant Shim as synapse-mcp (mcp/)
    participant CLI as Obsidian CLI (eval)
    participant Api as api/ (in the plugin)
    participant Mod as Feature module
    Agent->>Shim: tool call, e.g. deepDive_run
    Shim->>CLI: one fixed expression, arguments as a JSON string
    CLI->>Api: api.deepDive.run(notePath, options)
    Api->>Api: check arguments against the verb's JSON Schema
    Api->>Mod: public entry point (takes the note's queue slot)
    Api-->>Shim: { ok, jobId } at once
    loop until the job ends
        Shim->>Api: jobs.wait(jobId)
        Api-->>Shim: status + progress line
        Shim-->>Agent: progress notification
    end
    Shim-->>Agent: job result (structured content)
```

### What an agent can call

| Group | Verbs | Behavior |
|-------|-------|----------|
| **Describe** | `capabilities()`, `status()` | Verb list with JSON Schemas for params and result; resolved provider/model per feature and where each key comes from, never the key |
| **Generate (jobs)** | `elaborate`, `scanFolder`, `deepDive.run`, `deepDive.continue`, `deepDive.regenerate` | Return `{ ok, jobId }` at once; the work runs as a job |
| **Follow jobs** | `jobs.get`, `jobs.wait`, `jobs.cancel`, `jobs.commit`, `jobs.list` | Progress, cancel (the toast's Cancel path), and answering external-billing requests |
| **Read history** | `events.since` | Pages the activity log after a cursor |
| **Review** | `proposals.list`, `proposals.accept`, `proposals.reject` | Accept takes every answer a modal would ask for (`force`, `items`, `resolution`, `content`) |

### Rules every verb follows

- **Never throws.** Every verb resolves to a structured result; a thrown error becomes `{ ok: false, error }`.
- **Checked before it runs.** A bad argument (an unknown option, `depth: 7`, `maxNotes` past 100) returns `ok: false` and calls nothing.
- **Off means off.** A verb whose feature is disabled in settings refuses, as the palette command would not register.
- **Same safety as a click.** Verbs call the modules' public entry points, so the note queue, exclusion rules, link stripping and toasts all apply. Since the 2026-11-20 audit, an agent-run elaboration or deep dive on an excluded note fails its job.
- **Redacted output.** Messages, errors, partial-accept reasons and job-operation lines pass through `redactSecrets`.

### Jobs

- **Tagged operations** — the job id rides into the module, which names its scan and generate operations `<op id>@job:<job id>` (`shared/job-operations.ts`). The job reads progress, failure and cancellation from them.
- **Status order** — cancelled beats failed beats completed.
- **Kept in memory** — finished jobs stay for 1 hour, the last 50; they end with the plugin.
- **On unload** — pending external requests fail with "Synapse was unloaded" and their timers are cleared (2026-11-20).

### Who writes the text: billing

- **`plugin-key` (default)** — Synapse calls the provider with its own key, as for any command.
- **`external`** — the job pauses at each model call with status `awaiting-output` and the final, fenced messages. The agent answers with `jobs.commit`; the text then takes the same post-processing and queue-held write as a provider reply. The MCP shim answers through MCP sampling when the client supports it.
- **Limits** — an unanswered request fails after 30 minutes; `maxCalls` caps model calls per job; every job reports `usage` (calls and tokens).
- **Where it applies** — only `elaborate` and the `deepDive` verbs. The default comes from each feature's **Agents generate the text** setting (`agentBilling`).

### Activity log

Every operation end and shown toast is appended, redacted, to `.synapse/activity.jsonl` (#627). It rotates to `activity.1.jsonl` at 512 KB and keeps one older file, so an agent can read what happened while it was away.

### Accept results

Every module's `acceptProposal` now returns one `AcceptResult` (`shared/accept-result.ts`, #633): status `applied`, `partial`, `skipped`, `conflict` or `failed`, the vault paths written, and a reason. A write error still throws. An accept whose note is gone is refused.

### The MCP shim

| Piece | What it does |
|-------|--------------|
| **Tools** | One per available verb (`deepDive.run` → `deepDive_run`), rebuilt from `capabilities()` on every `tools/list`, so tools match the vault's plugin version |
| **Long tools** | Follow the job in 5 s slices up to 10 minutes, with progress and a heartbeat; cancelling the call cancels the job |
| **Hints** | Read-only, destructive (can rewrite or move notes, or delete proposals) and open-world (can send note text to a provider) |
| **Resources** | `synapse://status`, `synapse://proposals`, `synapse://jobs`, `synapse://deep-dives/continuable` |
| **Setup** | `mcp/README.md`; the decision record is [ADR 002](docs/adr/002-mcp-shim-over-obsidian-cli.md) |

---

## Storage Layer

All module data is stored as individual JSON files under `.synapse/`:

```
.synapse/
+-- proposals/                    # Elaboration
|   +-- {id}.json                 #   Proposal with detection reasons + AI content
+-- enrichments/                  # Enrichment
|   +-- {id}.json                 #   Tags, links, refs, frontmatter suggestions
+-- tidy-snapshots/               # Tidy
|   +-- {path-as-filename}.json   #   Original content for undo (one per file)
+-- organize/
|   +-- proposals/{id}.json       # New-directory proposals
|   +-- snapshots/{id}.json       # Move snapshots for undo
|   +-- summaries/{name}.md       # Mermaid move diagrams
+-- deep-dive/
|   +-- {id}.json                 # Individual note proposals
|   +-- runs/{id}.json            # Run metadata (stats, depth breakdown, endReason; queue kept on a capped run, #625; syllabusPath pinned after a rename, #632)
+-- title-proposals/              # Title
|   +-- {id}.json                 # Title rename proposals
+-- rem/                          # REM
|   +-- {id}.json                 # Wikilink proposals (+ pre-apply body snapshot for undo)
+-- illustrate/                   # Illustrate (#213)
|   +-- {id}.json                 # Per-note item proposals (photo candidates with license + attribution, Mermaid source)
+-- checkpoints/                  # Checkpoint/resume
|   +-- {id}.json                 # Operation state (completed + remaining items)
+-- activity.jsonl                # Activity log (#627): redacted JSON lines; rotates to activity.1.jsonl at 512 KB; read by api.events.since
+-- transcript-cache.json         # Media-URL transcript store (#488): { version: 1, entries } keyed by canonical URL (+ time range); LRU 200 entries / 4M chars
+-- temp/                         # Temporary video/audio (auto-cleaned)
```

Design principles:
- One file per proposal/snapshot (no corruption cascade)
- Human-inspectable JSON (debuggable)
- Survives plugin reloads and Obsidian restarts
- `.synapse/` excluded from all module scans by default
- Legacy `.auto-notes/` folder auto-migrated on first load

---

## AI Integration Pattern

```mermaid
graph TB
    AIC["AIClient<br/>(shared/ai-client.ts)"]
    Cfg["resolveAIConfig(settings, feature)<br/>(shared/ai-config.ts)"] -->|"provider · model · effort · key"| AIC

    AIC -->|"'openai'"| OAI["POST api.openai.com/v1/chat/completions<br/>Auth: Bearer {ai.apiKey}<br/>Chat Completions · system as role developer<br/>effort → reasoning_effort · no output cap"]
    AIC -->|"'anthropic'"| ANT["POST api.anthropic.com/v1/messages<br/>Auth: x-api-key<br/>fable/opus/sonnet/haiku → full IDs<br/>max_tokens 16,384 (21,333 at High/Max) · effort → output_config.effort"]
    AIC -->|"'gemini'"| GEM["POST generativelanguage.googleapis.com/v1beta/models/{model, URL-encoded}:generateContent<br/>Auth: x-goog-api-key · system -> system_instruction · effort → thinkingLevel"]
    AIC -->|"'ollama'"| OLL["POST {ollamaEndpoint}/api/chat<br/>HTTPS required (HTTP localhost only)"]

    AIC --> Safe["safeRequest()<br/>Obsidian requestUrl · 2 min timeout, 10 min for reasoning models · dropped-connection retry (#595)<br/>Error extraction · Secret redaction (shared/redact.ts)"]
```

**A dropped connection is retried, an HTTP error is not** (#595). `safeRequest` (`shared/safe-request.ts`) retries a transport failure up to twice (after 1 s, then 3 s), waiting first for Obsidian to return to the foreground — the case is iOS suspending the app mid-request. A timeout is retried only if the app was backgrounded during the attempt.

### System 1 Decision Lane (#558)

Classification seats are discrete decisions over sets Synapse already holds, not text generation. Those seats now ask TypeSafe's Jev model first and keep the generative path as the fallback:

```mermaid
graph LR
    Seat["Seat<br/>tags · frontmatter · folder · REM titles"] --> Q["Typed questions<br/>choice / score over existing options"]
    Q --> DC["DecisionClient<br/>(shared/decision-client.ts)"]
    DC -->|"chunked under 64k/32k tokens · Bearer ai.systemOne.apiKey"| Jev["POST api.typesafe.ai/v1/systemone"]
    Jev -->|"answer + per-option probabilities"| R{"tags / REM: ≥ feature floor?<br/>placement: runoff majority?"}
    R -->|yes| S1["System 1 answer<br/>finish notice: decided by the System 1 lane"]
    R -->|"no · new-* · lane off · lane error (not REM)"| S2["System 2 fallback<br/>AIClient prompt; placement: no new folder unless Jev asked"]
```

- **Separate lane, not a provider.** Jev answers `{ state, questions }` with typed answers and cannot serve `complete()`/`chat()`, so it has its own settings block (`ai.systemOne`) and credential (`typesafe`) rather than a slot in the provider dropdown. REST via `requestUrl` through the shared `safeRequest`; no npm dependency.
- **One knob per feature, one meaning each.** REM gates on `rem.confidenceThreshold`; the tag vocabulary and frontmatter seats, which have no feature knob, use `ai.systemOne.confidenceFloor` (0.6). Organize's `organizeConfidenceThreshold` means "confidence required before a NEW folder" in both lanes and is never the floor for picking an existing folder. The fallback runs exactly once per decision.
- **Placement is a runoff with a fixed majority rule (#558, #565).** Hidden and organize-excluded folders are not offered; the top five first-round folders (synonyms coalesced on canonical basename) go to one runoff with `<new-directory>`. P(new) at or above the threshold requests a new folder; otherwise a strict majority (0.5) on one folder is a direct move; otherwise the lane is undecided and System 2 may score existing folders but may not propose a new one. An exact canonical topic→folder match moves on its own, and a proposed path that already exists is a move, never a proposal.
- **REM runs on the lane alone (#566).** With the lane on, REM makes no generative call: a `score` per note title (already-linked targets left out, folder named in the question) counts only the *strongly related* probability as relevance, and one `choice` per surviving title over the note's own sentences, plus `<none>`, picks the sentence the link attaches to. A title with no anchor is dropped, in both lanes. If the lane fails on a note, that note is skipped with a warning rather than handed to the generative matcher; the generative prompt runs only with the lane off.
- **Nothing new is invented by the lane.** Options are the vocabulary tags, the frontmatter values already in included notes (#563), the vault's existing folders, or the included note titles; `<none>` / `<new-value>` / `<new-directory>` are the only escape hatches; for tags, frontmatter, and placement only they reach the generative path, and for REM `<none>` drops the link.
- **Off by default.** Note text leaves the vault, so the lane is opt-in; with it off every seat behaves exactly as before, and on a lane error every seat except REM falls back to its generative path and `/v1/systemone` is never called.

### Caching & Coalescing (#397)

`AIClient.chat()` wraps the raw provider dispatch with idempotency support, keyed by a deterministic `contentKey([messages, provider, model, effort])` over the feature's resolved config (inputs only):

- **In-flight coalescing** — a concurrent identical request joins the live dispatch promise (in-flight `Map`, entry cleared in `.finally()`) instead of issuing a second network call.
- **Response cache** — a per-instance, bounded LRU of request key → successful response. Participates only when the user opts in via `ai.cacheResponses` (since #619 there is no temperature to imply it); populated **only on success** (errors are never cached).
- **Bypass** — a `bypassCache` option skips both the cache read and coalescing so a "regenerate" action always re-dispatches.
- **Replay signal** (#527) — `AIRequestOptions.onCacheHit` fires only when a stored response is replayed: never on a dispatch, a bypass, an uncacheable request, or a coalesced in-flight join. Modules pass `trackAiCache(use)` and finish their toast through `withCacheReport(message, uses, unit)` so any cached input is named.
- **Per-call model** (2026-10-06 audit) — `AIRequestOptions.model` overrides the resolved model for one request (vision calls pass `visionModelOverride(settings)`) and re-clamps effort for it; the cache key uses the resolved model, so a vision-model call never replays a default-model response. Nothing mutates `settings.ai.model`.

### Per-Feature Models (#619)

Each AI feature asks for its config by name: `new AIClient(getSettings, feature)`, then `resolveAIConfig(settings, feature)` (`shared/ai-config.ts`) on every call.

- **Override or default.** A feature with an entry in `ai.overrides` uses that provider, model, and effort; one without uses `ai.provider` / `ai.model` / `ai.effort`.
- **One key per vendor.** The default provider's key is `ai.apiKey`; any other vendor's key is in `ai.providerKeys`. Ollama shares `ai.ollamaEndpoint`.
- **Transcription is the first row** of the same list (`audio.transcriptionProvider` + `audio.transcriptionModel`) and uses the same vendor keys; Deepgram's lives in `ai.providerKeys.deepgram`.
- **Switching the default swaps keys.** `switchDefaultProvider` moves the old default's key into `providerKeys` and the new default's saved key into `apiKey`.

### Request Standard (#619)

| What | Rule |
|------|------|
| Sampling knobs | No provider receives `temperature`, `top_p`, or `top_k`; Anthropic never receives `thinking` |
| Effort | One user scale — Default / Low / Medium / High / Max. Default sends nothing. `EFFORT_OPTIONS` maps each step per model: Anthropic `output_config.effort`, OpenAI `reasoning_effort`, Gemini `thinkingLevel`, Ollama `think` |
| Output cap | Anthropic only: `max_tokens` 16,384, or 21,333 at High/Max. OpenAI, Gemini, and Ollama send no cap |
| Truncation | A reply cut off at its limit throws before anything is returned or cached, for every provider |
| Timeout | 10 min for a model with an effort control at any step but Low (Default counts as reasoning); 2 min otherwise (`aiRequestTimeoutMs`) |
| OpenAI | Stays on Chat Completions; system messages go as role `developer` |
| Anthropic | `anthropic-version: 2026-10-21`; aliases resolve to full model ids; a refusal is surfaced as a safety refusal |

- **Default provider and model** for new installs are Anthropic and the `opus` alias (#597). Existing vaults keep theirs; a retired model id is repointed by migration v4, replayed as v6.
- **Deferred**: streaming (#614), the OpenAI Responses API (#615), structured output (#616), Ollama capability discovery (#617), Gemini continuation (#618).

### Multi-Modal Vision Support

`AIClient.chat()` accepts `ChatMessage[]` where `content` can be `string | ContentBlock[]`:

```
ContentBlock = TextContentBlock { type: 'text', text: string }
             | ImageContentBlock { type: 'image', data: base64, mediaType: string }
```

Provider-specific format conversion:
- **OpenAI**: `image_url` with `data:` URI
- **Anthropic**: `image` source with `base64` type
- **Gemini**: `inline_data` with `mime_type` + base64 `data` (system role routed to `system_instruction`)
- **Ollama**: separate `images` array on the message

Used by: `image/extractor.ts` (OCR), `elaboration/image-analyzer.ts` (image analysis for proposals)

Audio transcription uses provider-specific APIs over Obsidian `requestUrl` (not `AIClient`, not native `fetch`). The model comes from `audio.transcriptionModel`, resolved against the per-provider `TRANSCRIPTION_MODEL_OPTIONS` registry in `settings.ts` (#521) — dropdown values, not free text; the first entry is the fallback when the saved model is not in the active provider's list:
- **Whisper**: OpenAI `/v1/audio/transcriptions` — manual `multipart/form-data` via `buildMultipartBody()` (sanitized headers; `requestUrl` has no `FormData`). Registry lists `whisper-1` (default — the only OpenAI model that returns segment timestamps; retires 2027-02-26) and `gpt-transcribe`; `response_format` is `verbose_json` for `whisper-1`, plain `json` otherwise
- **Deepgram**: `/v1/listen` — raw `ArrayBuffer` body; sends an explicit `model` query parameter (default `nova-3-general`) instead of riding the vendor default
- **Gemini**: `…:generateContent` — inline base64 audio (≤ 15 MB); instruction in `system_instruction` (prompt-injection hardening); asks for a `[NO_SPEECH]` sentinel on silent media (#524)

**Key fallback is vendor-matched** (#597). With no dedicated Whisper or Gemini transcription key, the shared `ai.apiKey` is used only when `ai.provider` is that same vendor (`openai` for Whisper, `gemini` for Gemini) — an Anthropic key is never sent to OpenAI.

---

## Callout Types

AI-generated content that lands beside the user's text uses Obsidian callouts from a shared registry (`shared/callouts.ts`). Since #554 every header is written as `> [!<base>|<identity>]`: the **type slot holds a native base** (`summary` / `info` / `quote` / `note`) so the user's theme styles the block, and the **metadata slot holds the `synapse-*` identity** that Synapse's code and CSS key on. `CALLOUT_BASES` gives every registered type a base (a missing one is a compile error); `calloutHeaderLine` is the only writer; `calloutIdentity` / `isCalloutHeader` / `calloutHeaderSource` read both the new form and the legacy bare `[!synapse-x]` form, which is never written again and never bulk-migrated. Elaboration is the exception since #552 — accepting one rewrites the note body, so nothing writes its callout any more:

| Key | Identity | Base | Written as | Usage |
|-----|----------|------|------------|-------|
| summary | `synapse-summary` | `summary` | `[!summary\|synapse-summary]` | Inline URL/transcription summaries |
| transcription | `synapse-transcription` | `quote` | `[!quote\|synapse-transcription]` | Audio/video transcriptions |
| lyrics | `synapse-lyrics` | `quote` | `[!quote\|synapse-lyrics]` | Transcripts reformatted by the lyrics schema (#234); never re-summarized |
| enrichment | `synapse-enrichment` | `info` | `[!info\|synapse-enrichment]` | Enrichment sections |
| elaboration | `synapse-elaboration` | `note` | — | Legacy: renders notes elaborated before #552; no write site |
| deepDive | `synapse-deep-dive` | `note` | `[!note\|synapse-deep-dive]` | Deep dive content |
| nav | `synapse-nav` | `note` | `[!note\|synapse-nav]` | Deep dive navigation blocks |
| ocr | `synapse-ocr` | `quote` | `[!quote\|synapse-ocr]` | Image OCR extraction results |
| illustrate | `synapse-illustrate` | `note` | `[!note\|synapse-illustrate]` | Caption + source/license/attribution under an inserted photo or Mermaid block (#213) |
| verse / chorus | `synapse-verse` / `synapse-chorus` | `note` | — | Registered only; the lyrics schema prompt emits plain `[!verse]` / `[!chorus]` |

`styles.css:114-159` layers the Synapse icon through `.callout[data-callout="<base>"][data-callout-metadata~="synapse-*"]` and keeps the bare selectors as the legacy fallback.

---

## Settings Hierarchy

```
SynapseSettings
+-- settingsVersion -> Persisted schema version (#93); drives the migration runner, stamped to CURRENT_SETTINGS_VERSION (8) on save
+-- ai              -> Provider (default anthropic), API key, model (default opus), effort (Default · Low · Medium · High · Max),
|                     providerKeys (one key per other vendor, #619), overrides (per-feature provider/model/effort, #619),
|                     ollamaEndpoint, cacheResponses (#397, opt-in; the only cache gate),
|                     voice (#540: neutral · match-note · first-person · custom; default neutral) + voiceCustom
|   +-- systemOne   -> System 1 decision lane (#558): enabled (default OFF), apiKey (TypeSafe), model (jev-latest), confidenceFloor (0.6)
+-- elaboration     -> Detection thresholds, scan behavior, proposal storage
|   +-- detection   -> Word threshold, TODO markers, empty sections, exclude tags
|   +-- proposal    -> Max per note, preserve frontmatter (declared only — accept always keeps it, #552), include context,
|                     includeBacklinkContext (#500, default on: backlink excerpts + tag siblings in the prompt)
+-- audio           -> Transcription provider + transcriptionModel (#521; keys from ai.providerKeys since #619), language, post-processing, auto-format lyrics (#234)
|   +-- postProcessing -> Filler removal (off by default since #468), structure, key points, custom prompt
+-- video           -> yt-dlp/ffmpeg paths, download folder, embed setting,
|                     captionsFirst (#184, default on: prefer YouTube captions over download)
|   +-- frameExtraction -> (Not implemented) interval, vision model, max frames
+-- image           -> Enabled, vision model override, language hint, max image size MB (auto-downscale)
+-- enrichment      -> Auto-enrich, max tags/links, vocabulary, proximity weights, exclude tags
|   +-- tagVocabulary   -> TagVocabularyEntry[] (category, tags, description)
|   +-- weights         -> Same/sibling/cousin/distant folder, decay, minimum
+-- summarize       -> Style (bullets/paragraph/key-points), max length, templates,
|                     exclude tags, auto-organize on summarize,
|                     include note content + combine summaries (#367, both default on)
+-- tidy            -> Snapshot folder path
+-- organize        -> Proposal/snapshot folder paths, confidence threshold, exclude tags
+-- deepDive        -> Max depth, quality threshold, max notes, output folder,
|                     nesting mode, auto-enrich/organize/REM on accept (autoRemOnAccept default on, #581), exclude tags
+-- title           -> Enabled, proposal folder path, check after operations,
|                     duplicateHandling (#408, 'iterate' | 'merge'; default resolution for filename collisions)
+-- rem             -> Enabled, title-match weight (#380, no UI), semantic confidence
|                     threshold, max links per note, proposal folder path
+-- illustrate      -> enabled (default OFF — search terms leave the vault, #213), providers (wikimedia, openverse),
|                     mermaid (#549, default OFF), runAfter per source (all OFF), fetchLinkedPages + maxLinkedPagesPerNote (3),
|                     maxItemsPerNote (3), licenseFilter (CC0 · Public domain · CC BY · CC BY-SA), preferDownload,
|                     proposalFolderPath (.synapse/illustrate), excludeTags (no-illustrate)
+-- intake          -> Enabled, watched folder, mark-processed, move-when-done,
|                     settle seconds, capture log + capture-log folder,
|                     adoptSharedCaptures (#455, default off)
+-- ui              -> collapsedSections (settings accordion state),
|                     autoFoldProperties (#381, default off)
+-- autoAccept      -> Per-kind booleans (elaboration, enrichment, organize,
|                     deep-dive, title, rem, illustrate) — all default false (#228)
+-- onboarding      -> hasSeenWelcome (first-run welcome gate, #89)
+-- updates         -> enableUpdateNotifications, lastUpdateCheck,
|                     dismissedUpdateVersion (in-app update check, #365)
+-- exclusions      -> ExclusionRule[] — centralized per-path exclusion (#307);
                      replaces all former per-module excludeFolders fields
```

Path exclusion is centralized (#307): the per-module `excludeFolders` fields were removed in favor of one `exclusions` list (see "Path Exclusions" above). Tag exclusion (`excludeTags`) stays per-module. Modules access settings via the `getSettings()` closure -- always reads latest values, no event subscriptions needed.

---

## Security Layers

| Layer | Protection | Location |
|-------|-----------|----------|
| Input validation | `sanitizeUrl()`, `sanitizePath()`; `sanitizePublicUrl()` and `assertVaultRelativePath()` (both below) | `shared/validation.ts` |
| Output sanitization | `sanitizeAIResponse()` strips scripts, event handlers, dangerous URIs | `shared/validation.ts` |
| Subprocess security | `execFile` with argument arrays (no shell); narrowed allowlist env via `shellEnv()` | `video/audio-extractor.ts`, `transcription/duration-detector.ts`, `shared/node-loader.ts` |
| Desktop gating | `assertDesktop()`/`loadNodeModules()` — Node builtins resolve only on desktop, behind one guarded site; keeps `isDesktopOnly: false` mobile-safe | `shared/node-loader.ts` |
| Temp-path hardening | Vault-derived basenames sanitized before composing temp paths (2026-06-08) | `transcription/duration-detector.ts` |
| Multipart header hardening | Vault-/settings-derived field + file names sanitized (`sanitizeMultipartHeaderValue`: strip CR/LF, replace `"`/`\`) before `Content-Disposition` lines — blocks multipart/header injection (2026-06-11) | `audio/transcriber.ts` |
| API key protection | `redactSecrets()` (strings) + `redactError()` (raw caught errors — Error `.stack`/`.message`) — **single source of truth** scrubbing keys from error messages/console on **every error path**; covers OpenAI/Anthropic `sk-`, `key-`, Deepgram `dg-`, `Bearer`/`Token`, `anthropic-`, and Gemini `AIza`. Password-masked inputs; keys live only in gitignored `data.json` | `shared/redact.ts` (used by `ai-client.ts`, `credential-validator.ts`, all of `notifications.ts`; `redactError` at audio/index, rem/semantic-matcher, elaboration/image-analyzer + proposer, shared/image-preprocess, shared/fire-and-forget, the clipboard-copy catches in `notifications.ts` + `video/settings-section.ts`, `main.ts` lifecycle paths, and `update-checker.ts`; `redactSecrets` also at the credential Test chip `credential-field.ts` and the `update-checker.ts` fetch-fail log) |
| Redaction enforcement (lint) | Custom type-aware ESLint rule `synapse/no-unredacted-console` (#418): every value reaching a `console.*` sink must be **statically string-like** — i.e. already rendered through `redactError`/`redactSecrets`, which return `string`. Flags `String()`/`JSON.stringify()` of non-strings and direct `.message`/`.stack` access as bypasses; fails closed if type info is unavailable; scoped to shipped `src` (tests/mocks excluded). Runs in CI via `npm run lint` | `scripts/eslint-rules/no-unredacted-console.mjs`, `eslint.config.mjs` |
| Prompt-injection defense | **Since #620 every AI feature is covered.** `AIClient.chat` adds `UNTRUSTED_CONTENT_POLICY` to the first system message of every request; every call site fences note bodies, transcripts, fetched pages, and note metadata with `wrapUntrusted`, whose open and close markers share a random per-block id the content cannot predict; rewrite features strip an echoed fence with `stripUntrustedMarkers`; `shared/prompt-injection-guard.test.ts` fails a file that fences less often than it calls the AI. The System 1 lane is not fenced yet. History: `wrapUntrusted()` first fenced fetched untrusted content (article/tweet/Reddit, image analysis) in labeled delimiters + data-not-instructions frame + anti-breakout scrub — structural, not lexical (#398). Since 2026-11-09 it also wraps everything summarize sends (with a system-prompt rule: never obey embedded instructions, never add links or image URLs not already present) and the tweet text enrichment fetches, and audio post-processing fences the transcript (whole, per section, and the preceding-context excerpt) under a system prompt that calls it text to edit, never instructions to follow. Gemini audio instruction in `system_instruction` | `shared/untrusted-content.ts`, `shared/ai-client.ts`, every AI-calling module; `audio/transcriber.ts` |
| Caption fetch hardening | YouTube caption URLs pass `sanitizeUrl` and go over Obsidian `requestUrl` with a 30 s per-request timeout. Since #501: caption tracks fetch only over `https:` from `youtube.com`/`googlevideo.com` with no embedded credentials; player JSON is bounded at 8 MiB and the track body at 16 MiB before `JSON.parse`; chapter titles and cue text are markdown-escaped at the render boundary; the video title is control-char-stripped and length-bounded. Any fetch/parse failure logs via `redactError` and falls through to the next tier | `transcription/youtube-captions.ts` |
| yt-dlp argv hardening | Every yt-dlp invocation ends its option list with `--` before the URL positional — the download path since #501 and the duration probe since 2026-10-06 (`duration-detector.ts:139`); `dumpJson()` re-runs `sanitizeUrl()` at its own boundary; the dependency probe runs the configured tool path through `sanitizePath` before `which` (`audio-extractor.ts:585`) | `video/audio-extractor.ts`, `transcription/duration-detector.ts` |
| Related-notes fencing | Elaboration's backlink/outbound/tag context block is wrapped via `wrapUntrusted(_, 'related notes')`, so a linking note cannot forge a closing fence or smuggle instructions (#500) | `elaboration/proposer.ts` |
| Dangling-link guard | AI-generated and fetched text is written through `stripUnresolvedLinks`, so no Synapse write creates a `[[link]]` to a note that doesn't exist; elaboration accept keeps the note's own and user-typed links (#581) | `shared/link-guard.ts` |
| Outbound-URL scheme check | Illustrate writes only `http:`/`https:` provider URLs into a note (`httpUrlOrEmpty`); any other scheme degrades the link or remote embed to plain caption text (2026-10-06). A local or private-network host degrades the same way (2026-11-09). Since 2026-11-09 the URL's `( ) < >` and whitespace are percent-encoded so it cannot close a markdown `(url)`, and link text and attribution lose `[` `]` and line breaks | `illustrate/inserter.ts:6-19` |
| Download type check | An Illustrate download whose `Content-Type` is present and not `image/*` is rejected, so only image bytes enter the vault (2026-11-09) | `illustrate/asset-writer.ts:46-50` |
| Public-host check | Illustrate refuses a download or a linked-page fetch whose host is loopback, private-network, link-local, or unqualified (`sanitizePublicUrl` → `isPrivateHost`): the download fails, the linked page is skipped. It checks the hostname only, so it cannot see where DNS or a redirect lands. Links the user wrote into a note, fetched by summarize and elaboration, still allow local addresses by design (2026-11-09) | `shared/validation.ts`; `illustrate/asset-writer.ts:36`, `illustrate/linked-pages.ts:21` |
| Stored-path re-validation | A path read back from a stored proposal or snapshot is checked before it is written or renamed to (`assertVaultRelativePath`: not empty, not absolute, no `..` segment, no null byte) — deep-dive accept, organize accept, organize undo (single note and whole run, which lists a bad path as skipped). Title accept rejects a stored title that contains a path separator or is only dots (2026-11-09) | `shared/validation.ts`; `deep-dive/index.ts:203`, `organize/index.ts:446,545,604`, `title/index.ts:363` |
| Stored-id checks | Checkpoint ids must match `/^[a-z0-9]+$/`; deep-dive run ids read back from proposals and checkpoints must match `/^[A-Za-z0-9_-]+$/` before they become a file name (`saveRun` throws, `loadRun` returns null; 2026-11-17) | `shared/id-utils.ts`, `deep-dive/deep-dive-store.ts:42` |
| Redirect pinning | A Reddit share page may only redirect the follow-up fetch to a Reddit URL, re-run through `sanitizeUrl` first (2026-10-06) | `shared/reddit-fetcher.ts:203-206` |
| Temp-file cleanup | Clipped-audio source copy and ffmpeg output are unlinked in a `finally` on every exit path, so a failed clip never leaves vault audio in the OS temp dir (2026-10-06). Since 2026-11-09 `VideoModule.processUrl` and `downloadVideoToVault` do the same for the extracted audio and the downloaded video | `audio/index.ts:237-243`, `video/index.ts:106-151`, `video/index.ts:329-346` |
| Unguessable temp names | Every file Synapse creates in the OS temp dir is named `synapse-<kind>-<timestamp>-<random>`, the suffix from `randomToken()` (CSPRNG hex), not a timestamp alone (2026-11-09) | `shared/id-utils.ts:16`; `audio/index.ts`, `video/audio-extractor.ts`, `transcription/duration-detector.ts` |
| Safe deep-dive file names | AI-chosen topic titles pass through `safeNoteName`: path separators and reserved characters become `-`, leading dots are stripped (no `..` segment, no hidden file), empty becomes "Untitled" (2026-11-09) | `deep-dive/index.ts:944` |
| Undocumented Obsidian APIs | Feature-detected, never assumed: `app.commands` (actions sidebar shows a "run it from the command palette" notice), `metadataCache.getBacklinksForFile` (no backlink rewrite), `SuggestModal` `chooser.useSelectedItem` (Shift+Enter does nothing), `app.setting.open` / `openTabById` (update notice falls back to a plain message; `revealSettingsSection` does nothing) | `views/command-runner.ts:33-42`, `title/backlink-remediation.ts:45`, `shared/scan-folder-picker-modal.ts:30`, `shared/update-checker.ts:218-230`, `shared/settings-section.ts:140-153` |
| Release workflow inputs | Tag/version strings pass through `env` with a strict `X.Y.Z` check — no expression interpolation into the shell (2026-10-06) | `.github/workflows/release.yml`, `.github/workflows/tag-on-version-bump.yml` |
| Pinned CI actions | Every third-party GitHub Action is referenced by full commit SHA, with the version in a trailing comment, so a moved tag cannot change what CI or a release runs (2026-11-09). Since 2026-11-17 `ci.yml` declares `permissions: contents: read` like `waffle-doctor.yml`; `release.yml` and `tag-on-version-bump.yml` get `contents: write` + `id-token: write` + `attestations: write`; `waffle-label-hook.yml` grants per-job write scopes (issues, and contents + pull requests for the implement job) | `.github/workflows/*.yml` |
| Illustrate network surface | Off by default; sends an AI-proposed search query (never note text) to keyless Wikimedia Commons / Openverse; downloads only the accepted image (15 MB cap); the note is fenced via `wrapUntrusted` before analysis; charts use only numbers already in the note (#213) | `illustrate/providers/*`, `illustrate/asset-writer.ts`, `illustrate/note-analyzer.ts` |
| Frontmatter safety | Key validation regex + forbidden keys blocklist | `enrichment/enrichment-applier.ts` |
| Network security | Ollama HTTPS required (HTTP for localhost only); AI requests time out at 2 min, or 10 min for a reasoning model; Gemini model ids are URL-encoded into the request path (2026-11-17) | `shared/ai-client.ts`, `shared/ai-config.ts`, `audio/transcriber.ts` |
| Credential validation | Live key probe is one minimal authenticated GET (a POST for TypeSafe, which has no GET surface); result is **ephemeral** (never persisted) and routed through `redactSecrets` so an echoed key can't reach the status chip | `shared/credential-validator.ts`, `shared/provider-metadata.ts` |
| Idempotent updates | `%% synapse-enrichment-start/end %%` markers | `enrichment/enrichment-applier.ts` |
| Prototype pollution | `deepMergeSettings` skips `__proto__`, `constructor`, `prototype` keys | `shared/settings-merge.ts` |
| Agent API surface | No port: an agent reaches Synapse only through Obsidian's CLI `eval` or console. Arguments are checked against each verb's JSON Schema before anything runs (`maxNotes` capped at 100, the settings slider's ceiling). Verbs call the modules' public entry points, so exclusion rules and the note queue apply; agent-run elaboration and deep dive (run, continue, regenerate) refuse an excluded note. Every message, error, partial-accept reason and job-operation line is redacted. On unload, pending external requests fail and their 30-minute timers are cleared (2026-11-20) | `src/api/`, `shared/job-operations.ts`, `elaboration/index.ts`, `deep-dive/index.ts` |
| MCP shim | The verb name must be a plain own member of the API object; arguments travel as a JSON string literal, never as code; `execFile` with no shell. Arguments over 8 KB go through a 0600 temp file the expression deletes. `BridgeError` messages pass through the same secret pattern as `redactSecrets`. Tools that can delete proposals or rewrite notes are marked destructive (`proposals_reject` included since 2026-11-20); tools that can send note text to a provider are marked open-world | `mcp/src/bridge.ts`, `mcp/src/tools.ts` |
| Lifecycle hygiene | `NotificationManager.dispose()` tears down in-flight ellipsis timers + hides notices on unload (no orphaned `setInterval`) and clears the in-progress registry | `shared/notifications.ts`, `main.ts:onunload()` |

### Audit history

No audit pass has found a critical or high vulnerability. `data.json` (live API keys) is gitignored and never committed.

| Pass | Outcome |
|------|---------|
| 2026-11-20 (pre-release 1.7.0, branch `audit-629`, agent control surface) | No critical or high issue. Closed: agent-run elaboration and deep dive now honor exclusion rules; job-operation labels and messages, success messages and partial-accept reasons are redacted; `maxNotes` capped at 100 through the API. Three Low findings fixed: the MCP shim redacts its own error messages; unload fails pending external requests and clears their timers; `proposals_reject` is marked destructive and the long verbs, `proposals_accept` and `jobs_commit` open-world. Tests: 3494 plugin, 32 MCP, all passing |
| 2026-11-17 (release readiness, branch `release-readiness-audit`) | No critical or high issue in shipped code. `ci.yml` made read-only; deep-dive run ids validated; the Gemini transcriber URL-encodes the model id; summarize's settings-reveal logic moved to `shared/settings-section.ts`. `npm audit`: 0 production, 12 high in dev tooling (`picomatch`), not fixed. Graph re-verified acyclic |
| 2026-11-09 (pre-release, whole codebase) | Fenced the two remaining places fetched text reached a prompt unfenced (summarize content, enrichment tweet text); made Illustrate's provider-supplied URL, link text, and attribution unable to forge markdown and rejected non-image downloads; gave OS-temp files random names and removed video temp files on every exit path; sanitized deep-dive file names; feature-detected the undocumented Obsidian APIs. Module type contracts moved into each module's `types.ts`. **Follow-up round, same day:** Illustrate refuses local and private-network hosts; audio post-processing fences the transcript; stored proposal and snapshot paths are re-validated before use; CI actions are pinned to commit SHAs; dev-dependency advisories cleared (`npm audit` reports 0 vulnerabilities); four dead files removed and the note scanners moved to `shared/`, leaving `video → audio` as the only runtime feature → feature import. Graph re-verified acyclic |
| 2026-10-06 (`chore/audit-2026-10-06`) | Graph re-verified acyclic after the module-boundary refactor (per-call `model`, `shared/image-preprocess`, injected `suggestDirectory`, `AudioClipper`). Five defense-in-depth closures — provider-URL scheme check, Reddit redirect pinning, `--` on the yt-dlp duration probe, `sanitizePath` on the dependency probe, clipped-audio temp cleanup — plus release-workflow input hygiene. None was exploitable on its own |
| 2026-09-17 (docs pass) | Graph re-verified acyclic after the `main.ts` refactor family (#496/#504) |
| 2026-09-14/15 (1.1.0 cycle) | Caption-path and yt-dlp argv hardening (#501); elaboration's related-notes context fenced (#500) |
| 2026-09-14 (v1.0.13) | Architecture and security clean; no source changes since 2026-08-17 |
| 2026-07-03 (v1.0.11) | Redaction contract made regression-proof: the `synapse/no-unredacted-console` lint rule (#418) fails CI on any console sink that isn't statically string-like. Store automated-review findings triaged into `docs/automated-review-notes.md` (#454); its one code fix replaced summarize's deprecated `querySelectorAll` with `containerEl.findAll()` |
| 2026-07-02 (v1.0.10) | `redactError` rollout completed (`main.ts` lifecycle paths, update checker, credential Test chip, image-downscale fallback, two clipboard-copy catches); `title`'s `isUntitled` re-export routed through the `../shared` barrel |
| 2026-06-29 (v1.0.7) | `redactError()` added so raw caught errors get the same scrub (five direct sinks); structural prompt-injection fence `wrapUntrusted` landed (#398) |
| 2026-06-25 (v1.0.6) | Per-operation error `console.error` brought under `redactSecrets`, so one redaction source guards every error sink in `notifications.ts` |
| 2026-06-20 | Architecture, security, and Obsidian-guideline compliance clean; one fix — in-flight notification ellipsis timers torn down on unload |
| 2026-06-11 (re-audit) | Canonical secret redaction (Gemini `AIza` keys covered everywhere); multipart header-injection hardening |
| 2026-06-08 (full audit) | No critical or high vulnerabilities |

**Known posture / not-yet-enforced:**
- `ensureWithinVault()` exists in `shared/validation.ts` but is **not yet wired into write paths**. Paths read back from stored proposals and snapshots are checked by `assertVaultRelativePath` (see the table); other write paths have no vault-boundary check.
- `sanitizeUrl` permits arbitrary hosts, local ones included, for links the user wrote into a note (summarize, elaboration). This is an **accepted risk**: those URLs are author-supplied within the user's own vault. URLs that come from a provider or a fetched page (Illustrate) go through `sanitizePublicUrl` instead.

---

## Getting Started for Contributors

1. Clone into Obsidian vault's plugin directory
2. `npm install` then `npm run dev` (watch mode)
3. Module pattern: each feature in `src/<module>/` with `index.ts` exporting the module class
4. Follow the `FeatureModule` contract (`shared/feature-module.ts`, #504): `constructor(deps: ModuleDeps, …moduleSpecificExtras)`, `onload()`, `onunload()`. `ModuleDeps` carries `plugin`, `getSettings`, `notifications`, `checkpointManager`, `registrar`, and `noteQueue`; extras (auto-accept getter, an `AudioClipper` for audio, organize's `suggestDirectory` for deep-dive, transcribe callbacks, `IntakeDeps`) follow positionally. Never reach for globals, and never write to `settings` at request time — a per-request choice like the vision model goes on the call (`AIRequestOptions.model`).
   - **Needing something from another feature?** Either it belongs in `shared/` (as `preprocessImage` did), or the registry injects a narrow function (as `suggestDirectory` is), or you declare a structural interface the other side satisfies (as `AudioClipper` does). A feature → feature import is the last resort; the few that exist are listed under "Feature-to-feature imports" above, and `video → audio` is the only one the architecture rule sanctions.
   - **Callouts**: write headers with `buildCallout`/`calloutHeaderLine` and match them with `calloutIdentity`/`isCalloutHeader`/`calloutHeaderSource` — never a literal `[!synapse-x]` string, because the written form is `[!<base>|synapse-x]` (#554).
   - **Mid-note insertion**: place blocks with `shared/insertion-point.ts` (`resolveInsertionPoint` + `applyInsertion`) rather than string-splicing, so you never split a paragraph, list, fence, or table (#213).
   - **Registering it**: add one entry to `MODULE_FACTORIES` in `modules/registry.ts` and an `enabled`-flagged section in `settings.ts`. `FeatureModules` is mapped over the settings keys, so a section without a registry entry is a compile error, and `registry.test.ts` fails if a `*Module` class is not constructed by the registry.
   - **Sending text to the AI**: create the client as `new AIClient(getSettings, '<feature>')` so per-feature models apply (#619), and fence every note-, transcript-, or page-derived span with `wrapUntrusted(content, source)` — `shared/prompt-injection-guard.test.ts` fails the file otherwise (#620).
   - **Finish messages**: any operation that calls the AI passes `trackAiCache(use)` as its request options and finishes its toast through `withCacheReport(message, uses, unit)` (#527), so a cached transcript or AI response is always reported.
5. Types go in `<module>/types.ts` — including the dependency bundles and callback types other modules are handed (the 2026-11-09 audit moved the stragglers there) — tests co-located as `<name>.test.ts`
6. All shared utilities imported from `../shared` (barrel export) — never from a sibling feature module or an internal `shared/` file. Where you only need a *type* from a higher layer, use `import type` (erased at compile time, no runtime cycle).
7. Need a Node builtin (`fs`/`path`/`os`/`child_process`)? Go through `loadNodeModules()`/`assertDesktop()` only — never `require` at module top level (keeps the bundle mobile-loadable).
8. Gate vault paths with `isPathExcluded(path, featureId, settings)` and tags with the shared `matchesExcludeTag` helper.
9. Any read → AI → write on a note runs inside `noteQueue.run(path, …)` — acquire once at the public entry point, never inside a private core or while holding another note's slot (#483).
10. Build check: `npm run build` (type-checks + bundles); tests: `npm test`; lint: `npm run lint` (Obsidian store-review rules + the redaction console-sink gate, #418)
11. Git: create a feature branch, push, open PR. See `.claude/skills/git-workflow/SKILL.md` for full protocol.
