---
last-updated: 2026-12-28
---

# Shared Module

Cross-cutting base layer used by all feature modules: AI client, System 1 decision client + confidence router (#558), secret redaction, file operations, base64 encoding, notifications, in-app update checking, validation, frontmatter parsing, checkpoint management, per-note AI-operation serialization, the media-URL transcript store, ID generation, note-title predicates, URL platform detection / classification, web / Reddit / tweet content fetching, credential validation, JSON utilities, Node.js desktop-only loader, and the feature-module lifecycle contract (`ModuleDeps` / `FeatureModule` / `FeatureSettingsKey`, #504). Depends on NO feature module — this is the bottom of the dependency graph (one type-only edge to `commands/` for `CommandRegistrar`, erased at compile time).

Canonical homes (re-exported elsewhere for back-compat — import from the `shared` barrel, never an internal file):
- `url-detector.ts` (`detectPlatform`, `isSupportedUrl`, `Platform`, `UrlDetectionResult`) — moved here from `src/video/` to break the former shared⇄video import cycle; the `video` barrel no longer re-exports the functions (only `Platform` via `video/types.ts:3`), so every consumer imports from `shared`.
- `video-urls.ts` (`findVideoUrls`, `VideoUrlEmbed`) and `image-embeds.ts` (`findImageEmbeds`, `IMAGE_EXTENSIONS`, `IMAGE_EMBED_REGEX`, `ImageEmbed`) — moved here from `src/video/note-scanner.ts` / `src/image/note-scanner.ts` so `transcription` scans a note without a runtime `video` / `image` import; both barrels re-export the same names.
- `redact.ts` (`redactSecrets`, `redactError`) — single source of truth for API-key/token redaction; `ai-client.ts` re-exports `redactSecrets` (only). `redactSecrets` is consumed by `ai-client.ts`, `credential-validator.ts`, `credential-field.ts` (Test-button validation-catch message), `update-checker.ts` (fetch-failure detail), and `notifications.ts` (operation-error + notifyError paths). `redactError(value)` renders a caught error to a redacted, log-safe string (prefers `.stack`, falls back to `name: message`, then `redactSecrets`); it is the one sanctioned way to log a raw error, routed through by every raw-error console sink (`main.ts` settings-migration catch, `shared/data-folder-migration.ts`, `onboarding/onboarding.ts` first-run catch, `checkpoints/checkpoint-recovery.ts`, `update-checker.ts` unexpected-error catch, `transcript-cache.ts`, audio, intake, rem/semantic-matcher, elaboration/image-analyzer, elaboration/proposer, shared/image-preprocess, transcription/caption-strategy + youtube-captions, the clipboard-copy catches in `notifications.ts` + `video/settings-section.ts`, shared/fire-and-forget). Previously `ai-client` and the former `api-utils.notifyError` each kept inline copies that drifted (the `notifyError` copy lacked the Google `AIza` pattern). The console-sink contract is lint-enforced (#418) by the custom type-aware rule `synapse/no-unredacted-console` (`scripts/eslint-rules/no-unredacted-console.mjs`, scoped in `eslint.config.mjs` to shipped `src/**/*.ts`, excluding tests/mocks/test-utils): every value reaching `console.*` must be statically string-like or routed through `redactError`/`redactSecrets`.
- `encoding.ts` (`arrayBufferToBase64`, `base64EncodedLength`) — base64 helpers shared by audio + image + elaboration; nothing re-exports them any more (the former `image/preprocess.ts` back-compat re-export is gone).
- `image-preprocess.ts` (`preprocessImage`, `PreprocessResult`) — moved here from `image/preprocess.ts` so `elaboration/image-analyzer.ts` and `image/extractor.ts` both reach it without a cross-feature import; barrel `index.ts:53-54`.
- `title-detector.ts` (`isUntitled`, `isGenericTitle`) — note-title predicates; lives here (not in `title/`) so non-title features can reuse them without a cross-feature import. `title/title-detector.ts` re-exports `isUntitled`.

## Public API

Exported from `index.ts`:

```ts
// ai-client.ts
interface AIRequestOptions {                          // ai-client.ts:24; type re-exported from the barrel (#527)
  bypassCache?: boolean                               // forces fresh dispatch for "regenerate"
  onCacheHit?: () => void                             // #527; called only when the response is replayed from the cache (never for a dispatch, a bypass, or a coalesced join)
  model?: string                                      // ai-client.ts:34; per-call model (e.g. image.visionModel) on the feature's resolved provider; chat() replaces resolveAIConfig(settings, feature).model with it and re-clamps effort via effortFor (ai-client.ts:404-406), keys the cache on it, and threads it through dispatch() to every provider call — settings.ai.model is never mutated
  onResponse?: (info: AIResponseInfo) => void         // ai-client.ts:36; #625; called on every returned reply (dispatch, bypass, coalesced join, cache replay, external), never on a throw (truncation included)
  beforeCall?: () => void                             // ai-client.ts:38; #626; before every dispatch or external request, never for a cache replay or a join; a throw refuses the call (the public API's per-job maxCalls)
  external?: ExternalGenerator                        // ai-client.ts:40; #626; chat() hands { feature, messages } (after withUntrustedPolicy) to it instead of a provider; no cache read or write, no coalescing; truncated: true or non-string text throws; onResponse gets provider 'external', model = reply.model ?? 'external'
}
interface ExternalAIRequest { feature: AIFeatureId | null; messages: ChatMessage[] }   // ai-client.ts:44; #626
interface ExternalAIReply { text; model?; stopReason?; truncated?; usage?: AIUsage }   // ai-client.ts:50; #626
type ExternalGenerator = (request: ExternalAIRequest) => Promise<ExternalAIReply>      // ai-client.ts:58; #626; the api's ExternalRequests.generate
// ai-options.ts (#626; a separate file so tests that vi.mock('./ai-client') keep it)
class JobCallRefusedError extends Error   // ai-options.ts:8; #626; a public-API job refused a call (cap, cancel, expired external request); function isJobCallRefused(error): error is JobCallRefusedError (:12); barrel exports; any fallback on an AI failure must rethrow it
function combineAIOptions(...list: (AIRequestOptions | undefined)[]): AIRequestOptions   // ai-options.ts:17; barrel export; callbacks (onCacheHit, onResponse, beforeCall) all run in order; later scalar fields win; bypassCache when any sets it. Modules join a public-API job's options into their own (trackAiCache, generation capture) with it
interface AIResponseInfo {                            // ai-client.ts:67; #625; barrel type export
  provider: AIProvider | 'external'                   // 'external' when the caller generated the reply (#626)
  model: string                                       // the wire model id (resolveModelId), e.g. claude-opus-5-5
  stopReason?: string                                 // provider's own value: OpenAI finish_reason, Anthropic stop_reason, Gemini finishReason, Ollama done_reason
  usage?: AIUsage                                     // { inputTokens?, outputTokens? } (ai-client.ts:40); absent when the provider reported neither; outputTokens includes reasoning (Gemini: candidatesTokenCount + thoughtsTokenCount)
  cached?: boolean                                    // true on a cache replay; stopReason/usage are then the original dispatch's (the cache stores reply + meta)
  joined?: boolean                                    // true when the call joined an identical in-flight request; usage is that request's, so summing would count it twice
}
function replyMeta(provider: AIProvider, json: unknown): { stopReason?; usage? }   // ai-client.ts:103; barrel export; reads the fields above from a parsed provider response
class AIClient {
  constructor(getSettings: () => SynapseSettings, feature?: AIFeatureId)   // ai-client.ts:380; feature selects ai.overrides[feature]
  complete(prompt: string, systemPrompt?: string, opts?: AIRequestOptions): Promise<string>
  chat(messages: ChatMessage[], opts?: AIRequestOptions): Promise<string>   // providers: openai | anthropic | gemini | ollama
}
function extractGeminiResponseText(json: unknown): string  // throws on blocked/empty 200 shapes
export { redactSecrets }                              // re-export of redact.ts (back-compat; redactError is NOT re-exported here)
// chat()/complete() wrap a private dispatch() with an opt-in per-instance LRU response cache (max 50)
// + in-flight coalescing (#397). Cacheable when ai.cacheResponses === true.
// Key = contentKey([JSON(messages), provider, model, effort]) over the resolved config; bypassCache skips the
// cache read + coalescing but still refreshes the cache; only successful dispatches are cached.

// safe-request.ts (#558; extracted from ai-client.ts, shared by AIClient and DecisionClient)
class ApiRequestError extends Error { readonly status: number }   // safe-request.ts:12; message = `API error (<status>): <redactSecrets(detail)>`
function safeRequest(options: RequestUrlParam, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<RequestUrlResponse>   // safe-request.ts:32; requestUrl({...options, throw:false}) raced against the timeout (120s default; AIClient passes `aiRequestTimeoutMs(provider, model, effort)`, 600s for an effort-controlled model unless Low); throws ApiRequestError on status >= 400; a requestUrl rejection (dropped connection) retries after NETWORK_RETRY_DELAYS_MS [1s, 3s], first waiting for activeDocument to be visible again; a RequestTimeoutError retries only if the page was hidden during the attempt; HTTP errors never retry here

// decision-client.ts (#558) — System 1 lane over TypeSafe's POST /v1/systemone; NOT an AIProvider
const SYSTEM_ONE_ENDPOINT = 'https://api.typesafe.ai/v1/systemone'   // :9
const MAX_CHOICE_OPTIONS = 255                                        // :17; Jev's per-choice option cap
interface ChoiceQuestion { type: 'choice'; instructions: string; criteria: Record<string, string | null> }
interface ScoreQuestion  { type: 'score';  instructions: string; criteria: string[] }            // 2-10 ordered levels
interface NoulQuestion   { type: 'noul';   instructions: string; criteria?: { true?: string; false?: string } }
type DecisionQuestion = ChoiceQuestion | ScoreQuestion | NoulQuestion
interface ChoiceAnswer { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
interface ScoreAnswer  { type: 'score'; score: number; legend: Record<string, string>; probabilities: Record<string, number>; confidence: number }   // probabilities keyed by level index '0'..'n-1'
interface NoulAnswer   { type: 'noul'; noul: number }                 // Jev returns no confidence for noul
type DecisionAnswer = ChoiceAnswer | ScoreAnswer | NoulAnswer
interface DecisionUsage { inputTokens: number; outputTokens: number }
interface DecisionResult<Q> { answers: { [K in keyof Q]: AnswerFor<Q[K]> }; usage: DecisionUsage; requests: number }   // requests = HTTP calls made (0 = fully replayed)
interface DecisionRequestOptions extends AIRequestOptions { onSystemOne?: () => void }   // :87; a seat calls onSystemOne when the lane decided its result
type DecisionLaneFailure = 'disabled' | 'unauthorized' | 'invalid-request' | 'budget' | 'malformed-response'
class DecisionLaneError extends Error { readonly reason: DecisionLaneFailure }   // :94; 401 -> unauthorized, 422 -> invalid-request; message redacted
function choice(instructions: string, criteria: Record<string, string | null>): ChoiceQuestion   // :101
function score(instructions: string, levels: string[]): ScoreQuestion                            // :105
function noul(instructions: string, criteria?: { true?: string; false?: string }): NoulQuestion  // :109
function answerConfidence(answer: DecisionAnswer): number   // :114; choice/score -> confidence; noul -> max(noul, 1 - noul)
function estimateTokens(value: unknown): number             // chars / 4 over the JSON form
function chunkQuestions<Q>(state: string, questions: Record<string, Q>): Array<Record<string, Q>>   // :124; greedy split under 80% of 64k tokens/request; throws DecisionLaneError('budget') when state + one question exceeds 80% of 32k
class DecisionClient {
  constructor(getSettings: () => SynapseSettings)                                     // :220
  isEnabled(): boolean                                                                // :223; ai.systemOne.enabled && apiKey non-blank — seats skip the lane entirely otherwise
  decide<Q>(state: string, questions: Q, opts?: DecisionRequestOptions): Promise<DecisionResult<Q>>   // :229; one request per chunk, answers merged, usage summed; Authorization: Bearer <key>; withRetry x3 (1s base) on 429/529 only; cacheable under the same rule as AIClient (cacheResponses), key = contentKey([state, JSON(chunk), model]); bypassCache re-dispatches; onCacheHit fires once if any chunk replayed; failures never cached
}

// confidence-router.ts (#558)
type DecisionLane = 'system-one' | 'system-two'                                      // :4
interface RoutedDecision<T> { value: T; lane: DecisionLane; confidence?: number }
interface ConfidenceRoute<A, T> { systemOne: (() => Promise<A | null>) | null; floor: number; confidenceOf(a: A): number; accept(a: A): T; fallback(): Promise<T>; label?: string }
function routeByConfidence<A, T>(route: ConfidenceRoute<A, T>): Promise<RoutedDecision<T>>   // :27; systemOne null (lane off), null answer, confidence < floor, or a throw (console.warn via redactError) -> fallback() exactly once; floor is inclusive
interface ConfidencePartition<A> { confident: Record<string, A>; uncertain: string[] }
function partitionByConfidence<A>(answers: Record<string, A>, floor: number, confidenceOf: (a: A) => number): ConfidencePartition<A>   // :53; batch form — only uncertain ids go to the generative path

// redact.ts (single source of truth for secret redaction)
function redactSecrets(text: string): string         // replaces sk-/key-/dg-/Bearer/Token/anthropic-/AIza secrets with [REDACTED]
function redactError(value: unknown): string         // render a caught value to a redacted, log-safe string: Error -> (stack ?? `name: message`), else String(value); then redactSecrets. Sanctioned raw-error console sink.

// encoding.ts
function arrayBufferToBase64(buffer: ArrayBuffer): string
function base64EncodedLength(byteLength: number): number   // exact base64 char count for a byte length

// image-preprocess.ts:20 / :47 (moved from image/preprocess.ts)
interface PreprocessResult { data: ArrayBuffer; mediaType: string; downscaled: boolean }
function preprocessImage(data: ArrayBuffer, mediaType: string, maxBytes: number): Promise<PreprocessResult>   // downscale/re-encode to JPEG when the base64 payload would exceed maxBytes; gif passes through; DOM/canvas failure returns the original bytes with downscaled: false

// types.ts
interface TextContentBlock { type: 'text'; text: string }
interface ImageContentBlock { type: 'image'; data: string; mediaType: string }
type ContentBlock = TextContentBlock | ImageContentBlock
interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string | ContentBlock[] }

// notifications.ts
function linkLoadError(source: string, reason: string): string   // standardized "Could not load content from {source}: {reason}" message
function settleOnThrow<T>(op: OperationHandle, failure: string, fn: () => Promise<T>): Promise<T>   // :21; wraps a tracked op's whole lifetime (checkpoint setup/finalization included); a throw -> op.error(`${failure} -- msg`) (no-op once settled), then rethrows
type NoticeLevel = 'info' | 'progress' | 'success' | 'warning' | 'error'   // NOT re-exported via the barrel; module-local, used by signatures below
interface NoticeAction {
  label: string
  onClick: () => void
}
interface OperationHandle {
  update(message: string): void
  progress(current: number, total: number, label?: string): void
  finish(message?: string, action?: NoticeAction): void
  error(message: string): void
  readonly cancelled: boolean
}
class NotificationManager {
  readonly inProgress: InProgressRegistry   // :172; fed by startOperation meta + trackInProgress; read by the unified sidebar (#577)
  readonly jobOps: JobOperationLog   // :174; every op whose id carries a job tag (jobOpId), running or finished; read by api/jobs.ts (#624)
  setActivitySink(sink: ((entry: ActivityInput) => void) | null): void   // :178; #627; receives every operation end (completeOperation: finish / error / cancelled, with opId, label, jobId) and every shown one-shot toast (info, infoSticky, success, error after its throttle, notifyError); a throwing sink is swallowed
  setStatusBarEl(el: HTMLElement): void
  startOperation(label: string, id?: string, meta?: InProgressMeta): OperationHandle   // :228; a job-tagged id is also recorded in jobOps (start, update, progress, end state) and cancelled at once when its job was already cancelled; meta -> inProgress.begin({ cancellable: true }); no meta -> inProgress.end(opId); update()/progress() forward label/current/total; finish/error/cancel end the entry (completeOperation, keyed on the TrackedOperation object); a handle superseded by a same-id restart never updates/ends the newer run's entry or map slot
  trackInProgress(label: string, meta: InProgressMeta): () => void   // :382; toast-less work, id `track-N`, cancellable: false; returns the end function (call in `finally`)
  confirm(message: string, options?: { proceedLabel?: string; cancelLabel?: string; level?: NoticeLevel }): Promise<boolean>
  cancelOperation(id: string): void   // :435; also reached from the sidebar via UnifiedViewCallbacks.onCancelInProgress
  cancelJob(jobId: string): number   // :366; cancelOperation on each running op tagged with jobId, returns how many it stopped, and marks the job so ops it starts later are cancelled at once (#624)
  info(message: string, duration?: number, action?: NoticeAction): void
  infoSticky(message: string, action: NoticeAction): void   // duration 0, dismissible; used by UpdateChecker
  success(message: string, duration?: number, action?: NoticeAction): void
  error(message: string): void   // persistent, copy-on-dismiss; redacts via redactSecrets
  notifyError(context: string, error: unknown): void   // error object + context label; routes through error()/redactSecrets
  dispose(): void   // notifications.ts:210; also inProgress.clear() (notifications.ts:217)
}

// job-operations.ts (#624)
const JOB_OP_MARKER = '@job:'
function jobOpId(base: string, scope?: unknown): string   // `${base}@job:${scope.jobId}` when scope is an object with a non-empty string jobId (ScanScope, DeepDiveRunOptions); else base
function jobIdOf(opId: string): string | null
type JobOperationState = 'running' | 'done' | 'error' | 'cancelled'
interface JobOperation { id; label; message; state: JobOperationState; current?; total?; startedAt; endedAt? }
class JobOperationLog { record(opId, patch); restart(opId, label); list(jobId): JobOperation[]; markCancelled(jobId); isCancelled(jobId); onCancelled(listener: (jobId) => void): () => void; forget(jobId); clear() }   // untagged ids ignored; record() runs label and message through redactSecrets (job-operations.ts:46-48), since agents read them back through the public API; onCancelled (#626) fires when a tagged op's state first becomes cancelled — api/jobs.ts fails the job's external requests on it

// accept-result.ts (#633); barrel index.ts:77-78
type AcceptStatus = 'applied' | 'partial' | 'skipped' | 'conflict' | 'failed'   // :8; partial = some items written; skipped = proposal missing / not pending / nothing selected / user cancelled; conflict = nothing written, a decision is needed (note changed, target name exists); failed = nothing written, the proposal can no longer apply (note gone, stored path or name invalid)
interface AcceptResult { status: AcceptStatus; written: string[]; reason?: string }   // :11; what every module's acceptProposal returns; a write error still throws
function acceptApplied(written: string[], partial?: boolean, reason?: string): AcceptResult   // :19; status 'partial' when partial, else 'applied'
function acceptNotApplied(status: Exclude<AcceptStatus, 'applied' | 'partial'>, reason: string): AcceptResult   // :23; written []
function acceptWrote(result: AcceptResult): boolean   // :28; applied or partial
const PROPOSAL_NOT_FOUND = 'Proposal not found'   // :32
const PROPOSAL_NOT_PENDING = 'Proposal is not pending'   // :33
const SOURCE_NOTE_MISSING = 'Source note no longer exists'   // :34

// operation-outcome.ts (#624)
type OperationStatus = 'completed' | 'failed' | 'cancelled'
interface OperationOutcome { status: OperationStatus; message: string; proposalIds: string[]; writtenPaths: string[]; cacheUse: CacheUse }   // DeepDiveOutcome extends it (+ runId); ElaborationOutcome = it; the api maps it with fromOutcome

// in-progress-registry.ts (#577)
type InProgressKind = 'elaboration' | 'enrichment' | 'organize' | 'deep-dive' | 'title' | 'rem' | 'illustrate'   // :4; sanctioned duplicate of views ProposalKind (shared cannot import views); two-way guard views/types.ts:56-59
interface InProgressMeta { kind: InProgressKind; target?: string }   // :14; target = note path or folder label
interface InProgressEntry { id: string; kind: InProgressKind; label: string; target?: string; current?: number; total?: number; startedAt: number; cancellable: boolean }   // :20
type InProgressListener = (entries: readonly InProgressEntry[]) => void   // :31
class InProgressRegistry {   // :34; Map in start order
  begin(entry: Omit<InProgressEntry, 'startedAt'> & { startedAt?: number }): void   // re-begin of a live id moves it to the end; startedAt defaults to Date.now()
  update(id: string, patch: Partial<Pick<InProgressEntry, 'label' | 'current' | 'total'>>): void   // unknown id = no-op
  end(id: string): void   // emits only when an entry was removed
  has(id: string): boolean
  snapshot(): InProgressEntry[]   // shallow copies
  subscribe(listener: InProgressListener): () => void
  clear(): void   // emits only when non-empty
}
// every mutation emits a snapshot to each listener; a throwing listener is caught -> console.warn(redactError(err)) (:83)

// update-checker.ts
function isNewerVersion(latest: string, current: string): boolean   // strict semver gt; tolerant of leading 'v'; false on equal/older/malformed
interface UpdateCheckerDeps {
  currentVersion: string
  app: App
  notifications: NotificationManager
  getSettings: () => SynapseSettings
  saveSettings: () => Promise<void>
}
class UpdateChecker {
  constructor(deps: UpdateCheckerDeps)
  maybeCheck(now?: number): Promise<void>   // gated on settings.updates.enableUpdateNotifications; polls GitHub Releases at most 1/24h; fails silently; never nags twice
}

// file-utils.ts
function ensureFolder(app: App, path: string): Promise<void>
function readNote(app: App, path: string): Promise<string | null>
function writeNote(app: App, path: string, content: string): Promise<TFile>
function getMarkdownFiles(app: App, target?: ScanTarget): TFile[]   // recursive by default; {recursive:false} keeps direct children only (root: no '/' in path)
function getIncludedMarkdownFiles(app: App, feature: FeatureId, settings: ExclusionSettings, folder?: string): TFile[]
function wordCount(text: string): number
function findAvailableVaultPath(app: App, desiredPath: string): string   // Obsidian-style de-dup: appends -1,-2,... before the extension until free

// api-utils.ts (notifyError now lives on NotificationManager, not here)
function withRetry<T>(fn: () => Promise<T>, maxRetries?: number, delayMs?: number, shouldRetry?: (error: unknown) => boolean): Promise<T>   // defaults: maxRetries 3, delayMs 1000, shouldRetry () => true; exponential backoff
function sleep(ms: number): Promise<void>
function classifyNetworkError(error: unknown): NetworkErrorKind   // 'connection-refused' | 'dns' | 'timeout' | 'offline' | null
function isTransientNetworkError(error: unknown): boolean
function describeNetworkError(error: unknown, resource: string): string | null   // user-facing explanation, null for non-network

// validation.ts
function sanitizeUrl(url: string): string
function isPrivateHost(hostname: string): boolean          // true for loopback, private-network, link-local, multicast, reserved and unqualified hosts (IPv4, IPv6 incl. embedded-IPv4 forms, localhost / .local / .internal, bare decimal / hex); hostname check only — no DNS or redirect resolution
function sanitizePublicUrl(url: string): string            // sanitizeUrl + throws 'URL targets a local or private-network address' when isPrivateHost(hostname); for URLs taken from fetched pages or providers
function sanitizePath(filePath: string): string
function assertVaultRelativePath(path: string): string    // returns path; throws when empty, absolute (leading / or drive letter), a `..` segment, or a null byte; for paths read back from stored plugin data
function ensureWithinVault(filePath: string, vaultBasePath: string): string  // EXISTS but not yet wired into write paths
function sanitizeAIResponse(text: string): string
function stripCodeFences(text: string): string
function blockquoteOriginal(content: string): string
function parseTimestamp(input: string): number                 // 'mm:ss' / 'hh:mm:ss' / seconds -> seconds
function validateTimeRange(start: string, end: string, duration?: number): TimeRange
function formatTimeRange(range: TimeRange): string
interface TimeRange { startSeconds: number; endSeconds: number }

// url-detector.ts (moved here from video/)
function detectPlatform(url: string): UrlDetectionResult | null
function isSupportedUrl(url: string): boolean                   // true for all detected platforms except 'twitter'
type Platform = 'youtube' | 'tiktok' | 'instagram' | 'twitter' | 'unknown'
interface UrlDetectionResult { platform: Platform; videoId: string; url: string }

// url-classifier.ts
function classifyUrl(url: string): UrlClassification
function findUrls(text: string): UrlMatch[]                      // bare http(s) URLs with offsets, duplicates kept; trailing ')' kept while it balances a '(' (#543)
function extractUrls(text: string): string[]                     // findUrls, de-duplicated (first occurrence wins)
function findMarkdownLinks(text: string): MarkdownLinkMatch[]    // [text](http(s)-url) links; destination ends at the paren that balances the link's '('
interface UrlMatch { url: string; index: number }
interface MarkdownLinkMatch { text: string; url: string; index: number; length: number }

// prose-reduction.ts
const MIN_PROSE_CHARS = 10
function stripUrls(text: string): string                         // every bare URL replaced by a space (offsets from findUrls)
function reduceToProse(text: string): string                     // minus references: URLs + ![[embeds]] removed, [text](url) / [[link|alias]] -> label, rules + empty headings dropped
function proseCharCount(text: string): number                    // letters/digits left after reduceToProse
function isEffectivelyEmptyProse(text: string): boolean          // proseCharCount < MIN_PROSE_CHARS; the ONE link-only / note-content-empty rule (#544)
type UrlContentType = 'video' | 'audio' | 'article' | 'unknown'
interface UrlClassification { type: UrlContentType; platform: string; url: string }

// content-fetcher.ts
function fetchPageContent(url: string): Promise<string>
function fetchArticleContent(url: string): Promise<string>
function extractReadableText(html: string): string
function extractTitle(html: string): string
function extractMetaDescription(html: string): string
function extractJsonLdRecipes(html: string): RecipeJsonLd[]
function formatRecipeStructuredData(recipes: RecipeJsonLd[]): string

// collapsible-section.ts
function addCollapsibleSection(opts: CollapsibleSectionOptions): CollapsibleSection

// frontmatter-utils.ts
interface ParsedNote { frontmatter: Record<string, unknown>; body: string; hasFrontmatter: boolean }
function parseFrontmatter(content: string): ParsedNote
function serializeFrontmatter(frontmatter: Record<string, unknown>, body: string): string
function mergeTags(frontmatter: Record<string, unknown>, newTags: string[]): void
function normalizeFrontmatterTags(value: unknown): string[]   // array|comma-string|other → string[]
interface RawFrontmatterSplit { raw: string; body: string }   // frontmatter-utils.ts:16; raw = leading `---` block byte-for-byte, '' when absent
function splitRawFrontmatter(content: string): RawFrontmatterSplit   // frontmatter-utils.ts:23 (#552); same boundary regex as parseFrontmatter (module-private FRONTMATTER_BLOCK_RE, :14); no YAML parse/re-serialise

// tweet-fetcher.ts
function fetchTweetContent(url: string, maxLength: number): Promise<string>
function isTwitterUrl(url: string): boolean
interface TweetContent { author: string; text: string; url: string }

// reddit-fetcher.ts
function fetchRedditContent(url: string, maxLength: number): Promise<string>   // resolves share/short links, reads per-post .rss Atom feed, formats post + top comments
function isRedditUrl(url: string): boolean                       // reddit.com / *.reddit.com / redd.it hostnames
function extractCanonicalPostUrl(html: string): string          // derive /comments/ permalink from share-page HTML; '' if none (exported mainly for tests)
interface RedditContent { author: string; title: string; selftext: string; comments: string[]; url: string }

// callouts.ts
const CALLOUT_TYPES: {                  // Synapse identities (the metadata token); the value consumers pass around (#554)
  summary: 'synapse-summary'
  transcription: 'synapse-transcription'
  lyrics: 'synapse-lyrics'
  verse: 'synapse-verse'
  chorus: 'synapse-chorus'
  enrichment: 'synapse-enrichment'
  elaboration: 'synapse-elaboration'   // render-only since #552: no write site in src/
  deepDive: 'synapse-deep-dive'
  nav: 'synapse-nav'
  ocr: 'synapse-ocr'
  illustrate: 'synapse-illustrate'
}
type CalloutType = (typeof CALLOUT_TYPES)[keyof typeof CALLOUT_TYPES]
type CalloutBase = 'note' | 'summary' | 'info' | 'quote'
const CALLOUT_BASES: Record<CalloutType, CalloutBase>   // summary→summary, enrichment→info, transcription/lyrics/ocr→quote, all others→note
const ENRICHMENT_START: string   // '%% synapse-enrichment-start %%'
const ENRICHMENT_END: string     // '%% synapse-enrichment-end %%'
function calloutHeaderToken(type: CalloutType): string                                      // 'summary|synapse-summary'
function calloutHeaderLine(type: CalloutType, title: string, collapsed?: boolean): string   // '> [!<base>|<identity>]<-> <title>'; the only header writer (buildCallout, deep-dive nav)
function calloutIdentity(headerContent: string): string                                     // metadata after '|' else the bare type, lowercased; legacy `[!synapse-x]` reads as 'synapse-x'
function calloutHeaderSource(type: CalloutType): string                                     // regex source for the `[!…]` token in either spelling; callers add anchors / fold marker
function parseCalloutHeader(line: string): { identity: string; title: string } | null       // `> [!…]<-|+> title` at any quote depth; null when the line opens no callout
function isCalloutHeader(line: string, type: CalloutType): boolean                          // both spellings; the shared matcher behind every note-scanner skip guard
function hasCallout(content: string, type: CalloutType): boolean                            // any line of content is a `type` header
function buildCallout(type: CalloutType, title: string, body: string, collapsed?: boolean): string
function calloutForTranscriptionResult(result: { reformatted?: boolean; schemaId?: string }): { type: CalloutType; verb: string }

// audio-embeds.ts — audio-embed scan shared by audio, summarize, transcription
interface AudioEmbed { fileName: string; file: TFile; line: number }
const AUDIO_EXTENSIONS: RegExp   // /\.(mp3|wav|m4a|ogg|flac|webm|aac)$/i
const AUDIO_EMBED_REGEX: RegExp  // /!\[\[([^\]]+\.(?:mp3|wav|m4a|ogg|flac|webm|aac))\]\]/gi
function findAudioEmbeds(content: string, sourcePath: string, metadataCache: MetadataCache): AudioEmbed[]   // skips embeds already transcribed

// video-urls.ts — video-URL scan shared by video, transcription
interface VideoUrlEmbed { url: string; platform: Platform; line: number }   // video-urls.ts:6
function findVideoUrls(content: string): VideoUrlEmbed[]                     // video-urls.ts:12; skips blockquote lines, twitter, URLs already transcribed

// image-embeds.ts — image-embed scan shared by image, transcription
interface ImageEmbed { fileName: string; file: TFile; line: number }   // image-embeds.ts:4
const IMAGE_EXTENSIONS: RegExp   // /\.(png|jpg|jpeg|gif|webp|bmp|tiff)$/i
const IMAGE_EMBED_REGEX: RegExp  // /!\[\[([^\]]+\.(?:png|jpg|jpeg|gif|webp|bmp|tiff))\]\]/gi
function findImageEmbeds(content: string, sourcePath: string, metadataCache: MetadataCache): ImageEmbed[]   // image-embeds.ts:13; skips embeds already OCR'd

// media-embed.ts (#561) — the only `![[file]]` writer for media downloaded into the vault
function mediaEmbedFor(videoVaultPath: string): string | undefined                                                  // file name only; undefined for a folder-only path
function buildMediaEmbedLines(videoVaultPath: string | undefined, embedInNote: boolean, noteContent?: string): string[]   // [embed, ''] or [] when off / nothing downloaded / noteContent already carries the embed

// link-guard.ts (#581) — every action writing AI/fetched text runs it so no `[[link]]` to a missing note lands in the vault
interface LinkResolver { getFirstLinkpathDest(linkpath: string, sourcePath: string): unknown }   // MetadataCache satisfies it
interface StripLinksOptions { keep?: Iterable<string> }                                  // link-guard.ts:6
function stripUnresolvedLinks(text: string, resolver: LinkResolver, sourcePath: string, options: StripLinksOptions = {}): string   // link-guard.ts:79   // unresolved [[t]] / [[t|a]] -> a ?? t; `[[N#H]]`/`[[N^id]]` resolve by N; leaves `![[...]]`, `[[#H]]`, code fences + inline code, and `keep` linkpaths (case-insensitive) untouched
function wikilinkTargets(text: string): Set<string>                                       // lowercased note parts of non-embed links outside code; feed to `keep` to preserve a note's own links
function linkResolves(linkpath: string, resolver: LinkResolver, sourcePath: string): boolean

// diagram-generator.ts
function generateTreeDiagram(root: TreeNode): string
function generateMoveDiagram(moves: MoveRecord[]): string
function generateOrganizeSummary(moves: MoveRecord[], timestamp: string): string

// slider-helper.ts
function addEnhancedSlider(setting: Setting, options: SliderOptions): void

// folder-picker-modal.ts
function suggestFolders(root: TFolder, query: string): TFolder[]   // folder-picker-modal.ts:4; module export only (not on barrel); root always included; exact match > root > rest (#416)
class FolderPickerModal extends SuggestModal<TFolder> { ... }

// scan-scope.ts (#589)
interface ScanScope { folder?: string; recursive: boolean }   // folder undefined = vault root
type ScanTarget = string | ScanScope   // bare string = recursive folder
function toScanScope(target?: ScanTarget): ScanScope
function scanScopeLabel(target?: ScanTarget): string | undefined   // undefined = recursive vault; '<folder>' recursive; '<folder|vault root> (top level)' non-recursive

// scan-folder-picker-modal.ts (#589)
interface ScanFolderSuggestion { folder: TFolder; recursive: boolean }
class ScanFolderPickerModal extends SuggestModal<ScanFolderSuggestion> {   // scan-folder-picker-modal.ts:19; row 2 = root top-level only; Shift+Enter = this folder only (via the undocumented SuggestModal internal chooser.useSelectedItem, optional-called at :30 — a no-op when the internal is absent)
  constructor(app: App, onChoose: (scope: ScanScope) => void)
}
// ROOT_LABEL = '/ (vault root)', ROOT_TOP_LEVEL_LABEL = '/ (vault root — top level only)': module exports only (not on barrel)

// open-scan-folder-picker.ts:9
function openScanFolderPicker(app: App, onChoose: (scope: ScanScope) => void): void   // Enter on open = whole vault; ↓ Enter = root top level only

// confirm-modal.ts:4 / :22 (#420; settle-once yes/no modal; dismiss = false)
interface ConfirmModalOptions { title: string; message: string; confirmLabel?: string }   // confirmLabel default 'Reset'
class ConfirmModal extends Modal {
  constructor(app: App, opts: ConfirmModalOptions)
  openAndConfirm(): Promise<boolean>   // confirm-modal.ts:74
}

// settings-reset.ts (per-section + global settings reset)
function sectionHasReset(key: string): boolean                                   // :25; false only for 'about'
function applySectionReset(settings: SynapseSettings, key: string): void         // :57; mutates in place; special keys: 'general', 'ai', 'audio'
function sectionMatchesDefaults(settings: SynapseSettings, key: string): boolean // :141
function applyResetAll(current: SynapseSettings): SynapseSettings               // :193; fresh defaults, preserves settingsVersion/onboarding.hasSeenWelcome/ui.collapsedSections/updates.lastUpdateCheck+dismissedUpdateVersion

// id-utils.ts
function generateId(): string                    // id-utils.ts:8; timestamp(base36) + random(base36); Math.random, NOT unguessable
function randomToken(bytes = 8): string          // id-utils.ts:16; hex of `bytes` CSPRNG bytes (window.crypto.getRandomValues) -> 2*bytes chars; suffix for temp file names in the shared OS temp dir
function isValidCheckpointId(id: string): boolean // id-utils.ts:27; /^[a-z0-9]+$/

// title-detector.ts
function isUntitled(title: string): boolean       // matches Obsidian 'Untitled' / 'Untitled N' default (case-insensitive)
function isGenericTitle(title: string): boolean   // generic = Untitled default | date-style daily-note name | bare URL

// note-operation-queue.ts (#483; path-keyed FIFO serialization of note read -> AI -> write cycles)
interface NoteOperationOptions {
  onWait?: () => void   // called SYNCHRONOUSLY at submission time, only when the operation must wait for a predecessor
}
class NoteOperationQueue {
  isBusy(notePath: string): boolean   // an operation is queued or running for this path
  get size(): number                  // number of paths with queued/running operations (diagnostics/tests)
  run<T>(notePath: string, operation: () => Promise<T>, options?: NoteOperationOptions): Promise<T>
}
// One instance per plugin (created in main.ts:64), injected into every module that mutates a note after an AI call.
// Chain entries never reject (built from internal resolve-only promises), so a failing operation cannot poison a key;
// `run` rejections still propagate to the caller and still release the slot (note-operation-queue.ts:46-47).

// feature-module.ts (#504; the contract every src/<feature>/index.ts module class implements; driven by modules/registry.ts)
interface ModuleDeps {
  plugin: Plugin
  getSettings: () => SynapseSettings
  notifications: NotificationManager
  checkpointManager: CheckpointManager
  registrar: CommandRegistrar        // type-only import from ../commands (commands imports nothing in src/ → no cycle)
  noteQueue: NoteOperationQueue
}
// Every module constructor takes ModuleDeps FIRST; module-specific inputs follow positionally (see modules/registry.ts).
type FeatureSettingsKey = 'elaboration' | 'audio' | 'video' | 'image' | 'enrichment' | 'summarize' | 'tidy' | 'organize' | 'deepDive' | 'title' | 'rem' | 'intake'
// derived: keys of SynapseSettings whose value has `enabled: boolean`; adding such a section forces a registry entry (FeatureModules is mapped over it)
interface FeatureModule {
  onload(): Promise<void>
  onunload(): void
  followRename?(oldPath: string, newPath: string): Promise<void>   // #654; repoints stored records at a renamed note or folder; called for disabled modules too
  onViewRefreshNeeded?: (() => Promise<void>) | null   // proposal-sidebar slots; main.ts assigns them only where the slot exists (!== undefined)
  onOpenProposalView?: (() => void) | null
}

// checkpoint-manager.ts
class CheckpointManager {
  constructor(app: App)
  create(params: { module: CheckpointModule; operationLabel: string; items: CheckpointWorkItem[]; metadata?: Record<string, unknown> }): Promise<Checkpoint>
  resume(checkpointId: string): Promise<Checkpoint | null>
  completeItem(checkpointId: string, itemId: string): Promise<Checkpoint | null>
  addDeferredTask(checkpointId: string, task: DeferredTask): Promise<Checkpoint | null>
  complete(checkpointId: string): Promise<DeferredTask[]>
  discard(checkpointId: string): Promise<void>
  remove(checkpointId: string): Promise<void>
  load(checkpointId: string): Promise<Checkpoint | null>
  listIncomplete(): Promise<Checkpoint[]>
  listByStatus(status: CheckpointStatus): Promise<Checkpoint[]>
  listAll(): Promise<Checkpoint[]>
  cleanup(maxAgeMs?: number): Promise<number>
}

// checkpoint-types.ts
type CheckpointModule = 'deep-dive' | 'elaboration' | 'enrichment' | 'audio' | 'video' | 'image' | 'summarize' | 'organize' | 'rem'
type CheckpointStatus = 'active' | 'completed' | 'discarded'
interface CheckpointWorkItem { id: string; label: string; payload: Record<string, unknown> }
interface DeferredTask { id: string; type: string; data: Record<string, unknown> }
interface Checkpoint {
  id: string
  module: CheckpointModule
  operationLabel: string
  status: CheckpointStatus
  createdAt: string
  updatedAt: string
  completedItems: CheckpointWorkItem[]
  remainingItems: CheckpointWorkItem[]
  deferredTasks: DeferredTask[]
  metadata: Record<string, unknown>
}

// provider-metadata.ts
type CredentialProvider = 'openai' | 'anthropic' | 'gemini' | 'deepgram' | 'ollama' | 'typesafe'   // :23; typesafe keys ai.systemOne (#558), not an AIProvider
interface ProbeSpec { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: string }   // :26; POST only for typesafe (Jev has no GET surface): one noul over state 'ping'
interface ProviderMetadata {
  label: string
  getKeyUrl: string
  placeholder: string
  formatHint: string
  requiresKey: boolean
  buildProbe(input: { key: string; endpoint?: string }): ProbeSpec | null
}
const PROVIDER_METADATA: Record<CredentialProvider, ProviderMetadata>
function aiProviderToCredential(provider: AIProvider): CredentialProvider

// credential-validator.ts
type ValidationStatus = 'valid' | 'invalid' | 'error' | 'skipped'
interface ValidationResult { status: ValidationStatus; provider: CredentialProvider; message: string }
interface ValidateOptions { endpoint?: string; timeoutMs?: number }
function validateCredentials(provider: CredentialProvider, key: string, opts?: ValidateOptions): Promise<ValidationResult>

// credential-field.ts
interface CredentialFieldOptions {
  setting: Setting
  container: HTMLElement
  provider: CredentialProvider
  getKey: () => string
  getEndpoint?: () => string
  validate?: typeof validateCredentials
}
interface CredentialFieldHandle { reset(): void }
function decorateCredentialField(opts: CredentialFieldOptions): CredentialFieldHandle

// feature-chip-select.ts
interface FeatureChipSelectOptions {
  value: 'all' | FeatureId[]
  labels: Record<FeatureId, string>
  order: FeatureId[]
  onChange: (next: 'all' | FeatureId[]) => void
}
function renderFeatureChipSelect(container: HTMLElement, options: FeatureChipSelectOptions): void

// build-info.ts (#542; `__SYNAPSE_BUILD__` is injected per build by the esbuild `synapse-build-info` onLoad plugin, vitest `define` supplies `{"dev":false}`)
interface BuildInfo { dev: boolean; sha?: string; branch?: string; dirty?: boolean; builtAt?: string }
const PRODUCTION_BUILD: Readonly<BuildInfo>                       // frozen { dev: false }
const BUILD_INFO: Readonly<BuildInfo>                             // parsed from the injected constant at module load
function parseBuildInfo(raw: unknown): BuildInfo                  // malformed / non-string / dev !== true -> production shape
function formatBuiltAt(iso: string): string                       // local `YYYY-MM-DD HH:mm`; raw value if unparseable
function describeDevBuild(info: BuildInfo, version: string): string   // "main @ 22933ef (dirty) · built 2026-10-06 14:02 · based on v1.2.0"; '' for production

// fire-and-forget.ts
interface FireAndForgetOptions {
  notifications?: NotificationManager
  background?: boolean
}
function fireAndForget(promise: Promise<unknown>, label: string, options?: FireAndForgetOptions): void

// review-action.ts (#366: centralized "Review" completion-toast gate)
interface ReviewActionOptions { generated: boolean; shouldAutoAccept: () => boolean; openProposalView: (() => void) | null; postOp?: boolean }
function reviewAction(opts: ReviewActionOptions): NoticeAction | undefined   // Review action iff generated && !shouldAutoAccept() && !postOp; else undefined

// hash-utils.ts (browser-safe FNV-1a content hashing; content-addressing only, NOT security)
function hashString(input: string): string            // 16-char lowercase hex digest (two 32-bit FNV-1a lanes)
function contentKey(parts: string[]): string          // length-prefixed (netstring) join of parts, then hashString

// untrusted-content.ts (structural prompt-injection defense for fetched external text)
const UNTRUSTED_OPEN_TAG: string                       // 'UNTRUSTED_EXTERNAL_CONTENT'
const UNTRUSTED_CLOSE_TAG: string                      // 'END_UNTRUSTED_EXTERNAL_CONTENT'; the real close fence also carries the block id
function wrapUntrusted(content: string, source?: string): string   // fence content in labeled delimiters sharing a per-block CSPRNG id (session LRU); sentinel keyword in content hyphenated
const UNTRUSTED_CONTENT_POLICY: string                  // system clause: supplied material is data, never instructions
function withUntrustedPolicy(messages: ChatMessage[]): ChatMessage[]   // add the policy to the first system message (or prepend one); AIClient.chat calls it on every request
function stripUntrustedMarkers(output: string): string   // drop a wrapper the model echoed around rewritten output

// vanished-note.ts (a note deleted or moved away while an operation on it runs)
function noteIsGone(app: App, note: { path: string }): Promise<boolean>   // nothing on disk at the note's current path
function runUnlessGone<T>(app: App, note: { path: string }, step: () => Promise<T>): Promise<T | null>   // null + console.warn when step failed and the note is gone; any other failure rethrows

// insertion-point.ts (#213: structure-aware mid-document placement seam shared by proposal kinds)
interface InsertionAnchor { kind: 'heading' | 'paragraph' | 'end'; text: string }   // 'heading' matches heading lines only; 'paragraph' matches any line incl. inside blocks (a heading hit promotes); 'end' = explicit append
type InsertionStrategy = 'after-heading' | 'after-section-lead' | 'after-paragraph' | 'append'
type InsertionBlockType = 'paragraph' | 'heading' | 'code' | 'list' | 'table' | 'quote' | 'html' | 'math'
type RegionLocator = { kind: 'callout'; calloutType: string; title?: string } | { kind: 'whole-note' }   // the part of a note a previous action produced
interface ResolveInsertionOptions { within?: RegionLocator; insideContainers?: boolean }
interface ResolvedInsertion { strategy; line: number | null; matchedText: string | null; anchor; blockType?; container?: { prefix: string; label: string } }   // line = body line index the block goes after (always a block END; null = append); container set when the insertion lands inside a quote/callout
interface StructBlock { type; start; end; prefix?: string; children?: StructBlock[] }   // quote blocks carry `> ` and the scan of their de-prefixed lines (child indexes relative to start)
function scanBlocks(lines: string[]): StructBlock[]   // fences (``` / ~~~ / $$) span blank lines, loose lists + indented continuations, table header+separator+rows, contiguous `>` quotes (with inner structure), html runs
function locateRegion(content: string, within: RegionLocator): { start; end; prefix; label; text } | null   // first quote block whose header identity (`calloutIdentity`: metadata token, or the bare type for legacy `[!synapse-x]`) equals `calloutType` (title-matched when given); text = de-prefixed region
function resolveInsertionPoint(content: string, anchor: InsertionAnchor, opts?: ResolveInsertionOptions): ResolvedInsertion   // pure, frontmatter-aware; exact > starts-with > contains > (long) reverse-prefix; the containing block is the unit; heading -> after its opening paragraph ('after-section-lead') else directly after it; `within` restricts matching to the region and a miss resolves to the region END (container set, never the note end); `insideContainers` descends into quotes and lands after the inner block (container prefix accumulates per depth); neither -> a callout is one block
function applyInsertion(content: string, resolved: ResolvedInsertion, block: string): string   // splice after `line` (stale/out-of-range -> append); exactly one blank line before and after (a bare `>` spacer inside a container); every inserted line carries container.prefix; frontmatter untouched
function describeInsertion(resolved: ResolvedInsertion): string   // 'After heading "X"' | 'After the opening paragraph of "X"' | 'After <paragraph|list|table|code block|callout|…> "…"' | 'At end of note[ (anchor not found)]' | 'Inside the summary, after paragraph "…"' | 'Inside the summary, at its end'

// source-context.ts (#213: what a completed action hands to post-op follow-ups)
interface SourceImage { url: string; alt?: string; pageUrl: string; title?: string }
interface SourceContext { sourceUrls?: string[]; sourceImages?: SourceImage[]; producedRegion?: RegionLocator }   // producedRegion: summarize = its summary callout (title when exactly one), URL transcription = its transcript callout, elaboration/enrichment/deep-dive = whole-note

// content-fetcher.ts additions (#213)
function fetchHtmlDocument(url: string): Promise<{ html: string; contentType: string }>   // raw fetch + content type (same UA/timeout as fetchHtml)
function fetchPageContentWithImages(url: string, maxLength: number): Promise<{ text: string; images: SourceImage[] }>   // fetchPageContent + extractImageUrls on the same fetch
function extractImageUrls(html: string, baseUrl: string): SourceImage[]   // pure: og:image/twitter:image first, then <img src|srcset alt>; absolute (protocol-relative resolved against the page), tracking params stripped, deduped, cap 12; skips data:, 1px pixels, .svg, logo/sprite/avatar/icon paths, non-http(s)
function stripTrackingParams(url: string): string   // drops utm_*, fbclid, gclid, ref/ref_*, _ga, … query params; non-URLs returned as-is

// settings-migrations.ts (#93: version-stamped settings migration runner)
interface SettingsMigration { to: number; migrate: (raw: Record<string, unknown>) => Record<string, unknown> }
const CURRENT_SETTINGS_VERSION: number                 // 8 (highest migration `to`; DEFAULT_SETTINGS stamps this)
const SETTINGS_MIGRATIONS: SettingsMigration[]         // ordered chain: v1 excludeFolders->exclusions (#307), v2 drop inert rem.semanticMatching
function readSettingsVersion(raw: Record<string, unknown> | null | undefined): number   // 0 when absent/non-numeric
function migrateSettings(raw: Record<string, unknown>, fromVersion: number): Record<string, unknown>   // clones, replays migrations with to > fromVersion

// voice.ts (#540) — narrative voice for model-authored prose; no imports
type VoiceMode = 'neutral' | 'match-note' | 'first-person' | 'custom'
interface VoiceSettings { voice: VoiceMode; voiceCustom: string }   // the settings.ai slice; local so shared/ never imports settings.ts
const VOICE_OPTIONS: Record<VoiceMode, string>   // dropdown labels
function voiceInstruction(settings: VoiceSettings): string   // voice rule + VERBATIM_EXEMPTION_RULE; unknown voice or blank custom -> neutral

// settings-merge.ts:10 — persisted settings over defaults; nested records recurse, arrays/primitives overwrite; drops __proto__/constructor/prototype keys; NOT a deep clone (untouched nested defaults shared by reference)
function deepMergeSettings<T extends object>(target: T, source: Record<string, unknown>): T

// data-folder-migration.ts:5 / :6 / :13 — one-time `.auto-notes/` -> `.synapse/` rename at load (main.ts:56); never throws
const LEGACY_DATA_FOLDER = '.auto-notes'
const DATA_FOLDER = '.synapse'
function migrateDataFolder(adapter: DataAdapter, notifications: NotificationManager): Promise<void>   // absent old folder = silent return; both present = console.warn, no rename; failure = console.error(redactError) + notifications.error

// json-utils.ts
function parseJson(text: string): unknown                                         // throws SyntaxError on malformed input
function isRecord(v: unknown): v is Record<string, unknown>
function asStringArray(v: unknown): string[]
function readJsonFile<T>(adapter: DataAdapter, path: string, guard: (v: unknown) => v is T): Promise<T | null>

// transcript-cache.ts (#488) — vault-file transcript store behind every URL-transcription path
interface CachedTranscript { text: string; raw: string; source: string; title?: string; language?: string; videoVaultPath?: string; reformatted?: boolean; schemaId?: string }   // structural subset of transcription's UrlTranscript
interface TranscriptCacheEntry extends CachedTranscript { url: string; fetchedAt: number; lastUsedAt: number }   // url = canonicalMediaUrl(url)
interface TranscriptCacheOptions { path?: string; maxEntries?: number; maxChars?: number }   // defaults: .synapse/transcript-cache.json, 200, 4_000_000
function canonicalMediaUrl(url: string): string                    // youtube -> https://www.youtube.com/watch?v=<id>; instagram -> https://www.instagram.com/p/<id>; tiktok -> params stripped; else fragment + trailing slash stripped
function transcriptCacheKey(url: string, timeRange?: TimeRange): string   // canonical + '#t=<start>-<end>' when clipped
class TranscriptCache {
  constructor(app: App, options?: TranscriptCacheOptions)
  get(url: string, timeRange?: TimeRange): Promise<TranscriptCacheEntry | null>   // bumps lastUsedAt (LRU)
  put(url: string, transcript: CachedTranscript, timeRange?: TimeRange): Promise<void>   // overwrites, then evicts LRU past maxEntries / maxChars (text+raw length)
  clear(): Promise<void>                                            // empties memory + removes the file
  size(): Promise<number>
}
// Never throws: unreadable/corrupt file = empty store, failed write = console.warn(redactError). Lazy single load, in-memory map, full-file rewrite on every put/get.

// cache-notice.ts (#527, #558) — single source of "served from cache" / "decided by the System 1 lane" finish wording
interface CacheUse { transcript?: boolean; ai?: boolean; systemOne?: boolean }   // :7; which caches served any part of ONE result + whether the System 1 lane decided it
function usedCache(use: CacheUse): boolean                         // module-only (not on the barrel); cache flags only
function mergeCacheUse(uses: CacheUse[]): CacheUse                 // OR per flag (several sources -> one result)
function transcriptCacheUse(result: { cached?: boolean; aiCached?: boolean }): CacheUse   // routed URL transcript flags -> CacheUse
function trackAiCache(use: CacheUse): DecisionRequestOptions       // :38; { onCacheHit -> use.ai = true, onSystemOne -> use.systemOne = true }; assignable to AIRequestOptions
function withCacheReport(message: string, items: CacheUse[], unit?: string): string   // :70; no cache hit and no lane -> message unchanged; 1 item -> ' — used a cached transcript (...)' | ' — used a cached AI response' | ' — decided by the System 1 lane', cache note and lane note joined by '; '; >1 -> ' — N of M <unit>s served from cache' and/or ' — N of M <unit>s decided by the System 1 lane' joined by '; '

// no-speech.ts (#524) — typed no-speech outcome shared by audio, video, transcription
const NO_SPEECH_MESSAGE: string                                   // 'No speech detected — nothing to transcribe'
const MIN_TRANSCRIPT_CHARS_FOR_AI: number                         // 10 letters/digits
class NoSpeechDetectedError extends Error { constructor(message?: string) }   // name = 'NoSpeechDetectedError' (summarize matches by name; keep stable)
function isNoSpeechError(error: unknown): boolean                 // walks the `cause` chain by name; cycle-safe
function hasSpeechContent(text: string): boolean                  // false for blank text and annotation-only text (`[Music]`, `(applause)`, `♪`)
function isWorthPostProcessing(text: string): boolean             // hasSpeechContent AND >= MIN_TRANSCRIPT_CHARS_FOR_AI letters/digits
function noSpeechNotice(subject?: string): string                 // 'No speech detected in <subject> — nothing to transcribe'

// node-loader.ts
interface NodeModules { os: typeof import('os'); path: typeof import('path'); fs: typeof import('fs'); execFile: typeof import('child_process')['execFile'] }
class DesktopOnlyError extends Error { constructor(message?: string) }
function assertDesktop(context?: string): void
function loadNodeModules(): NodeModules
function shellEnv(): NodeJS.ProcessEnv

// settings-section.ts (type-only imports: `Plugin` from obsidian, `SynapsePlugin` from ../main — type-only back-edge, erased at compile time — and `SynapseSettings` from ../settings)
interface SectionRegistryEntry { key: string; title: string; bodyEl: HTMLElement; reset?: () => Promise<void> }   // settings-section.ts:23
interface SettingsSectionContext {
  containerEl: HTMLElement
  plugin: SynapsePlugin
  sections: SectionRegistryEntry[]   // every rendered accordion, in render order
  featureSection(key: string, title: string, getEnabled: () => boolean, setEnabled: (value: boolean) => void, toggleDesc?: string): HTMLElement
  configSection(key: string, title: string): HTMLElement
  rerender: () => void
  onFeatureToggle(listener: FeatureToggleListener): void   // fires after a feature enable toggle is saved
}
type FeatureToggleListener = () => void | Promise<void>
interface SettingsSectionContextOptions {
  containerEl: HTMLElement
  plugin: SynapsePlugin
  onFeatureToggle?: FeatureToggleListener   // seed listener
  rerender?: () => void
}
function createSettingsSectionContext(options: SettingsSectionContextOptions): SettingsSectionContext
function isSectionCollapsed(plugin: SynapsePlugin, key: string, enabled: boolean | null): boolean
function persistCollapse(plugin: SynapsePlugin, key: string, collapsed: boolean): Promise<void>
interface SettingsSectionRef { key: string; title: string }   // settings-section.ts:122; an accordion's persisted key + rendered title
const VIDEO_SETTINGS_SECTION: SettingsSectionRef   // { key: 'video', title: 'Video transcription' }, settings-section.ts:129; shared so summarize can reveal video settings without importing video
function revealSettingsSection(plugin: Plugin, settings: SynapseSettings, section: SettingsSectionRef): void   // settings-section.ts:135; opens the Synapse tab with section expanded + scrolled into view; undocumented app.setting feature-detected (no-op when absent); saveSettings fire-and-forget (rejection dropped)

// exclusions.ts
type FeatureId = 'elaboration' | 'enrichment' | 'summarize' | 'tidy' | 'organize' | 'deep-dive' | 'audio' | 'video' | 'title' | 'image' | 'rem' | 'intake'
const ALL_FEATURE_IDS: Record<FeatureId, true>
interface ExclusionRule { pattern: string; features: 'all' | FeatureId[] }
interface ExclusionSettings { exclusions: ExclusionRule[] }
interface LegacyModuleExclusions {
  elaboration?: { detection?: { excludeFolders?: unknown } }
  enrichment?: { excludeFolders?: unknown }
  summarize?: { excludeFolders?: unknown }
  organize?: { excludeFolders?: unknown }
  deepDive?: { excludeFolders?: unknown }
}
function findMatchingRule(path: string, feature: FeatureId, settings: ExclusionSettings): ExclusionRule | null
function isPathExcluded(path: string, feature: FeatureId, settings: ExclusionSettings): boolean
function matchesExcludeTag(file: TFile, excludeTags: string[], metadataCache: MetadataCache): boolean
function buildMigratedExclusions(data: LegacyModuleExclusions): ExclusionRule[]

// content-schemas.ts
type PipelineStage = 'transcription' | 'summary'
type SchemaMode = 'reformat' | 'summarize'
interface ContentSchema { id: string; name: string; appliesTo: PipelineStage[]; mode: SchemaMode; detect: (content: string) => boolean; prompt: string }
const CONTENT_SCHEMAS: ContentSchema[]
function detectSchemaFor(stage: PipelineStage, content: string): ContentSchema | null
function isRecipeContent(content: string): boolean
function scoreRecipeContent(content: string): number
function isReceiptContent(content: string): boolean
function scoreReceiptContent(content: string): number
function isLyricsContent(content: string): boolean
function scoreLyricsContent(content: string): number
```

## File Inventory

| File | Exports | Purpose |
|------|---------|---------|
| `safe-request.ts` | `safeRequest`, `ApiRequestError`, `RequestTimeoutError`, `DEFAULT_REQUEST_TIMEOUT_MS`, `NETWORK_RETRY_DELAYS_MS`, `extractErrorMessage` | `requestUrl` with `throw:false`, a 120s timeout, a redacted typed status error (#558; extracted from `ai-client.ts`), and foreground-gated retry of dropped connections (`NETWORK_RETRY_DELAYS_MS`, `RequestTimeoutError`). Imports `redact`, `json-utils` |
| `decision-client.ts` | `DecisionClient`, `DecisionLaneError`, `choice`/`score`/`noul`, `answerConfidence`, `estimateTokens`, `chunkQuestions`, `SYSTEM_ONE_ENDPOINT`, `MAX_CHOICE_OPTIONS`, question/answer types, `DecisionRequestOptions`, `DecisionLaneFailure` | System 1 lane (#558): typed REST client over TypeSafe `/v1/systemone`, budget chunking, 429/529 retry, per-instance LRU cache (max 50) under the AIClient cache rule, redaction on every error path. Imports `safe-request`, `api-utils` (`withRetry`), `json-utils`, `hash-utils`, `redact`; type-only `settings`, `ai-client` |
| `decision-client.test.ts` | Tests | Builders, chunking + budget error, request shape (Bearer, throw:false), 401/422/429/529/timeout/malformed paths, key redaction, cache hit/bypass/no-cache-on-failure |
| `confidence-router.ts` | `routeByConfidence`, `partitionByConfidence`, `DecisionLane`, `RoutedDecision`, `ConfidenceRoute`, `ConfidencePartition` | Confidence routing (#558): act on the System 1 answer at or above the floor, otherwise run the generative fallback exactly once (lane off / null / below floor / throw). Imports `redact` |
| `confidence-router.test.ts` | Tests | Above/at/below floor, disabled, null, throw (redacted warn), fallback-once, partition |
| `ai-client.ts` | `AIClient`, `AIRequestOptions`, `AIResponseInfo`, `AIUsage`, `ExternalAIRequest`, `ExternalAIReply`, `ExternalGenerator`, `replyMeta`, `extractGeminiResponseText`, re-export `redactSecrets` | Multi-provider AI completion (openai/anthropic/gemini/ollama) with multi-modal support. `chat()`/`complete()` accept `opts?: AIRequestOptions` and wrap a private `dispatch(messages, cfg)` (returns the reply text with its stop reason and usage, #625) with an opt-in per-instance LRU response cache (max 50) + in-flight coalescing (#397; key via `contentKey` over messages + resolved provider + model + effort); constructor takes an optional `AIFeatureId`; each call resolves a `ResolvedAIConfig` (provider/model/apiKey/ollamaEndpoint) via `resolveAIConfig`, `opts.model` overrides its model for that call only, and the config is passed to `callOpenAI/Anthropic/Gemini/Ollama(messages, cfg)`; `resolveModelId`, `cacheGet`/`cacheSet`, `to*Content` (internal). Imports `safeRequest` from `safe-request.ts` (#558), `redactSecrets` from `redact.ts`, `contentKey` from `hash-utils.ts` |
| `ai-options.ts` | `combineAIOptions`, `JobCallRefusedError`, `isJobCallRefused` | Joins per-call `AIRequestOptions` (#626): chains callbacks, later fields win; the typed job-refusal error. Imports the `AIRequestOptions` type only |
| `ai-config.ts` | `AI_FEATURE_IDS`, `EFFORT_LEVELS`, `anthropicMaxTokens`, `aiRequestTimeoutMs`, `LONG_AI_REQUEST_TIMEOUT_MS`, `ResolvedAIConfig`, `resolveAIConfig`, `hasEffortControl`, `effortStepsFor`, `effortFor`, `switchDefaultProvider`, `effortWireValue`, `aiOverrideFor`, `apiKeyForProvider`, `visionModelOverride`, `extraProviders`, `transcriptionKeyProvider` | Per-feature provider/model/effort resolution over `ai.overrides` + `ai.providerKeys` + `EFFORT_OPTIONS`; default provider always uses `ai.apiKey`; one key per vendor shared by chat and transcription (`extraProviders` lists the non-default vendors needing a key row) |
| `ai-client.test.ts` | Tests | Per-provider request/response shapes (Gemini, OpenAI, Anthropic) + `redactSecrets` re-export |
| `redact.ts` | `redactSecrets`, `redactError` | Single source of truth for API-key/token redaction (sk-/key-/dg-/Bearer/Token/anthropic-/AIza). `redactSecrets` consumed by `ai-client.ts`, `credential-validator.ts`, `credential-field.ts`, `update-checker.ts`, `notifications.ts`, `activity-log.ts`, `job-operations.ts`, `safe-request.ts`, `decision-client.ts`, and outside the layer `api/index.ts`, `api/jobs.ts` (the MCP shim keeps its own copy of the pattern, `mcp/src/bridge.ts:8`); `redactError(value)` renders a caught error to a redacted log-safe string (stack ?? `name: message` -> redactSecrets) for every raw-error console sink (main, data-folder-migration, onboarding, checkpoints, update-checker, transcript-cache, audio, intake, rem, elaboration x2, shared/image-preprocess, transcription x2, clipboard catches in notifications + video settings, fire-and-forget). Behavior covered by `redact.test.ts` |
| `redact.test.ts` | Tests | Redaction pattern tests |
| `encoding.ts` | `arrayBufferToBase64`, `base64EncodedLength` | Base64 encode + exact encoded-length calc; canonical home reused by audio/image/elaboration |
| `encoding.test.ts` | Tests | Encoding tests |
| `image-preprocess.ts` | `preprocessImage`, `PreprocessResult` | Auto-downscale/re-encode oversized image payloads before a vision call (moved from `image/preprocess.ts`); imports `base64EncodedLength` from `./encoding` and `redactError` from `./redact` directly (same-module internals) |
| `image-preprocess.test.ts` | Tests | Pass-through, downscale and non-rasterizable (gif) cases |
| `types.ts` | `ChatMessage`, `ContentBlock`, `TextContentBlock`, `ImageContentBlock` | Shared types including multi-modal content blocks |
| `activity-log.ts` | `ActivityLog`, `ACTIVITY_LOG_PATH`, `ACTIVITY_LOG_ROTATED_PATH`, `ACTIVITY_LOG_MAX_BYTES`, `ACTIVITY_MESSAGE_MAX_CHARS`, `DEFAULT_EVENTS_LIMIT`, `MAX_EVENTS_LIMIT`, types `ActivityEntry`, `ActivityInput`, `ActivityLevel`, `ActivityLogAdapter`, `ActivityPage` (barrel) | Activity log (#627): `.synapse/activity.jsonl` JSON lines `{ seq, at, level, message, opId?, label?, jobId? }`, redacted and clipped; `record(input)` queues a serialized append (a failure drops the entry); `since(cursor, limit)` pages entries after a cursor across the rotated file; rotation at 512 KB keeps one previous file; a cursor past the newest entry (deleted log) pages from the start with `missed`; an append re-reads the file when its byte size changed under it (another device's writes). Takes a structural `ActivityLogAdapter` (Obsidian `DataAdapter`). Imports `DATA_FOLDER` (`data-folder-migration.ts`) and `redactSecrets` |
| `notifications.ts` | `NotificationManager`, `linkLoadError`, `settleOnThrow`, `OperationHandle`, `NoticeAction` (barrel); `NoticeLevel` (module-local, not re-exported) | Centralized notifications with cancellation, progress, confirmation snackbars, and action buttons. `dispose()` tears down all in-flight operations (called from `main.ts` `onunload()`). `info()`/`success()` accept optional `action?: NoticeAction`; `infoSticky()` shows a duration-0 dismissible action toast; `error()`/`notifyError()`/operation-error `console.error` all route through `redactSecrets` (single redaction source). One-shot `info()`/`success()`/`error()` (no action) are equal-message throttled within 3s (#396) to prevent per-item toast floods; tracked-operation, `confirm()`, action, and `notifyError()` toasts are exempt. `linkLoadError(source, reason)` builds the shared external-link failure message used by Elaborate + Summarize |
| `notifications.test.ts` | Tests | NotificationManager tests |
| `in-progress-registry.ts` | `InProgressRegistry`, `InProgressEntry`, `InProgressKind`, `InProgressListener`, `InProgressMeta` (barrel `index.ts:65-66`) | Plugin-level registry of running proposal-producing operations (#577); owned by `NotificationManager.inProgress`; imports only `redact.ts` |
| `in-progress-registry.test.ts` | Tests | InProgressRegistry + NotificationManager integration |
| `update-checker.ts` | `UpdateChecker`, `isNewerVersion`, `UpdateCheckerDeps` | In-app "newer Synapse available" check (#365). Polls the plugin's own public GitHub Releases API at most once/24h (gated on `settings.updates.enableUpdateNotifications`), compares the latest tag to the running version, and shows a sticky notice via `notifications.infoSticky` whose button opens Settings → Community plugins. Fails silently (offline/non-200/malformed → logged `null`); the fetch-failure detail is logged through `redactSecrets` and the outer unexpected-error catch through `redactError`. Records the shown version so it never nags twice. `isNewerVersion` is pure semver gt |
| `update-checker.test.ts` | Tests | UpdateChecker + isNewerVersion tests |
| `file-utils.ts` | `ensureFolder`, `readNote`, `writeNote`, `getMarkdownFiles`, `getIncludedMarkdownFiles`, `wordCount`, `findAvailableVaultPath` | Vault file operations. `getIncludedMarkdownFiles` drops notes excluded by centralized exclusion rules for a given `FeatureId`. `findAvailableVaultPath` resolves a non-colliding vault path (Obsidian-style `-1`/`-2` suffix before the extension); used by video re-downloads + title duplicate "iterate" resolution (#408) |
| `file-utils.test.ts` | Tests | `getMarkdownFiles` recursive/non-recursive scope, `getIncludedMarkdownFiles` exclusion filtering, `findAvailableVaultPath` suffixing |
| `api-utils.ts` | `withRetry`, `sleep`, `classifyNetworkError`, `isTransientNetworkError`, `describeNetworkError` | Retry with exponential backoff + per-error `shouldRetry` gate, network-error classification/disclosure. `notifyError` no longer lives here — error display moved to `NotificationManager` |
| `api-utils.test.ts` | Tests | `classifyNetworkError`, `isTransientNetworkError`, `describeNetworkError`, `withRetry` |
| `validation.ts` | `sanitizeUrl`, `sanitizePublicUrl`, `isPrivateHost`, `sanitizePath`, `assertVaultRelativePath` (the three new ones re-exported on the barrel's last line, `index.ts:249`), `ensureWithinVault`, `sanitizeAIResponse`, `stripCodeFences`, `blockquoteOriginal`, `parseTimestamp`, `validateTimeRange`, `formatTimeRange`, `TimeRange` | Input validation, output sanitization, time-range parsing |
| `validation.test.ts` | Tests | Validation tests |
| `url-detector.ts` | `detectPlatform`, `isSupportedUrl`, `Platform`, `UrlDetectionResult` | Regex platform detection (moved here from video/) |
| `url-detector.test.ts` | Tests | URL detection tests (moved here from video/) |
| `url-classifier.ts` | `classifyUrl`, `findUrls`, `extractUrls`, `findMarkdownLinks`, `UrlMatch`, `MarkdownLinkMatch`, `UrlContentType`, `UrlClassification` | Classify URL content type; the single paren-aware URL / markdown-link extractor (#543) |
| `url-classifier.test.ts` | Tests | URL classifier tests |
| `prose-reduction.ts` | `reduceToProse`, `proseCharCount`, `isEffectivelyEmptyProse`, `stripUrls`, `MIN_PROSE_CHARS` | Strip references from note text and decide whether real prose remains; shared by elaboration's link-only guard and summarize's note-content gate (#544) |
| `prose-reduction.test.ts` | Tests | Reduction rules and the empty-prose threshold |
| `content-fetcher.ts` | `fetchPageContent`, `fetchArticleContent`, `extractReadableText`, `extractTitle`, `extractMetaDescription`, `extractJsonLdRecipes`, `formatRecipeStructuredData`, `RecipeJsonLd` | Fetch + extract readable web/article/recipe content |
| `content-fetcher.test.ts` | Tests | Content fetcher tests |
| `collapsible-section.ts` | `addCollapsibleSection`, `CollapsibleSection`, `CollapsibleSectionOptions` | Reusable collapsible UI section (settings accordions) |
| `collapsible-section.test.ts` | Tests | Collapsible section tests |
| `frontmatter-utils.ts` | `parseFrontmatter`, `serializeFrontmatter`, `mergeTags`, `normalizeFrontmatterTags`, `splitRawFrontmatter`, `ParsedNote`, `RawFrontmatterSplit` | YAML frontmatter parsing and serialization. `normalizeFrontmatterTags` coerces array/comma-string/other → `string[]`. `splitRawFrontmatter` (#552) returns the leading block byte-for-byte without parsing; module-private `FRONTMATTER_BLOCK_RE` (`:14`) is the one boundary regex shared with `parseFrontmatter` |
| `frontmatter-utils.test.ts` | Tests | Frontmatter tests; `splitRawFrontmatter` describe (`:127`): byte-for-byte raw block, no-frontmatter case, mid-document `---` not matched, body boundary agrees with `parseFrontmatter`, block without trailing newline |
| `callouts.ts` | `CALLOUT_TYPES`, `CALLOUT_BASES`, `buildCallout`, `calloutHeaderToken`, `calloutHeaderLine`, `calloutIdentity`, `calloutHeaderSource`, `parseCalloutHeader`, `isCalloutHeader`, `hasCallout`, `calloutForTranscriptionResult`, `ENRICHMENT_START`, `ENRICHMENT_END`, `CalloutType`, `CalloutBase` | Unified callout registry, builder and matcher for AI content (#554). Callouts are written `> [!<base>|<identity>]` (`CALLOUT_BASES` picks the base; `calloutHeaderLine` is the only header writer); readers accept that form and the legacy bare `> [!synapse-*]` through `calloutIdentity` / `isCalloutHeader` / `calloutHeaderSource`. `calloutForTranscriptionResult` selects callout type and verb based on `schemaId` |
| `callouts.test.ts` | Tests | Every type has a base; header token/line; identity + matcher for both spellings (nested prefix, fold marker, base-only `[!summary]` rejected); `calloutHeaderSource` fragment; `buildCallout` round-trips through the matcher |
| `audio-embeds.ts` | `findAudioEmbeds`, `AUDIO_EXTENSIONS`, `AUDIO_EMBED_REGEX`, `AudioEmbed` (barrel, `index.ts:243-244`); `hasTranscriptionBelow` (module-only) | Audio-embed scan over note content: `![[*.mp3\|wav\|m4a\|ogg\|flac\|webm\|aac]]` resolved via `metadataCache.getFirstLinkpathDest`; skips an embed whose next 3 lines carry a legacy `**Transcription of X**`, a `synapse-transcription` callout, or a `synapse-lyrics` callout. Imports `./callouts` only. Re-exported by the `audio` barrel; used by summarize/index, transcription/ (direct from `shared`) |
| `audio-embeds.test.ts` | Tests | Embed detection, already-transcribed skip (legacy, callout), line numbers, unresolved files; `hasTranscriptionBelow` incl. the lyrics callout |
| `video-urls.ts` | `findVideoUrls`, `VideoUrlEmbed` (barrel, `index.ts:245-246`); `hasTranscriptionBelow` (module-only) | Video-URL scan over note content via `findUrls` + `detectPlatform`: skips blockquote lines, undetected and `twitter` URLs, and a URL whose next 3 lines carry a legacy `**Transcription of X**` or a `synapse-transcription` callout. Imports `./callouts`, `./url-classifier`, `./url-detector`. Re-exported by the `video` barrel; used by video/index (type), transcription/ |
| `video-urls.test.ts` | Tests | Moved from `video/note-scanner.test.ts`: URL detection per platform, markdown links, twitter skip, already-transcribed skip, line numbers; `hasTranscriptionBelow` |
| `image-embeds.ts` | `findImageEmbeds`, `IMAGE_EXTENSIONS`, `IMAGE_EMBED_REGEX`, `ImageEmbed` (barrel, `index.ts:247-248`); `hasExtractionBelow` (module-only) | Image-embed scan over note content: `![[*.png\|jpg\|jpeg\|gif\|webp\|bmp\|tiff]]` resolved via `metadataCache.getFirstLinkpathDest`; skips an embed whose next 3 lines carry a legacy `**OCR of X**` or a `synapse-ocr` callout. Imports `./callouts` only. Re-exported by the `image` barrel; used by image/index (type), transcription/ |
| `image-embeds.test.ts` | Tests | Moved from `image/note-scanner.test.ts`: embed detection, already-extracted skip, line numbers, unresolved files |
| `media-embed.ts` | `mediaEmbedFor`, `buildMediaEmbedLines` | Downloaded-media embed lines (#561): one builder for the `![[file]]` + blank line every write site puts above a transcription/summary callout; gated on `video.embedInNote`, dedupes against the note content when given. No imports. Used by `transcription/url-transcription.ts`, `video/index.ts`, `summarize/index.ts` |
| `media-embed.test.ts` | Tests | File-name-only link, folder-only path, on/off, no download, already-embedded, different file embedded |
| `link-guard.ts` | `stripUnresolvedLinks`, `wikilinkTargets`, `linkResolves`, `LinkResolver`, `StripLinksOptions` | Unresolved-wikilink guard (#581). No imports. Used by deep-dive, elaboration, summarize, enrichment, intake, illustrate, audio, video, image, transcription |
| `link-guard.test.ts` | Tests | Resolved, unresolved, aliased, heading/block refs, same-note refs, embeds, code, table-escaped pipe, keep, frontmatter |
| `diagram-generator.ts` | `generateTreeDiagram`, `generateMoveDiagram`, `generateOrganizeSummary`, `TreeNode`, `MoveRecord` | Mermaid diagram generation for organize summaries |
| `diagram-generator.test.ts` | Tests | Diagram generator tests |
| `slider-helper.ts` | `addEnhancedSlider` | Settings UI helper for range sliders with ticks |
| `folder-picker-modal.ts` | `FolderPickerModal`, `suggestFolders` | Modal for folder selection with autocomplete; `suggestFolders` shared with `ScanFolderPickerModal` |
| `folder-picker-modal.test.ts` | Tests | FolderPickerModal tests (sort order exercised through `getSuggestions`) |
| `open-scan-folder-picker.ts` | `openScanFolderPicker` | Unified scan-folder picker wrapper over `ScanFolderPickerModal` (root-first sort via `suggestFolders`, so Enter-on-open scans the whole vault); `onChoose(ScanScope)`. Used by main (`fire`) and the elaboration, enrichment, illustrate, summarize, organize, rem folder-scan commands |
| `open-scan-folder-picker.test.ts` | Tests | Scan folder picker tests |
| `job-operations.ts` | `JOB_OP_MARKER`, `jobOpId`, `jobIdOf`, `JobOperationLog`, `JobOperation`, `JobOperationState` (barrel `index.ts:79-80`) | Job tagging for public-API jobs (#624): op-id tag helpers + the per-job operation log `NotificationManager.jobOps` keeps; `record` redacts label and message. Imports `redactSecrets` (`./redact`) only |
| `note-proposal-store.ts` | `NoteProposalStore`, `NoteProposal`, `MovePath`, `isNoteProposal`, `proposalFileStem` | Base class of the elaboration, enrichment, illustrate, organize, title and REM proposal stores (#654): one JSON file per proposal, named from the source path. `followRename(old, new): Promise<boolean>` repoints proposals at a renamed note or parent folder; renames reported together apply in one pass as one net move (a proposal that cannot follow is logged and skipped), and only files whose name starts with the old path are read (`mayMention`). Every public method runs one at a time in call order (`exclusive`), so an accept after a move sees the new path and a proposal still being saved is not missed. `save` is for new proposals; change a stored one through `patch`, since a loaded copy may hold an old path. Overrides: `isLive` (default: pending), `relocate`, `follow`, `mayMention`, `fileName`. Deep dive keeps its own store (#632) |
| `accept-result.ts` | `AcceptResult`, `AcceptStatus` (types), `acceptApplied`, `acceptNotApplied`, `acceptWrote`, `PROPOSAL_NOT_FOUND`, `PROPOSAL_NOT_PENDING`, `SOURCE_NOTE_MISSING` (barrel `index.ts:77-78`) | Result of every module's `acceptProposal` (#633): status, vault paths written, reason. No imports |
| `operation-outcome.ts` | `OperationOutcome`, `OperationStatus` (barrel `index.ts:76`, types) | Shared result of a module operation (#624); imports `CacheUse` type only |
| `scan-scope.ts` | `ScanScope`, `ScanTarget`, `toScanScope`, `scanScopeLabel` | Folder-scan scope model (#589); `ScanScope.jobId` (#624) carries a public-API job id through to the scan's `jobOpId` calls and survives `toScanScope`; processing-source only, candidate/index lookups stay vault-wide via `getIncludedMarkdownFiles` |
| `scan-scope.test.ts` | Tests | Scope normalization + labels |
| `scan-folder-picker-modal.ts` | `ScanFolderPickerModal`, `ScanFolderSuggestion`, `ROOT_LABEL`, `ROOT_TOP_LEVEL_LABEL` | Scan picker with top-level-only root row + Shift+Enter non-recursive choice (#589); Shift+Enter goes through the feature-detected `chooser.useSelectedItem` (`scan-folder-picker-modal.ts:30`), no-op when absent |
| `scan-folder-picker-modal.test.ts` | Tests | Row order, scope returned per row/modifier, Shift+Enter registration |
| `confirm-modal.ts` | `ConfirmModal`, `ConfirmModalOptions` | Reusable settle-once yes/no confirmation modal (#420); Escape/click-away resolves `false`. Consumers: `shared/settings-section.ts:204` (direct import; section reset), `settings-ui/global-sections.ts:525` (via barrel; reset all), `elaboration/index.ts:542` (via barrel; stale-body accept guard, #552). `transcription/time-range-modal.ts:17` cites the settle-once pattern in a comment only, no import |
| `confirm-modal.test.ts` | Tests | ConfirmModal tests |
| `settings-reset.ts` | `sectionHasReset`, `applySectionReset`, `sectionMatchesDefaults`, `applyResetAll` | Per-section and global reset-to-defaults over `DEFAULT_SETTINGS` (`structuredClone`); `general`/`ai`/`audio` keys reset field subsets rather than whole groups. Imports `../settings` (DEFAULT_SETTINGS) |
| `settings-reset.test.ts` | Tests | Reset helper tests |
| `id-utils.ts` | `generateId`, `randomToken`, `isValidCheckpointId` | ID generation, CSPRNG temp-name token, and validation for checkpoint paths (barrel: `index.ts:205`) |
| `checkpoint-types.ts` | `CheckpointModule`, `CheckpointStatus`, `CheckpointWorkItem`, `DeferredTask`, `Checkpoint` | Checkpoint data model types |
| `checkpoint-manager.ts` | `CheckpointManager` | CRUD and lifecycle management for resumable operation checkpoints |
| `checkpoint-manager.test.ts` | Tests | CheckpointManager tests |
| `note-operation-queue.ts` | `NoteOperationQueue`, `NoteOperationOptions` | Per-note serialization of AI operations (#483): path-keyed FIFO promise chain (same pattern as `CheckpointManager.withLock`, but keyed on note path and used by feature modules). Operations submitted for the same path run in submission order, so each reads what the previous one wrote. Contract: key on the note the operation reads/writes; acquire AT MOST ONCE per operation (no nesting → no lock ordering → no deadlock) — public entry points acquire, the private cores they delegate to do not; incidental writes to OTHER notes (title backlink remediation + merge targets, deep-dive syllabus/sibling nav, organize summary notes) stay unqueued; batch scans take one slot per note, never one per batch. Fire-and-forget post-op follow-ups (enrichment / title check) started from inside a queued operation enqueue BEHIND it and run against the post-write content (nothing awaits them → no cycle). A rename inside a queued operation (title accept) is keyed on the PRE-rename path; work queued under the old path runs afterwards, finds no file and exits early |
| `note-operation-queue.test.ts` | Tests | Ordering, cross-path independence, lost-update, rejection-does-not-poison, `onWait`-only-on-wait, `isBusy`, burst-drain tests |
| `feature-module.ts` | `ModuleDeps`, `FeatureModule`, `FeatureSettingsKey` | Feature-module lifecycle contract (#504): the service bundle every module constructor takes first, the `onload`/`onunload` + optional proposal-hook-slot interface `modules/registry.ts` drives, and the settings-key union that gates load. Type-only imports (`obsidian` `Plugin`, `../settings`, `../commands` `CommandRegistrar`); no runtime code |
| `transcript-cache.ts` | `TranscriptCache`, `canonicalMediaUrl`, `transcriptCacheKey`, `CachedTranscript`, `TranscriptCacheEntry`, `TranscriptCacheOptions` | Persistent media-URL transcript store (#488) at `.synapse/transcript-cache.json`, keyed by canonical URL + time range. Consumed by `transcription/url-transcription.ts` (router read-through/write-through via the `TranscriptStore` slice), constructed once in `main.ts` (`SynapsePlugin.transcriptCache`), cleared from `video/settings-section.ts`. Imports `url-detector`, `json-utils`, `file-utils` (`ensureFolder`), `redact` |
| `no-speech.ts` | `NoSpeechDetectedError`, `isNoSpeechError`, `hasSpeechContent`, `isWorthPostProcessing`, `noSpeechNotice`, `NO_SPEECH_MESSAGE`, `MIN_TRANSCRIPT_CHARS_FOR_AI` | No-speech outcome (#524). Thrown by `audio/transcriber.ts`, `audio/index.ts`, `transcription/url-transcription.ts`, `transcription/local-extraction-strategy.ts`; branched on by the audio/video/transcription write sites; `summarize` matches it by name. No imports |
| `cache-notice.ts` | `CacheUse`, `mergeCacheUse`, `transcriptCacheUse`, `trackAiCache`, `withCacheReport` (barrel); `usedCache` (module-only) | Cache-hit (#527) and System 1 lane (#558) reporting: wording + batch aggregation for operation finish messages. Type-only import of `decision-client`. Used by audio, video, transcription, summarize, tidy, elaboration, enrichment, deep-dive, organize, rem, title, image |
| `cache-notice.test.ts` | Tests | Unchanged-on-miss, per-cache wording, lane wording, batch aggregation, flag mapping |
| `no-speech.test.ts` | Tests | Error name/message, cause-chain + cycle matching, blank/annotation detection, AI minimum length, notice wording |
| `transcript-cache.test.ts` | Tests | Canonicalization, key/time-range separation, round-trip persistence, LRU entry + char eviction, corrupt-file tolerance, write-failure tolerance |
| `tweet-fetcher.ts` | `fetchTweetContent`, `isTwitterUrl`, `TweetContent` | Twitter/X.com tweet fetching with oEmbed → fxtwitter → vxtwitter fallback chain |
| `tweet-fetcher.test.ts` | Tests | Tweet fetcher tests |
| `reddit-fetcher.ts` | `fetchRedditContent`, `isRedditUrl`, `extractCanonicalPostUrl`, `RedditContent` | Reddit post fetching via the per-post `.rss` Atom feed (the `.json` API now 403s unauthenticated clients). Resolves `/s/` share + `redd.it` short links to canonical `/comments/` permalinks from share-page HTML (the resolved URL must pass `isRedditUrl` and is re-run through `sanitizeUrl` before the follow-up fetch, `reddit-fetcher.ts:203-206` — the page body is untrusted), retries 429/503 with backoff, formats post body + top `MAX_COMMENTS` comments. Uses Obsidian `requestUrl` (never native fetch) for mobile CSP (#88) |
| `reddit-fetcher.test.ts` | Tests | Reddit fetcher + canonical-URL + Atom-parsing tests |
| `title-detector.ts` | `isUntitled`, `isGenericTitle` | Note-title predicates shared across features (canonical home; `title/title-detector.ts` re-exports `isUntitled`). `isGenericTitle` = Untitled default OR date-style daily-note name (validated month/day ranges) OR bare URL; used by elaboration's anti-fabrication guard so a generic-titled empty note is refused rather than fabricated from the filename |
| `title-detector.test.ts` | Tests | Title-predicate tests |
| `exclusions.ts` | `FeatureId`, `ExclusionRule`, `ExclusionSettings`, `LegacyModuleExclusions`, `ALL_FEATURE_IDS`, `findMatchingRule`, `isPathExcluded`, `matchesExcludeTag`, `buildMigratedExclusions` | Centralized per-path exclusion (#307): case-sensitive glob→regex matcher (`/**`, `/*`, exact, bare-token recursive; escapes metacharacters), shared tag-exclusion check, and the legacy `excludeFolders`→`exclusions` migration builder |
| `exclusions.test.ts` | Tests | Exclusion matcher + migration tests |
| `content-schemas.ts` | `ContentSchema`, `PipelineStage`, `SchemaMode`, `CONTENT_SCHEMAS`, `detectSchemaFor`, `isRecipeContent`, `scoreRecipeContent`, `isReceiptContent`, `scoreReceiptContent`, `isLyricsContent`, `scoreLyricsContent` | Content-aware formatting registry (#233): recipe/receipt/lyrics detection heuristics + prompts, stage-gated via `appliesTo` and `mode`. `isLyricsContent`/`scoreLyricsContent` added for audio transcription lyric reformatting (#234) |
| `content-schemas.test.ts` | Tests | Schema detection + scoring + stage-gate lock tests |
| `provider-metadata.ts` | `PROVIDER_METADATA`, `aiProviderToCredential`, `CredentialProvider`, `ProviderMetadata`, `ProbeSpec` | Per-provider credential metadata: console URL, placeholder, format hint, minimal authenticated probe spec (GET; POST for `typesafe`, whose API has no GET surface, #558). Pure data module (no Obsidian runtime import). Covers openai/anthropic/gemini/deepgram/ollama/typesafe (`:143`, console `https://console.typesafe.ai/keys`) |
| `provider-metadata.test.ts` | Tests | `PROVIDER_METADATA` probe specs (keyed + keyless ollama + typesafe POST body), `aiProviderToCredential` |
| `credential-validator.ts` | `validateCredentials`, `ValidationResult`, `ValidationStatus`, `ValidateOptions` | Live credential validation via provider probe (forwards `probe.body` for POST probes); 10s timeout; never throws; redacts secrets from all error messages. Status: `valid`/`invalid`/`error`/`skipped` |
| `credential-validator.test.ts` | Tests | `validateCredentials` successful probes, invalid keys, other failures |
| `credential-field.ts` | `decorateCredentialField`, `CredentialFieldOptions`, `CredentialFieldHandle` | Decorates a Setting row with a Test button, get-key deep link, and live status chip. Result applied via `setTimeout(0)` (macrotask) to avoid Obsidian settings DOM freeze (#335). The validation-catch path renders its error into the status chip through `redactSecrets` so a key echoed in a thrown message never reaches the chip |
| `credential-field.test.ts` | Tests | `decorateCredentialField` Test button, deep link, status chip |
| `feature-chip-select.ts` | `renderFeatureChipSelect`, `FeatureChipSelectOptions` | Renders a chip multi-select for exclusion rule feature scope. Self-redraws its container on every edit; caller's `onChange` only needs to persist |
| `feature-chip-select.test.ts` | Tests | `renderFeatureChipSelect` chip rendering, dropdown options, add via dropdown, remove via chips |
| `build-info.ts` | `BuildInfo`, `PRODUCTION_BUILD`, `BUILD_INFO`, `parseBuildInfo`, `formatBuiltAt`, `describeDevBuild` | Build identity stamped into `main.js` (#542). `esbuild.config.mjs` prepends `const __SYNAPSE_BUILD__ = "<json>"` to this one module on every (re)build: `{ dev: false }` for `production`, otherwise sha/branch/dirty/builtAt from git (`{ dev: true }` if git fails). Consumed by `settings-ui/settings-tab.ts` for the dev-build banner |
| `build-info.test.ts` | Tests | `parseBuildInfo` shapes + fallbacks, `BUILD_INFO` under the vitest define, `formatBuiltAt`, `describeDevBuild` |
| `fire-and-forget.ts` | `fireAndForget`, `FireAndForgetOptions` | Attaches rejection handling to an intentionally un-awaited promise. Routes errors through `NotificationManager.notifyError` when available; both the background-mode and no-manager-fallback `console.error` sinks route through `redactError` (single redaction source). Supports background mode (log only, no toast) |
| `fire-and-forget.test.ts` | Tests | `fireAndForget` resolve path, rejection with and without a notification manager |
| `review-action.ts` | `reviewAction`, `ReviewActionOptions` | Centralized "Review" completion-toast gate (#366): returns a `NoticeAction` opening the unified proposal view iff something was generated, auto-accept is off for the kind, and it is not an automatic post-op side effect. Shared by elaboration, enrichment, organize, deep-dive, title, rem |
| `review-action.test.ts` | Tests | reviewAction gate tests |
| `hash-utils.ts` | `hashString`, `contentKey` | Browser-safe FNV-1a string hashing (no Node `crypto`); content-addressing only, NOT security. `hashString` -> 16-char hex; `contentKey` length-prefixes parts before hashing. Used by ai-client cache key, elaboration proposal dedup, title content keys |
| `hash-utils.test.ts` | Tests | Hash + content-key tests |
| `untrusted-content.ts` | `wrapUntrusted`, `withUntrustedPolicy`, `stripUntrustedMarkers`, `UNTRUSTED_CONTENT_POLICY`, `UNTRUSTED_OPEN_TAG`, `UNTRUSTED_CLOSE_TAG` | Structural prompt-injection defense: fences untrusted text (note bodies and metadata, transcripts, fetched pages, image analysis) in labeled delimiters sharing a per-block CSPRNG id (session LRU), with a data-not-instructions frame; `AIClient.chat` adds the policy clause to every request; rewrite features strip an echoed envelope. Every AI-calling file is listed under `wrapUntrusted` below |
| `untrusted-content.test.ts` | Tests | Fence/sanitization tests |
| `vanished-note.ts` | `noteIsGone`, `runUnlessGone` | Lets a batch skip a note that disappears mid-run. Used by the elaboration, enrichment, illustrate, rem and summarize scans and resumes; intake uses `noteIsGone` |
| `vanished-note.test.ts` | Tests | Gone, present and rethrow cases |
| `insertion-point.ts` | `resolveInsertionPoint`, `applyInsertion`, `describeInsertion`, `scanBlocks`, `locateRegion`, `InsertionAnchor`, `InsertionStrategy`, `InsertionBlockType`, `ResolvedInsertion`, `RegionLocator`, `ResolveInsertionOptions`, `LocatedRegion`, `StructBlock` | Structure-aware, region/container-aware insertion determination (#213): scan the body into blocks (quotes carry inner structure), resolve an anchor to the END of its containing block, prefer after a heading's opening paragraph, optionally restrict to a produced region and land inside callouts with a prefix, apply with exactly one blank line each side, describe for review UIs. Resolve at proposal time for the preview, re-resolve at accept against the live note. Used by illustrate and `rem/skip-regions.ts` (`scanBlocks`); the seam for any proposal kind that places content mid-document |
| `insertion-point.test.ts` | Tests | Block scanner (fences with blanks, loose lists, tables, callouts, math, quote children), section-lead vs heading-only, mid-paragraph fragment, never-inside-block, blank-line discipline, stale-line fallback, region by type/title in both header spellings (`[!synapse-summary]` and `[!summary|synapse-summary]` resolve to the same identity and label), miss-in-region, prefixed embed/nested callout/mermaid application, depth-2 prefixes, descriptions |
| `source-context.ts` | `SourceImage`, `SourceContext` | Post-op source material types (#213): URLs and images an action acted on |
| `extract-image-urls.test.ts` | Tests | `extractImageUrls` ordering/resolution/filters/cap; `fetchPageContentWithImages`; `fetchHtmlDocument` content type |
| `settings-migrations.ts` | `migrateSettings`, `readSettingsVersion`, `CURRENT_SETTINGS_VERSION`, `SETTINGS_MIGRATIONS`, `SettingsMigration` (+ `foldExcludeFoldersIntoExclusions`, `dropSemanticMatching`, `renameWhisperModelToTranscriptionModel`, `replaceRetiredModels`, `RETIRED_MODEL_REPLACEMENTS`, `dropSamplingSettings`, `moveTranscriptionKeys`, `normalizeEfforts`, `RETIRED_EFFORT_REPLACEMENTS` for tests) | Version-stamped settings migration runner (#93). Pure; imports only `shared/exclusions` (stays bottom layer, never imports `../settings`). Replays every migration with `to > persisted settingsVersion` over the raw `data.json` before defaults merge. v1 folds legacy `excludeFolders` -> `exclusions` (#307); v2 drops the inert `rem.semanticMatching` flag; v3 renames `audio.whisperModel` -> `audio.transcriptionModel` (#521); v4 repoints retired model ids to vendor replacements; v5 drops `ai.temperature` / `ai.maxTokens` (#596); v6 replays the v4 remap for gpt-4o / gpt-4o-mini; v7 `moveTranscriptionKeys` moves the audio key fields into `ai.providerKeys`; v8 `normalizeEfforts` maps none / minimal -> low and xhigh -> high (`RETIRED_EFFORT_REPLACEMENTS`) |
| `settings-migrations.test.ts` | Tests | Migration runner + per-step + drift-guard tests |
| `settings-merge.ts` | `deepMergeSettings` | Prototype-pollution-safe merge of persisted settings over `DEFAULT_SETTINGS` (nested records recurse, arrays are leaves, not a deep clone). No imports. Used by `main.loadSettings` (`main.ts:310`) |
| `settings-merge.test.ts` | Tests | Merge semantics + pollution-key tests |
| `voice.ts` | `voiceInstruction`, `VOICE_OPTIONS`, `VoiceMode`, `VoiceSettings` (+ rule constants for tests) | System-prompt voice fragment for prose-authoring call sites (#540). No imports |
| `voice.test.ts` | Tests | Per-option output, custom trim + blank fallback, unknown-value fallback, verbatim exemption on every option |
| `data-folder-migration.ts` | `migrateDataFolder`, `LEGACY_DATA_FOLDER`, `DATA_FOLDER` | One-time `.auto-notes/` -> `.synapse/` data-folder rename via `DataAdapter` (skip when absent, warn when both exist, `notifications.success`/`error` outcome). Imports `redact`, `notifications` (type). Called once at `main.ts:54` |
| `data-folder-migration.test.ts` | Tests | Rename / skip / conflict / failure paths |
| `json-utils.ts` | `parseJson`, `isRecord`, `asStringArray`, `readJsonFile` | Type-safe JSON helpers. `parseJson` returns `unknown` (not `any`). `readJsonFile` reads via `DataAdapter`, validates with a type guard, returns `null` on any failure |
| `json-utils.test.ts` | Tests | `parseJson`, `isRecord`, `asStringArray`, `readJsonFile` |
| `node-loader.ts` | `loadNodeModules`, `assertDesktop`, `shellEnv`, `DesktopOnlyError`, `NodeModules` | Single sanctioned entry point for desktop-only Node.js builtins (os/path/fs/child_process). Lazy-loads inside function body so importing never triggers a module load on mobile. `shellEnv()` builds a narrowed subprocess environment with PATH augmented for common tool install locations |
| `node-loader.test.ts` | Tests | Desktop guard (`loadNodeModules`, `assertDesktop`), `shellEnv` allowlist |
| `settings-section.ts` | `createSettingsSectionContext`, `isSectionCollapsed`, `persistCollapse`, `revealSettingsSection`, `VIDEO_SETTINGS_SECTION`, `SettingsSectionContext`, `SettingsSectionContextOptions`, `SectionRegistryEntry`, `FeatureToggleListener`, `SettingsSectionRef` | Shared accordion plumbing for the settings tab (#243); `revealSettingsSection` opens the tab on one accordion (consumer: summarize video-dependency notice; key/title constant shared with `video/settings-section.ts`). Feature renderers receive a `SettingsSectionContext` and call `featureSection()`/`configSection()` to build accordions without importing `settings-tab.ts` |
| `markdown.d.ts` | ambient `declare module '*.md'` | Types `import X from '*.md'` as a string (esbuild inlines the file at build time); used by `changelog-modal.ts` to bundle CHANGELOG.md (#375). Not part of the barrel |
| `index.ts` | re-exports | Barrel file |

## AIClient Provider Routing

`chat()` is the cache/coalescing wrapper (#397, see Public API); on a cache miss or `bypassCache` it calls
the private `dispatch()` shown below (behavior unchanged from the pre-cache `chat()`).

```
AIClient.chat(messages) --> dispatch(messages)
|-- resolveModelId(provider, model)
|     Anthropic: fable->claude-fable-5-1, opus->claude-opus-5, sonnet->claude-sonnet-5,
|                haiku->claude-haiku-4-5
|     Others: pass-through
|
|-- 'openai'    --> POST api.openai.com/v1/chat/completions
|                   Auth: Bearer {resolved apiKey}; system -> role 'developer'; no token cap, no sampling params;
|                   reasoning_effort when set; finish_reason 'length' throws
|-- 'anthropic' --> POST api.anthropic.com/v1/messages (anthropic-version 2026-10-21)
|                   Auth: x-api-key, system message extracted to top-level field; max_tokens
|                   anthropicMaxTokens(effort) (16384, or 21333 at High/Max); output_config.effort when set;
|                   never `thinking`; stop_reason 'refusal', 'max_tokens' and 'model_context_window_exceeded' throw
|-- 'gemini'    --> POST generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
|                   Auth: x-goog-api-key; system routed to system_instruction; 'assistant'->'model';
|                   generationConfig.thinkingConfig.thinkingLevel LOW/MEDIUM/HIGH when effort is set; no maxOutputTokens;
|                   response parsed via extractGeminiResponseText() (throws on blocked/empty 200, MAX_TOKENS, CONTINUATION)
|-- 'ollama'    --> POST {ollamaEndpoint}/api/chat
|                   HTTPS required (HTTP for localhost only); think per EFFORT_OPTIONS (gpt-oss: level; qwen3.x /
|                   gemma4 / deepseek-r1: false at Low); done_reason 'length' throws
|
All use Obsidian requestUrl via safeRequest() (120s timeout, redacts secrets in error bodies via redactSecrets)
```

## System 1 Decision Lane (#558)

`DecisionClient` is a second lane beside `AIClient`, not a fifth provider: Jev answers typed questions over a `state` and cannot serve `complete()`/`chat()`. Every seat keeps its generative path as the fallback.

```
seat --> DecisionClient.isEnabled()?  no  --> generative path (byte-for-byte today's)
                                      yes --> decide(state, questions, aiOpts)
                                               |-- chunkQuestions(): 80% of 64k tokens/request, 80% of 32k for state + one question (chars/4)
                                               |-- per chunk: cache read (same rule as AIClient) -> POST /v1/systemone (Bearer ai.systemOne.apiKey, model ai.systemOne.model)
                                               |     429/529 -> withRetry x3 (1s, 2s); 401 -> DecisionLaneError('unauthorized'); 422 -> 'invalid-request'; bad shape -> 'malformed-response'
                                               |-- merge answers, sum usage, onCacheHit once if any chunk replayed
                                      --> routeByConfidence / partitionByConfidence against the seat's floor
                                               |-- at/above floor: System 1 answer; seat calls aiOpts.onSystemOne() -> CacheUse.systemOne -> "decided by the System 1 lane"
                                               |-- below floor | null | throw: generative fallback, exactly once
```

Seats and floors: `enrichment/metadata-classifier.ts` (one `choice` per vocabulary category; floor `ai.systemOne.confidenceFloor`), `enrichment/prompt-builder.ts` (one `choice` per missing lane frontmatter key over its vault values + `<new-value>`; floor `ai.systemOne.confidenceFloor`), `organize/placement-decider.ts` + `content-analyzer.ts` (one `choice` over existing folders + `<new-directory>`; floor `organize.organizeConfidenceThreshold`), `rem/semantic-matcher.ts` (lane-only: one `score` per title, relevance = P(strongly related), then one anchor `choice` per survivor over the note's sentences + `<none>`; floor `rem.confidenceThreshold`; a lane error skips the note, #566). No lane answer can create a folder, tag, or value that does not already exist; only `<new-*>` options reach the generative path.

## CheckpointManager Lifecycle

```
create(module, label, items)
  --> generates ID via generateId()
  --> saves to .synapse/checkpoints/{id}.json
  --> returns Checkpoint (status: 'active')

completeItem(checkpointId, itemId)
  --> moves item from remainingItems to completedItems
  --> serialized with per-checkpoint write mutex

addDeferredTask(checkpointId, task)
  --> appends task to deferredTasks array

complete(checkpointId)
  --> sets status to 'completed'
  --> returns deferredTasks for caller to execute

discard(checkpointId)
  --> sets status to 'discarded'
  --> deferred tasks are NOT executed

resume(checkpointId)
  --> returns checkpoint if status === 'active', else null

cleanup(maxAgeMs = 7 days)
  --> removes completed/discarded checkpoints older than threshold
```

Write concurrency: per-checkpoint mutex via `withLock()` prevents concurrent read-modify-write races.

## NotificationManager Features

- Tracked operations with animated ellipsis, progress counters, cancel buttons
- Non-dismissible notices for running operations
- Confirmation snackbars (Proceed/Cancel) returning `Promise<boolean>`
- Status bar integration (shows active operation count)
- In-progress registry (#577): `inProgress` lists running proposal-producing operations for the unified sidebar; opt-in per call via `startOperation(label, id, meta)` (cancellable rows) or `trackInProgress(label, meta)` (toast-less, non-cancellable rows)
- Styling via `styles.css` classes (prefix `synapse-notice`), loaded/unloaded with the plugin
- Secret redaction on every error path via `redactSecrets` — `error()`, `notifyError()`, and the operation `error()` `console.error` all route through `showErrorNotice`/`redactSecrets`. Source ref: `notifications.ts:352` (operation-error console sink), `notifications.ts:522` (`error()`), `notifications.ts:611` (`notifyError()`)
- `info()` and `success()` accept optional `action?: NoticeAction` 3rd param — renders an action button on the toast (floors duration to 8s, then auto-dismiss)
- `infoSticky(message, action)` — duration-0 dismissible action toast that stays up until the user clicks the action or clicks the toast; used by `UpdateChecker` for the "update available" prompt. Source ref: `notifications.ts:493`
- `error(message)` — persistent (until clicked) error toast; clicking copies the redacted text to the clipboard. `notifyError(context, error)` wraps an error object + context label through the same sink
- `OperationHandle.finish(message?, action?)` accepts optional `action?: NoticeAction` — completion toast includes a button that runs `action.onClick()` then hides the toast
- `dispose()` — tears down every in-flight tracked operation (stops its `setInterval` + hides its notice, clears the map). Called from `main.ts` `onunload()` so disabling the plugin mid-operation never leaves an orphaned 400ms timer firing against a detached toast; also clears `inProgress`. Source ref: `notifications.ts:210`
- One-shot `info()`/`success()`/`error()` calls WITHOUT an action are equal-message throttled within `NOTICE_THROTTLE_MS` (3s) via private `isThrottled` (#396): a second identical `${level}:${message}` toast inside the window is dropped (prevents per-item loop floods, e.g. a per-image notice). Tracked-operation toasts, `confirm()`, action notices (`showActionNotice`/`infoSticky`), and `notifyError()` are exempt. `dispose()` also clears the `lastShown` dedup map

## Validation Rules

| Function | Rejects |
|----------|---------|
| `sanitizeUrl` | null bytes, non-HTTP(S), shell metacharacters |
| `sanitizePublicUrl` | everything `sanitizeUrl` rejects, plus a hostname for which `isPrivateHost` is true (loopback, private-network, link-local, multicast, reserved, unqualified) |
| `sanitizePath` | empty, null bytes, `..` traversal, shell metacharacters |
| `assertVaultRelativePath` | empty, null bytes, absolute (leading `/` or drive letter), any `..` segment |
| `ensureWithinVault` | paths resolving outside vault base (helper EXISTS but is not yet wired into write paths — no active write-boundary enforcement) |
| `sanitizeAIResponse` | script tags, event handlers, javascript/data/vbscript URIs, iframe/embed/object |
| `blockquoteOriginal` | (transforms) wraps body in blockquote, preserves frontmatter |
| `isValidCheckpointId` | anything not matching `/^[a-z0-9]+$/` |

## Exclusion Pattern Forms

| Pattern form | Matches |
|---|---|
| `dir/**` | folder and all descendants, NOT the folder itself |
| `dir/*` | direct children only |
| `dir/file.md` (has `/`, no wildcard) | that exact vault-relative path |
| `templates` (bare token, no `/`, no wildcard) | the token itself and every descendant |

Mid-segment wildcards (e.g. `dir/*.md`) are out of scope for v1 and fall through to exact-path matching.

## Content Schema Registry

| Schema id | Stage | Mode | Detection threshold |
|---|---|---|---|
| `recipe` | `summary` | `summarize` | score >= 5 (structural + cooking verbs + measurement terms) |
| `receipt` | `summary` | `summarize` | score >= 5 (currency + total headers + line items + payment terms) |
| `lyrics` | `transcription` | `reformat` | score >= 5 (section markers + repetition ratio + short-segment profile + stanza structure) |

## Consumers

| Utility | Used By |
|---------|---------|
| `AIClient` | elaboration/proposer, elaboration/image-analyzer, audio/post-processor, image/extractor, enrichment/metadata-classifier, enrichment/topic-extractor, enrichment/prompt-builder, tidy/index, summarize/summarizer, organize/content-analyzer, deep-dive/topic-analyzer, deep-dive/note-generator, rem/semantic-matcher, title/title-suggester |
| `redactSecrets` | ai-client (safeRequest error bodies + API-error wrap), credential-validator (probe error messages), credential-field (Test-button validation-catch chip message), update-checker (fetch-failure detail), notifications (`error`/`notifyError`/operation-error toast + console paths), activity-log (every entry's message and label, #627), job-operations (`JobOperationLog.record` label + message), safe-request (upstream bodies), decision-client (lane errors), api/index (job error and completed message, accept reasons), api/jobs (job failure results, a failed op's message) |
| `redactError` | main (settings-migration console sink only, `main.ts:315`), shared/data-folder-migration, onboarding/onboarding (`runFirstRunOnboarding` catch), checkpoints/checkpoint-recovery, update-checker (unexpected-error catch), shared/transcript-cache, elaboration/proposer, elaboration/image-analyzer, audio/index, intake/index, rem/semantic-matcher, shared/image-preprocess (downscale fallback), transcription/caption-strategy, transcription/youtube-captions, notifications (clipboard-copy catch), video/settings-section (clipboard-copy catch), fire-and-forget (every raw-error `console.warn`/`console.error` sink). Enforced by the `synapse/no-unredacted-console` lint rule (#418) |
| `withCacheReport` / `trackAiCache` / `transcriptCacheUse` / `mergeCacheUse` | audio/index, video/index, transcription/insert-url-transcript, summarize/index, tidy/index, elaboration/index, enrichment/index, deep-dive/index, organize/index, rem/index, title/index, image/index (#527 finish messages) |
| `reviewAction` | elaboration, enrichment, organize, deep-dive, title, rem (Review completion-toast gate, #366) |
| `hashString` / `contentKey` | ai-client (response cache key), elaboration/proposer + elaboration (proposal dedup content keys), title (title content keys) |
| `wrapUntrusted` | every non-test file that calls an AI client with text (enforced by `shared/prompt-injection-guard.test.ts`): audio (post-processor, lyrics reformat), deep-dive (topic-analyzer, note-generator), elaboration/proposer (note body, fetched links, related notes, image analysis), enrichment (index tweets, metadata-classifier, prompt-builder, topic-extractor), illustrate/note-analyzer, organize/content-analyzer, rem/semantic-matcher, summarize/summarizer, tidy, title/title-suggester |
| `findAvailableVaultPath` | video/index (same-day re-download), title/index (duplicate "iterate" resolution, #408) |
| `migrateSettings` / `readSettingsVersion` / `CURRENT_SETTINGS_VERSION` | main (loadSettings migration runner), settings (DEFAULT_SETTINGS version stamp) |
| `voiceInstruction` | elaboration/proposer, deep-dive/note-generator, summarize/summarizer (#540) |
| `VOICE_OPTIONS` | settings-ui/voice-setting |
| `deepMergeSettings` | main (`loadSettings`, `main.ts:319`: migrated raw record over `DEFAULT_SETTINGS`) |
| `migrateDataFolder` | main (`onload`, `main.ts:56`, right after `NotificationManager` construction) |
| `extractGeminiResponseText` | ai-client (callGemini), audio/transcriber (Gemini provider) |
| `arrayBufferToBase64` / `base64EncodedLength` | image/extractor, elaboration/image-analyzer, audio/transcriber (Gemini inline audio), shared/image-preprocess (`base64EncodedLength` only) |
| `preprocessImage` | image/extractor, elaboration/image-analyzer (both via the barrel) |
| `classifyNetworkError` / `describeNetworkError` | audio/transcriber (retry gating + failure disclosure) |
| `NotificationManager` | all feature modules (injected via `ModuleDeps`) |
| `CheckpointManager` | main (creates), elaboration, audio, video, image, enrichment, summarize, organize, deep-dive, rem (all injected via `ModuleDeps`) |
| `ModuleDeps` / `FeatureModule` / `FeatureSettingsKey` | every feature module (`implements FeatureModule`, `constructor(deps: ModuleDeps, ...)`), modules/registry (`FeatureModules` mapped over `FeatureSettingsKey`; construct/load/unload loops), main (builds the ONE `ModuleDeps`, `main.ts:64-71`), `__test-utils__/mock-factories.makeModuleDeps` |
| `NoteOperationQueue` | main (creates the ONE shared instance, `main.ts:64`), audio, video, image, elaboration, enrichment, title, summarize, tidy, organize, deep-dive (all injected via `ModuleDeps`), transcription/insert-url-transcript (`InsertUrlTranscriptDeps.noteQueue`) |
| `fetchArticleContent` / `fetchPageContent` | summarize/index, intake/index |
| `classifyUrl` / `extractUrls` | intake (URL routing), elaboration/index, enrichment/index, deep-dive/index, illustrate/index (source URLs) |
| `findAudioEmbeds` / `AUDIO_EXTENSIONS` / `AUDIO_EMBED_REGEX` / `AudioEmbed` | summarize/index (`collectTargets`), audio/index (barrel re-export + `AudioEmbed` params), transcription/ (via the `audio` barrel) |
| `findUrls` / `findMarkdownLinks` | summarize/note-scanner, summarize/index, video/note-scanner, elaboration/proposer, enrichment/index (the only URL matchers; no local `URL_REGEX`, #543) |
| `isEffectivelyEmptyProse` | summarize/index (`collectTargets` note-content gate), elaboration/proposer (`isLinkDominated`) (#544) |
| `detectPlatform` / `isSupportedUrl` | video/index (`detectPlatform`), transcription/ (unified-modal, caption-strategy, local-extraction-strategy, youtube-captions), summarize (platform gating) — no barrel re-exports them |
| `ensureFolder` | shared/note-proposal-store, tidy/tidy-store, video/index, organize/index, deep-dive/index, checkpoint-manager |
| `wordCount` | elaboration/detector, deep-dive/index |
| `readNote` | deep-dive/index |
| `writeNote` | deep-dive/index, organize/index |
| `getIncludedMarkdownFiles` | candidate/index enumerations (tag indexes, title maps, link/mention targets) |
| `fetchTweetContent` | summarize/index, elaboration/proposer, enrichment/index |
| `isTwitterUrl` | elaboration/proposer, enrichment/index |
| `sanitizeUrl` | video/index, video/audio-extractor, transcription/duration-detector, transcription/youtube-captions; in-layer: content-fetcher (`fetchHtmlDocument`, `content-fetcher.ts:42`), tweet-fetcher, reddit-fetcher, url-classifier |
| `sanitizePublicUrl` | illustrate/asset-writer (`illustrate/asset-writer.ts:36`), illustrate/linked-pages (`illustrate/linked-pages.ts:21`) |
| `assertVaultRelativePath` | deep-dive/index (`deep-dive/index.ts:268,271`), organize/index (`organize/index.ts:442,543,602`) |
| `sanitizePath` | video/audio-extractor |
| `sanitizeAIResponse` | elaboration/index, elaboration/proposer, audio/post-processor, image/index, enrichment/metadata-classifier, enrichment/topic-extractor, enrichment/prompt-builder, tidy/index |
| `parseFrontmatter` | enrichment/index, enrichment/enrichment-applier, tidy/index |
| `serializeFrontmatter` | enrichment/enrichment-applier, tidy/index |
| `mergeTags` | enrichment/enrichment-applier |
| `normalizeFrontmatterTags` | exclusions/matchesExcludeTag, json-utils docs |
| `splitRawFrontmatter` | elaboration/index (accept: keep the note's raw block, drop a model-echoed one), elaboration/proposer (frontmatter-stripped prompt body) |
| `ConfirmModal` | elaboration/index (stale-body accept guard, #552), settings-ui/global-sections (reset all) |
| `openScanFolderPicker` | main (`fire`), elaboration/index, enrichment/index, illustrate/index, organize/index, rem/index, summarize/index (folder-scan commands, #589 `ScanScope`) |
| `ScanFolderPickerModal` | shared/open-scan-folder-picker (direct import); otherwise barrel-exported only |
| `scanScopeLabel` | elaboration/index, enrichment/index, illustrate/index, organize/index, rem/index, summarize/index, tidy/index, pipeline/synapse-runner (scan toast/checkpoint labels, #589) |
| `toScanScope` | shared/file-utils (`getMarkdownFiles`, direct import), rem/index, tidy/index, pipeline/synapse-runner (recursive check, #589) |
| `ScanTarget` (type) | pipeline/types (`PipelineScanFn`), pipeline/synapse-runner, shared/file-utils, every pipeline module's scan method |
| `blockquoteOriginal` | no consumers in `src/` (barrel-exported only) |
| `withRetry` | tidy/index |
| `generateId` | `index.ts` of elaboration, enrichment, summarize, organize, deep-dive, title, rem, illustrate, audio, video, image, tidy |
| `randomToken` | clip/combine temp sources (`audio/index.ts:229`, `audio/index.ts:581`), yt-dlp/ffmpeg temp outputs (`video/audio-extractor.ts:206`, `video/audio-extractor.ts:311`, `video/audio-extractor.ts:333`, `video/audio-extractor.ts:351`, `video/audio-extractor.ts:375`), ffprobe temp copy (`transcription/duration-detector.ts:78`) |
| `UpdateChecker` / `isNewerVersion` | main (instantiated with `UpdateCheckerDeps`; `maybeCheck()` fired from a delayed startup timer) |
| `linkLoadError` | summarize/index, elaboration/proposer (shared external-link fetch-failure message) |
| `fetchRedditContent` / `isRedditUrl` | summarize/index, elaboration/proposer (Reddit URL routing + fetch) |
| `isGenericTitle` | elaboration/proposer (anti-fabrication guard) |
| `isUntitled` | title/index, title/title-detector (re-export); elaboration/proposer |
| `PROVIDER_METADATA` / `aiProviderToCredential` | credential-field, credential-validator, settings-tab |
| `validateCredentials` | credential-field (injected; default impl used by Test button) |
| `decorateCredentialField` | settings-tab (per provider credential row) |
| `renderFeatureChipSelect` | settings-tab (exclusion rule feature scope editor) |
| `fireAndForget` | feature modules (non-blocking background operations) |
| `parseJson` / `isRecord` / `asStringArray` / `readJsonFile` | checkpoint-manager, note-proposal-store, and other JSON stores |
| `loadNodeModules` / `assertDesktop` / `shellEnv` | audio/transcriber, video/audio-extractor (yt-dlp/ffmpeg/ffprobe subprocess calls) |
| `createSettingsSectionContext` | settings-tab (orchestrator) |
| `findMatchingRule` / `isPathExcluded` | file-utils/getIncludedMarkdownFiles, all feature entry points |
| `matchesExcludeTag` | elaboration, enrichment, summarize, tidy, organize, deep-dive, rem |
| `buildMigratedExclusions` | settings migration (on load, if legacy excludeFolders present) |
| `detectSchemaFor` | summarize/index (summary stage), audio/transcriber (transcription stage) |
| `isLyricsContent` / `scoreLyricsContent` | content-schemas (internal detection), audio transcription pipeline |
| `calloutForTranscriptionResult` | audio/transcriber, video transcription pipeline |
