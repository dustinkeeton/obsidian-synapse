# Decision Log

Decisions listed in reverse chronological order.

Decisions that cross a locked constraint (stack, dependencies, platform boundaries) also get a standalone record in [`docs/adr/`](docs/adr/README.md).

---

## 2026-12-28: One device processes an intake note

**Context**: Every device that syncs a vault runs its own intake watcher. Two of them could process the same new note, which left renamed copies, doubled summaries and scans that stopped on a note the other device had moved. On one device, a title rename mid-run could also start a second run of the same note.

**Decision**:
- A device claims a note in its frontmatter, waits 15 s for sync, and goes on only if its claim is the earliest.
- Each device has its own claim key, so a sync that merges line by line still leaves valid YAML.
- An edit during the wait starts the settle window again.
- A failed run releases its claim, so a desktop can finish what a phone could not. Each device tries the same text once per session.
- The in-flight guard follows the file, not its path.

**Alternatives considered**:
- **A setting that names the one processing device** — rejected; notes would wait whenever that device is off, and it needs setup on each device.
- **A lock file in `.synapse/`** — rejected; many sync tools skip hidden folders, so other devices would never see it.
- **One shared claim key** — rejected; a line merge duplicates the key and breaks the note's YAML.

**Rationale**: The note is the only thing every sync tool is certain to carry, so the claim travels with it.

**Impact**: Each intake note starts about 15 s later and briefly shows a `synapse-processing-…` property. Every device needs a version with claims. A sync slower than 15 s can still let two devices run.

---

## 2026-11-20: Pre-release audit of the agent surface — an agent gets no path a click doesn't

