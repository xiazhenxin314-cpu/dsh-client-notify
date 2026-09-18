/**
 * Pure state and event derivation for dsh-client-notify.
 *
 * The browser plugin deliberately keeps this module free of DOM and Cordis
 * imports. Runtime objects are read through the small structural views below:
 * the official client surface and the installed type package do not always
 * advance in lockstep.
 */

/** Structural subset of a session-list row. */
export interface SessionSummaryLike {
  readonly id: string
  readonly displayTitle?: string
  readonly running?: boolean
  readonly origin?: string
  /** ALPHA_5 C13: per-source ownership counts; positive `mainView` marks the main-area session. */
  readonly retainedBy?: Readonly<Record<string, number | undefined>>
}

/** Minimal session-list snapshot consumed by the state machine. */
export interface SessionListView {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, SessionSummaryLike>>
  readonly current: string | undefined
}

/**
 * ALPHA_5 C13 (official 2026-09-15-client-session-references): 0.1.6-alpha.2
 * removed `SessionListState.current`; main-view occupation is a row's positive
 * `retainedBy.mainView` count. Mirrors the official ui-session selection: the
 * first byId row in insertion order whose mainView count is positive.
 */
export function mainViewSessionOf(
  sessions: Pick<SessionListView, 'byId'>,
): string | undefined {
  for (const summary of Object.values(sessions.byId)) {
    if ((summary.retainedBy?.mainView ?? 0) > 0) return summary.id
  }
  return undefined
}

/** A session event-window source as exposed by SessionBinding at runtime. */
export interface SessionEventSourceLike {
  getSnapshot(): { readonly entries?: readonly unknown[] }
}

/** A completed non-subagent run ready for a desktop notification. */
export interface RunFinishedEvent {
  readonly sessionId: string
  readonly displayTitle: string
  /** Monotonic completion-edge id, unique for this tracker lifetime. */
  readonly sequence: number
}

export type PendingInteractionKind = 'approval' | 'plan-review' | 'question' | 'other'

export interface PendingInteractionEvent {
  readonly sessionId: string
  readonly displayTitle: string
  readonly kind: PendingInteractionKind
  /** Stable pending-item key, used to make the desktop notification tag. */
  readonly key: string
}

/** Favicon states, ordered from least to most specific only for readability. */
export type FaviconState = 'idle' | 'working' | 'blocked' | 'done'

/**
 * Track running edges and the current session's unacknowledged completion.
 *
 * A true→false edge is emitted once per run. Subagent rows are still armed so
 * their lifecycle cannot leak into a later ordinary-session notification, but
 * they never emit a finish event and never create the done favicon state.
 */
export class RunningTracker {
  private readonly armed = new Map<string, boolean>()
  private completionSequence = 0
  private currentSessionId: string | undefined
  private pendingDoneSessionId: string | undefined

  get doneSessionId(): string | undefined {
    return this.pendingDoneSessionId
  }

  update(sessions: Pick<SessionListView, 'ids' | 'byId' | 'current'>): RunFinishedEvent[] {
    if (sessions.current !== this.currentSessionId) {
      this.currentSessionId = sessions.current
      this.pendingDoneSessionId = undefined
    }

    const events: RunFinishedEvent[] = []
    const seen = new Set<string>()
    for (const id of sessions.ids) {
      const summary = sessions.byId[id]
      if (summary === undefined) continue
      seen.add(id)

      if (summary.running === true) {
        this.armed.set(id, true)
        if (id === sessions.current) this.pendingDoneSessionId = undefined
        continue
      }

      if (this.armed.get(id) !== true) continue
      this.armed.set(id, false)
      const sequence = ++this.completionSequence
      if (summary.origin === 'subagent') continue

      if (id === sessions.current) this.pendingDoneSessionId = id
      events.push({
        sessionId: id,
        displayTitle: summary.displayTitle ?? id,
        sequence,
      })
    }

    for (const id of [...this.armed.keys()]) {
      if (!seen.has(id)) this.armed.delete(id)
    }
    return events
  }

  /** Clear the current session's done state after user interaction. */
  clearDone(): boolean {
    if (this.pendingDoneSessionId === undefined) return false
    this.pendingDoneSessionId = undefined
    return true
  }
}

/**
 * Suppress a repeated completion notification whose answer is unchanged.
 *
 * A session's running false edge can fire twice for one answer (list re-sync
 * flaps, companion maintenance/compaction bookkeeping after the real turn).
 * Such repeat edges carry no new assistant message, so the per-session
 * identity key recorded at the previous notification matches and the
 * duplicate stays silent. A missing key (event window absent or empty) always
 * notifies, preserving the title-only behavior for sessions whose window was
 * never opened.
 */
export class CompletionDeduplicator {
  private readonly lastKey = new Map<string, string>()

  shouldNotify(sessionId: string, key: string | undefined): boolean {
    if (key === undefined) return true
    const duplicate = this.lastKey.get(sessionId) === key
    this.lastKey.set(sessionId, key)
    return !duplicate
  }
}

/**
 * Emit one event when a session enters a new pending-interaction item.
 *
 * The initial snapshot is treated as the baseline so a page refresh does not
 * repeat a prompt that the user has already seen. A changed pending key is a
 * new question/approval and is surfaced again; removal arms the same session
 * for a future pending item.
 */
