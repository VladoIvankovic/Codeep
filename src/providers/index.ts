/**
 * Public API of the providers.json module (Codeep 4.0, phase 3, step 3.1,
 * brought to SCHEMA.md revision B in step 3.1B).
 *
 * Pure functions that carry SCHEMA.md (schemaVersion 1) in code: the loader and validator, the editing operations and the writer of the file (step 3.5b1: store.ts, storeFs.ts), the
 * resolver (canon, matching, merge, resolveModel), reasoning, limits, price,
 * sampling, protocol and header functions, and the self-correction reader.
 * Step 3.3 is done (3.3a to 3.3f): the CLI reads it through src/config/providerRegistry.ts (providers, resolved models, identity, the
 * kind of a provider), src/config/providerWire.ts (protocol choice, native tools, notes) and src/config/providerRequest.ts (the address,
 * the auth mode and the headers of a request); what it does differently per kind of provider (OpenRouter, Ollama, Google) is decided by
 * the `kind` of the entry, not by a name. The names of the key variables and the hosted tools are still the old catalogue (3.4, phases 5
 * and 6). The old catalogue (src/config/providers.ts, tokenTracker.ts) is untouched and stays as the oracle of the golden test until
 * step 3.7; src/providers/wiring/guard.ts lists the few names production may still take from it.
 */

// types
export type {
  AuthMode,
  ClientId,
  Diagnostic,
  DiagnosticCode,
  DisabledInfo,
  FamilyEntry,
  LoadedProvider,
  LongPromptSpec,
  MaxSentAs,
  ModelEntry,
  ModelFields,
  OutputFloorSpec,
  ParseResult,
  PriceSpec,
  ProtocolEntry,
  ProtocolId,
  ProviderConfig,
  ProviderKind,
  ProviderQuirks,
  ProviderRequest,
  ReasoningParam,
  ReasoningShape,
  ReasoningSpec,
  ResolvedLongPrompt,
  ResolvedModel,
  ResolvedPrice,
  ResolvedReasoning,
  ResolvedSupports,
  ResolverProvider,
  ResponsesDialect,
  SupportsSpec,
  Tier,
  TierRequest,
} from './types';

// display text from a file (control and bidi characters become '?'): config.name, description, hint and model names
// are NOT sanitised in ProviderConfig (the raw text is kept); pass them through this before they reach a terminal
export { safeText } from './util';

// loader (SCHEMA 1, 18, 18.1)
export {
  enabledProviders,
  findProvider,
  loadProvidersFile,
  MAX_FILE_BYTES,
  parse,
  PROVIDERS_FILE_NAME,
  providersFilePath,
  SUPPORTED_SCHEMA_VERSION,
} from './loader';
export type { FileLoad, ParseOptions } from './loader';

// editing the file (step 3.5b1; SCHEMA 1 "Writing"): the pure operations over a parsed root, and the one function that writes the file around them.
// Step 3.5b2 adds `remove-at`, `batch`, `rawProtocolIndex`, the `expect` option of the writer and the reader that gives the digest of the bytes it read.
export {
  addProvider,
  applyOperation,
  indexOfProvider,
  jsonProblem,
  MAX_BATCH,
  rawProtocolIndex,
  rawProvider,
  removeAt,
  removeProvider,
  replaceProvider,
  rootOf,
  sameJson,
  serialize,
  setProtocolBaseUrl,
  touchedElement,
} from './store';
export type { JsonRoot, Operation, OperationFailure, OperationFailureCode, OperationResult, OperationSuccess, SingleOperation } from './store';
export { loadProvidersFileWithDigest, realFs, updateProvidersFile } from './storeFs';
export type { DigestedFileLoad, ExpectedFile, FsOps, StoreFailure, StoreFailureCode, StoreOptions, StoreResult, StoreSuccess } from './storeFs';

// validator (SCHEMA 18)
export { protocolHint, validateDocument } from './validate';
export type { DocumentValidation } from './validate';

// canonical ids, entries, families, specificity (SCHEMA 9)
export {
  asciiLowerCase,
  canon,
  compareSpecificity,
  compileFamilies,
  familyPatterns,
  findEntry,
  globMatches,
  matchCompiled,
  matchFamilies,
  patternMatches,
  patternSpecificity,
} from './matching';
export type { CompiledFamilies, EntryHit, EntryVia, FamilyHit, Specificity } from './matching';

// merge and resolution (SCHEMA 10, 15.1)
export { IDENTITY_KEYS, merge, PRICE_GROUPS } from './merge';
export { DEFAULT_CONTEXT_WINDOW, DEFAULT_SUPPORTS, isHiddenEntry, resolveModel, TIER_RANK } from './resolve';

// reasoning (SCHEMA 12)
export {
  availableTiers,
  defaultShape,
  displayTier,
  isReasoningShape,
  REASONING_SHAPES,
  reasoningFields,
  reasoningShape,
  resolveTier,
  selectableTiers,
  wireValue,
} from './reasoning';

// limits and timeouts (SCHEMA 13)
export {
  applyOutputCaps,
  minRequestTimeoutMs,
  outputFloor,
  outputLimit,
  requestTimeoutMs,
  RESPONSES_OUTPUT_MINIMUM,
  RESPONSES_OUTPUT_MINIMUM_AT_MAX,
} from './limits';
export type { OutputLimitInput } from './limits';

// sampling (SCHEMA 14)
export { maxTemperature, samplingFields } from './sampling';
export type { SamplingFields, SamplingInput } from './sampling';

// price and cost (SCHEMA 15)
export {
  computeCost,
  costOfCall,
  DEFAULT_CACHE_READ_RATIO,
  DEFAULT_CACHE_WRITE_RATIO,
  effectiveRates,
} from './price';
export type { CostInput, CostResult, EffectiveRates, Usage } from './price';

// protocol, addresses, headers (SCHEMA 3, 4.5, 4.6, 5, 8.3)
export {
  CLIENT_PROTOCOLS,
  DANGEROUS_KEYS,
  implementedProtocols,
  isLoopbackHost,
  isProtocolId,
  mergeRequestBody,
  modelsRequest,
  normalizeBaseUrl,
  ollamaNativeRoot,
  origin,
  PROTOCOL_IDS,
  RESERVED_BODY_KEYS,
  sameOrigin,
  selectProtocol,
  usesNativeTools,
} from './protocol';
export type { BodyMerge, ModelsRequest, SelectContext } from './protocol';
export {
  authHeaderName,
  buildRequestHeaders,
  defaultAuth,
  effectiveAuth,
  FORBIDDEN_HEADER_NAMES,
  skipsRateLimiter,
} from './headers';
export type { HeaderInput, HeaderResult, OmitReason, OmittedHeader } from './headers';

// behaviour without a file (SCHEMA 14.1)
export { correctionField, correctionsFor, learnedNotice } from './selfCorrect';
export type { Correction, CorrectionContext } from './selfCorrect';
