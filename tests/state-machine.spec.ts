import { describe, expect, it } from 'vitest'
import { inject } from '../src/client/index.ts'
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
    )).toEqual([])
  })

  it('emits exactly one event per ordinary-session run and re-arms', () => {
    const tracker = new RunningTracker()
    const summary = (running: boolean) => ({ id: 'a', displayTitle: 'Alpha', running })
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' })).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' })).toEqual([
      { sessionId: 'a', displayTitle: 'Alpha', sequence: 1 },
    ])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' })).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' })).toEqual([])
    expect(tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' })).toEqual([
      { sessionId: 'a', displayTitle: 'Alpha', sequence: 2 },
    ])
  })

  it('assigns a new completion sequence to each completed run', () => {
    const tracker = new RunningTracker()
    const summary = (running: boolean) => ({ id: 'a', displayTitle: 'Alpha', running })
    tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' })
    const first = tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' })
    tracker.update({ ids: ['a'], byId: { a: summary(true) }, current: 'a' })
    const second = tracker.update({ ids: ['a'], byId: { a: summary(false) }, current: 'a' })
    expect(first[0]?.sequence).toBe(1)
    expect(second[0]?.sequence).toBe(2)
    expect(first[0]?.sequence).not.toBe(second[0]?.sequence)
  })

  it('excludes subagent completion events', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['child'], byId: { child: { id: 'child', origin: 'subagent', running: true } }, current: 'child' })
    expect(tracker.update(
      { ids: ['child'], byId: { child: { id: 'child', origin: 'subagent', running: false } }, current: 'child' },
    )).toEqual([])
    expect(tracker.doneSessionId).toBeUndefined()
  })

  it('keeps current completion done until user interaction', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['a'], byId: { a: { id: 'a', running: true } }, current: 'a' })
    tracker.update({ ids: ['a'], byId: { a: { id: 'a', running: false } }, current: 'a' })
    expect(tracker.doneSessionId).toBe('a')
    expect(tracker.clearDone()).toBe(true)
    expect(tracker.clearDone()).toBe(false)
    expect(tracker.doneSessionId).toBeUndefined()
  })

  it('clears done when current session changes or starts running again', () => {
    const tracker = new RunningTracker()
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: true }, b: { id: 'b', running: false },
    }, current: 'a' })
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: false }, b: { id: 'b', running: false },
    }, current: 'a' })
    expect(tracker.doneSessionId).toBe('a')
    tracker.update({ ids: ['a', 'b'], byId: {
      a: { id: 'a', running: false }, b: { id: 'b', running: false },
    }, current: 'b' })
    expect(tracker.doneSessionId).toBeUndefined()
  })
})