export class PendingInteractionTracker {
  private active = new Map<string, string>()
  private initialized = false

  update(
    pending: ReadonlyMap<string, unknown> | undefined,
    sessions: Pick<SessionListView, 'byId'>,
  ): PendingInteractionEvent[] {
    const next = new Map<string, { token: string, kind: PendingInteractionKind, key: string }>()
    for (const [sessionId, value] of pending ?? []) {
      const details = pendingDetails(value)
      next.set(sessionId, details)
    }

    if (!this.initialized) {
      this.active = new Map([...next].map(([id, details]) => [id, details.token]))
      this.initialized = true
      return []
    }

    const events: PendingInteractionEvent[] = []
    for (const [sessionId, details] of next) {
      if (this.active.get(sessionId) === details.token) continue
      events.push({
        sessionId,
        displayTitle: sessions.byId[sessionId]?.displayTitle ?? sessionId,
        kind: details.kind,
        key: details.key,
      })
    }
    this.active = new Map([...next].map(([id, details]) => [id, details.token]))
    return events
  }
}

/** Derive the current-session favicon with the product-defined precedence. */
export function deriveFaviconState(
  sessions: SessionListView,
  pending: ReadonlyMap<string, unknown> | undefined,
  doneSessionId: string | undefined,
): FaviconState {
  const current = sessions.current
  if (current === undefined) return 'idle'
  if (pending?.get(current) !== undefined) return 'blocked'
  if (doneSessionId === current) return 'done'
  if (sessions.byId[current]?.running === true) return 'working'
  return 'idle'
}

/** Trim and cut a notification response preview to 80 characters. */
export function truncatePreview(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return ''
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed
}

export function pendingInteractionLabel(kind: PendingInteractionKind): string {
  switch (kind) {
    case 'approval': return '等待审批'
    case 'plan-review': return '等待确认计划'
    case 'question': return '等待回答问题'
    default: return '等待你的操作'
  }
}

/** Latest assistant answer readable from a session event window. */
export interface ResponseSummary {
  /** Text of the most recent assistant answer (message body or text run). */
  readonly text: string
  /** Seq of the latest complete `assistant/message` event, when one is present. */
  readonly messageSeq: number | undefined
}

/**
 * Read the latest assistant answer from a SessionBinding event source.
 *
 * One pass over the window entries, recognizing every shape the official wire
 * carries (mirrors the trajectory assembly's fallback state): complete
 * `assistant/message` events, packed `chunkrow/text-chunks` history rows, and
 * live `assistant/chunk` text-delta events. Reasoning and tool-call content
 * never becomes the summary text. A turn whose final message has not landed
 * yet degrades to its streaming text run instead of the previous turn's
 * answer. Malformed runtime shapes are ignored; a missing source degrades to
 * an empty summary.
 */
export function readResponseSummary(source: SessionEventSourceLike | undefined): ResponseSummary {
  if (source === undefined) return { text: '', messageSeq: undefined }

  let entries: readonly unknown[] | undefined
  try {
    entries = source.getSnapshot().entries
  } catch {
    return { text: '', messageSeq: undefined }
  }
  if (!Array.isArray(entries)) return { text: '', messageSeq: undefined }

  let latest = ''
  let messageSeq: number | undefined
  let runKey: string | undefined
  let runText = ''
  for (const entry of entries) {
    const record = asRecord(entry)
    const event = asRecord(record?.event)
    if (event === undefined) continue

    if (event.type === 'assistant/message') {
      const data = asRecord(event.data)
      const message = asRecord(data?.message)
      const content = message?.content
      if (Array.isArray(content)) {
        const text = content
          .map(block => {
            const blockRecord = asRecord(block)
            return blockRecord?.type === 'text' && typeof blockRecord.text === 'string'
              ? blockRecord.text
              : ''
          })
          .join('')
        if (text.trim() !== '') latest = text
        const seq = event.seq
        if (typeof seq === 'number' && Number.isSafeInteger(seq)) messageSeq = seq
      }
      runKey = undefined
      continue
    }

    if (event.type === 'chunkrow/text-chunks') {
      const data = asRecord(event.data)
      const texts = data?.texts
      if (Array.isArray(texts)) {
        const text = texts.map(fragment => typeof fragment === 'string' ? fragment : '').join('')
        if (text.trim() !== '') latest = text
      }
      runKey = undefined
      continue
    }

    if (event.type === 'assistant/chunk') {
      const data = asRecord(event.data)
      const chunk = asRecord(data?.chunk)
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        const key = `${data?.turn}|${data?.step}|${chunk.index}`
        if (key !== runKey) {
          runKey = key
          runText = ''
        }
        runText += chunk.text
        if (runText.trim() !== '') latest = runText
      } else {
        runKey = undefined
      }
      continue
    }

    runKey = undefined
  }
  return { text: latest.trim(), messageSeq }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function pendingDetails(value: unknown): {
  token: string
  kind: PendingInteractionKind
  key: string
} {
  const record = asRecord(value)
  const kind = record?.kind === 'approval' || record?.kind === 'plan-review' || record?.kind === 'question'
    ? record.kind
    : 'other'
  const rawKey = record?.key
  const key = typeof rawKey === 'string' || typeof rawKey === 'number'
    ? String(rawKey)
    : kind
  return { token: `${kind}:${key}`, kind, key }
}
