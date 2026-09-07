/**
 * Desktop-notification plumbing for the session-notify plugin.
 *
 * Completion notifications always use the browser Notification API. Missing
 * or denied permission is intentionally silent: the favicon remains the
 * permission-free state indicator and there is no in-page toast fallback.
 */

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

function permissionOf(ctor: NotificationCtor): NotificationPermissionLike | undefined {
  try {
    return ctor.permission
  } catch {
    return undefined
  }
}

let permissionRequestStarted = false

function requestPermission(ctor: NotificationCtor): void {
  if (permissionRequestStarted) return
  permissionRequestStarted = true
  try {
    void Promise.resolve(ctor.requestPermission()).catch(() => {})
  } catch {
    // Engines may reject the request synchronously; notification remains silent.
  }
}

/**
 * Permission gateway: pre-request on the first pointerdown, and remember the
 * outcome. Call once from the plugin's effect; the returned disposer detaches
 * the pending gesture listener.
 */
export function armPermissionPreRequest(): () => void {
  const ctor = notificationCtor()
  if (ctor === undefined || typeof document === 'undefined') return () => {}
  if (permissionOf(ctor) !== 'default') return () => {}
  const request = (): void => {
    document.removeEventListener('pointerdown', request, true)
    requestPermission(ctor)
  }
  document.addEventListener('pointerdown', request, true)
  return () => { document.removeEventListener('pointerdown', request, true) }
}

/** Post one desktop notification; denied and unavailable paths are silent. */
export function pushNotification(
  tag: string,
  title: string,
  body: string,
): 'notification' | 'suppressed' {
  const ctor = notificationCtor()
  const permission = ctor === undefined ? undefined : permissionOf(ctor)
  if (ctor === undefined || permission === undefined || permission === 'denied') return 'suppressed'
  if (permission === 'default') {
    // Ask once; the current event remains silent until the result is known.
    requestPermission(ctor)
    return 'suppressed'
  }
  try {
    const notification = new ctor(title, {
      body,
      tag,
      icon: '/favicon.svg',
    })
    notification.onclick = () => {
      try { notification.close() } catch { /* already closed */ }
      try { void globalThis.focus() } catch { /* window gone */ }
    }
  } catch {
    // Browser API construction can fail despite a granted-looking permission.
    return 'suppressed'
  }
  return 'notification'
}
