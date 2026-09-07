/**
 * Xiaoxia session-notify plugin, browser half.
 *
 * DSH client plugin (dsh.client, web). Three behaviors, all driven by the
 * public runtime snapshots (see docs/20260906-notify-design.md):
 *
 *  (a) a desktop notification when the current round of model work finishes
 *      in any session (running true→false, one notification per run; the
 *      tab stays in the background — in the foreground it degrades to an
 *      in-page toast);
 *  (b) a desktop send receipt when the user sends a message in the current
 *      session (`user/message` with `source.kind === 'user'` on the session
 *      event feed — synthetic injects are excluded);
 *  (c) a fixed top-right badge mirroring the current session's state
 *      (working = spinning ring, waiting = breathing amber dot), honoring
 *      prefers-reduced-motion.
 *
 * Structural access everywhere: the runtime service shapes are versioned
 * independently of the devDependency type build (pitfall: "types lie"), so
 * every optional surface degrades silently instead of throwing.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { installBadge, type BadgeHandle } from './badge.ts'
import {
  armPermissionPreRequest,
  pageHidden,
  pushNotification,
  showToast,
} from './notify.ts'
import {
  deriveBadgeState,
  RunningTracker,
  truncatePreview,
  type PendingSubmissionLike,
  type SessionListView,
} from './session-watch.ts'

/** Required services (cordis fiber inject). `sessions` is the only hard one. */
export const inject = ['sessions']

const TAG = 'xiaoxia-client-notify: reconcile'

/** Structural view of the ui-session pending map (optional surface). */
interface PendingMapLike {
  getSnapshot(): ReadonlyMap<string, unknown>
  subscribe(listener: () => void): () => void
}

/** Structural view of the session snapshot store (ObservableSnapshot). */
interface SessionStoreLike {
  getSnapshot(): { readonly pendingSubmissions?: readonly PendingSubmissionLike[] }
  subscribe(listener: () => void): () => void
}

function silentPendingMap(): PendingMapLike {
  return { getSnapshot: () => new Map(), subscribe: () => () => {} }
}

/**
 * Read the ui-session pending map without hard-failing on its absence.
 * Soft-read via ctx.get: bare `ctx.uiSession` property access on the cordis
 * context throws "without inject" when the service is not injected
 * (runtime-loading gate 3), which would fail the whole client boot.
 */
function pendingMapOf(ctx: ClientContext): PendingMapLike {
  const uiSession = (ctx as unknown as { get?: (name: string) => unknown }).get?.('uiSession') as
    | { pendingInteractions?: PendingMapLike }
    | undefined
  return uiSession?.pendingInteractions ?? silentPendingMap()
}

/** Read one session's snapshot store without hard-failing on its absence. */
function sessionStoreOf(ctx: ClientContext, sessionId: string): SessionStoreLike | undefined {
  try {
    const sessions = ctx.sessions as unknown as {
      binding?: (id: string) => { session?: SessionStoreLike } | undefined
    }
    return sessions.binding?.(sessionId)?.session
  } catch {
    return undefined
  }
}