**Context**: Audit of the agent control surface (epic #629: `src/api/`, `mcp/`, the activity log, job operations, accept results, deep-dive rename following) before 1.7.0, on branch `audit-629`. No critical or high issue was found. Several gaps let an agent's call do or reveal slightly more than the same action from the Obsidian UI.

**Decision**: Close each gap where the value enters or leaves, and keep the API's shape.

| Gap | Fix | Where |
|-----|-----|-------|
| Elaborating one note (`elaborate`, which bypasses the stub gate) and deep-dive continue and regenerate did not check exclusion rules | A note excluded by path rule or tag now fails the job before any model call | `elaboration/index.ts`, `deep-dive/index.ts` |
| Job-operation labels and messages reached the API unredacted | `JobOperationLog` runs them through `redactSecrets`, like every other sink | `shared/job-operations.ts` |
| `maxNotes` through the API had no ceiling | Capped at 100, the settings slider's ceiling, in the verb schema | `api/capabilities.ts` |
| **Low**: the MCP shim's own errors (CLI output) were not redacted | `BridgeError` redacts its message with the plugin's secret pattern; the shim can't import plugin code, so it mirrors it | `mcp/src/bridge.ts` |
| **Low**: unloading the plugin left pending external requests and their 30-minute timers alive, and plugin-key jobs kept running | `JobRegistry.dispose()`, registered through `Component.register`, cancels running jobs and fails pending requests with "Synapse was unloaded" | `api/jobs.ts`, `api/index.ts`, `main.ts` |
| **Low**: success messages and partial-accept reasons were not redacted; tool hints undersold some tools | Both redacted. `proposals_reject` is marked destructive; the long verbs, `proposals_accept` and `jobs_commit` are marked open-world | `api/index.ts`, `mcp/src/tools.ts` |

**Alternatives considered**: None recorded.

**Rationale**: The API promises the same guards as the UI. A check at the module entry point or the output sink covers every caller at once and can't be bypassed by a new verb.

**Impact**:
- An agent can no longer generate text for a note the user excluded.
- MCP clients that honor tool hints will ask before rejecting proposals and will know which tools can send note text out.
- README's privacy section now says an agent with external billing receives the note text it asks for.
- Tests: 3496 plugin and 33 MCP, all passing; `npm audit` reports 0 vulnerabilities in both packages.

---

## 2026-11-20: One accept result for every proposal kind (#633)

**Context**: Each module's `acceptProposal` returned something different, from nothing to a boolean. The API had to re-read stored status, guess organize's new path, and keep API-only `getProposal` methods to tell a caller what an accept did.

**Decision**:
- Every `acceptProposal` returns `AcceptResult` (`shared/accept-result.ts`): status `applied`, `partial`, `skipped`, `conflict` or `failed`, the vault paths written, and a reason.
- A write error still throws, so a real failure is never mistaken for a skip.
- Enrichment's `acceptSelectedFromView` is renamed `acceptProposal`.
- `proposals.accept` passes the result through and reports `acceptStatus`.
- An accept whose note is gone is refused; an illustrate accept whose items are already all present is `skipped`.

**Alternatives considered**: None recorded.

**Rationale**: The module that does the write knows what it wrote. Reporting it at the source removes three workarounds in the API layer.

**Impact**: Every proposal module's accept signature changed. The API's adapters shrank to pass-throughs.

---

## 2026-11-20: Deep dive follows notes you rename or move (#632)

**Context**: Deep-dive records store paths: each accepted note, its source note, the run's root and its syllabus. After a rename, regenerate by path, nav refresh and continue could no longer find them, and a renamed root could make a second syllabus appear.

**Decision**:
- A vault `rename` listener updates every record under the old path. A folder move is matched by prefix; a still-pending proposal moves only with its folder.
- A path index (`DeepDiveStore.mayReference`) skips renames no record points at.
- Each matched record is re-read before it is saved, so a stale copy never overwrites the move. An accept in flight writes at the path the move gave it.
- A renamed root pins the run's `syllabusPath`, so no second syllabus is created.

**Alternatives considered**: None recorded.

**Rationale**: Users rename and reorganize notes, and organize moves them on accept. Records that follow keep regenerate, continue and navigation working without a lookup by content.

**Impact**:
- `DeepDiveRun.syllabusPath` is new and optional; absent means "derive it from the root".
- Edits synced from another device that keep the same files go unseen by the path index.

---

## 2026-11-19: Reach Synapse from MCP through the Obsidian CLI (#628)

**Context**: An agent could drive Synapse only through `obsidian eval`, which runs any code it writes inside Obsidian with full vault and Node access. That is far more power than calling a few verbs needs.

**Decision**:
- A separate package, `synapse-mcp` in `mcp/`, built on the official MCP SDK. An MCP client starts it over stdio.
- Each tool call runs one fixed expression through `obsidian eval`. The verb name must be a plain member of the API object, and the arguments travel as a JSON string, so nothing the agent sends becomes code.
- Tools come from `capabilities()` each time the client lists them. Each verb now declares a `result` JSON Schema, which becomes the tool's output schema, and a plugin test checks real results against it.
- Long verbs wait for their job, with progress notifications, and cancel it when the call is cancelled. A paused external-billing job is answered through MCP sampling when the client supports it.
- Dialog answers such as deep-dive depth and folder scope were already verb arguments, so the server asks no follow-up questions through elicitation.

**Alternatives considered**:
- A port inside the plugin: more to secure, and it doesn't work on mobile either. It stays out of scope (#629).
- A separate repository: every API change would need a matching change there while the API is still unstable.
- Hand-written JSON-RPC: the SDK already handles framing, progress, cancellation and sampling.

**Rationale**: The CLI already works on every desktop with Obsidian 1.12+, so the plugin gains no network surface. Generating tools from the plugin keeps them in step with whichever version a vault runs.

**Impact**: `ApiVerbSpec.result` is new. `mcp/` has its own lock file and CI job. The plugin bundle is unchanged. Standalone record: [ADR 002](docs/adr/002-mcp-shim-over-obsidian-cli.md).

---

## 2026-11-19: Keep an activity log an agent can read (#627)

**Context**: Finish lines, warnings and errors appeared only as toasts and console lines. An agent driving Synapse through the API couldn't see what happened, especially for work the user started.

**Decision**:
- `NotificationManager` hands every operation end and every toast it shows to an activity sink.
- `main.ts` points the sink at an `ActivityLog`, which appends redacted JSON lines to `.synapse/activity.jsonl`.
- Each entry carries a `seq` that keeps increasing across restarts. `api.events.since(cursor)` pages entries after a cursor.
- At 512 KB the file rotates to `activity.1.jsonl`, and only that one older file is kept.
- Before each write the log checks the file's size. If another device's synced writes changed it, the log reads it again and carries on from its last `seq`. Two devices writing at the very same moment can still repeat a `seq`; a per-device file would avoid that, but no one needs it yet.

**Alternatives considered**: An in-memory ring buffer. It is simpler, but it empties on every reload, so an agent couldn't read what happened while it was away.

**Rationale**: Logging at the notification layer covers every feature without touching any of them, because the cache and System 1 reports are already in the finish lines. A file under `.synapse/` is already excluded from every feature, and syncing it stays the user's choice.

**Impact**:
- The log holds about 1 MB at most.
- A write failure drops that entry and never affects the operation.
- Messages are redacted with the same `redactSecrets` the error toasts use.

---

## 2026-11-19: Let an agent write the text, through the same code path (#626)

**Context**: An agent that runs on a subscription, such as Claude Code, can't lend Synapse its credentials, and Synapse never handles them. Every elaboration or deep dive it started still spent the plugin's API key, and nothing showed what a job cost.

**Decision**:
- `elaborate` and the `deepDive` verbs take `billing: 'plugin-key' | 'external'`. The default comes from a new per-feature setting, **Agents generate the text** (`agentBilling`), which is off.
- With `external`, the feature's code runs unchanged. At each model call, `AIClient` hands the final messages to the job instead of a provider. The job reports `awaiting-output` with those `requests`, and `jobs.commit` answers them. The text then goes through the feature's normal checks and queue-held write.
- `elaborate` and `deepDive.regenerate` now run as jobs too, so every verb that calls a model behaves the same way.
- Every generating job reports `usage` (calls and tokens) and takes an optional `maxCalls` cap. `status()` reports each feature's default billing.

**Alternatives considered**: Splitting each feature into pure `buildRequests` / `applyOutputs` steps behind separate `prepare` / `commit` verbs, as the issue sketched. Deep dive is many dependent rounds (topics, each note, then its child topics), so that split would mean rewriting both features as state machines. It would also leave two copies of the safety steps to keep in step.

**Rationale**: Pausing at the model call keeps one code path. Fencing, the untrusted-content policy, sanitizing, link stripping, the stale-body guard and the note queue all apply to an agent's text exactly as they do to a provider reply. `jobs.wait` and `jobs.commit` give the agent the prepare and commit loop without new per-feature verbs, and the MCP shim (#628) can answer requests with sampling the same way.

**Impact**:
- An agent's text gets no extra trust. Its requests already carry fenced content and the policy line.
- Elaboration holds the note's queue slot while it waits, so an unanswered request fails after 30 minutes, and cancelling the job fails it at once.
- External calls skip the response cache. Folder scans, the other features, follow-on steps after an accept (enrichment, title checks, REM), the System 1 lane, and commands run in Obsidian always use their own keys.
- A refused call (cap reached, cancel, expired request) is a typed `JobCallRefusedError`. Fallbacks that would otherwise swallow an AI failure rethrow it, so the job stops instead of quietly producing a smaller deep dive.
- Breaking API change while it is unstable: `elaborate` and `deepDive.regenerate` return `{ ok, jobId }` instead of a result.

---

## 2026-11-19: Record why generation stopped, and let a capped deep dive continue (#625)

**Context**: A proposal didn't record why its model stopped, so a reply cut off at the output limit couldn't be found later. A deep dive that hit `maxNotesPerRun` was marked `completed` and its queue deleted, so it looked the same as one that ran out of topics, and the remaining topics were lost.

**Decision**:
- `AIClient` reports each reply's provider, wire model, stop reason and token usage through a new `onResponse` callback on the request options, the same pattern as `onCacheHit`. `chat()` still returns a string.
- Elaboration and deep-dive proposals store this as `generation`.
- Each deep-dive run records an `endReason`: `cap`, `exhausted`, `cancelled` or `error`. A `cap` run keeps its queue.
- **Continue** generates the queued topics under a fresh cap, in the same run. It is offered on the finish toast, in a sidebar banner, and as `api.deepDive.continue`. It shares the generation loop with resume.

**Alternatives considered**: Changing `chat()` to return the text with its metadata. That touches every AI caller for data that only two features keep.

**Rationale**: The callback reaches only the callers that want the data. Truncated replies already throw (#596), so a stored stop reason shows a finished reply and which model wrote it, and the token counts show cost. Keeping a capped queue costs one file per run.

**Impact**:
- The response cache stores each reply's metadata, so a cache replay reports the original values with `cached: true`.
- A capped run stays listed (sidebar banner, `status().continuableDeepDives`) until it is continued or its remaining topics are discarded.
- A continue pass restarts the cap count; the run's id, proposals and stats carry on. Auto-accept on a continue covers only that pass's proposals, so ones left pending for review stay pending.

---

## 2026-11-18: API jobs track the operations they start (#624)

**Context**: Deep dives and folder scans run for minutes. A blocking `eval` gets no progress and can't be cancelled. #624 proposed backing jobs with `InProgressRegistry`, but that registry only holds proposal-producing operations that pass metadata; summarize and tidy scans don't.

**Decision**: `api.deepDive.run` and `api.scanFolder` return a job id at once. The job id travels to the module (`ScanScope.jobId`, `DeepDiveRunOptions.jobId`), which tags the operations it starts: `<op id>@job:<job id>`. `NotificationManager` keeps a per-job log of tagged operations, and the job reads its progress, failure and cancellation from it. `jobs.cancel` calls `cancelOperation` on each tagged operation, the same path as the toast's Cancel. The long verbs changed shape instead of gaining job-returning twins, since the API is unstable until the epic ships.

**Alternatives considered**: Changing all seven folder scans to return a shared outcome type, so a job could read failure and cancellation from the return value. That touches every scan and the Fire Synapse pipeline for information the operations already carry. The shared `OperationOutcome` type now covers deep dive and elaboration; the scans keep their count returns.

**Rationale**: Each scan already reports its state through its operation toast. Tagging the op id is one call per scan and needs no new contract.

**Impact**:
- Op ids are unique per job. Only a scan's own scan and generate operations are tagged, not the per-note ones inside it.
- Finished jobs are kept for an hour (the last 50), in memory.
- Moved to its own issue (#633): a shared accept-result type for every module's `acceptProposal`.

---

## 2026-11-18: A public API object for external agents, not a server (#623)

**Context**: Driving Synapse from an agent meant `obsidian eval` into private fields such as `plugin.modules.deepDive.generator`, working around modals, and reading `.synapse/*.json` by hand. That breaks on any refactor and skips `NoteOperationQueue`.

**Decision**: Expose a versioned object at `app.plugins.plugins.synapse.api` (`src/api/`), built after the modules load.

- `capabilities()` and `status()` describe the plugin. `status()` reports where each key comes from, never the key.
- Verbs take every answer a modal would ask for: `deepDive.run` takes depth, note cap and auto-accept; elaboration accept takes `force`; title accept takes `resolution`. The modals stay as thin callers of the same module cores.
- Every verb resolves to `{ ok, message, error, written, proposals, cacheUse }` and never throws. Errors pass through `redactSecrets`.
- Verbs call the modules' public entry points, so queueing, exclusions, toasts and in-progress rows are the same as for the palette commands.
- `deepDive.regenerate` rewrites one note's body and keeps its frontmatter, nav block and enrichment sections.

**Alternatives considered**: An MCP or HTTP server inside the plugin. A listening port adds auth, DNS-rebinding and review surface; the epic (#629) defers it, and an MCP stdio shim outside the plugin (#628) wraps this API instead.

**Rationale**: An object on the plugin needs no port, no new dependency and no auth of its own. Whoever can run `eval` already has full vault access. A versioned shape gives agents something stable to code against.

**Impact**:
- `DeepDiveModule.run` / `regenerate`, `ElaborationOutcome` from `scanNote`, and `acceptProposal(..., { onStale })` are new module seams. `acceptProposal` on elaboration and deep dive now returns whether it applied.
- Jobs (#624), stop reasons (#625), external generation (#626), the activity log (#627) and the MCP shim (#628) build on this object.
- The shape is not frozen until the epic ships. No release carries the API before then, so #624 changes `deepDive.run` and `scanFolder` to return jobs directly instead of adding parallel verbs; `API_VERSION` counts breaking changes only from the first release.

---

## 2026-11-17: Release-readiness audit — four small closures, no redesign

**Context**: Pre-release audit of `main` after 1.5.0 (branch `release-readiness-audit`). The pass found no critical or high issue in shipped code; it closed four small gaps.

**Decision**: Fix each at the point where it sits.

| Gap | Fix | Where |
|-----|-----|-------|
| CI ran with the default token permissions | `ci.yml` declares `permissions: contents: read`, matching `waffle-doctor.yml`. Write scopes are held only by the release, tag, and label-hook workflows | `.github/workflows/ci.yml:9` |
| A deep-dive run id read back from a proposal or checkpoint became a file name unchecked | Run ids must match `/^[A-Za-z0-9_-]+$/`: `saveRun` throws, `loadRun` returns null | `deep-dive/deep-dive-store.ts:32` |
| The Gemini transcriber put the model id into the URL path raw | `encodeURIComponent(model)`, as the chat client already does | `audio/transcriber.ts:480`, `shared/ai-client.ts:550` |
| Summarize carried its own copy of the "open settings at a section" logic | Moved to `revealSettingsSection` with a shared `VIDEO_SETTINGS_SECTION` ref, so the settings tab and the notice name the section the same way | `shared/settings-section.ts` |

**Alternatives considered**: None recorded.

**Rationale**: Each gap is a value trusted one step further than the code around it already allows. A check where the value enters is the cheapest fix and the hardest to bypass, as in the 2026-11-09 pass.

**Impact**:
- A tampered run id can no longer read or write outside `.synapse/deep-dive/runs/`; a new test covers it.
- `docs/automated-review-notes.md` now points the undocumented `app.setting` touch at `shared/settings-section.ts`.
- `npm audit` shows 12 high advisories in dev tooling (`picomatch` via `typescript-eslint`, `vite`, `vitest`) and 0 in production. They are not fixed in this pass.

---

## 2026-11-17: Every AI feature fences what it sends, and every request carries the rule (#620)

**Context**: Text a feature reads from a note, transcript, fetched page, or image could carry instructions the model might follow. Only summarize, illustrate, audio post-processing, and parts of elaboration and enrichment fenced that text.

**Decision**: Guard every AI feature, and add a test that keeps new ones guarded.

- **A rule on every request** — `AIClient.chat` adds `UNTRUSTED_CONTENT_POLICY` to the first system message (or prepends one) through `withUntrustedPolicy`.
- **Every call site fences its input** with `wrapUntrusted` — deep dive, tidy, title, organize, REM, enrichment, the elaboration body, lyrics reformat — and note metadata too (titles, tags, frontmatter keys, links, headings).
- **Fences cannot be forged** — open and close markers share a random (CSPRNG) id per distinct block, reused through a 20,000-entry session LRU so identical requests still hit the response cache.
- **Echoes are stripped** — rewrite features pass the reply through `stripUntrustedMarkers`; an empty rewrite fails tidy and skips the note in elaboration.
- **A guard test** (`shared/prompt-injection-guard.test.ts`) fails a file that calls `wrapUntrusted` fewer times than it calls the AI. The two image-only callers are allowlisted.

**Alternatives considered**: Fencing the System 1 lane's input too — deferred. It could shift Jev's calibrated answers, so it needs its own change.

**Rationale**: The defense only works if no path skips it; a per-request rule covers text inside images and any future unfenced call.

**Impact**:
- Prompts changed, so cached AI responses miss once.
- The guard is structural: it lowers the chance a model obeys injected text, it does not remove it. The test works per file, so it cannot prove every input in a file is fenced.
- Known gap: the System 1 lane (off by default) still sends note text unfenced.

---

## 2026-11-13: Each AI feature picks its own provider, model, and effort; every request follows one standard (#619, #596)

**Context**: Every feature shared one provider and model, and requests carried per-provider sampling knobs (`temperature`, max tokens) that newer reasoning models reject or ignore.

**Decision**:

- **Per-feature models** — a "Per-feature models" list under AI configuration (`ai.overrides`). A feature with no override uses the default. Transcription is the first row of the same list.
- **One key per vendor** — `ai.providerKeys`, shared by chat and transcription. Changing the default provider swaps keys so each vendor keeps its own.
- **Three user controls** — provider, model, effort. Effort is Default / Low / Medium / High / Max; Default sends nothing. An internal table (`EFFORT_OPTIONS`) maps each step to what each model accepts, and the dropdown offers only steps that send something.
- **One request standard** — no provider receives `temperature`, `top_p`, or `top_k`; Anthropic never receives `thinking`. Only Anthropic gets an output cap (16,384, or 21,333 at High/Max). A reply cut off at its limit throws before anything is returned or cached.
- **Longer timeouts for reasoning** — 10 minutes for a model with an effort control at any step except Low; 2 minutes otherwise.
- **Migrations v5–v8** — drop temperature and max tokens; replay the retired-model remap (GPT-4o / GPT-4o mini → GPT-6 Luna, Gemini 3.1 Flash Lite → Gemini 3.5 Flash Lite); move the old transcription keys; map effort `none`/`minimal` to Low and `xhigh` to High.

**Alternatives considered**: Deferred as follow-ups rather than built here: streaming (#614), the OpenAI Responses API (#615), structured output (#616), Ollama capability discovery (#617), Gemini continuation (#618).

**Rationale**: Users need different models for different jobs (a cheap model for tags, a strong one for deep dives). One standard stops each provider from drifting on parameters its newest models refuse.

**Impact**:
- New module `shared/ai-config.ts` (`resolveAIConfig`, `effortWireValue`, `aiRequestTimeoutMs`, `switchDefaultProvider`). The response-cache key becomes `[messages, provider, model, effort]`.
- Already-rejected titles and elaboration proposals can be proposed once more, because their dedup keys no longer include temperature and max tokens.
- A user who kept a separate Whisper or Gemini key from the same vendor as their default provider now uses the main key for transcription.
- Not yet tested in the Obsidian app.

---

## 2026-11-13: Links stay bare until a name clashes; REM and enrichment never link a note to itself (#610, #611, #612, #606)

**Context**: Deep-dive runs with colliding note names linked into each other's notes (#607); REM linked text inside Synapse's own callouts and sometimes a note to itself (#608); enrichment could list the note in its own Related Notes (#609); with REM disabled, the review sidebar stopped refreshing (#605).

**Decision**:

- **One linkpath rule** — `linkpathFor(app, path)` (`shared/linkpath.ts`) returns the bare basename while no other note shares it, the folder-qualified path once one does, and null when that path holds `#` `^` `|` `[` `]`. Deep-dive nav, syllabus, and `parent:` links (#611) and REM targets (#612) use it.
- **REM skips Synapse metadata callouts** — summary, nav, enrichment, illustrate, deep-dive. Transcription, OCR, lyrics, and legacy elaboration callouts hold the note's own content and stay linkable.
- **No self-targets** — REM leaves out the source note and `Untitled` notes; enrichment drops a candidate that resolves to the note by path, basename, or alias (`enrichment/self-link.ts`).
- **No mid-decimal sentence splits** — REM's anchor sentences keep `Y14.5` or `v1.2` whole.
- **REM builds its store in the constructor** (#606), like every other proposal module, so a disabled REM no longer throws on the sidebar's proposal read.

**Alternatives considered**: Always folder-qualifying links — rejected; a bare link still resolves after organize moves the note.

**Rationale**: A link should point at the note the user means, and survive the moves Synapse itself makes.

**Impact**: Existing deep-dive nav blocks are replaced on their next refresh, with no migration. Organize moves notes with `vault.rename`, which does not update links, so a folder-qualified link can still dangle after a move (#613, open).

---

## 2026-11-09: Pre-release audit — every remaining trust boundary gets its own check

**Context**: Security pass of the pre-release audit of the whole codebase (branch `release-codebase-audit`). Each item was a place where text or a file from outside the vault was trusted a step further than the code around it already allowed.

**Decision**: Close each gap where the value enters, as a check rather than a redesign.

| Boundary | What the check does | Where |
|----------|---------------------|-------|
| Content sent to the summarizer | Wrapped in the untrusted-content fence; the system prompt adds a rule: never obey instructions inside it, never add links or image URLs it does not already contain | `summarize/summarizer.ts:14-15,33` |
| Tweet text fetched during enrichment | Wrapped in the same fence before it joins the prompt | `enrichment/index.ts:724` |
| Illustrate provider URLs | Still `http:`/`https:` only; now `( ) < >` and whitespace are percent-encoded so a URL cannot close a markdown `(url)` | `illustrate/inserter.ts:6-15` |
| Illustrate link text and attribution | Flattened to one line with `[` `]` removed, so provider text cannot write a link or an embed | `illustrate/inserter.ts:17` |
| Illustrate downloads | A response whose `Content-Type` is present and not `image/*` is rejected | `illustrate/asset-writer.ts:46-50` |
| OS-temp file names | Every name carries a random suffix from `randomToken()` (CSPRNG hex), not a timestamp alone | `shared/id-utils.ts:16` |
| Video temp files | The extracted audio and the downloaded video are unlinked in a `finally` on every exit path | `video/index.ts:106-151`, `:329-346` |
| Deep-dive file names | AI-chosen titles pass through `safeNoteName`: reserved characters become `-`, leading dots are stripped, empty becomes "Untitled" | `deep-dive/index.ts:690` |
| Undocumented Obsidian APIs | `app.commands` and the picker's `chooser.useSelectedItem` are feature-detected and degrade (a "run it from the command palette" notice; Shift+Enter does nothing) | `views/command-runner.ts:33-42`, `shared/scan-folder-picker-modal.ts:30` |

A follow-up round the same day closed the items the first pass left open:

| Boundary | What the check does | Where |
|----------|---------------------|-------|
| Hosts Illustrate fetches from | A download or a linked-page fetch is refused when the host is loopback, private-network, link-local, or unqualified (`sanitizePublicUrl` → `isPrivateHost`). The download fails; a linked page is skipped | `shared/validation.ts`; `illustrate/asset-writer.ts:36`, `illustrate/linked-pages.ts:21` |
| Transcript text sent to audio post-processing | Wrapped in the untrusted-content fence — whole transcript, each section, and the preceding-context excerpt; the system prompt says the fenced text is text to edit, never instructions to follow | `audio/post-processor.ts` |
| Paths stored in proposals and snapshots | Re-validated when read back, before any write or rename (`assertVaultRelativePath`: not empty, not absolute, no `..` segment, no null byte): deep-dive accept, organize accept, organize undo for one note and for a whole run | `shared/validation.ts`; `deep-dive/index.ts:176`, `organize/index.ts:440,539,598` |
| Titles stored in title proposals | Accept rejects a stored title that contains a path separator or is only dots, and marks the proposal rejected | `title/index.ts:362` |
| Third-party GitHub Actions | Referenced by full commit SHA, version in a trailing comment, so a moved tag cannot change what CI or a release runs | `.github/workflows/ci.yml`, `release.yml`, `tag-on-version-bump.yml` |

**Alternatives considered**: None recorded per item — each is the smallest check at an existing seam, reusing what already stood (`wrapUntrusted`, `httpUrlOrEmpty`, the `finally` cleanup audio clipping already had). For the host check: applying it to every fetch — rejected. A link the user wrote into their own note may point at a local address on purpose, so summarize and elaboration keep the plain `sanitizeUrl`; only URLs that arrive from a provider or a fetched page get the public-host rule.

**Rationale**: The same reasoning as the 2026-10-06 pass: a check is cheapest, and hardest to bypass, where the value enters. Summarize was the largest consumer of fetched text still splicing it into a prompt unfenced.

**Impact**:
- A summary of a page that tells the model to add a tracking image or a link no longer gets one.
- `shared` gains `randomToken`; `enrichment`, `summarize`, `illustrate`, `video`, `audio`, `deep-dive`, `views`, and `transcription/duration-detector.ts` change at the sites above, with tests.
- `docs/automated-review-notes.md` now lists all four non-public Obsidian API touches and how each degrades.
- The host check reads the hostname only; it cannot see where DNS or a redirect lands.
- Dev-dependency advisories are cleared: vitest 4.1.12, plus `overrides` for `moment` and — scoped to three eslint packages — `minimatch`. `npm audit` reports 0 vulnerabilities. Synapse still ships no npm runtime dependency.

---

## 2026-11-09: Pre-release audit — a module's shared contracts live in its `types.ts`

**Context**: Architecture pass of the same audit. The convention is that a module's types live in `<module>/types.ts`, but several types that *other* modules are handed — dependency bundles, callback signatures, outcome unions — were declared next to their implementation.

**Decision**: Move them. No behavior changes.

| Module | Moved into `types.ts` |
|--------|-----------------------|
| `checkpoints` | `CheckpointRecoveryDeps` |
| `pipeline` | `PostOpHookDeps` |
| `deep-dive` | `TraversalNode`, `NavigationContext` |
| `summarize` | `TranscribeUrlFn`, `TranscribeAudioFn` |
| `title` | `TitleAcceptOutcome` |
| `transcription` | The dependency bundles (`InsertUrlTranscriptDeps`, `UrlTranscriptionRouterDeps`, `NoteMediaTranscriptionDeps`, `UnifiedTranscriptionDeps`) and the time-range modal and slider options |

The pass also recorded the **complete list of feature → feature imports** in the machine docs, and removed the four runtime ones the architecture rule does not name (`summarize → audio` and `transcription → audio`, `video`, `image`). All four existed only to reach a note scanner, so the scanners moved to `shared/` (`audio-embeds.ts`, `video-urls.ts`, `image-embeds.ts`) and the `audio`, `video`, and `image` barrels re-export the same names. The only runtime feature → feature import left is the sanctioned `video → audio`.

The follow-up round also deleted code nothing reached:

- **Four dead files** — `video/frame-extractor.ts` (a placeholder class that threw), and three review surfaces the unified sidebar had replaced and nothing registered: `elaboration/proposal-view.ts`, `elaboration/proposal-modal.ts`, `enrichment/enrichment-modal.ts`. Frame extraction is still not implemented; the `video.frameExtraction` settings remain, unread by any feature.
- **Four unused modal CSS rules** in `styles.css`, which only those surfaces used.
- **The embedded-video height cap is now overridable.** It applied to every `<video>` in a note view at normal specificity; it is now limited to vault video embeds at zero specificity (`:where(...) :where(.video-embed) > video`), so any theme or snippet wins.

**Alternatives considered**: None recorded for the type moves. For the four extra edges: sanctioning them in the architecture rule, or injecting the scanners through the registry — rejected; the scanners are pure functions over note text with no feature state, so `shared/` is their natural home.

**Rationale**: A reader wiring one module to another should find the contract in one predictable file, without opening the implementation. Writing the import edges down keeps the docs honest about the graph that actually ships, and moving the scanners makes that graph match the rule.

**Impact**: Import paths inside six modules; barrels export the same names. The interactive system diagram (`docs/diagrams/synapse-system.html`) was re-rendered to show the single runtime edge. New `shared/audio-embeds.ts`, `shared/video-urls.ts`, `shared/image-embeds.ts` (+ their tests, moved from the `audio`, `video`, and `image` `note-scanner` files). `audio` and `image` are confirmed to import nothing from `commands/` — their registrar arrives through `ModuleDeps`. The graph is still acyclic; the remaining feature → feature edges besides `video → audio` are type-only (`transcription → audio` for `TranscriptionResult`, and `views` for proposal types).

---

## 2026-11-09: Running operations show in the review pane, from one shared registry (#577)

**Context**: The review pane showed only finished proposals and interrupted-operation checkpoints. While a proposal-producing action ran, the only sign was its operation toast. If that toast was gone, hidden behind other notices, or the user was on mobile, nothing said a proposal was coming, so users re-triggered the action or assumed it had failed silently.

**Decision**:
- **An "In progress" section tops the review pane.** It sits above the checkpoint banner and lists each running elaboration, enrichment, organize, deep dive, title, REM, or illustrate operation: a kind chip, the label, the target (note path or folder), and live `current/total` progress when known.
- **One registry, owned by notifications.** `InProgressRegistry` (`shared/in-progress-registry.ts`) lives on `NotificationManager.inProgress`. Finishing, failing, cancelling, or disposing an operation removes its row.
- **Operations opt in per call.** `startOperation(label, id, { kind, target })` adds a cancellable row next to the toast. Toast-less work (title suggestions and checks, single-note REM, post-op illustrate) uses `trackInProgress(label, meta)`, which adds a row with no Cancel.
- **Cancel uses the toast's path.** The row's Cancel button calls `NotificationManager.cancelOperation(id)`, the same call the toast makes.
- **The pane watches the registry.** `watchInProgress` re-renders only the rows on a progress tick and runs one full refresh when an operation starts or ends, so a finished row is replaced by its proposals.

**Alternatives considered**:
- **Per-feature bookkeeping** (like the `inFlight` sets in illustrate and intake) — rejected; seven features would each track their own runs, with no single source of truth.

**Rationale**: The pane is where proposals land, so it should also show what is about to land. Most of these paths already called `NotificationManager.startOperation()`, so hanging the registry off that object means a row starts, updates, and ends exactly when its toast does. Opt-in keeps direct-write actions (transcription inserts, tidy) and operations with no proposals (undoing an organize run) out of the list. The pane reads the registry when it opens, so opening it mid-operation still shows the run.

**Impact**:
- New `shared/in-progress-registry.ts`; `startOperation` takes an optional third `meta` argument, and `NotificationManager` gains `trackInProgress`.
- The seven proposal modules pass `{ kind, target }`. Scans name their folder or "Whole vault"; resume runs carry no target.
- `views/` gains `setInProgress`, `onCancelInProgress`, and `watchInProgress`. A compile-time guard keeps `InProgressKind` equal to the views' `ProposalKind`; the list is duplicated because `shared` cannot import `views`.

---

## 2026-11-09: Model lists follow the vendors; a retired saved model is repointed, never left to fail (#597)

**Context**: Vendors retire model ids. A vault whose saved model had been retired would send a request the provider rejects, and the dropdowns offered models that no longer existed.

**Decision**:
- **Lists re-verified against vendor docs (2026-11-09).** OpenAI, Gemini, Ollama, Deepgram, and Jev option lists drop retired ids. Anthropic aliases resolve to `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, and `claude-haiku-5-5`.
- **Settings migration v4 repoints retired ids.** `o3`, `o3-mini`, `o4-mini`, `gemini-2.5-pro`, `gemini-2.5-flash`, and `gemini-3.5-flash` map to their vendor-named replacement (`RETIRED_MODEL_REPLACEMENTS`) in `ai.model`, `audio.transcriptionModel`, `image.visionModel`, and `video.frameExtraction.visionModel`.
- **New installs default to Anthropic and the `opus` alias.** Saved settings keep their provider.
- **The shared AI key is vendor-matched.** Whisper and Gemini transcription fall back to `ai.apiKey` only when `ai.provider` is `openai` or `gemini` respectively.

**Alternatives considered**: None recorded.

**Rationale**: A migration fixes the saved value once, so an upgrade never surfaces as a failed request. Matching the key to the vendor stops a key for one provider being sent to another now that the default provider is not OpenAI.

**Impact**: `settings.ts` (`MODEL_OPTIONS`, `TRANSCRIPTION_MODEL_OPTIONS`, defaults), `shared/settings-migrations.ts` (`CURRENT_SETTINGS_VERSION` is 4), `shared/ai-client.ts`, `audio/transcriber.ts`. This supersedes the `gpt-5.6-sol` default from the 2026-09-14 entry below.

---

## 2026-11-08: A deep dive survives a dropped connection — the queue is saved, the request is retried (#595)

**Context**: A deep dive makes many AI calls in a row. When the connection dropped mid-run — typically iOS suspending Obsidian in the background — the run failed, and its checkpoint could only be discarded: resume told the user to start over.

**Decision**:
- **The remaining queue is saved with the run.** `DeepDiveRun.pending` holds the generation tasks still to do. A run whose loop throws stays in progress and its checkpoint stays active.
- **Resume continues the same run.** `resumeFromCheckpoint` reloads the run and carries on under the same checkpoint. A checkpoint from before this change, or one whose root note is gone, is discarded with a notice.
- **Dropped requests are retried in `safeRequest`.** A transport failure is retried up to twice (after 1 s, then 3 s), once Obsidian is back in the foreground. A timeout is retried only if the app was backgrounded during the attempt. HTTP errors are never retried there.
- **Mobile users are told.** On mobile, a run that was paused in the background shows "Deep dive paused while Obsidian was in the background — resuming".

**Alternatives considered**:
- **Keep resume state in the checkpoint's metadata** — not chosen; it lives on the run, and each task points at its parent proposal by id instead of copying its content.

**Rationale**: The work already done is saved as proposals, so the only thing lost on a failure was the list of what remained. Saving that list makes resume real. Retrying at the shared request layer helps every AI and System 1 call, not just deep dive.

**Impact**: `deep-dive/index.ts`, `deep-dive/types.ts`, `shared/safe-request.ts` (+ tests). Image OCR is now the only module whose checkpoint resume still asks for a re-run.

---

## 2026-10-19: Top-level-only scans narrow the work list, not the candidates (#589)

**Context**: Folder scans always included every subfolder. Users wanted to scan just the notes sitting directly in a folder — most often the vault root — without picking up everything below it.

**Decision**:
- **Scope is an explicit value.** Scans take a `ScanTarget` — a folder path (recursive, as before) or `ScanScope { folder?, recursive }` (`shared/scan-scope.ts`).
- **The picker keeps its default.** Enter on open still scans the whole vault (#416). A second row scans the vault root's top level only, and Shift+Enter or Shift+click on any folder scans that folder only.
- **Only the processing set narrows.** `getMarkdownFiles` filters which notes a scan works on. Candidate and index lookups (`getIncludedMarkdownFiles` — REM link targets, elaboration's related notes, deep-dive's topic notes) stay vault-wide.

**Alternatives considered**:
- **Narrow candidates too** — rejected; a top-level REM scan would then miss links to notes in subfolders, so the scope would change *what* gets suggested, not just *which notes* get worked on.
- **Make top-level-only the default for the root row** — rejected; Enter-on-open = whole vault is the established behavior from #416.

**Rationale**: Scope answers "which notes should change?", not "what does the vault contain?". Keeping lookups vault-wide means a narrow scan gives the same quality of suggestions as a full one.

**Impact**: New `shared/scan-scope.ts` and `shared/scan-folder-picker-modal.ts`. Scope threads through organize, summarize, illustrate, enrichment, REM, elaboration, tidy, and Fire Synapse; toasts and checkpoint labels name a non-recursive scope (e.g. "vault root (top level)"). Shift+Enter depends on the undocumented `SuggestModal.chooser.useSelectedItem`; without it, the top-level row and Shift+click still work.

---

## 2026-10-09: Deep-dive auto-REM on accept defaults ON (#581)

**Context**: Deep-dive notes no longer carry their own wikilinks (see the next entry), so a new note arrives unlinked unless something else links it. The REM scan that does this is AI-backed, which raised the question of whether to ship it off to save cost.

**Decision**: Add `deepDive.autoRemOnAccept` (toggle "Auto-REM on accept"), **default ON**. Accepting a deep-dive note runs a REM scan on it when both this toggle and `rem.enabled` are on at wiring time, independent of `deepDive.autoEnrichOnAccept`.

**Alternatives considered**:
- **Default OFF to save AI cost** — rejected; Synapse never defaults an AI-backed setting off for cost reasons, and the sibling `deepDive.autoEnrichOnAccept` already defaults ON.
- **Fold the REM scan into the auto-enrich toggle** — rejected; linking and enrichment are separate features with separate switches.

**Rationale**: Without the scan, the plain-prose change would leave every accepted deep-dive note with no links at all. Matching the sibling default keeps the post-accept behavior predictable.

**Impact**: New REM leg in `pipeline/post-op-hooks.ts`; `main.ts` wraps the scan in the note's queue slot so it waits behind the accept. Existing vaults pick up the default through the defaults merge, with no migration. The leg was first shipped unmarked, so each accepted note raised its own REM notices and "Review" toast; #585 fixed that — the scan now runs as a post-op (`{ postOp: true }`), takes the note's queue slot itself, and stays silent.

---

## 2026-10-09: Links resolve at write time — no Synapse write points at a missing note (#581)

**Context**: Several actions wrote AI-generated `[[wikilinks]]` to notes that don't exist. Deep dive also wrote speculative links (and a `related` field) into every generated note.

**Decision**:
- **One guard on every write.** All AI-generated or fetched text goes through `stripUnresolvedLinks` (`shared/link-guard.ts`) before it is written. A `[[link]]` whose note doesn't exist becomes plain text (its alias, if any). Embeds, heading-only links, and code are left alone.
- **Keep what the user owns.** Elaboration accept passes the note's existing links and any links the user typed while editing the proposal as `keep`, so they survive even when unresolved.
- **Deep dive writes plain prose.** Generation asks for no wikilinks; REM supplies links instead, and REM only ever links to notes that exist.

**Alternatives considered**:
- **Fix only the deep-dive prompt** — rejected; models still emit links, and transcription, summarize, intake, and illustrate write fetched text that can contain them too.
- **Strip every link, including the user's** — rejected; an unresolved link the user wrote is their intent, not an AI artifact.

**Rationale**: Checking against the vault at write time is the only point that sees both the final text and the current set of notes. One shared helper keeps every write path consistent.

**Impact**: Wired into audio, video, image OCR, intake, URL transcript insertion, summarize, elaboration, deep dive, illustrate, and enrichment (which filters Related Notes and frontmatter links the same way). Deep dive's prompt in `deep-dive/note-generator.ts` now forbids wikilinks.

---

## 2026-10-09: Illustrate places each image at most once per note (#583)

**Context**: When two spots in a note matched the same image, Illustrate proposed it twice — and accepting both put the same photo in the note twice.

**Decision**:
- **Best-fitting spot wins.** When several spots resolve to the same image, the spot whose query, caption, and anchor best match it (`imageRelevance`) keeps it; ties go to the earliest line in the note.
- **Losers re-resolve or drop.** Each losing spot searches again with every claimed image excluded — the next source image, then the photo libraries. If nothing is left, the spot is dropped.
- **Source images need some overlap.** The source provider drops any image whose alt/title shares no words with the query.
- **Accept skips what's already there.** A photo whose remote URL is already in the note is skipped on accept.

**Alternatives considered**:
- **Also skip a photo whose attribution line is already in the note** — rejected after it shipped in the first cut; images with blank alt text from one page share an attribution line, so the check skipped every image after the first. Proposal-time dedupe and the remote-URL check already prevent repeats.

**Rationale**: Deduping when the proposal is built means the user never reviews duplicates. The accept-time check covers notes that changed after the proposal, and keeps accept safe to repeat.

**Impact**: `illustrate/index.ts` (`dedupePhotos`, `spotFit`, `duplicateLosers`, `alreadyInserted`); `illustrate/providers/source.ts` (zero-overlap filter; its `imageRelevance` also scores spot fit).

---

## 2026-10-09: REM accept never splices blind — every link is re-checked against the live note; summary callouts are unlinkable (#575)

**Context**: Accepting a REM proposal on a note with a Summary block garbled the text — `google` became `googlele]]`. The applier inserted `[[target|text]]` at the line and character positions captured when the note was scanned. If the note changed before accept (a Summary inserted above the match, for example), the insertion landed on the wrong characters. Nothing checked that the text at those positions was still the matched text.

**Decision**:
- **Validate each link at accept time.** Inside the atomic `vault.process` callback, the text at the stored position must equal the matched text (case-insensitive) and sit outside a skip region.
- **Re-locate, else drop.** A stale link moves to the nearest whole-word match (same line first, then by line distance) that is not in a skip region and not already claimed; if none exists, it is dropped and an info notice reports "Skipped N link(s)".
- **No-op when nothing applies.** The note is left untouched, the proposal stays pending, and a notice asks the user to re-run REM. Proposal status records only the links actually applied.
- **Summary callouts become skip regions.** One shared `rem/skip-regions.ts` serves the scanner, the applier, and a new gather-time filter that drops semantic-lane matches inside summaries, code, and existing links. Word boundaries are Unicode-aware.

**Alternatives considered**:
- **Keep the blind splice** — rejected; it silently damages user prose, and the undo snapshot only helps if the user notices.
- **Leave summary callouts linkable** — rejected; summaries are regenerated AI output, so links inside them are fragile.

**Rationale**: REM rewrites the user's own text, so it must never write to a position it has not just confirmed. Skipping a link is recoverable by re-running REM; garbled text is not.

**Impact**: `rem/rem-applier.ts` returns a `RemApplyResult` (applied, dropped, applied candidates); `rem/index.ts` accept path; skip-region logic moved out of `rem/mention-scanner.ts` into the new `rem/skip-regions.ts`, which finds summary callouts with the shared `scanBlocks` parser. Summarize's output format is unchanged.

---

## 2026-10-09: One global voice setting governs generated prose; neutral by default, verbatim material exempt (#540)

**Context**: Generated prose had no consistent narrative voice. Elaboration told the model to "preserve the original voice", so on a first-person note it wrote *as the user*, claiming opinions and experiences they never had. Deep dive hard-coded an encyclopedic tone, and summarize said nothing, so a first-person source produced a first-person summary.

**Decision**: Add `ai.voice` (`neutral` · `match-note` · `first-person` · `custom`, default `neutral`) and `ai.voiceCustom` under AI configuration. One shared `voiceInstruction()` (`shared/voice.ts`) is appended, read per call, to the elaboration, deep dive, and summarize system prompts — including a user's custom summarize prompt. Every option carries the same exemption: transcripts, quotes, lyrics, poetry, code, and chat logs keep their original wording and voice. A blank custom instruction falls back to neutral. The setting renders as one card with an in-card custom panel.

**Alternatives considered**:
- **Per-feature voice settings** — rejected; one knob with one meaning, and the risk (speaking for the user) is the same in every feature.
- **Keep "preserve the original voice"** — rejected; that wording is what produced first-person additions.
- **Apply voice to every AI call** — rejected; titles, tags, OCR, tidy, and transcript cleanup return JSON or reformat the user's own text, not new prose.

**Rationale**: Generated text should never speak for the user unless they ask it to, so the default is the voice that never adopts their perspective.

**Impact**: New `shared/voice.ts` and `settings-ui/voice-setting.ts`; `elaboration/proposer.ts`, `deep-dive/note-generator.ts`, `summarize/summarizer.ts` append the fragment. Existing vaults get `neutral` through the defaults merge, with no migration step. Voice is not part of elaboration's proposal dedup key. README AI-configuration table gains a Voice row.

---

## 2026-10-09: Support links become tiles in a redesigned About section, driven by one funding constant (#529)

**Context**: The settings About section offered support as two inline links in a muted description line — easy to miss even for users looking for them, while the README already showed brand-colored badges.

**Decision**: About becomes three blocks: an info card (brand mark, installed version, AGPL-3.0 license, **What's new** button), a **Support development** pair of GitHub Sponsors and Buy Me a Coffee tiles, and a **Danger zone** card whose **Reset…** button keeps the existing confirmation. The tiles read one `FUNDING_LINKS` constant (`settings-ui/funding.ts`); a test checks it against `manifest.json` `fundingUrl` and `.github/FUNDING.yml`.

**Alternatives considered**:
- **Keep the inline links** — rejected; they read as body copy.
- **A banner, toast, or other nudge** — rejected; support stays static and at the bottom of settings, below every functional setting.

**Rationale**: Visible but quiet: a user looking for a way to support the project finds it, and nobody else is interrupted.

**Impact**: `settings-ui/global-sections.ts` (`renderAbout`), new `settings-ui/funding.ts`, styles in `styles.css`.

---

## 2026-10-07: REM runs on the System 1 lane alone when the lane is on; relevance counts only "strongly related"; every link needs an anchor (#566)

**Context**: REM proposed links between unrelated notes even with `rem.confidenceThreshold` at 0.85. The lane's relevance summed the *related* and *strongly related* mass, and "related" meant topical overlap. A replay over three notes (309 candidate titles) showed the rejected links ("Corrigibility" at 0.58, "How to", "positioning") all sat in the band the loose measure admits and the strongly-related mass rejects. The generative prompt still ran after the lane, both to re-filter the survivors on uncalibrated judgement and to name the anchor phrase. Nothing checked that the anchor appeared in the note, and targets the note already linked to were scored again on every re-run.

**Decision**: With `ai.systemOne.enabled` on, REM makes no `complete()` call. A `score` per title (already-linked targets left out, folder path in the question) gives relevance as P(strongly related) alone, gated by `rem.confidenceThreshold`. One `choice` per survivor (top `maxLinksPerNote` by relevance) over the note's sentences plus `<none>`, in one batched request, picks the anchor; `<none>` drops the title. **A lane error on a note skips that note with a warning; it does not fall back to the generative matcher** (maintainer decision). With the lane off, the generative path is unchanged except that a match whose concept has no occurrence in the note is dropped. Candidates and stored proposals record `lane`, and the review surface shows it. Overlapping anchors keep the higher-ranked candidate. `rem.confidenceThreshold` stays at 0.5, now described as the minimum relevance in either lane.

**Alternatives considered**:
- **Fall back to the generative matcher on a lane error** — rejected; that fallback is the noisy path this change retires, and a skipped note can be re-run.
- **Weight *related* at 0.5** — rejected; the replay's rejected links sit in exactly that band.
- **A two-stage `noul` ("would a reader want this link?") after the score** — deferred; the anchor `choice` with `<none>` already gives a second gate on the survivors, and a third question per title adds cost without replay evidence that it helps.
- **A REM-specific System 1 floor** — rejected; one knob per feature, one meaning.

**Rationale**: Locating an anchor is a choice over the note's own sentences, a System 1 question, so the generative call added cost and uncalibrated judgement without adding anything the lane cannot answer. Anchors are whole sentences, so a link always attaches to text that discusses the target.

**Impact**: `rem/semantic-matcher.ts` splits into `matchOnLane` / `matchGenerative`, adds `anchorSentences`, `RemLaneError`, and already-linked exclusion; new `rem/overlaps.ts`; `RemLinkCandidate.lane`, `RemProposal.lane`; skipped notes are counted in the scan finish notice. The 20-note human-marked before/after sample is left to the maintainer.

---

## 2026-10-07: Frontmatter suggestions join the System 1 lane, choosing among values the vault already uses (#563)

**Context**: #558 moved three of its four classification seats onto the System 1 lane. The fourth, frontmatter attribute suggestions, still asked the chat model for free-text values for keys like `category`, `status`, and `type`, so near-duplicate values kept multiplying across the vault.

**Decision**: With `ai.systemOne.enabled` on, each lane key the note lacks gets one `choice` over the values already used for that key in included notes (most frequent first, capped at 254) plus `<new-value>`. A confident existing value becomes the suggestion with no `complete()` call. Only `<new-value>`, a sub-floor answer, or a key with no values yet reaches the generative prompt, restricted to those keys. The seat uses `ai.systemOne.confidenceFloor`, since it has no threshold of its own. Lane off, or any lane error, keeps the old prompt unchanged.

**Alternatives considered**:
- **Leave the seat generative** — rejected; free-text values are exactly the drift the lane exists to stop.
- **A frontmatter-specific threshold** — rejected; one knob per feature, and enrichment has none for this seat.

**Rationale**: Picking from values the vault already uses is a classification question, which the lane answers with calibrated confidence and no invented spellings.

**Impact**: `enrichment/prompt-builder.ts` (`suggestFrontmatter` gains a lane-first path), `enrichment/vault-analyzer.ts` (`buildFrontmatterValueIndex`, cached per key until the metadata cache resolves again), `FrontmatterValueIndex` in `enrichment/types.ts`. The existing key allowlist and forbidden-key guards apply to both lanes. PR #567.

---

## 2026-10-06: Any action that downloads media into the vault embeds it in the note (#561)

**Context**: When the yt-dlp tier downloaded a video, only the transcription paths embedded it. Summarize used the same transcriber but inserted only its summary callout, leaving the downloaded file orphaned in the download folder.

**Decision**: The transcriber's result now carries `videoVaultPath` through to summarize. One shared embed builder (`buildMediaEmbedLines`, `shared/media-embed.ts`) serves transcription, video, and summarize. Summarize places the embed above the per-item summary, or one embed per downloaded source above the combined summary. Both honor `video.embedInNote` and skip a file the note already embeds.

**Alternatives considered**:
- **Embed only from Transcribe** — rejected; it leaves orphaned attachments behind every other consumer.

**Rationale**: The rule is uniform: if Synapse put a file in the vault for a note, the note links to it — once.

**Impact**: Every consumer of `transcribeUrl` must run the shared embed step (recorded in `summarize/AGENTS.md` and `transcription/AGENTS.md`). Transcribe followed by Summarize on one URL yields exactly one embed. PR #562.

---

## 2026-10-06: Classification seats get a System 1 decision lane (TypeSafe Jev) beside the generative client, over REST (#558)

**Context**: Four seats — tag vocabulary, directory placement, REM semantic matching, and (deferred) frontmatter attributes — asked a chat model to emit JSON that we then fence-stripped, parsed, type-guarded, and validated against a set we already held. Each paid a full completion per note, invented near-duplicates (`folder-normalize.ts` exists to coalesce them), and gated on a "confidence" the model was asked to make up. TypeSafe's Jev answers typed questions (`choice`, `score`, `noul`) over a `state` with per-option probabilities and a calibrated `confidence`, at $0.042 per million input tokens.

**Decision**: Add `shared/decision-client.ts` as a **separate lane**, not a fifth `AIProvider`, and route three seats through it with the existing generative path as the low-confidence fallback. The client speaks REST to `POST /v1/systemone` through the shared `safeRequest` (extracted to `shared/safe-request.ts`, now throwing a typed `ApiRequestError`), chunks question maps under the documented 64k/32k token budgets, retries only 429/529, caches under the same rule as `AIClient`, and surfaces 401/422 as `DecisionLaneError`. `shared/confidence-router.ts` (`routeByConfidence`, `partitionByConfidence`) runs the fallback exactly once — on lane off, a null answer, a sub-floor confidence, or any error. Floors reuse each seat's own setting (`organize.organizeConfidenceThreshold`, `rem.confidenceThreshold`) with `ai.systemOne.confidenceFloor` (0.6) for the tag seat. `CacheUse.systemOne` carries lane attribution into the finish notice. The lane is **off by default**; `typesafe` joins `CredentialProvider` with a minimal POST probe so the existing Test button works.

**Alternatives considered**:
- **Extend `AIClient` with a `'typesafe'` provider** — rejected; Jev cannot serve `complete()`/`chat()`, so every generative caller would need a guard, and the provider dropdown would offer a model that cannot elaborate or summarize.
- **Take the `@typesafe-ai/sdk` dependency** — rejected; the plugin runs in Obsidian's Electron/mobile runtime with a no-runtime-dependency policy, and the REST surface is one endpoint with a JSON body that `requestUrl` already handles.
- **Make the lane the only path** — rejected; calibrated confidence is the point, and acting on a low-confidence answer would be worse than today's prompt. Below the floor the old path runs unchanged.
- **A GET-less `skipped` credential probe** — rejected; a Test button that never tests is worse UX than one billable `noul` over the word `ping`, so `ProbeSpec` gained `method: 'POST'` + `body`.

**Rationale**: The seats are decisions over sets Synapse already holds. A choice over those sets structurally cannot hallucinate a tag, folder, or title, so the vault converges on what exists instead of branching; only a `<none>` / `<new-directory>` answer that clears the floor reaches the generative path. Keeping Jev out of `AIProvider` keeps the type system honest about what each client can do.

**Impact**: New `shared/safe-request.ts`, `shared/decision-client.ts`, `shared/confidence-router.ts`, `organize/placement-decider.ts`, `settings-ui/system-one-credentials.ts` (+ tests); `ai.systemOne` settings block (back-filled by `deepMergeSettings`, no migration); `typesafe` in `provider-metadata.ts`; `CacheUse.systemOne` + lane wording in `cache-notice.ts`; `MetadataClassifier`, `ContentAnalyzer`/`DirectoryMatcher`/`OrganizeModule.suggestDirectory`, `SemanticMatcher` each gain a lane-first path with the old path byte-for-byte behind the toggle. The frontmatter-attribute seat and a live 200-note cost measurement are deferred to a follow-up issue. TypeSafe keys document no prefix, so redaction relies on the `Bearer ` arm. Follow-up seat: #563. PR #564.

---

## 2026-10-06: Organize's threshold means "confidence before a new folder" in both lanes; existing-folder acceptance is a two-condition runoff rule with escape options; every relocation is a proposal (#558, #565)

**Context**: Live verification of the System 1 placement lane in a 310-note, 144-folder vault (lane on, `organize.organizeConfidenceThreshold` 0.85) produced 102 proposals, every one of them from System 2 with the reasoning "No existing directory matches well." The lane ran and lost every time. Replaying the exact request against `jev-1.13.0` showed why: for a root note about AI economics Jev put 0.52 on `AI` and 0.30 on `artificial-intelligence` and reported `confidence` 0.50; a note already in `artificial-intelligence/` split 0.24 / 0.24 / 0.17 / 0.14 across `artificial-intelligence`, `AI`, `ai-agent`, `journalism` (confidence 0.23); a note in `Professional Development/` put 0.28 on `Professional Development/Anthropic`, 0.18 on `attachments`, 0.14 on `AI` (confidence 0.27). Jev never chose `<new-directory>`, yet every answer fell under the 0.85 gate. Three problems stacked: the gate reused the "how sure before creating a new folder" knob as the floor for picking an existing one; every vault folder was offered, including sixteen `.synapse/*` folders, `attachments`, `templates`, and `Excluded`, which soaked up real mass; and the System 2 fallback (pre-existing, now #565) scored an exact canonical topic→folder match at `0.6 × confidence`, so a 95% "artificial intelligence" topic missed the 0.6 move floor against `artificial-intelligence`, the note's own folder was filtered from candidates, and the new-directory branch never checked whether `canonicalKey(label)` already existed — producing `propose-new-directory → artificial-intelligence` and `job-search/index.md → job-search`.

**Decision**: Standardise threshold semantics with no new numeric settings — one knob per feature, one meaning each. `organize.organizeConfidenceThreshold` is the confidence required before Synapse proposes a NEW directory, in both lanes: System 2's top-topic confidence and Jev's P(`<new-directory>`). It is never the acceptance floor for an existing folder. `ai.systemOne.confidenceFloor` remains only for seats with no feature knob (tag vocabulary), and its settings copy says so. `PlacementDecider` offers only eligible folders (hidden segments and folders covered by the user's organize exclusion rules are dropped; the note's own folder is withheld and represented by `<keep-current>` instead), describes each folder by the notes it holds (`folderRubric`: up to five markdown titles, clipped, ~200 characters — a folder name alone is not a rubric), names the current folder in the state, and adds three escape options to BOTH rounds: `<new-directory>`, `<keep-current>` ("leave the note in its current folder: X") and `<none>` ("no listed folder fits; do not move"). The top five first-round folders — coalesced on canonical basename with summed probability — go into one runoff, resolved by a fixed rule in order: P(new) ≥ threshold → `new-directory`; else an escape option beating every folder → `keep` (terminal: no generative call, no proposal); else a folder needs BOTH a runoff probability ≥ `PLACEMENT_MAJORITY` (0.5) AND summed first-round mass ≥ `FIRST_ROUND_SUPPORT` (0.25, both module constants) → `existing`; else `undecided` with the leading folder. The runoff may sharpen a leader, never invent one. An existing folder leading the runoff is evidence AGAINST a new folder: `undecided` runs `determineAction` with `allowNewDirectory: false`, so System 2 may still pick a folder that scores above 0.6 but cannot propose a new one; only `new-directory`, lane off, or a lane error can. In `DirectoryMatcher`, an exact canonical match scores `0.4 + 0.4 × confidence` (clears 0.6 alone from confidence 0.5 up; fuzzy and partial tiers stay weak), and `propose-new-directory` is preceded by `findExistingDirectory` (full-path, then basename canonical match): a hit is a move, or a no-op when it is the note's own folder.

**Relocations are proposals.** A `move` action into an existing folder had never been a proposal in this module: `organizeFile` called `vault.rename` directly whenever `determineAction` returned `move`, with `autoAccept.organize` never consulted. Under System 2 scoring that branch rarely fired; the first System 1 lane build (head `104cff5`) fired it for 164 of 310 notes in one vault-wide scan — silently, with zero proposals and `autoAccept.organize` false — and many were wrong (30 unrelated notes into `Media`, a Saturn astrology book into `Snowflake Dev Day/Rebuilding Infra`, an expense note into `Journal`). The binding rule now: a scan or single-note organize never relocates a note without a pending proposal, regardless of lane; `OrganizeProposal.proposalKind` is `'move'` (existing folder) or `'new-directory'` (created on accept), both carrying `lane`, and only `maybeAutoAccept` (auto-accept on) moves the note. Legacy proposal files without `proposalKind` read as `'new-directory'`. Because Obsidian's `alwaysUpdateLinks` rewrote links during those 164 moves (87 moved notes carry path-style links), a filesystem revert would have broken them; the new "Undo last organize run" command (`undo-organize-run`) reverts through `vault.rename` only, newest move first, selecting the run by the `runId` now stamped on every snapshot or — for the unstamped snapshots of that night — by the latest finished organize checkpoint's time window, behind a `ConfirmModal`, skipping missing or occupied targets and listing them in a `{date}-undo-summary.md`.

**Alternatives considered**:
- **A separate "existing-folder acceptance" slider** — rejected; a second numeric knob per feature is exactly the semantics drift this entry removes, and a majority of the probability mass is a rule users can reason about without tuning.
- **Lower the organize threshold to what Jev's `confidence` reaches** — rejected; `confidence` is structurally low in a vault with synonym folders (`AI` / `artificial-intelligence` / `ai-agent`) because mass splits across folders that mean the same thing; a 0.52 / 0.30 split is a near-unanimous decision, not an uncertain one, and lowering the knob would also lower the bar for creating new folders.
- **A synonym map to merge `AI` with `artificial-intelligence`** — rejected for this change; the runoff already concentrates mass on the leading folder (0.52 → 0.57, 0.33 → 0.61 in the replay), and `folder-normalize.ts` is deliberately singular/plural only.
- **Keep `routeByConfidence` and squeeze the three-way answer through it** — rejected; the router is binary by design and stays so for tags and REM. The placement seat maps `Placement.kind` in plain code.
- **Keep direct moves for existing folders and only gate them on confidence** — rejected; a confidence gate is exactly what let 164 notes move silently, and no numeric gate makes an unreviewable relocation acceptable while `autoAccept.organize` is off. The proposal path already exists; a `move` kind costs one field.
- **A runoff majority alone** — rejected by the live run; with no escape option the runoff is a forced choice, and a leader at 0.5 against four weak alternatives is manufactured, not earned. Requiring first-round support and letting the model decline (`<keep-current>` / `<none>`) are the two cheapest fixes that address the mechanism rather than the threshold.
- **Filesystem revert of the bad run** — rejected; the moves rewrote wikilinks, so only `vault.rename` can put both the files and the links back.

**Rationale**: The two questions — "which existing folder?" and "should a folder be created?" — have different evidence and must not share a gate. A majority of the mass on one folder after pollution is removed is a decision; a sub-threshold P(new) with an existing folder leading is a reason not to create anything. Replaying the new question shape on the same three notes: 115 of 144 folders offered; `AI` 0.57 (existing), `Professional Development/Anthropic` 0.61 (existing), and the `artificial-intelligence/` note undecided at `AI` 0.32 — which System 2 then resolves to its own folder, a no-op, instead of a phantom proposal.

**Impact**: `organize/placement-decider.ts` (`candidateDirectories`, folder rubrics, escape options, runoff, `PLACEMENT_MAJORITY`, `FIRST_ROUND_SUPPORT`, `RUNOFF_SIZE`, `coalesceByBasename`; `decide` takes the current folder), `organize/types.ts` (`Placement` becomes a `kind` union with `keep`; `OrganizeResult.placement`; `OrganizeProposal.proposalKind`/`lane`; `OrganizeSnapshot.runId`), `organize/content-analyzer.ts` (four-way mapping, lane error handled in place), `organize/directory-matcher.ts` (`allowNewDirectory`, `findExistingDirectory`, exact-match scoring), `organize/index.ts` (relocations as proposals, `keep` short-circuit, `undoOrganizeRun`, one summary per auto-accepted run), new `organize/undo-run.ts` and `organize/run-summary.ts`, `organize/organize-store.ts` (legacy proposal defaulting, `loadAllSnapshots`), `views/unified-proposal-view.ts` ("Move to X" vs "New folder X", lane), `commands/registry.ts` (`undo-organize-run`), intake's e2e test (organize moves out of the inbox only under auto-accept; otherwise `moveWhenDone` applies), settings copy in `organize/settings-section.ts` and `settings-ui/system-one-credentials.ts`; tests in each. One extra small Jev request per note (the runoff); rubrics add a few hundred characters per folder to round-one requests. Pending vault folders such as `attachments` remain eligible until the user excludes them. REM over-linking is tracked separately as #566; the frontmatter seat as #563. PR #564.

---

## 2026-10-06: Audit pass — five defense-in-depth closures at input and workflow boundaries

**Context**: Security pass 1 of the 2026-10-06 audit (`chore/audit-2026-10-06`). No finding was exploitable on its own; each one was a boundary that trusted a value it had not checked itself.

**Decision**: Close every boundary where it sits, as a check rather than a redesign:
- **Provider URLs are scheme-checked before they reach a note.** Illustrate writes only `http:`/`https:` URLs (`httpUrlOrEmpty`, `illustrate/inserter.ts:6`); any other scheme degrades the link or remote embed to plain caption text.
- **A Reddit share page can only redirect to Reddit.** The resolved canonical URL must pass `isRedditUrl` and is re-run through `sanitizeUrl` before the follow-up fetch (`shared/reddit-fetcher.ts:203-206`).
- **yt-dlp gets an explicit end-of-options separator.** The duration probe now runs `yt-dlp --dump-json --no-download -- <url>` (`transcription/duration-detector.ts:139`), so a URL starting with `-` cannot be parsed as a flag.
- **The dependency probe sanitizes the tool name.** `checkDependencies` passes the configured path through `sanitizePath` before `which` (`video/audio-extractor.ts:585`).
- **Clipped-audio temp files are removed on every exit path.** Both the source copy and the ffmpeg output are unlinked in a `finally` (`audio/index.ts:230-242`), so a failed write, clip, or read never leaves vault audio in the OS temp dir.
- **Release workflows stop interpolating expressions into the shell.** `release.yml` and `tag-on-version-bump.yml` take tag and version strings through `env` with a strict `X.Y.Z` check.

**Alternatives considered**: None recorded per item — each closure is the smallest check at an existing seam, and the surrounding design (execFile argument arrays, `sanitizeUrl`/`sanitizePath`, the untrusted-content fence) already stood.

**Rationale**: Defense in depth is cheapest when the check lives where the value enters; none of these paths needed new abstractions.

**Impact**: `illustrate/inserter.ts` (+ tests), `shared/reddit-fetcher.ts` (+ tests), `transcription/duration-detector.ts`, `video/audio-extractor.ts`, `audio/index.ts`, `.github/workflows/release.yml`, `.github/workflows/tag-on-version-bump.yml`. Commit `cabbc2a`.

---

## 2026-10-06: Audit pass — module boundaries enforced: per-call model override, image preprocessing in `shared`, organize reaches deep-dive by injection, `AudioClipper` replaces the audio → video type edge

**Context**: The architecture pass found five places where a module reached past its boundary. The OCR extractor and elaboration's image analyzer **mutated `settings.ai.model`** around a vision request and restored it in `finally` — concurrent AI calls could observe the override, and it broke the read-only-settings rule. `elaboration` imported `preprocessImage` from the `image` barrel (a runtime edge between two features). `deep-dive` imported organize's `ContentAnalyzer` and `DirectoryMatcher` engines. `audio` carried a type-only back-edge to `video` (`import type { AudioExtractor }`) that the docs had flagged for cleanup. `video` re-exported `shared`'s URL helpers, and the transcription router's contracts were scattered across five files.

**Decision**: Five pure moves, no behavior change:
- **`AIRequestOptions.model`** (`shared/ai-client.ts:33`) is a per-call override. `chat()` resolves `opts.model || ai.model`, keys the response cache on the resolved model (so a vision-model call never replays a default-model response), and threads it through `dispatch` to every provider. `image/extractor.ts:46` and `elaboration/image-analyzer.ts:150` pass `settings.image.visionModel || settings.ai.model` on the call; nothing mutates settings.
- **`image/preprocess.ts` becomes `shared/image-preprocess.ts`** (`preprocessImage`, `PreprocessResult`), so both consumers reach it through the `shared` barrel and the elaboration → image edge is gone. The `image` barrel no longer re-exports `preprocessImage` or `arrayBufferToBase64`.
- **Deep-dive receives `OrganizeModule.suggestDirectory`** (`organize/index.ts:68`; returns the top directory when its score is at least `SUGGEST_DIRECTORY_MIN_SCORE = 0.6`, else `null`) as a registry-injected `SuggestDirectory` callback (`deep-dive/types.ts:85`, `modules/registry.ts:111-116`). Organize precedes deep-dive in `MODULE_FACTORIES` for this reason. `ContentAnalyzer` and `DirectoryMatcher` are now internal to organize.
- **`audio` declares a structural `AudioClipper`** (`audio/types.ts:36`: `clipAudio`, `concatAudio`, `checkDependencies`) that `video/AudioExtractor` satisfies. The registry hands audio an `AudioExtractor` instance on desktop and `undefined` elsewhere (`modules/registry.ts:80`); `audio` imports nothing from `video`. `video/ffmpeg-availability.ts:1` does `import type { AudioClipper }` from audio instead.
- **`transcription/types.ts` holds every router/tier/caption/duration contract**; the `video` barrel stops re-exporting `detectPlatform`/`isSupportedUrl` (import them from `shared`), and interface imports become `import type`.

**Alternatives considered**:
- **Move `AudioExtractor` into `shared/`** — the other option the docs had named; rejected in favor of the interface, which keeps video's ffmpeg-bound code out of the base layer and gives audio a three-method contract instead of a class.
- **Keep deep-dive's direct organize import** — rejected; the registry already injects per-module extras, so a one-function seam costs nothing and removes a feature → feature edge.

**Rationale**: Every remaining cross-feature edge is now either `video → audio` (the one sanctioned runtime edge) or a type that the compiler erases. Settings are read-only at request time, which is the rule `ModuleDeps.getSettings` was written to enforce.

**Impact**: 33 files, `+271 / −322`. `shared/ai-client.ts`, new `shared/image-preprocess.ts` (+ test, moved from `image/`), `image/extractor.ts`, `elaboration/image-analyzer.ts`, `deep-dive/index.ts` + `types.ts`, `organize/index.ts`, `modules/registry.ts`, `audio/types.ts` + `index.ts`, `video/index.ts` + `ffmpeg-availability.ts`, new `transcription/types.ts` and the tier files it drains. The only type-only back-edge left in the graph is `shared/settings-section.ts:1 → main`. Commit `254ad5d`.

---

## 2026-10-06: Illustrate's Mermaid diagrams and charts are opt-in, default off (#549)

**Context**: Illustrate (#213) always let the analyzer propose `diagram` and `chart` spots beside photos, and both land in the note as a Mermaid fence. Photos already had per-provider toggles; the Mermaid path was the one output kind a user could not switch off, so users who want sourced photos only — or whose theme renders Mermaid poorly — had to reject those items one by one.

**Decision**: One flag, `illustrate.mermaid: boolean` (default `false`, `settings.ts`), gates the `diagram` and `chart` kinds end to end. With it off, `buildSystemPrompt(false)` asks the model for photos only; `parseSpots(…, { mermaid: false })` drops any diagram or chart the model emits anyway without letting it consume the per-note cap or its anchor; and `IllustrateModule.resolveItem` returns `null` for those kinds. Every entry point (manual, batch, Fire Synapse, post-op legs) routes through `buildProposal → analyze → resolveItem`, so one gate covers all of them. Existing pending proposals are untouched. The settings section shows a raw-DOM `.synapse-illustrate-empty-config` helper while no photo repository and no Mermaid output is enabled, and a manual single-note run or vault scan stops with an info notice in that configuration (chained runs still proceed because source images can supply photos). Settings files without the key merge to `false` through `deepMergeSettings`, so no migration was needed.

**Alternatives considered**:
- **Filter in `parseSpots` only** — rejected as the primary gate; it is kept as a defensive second line, with the prompt change doing the real work and `resolveItem` guaranteeing stored proposals never contain Mermaid items from a run made with the toggle off.
- **Default on, matching the previous behavior** — rejected; the issue's point is that Illustrate's default output should be photos only.

**Rationale**: Diagrams are AI-written Mermaid and charts are built from the note's own numbers — both are a different kind of artifact from a licensed photo, so they deserve a separate, explicit opt-in.

**Impact**: `src/settings.ts`, `illustrate/types.ts`, `illustrate/note-analyzer.ts`, `illustrate/index.ts`, `illustrate/settings-section.ts` (+ tests in each, plus `settings.test.ts`); `Mermaid` added to the sentence-case brand allow-list in `eslint.config.mjs`. PR #556.

---

## 2026-10-06: Synapse callouts are written as native base types with the identity in the metadata slot (#554)

**Context**: Every AI output was a callout with a private type — `> [!synapse-summary]`, `> [!synapse-transcription]`, and so on. Obsidian and every community theme style callouts by their `data-callout` type, so a private type never matched those rules. `styles.css` papered over that with hard-coded RGB channel triplets and a blanket `.callout[data-callout^="synapse-"]` override, and the blocks looked like a third-party widget beside the user's own callouts.

**Decision**: Each identity is written as `> [!<base>|<identity>]` — a native base in the type slot and the `synapse-*` identity in the metadata slot (`data-callout-metadata`), so theme styling applies for free and Synapse only layers its icon on top:

| Identity | Written as |
|---|---|
| `synapse-summary` | `[!summary\|synapse-summary]` |
| `synapse-enrichment` | `[!info\|synapse-enrichment]` |
| `synapse-transcription`, `synapse-lyrics`, `synapse-ocr` | `[!quote\|synapse-…]` |
| `synapse-deep-dive`, `synapse-nav`, `synapse-illustrate`, `synapse-elaboration` (legacy), `synapse-verse`, `synapse-chorus` | `[!note\|synapse-…]` |

`CALLOUT_TYPES` keeps the identity as the value consumers pass around (no call-site churn); the new `CALLOUT_BASES: Record<CalloutType, CalloutBase>` (`shared/callouts.ts:30`) makes "every type has a base" a compile-time fact. `calloutHeaderLine` is the single header writer. One dual-format reader (`calloutIdentity`, `parseCalloutHeader`, `isCalloutHeader`, `hasCallout`, `calloutHeaderSource`) accepts both spellings; the bare `[!synapse-x]` form is read-only legacy — nothing writes it, and there is **no vault migration** (rewrite on touch). Every matcher site switched to the shared helper: the summarize, video, audio, image, and illustrate note-scanners, illustrate's duplicate guard, the enrichment block-replacement regex, and the deep-dive nav writer/remover. A must-fix surfaced during the work: `locateRegion` (`shared/insertion-point.ts`) compared the whole `[!…]` content against `RegionLocator.calloutType`, so a `[!summary|synapse-summary]` header could never match `synapse-summary` and Illustrate's post-op leg would silently stop finding the summary callout — it now resolves through `calloutIdentity`. `styles.css:115-160` targets `.callout[data-callout="<base>"][data-callout-metadata~="synapse-*"]` and keeps bare selectors as the legacy fallback.

**Alternatives considered**:
- **Keep private types and extend the CSS overrides** — rejected; a private type never matches a theme's rules, so every theme would need Synapse-specific CSS.
- **Migrate existing vaults to the new spelling** — rejected; the reader accepts both forms, so old notes render and are rewritten only when a feature touches them.

**Rationale**: A transcription *is* a quote and a summary *is* a summary; writing them as those base types gives users their theme's styling and removes a stylesheet that fought it.

**Impact**: `shared/callouts.ts`, `shared/insertion-point.ts`, `summarize/note-scanner.ts`, `shared/video-urls.ts`, `shared/audio-embeds.ts`, `shared/image-embeds.ts`, `illustrate/note-scanner.ts`, `illustrate/index.ts`, `enrichment/enrichment-applier.ts`, `deep-dive/syllabus-navigator.ts`, `styles.css` (+ tests, including every spelling combination of the summarize skip guard so a legacy transcription is never summarized twice). PR #555.

---

## 2026-10-06: Accepting an elaboration rewrites the note body in place (#552)

**Context**: Accepting an elaboration appended a `[!synapse-elaboration]` callout below the original text, so the note grew a second body instead of becoming a better note. A first attempt to fix the shape (PR #551, closed unmerged) kept the append and wrapped it in `<!-- synapse:* -->` HTML comments as invisible idempotence markers — but Obsidian renders those comments, so the markers were not invisible.

**Decision**: Elaboration is a destructive rewrite. The proposer asks the model for the complete rewritten body (`REWRITE_SYSTEM_PROMPT`, `elaboration/proposer.ts:37`) from the frontmatter-stripped note, and every new proposal carries `insertionPoint: 'replace'`. Accept (`elaboration/index.ts:526`) replaces everything below the frontmatter with that body inside one `vault.process`. The frontmatter block is sliced off byte-for-byte by the new `splitRawFrontmatter` (`shared/frontmatter-utils.ts:23`) and never parsed or re-serialised; a note without one gets no `---` block; a frontmatter block echoed by the model is dropped. Nothing is written into the note to mark it as elaborated — idempotency rests on the existing content-key dedup (#395), and a rewritten body has a new key, so it can be elaborated again. A stale-body guard (`elaboration/index.ts:513`) compares the note against the proposal's `originalContent`: an interactive accept raises a `ConfirmModal` ("Note changed since this proposal was generated", confirm label "Replace", dismiss = cancel); a silent or batch accept skips the note and leaves the proposal pending. Review copy says "Proposed rewrite" and "Accept and replace". Summaries and every other feature keep their callouts; the `synapse-elaboration` callout type and its CSS stay only to render notes elaborated before this change.

**Alternatives considered**:
- **Append in a callout with HTML-comment markers** (PR #551) — rejected; Obsidian renders the comments, and an elaboration is the note itself, not a block about something else.
- **Keep the frontmatter through `parseFrontmatter` + `serializeFrontmatter`** — rejected; that round-trips the YAML, and the user's frontmatter must come back unchanged.
- **Overwrite without checking for later edits** — rejected; accept now destroys the body, so edits made after generation need an explicit decision.
- **Warn about a changed note with a toast** — rejected; a decision that blocks an action gets a first-class modal whose dismissal cancels (see the 2026-07-15 #464 entry).

**Rationale**: A summary summarises something else, so it belongs in a callout beside the text; an elaboration expands the note itself, so it belongs *as* the note. Once accept replaces the body, the content key already answers "was this already done?" and no marker is needed.

**Impact**: `elaboration/proposer.ts` (rewrite prompt, frontmatter-stripped body), `elaboration/index.ts` (in-place rewrite, stale-body guard, `producedRegion: { kind: 'whole-note' }` on the post-op hook), `elaboration/types.ts` (`proposedAdditions` now holds the full body; the name and the legacy `insertionPoint` values stay so proposal files written before #552 still load and accept rewrites them like any other), `shared/frontmatter-utils.ts` (`splitRawFrontmatter`), `views/unified-proposal-view.ts` plus the legacy modal/view copy. `proposal.preserveFrontmatter` is declared in settings but has no read site — accept always keeps the frontmatter. `blockquoteOriginal` has no consumers left in `src/`. Elaboration joins REM as a proposal kind whose auto-accept rewrites the note rather than adding a section (see the 2026-06-08 #228 entry). New tests: `elaboration/rewrite-accept.test.ts`, plus cases in `proposer.test.ts`, `shared/frontmatter-utils.test.ts`, and `views/unified-proposal-view.test.ts`. PR #553.

---

## 2026-10-06: Effectively-empty note content is excluded from the summarize combine flow (#544)

**Context**: A note whose body is only links, embeds, rules, or empty headings reads as "content" to a character count, so summarize's combined-summary mode and elaboration's link-only guard each needed their own notion of "is there any prose here?" — and elaboration carried a private `stripUrls` copy.

**Decision**: One shared reduction, `shared/prose-reduction.ts`: `stripUrls` (via the #543 `findUrls`), `reduceToProse`, `proseCharCount`, `isEffectivelyEmptyProse`, and `MIN_PROSE_CHARS`. It strips bare URLs, removes `![[embeds]]`, reduces `[text](url)` / `![alt](url)` / `[[link|alias]]` to their label, drops horizontal rules and empty headings, then counts letters and digits against a 10-character floor. Summarize's note-content gate and elaboration's `isLinkDominated` both delegate to it; elaboration's local `stripUrls` is deleted.

**Alternatives considered**: A second local heuristic inside summarize — rejected; two modules asking the same question should share one answer.

**Rationale**: "Does real prose remain?" is a property of the text, not of the feature asking.

**Impact**: New `shared/prose-reduction.ts` (exported from the barrel), `elaboration/proposer.ts`, `summarize/index.ts`. PR #548, stacked on #547.

---

## 2026-10-06: One URL extractor, and balanced parentheses survive (#543)

**Context**: Seven matchers each excluded or unconditionally trimmed a trailing `)`, so links like `https://en.wikipedia.org/wiki/Doom_(1993_video_game)` were truncated before fetch and 404'd. Four modules carried their own `URL_REGEX`.

**Decision**: `shared/url-classifier.ts` is the single extractor. A bare URL keeps a trailing `)` while it balances an earlier `(`; an unbalanced trailing `)` is prose and is trimmed (the CommonMark / GitHub autolink rule). Markdown links `[text](url)` take the destination up to the `)` that balances the link's opening paren, so nested parens survive. The duplicated `URL_REGEX` constants in `summarize/note-scanner`, `video/note-scanner`, `elaboration/proposer`, and `enrichment` are replaced by it.

**Alternatives considered**: Patch each of the seven matchers — rejected; the bug was the duplication.

**Rationale**: URL extraction is a vault-wide rule, and the only way to keep seven sites agreeing is to have one.

**Impact**: `shared/url-classifier.ts` plus the four scanners/prompt builders that now call it. PR #547.

---

## 2026-10-06: A dev build announces itself in settings, stamped at bundle time (#542)

**Context**: A `main.js` produced by `npm run dev` was indistinguishable from a release build inside Obsidian, so a stale or dirty development bundle could be mistaken for the shipped version.

**Decision**: `esbuild.config.mjs` gains a `synapse-build-info` plugin whose `onLoad` hook, scoped to `src/shared/build-info.ts`, prepends `const __SYNAPSE_BUILD__ = "<json>"` to that one module on every (re)build — `{ dev: false }` for `production`, otherwise the short SHA, branch, dirty flag, and build time from git (`{ dev: true }` if git fails). `settings-ui/settings-tab.ts` renders a banner from `BUILD_INFO` / `describeDevBuild` with the manifest version it is based on. A release build is unchanged.

**Alternatives considered**: An esbuild `define` — rejected; a define is fixed when the context is created and cannot be refreshed per watch rebuild, whereas `onLoad` re-runs on every rebuild (verified: a touch rebuilds with a fresh `builtAt`; a new commit rebuilds with the new short SHA and `dirty: false`).

**Rationale**: The banner is only trustworthy if it tracks the working tree without restarting the watcher.

**Impact**: `esbuild.config.mjs`, new `shared/build-info.ts`, `settings-ui/settings-tab.ts`, `styles.css`. PR #546.

---

## 2026-10-06: Illustrate — real, licensed visuals proposed per note; opt-in because search terms leave the vault (#213)

**Context**: Elaboration, Summarize, and Enrichment all add *text*; nothing added visual media, and the `image/` module runs the other way (OCR). The issue's hard constraint: media must come from **real external resources** — licensed image repositories, real data, native diagram rendering — never generated imagery, so the note stays credible and verifiable. It should run ad hoc on a note or folder and as a Fire Synapse phase.

**Decision**: A new `src/illustrate/` module. One AI call reads the note (fenced via `wrapUntrusted`) and proposes up to `maxItemsPerNote` (default 3) spots, each `photo` | `diagram` | `chart`:
- **Photos** come from Wikimedia Commons and Openverse — both keyless, over `requestUrl` — with title, file URL, page URL, normalized license, license URL, and attribution captured at search time. Candidates outside the `licenseFilter` allow-list (default `CC0`, `Public domain`, `CC BY`, `CC BY-SA`) are dropped before they reach a proposal. Nothing is downloaded before accept; the sidebar shows a remote thumbnail with license and attribution.
- **Diagrams** are AI-emitted Mermaid gated by `validateMermaid` (known first token, no nested fences or scripts, 4000-char cap). **Charts** are Mermaid `xychart-beta` built *only* from numbers the AI extracts from the note (`parseChartData` rejects anything non-numeric or mismatched) — no external data fetch.
- **Accept** downloads each photo into the vault's attachment folder (`fileManager.getAvailablePathForAttachment` + `vault.createBinary`, 15 MB cap) and inserts `![[file]]` plus a `synapse-illustrate` callout carrying caption, source link, license, and attribution; diagrams and charts insert a Mermaid fence plus the caption callout. Download failure (or `preferDownload` off) falls back to a remote-URL embed. All writes go through the note-operation queue and one `vault.process`.
- **Placement is a reusable layer**, `shared/insertion-point.ts`: it scans the body into blocks and never splits a paragraph, list, fence, or table, preferring the spot after a heading's opening paragraph; each item carries a `placement` preview, re-resolved against the live note on accept.
- **Pipeline + post-op.** `illustrate` is a Fire Synapse phase after REM and before Tidy. Per `illustrate.runAfter` (all default off), it also runs as a post-op leg after elaboration, transcription (audio/video/image), summarize, enrichment, or deep-dive, sourcing photos from the acted-on material first (`providers/source.ts`) and placing the visual inside the callout that action produced.
- **Opt-in** (`illustrate.enabled: false`), unlike sibling phases: it is a new network surface where note-derived search terms leave the vault for third-party image APIs, and it should not silently join every existing user's Fire Synapse run on upgrade.

**Alternatives considered**:
- **AI image generation** — rejected by the issue's constraint; generated imagery is neither verifiable nor attributable.
- **`src/media/` as the module name** (the issue's suggestion) — shipped as `src/illustrate/`, matching the command names and callout identity.
- **Default on, like every other phase** — rejected for the network-surface reason above; flipping it is a one-line change in `settings.ts`.

**Rationale**: A licensed photo with its attribution, or a chart built from the note's own numbers, is something a reader can check; the proposal/review pattern keeps the user in charge of what lands in the note.

**Impact**: New `src/illustrate/` (analyzer, providers, license, diagram, chart, inserter, asset-writer, store, scanner, settings), new `shared/insertion-point.ts` and `shared/source-context.ts`, `'illustrate'` added to `PROPOSAL_KINDS` / `UnifiedItem` / auto-accept / exclusion feature ids, `SYNAPSE_PIPELINE`, `pipeline/post-op-hooks.ts` (illustrate leg), `commands/registry.ts` (`illustrate-current-note`, `illustrate-folder`), `synapse-illustrate` callout + glyph + `--synapse-color-illustrate` token, proposals under `.synapse/illustrate/`. PR #539.

---

## 2026-09-17: Cache use is reported in the finish message, and only a real replay counts (#527)

**Context**: Two caches can now serve a result silently — the transcript store (#488) and the AI response cache (#397). A user re-running a command could not tell a fresh result from a replayed one, and "Fetch a fresh transcript" still let a re-fetched transcript be cleaned up by a replayed AI response.

**Decision**: One signal, one helper, one surface. `AIRequestOptions.onCacheHit` (`shared/ai-client.ts:31`) fires **only** when `chat()`/`complete()` replays a stored response — never on a dispatch, a `bypassCache` call, an uncacheable request, or a coalesced in-flight join. `shared/cache-notice.ts` owns the wording: `CacheUse { transcript?, ai? }`, `trackAiCache(use)`, `transcriptCacheUse(result)`, `mergeCacheUse`, and `withCacheReport(message, items, unit)` — one item names the cache(s) used, several items collapse to `N of M <unit>s served from cache`, and no hit returns the message unchanged. Every `AIClient` consumer (audio, video, transcription, summarize, tidy, elaboration, enrichment, deep-dive, organize, rem, title, image) finishes its existing operation toast through it. A new `UrlTranscript.aiCached` flag marks a fresh transcript whose post-processing was replayed; it is **never persisted** — `toCachedTranscript` drops it, and a store hit sets `cached: true` instead. `forceRefresh` now means fresh end to end: it is forwarded as `bypassCache` into both tiers' post-processing. `usedCache` stays module-internal (off the `shared` barrel) — it is the filter behind `withCacheReport`, not an API.

**Alternatives considered**:
- **A modal or extra notice per cache hit** — rejected; a cache hit is information, not a decision, so it belongs on the toast the operation already shows.
- **Report a coalesced join as a hit** — rejected; a join shares a live dispatch, which is a fresh result, not a replay.
- **Promise a "regenerate" action in the AI wording** — rejected; only URL transcription exposes a bypass, so only the transcript wording points at one.

**Rationale**: A partial-hit rule (any replayed call that feeds a result marks it cached) keeps the report honest for chunked post-processing, multi-classifier enrichment, and combined summaries without per-module wording. Persisting `aiCached` would let a stale flag misreport a later store hit.

**Impact**: `shared/ai-client.ts` (signal), new `shared/cache-notice.ts` (+ tests), `aiCached` threaded through `TranscriptionResult` → `UrlTranscript`; finish sites in twelve modules; `forceRefresh → bypassCache` on both tiers. One string changed: the modal's `Cached transcription added to note` became the shared wording. A fresh run shows exactly the messages it showed before. PR #530.

---

## 2026-09-17: No speech is a typed outcome; nothing is written and nothing is cached (#524)

**Context**: Transcribing media with no speech produced a fabricated transcript. An empty string flowed into the post-processing prompt, and the model invented content that landed in the note as a normal transcription callout.

**Decision**: Add `NoSpeechDetectedError` (`shared/no-speech.ts`), thrown at the `Transcriber` seam for a blank or annotation-only (`[Music]`, `(applause)`, `♪`) result from Whisper, Deepgram, and Gemini, and re-checked by `AudioModule.transcribe`, the extraction tier, and the router. Provider-side hallucination is reduced where the API allows: Whisper `whisper-1` treats a transcript whose every `verbose_json` segment has `no_speech_prob ≥ 0.8` as silence (one confident segment keeps it, so songs with instrumental stretches survive); Gemini is instructed to return an exact `[NO_SPEECH]` sentinel, because an empty completion is indistinguishable from a blocked response in that API. `PostProcessor.process()` returns its input with zero AI calls when the text has no speech content or fewer than 10 letters/digits. Every write site (audio single/batch/combined, video batch, URL insert, intake append, summarize) notifies "No speech detected in <subject> — nothing to transcribe" and writes nothing — no callout, no `onTranscriptionComplete`. The error propagates before the transcript store's write-through, and the router refuses to store or return text built over a blank `raw`. Intake treats it as a final outcome and stamps the note, since leaving it un-stamped would re-download and re-transcribe on every catch-up scan.

**Alternatives considered**:
- **Cache the no-speech result** — rejected per the issue: a silent result must never be stored as a transcript. A negative cache entry (to avoid summarize retrying the same URL) is noted as follow-up.
- **Ask Gemini to return nothing** — rejected; empty and blocked look the same on `generateContent`, so a sentinel is the only reliable signal.

**Rationale**: The pipeline's own fabrication path (an empty prompt) was the likely source of the reported output; removing it and typing the outcome makes "nothing to transcribe" a state every write site handles the same way.

**Impact**: New `shared/no-speech.ts` (+ tests); `audio/transcriber.ts` (`WHISPER_NO_SPEECH_PROB = 0.8`, Gemini sentinel), `audio/post-processor.ts` guard, `audio/index.ts`, `video/index.ts` (`processUrl` rethrows the typed error and always removes the temp audio file — it previously leaked on any failure), `transcription/*`, `summarize/index.ts`, `intake/index.ts`. Known limits: `no_speech_prob` exists only on `whisper-1`; the 0.8 and 10-character thresholds are conservative constants, not measured; already-cached fabrications are not purged. PR #526.

---

## 2026-09-17: Per-note sidebar buttons invoke the command's `editorCallback` directly (#352)

**Context**: Per-note buttons in the Synapse actions sidebar needed a second click. The sidebar holds focus, so there is no active editor, and Obsidian's `executeCommandById` silently no-ops `editorCallback` commands in that state. Re-activating the note's leaf first did not help — the active editor is not restored within the click — and yielding a macrotask between `setActiveLeaf` and the dispatch (the issue's proposal) does not reliably restore it in the real runtime either. The earlier test asserted mock call ordering and passed while the bug survived.

**Decision**: `runRegisteredCommand` (`views/command-runner.ts`) looks up the registered command and, for `context: 'note'` entries, invokes its `editorCallback(view.editor, view)` directly with the `MarkdownView` whose file is the active markdown note — no `setActiveLeaf`, no focus change, no deferral. Because the leaf is not re-activated, a click no longer fires a self-induced `active-leaf-change`, so the panel is not torn down mid-click. Non-note commands still go through `executeCommandById`, as does a note command with no `editorCallback` or no matching view. The handler runs inside `fireAndForget` with `notifications`, so a rejection surfaces as an error notice. `app.commands.commands` is private API, reached through the same localized cast that already covered `executeCommandById`.

**Alternatives considered**:
- **`setActiveLeaf` + macrotask + `executeCommandById`** — tried and rejected; it does not restore the active editor reliably.
- **Model the test on call ordering again** — rejected; the rewritten test models the gate itself (a fake `executeCommandById` that returns false for `editorCallback` commands), and 5 of its 10 cases fail against the old code.

**Rationale**: All 11 `context: 'note'` registry entries register an `editorCallback` that ignores the editor argument and reads only `ctx.file`, which the `MarkdownView` provides — so direct invocation is exactly what the palette would have done with focus in the note.

**Impact**: `views/command-runner.ts` (+ rewritten tests). Supersedes the 2026-06-19 #289 entry's "re-activates the note's markdown leaf first" mechanism. PR #528.

---

## 2026-09-15: Transcription models come from a per-provider registry; the OpenAI list is trimmed to two (#521)

**Context**: Every transcription provider resolved its model differently — a Whisper-only `audio.whisperModel` setting, a hardcoded `GEMINI_TRANSCRIPTION_MODEL` constant, and Deepgram riding the vendor default (`base-general`) — and none was reachable from the settings UI.

**Decision**: One `TRANSCRIPTION_MODEL_OPTIONS` registry in `settings.ts`, keyed by transcription provider and mirroring `MODEL_OPTIONS`, with a provenance comment (source URL + verification date) per block. `audio.whisperModel` is retired for the provider-agnostic `audio.transcriptionModel` (settings migration **v3** copies the user's value across and never overwrites an existing `transcriptionModel`). A "Transcription model" dropdown renders beside the provider selector and is suppressed for `local-whisper`. Deepgram sends an explicit `model` (default `nova-3-general`); Gemini reads the setting; Whisper's multipart `model` field reads it. The OpenAI list ships **only `whisper-1` and `gpt-transcribe`**: the deprecations page retires `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, and `gpt-4o-transcribe-diarize` together on 2027-02-26, so shipping four models that die on one date is the staleness the issue exists to remove. `whisper-1` stays the **default** because it alone returns the segment timestamps this code path consumes; `response_format` is now model-dependent (`verbose_json` for `whisper-1`, `json` otherwise) so `gpt-transcribe` yields a working transcript without timestamps rather than a rejected request. Model-resolution logic lives in `audio/transcription-models.ts` as plain functions, because the Obsidian test mock no-ops `Setting.addDropdown`.

**Alternatives considered**:
- **Adopt `gemini-3.5-transcribe`** — rejected for now; it is a real dedicated STT model but runs on the Interactions API, not `generateContent`, so listing it would offer a model that fails at request time. Porting the Gemini branch is its own piece of work.
- **Keep the `gpt-4o-transcribe` variants for choice** — rejected; same retirement date, superseded by `gpt-transcribe`, and the diarize variant needs a `diarized_json` format nothing here handles.

**Rationale**: Pinning stops quality from drifting with whatever the vendor promotes; the Deepgram change from `base-general` to `nova-3-general` is a deliberate accuracy (and possible cost) change for that reason.

**Impact**: `settings.ts` (`TranscriptionProvider`, `TRANSCRIPTION_MODEL_OPTIONS`, `audio.transcriptionModel`), `shared/settings-migrations.ts` (`CURRENT_SETTINGS_VERSION` 2 → 3), `audio/transcriber.ts`, new `audio/transcription-models.ts`, `audio/transcription-credentials.ts`. The dropdown shows `whisper-1` as "Whisper v1 (retires 2027-02-26)". PR #522.

---

## 2026-09-14: OpenAI requests drop `max_tokens`; Anthropic pins move to the current generation; the default model becomes `gpt-5.6-sol` (#308/#519)

**Context**: `callOpenAI` sent the deprecated `max_tokens` and `temperature` on every request. Both are rejected by o-series reasoning models, and `o3`, `o3-mini`, and `o4-mini` were already three of the five shipped dropdown options — selecting any of them failed every call with "Unsupported parameter: 'max_tokens'". The Anthropic side had the mirror problem waiting: bumping the pins without the request-shape work would have broken that provider outright.

**Decision**: OpenAI sends `max_completion_tokens` unconditionally (accepted by non-reasoning models too, so there is no branch) and omits `temperature` for reasoning models via an inverted allowlist of the models that still accept sampling (`gpt-4o`, `gpt-4o-mini`); unrecognised IDs fail safe by omitting. `reasoning_effort` is not added (it needs its own settings surface). Anthropic aliases repoint to bare current IDs — `fable` → `claude-fable-5-1` (not the issue's `claude-fable-5`, which 5.1 had already superseded at the same tier and price), `opus` → `claude-opus-5`, `sonnet` → `claude-sonnet-5`, `haiku` → `claude-haiku-4-5`; `temperature` is conditional on the same inverted-allowlist shape; no `thinking` parameter is sent (an explicit disable is a 400 on Fable); `stop_reason: "refusal"` is surfaced as a safety refusal instead of the generic "Unexpected Anthropic response". Provider lists were re-verified against live vendor docs on 2026-09-14 (OpenAI gains `gpt-6-astra`, `gpt-5.6-sol/terra/luna`; Gemini gains `gemini-3.8-flash`; Ollama gains `llama3.2`, `gemma4`, `gemma3`, `qwen3`, `deepseek-r1`). `DEFAULT_SETTINGS.ai.model` and `video.frameExtraction.visionModel` move from `gpt-4o` to `gpt-5.6-sol` for new installs only.

**Alternatives considered**:
- **Branch `max_tokens` vs `max_completion_tokens` per model** — rejected; the replacement is accepted everywhere, so a branch is dead weight.
- **Server-side refusal fallbacks (beta)** — deliberately not implemented; it silently re-serves a refused request on a different model against the user's own billing, a spend decision the user should opt into.
- **Keep `gpt-4o` as the default** — flagged as the easy veto; the reasoning-model default changes cost and latency for new vaults.

**Rationale**: Fixing a live 400 came first; the pins and defaults follow the same "verified against the vendor, never from memory" rule as the transcription registry.

**Impact**: `shared/ai-client.ts` (request shapes, `ANTHROPIC_MODEL_MAP`, refusal handling, Fable zero-data-retention hint on 400), `settings.ts` (`MODEL_OPTIONS`, defaults). Vision paths reuse `callOpenAI`, so they inherit the fix. PR #520.

---

## 2026-09-14: `main.ts` becomes lifecycle glue; a registry constructs every feature module with `ModuleDeps` first (#496/#497/#504/#506)

**Context**: `src/main.ts` had grown to 1018 lines — it named, constructed, `onload()`ed and `onunload()`ed every module by hand, carried the ~20-entry post-op hook table, the checkpoint UX, view activation, sidebar command dispatch, modal openers, and the router assembly. Six source files also sat loose at the `src/` root, and the settings tab spliced its video section with an inline conditional.

**Decision**: Four pure refactors, each with no behavior change:
- **#497** moves the stray root files into feature folders behind an `index.ts` (`onboarding/`, `changelog/`, `settings-ui/`, `properties-fold/`, `brand-icons/`); `settings.ts` deliberately stays at the root.
- **#496** slims `main.ts` to 348 lines by extracting each cluster to its owner: post-op hooks → `pipeline/post-op-hooks.ts` (`buildPostOpHook`, `buildAutoOrganizeHook`, gating semantics preserved); checkpoint UX → new `checkpoints/` (`CheckpointRecoveryModule`, resume through injected handlers, never importing a feature); view activation and sidebar dispatch → `views/view-activation.ts`, `views/command-runner.ts`; modal openers, intake append, router assembly → `transcription/`; `isFfmpegAvailable` → `video/ffmpeg-availability.ts`; `deepMerge` and `migrateDataFolder` → `shared/`; the unused plugin-level `dispatchDeferredTasks` is removed.
- **#506** makes the settings tab a declarative `SETTINGS_SECTIONS` list (`settings-ui/settings-tab.ts`, 796 → 147 lines); the cross-feature sections move to `global-sections.ts` with the same `(ctx) => void` signature as the feature renderers; auto-accept's live greyed-out rows use a new `ctx.onFeatureToggle` hook instead of tab-owned state.
- **#504** adds `shared/feature-module.ts` (`ModuleDeps` = `plugin`, `getSettings`, `notifications`, `checkpointManager`, `registrar`, `noteQueue`; `FeatureModule`; `FeatureSettingsKey`) and `modules/registry.ts` (`MODULE_FACTORIES`, `constructFeatureModules`, `loadFeatureModules`, `unloadFeatureModules`). Every module constructor takes `ModuleDeps` **first**; module-specific inputs follow positionally from the registry entry. `FeatureModules` is mapped over `FeatureSettingsKey`, so an `enabled`-flagged settings section without a registry entry is a compile error. Video declares `platform: () => Platform.isDesktop` on its entry instead of a `main.ts` special case. `main.ts` ends at 295 lines.

**Alternatives considered**:
- **Leave construction order hand-written in `main.ts`** — rejected; #516 kept it in one block precisely so #504 could replace it with a list that also drives load and unload.
- **Import features from `pipeline/` or `checkpoints/` directly** — rejected; both reach feature modules only through injected deps, keeping the graph acyclic.

**Rationale**: One list that constructs, loads, and unloads means adding a module is one entry plus a settings section, and a test (`registry.test.ts`) can assert every `src/<feature>/index.ts` module class is constructed.

**Impact**: Behavior notes called out for review: `onunload()` now walks reverse load order (every `onunload` is independent, so not observable); `intake.onload()` runs inside the registry loop rather than last (its closures resolve `synapseRunner`/`urlTranscription` lazily, so no event can observe it); disabled modules are still constructed, only `onload()` is skipped. 42 test call sites migrated mechanically to `makeModuleDeps({...})`. PRs #513, #516, #517, #518.

---

## 2026-09-14: Media URLs are transcribe-only for summarize, and transcripts persist in a vault-file store (#488)

**Context**: When every transcription tier failed for a video URL (captions unavailable, yt-dlp/ffmpeg missing, no path on mobile), summarize fell back to fetching the page HTML and inserted a "summary" describing the web page around the video. Separately, transcribing a URL after summarizing it re-ran caption fetch / download / ASR and paid for it again.

**Decision**: `fetchContentForUrl()` treats a router-supported media URL as transcribe-only: on failure the target fails with the router's actionable message and **no summary callout is inserted** (the combined path withholds its callout too); the web-page fallback remains for non-media URLs only. A new `shared/transcript-cache.ts` (`TranscriptCache`) persists transcripts at `.synapse/transcript-cache.json`, keyed by canonical URL (`youtu.be`/shorts/`m.youtube.com` collapse; TikTok/Instagram share params stripped) plus time range for clipped requests, LRU-capped at 200 entries / 4M chars, never throwing (corrupt file = miss, failed write = warn). `UrlTranscriptionRouter` takes the store, so every entry point that already shares the one router (unified modal, note-media batch, summarize, intake) reads and writes through it. `UrlTranscriptOptions.forceRefresh` bypasses and overwrites, surfaced as a "Fetch a fresh transcript" toggle in the unified modal; a "Clear transcript cache" button lives in the Video settings section. The summarize scanner now drops a URL target when a transcription block for the same source exists anywhere in the note (previously only within 5 lines below).

**Alternatives considered**:
- **Keep the page-HTML fallback with a warning** — rejected; a summary of the page chrome is wrong content, not degraded content.

**Rationale**: The router is already the single seam for URL transcription, so a store behind it makes caching a property of every path at once.

**Impact**: New `shared/transcript-cache.ts` (+ tests), router store tests, `summarize/index.ts` + `note-scanner.ts`, `transcription/unified-modal.ts` (toggle), `video/settings-section.ts` (clear button). YouTube caption routing unchanged. PR #512.

---

## 2026-09-14: Long transcripts are post-processed in overlapping sections instead of skipped (#467)

**Context**: The 2026-07-15 guard (#468) kept the complete raw transcript when the post-processing output would exceed `ai.maxTokens` — stopping silent truncation, but leaving long caption dumps unpunctuated and unparagraphed.

**Decision**: A transcript that fits `ai.maxTokens` still runs in one call, byte-for-byte the same prompt. A longer one is split by a pure segmenter (`audio/transcript-segmenter.ts`) — paragraph boundaries first, then line, sentence, word, and a hard cut only for a whitespace-free run; a line is never split unless it alone exceeds the budget. Section body = 60% of `ai.maxTokens` at 4 chars/token. Each section carries the word-aligned tail (10% of the budget) of the previous raw section as a labelled "Preceding context" block the model is told not to repeat; a verbatim repeat is trimmed on rejoin. Sections run one at a time with the same 2 s pause the audio module uses between provider calls, with `Post-processing (n/total)` on the toast. A section whose call throws, returns empty, or hits the token cap keeps its raw slice; the rest still run; one notice reports `kept k of n sections raw`. Key points, when enabled, are one extra pass over the rejoined text, appended at the end. The custom prompt applies to every section.

**Alternatives considered**:
- **Merge per-section key-point lists** — rejected for a single second pass over the cleaned text (one call, no list merging).
- **Announce the call count up front / cancel mid-way** — not added; the first progress update already shows the total, and no cancel signal reaches `PostProcessor` yet.

**Rationale**: Raw-but-complete still beats clean-but-truncated (the #468 principle); sectioning is how a long transcript gets both.

**Impact**: New `audio/transcript-segmenter.ts` (+ 13 tests), `audio/post-processor.ts` (+ 17 tests), `TranscribeOptions.update` / `processTranscriptText(raw, opts)` forward the progress sink; the "skipping post-processing" console warning is gone. Supersedes the "chunked post-processing deferred" alternative in the 2026-07-15 #468 entry. PR #514.

---

## 2026-09-14: Intake catches up on un-stamped notes at startup (#462)

**Context**: The intake watcher was event-driven only. Two kinds of un-stamped notes sat in the inbox with nothing to trigger them: notes synced in while desktop Obsidian was closed (the mobile → desktop handoff for URLs no mobile tier can handle) and notes whose earlier run threw (deliberately left retriable).

**Decision**: `IntakeModule.onload` arms a one-shot catch-up scan inside `workspace.onLayoutReady`, 7 s after load (landing after the 3 s checkpoint and 5 s update checks). It enumerates markdown files inside the intake folder (capture-log subfolder and path-excluded notes dropped), skips stamped notes, sorts oldest-first by mtime, and hands at most 10 to the unchanged `scheduleFlush` path with a 2 s per-note stagger — so every downstream guard (settle window, idempotency, routing, stamp, move, breadcrumb) applies as-is and a backlog never bursts AI calls. Paths already pending or in flight are never reset. A note that keeps failing toasts once per path per session; repeats only `console.warn` (redacted), and a `modify` event clears the entry.

**Alternatives considered**:
- **Process the whole backlog at once** — rejected; the cap and stagger exist so a synced-in pile cannot burst AI spend. Notes beyond the cap are picked up on the next startup or their next event.

**Rationale**: Re-using `scheduleFlush` means the catch-up path has no logic of its own to drift from the event path.

**Impact**: `intake/index.ts` (`catchUp`, `isFileProcessed`, `reportFailure`, `CATCHUP_*` constants, timer cleanup in `onunload`); `main.ts` untouched. PR #510.

---

## 2026-09-14: Elaboration reads backlinks and tags under one context budget (#500)

**Context**: `ProposalGenerator.gatherContext()` built "Context from related notes" from only the first 5 outbound links. A stub linked from many notes (the `sparse-link` case) or tagged into a topic cluster was elaborated without the context that best explains what it is for.

**Decision**: Inbound links are gathered from the `sparse-link` reason's `linkedFrom` list first, then from `metadataCache.resolvedLinks` sources; each contributes a 300-char excerpt around the line that links to the note (one line either side), capped at 5, path exclusions honored. The note's frontmatter + inline tags are added, plus up to 10 titles of other notes sharing any of them. One char budget (`DEFAULT_CONTEXT_BUDGET_CHARS = 6000`) is spent in priority order backlinks > outbound links > tag siblings; entries are taken whole and gathering stops at the first that does not fit, so truncation is deterministic. The assembled block is wrapped via `wrapUntrusted(_, 'related notes')`, consistent with fetched-article and image context. A new `elaboration.proposal.includeBacklinkContext` toggle (default on) restores outbound-only context when off; `includeSourceContext` off still disables the whole block.

**Alternatives considered**:
- **Unfenced related-notes text** — rejected; a linking note could forge a closing fence or smuggle instructions, the same threat the #398 fence exists for.

**Rationale**: Backlinks say what a stub is *for* better than its own body does; a fixed budget in a fixed order keeps the prompt bounded and the output reproducible.

**Impact**: `elaboration/proposer.ts` (`gatherContext(notePath, reasons)`, `backlinkSources`, `linkingExcerpt`, `tagsOf`, `tagSiblings`), `settings.ts`, elaboration settings section. No change for a note with no backlinks or tags beyond the fence. PR #511.

---

## 2026-09-14: The caption path trusts nothing in the response (#501)

**Context**: The caption-first tier (`transcription/youtube-captions.ts`) parsed player and track responses from the network and rendered caption text into the note with no bound on size, no restriction on where the track URL pointed, and no escaping of the text.

**Decision**: `buildTrackUrl()` returns `null` unless the resolved URL is `https:` on `youtube.com`/`googlevideo.com` (or a subdomain) with no embedded credentials; protocol-relative bases are no longer treated as paths. Player responses (Innertube and watch page) are capped at 8 MiB and the json3 track body at 16 MiB before `JSON.parse`, with overflow treated as "no captions"; the marker brace-scan stops at the same bound. At the render boundary, chapter titles are flattened to one bounded line and backslash-escaped inside the heading link, cue text has `[`, `]`, `<` escaped, and the video title is control-char-stripped, whitespace-collapsed, and length-bounded (300). Every yt-dlp invocation ends its option list with `--` before the URL positional, and `dumpJson()` calls `sanitizeUrl()` at its own boundary.

**Rationale**: Routing was left untouched; the change only removes the ways a tampered or proxied response could redirect a fetch, exhaust memory, or inject a wikilink, embed, image beacon, or tag into the vault.

**Impact**: `transcription/youtube-captions.ts` (+ hostile-`baseUrl` table, oversize, and escaping tests), `video/audio-extractor.ts` (argv snapshot tests). PR #515.

---

## 2026-09-14: A self-hosted extraction service is the third URL tier (ADR 001, #181)

**Context**: Mobile has no `child_process`, so TikTok, Instagram, and captionless YouTube cannot be transcribed on a mobile-only setup; the current answer leaves the intake note un-stamped for a synced desktop vault. Closing that gap crosses two locked constraints — no runtime npm dependencies, and media tooling only as local desktop processes — so it needs a standalone record.

**Decision**: Recorded in [`docs/adr/001-self-hosted-extractor-tier.md`](docs/adr/001-self-hosted-extractor-tier.md): a `ServerExtractionStrategy` that POSTs the URL to a **user-operated, self-hosted** service (its own repository, a container bundling yt-dlp and ffmpeg) over `requestUrl`, opt-in via `video.serverEndpoint`, with the key in `video.serverApiKey` handled like every provider key, `https://` required except for loopback/private addresses, and the response validated at the edge. Tier order is fixed at **captions → local → server**. This entry establishes `docs/adr/` as the home for decisions that cross a locked constraint; the dated log here remains the full history.

**Alternatives considered** (detail in the ADR): a bundled WASM extractor (rejected 2026-03-19), a project-operated service (maintainer becomes a relay for user URLs and copyrighted media), third-party download APIs (outside the user's control).

**Impact**: Accepted, not shipped; gates #181 (strategy) and #182 (override + connectivity status). Without an endpoint, behavior is unchanged. PR #507.

---

## 2026-08-17: Per-note AI operations are serialized behind one path-keyed queue (#483)

**Context**: Nothing serialized operations that read and write the same note. "Transcribe current note" followed by "Elaborate current note" interleaved destructively: elaboration read the note before the transcript landed, asked the model to expand an audio link it cannot open (a hallucinated "the audio isn't accessible to me" callout), then a second, correct elaboration ran once the content hash changed — two callouts, a stale `status: empty` frontmatter, and a rename contradicting the transcript. The dedup key was correct; the missing piece was serialization.

**Decision**: Add `NoteOperationQueue` (`src/shared/note-operation-queue.ts`) — a path-keyed FIFO promise chain, one instance created in `main.ts` and injected into every module whose write follows a read → AI cycle (audio, video, image, elaboration, enrichment, title, summarize, tidy, organize, deep-dive, and `transcription/insert-url-transcript`). Contract: a public entry point acquires the note's slot **exactly once** and delegates to a queue-free private core; incidental writes to *other* notes (backlink remediation, merge targets, deep-dive syllabus, organize summaries) stay unqueued; fire-and-forget post-op follow-ups started inside a slot enqueue behind it; a rename keys on the pre-rename path. Chain entries never reject, so a failing operation cannot poison a key. User-invoked work passes `onWait` to update its toast ("Waiting for another Synapse operation on <note>"); automatic follow-ups wait silently.

**Alternatives considered**:
- **Tighten the content-hash dedup key** — rejected; the guard is correct for changed notes in isolation and only misfires because a mid-flight mutation lands between two runs.
- **One queue per module** — rejected; it would serialize nothing across features, which is exactly where the race lives.
- **Re-key a queued operation after a rename** — rejected; it would require holding two keys at once, the one thing the no-nesting contract forbids.
- **A modal while waiting** — rejected; a wait is informational, not a decision (see the 2026-07-15 modal entry).

**Rationale**: The same pattern `CheckpointManager.withLock` already used per checkpoint, lifted to the note path so every feature reads what the previous one wrote. Acquire-once with no lock ordering is what keeps it deadlock-free.

**Impact**: New `shared/note-operation-queue.ts` (+ tests); ten changed constructor signatures; public/private splits in every queued module (`maybeAutoAccept` calls the cores). Regression tests `elaboration/transcribe-elaborate-race.test.ts` and `tidy/tidy-transcription-race.test.ts` each carry a CONTROL case on separate queues that reproduces the old bug. REM accept/undo and intake stamp/move stay unqueued by design — they re-derive inside atomic `vault.process` callbacks. PR #489.

---

## 2026-08-17: Title renames remediate their own backlinks, preserving display text (#485)

**Context**: Accepting a title proposal renamed the note with `vault.rename`, which bypasses Obsidian's link updating — every inbound `[[wikilink]]` was orphaned.

**Decision**: All three accept branches in `TitleModule.acceptProposal` (plain rename, iterate/suffix, merge) snapshot inbound links **before** the rename via `metadataCache.getBacklinksForFile` and rewrite each referencing note **after**, retargeting the link while keeping its rendered text byte-for-byte: `[[Old]]` → `[[New|Old]]`, `[[Old|Custom]]` → `[[New|Custom]]`, heading/block refs keep their anchor and gain the old title as alias, markdown links get a path-only re-encoded update, embeds retarget without an alias. The cache method is not in the public typings, so it is feature-detected — without it, remediation is a no-op. Only exact matches of the recorded link text are replaced; per-file rewrites are independent and atomic; a failing note is logged and skipped, never failing the accept. The merge branch also retargets the source's self-links, which now live in the merged body.

**Alternatives considered**:
- **Switch to `fileManager.renameFile`** — rejected; its automatic rewrite changes how referencing notes *read* (the visible prose), not just where the link points.
- **Leave links orphaned** — the status quo; rejected as a silent data-loss path on every accepted rename.

**Rationale**: A rename should be invisible to readers of other notes. Aliasing the old title preserves that while still moving the link, and exact-match replacement means a stale cache entry can never corrupt prose.

**Impact**: New `src/title/backlink-remediation.ts` (`collectInboundLinks`, `rewriteLinkText`, `rewriteContent`) + 30 tests; `remediateBacklinks` applier in `src/title/index.ts`; auto-accept flows through the same path. These other-note writes stay outside the per-note queue by design (see the #483 entry). PR #487.

---

## 2026-07-15: The time-range choice is a first-class modal; dismissal cancels (#464)

**Context**: When a transcription needed a follow-up decision (which part of a long file to transcribe), the slider lived in a non-dismissible Notice (`time-range-toast.ts`). Its handles rendered as detached white blobs in-app — Obsidian styles `input[type='range']` at `(0,1,1)` specificity, beating the plugin's bare class selectors — and a stray click could dismiss it, silently transcribing the whole file. A first commit fixed the clipping and restyled the slider; after design feedback the whole interaction was promoted.

**Decision**: Replace the toast with `TimeRangeModal` (`src/transcription/time-range-modal.ts`). `openAndChoose()` settles exactly once with `selection`, `full`, or `cancelled`; Escape, ✕, or click-away resolve `cancelled`, and the caller **does nothing**. The modal absorbs the old fallback text-input toast: an unknown duration renders manual start/end fields in the same surface. Every slider rule now uses `input[type='range'].synapse-time-range-input` so it wins Obsidian's specificity. `unified-modal.ts` routes file and URL flows through one `chooseTimeRange` helper and skips transcription entirely on cancel.

**Alternatives considered**:
- **Keep the toast, fix the CSS** — rejected after design review; a decision the operation blocks on should be front and center, and a dismissible surface with a default action turns a slip into an unwanted transcription.
- **Treat dismissal as "full file"** — rejected; dismissal means cancel, never a default action.

**Rationale**: House rule established here: an action that blocks on a follow-up decision gets a first-class Modal (the `ConfirmModal` settle-once pattern), never a toast; dismissal is cancel.

**Impact**: `time-range-toast.ts` deleted; new `time-range-modal.ts` (+ 10 tests: full / selection / cancelled / settle-once / manual-input validation); `unified-modal.ts` `chooseTimeRange`; `styles.css` slider rules. Rendered in headless Chromium against a simulated Obsidian range rule to prove the specificity fix.

---

## 2026-07-15: Post-processing keeps complete raw text over truncated cleanup; filler removal is opt-in (#468)

**Context**: `PostProcessor.process` sends the whole transcript through one AI call capped at `ai.maxTokens` (default 2048). Because post-processing *rewrites* the transcript, anything past roughly 1,500 words came back truncated — and the truncated text landed in `processed`, which every consumer prefers over `raw`. Found while testing caption transcription of a 70-minute video (#466). Separately, "Remove filler words" defaulted on, silently rewording interviews and talks users wanted verbatim.

**Decision**: Add a token guard: estimate the output budget (`chars / 4`) and, when it exceeds `maxTokens`, keep the complete raw transcript with a console diagnostic naming the remedy. Flip `audio.postProcessing.removeFiller` to `false` for new installs; existing vaults keep their saved value. The toggle now explains the trade-off (voice memos yes, quoted speech no).

**Alternatives considered**:
- **Chunked post-processing for long transcripts** — deferred to #467; the guard stops the silent data loss today.
- **Migrate existing users to filler-off** — rejected; a saved preference is a preference.
- **Move filler removal into tidy** — parked on the #465 UX review.

**Rationale**: Raw-but-complete beats clean-but-truncated, and an always-on default should never rewrite content users did not ask to change.

**Impact**: `audio/post-processor.ts` guard (+ 2 tests); `settings.ts` default; audio settings description. Closes #466.

**Update (2026-09-14)**: chunked post-processing shipped — see the 2026-09-14 #467 entry. The guard now applies per section (a section at or over the cap keeps its raw slice) rather than to the whole transcript.

---

## 2026-07-14: URL transcription ships as a transcript-level strategy router, not #180's MediaExtractor (#184/#112/#455)

**Context**: Mobile video transcription (Android-first) finally lands. The 2026-03-19 "revised hybrid" entry below sketched a caption-first tier cascade but was never built; issue #180 proposed abstracting extraction behind a `MediaExtractor` interface whose unit of exchange is *extracted audio*. The caption tier, however, never produces audio — it goes straight from URL to transcript — so an audio-returning interface cannot host it.

**Decision**: Introduce `UrlTranscriptionRouter` + `UrlTranscriptionStrategy` (`src/transcription/url-transcription.ts`), whose unit of exchange is a **transcript** (`UrlTranscript`). Tier 1 `CaptionStrategy` fetches YouTube captions over HTTP (`youtube-captions.ts`: watch-page parse, Innertube ANDROID fallback, json3 cleanup) and post-processes them through `AudioModule.processTranscriptText` — the same pipeline (and lyrics-schema callouts) as audio transcriptions. Tier 2 `LocalExtractionStrategy` wraps the existing desktop `VideoModule.processUrl` via an injected callback. Contract: `canHandle` is a cheap gate; `transcribe` returns `null` to fall through (captionless video) and **throws only on real failures** so `DependencyMissingError` keeps its #382 onboarding UX; exhaustion throws a platform-aware `NoTranscriptionPathError`. The router serves summarize, the unified modal (via `insertUrlTranscript`), and the intake media-URL branch (#112) — which now also runs the full pipeline and, on failure, leaves the note **un-stamped so a synced desktop vault retries it** (the honest mobile-TikTok story until the #181 server extractor exists). Companion decisions: `video.captionsFirst` (default on — captioned YouTube no longer auto-downloads on desktop; the toggle restores it) and opt-in `intake.adoptSharedCaptures` (#455) which adopts root-level bare-URL creations into the intake folder for share-sheet captures.

**Alternatives considered**:
- **Implement #180's `MediaExtractor` as specced** — rejected; the caption tier has no audio to return, and the phase-2 `ServerExtractionStrategy` (#181) slots into the transcript-level seam as just a third array element.
- **Deepgram URL input for mobile (#112 as written)** — rejected as unworkable; Deepgram's `/v1/listen` URL mode needs a *direct media file URL*, not a YouTube/TikTok page URL.
- **Silent notice (status quo stub) on mobile misses** — rejected; an un-stamped note plus an explanatory error makes the desktop-sync handoff a designed behavior instead of an accident.

**Rationale**: The lightest seam that hosts today's two tiers and Phase 2's server tier without rework, keeps the module-boundary rule (strategies reach feature modules through injected callbacks), and reuses the existing post-processing, callout, exclusion, and onboarding machinery instead of duplicating any of it.

**Impact**: New `src/transcription/{url-transcription,youtube-captions,caption-strategy,local-extraction-strategy,insert-url-transcript}.ts` (+ tests); `AudioModule.processTranscriptText`; `main.ts` wiring (summarize callback, intake branch, modal, ribbon/command ungating); `video.captionsFirst` + mobile-aware video settings; `intake.adoptSharedCaptures` + root-create adoption; docs. Supersedes the #112 stub. #180 closes as superseded by this seam.

**Update (2026-07-15)**: #463 routed the last bypass — batch "Transcribe media" in a note — through the router (it still called `processUrl` directly, so long captioned videos hit Whisper's 413 limit); `main.ts` injects the router into `VideoModule` as `urlTranscriber`. #469 made caption output deterministic: `>>` speaker changes become paragraphs, description chapters become `###` headings linked to their timestamp, silences of 2.5 s or more break auto-generated captions into paragraphs, and strongly structured output skips AI post-processing (a rewrite would only flatten it). Shipped in 1.0.13.

---

## 2026-07-03: The console-sink redaction contract is now lint-enforced (`synapse/no-unredacted-console`, #418)

**Context**: Three successive audit passes (2026-06-25, 2026-06-29, 2026-07-02) each found and patched console sinks that logged unredacted values — the contract "every error console sink routes through `redactError`/`redactSecrets`" was held only by convention, and nothing stopped a new `console.error('…', err)` from silently reopening the hole. The sinks listed in #418 were already fixed by the 2026-07-02 pass; the remaining deliverable was an enforcement guard.

**Decision**: Add a custom **type-aware** ESLint rule, `synapse/no-unredacted-console` (`scripts/eslint-rules/no-unredacted-console.mjs`, registered in `eslint.config.mjs` and run by `npm run lint` in CI). Every value reaching a `console.*` call must be **statically string-like** — checked at the argument top level, inside template-literal substitutions, and across `+` concatenation. Because `redactError()`/`redactSecrets()` return `string`, sanctioned call sites pass with **no function-name allowlist**. `String()`/`JSON.stringify()` of non-string values and direct `.message`/`.stack` access are flagged as bypasses (stringification is not redaction). The rule **fails closed** (throws) if type information is unavailable. Scoped to shipped code only — `src/**/*.ts` minus tests, mocks, and test-utils, mirroring the `obsidianmd/*` lint scope (test infra isn't bundled).

**Alternatives considered**:
- **Allowlist sanctioned wrapper names** (`redactError`, `redactSecrets`) — rejected; a rename or a new helper silently escapes the list, while "returns `string`" needs no list and covers future helpers automatically.
- **Non-type-aware AST pattern matching** — rejected; without the type checker the rule can't tell a plain string variable from an `Error`, so it would either over-flag safe sites or under-protect.
- **Keep catching regressions in periodic audits** — rejected; three audits in a row patching the same class of gap is exactly the signal that a convention needs a machine gate.

**Rationale**: The redaction guarantee only holds if *every* console path goes through the scrub — a property that must be enforced continuously, not re-verified per audit. Framing the rule as "only strings reach the console" enforces the **outcome** (a scrubbed, rendered string) rather than a spelling, so it can't be satisfied by accident or dodged by a rename.

**Impact**: New `scripts/eslint-rules/no-unredacted-console.mjs`; `eslint.config.mjs`. CI-only — no runtime behavior change; a regressed sink now fails `npm run lint`. Closes the enforcement gap behind the 2026-06-29 and 2026-07-02 redaction entries below.

---

## 2026-07-03: Automated store-review findings get a triaged, reviewer-facing companion doc (#454)

**Context**: Obsidian auto-reviews **every** GitHub release of a listed plugin (see the 2026-06-28 release-automation entry). The v1.0.11 run produced a findings dump mixing one genuine issue, several intentional-by-design patterns, false positives, and a large `no-unsafe-*` cascade that turned out to be an artifact of **untyped** analysis (the type-aware `npm run lint` exits 0 on the same code).

**Decision**: Triage every finding into one of four buckets — **fix**, **document-as-intended**, **rebut (false positive)**, or **untyped-analysis artifact** — and record the outcomes in a new reviewer-facing doc, `docs/automated-review-notes.md` (companion to `docs/audit-community-guidelines.md`). The doc declares the deliberate desktop-only Node usage (temp-file I/O under `os.tmpdir()` with `finally` cleanup, `execFile`-only subprocesses with argument arrays, the `shellEnv()` env allowlist, write-only clipboard), records the wontfix rationale for the node-loader require pattern and the `:has()` toast selectors, rebuts the false positives (no system-identity reads; test-only `globalThis`), and **links to in-code comments rather than duplicating them**. The one genuine fix landed: summarize's deprecated `querySelectorAll` + `Array.from().find()` replaced with Obsidian's typed `containerEl.findAll()` (feature-detected so the vitest environment no-ops cleanly). README now declares clipboard use is write-only and links the doc.

**Alternatives considered**:
- **Fix everything the reviewer flagged** — rejected; most flags mis-model declared, intentional design (desktop-gated Node access, the single sanctioned require site, the `:has()` selector fallback), and "fixing" them would regress real decisions this log records.
- **Answer per-release in the issue thread only** — rejected; the review runs on every release, so the same questions recur — the answers belong in one versioned doc both reviewers and future maintainers can be pointed at.

**Rationale**: With no per-release submission step, the automated review is a permanent gate; a standing triage doc turns each run into a diff against known, justified findings instead of a from-scratch re-derivation.

**Impact**: New `docs/automated-review-notes.md`; `README.md` (clipboard declaration + link); `src/summarize/index.ts` (`findAll`), obsidian mock + a scroll-reveal test. The untyped-analysis reproduction and per-rule enumeration live on the tracking issue (#454).

---

## 2026-07-02: Brand refresh — Iris + Gold; glyphs may carry ONE gold gesture via a theme var

**Context**: The brand kit in `assets/brand/` was replaced (2026 Iris + Gold refresh): body color moves from violet `#8b5cf6` to Iris `#5A3EF0`, volt lime `#CCFF00` is retired, and the "impulse" — the one thing Synapse adds — is now always Gold `#FFD23F`. The in-app glyphs previously had a hard rule: pure `currentColor`, never a baked color (`brand-icons.test.ts` failed on any `#`). The new glyph grammar puts the single gold gesture *inside* the glyphs, which that rule forbade.

**Decision**: Glyph bodies stay `currentColor` (host UI supplies the ink), but each glyph may carry **one** gold gesture expressed only as `style="…var(--synapse-gold, #FFD23F)"`. The var is themed in `styles.css` (`body { --synapse-gold: #FFD23F }`, deepened to `#E8B419` on `.theme-light` for contrast on white). The test now strips the exact token `var(--synapse-gold, #FFD23F)` before asserting no `#` remains, so the canonical fallback is the *only* hex a glyph can bake. `synapse-main` stays impulse-free (neutral fallback); `synapse-actions` becomes the S-Signal at glyph weight (the brain mark is retired; the neuron remains the proposals mark).

**Alternatives considered**:
- **Keep glyphs pure `currentColor`** — rejected; the refresh's whole grammar is "gold = what Synapse adds", and a mono glyph set can't say that.
- **Bake `#FFD23F` directly** — rejected; light themes need the deepened `#E8B419`, and a literal hex can't retheme.

**Rationale**: The CSS var keeps one retunable source of truth per surface while the fallback keeps the assets self-contained (they render correctly outside Obsidian, e.g. on GitHub).

**Impact**: `assets/brand/*` (all marks + glyphs), `src/brand-icons.ts` (regenerated bodies), `brand-icons.test.ts` (color rule), `styles.css` (gold tokens), README hero (animated banner) + sponsor badges (Iris/Gold). No behavior change beyond visuals.

---

## 2026-07-02: Finish the `redactError` rollout + import `isUntitled` through the `shared` barrel

**Context**: The 2026-06-29 pass added `redactError` and routed five raw-error console sinks through it, but scoped itself to exactly those five. A follow-up sweep found more direct error-log call sites still handing a bare value to the console: `main.ts` lifecycle paths (settings migration, first-run onboarding, incomplete-checkpoint scan, data-folder migration), the update checker, and the credential Test-button chip; a second-pass sweep caught three more (the image-downscale fallback in `image/preprocess.ts` and the clipboard-copy catches in `notifications.ts` and `video/settings-section.ts`). Separately, the `title` module's back-compat re-export of `isUntitled` (whose canonical home has been `shared/title-detector.ts` since #387) still imported the internal `shared/title-detector` file directly, violating the rule that shared code is consumed only through the `shared` barrel.

**Decision**:
- Route the remaining error-log call sites through the existing scrub — `redactError(error)` for raw caught errors (`main.ts`, `update-checker.ts` unexpected-error catch) and `redactSecrets(...)` for already-stringified detail (the credential Test chip in `credential-field.ts`, the update checker's fetch-failure log). No new helper; reuse `shared/redact.ts`.
- Change `title/title-detector.ts` to re-export `isUntitled` from the `../shared` barrel (`export { isUntitled } from '../shared'`) instead of the internal file, preserving the `title` module's public surface.

**Alternatives considered**:
- **Leave the extra sinks as-is** — rejected; a single-source redaction guarantee only holds if *every* console error path goes through it, and these were real gaps.
- **Keep the internal-file import** — rejected; the barrel-import rule exists so `shared`'s internal files can move or split without breaking consumers, and a re-export is a consumer like any other.

**Rationale**: Both changes finish work the codebase already committed to — one redaction source on every error path, and every cross-module import of `shared` code going through its public barrel.

**Impact**: `main.ts`, `shared/update-checker.ts`, `shared/credential-field.ts`, `image/preprocess.ts`, `shared/notifications.ts`, `video/settings-section.ts` (redaction call sites); `title/title-detector.ts` (re-export path only). Defense-in-depth + layering cleanup only — no user-facing behavior change.

**Update (2026-07-03)**: this contract is now lint-enforced — see the 2026-07-03 `synapse/no-unredacted-console` entry (#418).

---

## 2026-06-29: Raw caught errors get the same redaction as strings (`redactError`)

**Context**: `redactSecrets()` — the single redaction source (`shared/redact.ts`) — only operates on **strings**. Several console sinks log a caught value directly (`console.warn('…failed', err)` / `console.error('…', err)`), handing the bare `Error` object — and its `.stack`, which embeds `.message` — to the console. A secret echoed into an error message by an upstream API or a thrown exception would reach the console **verbatim**, bypassing redaction. This audit found five such raw-error sinks across audio, rem, elaboration, and shared.

**Decision**: Add `redactError(value: unknown): string` to `shared/redact.ts` (exported via the `shared` barrel) as the **one sanctioned way** to render a caught value for a log sink. It prefers the error's `stack` (already includes message + call frames), falls back to `name: message`, stringifies non-Errors, then runs the result through `redactSecrets`. Route every raw-error console sink through it: `audio/index.ts`, `rem/semantic-matcher.ts`, `elaboration/image-analyzer.ts`, `elaboration/proposer.ts`, and both sinks in `shared/fire-and-forget.ts`.

**Alternatives considered**:
- **Stringify inline at each call site (`String(err)`), then `redactSecrets`** — rejected; that re-scatters the discipline `redact.ts` exists to centralize, and a missed `.stack` at one site silently re-opens the hole.
- **Make `redactSecrets` accept `unknown`** — rejected; it has one job (scrub a string) and many callers already pass known strings. A separate, clearly-named helper keeps each function's responsibility sharp.

**Rationale**: `redact.ts` is the single source of truth only if *every* path that can surface a secret goes through it. Error objects were the one class of value that slipped past — `redactError` closes that gap without spreading redaction logic into feature modules.

**Impact**: `shared/redact.ts` (+ `redact.test.ts`), `shared/index.ts` (barrel export), and the five sinks above. Defense-in-depth only — no success-path behavior change; redacted console output is the sole observable difference, and only when an error actually carries a key.

---

## 2026-06-28: Release/publish is already automatic; adopt the official Obsidian lint gate (#389)

**Context**: #389 asked how to "automate publishing" to the community store, and its body proposed building release/submission automation. Reassessed: Synapse is already in the store, and — confirmed against Obsidian's 2026 "future of plugins" announcement — once a plugin is listed, **every new GitHub release is auto-reviewed and delivered to users within ~24h**, with no per-release submission, no dashboard button, and no `obsidianmd/obsidian-releases` PR. Our pipeline (`version-bump.mjs` → `tag-on-version-bump.yml` → `release.yml`) already does everything after a version-bump commit; the only manual step is the bump itself.

**Decision**:
- **Don't build release-publishing automation** (or an `obsidian-releases` PR bot) — it's already automatic. Document the real flow in `docs/RELEASING.md` and fix the stale "not yet published" README copy instead.
- **Adopt `eslint-plugin-obsidianmd` as a blocking CI gate** (`eslint.config.mjs`) — the local mirror of the store's automated review, so a release is never silently pulled for a guideline violation. We lift **only** the `obsidianmd/*` rules from its `recommended` preset (33 rules), *not* the preset wholesale: it bundles `typescript-eslint/recommended-type-checked` + import/sdl/depend (100+ rules), which would balloon the green-gate — the same explicit-list reasoning behind the #296/#297 config. The two layers are orthogonal (`obsidianmd/*` vs `@typescript-eslint/*`) and coexist. Scoped to shipped `src` only (test infra isn't bundled/reviewed, per the #321 exemption).

**Alternatives considered**:
- **Adopt `obsidianmd.configs.recommended` as-is** — rejected; drags in a strict type-checked TS preset (hundreds of out-of-scope violations).
- **`obsidianmd/ui/sentence-case` unconfigured** — rejected; it lowercases the brand name ("synapse"), acronyms, and product names. Kept on, with `brands`/`acronyms`/`ignoreRegex` allow-lists, after fixing the genuine Title-Case it found.
- **Lint `manifest.json` (`validate-manifest`)** — left out: the rule only fires on a file named `manifest.json` and needs an ESTree `ObjectExpression` no standard parser yields from bare JSON (the official preset doesn't wire it either). Our manifest is already valid and is checked by Obsidian's own review; not worth a custom-parser hack.

---

## 2026-06-28: Subscription plans can't replace API billing (documented; wontfix)

**Context**: A recurring user request (#364) is to power Synapse with an existing Claude Pro/Max (or ChatGPT Plus / Gemini Advanced) **subscription** instead of metered, per-token **API** billing — the cost ask is one flat monthly fee, not a second usage-based bill.

**Decision**: Document it as a canonical wontfix — it is blocked by provider policy, not by Synapse's architecture. A subscription authorizes the provider's own chat app, not third-party API access: Anthropic's Consumer Terms prohibit third-party use of subscription tokens (enforced with suspensions) and the Messages API rejects the `sk-ant-oat…` setup token; OpenAI "Sign in with ChatGPT" is identity-only; Google Gemini Advanced has no API, only AI Studio / Vertex (facts re-verified 2026-06). The supported, compliant cost answers are a pay-as-you-go provider API key and Ollama (local, free). The README **FAQ** is the canonical user-facing answer; this entry is its decision-log counterpart and the billing-model twin of the 2026-06-16 "Guided key onboarding + live validation (OAuth deferred)" entry (#335) — same provider-policy facts, viewed from cost rather than auth UX.

---

## 2026-06-28: Title-proposal filename collisions → `iterate` | `merge`, surfaced as a distinct UI state (#408, #414)

**Context**: When the title module proposes renaming a note to a title that **already exists** as a file, a blind rename would either fail or clobber. Auto-accept made this worse — it could silently resolve a collision the user never saw.

**Decision**:
- Pre-check the target path before accepting a title proposal. On a collision, resolve by a configurable **`title.duplicateHandling`** strategy (`TitleDuplicateStrategy = 'iterate' | 'merge'`, default `'iterate'`):
  - **`iterate`** — append a numeric suffix to find a free path (`findAvailableVaultPath`).
  - **`merge`** — merge the note into the existing target when it's a real `TFile`; if there's nothing to merge into, fall back to a suffixed rename.
- Surface the collision as a **distinct proposal UI state** (#414) rather than a generic error, so a user reviewing manually sees the conflict and chooses, while auto-accept applies the configured default.
- `onTitleAccept(id, resolution?)` forwards the user's per-proposal choice into `title.acceptProposal`; the accept outcome reports `{ status: 'renamed' | 'merged', … }`.

**Alternatives considered**:
- **Always suffix (never merge)** — rejected; users consolidating duplicate notes want a real merge, not `Note 2.md`.
- **Fail the proposal on any collision** — rejected; collisions are common and expected (two stubs about the same topic), so a dead-end error is poor UX.

**Rationale**: A rename that can overwrite or fail needs an explicit, user-visible policy. Making it a setting with a safe `iterate` default keeps auto-accept non-destructive while letting power users opt into merging.

**Impact**: `title/` (types `TitleDuplicateStrategy`/`TitleAcceptOutcome`, collision pre-check, `settings-section.ts` dropdown, `content-key.ts`), `views/` (distinct collision state), `main.ts` (resolution forwarding). New `title.duplicateHandling` setting.

---

## 2026-06-28: Version-stamped settings-migration framework (#93)

**Context**: Settings evolved through ad-hoc, presence-guarded one-offs — e.g. the #307 `excludeFolders → exclusions` fold ran "only if the `exclusions` key is absent." That works for a single migration but doesn't compose: nothing recorded *which* schema version a stored `data.json` was at, so each new migration had to invent its own idempotency guard. The 2026-06-14 #307 entry explicitly **deferred** a real versioning system to #93.

**Decision**: Add a small, pure, version-stamped migration runner in `shared/settings-migrations.ts`:
- A persisted **`settingsVersion`** field; `readSettingsVersion(raw)` treats absent/non-numeric as version `0` (the pre-versioning baseline, so a legacy file replays everything).
- An ordered `SETTINGS_MIGRATIONS` chain of `{ to, migrate }` steps; `migrateSettings(raw, from)` clones the raw object once (JSON round-trip, so a throwing step can't half-mutate the caller's fallback) and replays **every migration whose `to > from`** in ascending order, *before* the deep-merge over `DEFAULT_SETTINGS`. On upgrade, `main.loadSettings()` stamps `settingsVersion = CURRENT_SETTINGS_VERSION` and saves once.
- Seeded with two steps: **v1** folds legacy `excludeFolders` into `exclusions` (wrapping the existing `buildMigratedExclusions`, keeping the presence guard so a deliberately-cleared `[]` stays `[]`); **v2** deletes the inert `rem.semanticMatching` flag left by the always-on REM change (#380).
- A drift-guard test asserts `CURRENT_SETTINGS_VERSION` always equals the highest migration `to`.

**Layering**: `settings-migrations.ts` lives in `shared/` and imports `exclusions` directly (same layer); it must **never** import `../settings`. `settings.ts` takes one runtime value (`CURRENT_SETTINGS_VERSION`) from it — the single sanctioned `settings → shared` edge — and the graph stays acyclic.

**Alternatives considered**:
- **Keep presence-guarded one-offs** — rejected; doesn't compose, can't express "drop a key," and re-derives idempotency every time.
- **A migration library** — rejected; the plugin has no runtime dependencies and the need is a dozen lines of pure transforms.
- **Map `semanticMatching` onto `titleMatchWeight`** — rejected; the old boolean has no faithful weight target now that REM is always-on, so deleting it is the honest migration.

**Rationale**: A version stamp + ordered replay turns settings evolution into an append-only list of pure, individually tested functions with one provable "current version" — far safer than scattered guards as the schema grows.

**Impact**: New `shared/settings-migrations.ts` (+ tests), `settings.settingsVersion` field, `main.loadSettings()` rewired to the runner. Supersedes the "settings-version system deferred (#93)" note in the 2026-06-14 #307 entry.

---

## 2026-06-27: Idempotency bundle shipped — proposal dedup, notice throttle, AI cache, prompt-injection fence (#395–#398)

**Context**: The 2026-06-26 idempotency spike (#390, below) mapped the design and filed #395–#398. This entry records the **implementation** landing per that plan; the spike holds the full design rationale, so only implementation-specific choices are captured here.

**Decision** — one shared primitive, four enforcement points:
- **Shared hashing/keying primitive** (`shared/hash-utils.ts`): dependency-free `hashString` + `contentKey(parts[])`, keyed on **inputs only** (never model output), so an unchanged note re-keys identically even at temperature > 0.
- **#395 Proposal dedup + revive `maxProposalsPerNote`.** Stores skip re-proposing for an unchanged content key (`proposalContentKey` in elaboration, `titleContentKey` in title; the store records each proposal's `contentKey`), killing the "scan twice → duplicate proposal" bug. The long-dead `maxProposalsPerNote` setting is now enforced as a per-note pending cap.
- **#396 Notice equal-message throttle.** A `level:message` dedup window suppresses identical **fire-and-forget one-shot** toasts (e.g. the same per-image message each loop iteration), and ad-hoc `new Notice` sites are centralized. **Tracked-operation** error toasts and contextual `notifyError()` stay **unthrottled** — they carry per-run context worth repeating.
- **#397 AI response cache + in-flight coalescing.** `AIClient` coalesces concurrent identical requests through an in-flight `Map` (entry cleared in `.finally()`, mirroring intake's discipline) and keeps a **per-instance, bounded LRU** response cache. The cache participates when **`temperature === 0`** (deterministic) **or** the user opts in via **`ai.cacheResponses`**; it is populated **only on success**; a `bypassCache` option forces a fresh dispatch for "regenerate."
- **#398 Structural prompt-injection fence.** `shared/untrusted-content.ts` `wrapUntrusted(content, source)` fences fetched external text (article/tweet/Reddit bodies, image analysis) in labeled delimiters with a data-not-instructions frame and anti-breakout sentinel scrubbing; used by `elaboration/proposer`.

**Alternatives considered** (implementation-level; design-level alternatives are in the spike):
- **Lexical injection stripping** (regex out "ignore previous instructions") for #398 — rejected; brittle, false-positives on legitimate articles (e.g. one *about* prompt injection), and breeds false confidence. The defense is **structural** (delimiter + label + fence-scrub), paired with a system-prompt clause.
- **Cache AI responses unconditionally** — rejected; at temperature > 0 that freezes a single sample. Gated on temp 0 or explicit opt-in, never caching errors.
- **Process-wide static AI cache** — deferred; per-instance scope matches the long-lived `AIClient` a generator owns and avoids cross-session staleness.

**Rationale**: Keying on **inputs** makes idempotency hold despite a non-deterministic model; each layer enforces at the point where duplication is expensive (generate+save, render, network) without doubling up.

**Impact**: New `shared/hash-utils.ts` and `shared/untrusted-content.ts`; `ai-client.ts` (cache/coalesce + new `ai.cacheResponses` setting, default `false`), `notifications.ts` (throttle), elaboration/title stores (content-key dedup), `elaboration/proposer` (`wrapUntrusted`). Re-running a command on unchanged inputs now produces no new proposal and no new equal one-shot notice.

---

## 2026-06-26: Centralized "Review" completion-toast gate (`reviewAction`, #366)

**Context**: The 2026-06-19 #340 work added a "Review" button to proposal-generation toasts, but each proposal-producing module re-derived *when* to show it in its own way (setting-based, per-proposal `!autoAccepted`, `proposalCount - autoAcceptedCount > 0`) — four divergent rules. Worse, an **automatic post-op** run (a chained `enrich()`/`checkTitle()` after the primary action) surfaced its own "Review" toast every time, nagging the user about a secondary action they never invoked.

**Decision**: Add one shared gate, `shared/review-action.ts` `reviewAction(opts)`, that every flow calls. It returns a Review `NoticeAction` **iff** (1) something was generated, (2) auto-accept is OFF for that action's own kind (read through a live getter, not a captured boolean), and (3) the run is **not** a post-op side effect (`!postOp`). Post-op chained calls pass `{ postOp: true }`, so auto-accepting a primary action never raises an unrelated secondary Review prompt.

**Alternatives considered**:
- **Leave each module's bespoke rule** — rejected; four implementations of one policy drift, and the post-op nag bug lived in the gaps between them.
- **Suppress post-op toasts entirely** — rejected; the toast still usefully reports completion; only the *Review affordance* should be gated off.

**Rationale**: A single predicate keeps the six proposal flows consistent and fixes the post-op double-prompt at the source instead of patching each call site.

**Impact**: New `shared/review-action.ts` (+ tests), consumed by all proposal-producing modules; post-op callers (`enrich`/`checkTitle`) pass `{ postOp: true }`. Generalizes the deep-dive `totalProposals > 0 && !shouldAutoAccept()` pattern.

---

## 2026-06-26: Idempotency foundation — scoping spike (#390)

**Context**: Synapse has no shared notion of *idempotency* — same input → same outcome, repeating an operation doesn't multiply its effects. This spike investigated three layers and confirmed the current state against the live code (all citations verified in-tree):

- **Proposals (no idempotency).** IDs are random, never content-addressed: every store builds ids from the shared `generateId()` (timestamp + `Math.random()`, `src/shared/id-utils.ts:8`), and elaboration's proposer carries its *own* `Math.random()`-based UUID generator (`src/elaboration/proposer.ts:89` → `:284`). `ElaborationModule.scanVault()` (`src/elaboration/index.ts:201`) has **no "already proposed?" guard** — Phase 3 calls `proposer.generate()` then `store.save()` unconditionally for every detected note (`:272`–`287`). `ProposalStore.save()` names files `<base>-<id.slice(0,8)>.json` (`src/elaboration/proposal-store.ts:99`), so a random id per run means a *second* file per re-scan. **Repro:** run "Scan vault" twice on one unchanged stub note → two pending proposals, two files, two random ids. `maxProposalsPerNote` is **dead code** — declared (`src/settings.ts:57`), defaulted to 3 (`:362`), referenced by **zero** module code (grep-confirmed; already flagged in `src/elaboration/AGENTS.md:204`). The same random-id + unconditional-save shape repeats across enrichment, organize, deep-dive, summarize, rem, title, tidy, image, audio, video stores.
- **Notices (no idempotency).** `NotificationManager.info()/success()/error()/confirm()` each build a fresh `new Notice` per call (`src/shared/notifications.ts:344`,`:368`,`:436`,`:292`) — no equal-message dedup, no throttle. There are 24 `new Notice` sites total; ~16 are **ad-hoc** outside the manager (`src/main.ts`, `src/transcription/unified-modal.ts`, `src/views/unified-proposal-view.ts`, `src/image/extractor.ts`, `src/elaboration/image-analyzer.ts`, `src/shared/fire-and-forget.ts`, …), so they bypass any future manager-level throttle.
- **AI requests (no idempotency).** `AIClient.complete()` → `chat()` (`src/shared/ai-client.ts:275`–`299`) dispatches a provider request on every call — no `(messages, provider, model, temperature, maxTokens)` → response cache and no in-flight coalescing. No content hashing exists anywhere in `src/` today (grep-confirmed).
- **Reusable primitives already in-tree.** intake's in-flight `Set<string>` + per-path debounce (`src/intake/index.ts:69`,`:189`) is the model for request coalescing; `CheckpointManager.withLock()` per-id mutex over atomic `adapter.write` (`src/shared/checkpoint-manager.ts:279`) is the model for safe read-modify-write of a content-keyed store.

**Decision** (recommendation; no production code shipped in this spike — only `DECISIONS.md` + follow-up issues #395–#398):

- **Idempotency key, per layer.**
  - *Proposal:* deterministic hash of `normalize(notePath) + contentHash(originalContent) + serialize(detectionReasons) + the AI/detection settings that change output` (provider, model, temperature, maxTokens, relevant detection thresholds). Key on **inputs only** — never the model's output.
  - *Notice:* `level + message` within a short window.
  - *AI request:* hash of the fully-resolved request (messages + provider + model + temperature + maxTokens).
- **Deterministic hashing.** Add one dependency-free hash primitive to `src/shared/` (e.g. `src/shared/hash-utils.ts`, a stable FNV-1a/`djb2`-style string hash, exported via `src/shared/index.ts`). No `Math.random()`, no `Date.now()` in the key. This is also the seam to *replace* the per-store random ids with content-addressed ids over time.
- **Shared dedup primitive.** A small `src/shared/` helper (working name `idempotency`/`content-key`) exposing: (a) `contentKey(parts: string[]): string` over the hash primitive; (b) an in-flight coalescer (`Map<string, Promise<T>>`, generalizing intake's `Set<string>`) so concurrent identical work shares one Promise; (c) a "seen key" lookup contract that stores implement against their existing persistence, guarded by the checkpoint-manager `withLock` mutex pattern for atomic read-modify-write. Stores keep owning their files; the primitive owns the key + coalescing + lock discipline.
- **Enforcement altitude, per layer.** Dedup the **generate+save** path for proposals (that is the expensive, duplicating one); rendering stays a pure read of the deduped store. Notices dedup at **render** (the manager). AI requests coalesce at **call** time and optionally cache the response. "Both" is unnecessary anywhere.
- **LLM non-determinism at temperature > 0.** Because every key is over **inputs**, an unchanged note never re-generates regardless of sampling. A response cache is the one place output is frozen — so **gate AI response caching on `temperature === 0`** (or an explicit opt-in) and never cache error responses.
- **Coverage.** All seven pipeline phases share the random-id + unconditional-save pattern, and the `fire`/`fireOnFile` runner (`src/pipeline/synapse-runner.ts:14`,`:70`) simply calls each module's scan with `onlyFile` — it adds **no** dedup of its own, so fixing the per-module stores (starting with elaboration) is what makes Fire Synapse idempotent too.

**Phased plan** (cheapest win first):

1. **Proposal dedup by content key + revive `maxProposalsPerNote`** (#395) — highest value, lowest risk; de-risks the whole effort and kills the scan-twice duplicate.
2. **Notice throttle/dedup + centralize the ad-hoc `new Notice` sites** (#396) — small, user-visible, unblocks the #366 Review-button work.
3. **AI-request coalescing + opt-in response cache** (#397) — deeper; saves spend on any path that does call the model.
4. **Prompt-injection gating for fetched external content** (#398) — hardening; injected instructions are also an idempotency/stability vector.

**Alternatives considered**:
- **Content-address every store at once (big-bang).** Rejected — sequence behind a shared primitive and migrate stores incrementally (elaboration first) so each lands with tests and no cross-module churn.
- **Throttle notices only inside `NotificationManager`.** Insufficient alone — ~16 ad-hoc `new Notice` sites bypass it; the fix must also route them through a centralized helper.
- **Cache AI responses unconditionally.** Rejected — at temperature > 0 that freezes a single sample and changes behavior; gate on `temperature === 0`/opt-in.
- **Persist a separate idempotency ledger.** Rejected for now — proposals are already files on disk; look up by content key in the existing store under the `withLock` mutex rather than add a parallel index to keep in sync.

**Rationale**: The cheapest, highest-leverage win is proposal dedup — it removes the visible "scan twice → duplicate proposals" bug, finally enforces a long-dead setting, and forces the shared hash + content-key primitive that the notice and AI layers reuse. Keying on inputs (not outputs) is what makes idempotency hold even with a non-deterministic model.

**Impact**: No code changed by this spike (constraint: only `DECISIONS.md`). Follow-ups filed: **#395** (proposal dedup + `maxProposalsPerNote`), **#396** (notice throttle/dedup + centralized helper), **#397** (AI coalescing/cache), **#398** (prompt-injection gating) — all labeled `enhancement`, milestone *v1.1.0 — Post Release*. Acceptance for the bundle: re-running a command on unchanged inputs produces **no new proposal and no new equal notice**. Cross-agent note: the centralized notification helper (#396) and the proposal content-key (#395) are the two pieces the Review-button gating work (#366) should build on.

---

## 2026-06-25: Audit pass (1.0.6) — redaction now guards the operation-error console sink; command-name normalization

**Context**: A periodic codebase audit reviewed the plugin at version 1.0.6. The module graph is still acyclic and the code security-mature, but two small gaps surfaced. (1) `NotificationManager` routed three error sinks through `redactSecrets` — the `error()` toast, `notifyError`, and `showErrorNotice` — but the per-*operation* failure path still did a raw `console.error(message)`. That was the one remaining spot where an API key echoed into an operation error could reach the console unredacted. (2) One command name broke the all-lowercase palette convention ("REM: **D**iscover links in current note").

**Decision**: Route the operation-error `console.error` through `redactSecrets` too, so *every* error sink in `notifications.ts` shares the single redaction source. Normalize the command to "REM: discover links in current note". Refresh all 18 machine-readable `AGENTS.md` files and these human docs against the live code.

**Alternatives considered**:
- **Leave the console log raw ("it's just a log")** — rejected; logs get copied into bug reports, so a redacted toast beside a raw console line defeats the purpose.
- **Tolerate the mixed-case command name** — rejected; the palette reads as inconsistent, and the registry is the place to keep names uniform.

**Rationale**: `redact.ts` is the single source of truth only if it actually covers every path; the operation-error console was the last hole. The wording fix is cosmetic but keeps the registry authoritative.

**Impact**: `shared/notifications.ts` (+ `notifications.test.ts`), `commands/registry.ts`. No behavior change beyond redaction coverage and palette wording. `data.json` (live keys) remains gitignored; the audit otherwise found no critical/high security issues.

---

## 2026-06-25: REM semantic matching is always-on; literal title/alias matches are down-weighted (#380)

**Context**: REM gated AI semantic matching behind a toggle most users never enabled, so the feature mostly produced only literal title/alias matches — and those literal matches (raw confidence 1.0) out-ranked everything, crowding out the content-relevant links semantic matching is *for*.

**Decision**: Make semantic matching **always run** (drop the enable toggle) and add `titleMatchWeight` (default `0.6`) that multiplies the raw confidence of literal title/alias matches so they no longer automatically dominate the ranking. Candidates from both phases merge, re-rank by confidence, and cap at `maxLinksPerNote`; `confidenceThreshold` now filters *semantic* matches only. Resume re-runs the same gather pipeline, so resumed items also get semantic links.

**Alternatives considered**:
- **Keep the toggle but default it on** — rejected; a setting people never find isn't a real default, and the literal-match ranking problem would remain.
- **Surface `titleMatchWeight` in the settings UI** — deferred; left as a `data.json`-only knob rather than ship an obscure slider most users won't tune.

**Rationale**: REM's value is the non-obvious links. Gating that behind a toggle and then out-ranking it with literal matches buried the whole feature.

**Impact**: `rem/` (`SemanticMatcher` always invoked; weight applied during gather/re-rank); new `rem.titleMatchWeight` setting (no UI). REM auto-accept still **rewrites the note body** — the long-standing caution is unchanged.

---

## 2026-06-25: Note title as an elaboration signal + anti-fabrication guards (#387, #380)

**Context**: Elaboration generated from body text alone. A near-empty note with a meaningful title ("Photosynthesis") produced weak proposals, while a note that is essentially just a URL or a date-named daily note risked the AI fabricating content from a slug.

**Decision**: Surface the note title in every elaboration prompt (`Note title: "<basename>"`) and seed a title-only proposal when the body is empty. Add two **anti-fabrication guards** that return `null` (skip the note, create no proposal) rather than invent content:
- **Guard A** — empty body **and** a generic title (Obsidian "Untitled", date-style daily-note names, bare URLs), detected via the shared `isGenericTitle` predicate.
- **Guard B** — a link-dominated note where **every** external fetch returned nothing.

**Alternatives considered**:
- **Always generate something** — rejected; fabricated elaboration on a date-named note is worse than no proposal.
- **Re-implement "generic title" detection inside elaboration** — rejected; it reuses the shared `isGenericTitle`/`isUntitled` predicate (`shared/title-detector.ts`) so elaboration and the title module agree, honoring the no-feature-to-feature-import rule.

**Rationale**: The title is the single most reliable topic hint for a stub note; the guards keep that signal from becoming a fabrication vector.

**Impact**: `elaboration/proposer.ts` (title context + Guards A/B), shared `isGenericTitle`. `generate()` returning `null` is a normal skip, not an error — callers complete the checkpoint item and move on.

---

## 2026-06-25: In-app update check against the plugin's GitHub Releases (#365)

**Context**: Synapse isn't in the Obsidian community browser yet, so there is no auto-update channel and users had no signal when a newer build shipped.

**Decision**: Add a `shared/UpdateChecker` that — gated on `settings.updates.enableUpdateNotifications` (default on) — polls the plugin's own public GitHub Releases API **at most once per 24h**, compares the latest tag to the running version (`isNewerVersion`, pure semver), and shows a sticky, dismissible notice whose button opens Settings → Community plugins. It **fails silently** (offline / non-200 / malformed → logged `null`) and records the version it surfaced so it never nags twice for the same release.

**Alternatives considered**:
- **Check on every load** — rejected; network spam and rate-limit risk. The 24h gate plus dismissed-version memory keep it quiet.
- **Wait for community-store distribution to provide updates** — rejected as the *only* answer; this is the stop-gap until that lands.

**Rationale**: A once-a-day, self-silencing nudge is the least-annoying way to close the "no auto-update channel" gap.

**Impact**: `shared/update-checker.ts`; new `settings.updates` block (`enableUpdateNotifications`, `lastUpdateCheck`, `dismissedUpdateVersion`); a delayed (5 s) startup timer in `main.ts`.

**Update (2026-06-28)**: Synapse is now in the community store, which delivers updates automatically — so this in-app checker is a *fallback/notice*, not the only update channel. See the 2026-06-28 release-automation entry (#389).

---

## 2026-06-25: In-app "What's new" via build-inlined CHANGELOG.md (#375)

**Context**: Release notes lived only in `CHANGELOG.md` on GitHub; users never saw them in-app.

**Decision**: Inline `CHANGELOG.md` into the bundle at build time (esbuild text loader + a `*.md` ambient type in `shared/markdown.d.ts`) and parse/render it in a `ChangelogModal` reachable from settings. One source file, no network fetch, no drift between the shipped changelog and what's displayed.

**Alternatives considered**:
- **Fetch the changelog from GitHub at runtime** — rejected; offline-fragile and redundant with a file already in the repo.
- **Maintain a separate in-app copy of the notes** — rejected; guarantees drift.

**Rationale**: The changelog is already the source of truth; inlining it at build time shows exactly what shipped with zero extra maintenance.

**Impact**: `changelog.ts`, `changelog-modal.ts`, `shared/markdown.d.ts`; esbuild config. Purely additive UX.

---

## 2026-06-25: Auto-fold the Properties panel on note open (#381)

**Context**: Synapse writes a lot of frontmatter (tags, links, references), so the Obsidian Properties panel can grow tall and push content down on every note.

**Decision**: Add an opt-in `ui.autoFoldProperties` (default **off**) that folds a note's Properties panel — and its heading chevron — when the note opens, via `registerPropertiesAutoFold`. It lives in a new "General" settings section.

**Alternatives considered**:
- **Default it on** — rejected; folding is a personal preference, and silently hiding metadata the plugin just wrote would surprise users.

**Rationale**: The feature exists *because* Synapse-heavy vaults accumulate properties; making it opt-in respects users who want metadata visible.

**Impact**: `properties-fold.ts`; new `ui.autoFoldProperties` setting; new "General" settings section.

---

## 2026-06-25: Actionable video-dependency onboarding notice (#382)

**Context**: When yt-dlp/ffmpeg were missing, video and URL-transcription paths failed with a generic error and no guidance on how to fix it.

**Decision**: Detect the `DependencyMissingError` through the error `cause` chain and show an actionable notice with an "Open settings" button that reveals the Video settings section (where the tool paths live). Path fields also gained tooltips.

**Rationale**: A missing external tool is a setup problem, not a bug; the notice should route the user straight to the fix instead of surfacing a dead-end error.

**Impact**: `summarize/` (dependency-error detection + notice), settings-tab tooltips. No schema change.

---

## 2026-06-23: Summarize the note's own prose + combined-summary mode (#367)

**Context**: Summarize only touched the URLs, transcriptions, and audio a note *referenced* — never the note's own writing — and emitted a separate callout per item, cluttering notes with many references.

**Decision**: Add two toggles, **both default on**. `includeNoteContent` adds the note's own prose (frontmatter and previously-generated Synapse blocks stripped, so it never re-summarizes its own output) as an extra summarize target. `combineSummaries` folds all summarizable items into ONE "Combined summary (N items)" callout instead of one callout each. Both are honored by single-note summarize, the 2+-target selection modal, and vault/folder scans. Enrichment-reference targets stay per-item (they create notes + rewrite links).

**Alternatives considered**:
- **Always combine** — rejected; some users want a per-source callout, so it's a toggle.
- **Summarize whatever's in the note, including prior summaries** — rejected; `extractNoteProse` strips Synapse-generated blocks to avoid a feedback loop where the AI re-summarizes its own output.

**Rationale**: Summarizing a note's own content is the common ask, and one combined block reads far better on reference-heavy notes.

**Impact**: `summarize/` (`extractNoteProse`, combined path, modal defaults); new `summarize.includeNoteContent` and `summarize.combineSummaries` settings.

---

## 2026-06-22: Error notices persist, copy-on-dismiss, softer color (1.0.6)

**Context**: Error toasts auto-dismissed on the standard timer, so a user could miss the message, and the full (often long) error text wasn't recoverable. The error color also read as alarming for routine, recoverable failures.

**Decision**: Error notices now **stay up until dismissed**; clicking one **copies its full (redacted) message to the clipboard** before it closes; and they use a **softer, less-alarming color**. Implemented in `NotificationManager.error()`/`notifyError()`.

**Rationale**: A persistent, copyable error is far easier to act on or paste into a bug report; the softer color matches that these failures are usually recoverable.

**Impact**: `shared/notifications.ts`, `styles.css`. The copied text routes through `redactSecrets`, so keys never reach the clipboard.

---

## 2026-06-20: On-brand icon system (1.0.5)

**Context**: Synapse reused generic Obsidian/Lucide glyphs for its ribbon icons and actions, which diluted the brand and left the actions sidebar visually flat.

**Decision**: Register a set of bespoke Synapse SVG icons (`brand-icons.ts`, `registerSynapseIcons()`) — an S-Signal identity mark plus per-feature glyphs — **before** any ribbon/`setIcon`/view use, and use them for all three ribbon icons, the Synapse Actions sidebar buttons, and per-action command-palette icons.

**Rationale**: Custom marks make the plugin recognizable and give the actions sidebar a scannable, per-feature visual language.

**Impact**: `brand-icons.ts` (`SYNAPSE_ICONS`, `SYNAPSE_ICON_SVG`); ribbon + actions-sidebar + palette icon wiring. No behavior change.

---

## 2026-06-20: Notification timers torn down on unload; audit reaffirms the layering

**Context**: A periodic codebase audit (architecture, security, and Obsidian-guideline compliance) reviewed the plugin at version 1.0.3. It found the code security-mature and the module graph acyclic, but surfaced one lifecycle leak: `NotificationManager` starts a 400 ms `setInterval` to animate the "…" ellipsis on every in-flight operation toast. If the plugin was disabled (or reloaded) while an operation was still running, that interval kept firing against a detached toast — an orphaned timer, exactly the class of leak Obsidian's reviewer guidelines call out.

**Decision**: Add `NotificationManager.dispose()` — it stops every tracked operation's ellipsis interval, hides the notice, and clears the operation map — and call it from `SynapsePlugin.onunload()` after every module's `onunload()`. The audit's other touch-ups were hygiene/doc-only: shared-utility imports normalized to the `../shared` barrel (the `SettingsSectionContext` import), `.gitignore` hardened against stray credential files, and the machine-readable `AGENTS.md` set refreshed.

**Alternatives considered**:
- **Switch the ellipsis to `registerInterval()`** — rejected for now; the manager is a plain class (not an Obsidian `Component`), and a targeted `dispose()` is a smaller, more explicit change that also hides the toasts.
- **Leave it (low impact)** — rejected; a timer firing against a destroyed plugin can throw, and clean unload is a hard requirement for an Obsidian community plugin (and for dev reloads).

**Rationale**: One teardown method, called once on unload, closes the leak without changing any running-operation behavior. It extends the earlier resource-cleanup work (#170) to cover the ellipsis timers added since.

**Impact**: `shared/notifications.ts` (`dispose()`), `main.ts:onunload()`. No user-visible change. The audit otherwise found no critical/high security issues; `data.json` (live keys) remains gitignored.

---

## 2026-06-20: Type-only imports are the sanctioned escape hatch for the acyclic graph

**Context**: The value-level module graph is deliberately acyclic (`shared`/`commands` are base layers; features depend down; the coordination layers inject features rather than importing them). But a few places genuinely need a *type* that lives "above" them in the graph. Importing the value would close a cycle; re-declaring the type locally would drift.

**Decision**: Where only a type is needed, use a TypeScript `import type`, which esbuild erases at compile time — so it creates **no runtime edge** and cannot form a runtime cycle. Three sanctioned cases:
- `audio/index.ts` → `import type { AudioExtractor } from '../video'` for time-range clipping. The runtime value edge stays one-directional `video → audio`; the type-only back-edge carries no JS.
- `settings.ts` → `import type { ProposalKind } from './views/types'` (the single source of truth for proposal kinds / `autoAccept` keys).
- `settings.ts` → `import type { ExclusionRule } from './shared/exclusions'` (the centralized exclusion model, #307).

Both `settings.ts` imports are type-only precisely because `views/types` and `shared/exclusions` sit above `settings` in the value graph; a runtime import would invert the layering.

**Alternatives considered**:
- **Move `AudioExtractor` into `shared/`** (or pass a structural interface) — still the preferred *eventual* cleanup for that one edge, but unnecessary for correctness while the import is type-only. Flagged, not blocking.
- **Re-declare the shared types locally** — rejected; guarantees drift between `ProposalKind`/`ExclusionRule` and their real definitions. A compile-time guard already asserts `ProposalKind` matches the `UnifiedItem` union exactly.

**Rationale**: `import type` lets the codebase share a single authoritative type across layers without paying a runtime dependency. The distinction (erased type edge vs. real value edge) is what keeps the dependency graph provably acyclic at runtime even though a couple of type arrows point "the wrong way."

**Impact**: Documents an intentional, enforced pattern rather than an oversight. The audio→video type edge is the one remaining structural back-edge, slated for a future move of `AudioExtractor` into `shared/`.

---

## 2026-06-19: Registry-driven "Synapse actions" sidebar for mobile reach (#289)

**Context**: On Obsidian mobile the command palette is buried, and there is no `removeRibbonIcon` API, so piling per-feature ribbon icons on isn't viable. Mobile users had no fast path to the plugin's ~20 commands.

**Decision**: Add a second sidebar view, `SynapseActionsView` (`views/`), that renders a touch-friendly button for every *enabled* palette command. The button list is derived from the command registry via `listPaletteActions(registrar.getRegistered())` — no command behavior is re-declared; each button runs the already-registered command through Obsidian's own `executeCommandById`. A `layout-grid` ribbon icon opens it (unconditional, so it's reachable on mobile). Each registry entry now carries a `context` (`note` | `vault` | `global`); per-note buttons disable when no note is active, and for `note` commands the opener re-activates the note's markdown leaf first (opening the sidebar can steal editor focus, which previously made those buttons silently no-op).

**Alternatives considered**:
- **More ribbon icons** — rejected; there's no way to remove them, and they don't scale to ~20 commands.
- **A bespoke action list hand-maintained beside the registry** — rejected; it re-creates exactly the drift the command registry exists to kill. Deriving from `getRegistered()` keeps it authoritative.

**Rationale**: Reusing the registry as the source of truth means the sidebar can never list a command that isn't actually wired, and gating by `context` gives correct enable/disable state per active note. Dispatching via `executeCommandById` honors the same editor/check gating the palette uses.

**Impact**: New `views/synapse-actions-view.ts` + `SYNAPSE_ACTIONS_VIEW_TYPE`; `layout-grid` ribbon icon; `context` field on registry entries; `listPaletteActions` in `commands/`. Mobile users reach any enabled command in ≤2 taps.

---

## 2026-06-19: "Review" action button on proposal-generation toasts (#340)

**Context**: After a scan generated proposals, users got a success toast but still had to find and open the proposal sidebar by hand.

**Decision**: Extend `NotificationManager` notices with an optional `NoticeAction` (a labeled button). Proposal-producing modules surface a "Review" button on their completion toasts that opens the unified proposal view via a shared `onOpenProposalView` callback wired in `main.ts` (the same six modules: elaboration, enrichment, organize, deep-dive, title, rem). Actionable toasts stay up longer (8 s) so the button is clickable.

**Rationale**: One shared opener callback keeps the wiring consistent with the existing `onViewRefreshNeeded` pattern, and the action lives on the toast the user is already looking at.

**Impact**: `shared/notifications.ts` (`NoticeAction`, `showActionNotice`), `main.ts` (`onOpenProposalView` wiring). Purely additive UX.

---

## 2026-06-19: Action-type colors unified into semantic theme tokens (#342)

**Context**: Proposal card colors (blue/green/orange/purple/yellow) and action accents were hard-coded across the UI, making them inconsistent and unfriendly to community themes.

**Decision**: Route action-type colors through semantic CSS theme tokens rather than literal color values, so they adapt to the active Obsidian theme and stay consistent across surfaces.

**Rationale**: Theme tokens are the Obsidian-idiomatic way to color UI; centralizing them removes drift and respects light/dark and community themes.

**Impact**: Styling only (`styles.css` + view code). No behavior change.

---

## 2026-06-19: Defer settings-DOM mutation to a macrotask to avoid an Obsidian freeze (#335)

**Context**: The guided-key "Test" button (added with #335) mutates the settings DOM to show its ✓/✗ result. Doing that synchronously from within the click handler's promise *microtask* could hard-freeze Obsidian's settings pane — a reproducible hang that looked like a CSS or network problem but was neither.

**Decision**: Defer the result-rendering DOM update to a *macrotask* (`setTimeout(…, 0)`) instead of mutating from within the resolving microtask, render the get-key link and status chip outside the settings row so the field keeps focus, and don't return the promise from the button's `onClick`.

**Alternatives considered**:
- **Tweak CSS / drop the `:has()` selector** — tried during diagnosis; `:has()` was one contributor but not the root cause.
- **Mutate synchronously** — that *is* the freezing path; rejected.

**Rationale**: Settling settings-DOM changes onto a macrotask lets Obsidian's own layout/reflow complete first, side-stepping the re-entrant freeze. This generalizes: heavy or focus-sensitive settings-DOM work belongs on a macrotask, not on a microtask chained off a click handler.

**Impact**: The credential-field decorator (`shared/credential-field.ts`) and its settings rendering. The "Test" button now reports results without freezing — captured as an Obsidian engineering lesson for future settings UI.

---

## 2026-06-16: Hoist transcription provider + API key into AI Configuration (#332)

**Context**: Each transcription provider key (Whisper, Deepgram, Gemini) was configured deep inside the Audio settings, far from the primary AI provider/key. Users setting up transcription had to hunt for the right field.

**Decision**: Surface the transcription provider selector and its API key alongside the main AI provider in the "AI Configuration" settings section, so credential setup lives in one place. The underlying fallbacks (`whisperApiKey || ai.apiKey`, `geminiApiKey || ai.apiKey`) are unchanged.

**Rationale**: Co-locating credentials reduces onboarding friction and pairs naturally with the guided key validation (#335) decorator applied to those same fields.

**Impact**: Settings-tab layout only; no schema change.

---

## 2026-06-15: Content-type auto-formatting registry; lyrics formatting (#233, #234)

**Context**: Content-type–specific formatting (recipe, receipt) was wired ad hoc inside the summarize/OCR paths. A new case — song transcripts, which read far better as structured lyrics — needed the same treatment without bolting more special cases onto each caller.

**Decision**: Promote a shared content-type auto-formatting **registry** into `src/shared` (#233), then add a lyrics schema/template that auto-detects song transcripts and formats them as structured lyrics (#234, `audio.autoFormatLyrics`, default on). New content types register against the shared registry instead of editing each consumer.

**Rationale**: A registry makes content-type formatting extensible and testable in one place; the existing recipe/receipt templates proved the pattern, and lyrics slot in cleanly.

**Impact**: New shared content-type registry; `audio.autoFormatLyrics` setting. Song transcripts render as lyrics; other content is unaffected.

---

## 2026-06-14: Centralized path-exclusion model with one-time migration (#307)

**Context**: Every feature carried its own `excludeFolders` list in settings, and several modules hand-rolled near-identical folder/tag matching. The same folder (e.g. `templates/`, `.synapse/`) had to be repeated per feature, and the duplicated matchers drifted (case sensitivity, inline vs. frontmatter tags).

**Decision**: Replace the per-module `excludeFolders` fields with a single `settings.exclusions: ExclusionRule[]`. The model and a glob matcher live in `shared/exclusions.ts`: each rule is `{ pattern, features: 'all' | FeatureId[] }`; `isPathExcluded(path, featureId, settings)` / `findMatchingRule` are first-match-wins. A 12-member `FeatureId` union (with an `ALL_FEATURE_IDS` compile-time exhaustiveness guard) defines who can be excluded. Tag exclusion (`excludeTags`) stays per-module but now routes through a shared `matchesExcludeTag` helper. `main.loadSettings()` runs a one-time `buildMigratedExclusions()` migration, gated on the *raw persisted data* lacking an `exclusions` key, so upgraders' folders are preserved exactly (a folder excluded by every legacy feature collapses to `features: 'all'`). Fresh installs get default rules (`.synapse/**`, `templates/**`) and skip migration. Exclusions are also applied at vault-enumeration sites (#323).

**Alternatives considered**:
- **Keep per-module lists** — rejected; the duplication and matcher drift were the problem.
- **A settings-version system to drive migration** — deferred (#93); gating on the missing `exclusions` key runs the migration exactly once without one.
- **A glob library** — rejected (zero-runtime-deps policy); a small, documented matcher (`dir/**`, `dir/*`, bare token, exact path) covers the needed forms.

**Rationale**: One authoritative list plus one tested matcher removes the per-feature duplication and the drift it caused, and lets a user scope an exclusion to specific features or to all of them. The exhaustiveness guard forces every new flow to make an explicit exclusion decision.

**Impact**: New `shared/exclusions.ts`; `settings.exclusions` replaces all per-module `excludeFolders`; chip multi-select UI for feature scoping (#328); one-time migration in `loadSettings()`. Behavior-preserving for upgraders.

---

## 2026-06-14: Desktop-only Node access behind a single guarded loader (#299)

**Context**: The plugin ships `isDesktopOnly: false`, so the bundle must load on Obsidian mobile, which has no `os`/`path`/`fs`/`child_process`. esbuild marks those builtins `external`, so any *top-level* `require('fs')` would throw on mobile at module-load time — before any `Platform.isDesktop` guard could run. The earlier fix (#198) used lazy getters scattered across modules; that worked but spread the invariant thin.

**Decision**: Centralize every Node-builtin access in one module, `shared/node-loader.ts`:
- `loadNodeModules()` lazily `require`s `os`/`path`/`fs`/`child_process.execFile` *inside the function body* and returns typed handles. It calls `assertDesktop()` first.
- `assertDesktop(context?)` throws a descriptive `DesktopOnlyError` off-desktop, instead of a raw `Cannot find module 'fs'`.
- `shellEnv()` builds a narrowed, allowlisted environment (augmented `PATH`, plus `HOME`, `TMPDIR`, and proxy vars when present) for spawning yt-dlp/ffmpeg/ffprobe.

This is the single sanctioned `no-var-requires` site; audio, video, and transcription/duration-detection route through it after an explicit desktop assertion.

**Alternatives considered**:
- **Keep scattered lazy getters (#198)** — worked, but the mobile-safety invariant lived in many files; one loader makes it auditable in one place.
- **Separate mobile/desktop builds** — rejected; doubles build complexity for a single bundle artifact.
- **`isDesktopOnly: true`** — rejected; would lock mobile users out of all the text/AI features that need no Node builtins.

**Rationale**: One guarded entry point makes the "never touch Node at module top level" rule structural rather than a convention each file must remember, and a distinct `DesktopOnlyError` makes any violation obvious in logs. Desktop-only features degrade gracefully; everything else runs on mobile.

**Impact**: New `shared/node-loader.ts` (`loadNodeModules`, `assertDesktop`, `DesktopOnlyError`, `shellEnv`). Audio/video/duration-detector call it behind a desktop guard. `manifest.json` stays `isDesktopOnly: false`; the bundle loads on mobile. Supersedes the scattered lazy-getter approach from the 2026-03-19 "Lazy Node.js requires" decision.

---

## 2026-06-11: First-run onboarding welcome (#89)

**Context**: A brand-new install dropped users into a fully-featured plugin with no API key set and no pointer to where to start; AI operations would simply fail until a key was configured.

**Decision**: Add a pure, testable `onboarding` module (`src/onboarding.ts`). On a genuine fresh install (`loadData()` returns nothing), show a one-time welcome notice pointing at the settings tab, then persist `onboarding.hasSeenWelcome` so it never fires again; existing upgraders are marked seen silently. The settings tab additionally emphasizes the AI provider API-key field as "required" while the active hosted provider still lacks a key. All decision logic is pure (`planFirstRun`, `needsApiKey`); the caller performs the side effects, so every branch is unit-testable without rendering a settings tab.

**Alternatives considered**:
- **A multi-step onboarding modal/wizard** — rejected as heavier than warranted; a single notice plus a "required" field cue is enough to unblock setup.
- **Show the welcome to upgraders too** — rejected; only genuine fresh installs need it.

**Rationale**: Keeping the logic pure makes onboarding deterministic and testable, and gating on a missing-persisted-data signal cleanly distinguishes fresh installs from upgrades without a settings-version system.

**Impact**: New `src/onboarding.ts`; `settings.onboarding.hasSeenWelcome`; `runFirstRunOnboarding()` runs last in `onload()` and never blocks load.

---

## 2026-06-16: Guided key onboarding + live validation (OAuth deferred)

**Context**: Every AI/transcription provider was configured by pasting a raw API key into a password field with no validation. A typo, wrong-provider, or expired key failed *silently* and only surfaced later when an elaboration/transcription operation errored out — the single biggest onboarding-friction point. The original ask (#335) was an OAuth/OIDC "click to connect your provider" button to replace keys.

**Decision**: Ship the achievable friendlier-auth win that works for **all** providers today — guided key acquisition + live validation — and defer OAuth. Concretely: a per-provider metadata map (`shared/provider-metadata.ts`: console get-key URL, placeholder/format hint, probe spec), a pure `validateCredentials()` checker (`shared/credential-validator.ts`) that fires one minimal authenticated GET and returns a redacted ✓/✗ result, and a reusable settings decorator (`shared/credential-field.ts`: "Get an API key →" link + "Test" button + inline status chip) applied to the shared AI key, the per-provider transcription keys, and the Ollama endpoint. Validation logic lives in pure modules (not UI callbacks) because the Obsidian test mock no-ops `Setting.addText`; the get-key link + chip render in the section body and the chip updates in place so the field keeps focus. Validation state is ephemeral — never persisted to settings.

**Why not OAuth (as of June 2026)**: third-party use of Anthropic subscription OAuth tokens is **banned** by ToS (2026-02-19) — `sk-ant-oat…` is rejected by the Messages API; OpenAI "Sign in with ChatGPT" is **identity-only** and grants no general API access; Google Gemini OAuth is viable only via **Vertex AI** (needs a GCP project + billing). Building a "connect" button for the first two would be a dead end or a ToS violation, so a friendlier *key* UX serves all providers without that risk. An OAuth "Connect" spike for Google/Vertex (via `registerObsidianProtocolHandler` + PKCE) remains a deferred stretch goal.

**Alternatives considered**:
- **OAuth "Connect" button now** — rejected. Not viable for our main providers (above); would either fail or violate ToS.
- **Persist validation state to settings** (e.g. `ai.keyValid`) — rejected. A stored "valid" flag goes stale the moment a key rotates or expires; the chip is a point-in-time live check, so keep it ephemeral and leave the settings schema (and `version-bump --check`) untouched.
- **Validate inside the settings `onChange`/UI callback** — rejected. The Obsidian test mock no-ops `addText`, so any behavior there is unreachable by unit tests; the probe lives in a pure module instead.
- **Retry the probe** (reuse `withRetry`) — rejected for the probe path. A "Test" click should report immediately; retrying would make a wrong key take seconds.

---

## 2026-06-11: Canonical secret-redaction module (`shared/redact.ts`)

**Context**: Two code paths scrubbed API keys/tokens out of strings before they could reach a user-facing Notice, an error message, an echoed-back upstream error body, or the console: the AI client (`ai-client.ts`) and `notifyError` (`api-utils.ts`). Each kept its *own* inline copy of the redaction regex, and the two had drifted — the `notifyError` copy was missing the Google `AIza…` (Gemini) pattern. A leaked Gemini key surfaced through `notifyError` would have been shown to the user verbatim.

**Decision**: Extract one canonical `redactSecrets()` into a new `shared/redact.ts` and make it the single source of truth. Both `ai-client.ts` (upstream error bodies) and `api-utils.ts:notifyError` (any error shown to the user/console) now route through it. It is re-exported from `ai-client.ts` and the `shared` barrel for back-compat. Covered shapes: `sk-`/`sk-ant-`, generic `key-`, Deepgram `dg-`, `Bearer `/`Token ` header values, `anthropic-` identifiers, and Google `AIza` keys.

**Alternatives considered**:
- **Keep two copies, just add the missing pattern to `notifyError`** — rejected. Fixes today's drift but not the cause; two regexes will drift again the next time a provider is added.
- **A lint rule that bans raw key patterns in strings** — rejected as heavier and orthogonal; it doesn't give us one tested redactor to call.

**Rationale**: One function, one regex, one place to extend when a new provider key shape appears — and one set of regression tests instead of two partial ones. The drift that exposed Gemini keys becomes structurally impossible once both callers share the module.

**Impact**: New `src/shared/redact.ts`. Redaction is now consistent across both surfaces and covers Gemini `AIza` keys everywhere. Behavior-preserving except that `notifyError` now also redacts Gemini keys. Regression tests added (`ai-client.test.ts`, `api-utils.test.ts`).

> _Later (2026-06-25): `notifyError` moved into `notifications.ts`, and the per-operation error `console.error` sink was brought under the same redactor — so `redactSecrets` now covers **every** error path, not just the two original surfaces. See the 2026-06-25 audit entry at the top of this log._

---

## 2026-06-11: Harden multipart transcription bodies against header injection

**Context**: Obsidian's `requestUrl` has no `FormData`, so `audio/transcriber.ts` hand-builds the `multipart/form-data` body for Whisper uploads (`buildMultipartBody`). The part field names and the uploaded file name are **vault-/settings-derived** — i.e. influenceable via a crafted note or embed file name — and were interpolated straight into `Content-Disposition` header lines. A file name containing CRLF or a quote (e.g. `x"\r\nContent-Disposition: ...`) could break out of the quoted parameter to inject extra headers or forge new multipart parts.

**Decision**: Sanitize every untrusted value before it reaches a header line. A new internal `sanitizeMultipartHeaderValue()` strips all CR/LF and replaces `"` and `\` (the only characters that can escape a quoted header parameter) with `_`; field *values* additionally collapse CR/LF to spaces so they cannot start a new part. The binary file payload is appended raw and never interpreted as text.

**Alternatives considered**:
- **Reject file names containing suspicious characters** — rejected; would fail legitimate transcriptions for benign-but-unusual names. Sanitizing is non-destructive to the actual audio upload.
- **Percent-encode header values (RFC 6266)** — rejected as overkill for a controlled internal body; strip-and-replace provably closes the break-out characters with less code.

**Rationale**: Defense-in-depth on any vault-derived string that crosses into a wire-format header. The fix is local, has no effect on normal file names, and removes the only injection-capable characters.

**Impact**: `audio/transcriber.ts` only (`buildMultipartBody` + new `sanitizeMultipartHeaderValue`). No user-visible change for normal transcriptions. Regression tests added.

---

## 2026-06-11: Shared utilities are imported through the `shared` barrel only

**Context**: An architecture audit found shared utilities being reached inconsistently — through a *sibling feature module* or through an *internal `shared/` file* rather than the `shared` barrel. Concretely: base64 helpers pulled via `image/preprocess`, and an **undocumented static `summarize → video` import** had crept in even though `video.transcribeUrl` is supposed to arrive only by constructor injection. The static edge contradicted both the docs and the acyclic-graph rule.

**Decision**: Establish and enforce one rule — **shared utilities are imported from the `../shared` barrel, never from a sibling feature module and never from an internal `shared/` file.** Normalize the offending imports (`image/preprocess.ts`, `summarize/index.ts`, `elaboration/image-analyzer.ts`) to the barrel, and remove the static `summarize → video` import (summarize keeps `video.transcribeUrl` strictly as an injected dependency; the URL-platform helpers `isSupportedUrl`/`detectPlatform` resolve from `shared`). Canonical homes (`url-detector.ts`, `redact.ts`, `encoding.ts`) live in `shared/` and may be re-exported elsewhere for back-compat, but consumers import the barrel.

**Alternatives considered**:
- **Allow re-export "convenience" imports through whichever module is nearest** — rejected; that is exactly what let the static `summarize → video` edge appear, and it makes the dependency graph ambiguous.
- **Deep-import internal `shared/` files directly (e.g. `shared/encoding`)** — rejected; couples callers to `shared`'s internal file layout. The barrel is the stable contract.

**Rationale**: A single import convention keeps the dependency graph legible and acyclic, prevents accidental feature-to-feature coupling, and lets `shared` reorganize its internals freely behind the barrel.

**Impact**: Imports normalized in `image/preprocess.ts`, `summarize/index.ts`, `elaboration/image-analyzer.ts`; the static `summarize → video` edge is removed (now injection-only).

**Known exception (flagged for cleanup)**: `audio/index.ts` keeps a **type-only** `import type { AudioExtractor } from '../video'` for time-range clipping. Because the type is erased at compile time it creates **no runtime cycle** (the runtime edge remains the correct `video → audio`), but it is a structural back-edge against the layering. A future cleanup could move `AudioExtractor` into `shared/` or pass it through a structural interface.

---

## 2026-06-08: Eliminate the `shared ⇄ video` circular dependency

**Context**: `shared/` is the base layer of the codebase — every feature module depends on it, and by design it must depend on *no* feature module. An audit found that `url-detector.ts` lived in `video/`, yet `shared/` code reached back into it for URL parsing. That inverted the layering and created a genuine import cycle: `shared → video → shared`. Cycles make the dependency graph non-deterministic to reason about, complicate testing in isolation, and risk subtle load-order bugs.

**Decision**: Relocate `url-detector.ts` (and its tests) from `src/video/` into `src/shared/`. The URL detector is a pure parsing utility with no video-specific dependencies, so it belongs in the base layer. After the move, the only edge between the two modules is the correct, one-directional `video → shared`.

**Alternatives considered**:
- **Document the cycle as an accepted exception** — rejected. It leaves the cycle in place; the graph stays non-acyclic and the layering rule stays violated.
- **Dependency-inject the detector into `shared`** — rejected. Same outcome: the runtime cycle still exists, just hidden behind an injection seam, at the cost of extra wiring.

**Rationale**: Moving the file is the only option that actually removes the cycle rather than masking it. The detector is base-layer-appropriate code, so the move also improves conceptual placement. `shared` now depends on no feature module, and the whole dependency graph is acyclic.

**Impact**: `src/video/url-detector.ts` → `src/shared/url-detector.ts`; `src/video/url-detector.test.ts` → `src/shared/url-detector.test.ts`. `video/` now imports `findVideoUrls`/`detectPlatform`/`isSupportedUrl` from `shared`. No behavior change; all tests still pass. The dependency graph is now provably acyclic with `shared` and `commands` as base layers.

---

## 2026-06-08: Sanitize vault-derived basename before building temp paths (security hardening)

**Context**: A security pass reviewed `transcription/duration-detector.ts`, which builds a temporary file path from a note's `basename` before invoking `ffprobe`. A crafted basename (e.g. one containing path separators) could in principle influence where the temp file lands.

**Decision**: Sanitize the basename to a safe character set (`[^A-Za-z0-9._-]` → `_`) before composing the temp path, so a crafted name can never escape `os.tmpdir()`.

**Alternatives considered**:
- **Leave as-is** — rejected; cheap to harden, and defense-in-depth on any vault-derived string that feeds a filesystem path is worth it.
- **Hash the basename** — rejected; loses human-readability of temp files for negligible extra safety.

**Rationale**: One-line, zero-behavior-change hardening that closes a low-severity path-traversal surface. This was the only code change the security pass required — the rest of the codebase was already security-mature.

**Impact**: `duration-detector.ts` only. No user-visible change.

---

## 2026-06-08: Per-proposal-type auto-accept (Issue #228)

**Context**: Every proposal kind (elaboration, enrichment, organize, deep-dive, title, REM) routed through the same manual review sidebar. Users who trust one feature still had to click through its proposals one by one, with no way to opt a single feature into hands-off operation.

**Decision**: Add an `autoAccept` settings group with one boolean per proposal kind (`autoAccept.{elaboration|enrichment|organize|deep-dive|title|rem}`), all defaulting to `false`. Each module receives a `shouldAutoAccept` predicate, wired in `main.ts` to its setting. When true, a freshly generated proposal is accepted in full as generated.

**Alternatives considered**:
- **One global auto-accept switch** — rejected; users trust features unevenly (e.g. happy to auto-tidy, but want to eyeball folder moves).
- **Confidence-threshold auto-accept** — rejected as a larger feature; deferred. A per-kind boolean is the minimal honest control.

**Rationale**: Per-kind granularity matches how users actually build trust in the tool — incrementally, one feature at a time. All-false defaults preserve the existing review-everything behavior.

**Impact**: New `AutoAcceptSettings` group. **Safety note:** REM auto-accept is unlike the others — it *rewrites the note body* (inserting `[[wikilinks]]`) rather than appending a separate section. This is called out in the REM module docs so users understand the difference before enabling it.

---

## 2026-06-08: Coalesce similar organize folder names (Issue #172)

**Context**: When the organize module proposes new directories for a batch of notes, the AI sometimes produced near-duplicate folder names for the same concept (e.g. `Recipes`, `Recipe`, `Cooking Recipes`), fragmenting what should be one folder.

**Decision**: Add a coalescing step that detects similar proposed folder names within a run and merges them to a single canonical name before presenting proposals.

**Rationale**: Reduces folder sprawl and keeps the vault's directory structure coherent without requiring the user to manually reconcile near-duplicates after the fact.

**Impact**: Organize proposals for a batch now converge on shared folders. Single-note organize is unaffected.

---

## 2026-06-08: Intake folder auto-processing (Issue #111)

**Context**: Users wanted a "drop it and forget it" inbox — add a note (or a media/article URL) to a watched folder and have Synapse process it automatically, rather than running commands by hand.

**Decision**: Add an `intake/` module that watches a configurable folder, debounces until a note settles, routes it (article URL / media URL / general), runs the full Fire Synapse pipeline on that single note via an injected `fireOnFile`, stamps a `synapse-processed` frontmatter flag for idempotency, and optionally relocates the note. The module imports **only** `obsidian` and `shared/` — all cross-module work flows through an injected `IntakeDeps` object, so intake never depends on a feature module.

**Alternatives considered**:
- **Let intake import the pipeline/feature modules directly** — rejected; would couple the watcher to concrete features and risk cycles. Dependency injection keeps intake at the leaf of the graph.
- **Process on every file event** — rejected; notes are saved many times while being edited. A per-path debounce (settle window) avoids reprocessing mid-edit.

**Rationale**: A settle-then-process loop with a frontmatter idempotency flag gives reliable, exactly-once auto-processing that survives reloads. Routing through `IntakeDeps` preserves the architecture rule that intake (and the pipeline) never reach into feature modules.

**Impact**: New `settings.intake` group (watched folder, settle seconds, move-when-done, capture log). The media-transcription branch is a documented stub (#112). A capture-log breadcrumb (#224) records when a note is organized out of the inbox, with guards to prevent an infinite ingest loop.

---

## 2026-06-08: Fire Synapse multi-phase pipeline (`pipeline/` module)

**Context**: Several features each had their own "scan a folder" command. Running a full pass over a directory meant invoking each one separately, in no enforced order. Organize in particular *must* run last (it moves notes), but nothing guaranteed that.

**Decision**: Add a `pipeline/` module with a `SynapseRunner` that runs an ordered, fixed sequence of phases over a folder or a single note: **elaboration → summarize → enrichment → REM → tidy → organize**. Each phase is one feature module's scan function, injected via a `PipelineModuleMap` in `main.ts`; the pipeline imports `commands/` (for flow gating) but never the feature modules themselves. Phases are gated by both the feature's `enabled` setting and command-registry flow membership, and each phase is wrapped in try/catch so one failure doesn't abort the run.

**Rationale**: A single ordered runner makes "do everything to this folder" one action with deterministic ordering. Organize runs last by construction — as the content-aware mover, it relocates notes only after all content has been generated. Dependency injection keeps the runner decoupled from concrete features (same rule intake follows).

**Impact**: `synapse:fire` command + the synthetic `tidy-vault` pipeline phase. `SynapseRunner.fireOnFile` is the single-note entry point reused by the intake module.

---

## 2026-06-08: REM module — in-place wikilink discovery (`rem/`)

**Context**: Enrichment suggests links as a separate section, but users also wanted Synapse to find places in the *existing prose* where a phrase matches another note's title/alias and turn it into a `[[wikilink]]` in place.

**Decision**: Add a `rem/` module (Re-link & Enrich Mappings) that scans note text for literal title/alias matches (plus optional AI semantic matches above a confidence threshold) and proposes in-place `[[wikilink]]` insertions. Accepting a proposal rewrites the note body; the pre-edit content is snapshotted for undo. REM is phase 4 of the Fire Synapse pipeline and appears in the unified proposal view.

**Rationale**: Literal title/alias matching is high-precision and cheap; semantic matching is opt-in behind a confidence gate. Snapshotting before the body rewrite makes the destructive edit safely reversible. Exclusion rules reuse the existing enrichment `excludeFolders`/`excludeTags` rather than inventing a parallel set.

**Impact**: Two new commands (`rem-current-note`, `rem-directory`). REM is the one proposal kind whose accept rewrites prose rather than appending a section — important context for the auto-accept feature (#228).

---

## 2026-06-05: Central command registry (Issue #215)

**Context**: Synapse registered 23 commands via scattered `addCommand()` calls across 9 files. The only gate was each feature's user-facing `enabled` setting — all-or-nothing per feature — and there was no single place to audit commands or to deprecate/disable one or remove it from a specific flow (palette, Fire Synapse, startup) without hunting through modules. The drift was already real: `AGENTS.md`'s command table was missing 3 of the 23 commands.

**Decision**: Add a developer-facing command registry under `src/commands/` (`types.ts`, `registry.ts`, `registrar.ts`, `audit.ts`, `index.ts`) that sits *above* user settings. `COMMAND_REGISTRY` is the source of truth (id, name, feature, `status`, `flows`, optional `pipelineKey`). Modules keep handlers co-located but call `registrar.register(id, userEnabled, spec)` instead of `plugin.addCommand(...)`; the registrar registers only when `status === 'active' && flows.includes('palette') && userEnabled`. Fire Synapse (`synapse-runner.ts`) and the elaboration startup scan AND-in `isPipelineKeyInFlow`/`isInFlow`. An end-of-onload audit (also a Vitest test) flags drift in both directions. Ships behavior-preserving: all entries `active` with current flows.

**Alternatives considered**:
- Single centralized wiring file owning all `addCommand` calls (moves handlers away from their modules; loses module-local closures; bigger, riskier migration than a 1:1 call-site swap).
- Settings-authoritative (extend per-feature settings) — rejected; this is a *developer* kill-switch that must override user settings, not another user toggle.
- Hang `pipelineKey: 'tidy'` on the `tidy-current-note` palette command — rejected; the pipeline runs `tidy.scanVault()` (vault-wide) while that command runs `tidy()` on one note. Coupling them would let disabling the palette command silently drop tidy from Fire Synapse. Instead a synthetic, pipeline-only `tidy-vault` entry owns `pipelineKey: 'tidy'` (24 registry entries; 23 real commands).
- Pass an explicit `loadedFeatures` set to the audit — rejected; re-creates the hand-maintained list the registry exists to kill. The audit derives "feature loaded" from the attempted set instead, which also makes the platform-gated `video` module correct for free.

**Rationale**: A 1:1 call-site swap keeps the migration mechanical and low-risk while giving one authoritative control surface. `pipelineKey` is typed `string` (not `PipelineModuleKey`) so `commands/` imports nothing from `pipeline/` — `pipeline/` imports `commands/`, so a back-import would close a cycle; `registry.test.ts` cross-checks the keys against `SYNAPSE_PIPELINE` to recover the type safety. Fail-open choices (unknown id in `register`, unmapped key in `isPipelineKeyInFlow`) preserve behavior under drift and let the audit surface it rather than silently dropping a working command/phase.

**Impact**: All 23 commands now flow through `CommandRegistrar`; 8 module constructors take a registrar (summarize at position 5, before its optional transcribe callbacks). Developers can deprecate/disable a command or remove it from a single flow by editing one registry entry. CI fails on registry↔handler drift. Known limitation: a fully disabled feature can't be drift-checked (its `onload()` never runs). See `docs/agent/command-registry.md`.

---

## 2026-03-19: Receipt content template for OCR text extraction (Issue #200)

**Context**: The OCR module extracts raw text from images, but receipt images contain structured data (store name, items, prices, totals) that benefits from a specialized extraction format rather than raw text dump.

**Decision**: Add a `receipt` content template to the OCR pipeline that detects receipt-like content and applies a structured extraction prompt. The template formats OCR output with store info, line items with prices, subtotals, and totals.

**Alternatives considered**:
- Raw OCR only (loses structured financial data)
- Separate receipt scanning command (fragments UX)
- Post-processing step after OCR (doubles AI cost)

**Rationale**: Receipt detection is cheap (keyword scoring on OCR output) and the structured template produces dramatically more useful output for expense tracking and bookkeeping workflows. Follows the same template pattern established for recipe summarization.

**Impact**: Receipt images produce structured extractions with itemized data. Non-receipt images are unaffected.

---

## 2026-03-19: Lazy Node.js requires for mobile safety (Issue #198)

**Context**: Obsidian mobile crashes on top-level `require('child_process')` / `require('fs')` even if the code path is never executed. The plugin had `isDesktopOnly: false` but still imported Node.js built-ins at module scope.

**Decision**: Wrap all Node.js built-in requires (`child_process`, `fs`, `os`, `path`) in lazy getter functions that only resolve on first access. Desktop-only features (yt-dlp, ffmpeg, ffprobe) gracefully degrade on mobile.

**Alternatives considered**:
- Separate mobile/desktop builds — doubles build complexity
- Dynamic `import()` — not supported in Obsidian's module system
- Gate entire modules behind `Platform.isDesktop` — loses mobile access to non-CLI features within those modules

**Rationale**: Lazy getters are minimal code change, zero runtime cost on mobile, and keep a single build artifact. The pattern is applied to `video/audio-extractor.ts` and `transcription/duration-detector.ts`.

**Impact**: Plugin no longer crashes on mobile load. Video/audio clipping features silently fall back to full-file processing on mobile.

---

## 2026-03-19: Instagram Reels URL detection for transcription pipeline (Issue #197)

**Context**: Users share Instagram Reels URLs in their notes. The transcription pipeline only recognized YouTube and TikTok URLs, leaving Instagram content unsupported.

**Decision**: Add Instagram Reels detection to `url-detector.ts`. Recognizes `instagram.com/reel/{id}` and `instagram.com/p/{id}` URL patterns. Platform type extended to `'youtube' | 'tiktok' | 'instagram' | 'unknown'`.

**Alternatives considered**:
- Only support YouTube and TikTok (misses growing Instagram Reels usage)
- Generic "any URL" support (yt-dlp supports many sites but detection UX needs platform-specific badges)

**Rationale**: Instagram Reels are increasingly common in note-taking workflows. yt-dlp already supports Instagram extraction, so the only change needed is URL detection and badge display in the transcription modal.

**Impact**: Instagram Reels URLs show platform badge in transcription modal and are processed through the existing yt-dlp pipeline. `UnifiedTranscriptionModal` displays Instagram badge alongside YouTube and TikTok.

---

## 2026-03-19: Duration-aware time-range slider for transcription clipping (Issues #192, #194, #196)

**Context**: Users wanted to transcribe specific segments of audio/video rather than entire files. This required (1) knowing media duration before presenting a UI, and (2) a visual way to select the time range.

**Decision**: Three-part implementation:

1. **Duration detection** (`transcription/duration-detector.ts`): Probes media length via ffprobe (local files) or yt-dlp (URLs). Returns `DurationResult` with duration and title. Falls back gracefully on mobile or when tools are unavailable.

2. **Time-range slider** (`transcription/time-range-slider.ts`): Pure DOM component with dual-handle range inputs on a shared track. Visual highlight for selected region, live timestamp labels (MM:SS or HH:MM:SS), step size adapts to media length (1s for <= 10min, 5s otherwise).

3. **Time-range toast** (`transcription/time-range-toast.ts`): Non-dismissible Obsidian Notice with embedded slider. "Transcribe Selection" button returns `TimeRange`; "Full File" button returns `undefined`.

The slider appears in `UnifiedTranscriptionModal` when detected duration >= 10 seconds (`MIN_SLIDER_DURATION`). Audio clipping uses ffmpeg; video clipping uses ffmpeg on extracted audio. Both are desktop-only with full-file fallback on mobile.

**Alternatives considered**:
- Text input for start/end times — error-prone, poor UX
- Always show slider with unknown duration — misleading
- Waveform visualization — complex, large dependency, marginal benefit

**Rationale**: Duration detection is fast (metadata-only, no download). Dual-handle slider provides intuitive visual feedback. The toast pattern reuses Obsidian's Notice system without a full modal. Falls back gracefully when detection fails.

**Impact**: New files in `transcription/`: `duration-detector.ts`, `time-range-slider.ts`, `time-range-toast.ts`. Callout titles include time range when clipped: "Transcription of file.mp3 [01:30 - 05:00]". Desktop-only for clipping (mobile gets full-file fallback).

---

## 2026-03-19: Broaden URL detection for YouTube and TikTok edge cases (Issue #190, #191)

**Context**: Users encountered YouTube and TikTok URL variants that the existing regex patterns did not match: YouTube Shorts with query params, YouTube Music URLs, TikTok mobile share links with tracking parameters.

**Decision**: Expand URL detection regexes in `url-detector.ts` to handle additional patterns:
- YouTube: `music.youtube.com`, shorts with query params, embedded URLs
- TikTok: `vm.tiktok.com`, `vt.tiktok.com` short links, URLs with tracking query params

**Alternatives considered**:
- Parse URLs with the `URL` API and match by hostname (cleaner but loses line-number tracking from regex scan)
- Only support canonical URL forms (too restrictive for real-world note content)

**Rationale**: Users paste URLs directly from mobile share sheets, which produce non-canonical forms. Broader regex coverage prevents false negatives without increasing false positives.

**Impact**: More YouTube and TikTok URLs are correctly detected in notes. No behavior change for already-matched URLs.

---

## 2026-03-19: Display plugin version in settings header (Issue #178)

**Context**: Users had no easy way to check which version of Synapse they were running, especially when reporting bugs.

**Decision**: Display the plugin version from `manifest.json` in the settings tab header, next to the plugin name.

**Alternatives considered**:
- Separate "About" section in settings (over-engineered)
- Console log on load (not discoverable)

**Rationale**: Minimal change, high discoverability. Users see the version every time they open settings.

**Impact**: Settings header shows "Synapse v0.3.2" (or current version).

---

## 2026-03-19: Revised hybrid strategy -- caption-first with extraction fallback (Issue #166, follow-up)

**Context**: After the initial hybrid extraction decision (below), a key insight emerged: Synapse's actual need is transcription (URL to text), not video downloading. The user does not need the video file itself -- they need the transcript, and optionally a summary. This reframes the problem: if we can get text from a URL without ever downloading audio or video, the entire yt-dlp/ffmpeg dependency becomes unnecessary for the most common use case.

**Decision**: Adopt a three-tier "caption-first" strategy that tries the cheapest/simplest approach first and falls back progressively:

### Tier 1: Caption/subtitle extraction (no audio processing, no external tools)

For YouTube specifically, captions can be fetched as text without downloading any media:

- **YouTube Data API v3** (`captions.list` + `captions.download`): Can list and download caption tracks for any public video. Requires only an API key for listing, but downloading caption content requires OAuth 2.0 authorization as the video owner -- so this path is limited to listing available tracks and their metadata. It cannot download third-party video captions with just an API key.

- **youtube-transcript libraries / innertube API**: Multiple open-source libraries (e.g., `youtube-transcript`, `youtubei.js`) access YouTube's internal transcript endpoint without OAuth. These work as pure HTTP requests (no CLI tools) and return timed transcript text for any video that has captions enabled. This is the most promising Tier 1 path -- it is a simple HTTP call that works from any platform including mobile, requires no API keys, and handles the majority of YouTube videos (auto-generated captions cover most English-language content).

- **Limitations**: Tier 1 only works for platforms that expose captions. YouTube has excellent coverage (auto-generated captions for most videos). TikTok does not expose captions via any public API -- there is no equivalent subtitle endpoint.

### Tier 2: URL-based transcription via existing provider APIs

Both Deepgram and AssemblyAI accept URLs as direct input -- no local audio extraction needed:

- **Deepgram**: The `/v1/listen` endpoint accepts a JSON body with `{"url": "https://..."}` pointing to a publicly accessible audio or video file. Deepgram's server fetches the media and transcribes it. This works for direct media URLs (e.g., `.mp3`, `.mp4` hosted files) but does NOT work for YouTube/TikTok page URLs -- Deepgram cannot resolve a `youtube.com/watch?v=...` URL to its underlying media stream.

- **AssemblyAI**: The `/v2/transcript` endpoint accepts `{"audio_url": "https://..."}` and handles fetching and transcription server-side. Same limitation as Deepgram: requires a direct media file URL, not a platform page URL.

- **OpenAI Whisper API**: Does NOT accept URLs. The `/v1/audio/transcriptions` endpoint requires a file upload via `multipart/form-data`. The audio data must be in the request body. This means Whisper always requires the audio file to be obtained locally first.

- **Practical implication**: Tier 2 works for direct audio/video file URLs (e.g., podcast RSS enclosures, hosted recordings) but cannot replace yt-dlp for platform URLs. It is useful as a fallback for non-YouTube sources where a direct media URL is available.

### Tier 3: Full extraction fallback (existing pipeline)

When Tiers 1 and 2 cannot handle the URL:
- **Desktop**: Use yt-dlp + ffmpeg via `LocalExtractor` (existing pipeline, unchanged)
- **Mobile**: Use `ServerExtractor` calling a user-configured endpoint (as originally designed)
- **Covers**: TikTok URLs, age-restricted YouTube videos without captions, any platform where caption extraction fails

### Revised architecture

The `MediaExtractor` strategy interface from the original decision is retained, but the implementation hierarchy changes:

```
TranscriptionStrategy (interface)
  |-- CaptionExtractor        (Tier 1: HTTP-only, YouTube captions, cross-platform)
  |-- UrlTranscriptionProvider (Tier 2: Deepgram/AssemblyAI URL input, cross-platform)
  |-- LocalExtractor           (Tier 3: yt-dlp + ffmpeg, desktop only)
  |-- ServerExtractor          (Tier 3: cloud function, mobile fallback)
```

The orchestrator tries tiers in order: caption extraction first (free, fast, no API cost), then URL-based transcription if the user has Deepgram/AssemblyAI configured and a direct URL is available, then full extraction as last resort.

**Alternatives considered**:

- **Caption-only, drop extraction entirely**: Rejected. TikTok has no caption API, and some YouTube videos have captions disabled. The extraction fallback is necessary for full platform coverage. However, caption-first dramatically reduces how often extraction is needed.

- **Require Deepgram/AssemblyAI for URL transcription**: Rejected as sole strategy. These services cannot resolve platform page URLs (youtube.com, tiktok.com) to media streams. They work for direct file URLs only. Also requires users to sign up for and pay for an additional service beyond what they already have (OpenAI/Anthropic).

- **Build a YouTube caption fetcher only, skip TikTok**: Considered as an MVP. YouTube is likely 90%+ of the use case. TikTok support could be deferred to a later milestone if the extraction fallback proves too complex.

**Rationale**: This tiered approach is a significant simplification over the original hybrid decision:

1. **YouTube transcription works everywhere with zero dependencies** -- Caption extraction is pure HTTP, works on mobile and desktop, requires no API keys, no external tools, and no server endpoint. This covers the dominant use case.

2. **The custom server endpoint (issue #181) becomes optional, not required for mobile** -- Mobile users get YouTube transcription via caption extraction without any server. The server endpoint is only needed for TikTok on mobile or for videos without captions.

3. **Existing OpenAI Whisper users are unaffected** -- For local audio files, the pipeline is unchanged. Whisper API is still the transcription backend for file-based audio.

4. **Cost savings** -- Caption extraction is free (no API call). Even when falling back to Whisper, skipping yt-dlp download + extraction is faster.

**Impact on follow-up issues**:

- **Issue #180 (abstract extraction interface)**: Still needed, but the interface expands from `MediaExtractor` to `TranscriptionStrategy` with four implementations instead of two. Scope increases slightly but complexity per implementation decreases (CaptionExtractor is ~50 lines of HTTP code).

- **Issue #181 (server-side endpoint)**: Downgraded from "required for mobile" to "optional fallback." Mobile YouTube transcription works without it via caption extraction. The server endpoint is still valuable for TikTok-on-mobile and captionless videos, but it is no longer a blocker for the v0.7.0 mobile milestone.

- **Issue #182 (mobile-aware strategy selection)**: Simplified. Instead of "desktop = local, mobile = server (required)", the logic becomes "try captions first (any platform), then try URL transcription, then try local extraction (desktop), then try server extraction (if configured)." Mobile works out of the box for YouTube without any server configuration.

- **New issue needed**: YouTube caption fetcher implementation (Tier 1). This is the highest-value, lowest-complexity piece and should be prioritized first.

---

## 2026-03-19: Hybrid extraction strategy for cross-platform media support (Issue #166)

**Context**: Synapse depends on `yt-dlp` and `ffmpeg` as external CLI tools that users must install themselves. This creates high onboarding friction (Homebrew/apt installs, PATH configuration, manual updates), makes the entire video transcription pipeline desktop-only (Obsidian Mobile has no `child_process` / shell access), and ties the plugin to a macOS-centric `shellEnv()` workaround that is fragile on Linux and Windows. Issue #166 asks how we might eliminate or reduce this external dependency burden, especially for mobile.

**Decision**: Adopt a hybrid extraction strategy (Option D) with three implementation phases:

1. **Abstract the extraction interface** -- Refactor `AudioExtractor` into a strategy interface (`MediaExtractor`) with `extractAudioFromUrl(url)`, `extractAudioFromFile(path)`, `downloadVideo(url)`, and `checkAvailability()` methods. Implement `LocalExtractor` (wraps existing yt-dlp/ffmpeg `execFile` logic) and `ServerExtractor` (calls a cloud endpoint).

2. **Server-side extraction endpoint** -- Deploy a cloud function (AWS Lambda preferred over Cloudflare Workers due to Lambda's higher memory ceiling of 10GB, 900-second timeout, and ability to run yt-dlp as a Lambda layer) that accepts a URL and returns extracted audio. The endpoint is opt-in, user-configurable, and self-hostable. No Synapse-operated default instance ships initially -- users must provide their own endpoint URL or use a community-hosted instance.

3. **Platform-aware strategy selection** -- On desktop (`Platform.isDesktopApp`), default to `LocalExtractor` with fallback to `ServerExtractor` if local tools are missing. On mobile (`Platform.isMobileApp`), use `ServerExtractor` exclusively. A settings override lets users force either strategy on any platform.

**Alternatives considered**:

- **Option A -- WASM-based media processing (ffmpeg.wasm)**: Rejected as a primary strategy. ffmpeg.wasm can transcode local audio/video files but cannot replace yt-dlp's URL downloading capability -- it has no network fetching, site-specific extraction logic, or DRM handling. The core WASM binary is approximately 25MB (custom builds can reduce to ~5MB but lose codecs), which would nearly double Synapse's bundle size. The 2GB WebAssembly memory hard limit constrains file processing. Multi-threaded mode requires SharedArrayBuffer with cross-origin isolation headers (`COOP`/`COEP`), which Obsidian's Electron renderer does not set by default and which conflict with loading cross-origin resources. On mobile, Obsidian uses WKWebView (iOS) and Android WebView via Capacitor -- both support WASM execution in principle, but SharedArrayBuffer availability and Worker thread support in these embedded WebViews is inconsistent and unverified in Obsidian's specific build. Furthermore, ffmpeg.wasm officially dropped Node.js support as of v0.12.0, making it purely browser-targeted. For an Electron app that already has native `child_process` access, native ffmpeg via `execFile` is faster, more capable, and uses less memory. ffmpeg.wasm remains viable as a future local-file-only fallback for mobile if server extraction is unavailable, but this is a stretch goal, not a primary path.

- **Option B -- Server-side extraction only**: Rejected as the sole strategy. Moving all extraction to a cloud service conflicts with Synapse's privacy-first philosophy (user URLs and potentially copyrighted content would transit an external server) and the zero-runtime-deps policy (creates a hard service dependency). It also introduces cost questions (who pays for Lambda compute?), latency (cold starts, large file transfers), and reliability concerns (service outages block all transcription). However, server-side extraction is the only viable path for mobile, so it is incorporated as the mobile leg of the hybrid approach with explicit opt-in and self-hosting support.

- **Option C -- Platform-native APIs**: Rejected. The Web Audio API is a DSP toolkit for processing audio that is already loaded in memory -- it cannot fetch media from URLs, does not understand video container formats, and has no site-specific extraction logic. Obsidian Mobile runs in a Capacitor WebView but does not expose native media framework bridges (iOS AVFoundation, Android MediaCodec) to plugins. Obsidian's plugin API provides `Platform.isDesktopApp`, `Platform.isMobileApp`, `Platform.isIosApp`, `Platform.isAndroidApp`, vault filesystem operations, and `requestUrl` for HTTP -- but no Capacitor plugin bridge for native media processing. Writing custom Capacitor plugins would require forking Obsidian's mobile app, which is not open source. There is no viable path here for URL-based media extraction.

**Rationale**: The hybrid approach is pragmatic and incremental. It preserves the working desktop pipeline (no regression), unlocks mobile support through server-side extraction (the only technically viable mobile path), and creates a clean abstraction that accommodates future extraction backends (community services like cobalt.tools, future WASM improvements, or native Obsidian media APIs if they emerge). The strategy interface also improves testability -- `ServerExtractor` and `LocalExtractor` can be independently mocked and tested. The self-host-first server model avoids creating a Synapse-operated service dependency while still enabling the feature.

**Impact**:
- `AudioExtractor` class refactored into `MediaExtractor` interface + `LocalExtractor` + `ServerExtractor` implementations
- New settings: `video.extractionStrategy` (`auto` | `local` | `server`), `video.serverEndpoint` (URL), `video.serverApiKey` (optional auth)
- `VideoModule` constructor accepts a `MediaExtractor` instead of creating `AudioExtractor` directly
- Mobile users gain access to video transcription features (previously completely gated behind `Platform.isDesktop`)
- Three follow-up implementation issues created for v0.7.0 milestone
- No changes to the audio transcription pipeline (Whisper API) -- only the media fetching/extraction layer is affected

---

## 2026-03-19: Image OCR module with multi-modal AIClient (Issues #162, #165)

**Context**: Users embed images (screenshots, diagrams, handwritten notes) in their vault notes. These images contain text and context that is invisible to AI-powered features — elaboration, enrichment, and summarization all operate on text content only.

**Decision**: Add a dedicated `image` module (`src/image/`) for OCR text extraction using vision models, and extend `AIClient.chat()` to support multi-modal content:

1. **Multi-modal AIClient**: `ChatMessage.content` accepts `string | ContentBlock[]` where `ContentBlock` is either `TextContentBlock` or `ImageContentBlock`. Provider-specific format conversion handles OpenAI (`image_url` with data URI), Anthropic (`image` source with base64), and Ollama (separate `images` array).

2. **ImageExtractor**: Reads image binary from vault, converts to base64, sends to vision model via `AIClient.chat()` with "OCR assistant" system prompt. Results wrapped in `[!synapse-ocr]` callouts.

3. **ImageModule**: Follows standard FeatureModule contract with `CheckpointManager` support. Batch extraction processes embeds in reverse line order with 2-second delay between API calls to avoid rate limits.

4. **Vision model override**: `settings.image.visionModel` temporarily overrides `settings.ai.model` for the duration of vision API calls, then restores the original.

**Alternatives considered**:
- Dedicated OCR library (adds runtime dependency, violates zero-deps policy)
- Always use the primary AI model for vision (some models lack vision capability)
- Process images client-side without AI (limited OCR quality)

**Rationale**: Vision models (GPT-4o, Claude) already excel at OCR and image understanding. Using the existing `AIClient` with multi-modal extensions avoids new dependencies while leveraging provider-native vision support. The model override pattern lets users choose a vision-capable model independently of their text model.

**Impact**: New `src/image/` module with 6 files. `AIClient` gains `ContentBlock` support across all three providers. `synapse-ocr` callout type added. Image OCR accessible via `NoteMediaModal` (transcription UI) or direct API.

---

## 2026-03-19: Image analysis enriches elaboration proposals (Issues #163, #167)

**Context**: When generating elaboration proposals for stub notes, the AI only sees the note's text content. Images embedded in the note (screenshots, diagrams, photos) often contain crucial context — a photo of a location, a diagram of an architecture, handwritten meeting notes — that should inform the proposal.

**Decision**: Add `ImageAnalyzer` to the elaboration module that uses multi-modal `AIClient.chat()` to analyze up to 5 embedded images per note before proposal generation:

- Finds both wiki-link (`![[image.png]]`) and markdown (`![alt](path)`) image references
- Skips external URLs (only vault images analyzed)
- Produces `ImageAnalysis` objects with description, location hints, and metadata clues
- Image analysis context is injected into the proposal generation prompt
- Graceful degradation: individual image failures are skipped without blocking the proposal

**Alternatives considered**:
- Analyze images only in the image module, not during elaboration (misses contextual value)
- Always analyze all images without cap (token overflow risk on image-heavy notes)
- Use OCR text extraction instead of image analysis (loses visual context like layout, colors, spatial relationships)

**Rationale**: A stub note with a photo of a mountain and the text "Trip notes" should produce proposals about a hiking trip, not generic travel content. Image analysis provides semantic understanding beyond OCR — it can describe what's in a photo, read a diagram's structure, or identify a location from visual cues. The 5-image cap prevents token explosion while covering most real-world notes.

**Impact**: Elaboration proposals are more contextually relevant for notes containing images. Uses the same `image.visionModel` override pattern as the image module.

---

## 2026-03-19: Preserve image embeds in AI-generated content (Issue #161)

**Context**: When AI models process note content containing image embeds (`![[photo.png]]` or `![alt](url)`), they sometimes strip or mangle the embed syntax. Image references in the original note would be lost after elaboration or tidy operations.

**Decision**: Sanitize AI responses to preserve image embed syntax. Both external URL embeds (`![alt](https://...)`) and internal wiki-links (`![[image.png]]`) are protected during response processing.

**Alternatives considered**:
- Strip all images from AI input and re-inject after (complex, loses contextual placement)
- Post-process AI output to restore images from original (fragile, depends on position matching)

**Rationale**: Preserving embeds inline is simpler and more robust than stripping and re-injecting. AI models generally handle the syntax well; the sanitizer just needs to avoid removing it.

**Impact**: Image embeds survive elaboration, tidy, and other AI-powered transformations.

---

## 2026-03-19: Proper resource cleanup on plugin unload (Issue #170)

**Context**: The plugin registered `setTimeout` handles and injected custom CSS styles (for notifications) during operation but did not clean them up when the plugin was unloaded. This caused stale timers firing after reload and orphaned `<style>` elements accumulating in the DOM.

**Decision**: Track all `setTimeout` handles and injected `<style>` elements, and clean them up in `onunload()`. Specifically:
- `NotificationManager` removes its injected `<style>` element
- `main.ts` clears the delayed checkpoint check timer
- All modules properly clean up on `onunload()`

**Alternatives considered**:
- Ignore cleanup (works but accumulates DOM garbage across reloads)
- Use Obsidian's `registerInterval()` for all timers (doesn't cover one-shot `setTimeout`)

**Rationale**: Clean unload is essential for plugin development (frequent reloads) and for Obsidian stability. Leaked timers can cause errors when callbacks fire against a destroyed plugin instance.

**Impact**: No more stale timers or orphaned styles after plugin unload/reload.

---

## 2026-03-19: Migrate settings headings to setHeading() API (Issue #171)

**Context**: The settings tab used `containerEl.createEl('h2', ...)` to render section headings. Obsidian's `Setting` API provides `setHeading()` which integrates better with the settings UI (proper indentation, collapsible sections in future).

**Decision**: Replace all `createEl('h2', ...)` and `createEl('h3', ...)` calls in `settings-tab.ts` with `new Setting(containerEl).setName('...').setHeading()`.

**Alternatives considered**:
- Keep `createEl` (works but inconsistent with Obsidian API best practices)

**Rationale**: `setHeading()` is the idiomatic Obsidian approach for settings section headers. It ensures consistent styling and forward-compatibility with future Obsidian settings UI improvements.

**Impact**: Visual appearance unchanged. Settings tab code follows Obsidian API conventions.

---

## 2026-03-18: Title proposal module for untitled and mismatched notes (Issue #150)

**Context**: After elaboration, transcription, or summarization, notes often retain their original filename (e.g., "Untitled", "Untitled 2") or have titles that no longer match their content. Users had to manually rename files.

**Decision**: Add a `title` module that detects two conditions and proposes AI-generated titles:
- **Untitled detection**: filenames matching `Untitled*` pattern trigger `suggestTitle()` via AI
- **Content-mismatch detection**: AI evaluates whether the current filename reflects the note's content; if not, it proposes a better title

Title checks are wired as cross-module callbacks in `main.ts`, triggered after enrichment (or directly after elaboration/transcription/summarization/deep-dive when enrichment is disabled). Proposals appear in the unified sidebar with yellow color coding. Accepting a title proposal renames the file.

The module does NOT use CheckpointManager (single-note operations, not vault scans).

**Alternatives considered**:
- Auto-rename without proposal (risky -- changes file paths, breaks links)
- Only detect untitled notes (misses content drift after elaboration)
- Batch title check during vault scan (over-engineered for a per-note operation)

**Rationale**: Title proposals fit naturally into the existing proposal-review workflow. The two-trigger design catches both obvious cases (Untitled) and subtle ones (content evolved past the original title). File rename is a high-impact action that warrants user confirmation via the sidebar.

**Impact**: New `src/title/` module with 5 files. Unified sidebar gains a 5th proposal type (yellow cards). Title settings added under `settings.title`. Cross-module callbacks in `main.ts` expanded.

---

## 2026-03-18: Content-aware summary templates with recipe detection (Issue #145)

**Context**: The summarize module treated all URL content identically, producing bullet-point or paragraph summaries. Recipe pages contain structured data (ingredients, steps, prep time) that generic summaries lose.

**Decision**: Add content-type detection to the summarize pipeline:
1. `content-fetcher.ts` extracts JSON-LD structured data from fetched HTML (Recipe, Article, etc.)
2. `summarizer.ts` detects content type and selects a specialized template
3. Recipe template: amalgamates ingredients from multiple JSON-LD entries, requires exact amounts, includes step images
4. Default template: existing bullets/paragraph/key-points behavior

Subsequent PRs refined this: exact ingredient amounts required (#149), step images included (#149), JSON-LD recipe data extraction to amalgamate ingredients across multiple Recipe objects (#153).

**Alternatives considered**:
- Always use generic summarization (loses structured data)
- Hard-code recipe detection only (not extensible to other content types)
- Use a separate command for recipe summarization (fragments UX)

**Rationale**: JSON-LD is a widely-used standard on recipe sites. Extracting structured data produces dramatically better summaries than feeding raw HTML to an LLM. The template system is extensible -- future content types (articles, products) can be added without changing the pipeline.

**Impact**: Recipe URLs produce structured summaries with exact ingredients and steps. The `autoDetectTemplates` setting controls this behavior. Non-recipe URLs are unaffected.

---

## 2026-03-18: TikTok URL normalization (Issue #155)

**Context**: TikTok URLs often include query parameters (tracking, session tokens) that cause the same video to be treated as different URLs. This led to duplicate transcription attempts and failed deduplication.

**Decision**: Strip query parameters from TikTok URLs during normalization in `url-detector.ts`. The canonical URL form is `https://www.tiktok.com/@user/video/{id}` with no query string.

**Alternatives considered**:
- Strip query params from all URLs (would break YouTube timestamp URLs)
- Normalize at transcription time only (wouldn't fix detection/matching)

**Rationale**: TikTok query params are purely tracking/session data -- they don't affect video content. YouTube params (like `t=` for timestamp) are meaningful, so normalization must be platform-specific.

**Impact**: TikTok URLs are consistently matched regardless of tracking parameters. No behavior change for YouTube URLs.

---

## 2026-03-18: Unified sidebar expanded to 5 proposal types

**Context**: The title module added a 5th proposal type to the unified sidebar (previously elaboration, enrichment, organize, deep-dive).

**Decision**: Extend `UnifiedItem` to a 5-way discriminated union adding `{ kind: 'title'; data: TitleProposal }`. Title cards show current vs proposed title, trigger reason (untitled/mismatch), and AI reasoning. Yellow color coding distinguishes them from other types. Accept triggers file rename.

**Alternatives considered**:
- Separate modal for title proposals (inconsistent with existing proposal workflow)
- Auto-apply title changes without review (too risky -- renames affect links)

**Rationale**: Consistency with the existing proposal-review pattern. Users already check the sidebar for proposals; title suggestions appear alongside other proposal types naturally.

**Impact**: `UnifiedViewCallbacks` gains `onTitleAccept` and `onTitleReject`. Card type table now has 5 entries (blue, green, orange, purple, yellow).

---

## 2026-03-18: Reject All button for proposals (Issue #141)

**Context**: Users with many pending proposals had to reject them one at a time. The existing Accept All button had no counterpart for bulk rejection.

**Decision**: Add a "Reject All" button to the unified sidebar, visible when 2+ proposals are pending. Processes all proposals sequentially, same as Accept All.

**Alternatives considered**:
- Only provide individual reject buttons (tedious for large batches)
- Add a "Clear All" that deletes proposals without marking them rejected (loses audit trail)

**Rationale**: Symmetric with Accept All. Users who scan proposals and find them unhelpful shouldn't need to reject each one individually.

**Impact**: New button in the unified sidebar header. All proposal types support rejection through their existing reject callbacks.

---

## 2026-03-18: Rebrand from Auto Notes to Synapse (Issue #124)

**Context**: The plugin name "Auto Notes" was generic and didn't convey the plugin's purpose of connecting knowledge through AI. A more distinctive name was needed as the project matured toward public release.

**Decision**: Rename the plugin from "Auto Notes" to "Synapse" across all code, configuration, and documentation:
- Manifest: `id: "synapse"`, `name: "Synapse"`
- Plugin class: `AutoNotesPlugin` → `SynapsePlugin`
- Settings type: `AutoNotesSettings` → `SynapseSettings`
- Data folder: `.auto-notes/` → `.synapse/`
- Callout types: `auto-notes-*` → `synapse-*`
- All user-facing strings and command prefixes

A one-time data folder migration runs on load: if `.auto-notes/` exists and `.synapse/` does not, the old folder is renamed. If both exist, a warning is logged and the user must merge manually. The legacy `.auto-notes/` folder is added to `.gitignore`.

**Alternatives considered**:
- Keep "Auto Notes" (too generic, likely name collisions with other plugins)
- Use a migration plugin or manual instructions (more friction for existing users)
- Support both names indefinitely (maintenance burden, confusing code)

**Rationale**: "Synapse" evokes neural connections, fitting for a plugin that builds knowledge graphs. The automatic migration ensures existing users don't lose data. The clean break (no dual-name support) keeps the codebase simple.

**Impact**: All references to "Auto Notes" are historical. Existing users with `.auto-notes/` data folders are migrated automatically. Callout CSS selectors changed (users with custom CSS for `auto-notes-*` callouts need to update).

---

## 2026-03-18: Shared CheckpointManager singleton (Issue #47)

**Context**: Long-running operations (vault-wide scans, batch transcriptions) could be interrupted by plugin reload or Obsidian restart, losing all progress. Each module could create its own checkpoint manager, but that would mean duplicated storage and inconsistent UX.

**Decision**: Create a single `CheckpointManager` in `main.ts` and inject it into all modules via constructor. The checkpoint manager:
- Stores checkpoints as JSON in `.synapse/checkpoints/`
- Tracks `completedItems` and `remainingItems` per operation
- Supports `resume()` to return remaining work and `discard()` to abandon
- Fires deferred tasks (e.g., sidebar refresh) on completion
- Uses per-checkpoint write mutex to prevent concurrent read-modify-write corruption

On startup (delayed 3 seconds), `main.ts` checks for incomplete checkpoints and offers the user Resume/Dismiss options. The unified sidebar shows a banner for any incomplete checkpoints.

**Alternatives considered**:
- Per-module checkpoint managers (duplicated code, inconsistent storage)
- No checkpoint support, restart from scratch (poor UX for expensive operations)
- Obsidian's `loadData`/`saveData` for state (doesn't support per-operation granularity)

**Rationale**: A single shared manager ensures consistent storage, UI integration, and lifecycle management. Constructor injection makes the dependency explicit and testable. The delayed startup check avoids blocking plugin load.

**Impact**: All feature modules accept `CheckpointManager` as a constructor parameter. Each module implements `resumeFromCheckpoint(checkpoint)`. The `synapse:manage-checkpoints` command provides manual access to interrupted operations.

---

## 2026-03-17: Unified transcription — 6 commands to 2 + 1 utility (Issue #20)

**Context**: Audio and video modules each had their own modal classes for transcription: `TranscriptionModal` and `NoteAudioModal` in `src/audio/`, `VideoModal` and `NoteVideoModal` in `src/video/`. This meant 6 separate transcription commands, 4 modal classes, and duplicated UI patterns across two modules.

**Decision**: Consolidate into a new `src/transcription/` module with two modal classes:
- **UnifiedTranscriptionModal** — combines audio file picker and video URL input in a single modal (replaces `TranscriptionModal` + `VideoModal`)
- **NoteMediaModal** — scans the current note for both audio embeds and video URLs, presents a unified selection UI (replaces `NoteAudioModal` + `NoteVideoModal`)

Reduce to 2 unified commands + 1 utility:
- `synapse:transcribe-media` — opens UnifiedTranscriptionModal
- `synapse:transcribe-note-media` — opens NoteMediaModal for the current note
- `synapse:check-dependencies` — checks yt-dlp/ffmpeg availability (retained from video module)

The transcription module is UI-only; it delegates all work to AudioModule and VideoModule via callbacks wired in `main.ts`. AudioModule and VideoModule expose new public methods (`transcribeFileToActiveNote`, `transcribeUrlToActiveNote`, `transcribeAndInsert`) for the unified orchestration.

Settings tab reorganized with a "Media Transcription" parent heading grouping both audio and video settings.

**Alternatives considered**:
- Keep separate commands with a "smart" command that auto-detects media type (still requires two modal implementations)
- Merge Audio and Video modules entirely (too much coupling; they have independent provider configurations and different external dependencies)
- Add transcription UI to each module's own modal but share via inheritance (fragile, tight coupling between UI classes)

**Rationale**: Users think in terms of "transcribe this media" — not "is this audio or video?" The unified modal handles both media types with a single entry point. Keeping AudioModule and VideoModule as separate backend modules preserves clean separation of concerns (different providers, different external tools). The transcription module acts as a thin UI layer that delegates to the right backend.

**Impact**:
- 4 modal files deleted (`audio/transcription-modal.ts`, `audio/note-audio-modal.ts`, `video/video-modal.ts`, `video/note-video-modal.ts`)
- 3 new files in `src/transcription/` (unified-modal.ts, note-media-modal.ts, index.ts)
- Command count reduced from ~25 to 21
- Single ribbon icon (`mic`) for all transcription
- Audio and video modules no longer register their own commands (except `check-dependencies`)

---

## 2026-03-16: Deep-dive generate-all-upfront model

**Context**: When a user triggers a deep dive, the system needs to decide whether to generate child notes one at a time (with user approval between each) or generate the entire tree upfront and let the user accept/reject afterward.

**Decision**: Generate the entire proposal tree upfront in a single BFS traversal, store all proposals, and present them in the unified sidebar for batch review. The user confirms once before generation starts, then reviews all proposals afterward.

**Alternatives considered**:
- Interactive step-by-step generation (user approves each level before proceeding -- more control but slow and tedious for large trees)
- Background generation with streaming UI updates (complex, hard to cancel cleanly)
- Generate only depth 0, let user trigger deeper dives manually (safe but loses the recursive discovery value)

**Rationale**: Upfront generation minimizes user friction. A deep dive into a note with 5 topics at depth 3 could produce 15-50 proposals -- asking for approval at each step would be exhausting. The BFS queue processes topics breadth-first, so proposals at depth 0 are ready for review while deeper levels are still generating. The single confirmation gate before generation prevents accidental API costs.

**Impact**: Users get a complete proposal tree to browse. They can accept individual notes or reject branches (cascade rejection removes children too). Progress tracking and cancellation are available during generation.

---

## 2026-03-16: Local heuristic quality scorer (no AI)

**Context**: The deep-dive module needs to decide when to stop recursing. A topic at depth 2 that produces thin, generic content shouldn't spawn more children.

**Decision**: Use a local heuristic scorer (`quality-scorer.ts`) with five weighted factors -- no AI call for scoring:
- Topic count (0.3): `min(1.0, childTopics / 3)`
- Word count (0.2): `min(1.0, wordCount / 200)`
- Generic penalty (0.2): penalizes 1-word titles or common words ("introduction", "overview", etc.)
- Overlap penalty (0.2): fraction of child topics already in ancestor list
- Depth decay (0.1): `1.0 - (depth / maxDepth * 0.5)`

Score below `qualityThreshold` (default 0.4) stops recursion for that branch.

**Alternatives considered**:
- AI-based quality assessment (adds an API call per proposal; doubles cost for marginal benefit)
- Fixed depth limit only (doesn't account for content quality; wastes API calls on thin branches)
- User-defined per-topic stop/continue (too interactive for upfront generation model)

**Rationale**: Local heuristics are free, fast, and surprisingly effective. The overlap penalty catches circular topics. The generic penalty avoids wasting API calls on "Introduction to X" or "Overview" notes that won't have rich subtopics. Word count correlates with generation quality. The configurable threshold lets users tune aggressiveness.

**Impact**: Deep dives terminate branches early when quality drops, saving API costs. The `earlyTerminations` stat in run metadata shows how many branches were pruned.

---

## 2026-03-16: Cascade rejection for deep-dive proposals

**Context**: Deep-dive proposals form a tree. When a user rejects a depth-0 proposal, its children (depth 1, 2, ...) become orphaned -- they reference a parent note that will never exist.

**Decision**: Rejecting a proposal automatically rejects all its descendants. The `DeepDiveStore.cascadeReject(id)` method walks the `childProposalIds` tree and marks all as rejected. The UI shows a count: "Rejected 5 proposals (including children)."

**Alternatives considered**:
- Reject only the selected proposal, leave children pending (orphaned proposals confuse users)
- Delete children entirely (loses the record for run statistics)
- Ask user per child whether to keep or reject (too much friction)

**Rationale**: An orphaned child proposal makes no sense -- it would create a note about a subtopic of a note that doesn't exist. Cascade rejection is the only consistent behavior. Keeping rejected proposals (rather than deleting) preserves run statistics for debugging quality thresholds.

**Impact**: Users can prune entire subtrees with a single reject. The run's proposal count and depth stats remain accurate.

---

## 2026-03-16: Deep-dive auto-enrich and auto-organize on accept

**Context**: When a user accepts a deep-dive proposal, the new note is created bare -- no tags, no links, no enrichment. Users would need to manually trigger enrichment and organize on each accepted note.

**Decision**: Add two opt-in callbacks:
- `autoEnrichOnAccept` (default: true): triggers `enrichment.enrich(filePath, 'deep-dive')` after note creation
- `autoOrganizeOnAccept` (default: false): triggers `organize.organizeNote(file)` after note creation

Both are wired in `main.ts` only when the corresponding modules are enabled.

**Alternatives considered**:
- Always enrich and organize (opinionated, hard to disable)
- Never auto-trigger (requires manual commands on every accepted note)
- Batch enrich/organize all accepted notes at once (complex, timing issues)

**Rationale**: Enrichment is low-risk and high-value -- newly generated notes benefit from tags and links immediately. Organize is off by default because moving a just-created note before the user has reviewed it can be surprising. Both are configurable per user preference.

**Impact**: Accepted deep-dive notes are automatically connected to the vault graph. Organize can be enabled for users who want fully automated file management.

---

## 2026-03-16: Organize module uses dual action model (move vs propose)

**Context**: The organize module analyzes note content and determines the best directory. Sometimes the best directory already exists; sometimes a new directory needs to be created.

**Decision**: Two action types:
- **move**: if the AI recommends an existing directory, move the note immediately with a snapshot for undo
- **propose-new-directory**: if a new directory is needed, create a proposal for user review in the sidebar

**Alternatives considered**:
- Always propose (too much friction for obvious moves to existing directories)
- Always move, create directories automatically (risky -- bad AI suggestions create folder clutter)
- Only move to existing directories, never suggest new ones (limits organization growth)

**Rationale**: Existing directories are user-validated locations. Moving to them is safe and reversible (via snapshot/undo). New directories deserve user confirmation because they change vault structure permanently. This split gives users speed where it's safe and control where it matters.

**Impact**: Most organizes are instant moves. Only novel directory suggestions require sidebar review.

---

## 2026-03-16: Summarize module creates standalone notes for enrichment-section links

**Context**: The summarize module handles two contexts: inline URLs/transcriptions in the note body, and external reference links added by enrichment (in the `## References` section). Inline summaries are simple blockquotes. But enrichment-section links are references to external resources -- summarizing them inline would clutter the references section.

**Decision**: When summarizing a URL in the enrichment section:
1. Fetch and summarize the content with a comprehensive prompt
2. Create a standalone summary note (new file in vault)
3. Replace the external `[title](url)` link with an internal `[[Summary - title]]` link in the source note

When summarizing outside the enrichment section, insert a blockquote summary inline after the URL.

**Alternatives considered**:
- Always inline (clutters enrichment sections)
- Always create standalone notes (overkill for simple URL summaries in note body)
- Never summarize enrichment links (misses opportunity to bring external knowledge into the graph)

**Rationale**: Enrichment-section links represent curated references. Converting them to internal notes with full summaries strengthens the knowledge graph. The external URL is preserved in the summary note, so no information is lost. Inline summaries are more appropriate for casual URL mentions in the note body.

**Impact**: Users can "internalize" their external references into vault notes. The original reference link is replaced with an internal link, keeping the references section clean.

---

## 2026-03-16: Unified view expanded to 4 proposal types with color coding

**Context**: The unified proposal view originally supported elaboration and enrichment. The organize and deep-dive modules added two new proposal types that needed review UI.

**Decision**: Extend `UnifiedItem` to a 4-way discriminated union: `elaboration | enrichment | organize | deep-dive`. Each type gets a distinct color (blue, green, orange, purple) and a specialized review pane:
- Organize: shows proposed directory, AI reasoning, accept/reject
- Deep-dive: shows topic title, depth badge, quality score, content preview, child count warning, accept/reject

**Alternatives considered**:
- Separate views per module (fragmented UX, already rejected this once)
- Tabs within the sidebar (adds navigation overhead)
- Only show deep-dive in a modal (inconsistent with other proposal types)

**Rationale**: Consistency -- all proposal types use the same browse-and-review workflow. Color coding provides instant visual differentiation. The deep-dive review pane is read-only (unlike elaboration's editable textarea) because generated notes are complete and shouldn't be hand-edited before acceptance.

**Impact**: One sidebar, four proposal types, four colors. Users have a single place to manage all pending proposals.

---

## 2026-03-13: On-demand folder creation in stores

**Context**: Store classes (ProposalStore, EnrichmentStore, TidyStore) relied on an `init()` call during plugin startup to create their storage folders. If the folder was deleted while the plugin was running, subsequent saves would fail.

**Decision**: Add `await ensureFolder(this.app, this.folderPath)` at the top of every `save()` method, in addition to the existing `init()` call. The `ensureFolder` function in `shared/file-utils.ts` handles the race condition where a folder exists on disk but not in the vault cache.

**Alternatives considered**:
- Rely solely on `init()` (fails if folder deleted mid-session)
- Create folder lazily on first save only, remove `init()` (startup validation is still useful)

**Rationale**: Belt-and-suspenders approach. The `init()` call catches configuration errors early (bad path, permissions); the `save()` call handles runtime deletion. `ensureFolder` is idempotent and cheap.

**Impact**: Stores are resilient to folder deletion during plugin runtime. No behavior change for normal usage.

---

## 2026-03-13: Git workflow -- protected main, feature branches, bot identity

**Context**: The project was growing beyond solo development. Multiple agents (human and AI) needed to contribute without stepping on each other's work or breaking main.

**Decision**: Establish a formal git workflow:
- **Protected main**: never push directly; all changes via pull requests
- **Feature branches**: `feat/`, `fix/`, `refactor/`, `chore/` prefixes
- **Bot identity**: all git operations use the project bot identity (never personal identities)
- **Co-authored commits**: a `Co-Authored-By` trailer naming the project bot identity
- **Pre-flight checklist**: type-check, test, build before pushing
- **Worktrees**: for parallel work on conflicting files

**Alternatives considered**:
- Trunk-based development (risky without CI/CD gate)
- Personal identity for commits (confuses authorship tracking)
- No formal workflow (works solo, breaks with multiple contributors)

**Rationale**: Protected main prevents accidental breakage. Feature branches isolate work-in-progress. The bot identity creates a clear audit trail distinguishing automated from manual commits. Worktrees enable parallel agent work without branch switching.

**Impact**: All contributors follow the same workflow. PRs are the only path to main. The git-workflow skill (`/.claude/skills/git-workflow/SKILL.md`) documents the full protocol.

---

## 2026-03-13: Teams infrastructure for multi-agent coordination

**Context**: The project uses multiple specialized AI agents (architect, security, docs, elaboration-designer, transcription-engineer). These agents need clear role boundaries, shared skills, and coordination mechanisms.

**Decision**: Create a teams infrastructure under `.claude/agents/` with dedicated agent definition files. Each agent has:
- A name and description
- A list of skills they can use
- A list of allowed tools
- Clear responsibility boundaries

**Alternatives considered**:
- Single monolithic agent (loses specialization benefits)
- Ad-hoc agent instructions (inconsistent, hard to maintain)
- External coordination tool (adds complexity, another dependency)

**Rationale**: Explicit agent definitions prevent role confusion and scope creep. Skills are shared (any agent can use `git-workflow`), but responsibilities are distinct (only `security` audits for vulnerabilities). The file-based approach is version-controlled and easy to extend.

**Impact**: Seven agents defined: architect, security, docs-agent, docs-human, elaboration-designer, plugin-architect, transcription-engineer. Adding a new agent means creating a new `.md` file in `.claude/agents/`.

---

## 2026-03-13: Enrichment redesign -- tags as metadata classifiers, topics as links

**Context**: The original enrichment module used a `TagScorer` that treated tags as topic labels (e.g., `#machine-learning`, `#python`). This conflicted with Obsidian best practices: tags work best as metadata classifiers (status, type, source), while topics belong as `[[internal links]]` in the knowledge graph.

**Decision**: Replace `TagScorer` with two new components:
- **MetadataClassifier** (`metadata-classifier.ts`): classifies notes using a user-defined tag vocabulary. Tags are rare, purposeful metadata (e.g., `#draft`, `#reference`, `#meeting-notes`). AI classifications are validated against the vocabulary -- hallucinated tags are rejected.
- **TopicExtractor** (`topic-extractor.ts`): extracts key concepts from note content and converts them to `[[internal link]]` candidates. Matched topics (existing vault notes) become link suggestions immediately. Unmatched topics are accumulated for cross-note resolution.

**Alternatives considered**:
- Keep TagScorer with frequency + proximity weighting (treats tags as topics, against Obsidian conventions)
- Tags only, no topic extraction (misses link graph opportunities)
- AI-only link suggestions without vault matching (ignores existing knowledge graph)

**Rationale**: This aligns with the Obsidian community consensus: tags are for classification/filtering, links are for building a knowledge graph. A user who searches `#draft` expects to find incomplete notes, not every note mentioning "drafts." Topic extraction surfaces the concepts that should be linked, not tagged.

**Impact**: The `TagVocabularyEntry` setting defines allowed tag categories. Users control exactly which tags the system can suggest. Topics become link candidates, enriching the knowledge graph. The old `TagScorer` class no longer exists.

---

## 2026-03-13: New-note suggestions require 2+ independent references

**Context**: During vault-wide enrichment scans, the `TopicExtractor` identifies topics that do not match any existing vault note. These could be suggested as "create this new note" candidates. However, a single AI mention of a topic is weak evidence -- it might be noise.

**Decision**: Only promote an unmatched topic to a new-note suggestion when 2 or more notes independently reference the same topic. The `TopicExtractor` accumulates unmatched topics in a `pendingNewTopics` map during the scan, then `resolveNewNoteCandidates()` filters for multi-reference topics in Phase 4.

**Alternatives considered**:
- Suggest new notes for any unmatched topic (too noisy, creates clutter)
- Require 3+ references (too conservative, misses genuine connections)
- Never suggest new notes (misses knowledge graph growth opportunities)
- Human threshold setting (adds settings complexity for marginal benefit)

**Rationale**: Two independent notes surfacing the same concept is strong evidence of a genuine hub topic worth creating. Single mentions are often contextual noise or AI hallucination. The 2-note threshold balances signal quality against discovery.

**Impact**: Vault scans produce fewer but higher-quality new-note suggestions. Single-note enrichment never suggests new notes (no cross-note evidence available).

---

## 2026-03-13: Proximity scoring weights lowered -- topical relevance dominates

**Context**: The original link scoring gave equal weight to folder proximity and topical relevance. This produced link suggestions biased toward nearby files even when topically unrelated.

**Decision**: Reduce proximity scoring multipliers in `LinkResolver`:
- Graph hop candidates: `proximity * 0.25` (was higher)
- Shared tag candidates: `proximity * sharedCount * 0.15` (was higher)
- Folder proximity candidates: `proximity * 0.15` (was higher)

In `mergeTopicCandidates()`, topic relevance dominates: graph proximity adds only `existing.score * 0.2` as a bonus when a candidate appears in both sources. Topic base score is 0.7; proximity contributes at most 0.2 * proximity.

**Alternatives considered**:
- Keep equal weighting (proximity bias overwhelms topical relevance)
- Remove proximity entirely (loses useful same-folder signal)
- User-configurable balance slider (adds UI complexity for a tuning parameter)

**Rationale**: Topic relevance is the primary signal -- a note about "React Hooks" should link to other React notes regardless of folder. Proximity is a tiebreaker, not a driver. The lowered weights ensure topically relevant notes in distant folders still surface.

**Impact**: Link suggestions are more topically relevant and less biased by folder structure. The `weights` settings still control proximity tiers, but their influence on final scores is reduced.

---

## 2026-03-13: Vault-wide enrichment scan with 4-phase flow

**Context**: Single-note enrichment worked well, but users needed a way to enrich their entire vault at once. A naive "loop over all files" approach would be expensive (many AI calls) and couldn't leverage cross-note evidence for new-note suggestions.

**Decision**: Implement a 4-phase vault scan in `EnrichmentModule.scanVault()`:
1. **Scan**: collect eligible files (respecting exclude rules), warm VaultAnalyzer caches
2. **Confirm**: user confirmation via NotificationManager (gates expensive AI calls)
3. **Generate**: per-file enrichment with progress tracking and cancellation. TopicExtractor accumulates unmatched topics across all files
4. **Resolve**: `TopicExtractor.resolveNewNoteCandidates()` -- topics referenced by 2+ notes become new-note link suggestions, injected into existing proposals via `LinkResolver.mergeTopicCandidates()`

On error or cancellation in Phase 3, all created proposals are rejected and pending topics are cleared.

**Alternatives considered**:
- Simple loop with per-note confirmation (too many dialogs)
- Background processing without confirmation (expensive surprise API bills)
- Batch AI calls for multiple notes at once (token limits, harder to cancel per-note)

**Rationale**: The 4-phase design separates cheap operations (scan) from expensive ones (AI calls), giving the user a gate before costs are incurred. Phase 4 is the key innovation: cross-note topic resolution can only happen after all notes have been processed, so it must be a separate post-processing step.

**Impact**: Users can enrich their entire vault with one command. The confirmation step prevents accidental API charges. Cross-note topic resolution produces new-note suggestions that single-note enrichment cannot.

---

## 2026-03-13: Tidy module uses immediate apply, no proposals

**Context**: The tidy feature (spelling/formatting correction) was being designed. Other modules (elaboration, enrichment) use a proposal-review workflow where changes are stored as JSON proposals and presented in a sidebar for user approval.

**Decision**: Tidy applies changes immediately to the note without a proposal step. A snapshot of the original content is saved to `.synapse/tidy-snapshots/` for undo capability.

**Alternatives considered**:
- Proposal workflow like elaboration/enrichment (adds friction for low-risk changes)
- Diff view showing before/after (complex UI for minimal benefit)
- No undo capability (risky if AI makes unwanted formatting changes)

**Rationale**: Tidy changes are cosmetic -- spelling fixes and markdown formatting only, no content addition or removal. The risk of unwanted changes is low, and the undo command provides a safety net. A full proposal workflow would slow down a feature that should feel instant. One snapshot per file (overwriting previous) keeps storage bounded.

**Impact**: Users run `Tidy current note` and see changes immediately. If unsatisfied, `Undo last tidy` restores the original content. No sidebar review needed.

---

## 2026-03-13: Unified proposal view replaces per-module sidebars

**Context**: Elaboration and enrichment each had their own sidebar view classes (`ProposalReviewView`, `EnrichmentReviewView`) and their own modals. Users had to navigate between separate UI surfaces to review different types of proposals.

**Decision**: Create a single `UnifiedProposalView` in `src/views/` that displays all proposal types in one sidebar. The view has multiple rendering modes: list (all proposals grouped by note), elaboration review (editable textarea), enrichment review (per-item checkboxes), organize review (directory + reasoning), and deep-dive review (topic + quality score + content preview). Legacy view classes remain in the codebase but are not registered by `main.ts`.

**Alternatives considered**:
- Keep separate views (fragmented UX, multiple ribbon icons needed)
- Tabbed view with one tab per module (added complexity)
- Modal-only workflow without sidebar (less persistent, harder to browse)

**Rationale**: A single sidebar reduces cognitive overhead -- users have one place to check for pending proposals. The `UnifiedItem` discriminated union keeps the data model clean. Color-coded cards (blue for elaboration, green for enrichment, orange for organize, purple for deep-dive) provide visual distinction without separate views.

**Impact**: One ribbon icon (sparkles) opens all proposals. Legacy views are dead code but preserved for reference. The view is refreshed via callbacks from all four proposal-generating modules through `main.refreshUnifiedView()`.

---

## 2026-03-13: Replace modals with inline review panes and clickable note links

**Context**: The initial proposal review flow used Obsidian `Modal` dialogs for viewing proposal details. Modals blocked interaction with the rest of the app and couldn't link back to source notes.

**Decision**: Replace modals with inline review panes within the unified sidebar view. Proposal headings are clickable links that open the source note in the main editor pane.

**Alternatives considered**:
- Keep modals (blocking, can't reference source note simultaneously)
- Open proposals in a new pane (too many panes)

**Rationale**: Inline review lets users see the proposal and the source note side by side. Clickable note links provide immediate navigation context. The sidebar persists while users navigate between notes.

**Impact**: Review workflow is non-blocking. Users can read the source note while deciding on a proposal.

---

## 2026-03-13: Centralized notification system with cancellation and two-phase vault scan

**Context**: Feature modules used ad-hoc `new Notice()` calls for progress reporting. Long-running operations (vault scans, batch transcriptions) had no cancellation mechanism, and there was no way to show progress or prevent duplicate operations.

**Decision**: Create `NotificationManager` in `src/shared/` providing:
- Tracked operations with animated status, progress counters, and cancel buttons
- Non-dismissible notices for running operations
- Confirmation snackbars (Proceed/Cancel) returning `Promise<boolean>`
- Status bar integration showing active operation count
- CSS injection for styled notices

Vault scanning uses a two-phase approach: Phase 1 scans without API calls, Phase 2 asks for confirmation before generating proposals (which costs API credits).

**Alternatives considered**:
- Per-module notification logic (duplicated, inconsistent)
- Obsidian's built-in `Notice` only (no cancellation, no progress, auto-dismisses)
- Custom status bar only without notices (not attention-getting enough)

**Rationale**: Centralized notifications ensure consistent UX across all modules. Cancellation is critical for operations that make paid API calls. The two-phase vault scan prevents accidental credit consumption when a scan finds many stub notes. All modules receive `NotificationManager` via constructor injection.

**Impact**: All modules use `NotificationManager` for user communication. Operations are cancellable via `handle.cancelled`. The confirmation snackbar gates expensive operations.

---

## 2026-03-13: Enrichment module with proximity-weighted tag scoring

**Context**: After notes are elaborated or transcribed, they lack connections to the rest of the vault -- no tags, no links to related notes, no external references.

**Decision**: Add an enrichment module that analyzes vault structure to suggest tags, internal links, external references, and frontmatter attributes. Tag scoring uses a proximity-weighted algorithm: candidate tags are scored by how often they appear in nearby notes (same folder > sibling > cousin > distant), combined with vault-wide frequency. Internal links are resolved from graph hops, shared tags, and folder proximity.

**Alternatives considered**:
- AI-only suggestions without vault context (ignores existing vault structure)
- Simple frequency-based tagging (doesn't account for note relationships)
- Manual tagging reminders (no automation)

**Rationale**: Proximity weighting produces tags that are contextually relevant to where the note lives in the vault hierarchy, not just globally popular tags. The pure function `computeProximityWeight()` is testable and configurable via six weight parameters. Combining AI suggestions with vault analysis produces better results than either alone.

**Impact**: Notes gain contextual tags and connections automatically. The enrichment runs after elaboration acceptance or transcription completion (when `autoEnrich` is enabled), or manually via command.

---

## 2026-03-13: Cross-module callbacks wired in main.ts

**Context**: When an elaboration proposal is accepted or a transcription completes, the resulting note should be enriched automatically. Modules need to communicate completion events without direct dependencies on each other.

**Decision**: Wire callbacks in `main.ts` using simple function assignments:
- `elaboration.onProposalAccepted(filePath)` -> `enrichment.enrich(filePath, 'elaboration')`
- `audio.onTranscriptionComplete(filePath)` -> `enrichment.enrich(filePath, 'transcription')`
- `video.onTranscriptionComplete(filePath)` -> `enrichment.enrich(filePath, 'transcription')`
- `summarize.onSummaryComplete(filePath)` -> `enrichment.enrich(filePath, 'summarization')`
- `deepDive.onNoteAccepted(filePath)` -> `enrichment.enrich(filePath, 'deep-dive')`
- `deepDive.onOrganizeRequested(file)` -> `organize.organizeNote(file)`
- `*.onViewRefreshNeeded()` -> `main.refreshUnifiedView()`

Callbacks are only wired when the relevant modules and settings are enabled.

**Alternatives considered**:
- Event bus / pub-sub pattern (over-engineered for <10 connections)
- Direct module imports (creates circular dependencies)
- Obsidian events on the workspace (global, hard to type-check)

**Rationale**: Simple callback assignment in the orchestrator (`main.ts`) is explicit and easy to trace. Each module declares nullable callback properties; `main.ts` assigns them. No event system overhead, no subscription management, no circular dependencies.

**Impact**: Enrichment runs automatically after elaboration, transcription, summarization, and deep-dive acceptance. Organize runs after deep-dive acceptance when enabled. View refresh is centralized. Adding new cross-module connections requires editing `main.ts`.

---

## 2026-03-13: Removed output folder settings from audio and video

**Context**: Audio and video modules originally had `outputFolder` settings specifying where transcription notes would be saved. These were redundant -- transcriptions are inserted inline into the current note (audio) or saved alongside video metadata (video).

**Decision**: Remove `audio.outputFolder` and `video.outputFolder` settings. Video retains `downloadFolder` (for saving video files to vault) and `embedInNote` (for embedding video file links in notes).

**Alternatives considered**:
- Keep output folders as optional settings (unused code, confusing settings)
- Add output folder support later if needed (YAGNI)

**Rationale**: Both modules insert content inline into existing notes rather than creating new files in an output folder. Keeping unused settings confuses users and adds maintenance burden.

**Impact**: Settings schema is simpler. Video `downloadFolder` and `embedInNote` remain for the video file download feature.

---

## 2026-03-13: AI response sanitization strategy

**Context**: AI providers (OpenAI, Anthropic, Ollama) return text that gets written directly into vault notes. Obsidian renders markdown, which means certain HTML constructs and URI schemes could execute code if injected.

**Decision**: `sanitizeAIResponse()` strips: `<script>` tags with content, HTML event handlers (`onclick`, `onerror`, etc.), dangerous URI schemes (`javascript:`, `data:`, `vbscript:`), and embedding tags (`<iframe>`, `<embed>`, `<object>`). Applied to all AI output before vault writes. The tidy module additionally strips code fences that AI sometimes wraps responses in.

**Alternatives considered**:
- Full HTML sanitizer library (adds runtime dependency, over-engineered for markdown context)
- No sanitization, trust AI providers (risky -- prompt injection is a real threat)
- Escape all HTML (breaks legitimate markdown rendering)

**Rationale**: Targeted stripping removes known dangerous patterns while preserving legitimate markdown and inline HTML that Obsidian renders safely. Defense-in-depth: even if AI output contains injected content, sanitization prevents execution. The pattern is applied consistently via a single shared function.

**Impact**: All AI-generated content is safe to render in Obsidian. Legitimate markdown formatting is preserved.

---

## 2026-03-13: Enrichment uses marker comments for idempotent updates

**Context**: Enrichment adds "Related Notes" and "References" sections to notes. If enrichment runs again on the same note (e.g., after re-elaboration), it needs to update these sections rather than duplicating them.

**Decision**: Wrap enrichment-added sections with HTML comment markers: `%% synapse-enrichment-start %%` and `%% synapse-enrichment-end %%`. On subsequent enrichments, content between markers is replaced. Undo removes everything between markers.

**Alternatives considered**:
- Heading-based detection only (fragile -- user might have a heading with the same name)
- Frontmatter flags (doesn't help with body content sections)
- Append-only without updates (causes duplication)

**Rationale**: Obsidian comment syntax (`%% ... %%`) is invisible in reading view but preserved in source. Markers provide reliable boundaries for idempotent section updates without depending on heading text matching.

**Impact**: Enrichment can safely re-run on the same note. Users don't see the markers in reading view. Undo cleanly removes only enrichment-added content.

---

## 2026-03-13: Frontmatter key validation with allowlist pattern and forbidden keys

**Context**: Enrichment suggests frontmatter attributes via AI. Without validation, AI could suggest keys that cause prototype pollution (`__proto__`, `constructor`) or overwrite Obsidian-reserved keys.

**Decision**: Validate frontmatter keys against pattern `^[a-z][a-z0-9_-]{0,49}$` and block a forbidden keys list (`__proto__`, `constructor`, `prototype`, etc.). Never overwrite existing frontmatter keys -- only add new ones.

**Alternatives considered**:
- No validation (prototype pollution risk)
- Strict allowlist of specific keys (too restrictive, can't adapt to vault conventions)
- Overwrite existing keys if AI suggests better values (data loss risk)

**Rationale**: The regex pattern is permissive enough for any reasonable frontmatter key while blocking injection vectors. The forbidden keys list catches the most dangerous prototype pollution keys. Never overwriting existing keys preserves user data.

**Impact**: AI-suggested frontmatter is safe to apply. Users keep their existing frontmatter values intact.

---

## 2026-03-12: TDD infrastructure with Vitest

**Context**: The project had no test framework despite having testable pure functions (URL detection, input validation) and injectable dependencies (AIClient, Transcriber). The codebase was growing and needed automated regression coverage.

**Decision**: Adopt Vitest 4.x as the test framework with the following infrastructure:
- `vitest.config.ts` at project root with globals enabled, node environment, and `src/**/*.test.ts` include pattern
- Centralized Obsidian mock at `src/__mocks__/obsidian.ts` with real class implementations for `TFile` and `TFolder` (so `instanceof` checks work in tests) and stubs for UI classes (`Modal`, `Plugin`, `Setting`, etc.)
- Setup file at `src/__test-utils__/setup.ts` that calls `vi.mock('obsidian')` globally
- Mock factories at `src/__test-utils__/mock-factories.ts` providing `mockFile()`, `createMockApp()`, `createMockPlugin()`, and `makeSettings()` helpers
- Test files co-located with source as `<name>.test.ts`
- Three npm scripts: `test` (single run), `test:watch`, `test:coverage`

**Alternatives considered**:
- Jest (heavier, slower startup, more configuration required for ESM/TypeScript)
- No tests, rely on manual QA (unsustainable as features grow)
- End-to-end tests with real Obsidian (fragile, slow, hard to automate)

**Rationale**: Vitest is fast, has native TypeScript and ESM support, and integrates well with the esbuild-based build pipeline. The centralized Obsidian mock means every test file automatically gets stubs for all Obsidian APIs without per-file setup. Real `TFile`/`TFolder` class implementations (instead of plain objects) ensure `instanceof` checks in production code work correctly in tests.

**Impact**: Tests can be run with `npm test`. The TDD skill (`/tdd`) guides the Red-Green-Refactor workflow for new features.

---

## 2026-03-12: Security hardening -- defense-in-depth approach

**Context**: A security audit reviewed the plugin for input validation gaps, output sanitization, credential handling, and subprocess security.

**Decision**: Implement a comprehensive security layer:
- `shared/validation.ts` with `sanitizeUrl()`, `sanitizePath()`, `ensureWithinVault()`, `sanitizeAIResponse()`
- `execFile` over `exec` for all subprocess calls (no shell invocation)
- `safeRequest()` wrapper for `requestUrl` with error body extraction and key redaction
- Password masking on all API key input fields
- Ollama endpoint protocol validation (HTTPS required, HTTP only for localhost)
- API key redaction in error messages
- 5-minute timeouts and 10MB buffer limits on all external calls
- Frontmatter key validation against allowlist + forbidden keys

**Alternatives considered**:
- Minimal hardening (validate only user-visible inputs)
- Third-party security libraries (adds runtime dependencies, violates zero-deps policy)
- No output sanitization (assumes AI providers return safe content)

**Rationale**: Defense-in-depth: multiple independent layers ensure a bypass in one layer does not compromise the system. Centralized in `shared/validation.ts` for easy auditing.

**Impact**: All external interactions are validated and sanitized. No user-facing behavior changes except masked API key fields and more descriptive error messages.

---

## 2026-03-12: VideoModule delegates transcription to AudioModule

**Context**: Video transcription requires downloading a video, extracting audio, and then transcribing it -- the same pipeline AudioModule already provides.

**Decision**: VideoModule accepts AudioModule as a constructor argument and calls `AudioModule.transcribe()` for the transcription step.

**Alternatives considered**:
- Duplicate transcription logic in VideoModule
- Create a shared transcription service extracted from both modules

**Rationale**: Keeps transcription logic in one place. The dependency is one-directional (Video -> Audio). Audio must be initialized before Video in `main.ts`.

**Impact**: Audio and Video modules are not fully independent. Audio must always be loaded if Video is enabled.

---

## 2026-03-12: Non-destructive proposal storage in `.synapse/`

**Context**: AI-generated elaborations and enrichments should never modify a user's notes without explicit consent. Proposals need to survive plugin reloads and Obsidian restarts.

**Decision**: Store proposals as JSON files in `.synapse/` with subdirectories per module:
- `.synapse/proposals/` -- elaboration proposals
- `.synapse/enrichments/` -- enrichment proposals
- `.synapse/tidy-snapshots/` -- tidy undo snapshots
- `.synapse/organize/proposals/` and `.synapse/organize/snapshots/` -- organize data
- `.synapse/deep-dive/` -- deep-dive proposals and `runs/` subdirectory

Each proposal is a separate file with metadata and proposed content.

**Alternatives considered**:
- In-memory only (lost on reload)
- Single database file (merge conflicts, corruption risk)
- Frontmatter annotations on original notes (modifies user files)

**Rationale**: JSON files are human-inspectable, diffable, and survive reloads. Individual files avoid corruption cascading across proposals. The `.synapse/` folder is excluded from all module scans by default.

**Impact**: Vault contains a `.synapse/` folder with module-specific subdirectories. Users can inspect, back up, or delete proposal/snapshot files manually.

---

## 2026-03-12: Modular architecture with FeatureModule contract

**Context**: The plugin has multiple distinct features that share infrastructure but are otherwise independent.

**Decision**: Each feature is a self-contained module following a common contract: `constructor(plugin, getSettings, notifications)`, `onload()`, `onunload()`. Modules are conditionally loaded based on settings. A shared utilities layer (`src/shared/`) provides cross-cutting concerns.

**Alternatives considered**:
- Monolithic single-file plugin
- Separate plugins per feature
- Event-bus architecture with loose coupling

**Rationale**: The module pattern balances isolation with simplicity. Features can be independently enabled/disabled. The `getSettings()` closure ensures modules always read fresh settings without event wiring.

**Impact**: Adding a new feature means creating a new module directory and wiring it in `main.ts`. Eight modules currently follow this pattern: elaboration, audio, video, enrichment, summarize, tidy, organize, deep-dive.

---

## 2026-03-12: Zero runtime npm dependencies

**Context**: Obsidian community plugins are reviewed for security and bundle size. Runtime dependencies increase both risk and review burden.

**Decision**: Zero runtime npm dependencies. All external API calls use Obsidian's `requestUrl` or native `fetch`. External tools (yt-dlp, ffmpeg) are invoked as subprocesses.

**Alternatives considered**:
- Use SDK packages for OpenAI, Anthropic, Deepgram
- Bundle a minimal HTTP client library

**Rationale**: Keeps the bundle small and avoids supply chain risk. API calls are simple enough to implement directly.

**Impact**: API integration code is hand-rolled but the plugin has no transitive dependency risk.

---

## 2026-03-12: Provider-specific model dropdowns

**Context**: The original model setting was a free-text input where users typed model identifiers. Typos caused silent API failures.

**Decision**: Replace free-text with dropdowns populated from `MODEL_OPTIONS`, keyed by provider. Anthropic uses simplified names mapped to full API IDs by `resolveModelId()`.

**Alternatives considered**:
- Free-text with validation (still requires users to know model IDs)
- Fetching available models from API at runtime (requires valid API key first)

**Rationale**: Eliminates typo risk and shows only relevant models per provider.

**Impact**: Users pick from curated lists. Adding a model requires updating `MODEL_OPTIONS` in `settings.ts`.

---

## 2026-03-12: Mobile support with graceful degradation

**Context**: The plugin uses `child_process` for yt-dlp/ffmpeg execution -- Node.js APIs unavailable on mobile. Originally marked `isDesktopOnly: true`.

**Decision**: Set `isDesktopOnly: false` in `manifest.json` and gate desktop-only features behind `Platform.isDesktop`:
- VideoModule is only initialized on desktop
- Video-related ribbon icon (mic) hidden on mobile
- `transcribeUrl` callback throws on mobile with a clear error message
- All non-video features (elaboration, enrichment, summarize, tidy, organize, deep-dive, title, audio) work on both platforms

**Alternatives considered**:
- Keep desktop-only (excludes mobile users from all features)
- API-based video processing service for mobile (adds complexity and external dependency)

**Rationale**: Most plugin features don't need Node.js APIs. Only video download/extraction requires local CLI tools. Mobile users get full access to AI-powered text features.

**Impact**: Plugin is available on mobile. Video features are clearly gated. Settings tab hides video-only options on mobile.

---

## 2026-03-12: Whisper API as default transcription provider with key fallback

**Context**: Audio transcription needs a reliable backend. Users may use Anthropic or Ollama as their AI provider, meaning their shared API key isn't an OpenAI key.

**Decision**: Default to OpenAI Whisper API. Add dedicated `audio.whisperApiKey` with fallback: `whisperApiKey || ai.apiKey`. The settings UI conditionally shows the Whisper key field only when needed.

**Alternatives considered**:
- Always require a separate Whisper key (redundant for OpenAI users)
- Require OpenAI as AI provider to use Whisper (unnecessarily restrictive)

**Rationale**: Zero extra configuration for OpenAI users; clear prompt for others. Conditional UI keeps settings clean.

**Impact**: Anthropic/Ollama users who want Whisper see an additional key field. OpenAI users see no change.

---

## 2026-03-12: yt-dlp for URL-based media fetching with PATH resolution

**Context**: Video transcription needs to download from YouTube/TikTok. Obsidian runs in Electron with a minimal PATH.

**Decision**: Use yt-dlp (external CLI) via `execFile`. A `shellEnv()` function prepends `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin` to PATH for subprocess calls. Use `os.tmpdir()` for temp files instead of vault-relative paths.

**Alternatives considered**:
- Require absolute paths in settings (poor UX)
- Use `shell: true` for PATH inheritance (reintroduces injection risk)

**Rationale**: Covers most installations automatically while preserving `execFile` security.

**Impact**: yt-dlp/ffmpeg found automatically on most systems. Users can verify via the dependency check command.
