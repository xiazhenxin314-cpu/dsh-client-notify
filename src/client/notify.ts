/**
 * Desktop-notification plumbing for the session-notify plugin.
 *
 * - Permission: pre-requested on the page's first pointerdown (a user
 *   gesture — browsers are free to ignore non-gesture prompts); re-requested
 *   lazily if the first notification fires while still 'default'.
 * - Degradation: 'denied' (or a missing Notification constructor) routes
 *   everything to an in-page toast styled with official alias tokens.
 * - Front/back policy lives in the callers: finish notifications downgrade
 *   to a toast while the page is visible; send receipts always try the
 *   desktop notification first (the user may switch away right after
 *   sending — see docs/20260906-notify-design.md).
 */

/** The plugin-owned toast container id (single instance, removed on unload). */
const TOAST_CONTAINER_ID = '@xiaoxia/dsh-client-notify/toast-root'

const TOAST_CSS = `
.dsh-notify-toast-root{position:fixed;right:16px;bottom:16px;z-index:900;display:flex;flex-direction:column;gap:8px;pointer-events:none}
.dsh-notify-toast{box-sizing:border-box;max-width:320px;display:flex;align-items:flex-start;gap:8px;background:var(--dsw-alias-bg-layer-3,#ffffff);border:1px solid var(--dsw-alias-border-inverted,transparent);border-radius:12px;box-shadow:var(--dsw-alias-shadow-lv3,0 8px 24px rgba(0,0,0,.16));padding:10px 12px;color:var(--dsw-alias-label-primary,#1b1b1b);font-size:13px;line-height:20px;opacity:0;transform:translateY(6px);transition:opacity .18s ease,transform .18s ease}
.dsh-notify-toast[data-shown="true"]{opacity:1;transform:translateY(0)}
.dsh-notify-toast-dot{flex:none;width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--dsw-alias-brand-primary,#4f6bed)}
.dsh-notify-toast[data-tone="waiting"] .dsh-notify-toast-dot{background:var(--dsw-alias-state-warn-primary,#c7841d)}
.dsh-notify-toast b{font-weight:600}
.dsh-notify-toast .dsh-notify-toast-sub{display:block;color:var(--dsw-alias-label-secondary,#6b6b6b);font-size:12px;line-height:18px}
@media (prefers-reduced-motion: reduce){
  .dsh-notify-toast{transition:none;transform:none}
}
`

type NotificationPermissionLike = 'default' | 'granted' | 'denied'

interface NotificationCtor {
  new (title: string, options?: { readonly body?: string, readonly tag?: string, readonly icon?: string }): {
    close(): void
    onclick: (() => unknown) | null
  }
  readonly permission: NotificationPermissionLike
  requestPermission(): Promise<NotificationPermissionLike>
}

function notificationCtor(): NotificationCtor | undefined {
  return (globalThis as { Notification?: NotificationCtor }).Notification
}

/** Install the toast stylesheet exactly once per document. */
function ensureToastStyle(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(TOAST_CONTAINER_ID) !== null) return
  const style = document.createElement('style')
  style.dataset.plugin = '@xiaoxia/dsh-client-notify'
  style.textContent = TOAST_CSS
  document.head.appendChild(style)
}

function toastRoot(): HTMLElement | undefined {
  if (typeof document === 'undefined') return undefined
  let root = document.getElementById(TOAST_CONTAINER_ID)
  if (root === null) {
    root = document.createElement('div')
    root.id = TOAST_CONTAINER_ID
    root.className = 'dsh-notify-toast-root'
    document.body.appendChild(root)
  }
  return root
}

/**
 * Show one in-page toast (the light hint everything degrades to).
 * @param title - primary line (bold).
 * @param sub - optional secondary line.
 * @param tone - 'done' colors the dot brand-primary, 'waiting' state-warn.
 */
export function showToast(title: string, sub?: string, tone: 'done' | 'waiting' = 'done'): void {
  if (typeof document === 'undefined') return
  ensureToastStyle()
  const root = toastRoot()
  if (root === undefined) return
  const toast = document.createElement('div')
  toast.className = 'dsh-notify-toast'
  toast.dataset.tone = tone
  const dot = document.createElement('span')
  dot.className = 'dsh-notify-toast-dot'
  const text = document.createElement('span')
  const bold = document.createElement('b')
  bold.textContent = title
  text.appendChild(bold)
  if (sub !== undefined && sub.length > 0) {
    const line = document.createElement('span')
    line.className = 'dsh-notify-toast-sub'
    line.textContent = sub
    text.appendChild(line)
  }
  toast.append(dot, text)
  root.appendChild(toast)
  requestAnimationFrame(() => { toast.dataset.shown = 'true' })
  setTimeout(() => {
    toast.dataset.shown = 'false'
    setTimeout(() => { toast.remove() }, 250)
  }, 2500)
}

/**
 * Permission gateway: pre-request on the first pointerdown, and remember the
 * outcome. Call once from the plugin's effect; the returned disposer detaches
 * the pending gesture listener.
 */
export function armPermissionPreRequest(): () => void {
  const ctor = notificationCtor()
  if (ctor === undefined || typeof document === 'undefined') return () => {}
  if (ctor.permission !== 'default') return () => {}
  const request = (): void => {
    document.removeEventListener('pointerdown', request, true)
    try {
      void ctor.requestPermission().catch(() => {})
    } catch {
      // Older engines throw synchronously when rejecting prompts — ignore.
    }
  }
  document.addEventListener('pointerdown', request, true)
  return () => { document.removeEventListener('pointerdown', request, true) }
}

/**
 * Post one desktop notification; returns 'notification' when the desktop
 * path was used, 'toast' when it degraded to the in-page hint, or
 * 'suppressed' when a lazy permission prompt was declined.
 * @param tag - notification tag; same tag replaces the previous one.
 */
export function pushNotification(
  tag: string,
  title: string,
  body: string,
  tone: 'done' | 'waiting' = 'done',
): 'notification' | 'toast' | 'suppressed' {
  const ctor = notificationCtor()
  if (ctor === undefined) {
    showToast(title, body, tone)
    return 'toast'
  }
  if (ctor.permission === 'denied') {
    showToast(title, body, tone)
    return 'toast'
  }
  if (ctor.permission === 'default') {
    // Not yet decided: ask once now (may resolve async; the result governs
    // the *next* notification). This one degrades to a toast.
    try {
      void ctor.requestPermission().catch(() => {})
    } catch {
      // Synchronous rejection — degrade below.
    }
    showToast(title, body, tone)
    return 'suppressed'
  }
  const notification = new ctor(title, {
    body,
    tag,
    icon: '/favicon.svg',
  })
  notification.onclick = () => {
    try { notification.close() } catch { /* already closed */ }
    try { void globalThis.focus() } catch { /* window gone */ }
  }
  return 'notification'
}

/** True when the DSH tab is not the visible page (the desktop matters). */
export function pageHidden(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'visible'
}
