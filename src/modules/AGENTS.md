---
last-updated: 2026-11-20
---

# Modules Registry

Feature-module lifecycle registry (#504): the single ordered list that constructs every feature module, loads the ones whose settings section is enabled, and unloads them in reverse. `main.ts` iterates this list instead of naming modules. Imports every feature barrel plus `shared` (`ModuleDeps`, `FeatureModule`, `FeatureSettingsKey`), `settings` (types), and `obsidian` (`Platform`). Adding a module = one `MODULE_FACTORIES` entry plus its `enabled`-flagged settings section.

## Public API

Exported from `index.ts`:

```ts
// registry.ts:37-38
type FeatureModules = { [K in FeatureSettingsKey]: FeatureModuleClasses[K] }   // one slot per enabled-flagged settings section; video: VideoModule | null
type FeatureModuleKey = keyof FeatureModules                                     // 'elaboration' | 'audio' | 'video' | 'image' | 'enrichment' | 'summarize' | 'tidy' | 'organize' | 'deepDive' | 'title' | 'rem' | 'illustrate' | 'intake'

// registry.ts:41
interface ModuleWiring {
  transcribeUrl: RoutedUrlTranscriber   // tier-routed URL transcription; set as video.urlTranscriber and handed to summarize as transcribeUrl
  intake: IntakeDeps                    // fireOnFile + transcribeUrlToNote
}

// registry.ts:46
interface ModuleFactoryContext {
  deps: ModuleDeps
  built: Readonly<Partial<FeatureModules>>   // modules constructed by earlier entries
  wiring: ModuleWiring
}

// registry.ts:53
type ModuleEntry = {
  key: FeatureModuleKey                      // settings section gating onload via settings[key].enabled
  platform?: () => boolean                   // omitted = every platform; false leaves the slot null
  create: (ctx: ModuleFactoryContext) => FeatureModule
}

// registry.ts:76
const MODULE_FACTORIES: readonly ModuleEntry[]   // elaboration, audio, video (desktop), image, enrichment, summarize, tidy, organize, deepDive, title, rem, illustrate, intake

// registry.ts:128
function constructFeatureModules(deps: ModuleDeps, wiring: ModuleWiring): FeatureModules   // constructs all (disabled included); throws if a dependency entry is missing
// registry.ts:138
function listFeatureModules(modules: FeatureModules): FeatureModule[]                      // registry order, nulls omitted
// registry.ts:144
function loadFeatureModules(modules: FeatureModules, settings: SynapseSettings): Promise<void>   // awaits onload() per enabled module, in order
// registry.ts
function followRenameInModules(modules: FeatureModules, oldPath: string, newPath: string): void   // #654; one vault rename -> every module with `followRename`, disabled ones included (their proposals stay listed); a failing module never holds up the others
function unloadFeatureModules(modules: FeatureModules): void                               // onunload() in reverse registry order
```

## Registry Entries

| Key | Class | Platform | Constructor extras (after `ModuleDeps`) |
|-----|-------|----------|------------------------------------------|
| `elaboration` | `ElaborationModule` | all | `() => settings.autoAccept.elaboration` |
| `audio` | `AudioModule` | all | `AudioClipper`: a `video/AudioExtractor` instance on desktop, else `undefined` (`registry.ts:80`; audio types the param structurally so it never imports video) |
| `video` | `VideoModule` | desktop | `built.audio`; `urlTranscriber = wiring.transcribeUrl` |
| `image` | `ImageModule` | all | none |
| `enrichment` | `EnrichmentModule` | all | `() => settings.autoAccept.enrichment` |
| `summarize` | `SummarizeModule` | all | `transcribeUrl` (`wiring.transcribeUrl` result passed through whole, keeping `cached`/`aiCached`, #527), `transcribeAudio` (`vault.readBinary` -> `built.audio.transcribe` -> `{ text, aiCached }`) |
| `tidy` | `TidyModule` | all | none |
| `organize` | `OrganizeModule` | all | `() => settings.autoAccept.organize` |
| `deepDive` | `DeepDiveModule` | all | `() => settings.autoAccept['deep-dive']`; `(text, aiOpts) => organize.suggestDirectory(text, aiOpts)` with `organize = builtModule(built, 'organize')` (`registry.ts:112-115`; organize precedes deep-dive in the list for this reason) |
| `title` | `TitleModule` | all | `() => settings.autoAccept.title` |
| `rem` | `RemModule` | all | `() => settings.autoAccept.rem` |
| `illustrate` | `IllustrateModule` | all | `() => settings.autoAccept.illustrate` |
| `intake` | `IntakeModule` | all | `wiring.intake` |

## File Inventory

| File | Exports | Purpose |
|------|---------|---------|
| `index.ts` | everything above | Barrel |
| `registry.ts` | `MODULE_FACTORIES`, `constructFeatureModules`, `listFeatureModules`, `loadFeatureModules`, `followRenameInModules`, `unloadFeatureModules`, types | Ordered factory list + lifecycle loops |
| `registry.test.ts` | Tests | Every `src/<feature>/index.ts` `export class *Module` is constructed by the registry; record key order; desktop gating; `urlTranscriber` wiring; enabled-gated load order; reverse unload; rename dispatch; proposal-hook slots |
| `follow-renames.test.ts` | Tests | Real modules over an in-memory vault: a pending proposal of each kind still applies after its note moves (#654) |

## Wiring (main.ts)

`main.ts:68-88` builds `ModuleDeps` and calls `constructFeatureModules`; the `ModuleWiring` closures resolve `SynapsePlugin.urlTranscription` / `synapseRunner`, which `main.ts:92-109` builds right after construction (they only run at operation time). `main.ts:192-196` assigns `onViewRefreshNeeded` / `onOpenProposalView` on every module exposing those slots, then `loadFeatureModules`; `main.ts` registers the plugin's one proposal `rename` listener, which calls `followRenameInModules`; `onunload` (`main.ts:294`) calls `unloadFeatureModules`.

## Dependencies

| Import | From | File |
|--------|------|------|
| `Platform` | `obsidian` | `registry.ts:1` |
| `SynapseSettings`, `AutoAcceptSettings` (types) | `../settings` | `registry.ts:2` |
| `ModuleDeps`, `FeatureModule`, `FeatureSettingsKey` (types) | `../shared` | `registry.ts:3` |
| `ElaborationModule`, `AudioModule`, `VideoModule`, `AudioExtractor`, `ImageModule`, `EnrichmentModule`, `SummarizeModule`, `TidyModule`, `OrganizeModule`, `DeepDiveModule`, `TitleModule`, `RemModule`, `IllustrateModule`, `IntakeModule` | feature barrels | `registry.ts:4-17` |
| `RoutedUrlTranscriber`, `IntakeDeps` (types) | `../video`, `../intake` | `registry.ts:7,18` |
