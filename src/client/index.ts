/**
 * Xiaoxia session-notify plugin, browser half.
 *
 * DSH client plugin (dsh.client, web). Completion notifications and the
 * current-session favicon are driven by public runtime snapshots:
 *
 *  (a) a desktop notification whenever a non-subagent session finishes;
 *  (b) a desktop notification whenever a session enters a pending interaction;
 *  (c) a four-state favicon for the current session (idle/working/blocked/done).
 *
 * Structural access everywhere: the runtime service shapes are versioned
 * independently of the devDependency type build (pitfall: "types lie"), so
 * every optional surface degrades silently instead of throwing.
 */
import type { Context } from '@deepseek-ai/cordis'
// Augment ctx.sessions: the client Session object layer (list/binding/eventSource).
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// Augment ctx.uiSession: the unified per-session status map (pendingInteraction).
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { installFavicon } from './favicon.ts'
import {
  armPermissionPreRequest,
  pushNotification,
} from './notify.ts'
import {
  CompletionDeduplicator,
  deriveFaviconState,
  mainViewSessionOf,
  pendingInteractionLabel,
  PendingInteractionTracker,
  readResponseSummary,
  RunningTracker,
  truncatePreview,
  type SessionListView,
  type SessionEventSourceLike,
} from './state-machine.ts'

/** Required services (cordis fiber inject). */
export const inject = ['sessions', 'uiSession']

const TAG = 'xiaoxia-client-notify: reconcile'

/**
 * Delay between a completion edge and its notification. The session list and
 * the event window travel on independent streams, so the final answer often
 * lands a beat after the running edge; the wait lets the window catch up
 * before the body is read. A second edge for the same run within the wait
 * replaces the pending notification instead of doubling it.
 */
const COMPLETION_DEBOUNCE_MS = 400

/** Structural view of the ui-session pending map. */
interface PendingMapLike {
  getSnapshot(): ReadonlyMap<string, unknown>
  subscribe(listener: () => void): () => void
}

/** ALPHA_5 C13: the unified ui-session status map (same observable protocol). */
interface StatusMapLike {
  getSnapshot(): ReadonlyMap<string, unknown>
  subscribe(listener: () => void): () => void
}

interface UiSessionLike {
  sessionStatus?: StatusMapLike
}

function silentPendingMap(): PendingMapLike {
  return { getSnapshot: () => new Map(), subscribe: () => () => {} }
}

/** Runtime binding feed. `eventSource` is absent from some installed d.ts files. */
interface BindingLike {
  readonly eventSource?: SessionEventSourceLike & {
    subscribe?: (listener: () => void) => () => void
  }
}

function eventSourceOf(ctx: Context, sessionId: string): BindingLike['eventSource'] {
  try {
    const sessions = ctx.sessions as unknown as {
      binding?: (id: string) => BindingLike | undefined
    }
    return sessions.binding?.(sessionId)?.eventSource
  } catch {
    return undefined
  }
}

function pendingSnapshotOf(pending: PendingMapLike): ReadonlyMap<string, unknown> {
  try {
    return pending.getSnapshot()
  } catch {
    return new Map()
  }
}

/**
 * ALPHA_5 C13 (official 2026-09-15-client-session-references): 0.1.6-alpha.2
 * folded the `uiSession.pendingInteractions` observable into the unified
 * `sessionStatus` source. Project each status entry back to its pending
 * interaction so downstream trackers keep reading a sessionId → pending map;
 * entries without a pending interaction are dropped (absence means none),
 * preserving the old observable's semantics.
 */
function projectPendingMap(status: StatusMapLike): PendingMapLike {
  return {
    getSnapshot: () => {
      const projected = new Map<string, unknown>()
      for (const [sessionId, entry] of pendingSnapshotOf(status)) {
        if (entry === null || typeof entry !== 'object') continue
        const interaction = (entry as { pendingInteraction?: unknown }).pendingInteraction
        if (interaction !== undefined && interaction !== null) projected.set(sessionId, interaction)
      }
      return projected
    },
    subscribe: (listener) => status.subscribe(listener),
  }
}

