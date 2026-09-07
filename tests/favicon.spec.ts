import { describe, expect, it } from 'vitest'
import { FAVICON_HREFS } from '../src/client/favicon.ts'

describe('favicon indicators', () => {
  it('keeps idle as the official logo without an indicator', () => {
    const svg = decodeURIComponent(FAVICON_HREFS.idle)
    expect(svg).toContain('M48.8354')
    expect(svg).not.toContain('<circle')
  })

  it.each([
    ['working', '#4176e6'],
    ['blocked', '#f59e0b'],
    ['done', '#22c55e'],
  ] as const)('uses a foreground %s point instead of a ring/icon', (state, color) => {
    const svg = decodeURIComponent(FAVICON_HREFS[state])
    expect(svg).toContain(`<circle cx="42" cy="42" r="5.6" fill="${color}"`)
    expect(svg).not.toContain('stroke-dasharray')
    expect(svg).not.toContain('M36 36.5h11')
  })
})
