import { describe, expect, it } from 'vitest'
import { inject } from '../src/client/index.ts'
import {
  deriveFaviconState,
  pendingInteractionLabel,
  PendingInteractionTracker,
  responseTextFromEventSource,
  RunningTracker,
  truncatePreview,
  type SessionListView,
} from '../src/client/state-machine.ts'

describe('client dependency contract', () => {
  it('waits for the ui-session pending-interaction service', () => {
    expect(inject).toEqual(['sessions', 'uiSession'])
  })
})

const view = (partial: Partial<SessionListView>): SessionListView => ({
  ids: partial.ids ?? [],
  byId: partial.byId ?? {},
  current: partial.current,
})

describe('RunningTracker', () => {
  it('does not notify for sessions that never ran', () => {
    const tracker = new RunningTracker()
    expect(tracker.update(
      { ids: ['a'], byId: { a: { id: 'a', running: false } }, current: 'a' },
      undefined,
    )).toEqual([])
  })

  it('emits exactly one event per ordinary-session run and re-arms', () => {
    const tracker = new RunningTracker()
    const summary = (running: boolean) => ({ id: 'a', displayTitle: 'Alpha', running })
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' }, undefined)).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' }, undefined)).toEqual([
      { sessionId: 'a', displayTitle: 'Alpha', sequence: 1 },
    ])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' }, undefined)).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' }, undefined)).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' }, undefined)).toEqual([
      { sessionId: 'a', displayTitle: 'Alpha', sequence: 2 },
    ])
  })

  it('assigns a new completion sequence to each completed run', () => {
    const tracker = new RunningTracker()
    const summary = (running: boolean) => ({ id: 'a', displayTitle: 'Alpha', running })
    tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' }, undefined)
    const first = tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' }, undefined)
    tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' }, undefined)
    const second = tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' }, undefined)
    expect(first[0]?.sequence).toBe(1)
    expect(second[0]?.sequence).toBe(2)
    expect(first[0]?.sequence).not.toBe(second[0]?.sequence)
  })

  it('excludes subagent completion events', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['child'], byId: { child: { id: 'child', origin: 'subagent', running: true } }, current: 'child' }, undefined)
    expect(tracker.update(
      { ids: ['child'], byId: { child: { id: 'child', origin: 'subagent', running: false } }, current: 'child' },
      undefined,
    )).toEqual([])
    expect(tracker.doneSessionId).toBeUndefined()
  })

  it('keeps current completion done until user interaction', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['a'], byId: { a: { id: 'a', running: true } }, current: 'a' }, undefined)
    tracker.update({ ids: ['a'], byId: { a: { id: 'a', running: false } }, current: 'a' }, undefined)
    expect(tracker.doneSessionId).toBe('a')
    expect(tracker.clearDone()).toBe(true)
    expect(tracker.clearDone()).toBe(false)
    expect(tracker.doneSessionId).toBeUndefined()
  })

  it('clears done when current session changes or starts running again', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: true }, b: { id: 'b', running: false },
    }, current: 'a' }, undefined)
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: false }, b: { id: 'b', running: false },
    }, current: 'a' }, undefined)
    expect(tracker.doneSessionId).toBe('a')
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: false }, b: { id: 'b', running: false },
    }, current: 'b' }, undefined)
    expect(tracker.doneSessionId).toBeUndefined()
  })
})

describe('deriveFaviconState', () => {
  it('uses blocked > done > working > idle precedence', () => {
    const sessions = view({
      ids: ['a'],
      byId: { a: { id: 'a', running: true } },
      current: 'a',
    })
    expect(deriveFaviconState(sessions, undefined, undefined)).toBe('working')
    expect(deriveFaviconState(sessions, undefined, 'a')).toBe('done')
    expect(deriveFaviconState(sessions, new Map([['a', { kind: 'approval' }]]), 'a')).toBe('blocked')
    expect(deriveFaviconState({ ...sessions, current: undefined }, undefined, 'a')).toBe('idle')
  })

  it('treats a non-running, non-pending current session as idle', () => {
    expect(deriveFaviconState(view({
      ids: ['a'], byId: { a: { id: 'a', running: false } }, current: 'a',
    }), new Map(), undefined)).toBe('idle')
  })
})