/**
 * Read the injected ui-session pending map (ALPHA_5 C13: projected from the
 * unified `sessionStatus` source). The narrow fallback keeps a malformed or
 * unready assembly from taking down the page, while the hard `uiSession`
 * dependency above prevents the normal startup race that used to permanently
 * bind this plugin to an empty silent map.
 */
function pendingMapOf(ctx: Context): PendingMapLike {
  try {
    const uiSession = (ctx as unknown as { uiSession?: UiSessionLike }).uiSession
    const status = uiSession?.sessionStatus
    return status === undefined ? silentPendingMap() : projectPendingMap(status)
  } catch {
    return silentPendingMap()
  }
}

/**
 * Client plugin body: subscribe to public session signals, publish completion
 * notifications, and reconcile the current-session favicon.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const favicon = installFavicon()
    const offPreRequest = armPermissionPreRequest()
    const tracker = new RunningTracker()
    const pendingTracker = new PendingInteractionTracker()
    const dedupe = new CompletionDeduplicator()
    const pending = pendingMapOf(ctx)
    const pendingCompletion = new Map<string, ReturnType<typeof setTimeout>>()

    const snapshot = (): SessionListView => {
      const view = ctx.sessions.list.getSnapshot() as unknown as SessionListView
      // ALPHA_5 C13: 0.1.6-alpha.2 dropped `current` from the runtime snapshot;
      // the main-view session is derived from the row ownership counts instead.
      return { ...view, current: mainViewSessionOf(view) }
    }

    const notifyCompletion = (
      sessionId: string,
      displayTitle: string,
      tag: string,
    ): void => {
      pendingCompletion.delete(sessionId)
      const summary = readResponseSummary(eventSourceOf(ctx, sessionId))
      // Identity: message seq when present, else the answer text. A missing
      // key (window never opened) always notifies, title-only.
      const key = summary.messageSeq !== undefined
        ? `seq:${summary.messageSeq}`
        : summary.text !== '' ? `text:${summary.text}` : undefined
      if (!dedupe.shouldNotify(sessionId, key)) return
      const preview = truncatePreview(summary.text)
      const body = preview.length > 0
        ? `${displayTitle}\n${preview}`
        : displayTitle
      pushNotification(tag, '深度求索完成', body)
    }

    let scheduled = false
    const reconcile = (): void => {
      scheduled = false
      const view = snapshot()
      const pendingSnapshot = pendingSnapshotOf(pending)

      for (const event of tracker.update(view)) {
        const existing = pendingCompletion.get(event.sessionId)
        if (existing !== undefined) clearTimeout(existing)
        pendingCompletion.set(event.sessionId, setTimeout((): void => {
          notifyCompletion(event.sessionId, event.displayTitle, `dsh-notify-done-${event.sessionId}-${event.sequence}`)
        }, COMPLETION_DEBOUNCE_MS))
      }

      for (const event of pendingTracker.update(pendingSnapshot, view)) {
        pushNotification(
          `dsh-notify-blocked-${event.sessionId}-${event.kind}-${encodeURIComponent(event.key)}`,
          '深度求索需要你的操作',
          `${event.displayTitle}\n${pendingInteractionLabel(event.kind)}`,
        )
      }

      favicon.setState(deriveFaviconState(view, pendingSnapshot, tracker.doneSessionId))
    }

    const schedule = (): void => {
      if (scheduled) return
      scheduled = true
      if (typeof queueMicrotask === 'function') queueMicrotask(reconcile)
      else setTimeout(reconcile, 0)
    }

    const clearDoneOnInteraction = (): void => {
      if (tracker.clearDone()) schedule()
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('pointerdown', clearDoneOnInteraction, true)
      document.addEventListener('keydown', clearDoneOnInteraction, true)
    }

    const offSessions = ctx.sessions.list.subscribe(schedule)
    const offPending = pending.subscribe(schedule)

    // The first pass arms already-running sessions but never emits a finish.
    reconcile()

    return () => {
      offSessions()
      offPending()
      for (const handle of pendingCompletion.values()) clearTimeout(handle)
      pendingCompletion.clear()
      if (typeof document !== 'undefined') {
        document.removeEventListener('pointerdown', clearDoneOnInteraction, true)
        document.removeEventListener('keydown', clearDoneOnInteraction, true)
      }
      offPreRequest()
      favicon.dispose()
    }
  }, TAG)
}
