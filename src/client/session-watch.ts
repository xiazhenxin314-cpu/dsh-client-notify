/**
 * Pure derivation for the session-notify plugin — no DOM, no runtime imports.
 *
 * Three public signals drive everything (source-code verified against the
 * official session-controller client half):
 *
 *  - `SessionSummary.running` — the blue "ongoing" dot. A true→false
 *    transition means the model finished its current round of work.
 *  - pending interaction — the amber "waiting" dot. Runtime source since
 *    alpha.2 is the ui-session pending map (`ctx.uiSession.pendingInteractions`);
 *    the `SessionSummary.pendingInteraction` field remains as a fallback.
 *  - the session snapshot (`binding.session`, an ObservableSnapshot) — its
 *    `pendingSubmissions` list gains one entry synchronously per user
 *    submission (`beginSubmission`), carrying a stable `requestId` and the
 *    raw submission `text`: the send-receipt signal.
 */

/** Structural subset of `SessionSummary` (version-tolerant). */
export interface SessionSummaryLike {
  readonly id: string
  readonly displayTitle?: string
  readonly running?: boolean
  readonly pendingInteraction?: unknown
  readonly origin?: string
}

/** Minimal view of the sessions list snapshot the plugin consumes. */
export interface SessionListView {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, SessionSummaryLike>>
  readonly current: string | undefined
}

/** One finished run of a session, ready to be surfaced. */
export interface RunFinishedEvent {
  readonly sessionId: string
  readonly displayTitle: string
  /** 'waiting' — a user interaction is pending; 'done' — plain completion. */
  readonly kind: 'waiting' | 'done'
}

/**
 * Track per-session running transitions and emit at most one finish event per
 * run. Sessions already running when first observed are armed: their next
 * true→false transition still notifies (the user may be waiting on another
 * session). Disappearing sessions are forgotten.
 */
export class RunningTracker {
  private readonly armed = new Map<string, boolean>()

  /**
   * Consume one snapshot of the sessions list.
   * @param sessions - the new list snapshot (byId/ids).
   * @param pending - ui-session pending map (session id → pending record);
   *   absent map degrades all finishes to plain 'done'.
   */
  update(
    sessions: Pick<SessionListView, 'ids' | 'byId'>,
    pending: ReadonlyMap<string, unknown> | undefined,
  ): RunFinishedEvent[] {
    const events: RunFinishedEvent[] = []
    const seen = new Set<string>()
    for (const id of sessions.ids) {
      const summary = sessions.byId[id]
      if (summary === undefined) continue
      seen.add(id)
      if (summary.running === true) {
        this.armed.set(id, true)
        continue
      }
      if (this.armed.get(id) !== true) continue
      this.armed.set(id, false)
      const waiting = pending !== undefined && pending.get(id) !== undefined
        || summary.pendingInteraction !== undefined
      events.push({
        sessionId: id,
        displayTitle: summary.displayTitle ?? id,
        kind: waiting ? 'waiting' : 'done',
      })
    }
    for (const id of [...this.armed.keys()]) {
      if (!seen.has(id)) this.armed.delete(id)
    }
    return events
  }
}

/**
 * One pending (in-flight) user submission as exposed on the session
 * snapshot. `requestId` is the dedup key; `text` is the raw submission text.
 */
export interface PendingSubmissionLike {
  readonly requestId: string
  readonly placement?: string
  readonly text?: string
}

/** Trim and cut a submission preview to 80 characters. */
export function truncatePreview(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return ''
  return trimmed.length > 80 ? `${trimmed.slice(0, 79)}…` : trimmed
}

/** The badge state shown for the current session. */
export type BadgeState = 'working' | 'waiting' | 'idle'

/**
 * Derive the top-bar badge state for the current session. Waiting (a pending
 * user interaction) outranks working, mirroring the official
 * `sessionStatuses()` precedence; no current session means idle.
 */
export function deriveBadgeState(
  sessions: SessionListView,
  pending: ReadonlyMap<string, unknown> | undefined,
): BadgeState {
  const current = sessions.current
  if (current === undefined) return 'idle'
  if (pending !== undefined && pending.get(current) !== undefined) return 'waiting'
  const summary = sessions.byId[current]
  if (summary === undefined) return 'idle'
  if (summary.pendingInteraction !== undefined) return 'waiting'
  if (summary.running === true) return 'working'
  return 'idle'
}
