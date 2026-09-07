import { describe, expect, it } from 'vitest'
import {
  deriveBadgeState,
  RunningTracker,
  truncatePreview,
  type SessionListView,
} from '../src/client/session-watch.ts'

const view = (partial: Partial<SessionListView>): SessionListView => ({
  ids: partial.ids ?? [],
  byId: partial.byId ?? {},
  current: partial.current,
})

describe('RunningTracker', () => {
  it('does not notify for sessions that never ran', () => {
    const tracker = new RunningTracker()
    const events = tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: false } } },
      undefined,
    )
    expect(events).toEqual([])
  })

  it('emits exactly one done event per run and re-arms', () => {
    const tracker = new RunningTracker()
    const summary = (running: boolean) => ({ id: 'a', displayTitle: 'Alpha', running })
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) } }, undefined)).toEqual([])
    const first = tracker.update({ ids: ['a'], byId: { a: summary(false) } }, undefined)
    expect(first).toEqual([{ sessionId: 'a', displayTitle: 'Alpha', kind: 'done' }])
    // Idling snapshots produce nothing more.
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) } }, undefined)).toEqual([])
    // Second run notifies again.
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) } }, undefined)).toEqual([])
    const second = tracker.update({ ids: ['a'], byId: { a: summary(false) } }, undefined)
    expect(second).toEqual([{ sessionId: 'a', displayTitle: 'Alpha', kind: 'done' }])
  })

  it('arms sessions that are already running on first sight', () => {
    const tracker = new RunningTracker()
    expect(tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: true } } },
      undefined,
    )).toEqual([])
    const events = tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: false } } },
      undefined,
    )
    expect(events).toEqual([{ sessionId: 'a', displayTitle: 'a', kind: 'done' }])
  })

  it('reports waiting when the pending map holds the session', () => {
    const tracker = new RunningTracker()
    expect(tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: true } } },
      undefined,
    )).toEqual([])
    const events = tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: false } } },
      new Map([['a', { kind: 'approval' }]]),
    )
    expect(events).toEqual([{ sessionId: 'a', displayTitle: 'a', kind: 'waiting' }])
  })

  it('falls back to the summary pendingInteraction field', () => {
    const tracker = new RunningTracker()
    tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: true } } },
      new Map(),
    )
    const events = tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: false, pendingInteraction: { kind: 'question' } } } },
      new Map(),
    )
    expect(events[0]?.kind).toBe('waiting')
  })

  it('forgets sessions that disappeared', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['a', 'b'], byId: { a: { id: 'a', running: true }, b: { id: 'b', running: true } } }, undefined)
    const events = tracker.update(
      { ids: ['b'], byId: { b: { id: 'b', running: false } } },
      undefined,
    )
    expect(events.map((event) => event.sessionId)).toEqual(['b'])
  })
})

describe('truncatePreview', () => {
  it('trims and passes through short texts', () => {
    expect(truncatePreview('  帮我看看这个报错  ')).toBe('帮我看看这个报错')
  })

  it('cuts long prompts to 80 chars', () => {
    expect(truncatePreview('x'.repeat(200)).length).toBe(80)
  })

  it('returns empty for blank texts', () => {
    expect(truncatePreview('   ')).toBe('')
  })
})

describe('deriveBadgeState', () => {
  it('is idle without a current session', () => {
    expect(deriveBadgeState(view({ ids: ['a'], byId: { a: { id: 'a', running: true } } }), undefined)).toBe('idle')
  })

  it('shows working for a running current session', () => {
    const state = view({
      ids: ['a'],
      byId: { a: { id: 'a', running: true } },
      current: 'a',
    })
    expect(deriveBadgeState(state, new Map())).toBe('working')
  })

  it('waiting outranks working (official precedence)', () => {
    const state = view({
      ids: ['a'],
      byId: { a: { id: 'a', running: true } },
      current: 'a',
    })
    expect(deriveBadgeState(state, new Map([['a', { kind: 'approval' }]]))).toBe('waiting')
  })

  it('falls back to the summary pendingInteraction field', () => {
    const state = view({
      ids: ['a'],
      byId: { a: { id: 'a', running: true, pendingInteraction: { kind: 'question' } } },
      current: 'a',
    })
    expect(deriveBadgeState(state, new Map())).toBe('waiting')
  })

  it('is idle when the current session is neither running nor pending', () => {
    const state = view({
      ids: ['a'],
      byId: { a: { id: 'a', running: false } },
      current: 'a',
    })
    expect(deriveBadgeState(state, new Map())).toBe('idle')
  })
})
