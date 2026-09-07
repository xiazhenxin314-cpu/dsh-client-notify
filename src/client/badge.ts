/**
 * Top-right working badge for the current session — pure DOM, no React, no
 * runtime value imports (same structure as dsh-client-ui-workspace-bounce).
 *
 * Mount point: the plugin-owned container is appended to the official shell
 * overlay layer (`[data-shell-overlay]`, ui-layout AppFrame.tsx) when
 * present, else to <body>. Fixed top-right, z-index 900 — below the official
 * menu/modals (1100), above page content. All colors come from the official
 * `--dsw-alias-*` tokens; animations touch only transform/opacity and honor
 * `prefers-reduced-motion: reduce` (static dot/ring remains as the cue).
 */

import type { BadgeState } from './session-watch.ts'

const BADGE_CONTAINER_ID = '@xiaoxia/dsh-client-notify/badge-root'

const BADGE_CSS = `
.dsh-notify-badge-root{position:fixed;top:14px;right:16px;z-index:900;display:flex;align-items:center;gap:6px;pointer-events:none}
.dsh-notify-badge{display:none;align-items:center}
.dsh-notify-badge[data-state="working"]{display:flex}
.dsh-notify-badge[data-state="waiting"]{display:flex}
.dsh-notify-badge-ring{width:14px;height:14px;border-radius:50%;border:2px solid var(--dsw-alias-brand-primary,#4f6bed);border-right-color:transparent;opacity:.9;animation:dsh-notify-spin 1.2s linear infinite}
.dsh-notify-badge[data-state="working"] .dsh-notify-badge-ring{box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary,#4f6bed) 10%, transparent)}
.dsh-notify-badge-dot{width:10px;height:10px;border-radius:50%;background:var(--dsw-alias-state-warn-primary,#c7841d);animation:dsh-notify-breathe 1.6s var(--ds-ease-in-out,ease-in-out) infinite}
.dsh-notify-badge[data-state="waiting"] .dsh-notify-badge-dot{box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-warn-primary,#c7841d) 10%, transparent)}
@keyframes dsh-notify-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes dsh-notify-breathe{0%,100%{transform:scale(1);opacity:.55}50%{transform:scale(1.25);opacity:1}}
@media (prefers-reduced-motion: reduce){
  .dsh-notify-badge-ring,.dsh-notify-badge-dot{animation:none}
  .dsh-notify-badge[data-state="working"] .dsh-notify-badge-ring{border-right-color:var(--dsw-alias-brand-primary,#4f6bed);opacity:.5}
  .dsh-notify-badge[data-state="waiting"] .dsh-notify-badge-dot{opacity:.8}
}
`

export interface BadgeHandle {
  setState(state: BadgeState, label?: string): void
  dispose(): void
}

/**
 * Install the badge stylesheet and container; returns the state setter and a
 * disposer that removes every element this module created.
 */
export function installBadge(): BadgeHandle {
  if (typeof document === 'undefined') {
    return { setState: () => {}, dispose: () => {} }
  }

  const style = document.createElement('style')
  style.dataset.plugin = '@xiaoxia/dsh-client-notify'
  style.textContent = BADGE_CSS
  document.head.appendChild(style)

  const root = document.createElement('div')
  root.id = BADGE_CONTAINER_ID
  root.className = 'dsh-notify-badge-root'
  root.dataset.plugin = '@xiaoxia/dsh-client-notify'

  const badge = document.createElement('div')
  badge.className = 'dsh-notify-badge'
  badge.setAttribute('role', 'status')
  const ring = document.createElement('span')
  ring.className = 'dsh-notify-badge-ring'
  const dot = document.createElement('span')
  dot.className = 'dsh-notify-badge-dot'
  badge.append(ring, dot)
  root.appendChild(badge)

  // Preferred mount: the official shell overlay layer keeps the badge inside
  // the frame's stacking context; a missing layer (early boot, markup drift)
  // falls back to <body> so the badge still works.
  const overlay = document.querySelector('[data-shell-overlay]')
  const host = overlay ?? document.body
  host.appendChild(root)

  let lastState: BadgeState = 'idle'
  return {
    setState(state: BadgeState, label?: string): void {
      if (state === lastState && label === undefined) return
      lastState = state
      badge.dataset.state = state
      if (label !== undefined) badge.setAttribute('aria-label', label)
    },
    dispose(): void {
      root.remove()
      style.remove()
    },
  }
}
