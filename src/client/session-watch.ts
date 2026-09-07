/**
 * Compatibility entry for the first implementation's module name.
 * New code lives in state-machine.ts; keeping this re-export avoids breaking
 * local consumers that imported the pure helpers during development.
 */
export {
  deriveFaviconState,
  pendingInteractionLabel,
  responseTextFromEventSource,
  PendingInteractionTracker,
  RunningTracker,
  truncatePreview,
} from './state-machine.ts'
export type {
  FaviconState,
  PendingInteractionEvent,
  PendingInteractionKind,
  RunFinishedEvent,
  SessionEventSourceLike,
  SessionListView,
  SessionSummaryLike,
} from './state-machine.ts'