/**
 * Client plugin body: install the badge + toast styles, subscribe to the
 * sessions list (and the optional pending map), rebind the event feed on
 * current-session switches, and notify on the derived transitions.
 * @param ctx - client root context.
 */export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    const badge: BadgeHandle = installBadge()
    const offPreRequest = armPermissionPreRequest()

    const tracker = new RunningTracker()
    const pending = pendingMapOf(ctx)

    const snapshot = (): SessionListView => {
      const list = ctx.sessions.list.getSnapshot() as unknown as SessionListView
      return list
    }

    // (a)+(c): list/pending changes feed the tracker and the badge.
    let scheduled = false
    const reconcile = (): void => {
      scheduled = false
      const view = snapshot()
      const pendingSnapshot = pending.getSnapshot()

      for (const event of tracker.update(view, pendingSnapshot)) {
        if (event.kind === 'waiting') {
          const body = '会话等待您的操作（批准 / 查看计划 / 回答问题）'
          if (pageHidden()) {
            pushNotification(`dsh-notify-waiting-${event.sessionId}`, event.displayTitle, body, 'waiting')
          } else {
            showToast(event.displayTitle, body, 'waiting')
          }
        } else {
          const body = '模型已完成回复'
          if (pageHidden()) {
            pushNotification(`dsh-notify-done-${event.sessionId}`, event.displayTitle, body)
          } else {
            showToast(event.displayTitle, body)
          }
        }
      }

      const state = deriveBadgeState(view, pendingSnapshot)
      const label = state === 'working'
        ? '当前会话模型工作中'
        : state === 'waiting' ? '当前会话等待您的操作' : undefined
      badge.setState(state, label)

      rebindEventSource(view.current)
    }
    const schedule = (): void => {
      if (scheduled) return
      scheduled = true
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reconcile)
      else setTimeout(reconcile, 0)
    }

    // (b): follow the current session's snapshot store; every new pending
    // submission (a user prompt accepted for delivery) triggers the send
    // receipt. requestId dedups; submissions already present at bind time
    // are treated as history. Absent stores (very old runtimes, binding
    // gaps) just disable (b).
    const seenSubmissionIds = new Set<string>()
    let offFeed: (() => void) | undefined
    let feedSessionId: string | undefined
    let feedRetry: ReturnType<typeof setTimeout> | undefined
    const bindStore = (sessionId: string, store: SessionStoreLike): void => {
      const onSnapshot = (): void => {
        let submissions: readonly PendingSubmissionLike[] | undefined
        try {
          submissions = store.getSnapshot().pendingSubmissions
        } catch {
          return
        }
        for (const submission of submissions ?? []) {
          if (submission.requestId === undefined || seenSubmissionIds.has(submission.requestId)) continue
          seenSubmissionIds.add(submission.requestId)
          const view = snapshot()
          const title = view.byId[sessionId]?.displayTitle ?? sessionId
          const preview = truncatePreview(submission.text ?? '')
          const used = pushNotification(
            `dsh-notify-sent-${sessionId}`,
            '消息已发送',
            preview.length > 0 ? `${title} — 模型开始处理：${preview}` : `${title} — 模型开始处理`,
          )
          if (used === 'suppressed') break
        }
      }
      offFeed = store.subscribe(onSnapshot)
      // Mark the bind-time submissions as seen without notifying them.
      for (const submission of store.getSnapshot().pendingSubmissions ?? []) {
        if (submission.requestId !== undefined) seenSubmissionIds.add(submission.requestId)
      }
    }
    const rebindEventSource = (current: string | undefined): void => {
      if (current === feedSessionId) return
      offFeed?.()
      offFeed = undefined
      clearTimeout(feedRetry)
      feedRetry = undefined
      feedSessionId = current
      if (current === undefined) return
      const store = sessionStoreOf(ctx, current)
      if (store === undefined) {
        // A fresh session's binding may not be resolvable yet (scope minted
        // async); retry once shortly so the first submit is not missed.
        feedRetry = setTimeout(() => {
          feedRetry = undefined
          if (feedSessionId !== current || offFeed !== undefined) return
          const retryStore = sessionStoreOf(ctx, current)
          if (retryStore !== undefined) {
            console.debug('[xiaoxia-client-notify] session store bound (retry)', current)
            bindStore(current, retryStore)
          } else {
            console.debug('[xiaoxia-client-notify] session store unavailable, (b) disabled for', current)
          }
        }, 1000)
        return
      }
      console.debug('[xiaoxia-client-notify] session store bound', current)
      bindStore(current, store)
    }

    const offSessions = ctx.sessions.list.subscribe(schedule)
    const offPending = pending.subscribe(schedule)

    // First pass: mount the badge with the right state (no notifications for
    // the initial snapshot — the tracker arms already-running sessions only).
    reconcile()

    return () => {
      offSessions()
      offPending()
      offFeed?.()
      clearTimeout(feedRetry)
      offPreRequest()
      badge.dispose()
    }
  }, TAG)
}