describe('mainViewSessionOf', () => {
  it('derives the current session from the first positive mainView row', () => {
    expect(mainViewSessionOf({ byId: {
      a: { id: 'a', retainedBy: { gateway: 2 } },
      b: { id: 'b', retainedBy: { mainView: 1 } },
    } })).toBe('b')
  })

  it('ignores zero, missing, and empty ownership counts', () => {
    expect(mainViewSessionOf({ byId: {
      a: { id: 'a', retainedBy: { mainView: 0 } },
      b: { id: 'b' },
      c: { id: 'c', retainedBy: {} },
    } })).toBeUndefined()
  })

  it('prefers the earliest row when several claim mainView', () => {
    expect(mainViewSessionOf({ byId: {
      a: { id: 'a', retainedBy: { mainView: 1 } },
      b: { id: 'b', retainedBy: { mainView: 2 } },
    } })).toBe('a')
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

describe('readResponseSummary', () => {
  const messageEvent = (seq: number, text: string) => ({
    type: 'event',
    event: {
      type: 'assistant/message',
      seq,
      data: { message: { content: [{ type: 'text', text }] } },
    },
  })
  const textChunkEvent = (turn: number, step: number, index: number, text: string) => ({
    type: 'event',
    event: {
      type: 'assistant/chunk',
      seq: 0,
      data: { turn, step, chunk: { type: 'text-delta', index, text } },
    },
  })
  const packedTextRow = (texts: string[]) => ({
    type: 'chunks',
    event: { type: 'chunkrow/text-chunks', seq: 0, data: { texts } },
  })

  it('reports the latest complete message text and its seq', () => {
    const source = {
      getSnapshot: () => ({ entries: [messageEvent(5, 'earlier'), messageEvent(9, ' final ')] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: 'final', messageSeq: 9 })
  })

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
    expect(readResponseSummary(source).text).toBe('first response')
  })

  it('reconstructs packed chunkrow/text-chunks rows for the summary', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        packedTextRow(['你好', '，', '世界']),
        { type: 'chunks', event: { type: 'chunkrow/reasoning-chunks', seq: 1, data: { texts: ['private'] } } },
      ] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: '你好，世界', messageSeq: undefined })
  })

  it('accumulates live text-delta runs and restarts at a new turn/step/index', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        textChunkEvent(1, 1, 0, 'Hel'),
        textChunkEvent(1, 1, 0, 'lo'),
        { type: 'event', event: { type: 'assistant/chunk', seq: 0, data: { turn: 1, step: 1, chunk: { type: 'tool-call-delta', index: 1, id: 't1', argumentsDelta: '{}' } } } },
        textChunkEvent(1, 2, 0, ' next'),
      ] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: 'next', messageSeq: undefined })
  })

  it('keeps the streaming run when the final message has not landed yet', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        messageEvent(5, 'previous step'),
        packedTextRow(['答案', '片段']),
      ] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: '答案片段', messageSeq: 5 })
  })

  it('prefers the complete message over earlier packed rows', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        packedTextRow(['stale']),
        messageEvent(7, 'final answer'),
      ] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: 'final answer', messageSeq: 7 })
  })

  it('keeps the previous answer when a step streams no visible text', () => {
    const source = {
      getSnapshot: () => ({ entries: [
        messageEvent(3, 'kept'),
        { type: 'event', event: { type: 'assistant/message', seq: 4, data: { message: { content: [{ type: 'tool-call', id: 't1', name: 'tool' }] } } } },
      ] }),
    }
    expect(readResponseSummary(source)).toEqual({ text: 'kept', messageSeq: 4 })
  })

  it('degrades to an empty summary for missing or malformed sources', () => {
    expect(readResponseSummary(undefined)).toEqual({ text: '', messageSeq: undefined })
    expect(readResponseSummary({ getSnapshot: () => ({}) })).toEqual({ text: '', messageSeq: undefined })
    expect(readResponseSummary({
      getSnapshot: () => ({ entries: ['noise', null, { type: 'event' }] as readonly unknown[] }),
    })).toEqual({ text: '', messageSeq: undefined })
    expect(readResponseSummary({
      getSnapshot: () => ({ entries: null as unknown as readonly unknown[] }),
    })).toEqual({ text: '', messageSeq: undefined })
  })
})

describe('CompletionDeduplicator', () => {
  it('notifies once per answer identity and again for a new answer', () => {
    const dedupe = new CompletionDeduplicator()
    expect(dedupe.shouldNotify('a', 'seq:5')).toBe(true)
    expect(dedupe.shouldNotify('a', 'seq:5')).toBe(false)
    expect(dedupe.shouldNotify('a', 'seq:6')).toBe(true)
    expect(dedupe.shouldNotify('a', 'seq:6')).toBe(false)
  })

  it('falls back to text identity and always passes when unreadable', () => {
    const dedupe = new CompletionDeduplicator()
    expect(dedupe.shouldNotify('a', 'text:你好')).toBe(true)
    expect(dedupe.shouldNotify('a', 'text:你好')).toBe(false)
    expect(dedupe.shouldNotify('a', undefined)).toBe(true)
    expect(dedupe.shouldNotify('a', undefined)).toBe(true)
  })

  it('tracks sessions independently', () => {
    const dedupe = new CompletionDeduplicator()
    expect(dedupe.shouldNotify('a', 'seq:1')).toBe(true)
    expect(dedupe.shouldNotify('b', 'seq:1')).toBe(true)
    expect(dedupe.shouldNotify('a', 'seq:1')).toBe(false)
    expect(dedupe.shouldNotify('b', 'seq:1')).toBe(false)
  })
})
