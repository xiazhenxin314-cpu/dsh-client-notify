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
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { installFavicon } from './favicon.ts'
import {
  armPermissionPreRequest,
  pushNotification,
} from './notify.ts'
import {
  deriveFaviconState,
  pendingInteractionLabel,
  PendingInteractionTracker,
  responseTextFromEventSource,
  RunningTracker,
  truncatePreview,
  type SessionListView,
  type SessionEventSourceLike,
} from './state-machine.ts'

/** Required services (cordis fiber inject). */
export const inject = ['sessions', 'uiSession']

const TAG = 'xiaoxia-client-notify: reconcile'

/** Structural view of the ui-session pending map. */
interface PendingMapLike {
  getSnapshot(): ReadonlyMap<string, unknown>
  subscribe(listener: () => void): () => void
}

interface UiSessionLike {
  pendingInteractions?: PendingMapLike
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

function eventSourceOf(ctx: ClientContext, sessionId: string): BindingLike['eventSource'] {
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

function responseOf(ctx: ClientContext, sessionId: string): string {
  return responseTextFromEventSource(eventSourceOf(ctx, sessionId))
}

/**
 * Read the injected ui-session pending map. The narrow fallback keeps a
 * malformed/legacy assembly from taking down the page, while the hard
 * `uiSession` dependency above prevents the normal startup race that used to
 * permanently bind this plugin to an empty silent map.
 */
function pendingMapOf(ctx: ClientContext): PendingMapLike {
  try {
    const uiSession = (ctx as unknown as { uiSession?: UiSessionLike }).uiSession
    return uiSession?.pendingInteractions ?? silentPendingMap()
  } catch {
    return silentPendingMap()
  }
}

/**
 * Client plugin body: subscribe to public session signals, publish completion
 * notifications, and reconcile the current-session favicon.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    const favicon = installFavicon()
    const offPreRequest = armPermissionPreRequest()
    const tracker = new RunningTracker()
    const pendingTracker = new PendingInteractionTracker()
    const pending = pendingMapOf(ctx)
    const responseCache = new Map<string, string>()
    let offCurrentEventSource: (() => void) | undefined
    let currentEventSourceId: string | undefined

    const snapshot = (): SessionListView => (
      ctx.sessions.list.getSnapshot() as unknown as SessionListView
    )

    const bindCurrentEventSource = (sessionId: string | undefined): void => {
      if (sessionId === currentEventSourceId) return
      offCurrentEventSource?.()
      offCurrentEventSource = undefined
      currentEventSourceId = sessionId
      if (sessionId === undefined) return

      const source = eventSourceOf(ctx, sessionId)
      if (source === undefined) return
      const refreshResponse = (): void => {
        responseCache.set(sessionId, responseTextFromEventSource(source))
      }
      refreshResponse()
      if (typeof source.subscribe === 'function') {
        try {
          offCurrentEventSource = source.subscribe(refreshResponse)
        } catch {
          // A binding may be torn down between lookup and subscription.
          offCurrentEventSource = undefined
        }
      }
    }

    let scheduled = false
    const reconcile = (): void => {
      scheduled = false
      const view = snapshot()
      const pendingSnapshot = pendingSnapshotOf(pending)

      for (const event of tracker.update(view, pendingSnapshot)) {
        const response = responseCache.has(event.sessionId)
          ? responseCache.get(event.sessionId) ?? ''
          : responseOf(ctx, event.sessionId)
        const preview = truncatePreview(response)
        const body = preview.length > 0
          ? `${event.displayTitle}\n${preview}`
          : event.displayTitle
        pushNotification(
          `dsh-notify-done-${event.sessionId}-${event.sequence}`,
          '深度求索完成',
          body,
        )
      }

      for (const event of pendingTracker.update(pendingSnapshot, view)) {
        pushNotification(
          `dsh-notify-blocked-${event.sessionId}-${event.kind}-${encodeURIComponent(event.key)}`,
          '深度求索需要你的操作',
          `${event.displayTitle}\n${pendingInteractionLabel(event.kind)}`,
        )
      }

      favicon.setState(deriveFaviconState(view, pendingSnapshot, tracker.doneSessionId))
      bindCurrentEventSource(view.current)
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
      offCurrentEventSource?.()
      if (typeof document !== 'undefined') {
        document.removeEventListener('pointerdown', clearDoneOnInteraction, true)
        document.removeEventListener('keydown', clearDoneOnInteraction, true)
      }
      offPreRequest()
      favicon.dispose()
    }
  }, TAG)
}