describe('PendingInteractionTracker', () => {
  it('notifies once on entry, again for a new pending key, and not on refresh', () => {
    const tracker = new PendingInteractionTracker()
    const sessions = view({
      ids: ['a', 'b'],
      byId: {
        a: { id: 'a', displayTitle: 'Alpha' },
        b: { id: 'b', displayTitle: 'Beta' },
      },
      current: 'a',
    })
    tracker.update(new Map(), sessions)
    const first = new Map([['a', { key: 'approval-1', kind: 'approval' }]])
    expect(tracker.update(first, sessions)).toEqual([{
      sessionId: 'a', displayTitle: 'Alpha', kind: 'approval', key: 'approval-1',
    }])
    expect(tracker.update(first, sessions)).toEqual([])

    const question = new Map([['a', { key: 'question-1', kind: 'question' }]])
    expect(tracker.update(question, sessions)).toEqual([{
      sessionId: 'a', displayTitle: 'Alpha', kind: 'question', key: 'question-1',
    }])
    expect(tracker.update(question, sessions)).toEqual([])
  })

  it('re-arms after removal and covers non-current sessions', () => {
    const tracker = new PendingInteractionTracker()
    const sessions = view({
      ids: ['a', 'b'],
      byId: { a: { id: 'a' }, b: { id: 'b', displayTitle: 'Beta' } },
      current: 'a',
    })
    tracker.update(new Map(), sessions)
    expect(tracker.update(
      new Map([['b', { key: 'plan-1', kind: 'plan-review' }]]),
      sessions,
    )).toEqual([{
      sessionId: 'b', displayTitle: 'Beta', kind: 'plan-review', key: 'plan-1',
    }])
    expect(tracker.update(new Map(), sessions)).toEqual([])
    expect(tracker.update(
      new Map([['b', { key: 'approval-2', kind: 'approval' }]]),
      sessions,
    )).toHaveLength(1)
  })

  it('uses stable fallback details for malformed pending records', () => {
    const tracker = new PendingInteractionTracker()
    const sessions = view({ ids: ['a'], byId: { a: { id: 'a' } }, current: 'a' })
    tracker.update(new Map(), sessions)
    expect(tracker.update(new Map([['a', null]]), sessions)[0]).toMatchObject({
      sessionId: 'a', kind: 'other', key: 'other',
    })
    expect(pendingInteractionLabel('approval')).toBe('等待审批')
    expect(pendingInteractionLabel('plan-review')).toBe('等待确认计划')
    expect(pendingInteractionLabel('question')).toBe('等待回答问题')
  })
})

describe('truncatePreview', () => {
  it('trims short text and uses three ASCII dots at the limit', () => {
    expect(truncatePreview('  已完成  ')).toBe('已完成')
    expect(truncatePreview('x'.repeat(200))).toBe(`${'x'.repeat(77)}...`)
    expect(truncatePreview('x'.repeat(200))).toHaveLength(80)
  })

  it('returns empty for blank text', () => {
    expect(truncatePreview('   ')).toBe('')
  })
})

describe('responseTextFromEventSource', () => {
  it('reads the latest assistant text and ignores reasoning/chunk entries', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        { type: 'chunks', event: { type: 'chunkrow/assistant' } },
        { type: 'event', event: {
          type: 'assistant/message',
          data: { message: { content: [
            { type: 'reasoning', text: 'hidden' },
            { type: 'text', text: ' first' },
            { type: 'text', text: ' response ' },
          ] } },
        } },
      ] }),
    }
    expect(responseTextFromEventSource(source)).toBe('first response')
  })

  it('degrades safely when the event source is absent or malformed', () => {
    expect(responseTextFromEventSource(undefined)).toBe('')
    expect(responseTextFromEventSource({ getSnapshot: () => ({ entries: null as unknown as readonly unknown[] }) })).toBe('')
  })
})
