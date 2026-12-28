export { AIClient, extractGeminiResponseText, replyMeta } from './ai-client';
export { combineAIOptions, JobCallRefusedError, isJobCallRefused } from './ai-options';
export type { AIRequestOptions, AIResponseInfo, AIUsage, ExternalAIRequest, ExternalAIReply, ExternalGenerator } from './ai-client';
export { AI_FEATURE_IDS, EFFORT_LEVELS, anthropicMaxTokens, aiRequestTimeoutMs, LONG_AI_REQUEST_TIMEOUT_MS, hasEffortControl, effortStepsFor, switchDefaultProvider, effortWireValue, effortFor, aiOverrideFor, apiKeyForProvider, resolveAIConfig, visionModelOverride, extraProviders, transcriptionKeyProvider } from './ai-config';
export type { ResolvedAIConfig } from './ai-config';
export { safeRequest, ApiRequestError, DEFAULT_REQUEST_TIMEOUT_MS } from './safe-request';
export {
	DecisionClient,
	DecisionLaneError,
	choice,
	score,
	noul,
	answerConfidence,
	chunkQuestions,
	estimateTokens,
	SYSTEM_ONE_ENDPOINT,
	MAX_CHOICE_OPTIONS,
} from './decision-client';
export type {
	DecisionQuestion,
	ChoiceQuestion,
	ScoreQuestion,
	NoulQuestion,
	DecisionAnswer,
	ChoiceAnswer,
	ScoreAnswer,
	NoulAnswer,
	DecisionResult,
	DecisionUsage,
	DecisionRequestOptions,
	DecisionLaneFailure,
} from './decision-client';
export { routeByConfidence, partitionByConfidence } from './confidence-router';
export type { DecisionLane, RoutedDecision, ConfidenceRoute, ConfidencePartition } from './confidence-router';
export type { ChatMessage, ContentBlock, TextContentBlock, ImageContentBlock } from './types';
export {
	withRetry,
	sleep,
	classifyNetworkError,
	isTransientNetworkError,
	describeNetworkError,
} from './api-utils';
export {
	ensureFolder,
	readNote,
	writeNote,
	getMarkdownFiles,
	getIncludedMarkdownFiles,
	wordCount,
	findAvailableVaultPath,
} from './file-utils';
export { arrayBufferToBase64, base64EncodedLength } from './encoding';
export { preprocessImage } from './image-preprocess';
export type { PreprocessResult } from './image-preprocess';
export { redactSecrets, redactError } from './redact';
export { noteIsGone, runUnlessGone } from './vanished-note';
export { PROVIDER_METADATA, aiProviderToCredential } from './provider-metadata';
export type { CredentialProvider, ProviderMetadata, ProbeSpec } from './provider-metadata';
export { validateCredentials } from './credential-validator';
export type { ValidationResult, ValidationStatus, ValidateOptions } from './credential-validator';
export { decorateCredentialField } from './credential-field';
export type { CredentialFieldOptions, CredentialFieldHandle } from './credential-field';
export { NotificationManager, linkLoadError, settleOnThrow } from './notifications';
export type { OperationHandle, NoticeAction } from './notifications';
export { InProgressRegistry } from './in-progress-registry';
export type { InProgressEntry, InProgressKind, InProgressListener, InProgressMeta } from './in-progress-registry';
export { reviewAction } from './review-action';
export type { ReviewActionOptions } from './review-action';
export { UpdateChecker, isNewerVersion } from './update-checker';
export type { UpdateCheckerDeps } from './update-checker';
export { fireAndForget } from './fire-and-forget';
export type { FireAndForgetOptions } from './fire-and-forget';
export type { ModuleDeps, FeatureModule, FeatureSettingsKey } from './feature-module';
export { FolderPickerModal } from './folder-picker-modal';
export { openScanFolderPicker } from './open-scan-folder-picker';
export type { OperationOutcome, OperationStatus } from './operation-outcome';
export { isNoteProposal, NoteProposalStore, proposalFileStem } from './note-proposal-store';
export type { MovePath, NoteProposal } from './note-proposal-store';
export { acceptApplied, acceptNotApplied, acceptWrote, PROPOSAL_NOT_FOUND, PROPOSAL_NOT_PENDING, SOURCE_NOTE_MISSING } from './accept-result';
export type { AcceptResult, AcceptStatus } from './accept-result';
export { JOB_OP_MARKER, jobOpId, jobIdOf, JobOperationLog } from './job-operations';
export type { JobOperation, JobOperationState } from './job-operations';
export { ScanFolderPickerModal } from './scan-folder-picker-modal';
export type { ScanFolderSuggestion } from './scan-folder-picker-modal';
export { toScanScope, scanScopeLabel } from './scan-scope';
export type { ScanScope, ScanTarget } from './scan-scope';
export {
	sanitizeUrl,
	sanitizePath,
	ensureWithinVault,
	sanitizeAIResponse,
	stripCodeFences,
	blockquoteOriginal,
	parseTimestamp,
	validateTimeRange,
	formatTimeRange,
} from './validation';
export type { TimeRange } from './validation';
export { CALLOUT_TYPES, CALLOUT_BASES, buildCallout, calloutHeaderLine, calloutHeaderToken, calloutHeaderSource, calloutIdentity, parseCalloutHeader, isCalloutHeader, hasCallout, calloutForTranscriptionResult, ENRICHMENT_START, ENRICHMENT_END } from './callouts';
export type { CalloutType, CalloutBase } from './callouts';
export { buildMediaEmbedLines, mediaEmbedFor } from './media-embed';
export { stripUnresolvedLinks, wikilinkTargets, linkResolves } from './link-guard';
export type { LinkResolver, StripLinksOptions } from './link-guard';
export { linkpathFor } from './linkpath';
export type { LinkpathFor } from './linkpath';
export {
	parseFrontmatter,
	serializeFrontmatter,
	mergeTags,
	normalizeFrontmatterTags,
	splitRawFrontmatter,
} from './frontmatter-utils';
export type { ParsedNote, RawFrontmatterSplit } from './frontmatter-utils';
export { parseJson, isRecord, asStringArray, readJsonFile } from './json-utils';
export {
	generateTreeDiagram,
	generateMoveDiagram,
	generateOrganizeSummary,
} from './diagram-generator';
export type { TreeNode, MoveRecord } from './diagram-generator';
export { fetchTweetContent, isTwitterUrl } from './tweet-fetcher';
export type { TweetContent } from './tweet-fetcher';
export { fetchRedditContent, isRedditUrl, extractCanonicalPostUrl } from './reddit-fetcher';
export type { RedditContent } from './reddit-fetcher';
export {
	fetchPageContent,
	fetchPageContentWithImages,
	fetchHtmlDocument,
	extractImageUrls,
	stripTrackingParams,
	fetchArticleContent,
	extractReadableText,
	extractTitle,
	extractMetaDescription,
	extractJsonLdRecipes,
	formatRecipeStructuredData,
} from './content-fetcher';
export type { RecipeJsonLd } from './content-fetcher';
export type { SourceImage, SourceContext } from './source-context';
export { classifyUrl, extractUrls, findUrls, findMarkdownLinks } from './url-classifier';
export type { UrlContentType, UrlClassification, UrlMatch, MarkdownLinkMatch } from './url-classifier';
export { reduceToProse, proseCharCount, isEffectivelyEmptyProse, stripUrls, MIN_PROSE_CHARS } from './prose-reduction';
export { detectPlatform, isSupportedUrl } from './url-detector';
export type { Platform, UrlDetectionResult } from './url-detector';
export { addEnhancedSlider } from './slider-helper';
export { addCollapsibleSection } from './collapsible-section';
export type {
	CollapsibleSection,
	CollapsibleSectionOptions,
} from './collapsible-section';
export { renderFeatureChipSelect } from './feature-chip-select';
export type { FeatureChipSelectOptions } from './feature-chip-select';
export {
	createSettingsSectionContext,
	isSectionCollapsed,
	persistCollapse,
	revealSettingsSection,
	VIDEO_SETTINGS_SECTION,
} from './settings-section';
export type {
	SettingsSectionContext,
	SettingsSectionContextOptions,
	SectionRegistryEntry,
	FeatureToggleListener,
	SettingsSectionRef,
} from './settings-section';
export { ConfirmModal } from './confirm-modal';
export type { ConfirmModalOptions } from './confirm-modal';
export {
	sectionHasReset,
	applySectionReset,
	sectionMatchesDefaults,
	applyResetAll,
} from './settings-reset';
export {
	findMatchingRule,
	isPathExcluded,
	matchesExcludeTag,
	ALL_FEATURE_IDS,
	buildMigratedExclusions,
} from './exclusions';
export type { FeatureId, ExclusionRule, LegacyModuleExclusions, ExclusionSettings } from './exclusions';
export {
	migrateSettings,
	readSettingsVersion,
	CURRENT_SETTINGS_VERSION,
	SETTINGS_MIGRATIONS,
} from './settings-migrations';
export type { SettingsMigration } from './settings-migrations';
export { migrateDataFolder, LEGACY_DATA_FOLDER, DATA_FOLDER } from './data-folder-migration';
export { ActivityLog, ACTIVITY_LOG_PATH, ACTIVITY_LOG_ROTATED_PATH, ACTIVITY_LOG_MAX_BYTES, ACTIVITY_MESSAGE_MAX_CHARS, DEFAULT_EVENTS_LIMIT, MAX_EVENTS_LIMIT } from './activity-log';
export type { ActivityEntry, ActivityInput, ActivityLevel, ActivityLogAdapter, ActivityPage } from './activity-log';
export { deepMergeSettings } from './settings-merge';
export { voiceInstruction, VOICE_OPTIONS } from './voice';
export type { VoiceMode, VoiceSettings } from './voice';
export {
	CONTENT_SCHEMAS,
	detectSchemaFor,
	isRecipeContent,
	scoreRecipeContent,
	isReceiptContent,
	scoreReceiptContent,
	isLyricsContent,
	scoreLyricsContent,
} from './content-schemas';
export type { ContentSchema, PipelineStage, SchemaMode } from './content-schemas';
export { generateId, isValidCheckpointId, randomToken } from './id-utils';
export { hashString, contentKey } from './hash-utils';
export { wrapUntrusted, withUntrustedPolicy, stripUntrustedMarkers, UNTRUSTED_CONTENT_POLICY, UNTRUSTED_OPEN_TAG, UNTRUSTED_CLOSE_TAG } from './untrusted-content';
export { resolveInsertionPoint, applyInsertion, describeInsertion, locateRegion, scanBlocks } from './insertion-point';
export type { InsertionAnchor, InsertionStrategy, InsertionBlockType, ResolvedInsertion, RegionLocator, ResolveInsertionOptions, LocatedRegion } from './insertion-point';
export { isUntitled, isGenericTitle } from './title-detector';
export {
	loadNodeModules,
	assertDesktop,
	shellEnv,
	DesktopOnlyError,
} from './node-loader';
export type { NodeModules } from './node-loader';
export { NoteOperationQueue } from './note-operation-queue';
export type { NoteOperationOptions } from './note-operation-queue';
export { TranscriptCache, canonicalMediaUrl, transcriptCacheKey } from './transcript-cache';
export type { CachedTranscript, TranscriptCacheEntry, TranscriptCacheOptions } from './transcript-cache';
export {
	NoSpeechDetectedError,
	NO_SPEECH_MESSAGE,
	MIN_TRANSCRIPT_CHARS_FOR_AI,
	isNoSpeechError,
	hasSpeechContent,
	isWorthPostProcessing,
	noSpeechNotice,
} from './no-speech';
export { mergeCacheUse, trackAiCache, transcriptCacheUse, withCacheReport } from './cache-notice';
export type { CacheUse } from './cache-notice';
export { CheckpointManager } from './checkpoint-manager';
export type {
	Checkpoint,
	CheckpointModule,
	CheckpointStatus,
	CheckpointWorkItem,
	DeferredTask,
} from './checkpoint-types';
export { BUILD_INFO, PRODUCTION_BUILD, parseBuildInfo, formatBuiltAt, describeDevBuild } from './build-info';
export type { BuildInfo } from './build-info';
export { findAudioEmbeds, AUDIO_EXTENSIONS, AUDIO_EMBED_REGEX } from './audio-embeds';
export type { AudioEmbed } from './audio-embeds';
export { findVideoUrls } from './video-urls';
export type { VideoUrlEmbed } from './video-urls';
export { findImageEmbeds, IMAGE_EXTENSIONS, IMAGE_EMBED_REGEX } from './image-embeds';
export type { ImageEmbed } from './image-embeds';
export { sanitizePublicUrl, isPrivateHost, assertVaultRelativePath } from './validation';
