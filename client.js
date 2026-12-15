/**
 * Quick restart · Client half.
 *
 * Appends one button to the Desktop caption menu bar (the Windows-only
 * "应用 / 编辑" row that the shell preload mounts), right after 编辑. A click
 * always asks for confirmation first; a running task turns the restart into a
 * queued one that the Host performs once every agent is idle.
 */
window.__ModuleLoader__.load({
  id: 'dsh-desktop-quick-restart',
  factory() {
    const ROUTE = '/quick-restart-api'
    const CAPTION_HOST = '[data-windows-menu]'
    const MARK = 'data-quick-restart'
    const LAYER = 'data-quick-restart-layer'

    const chinese = () => String(document.documentElement.lang || '').toLowerCase().startsWith('zh')

    const STRINGS = {
      zh: {
        idle: '重启',
        pending: '待重启',
        busyLabel: '重启中…',
        title: '重启 DeepSeek？',
        idleBody: '应用会立即关闭并重新打开。正在生成的回复会中断，未发送的输入会丢失。',
        busyTitle: '重启 DeepSeek？',
        busyBody: (n) => `当前有 ${n} 个任务正在运行。确认后会等它们全部结束后再自动重启，不会打断任务。`,
        confirmNow: '确认重启',
        confirmLater: '确认，任务结束后重启',
        cancel: '取消',
        pendingTitle: '重启已排队',
        pendingBody: '当前仍有任务在运行。全部结束后 DeepSeek 会自动重启。',
        keepWaiting: '继续等待',
        cancelPending: '取消这次重启',
      },
      en: {
        idle: 'Restart',
        pending: 'Restart queued',
        busyLabel: 'Restarting…',
        title: 'Restart DeepSeek?',
        idleBody: 'The app closes and reopens immediately. A reply that is streaming is interrupted and unsent input is lost.',
        busyTitle: 'Restart DeepSeek?',
        busyBody: (n) => `${n} task${n === 1 ? ' is' : 's are'} running. Once you confirm, the app restarts after all of them finish, without interrupting them.`,
        confirmNow: 'Restart now',
        confirmLater: 'Restart after tasks finish',
        cancel: 'Cancel',
        pendingTitle: 'Restart queued',
        pendingBody: 'Tasks are still running. DeepSeek restarts automatically when they finish.',
        keepWaiting: 'Keep waiting',
        cancelPending: 'Cancel this restart',
      },
    }
    const t = () => STRINGS[chinese() ? 'zh' : 'en']

    /** The caption menu bar, or null while the shell has not mounted it yet. */
    function menuBar() {
      const host = document.querySelector(CAPTION_HOST)
      const shadow = host?.shadowRoot
      return shadow ? shadow.querySelector('[role="menubar"]') : null
    }

    function captionButton() {
      return menuBar()?.querySelector(`[${MARK}]`) ?? null
    }

    function syncLabel() {
      const button = captionButton()
      if (button === null) return
      const state = button.dataset.state ?? 'idle'
      button.textContent = state === 'pending' ? t().pending : state === 'restarting' ? t().busyLabel : t().idle
      button.title = chinese() ? '重启 DeepSeek' : 'Restart DeepSeek'
    }

    // ---------------------------------------------------------------- dialog

    let layer = null
    let dialogCleanup = null

    function ensureLayer() {
      if (layer !== null && layer.isConnected) return layer
      const host = document.createElement('div')
      host.setAttribute(LAYER, '')
      const shadow = host.attachShadow({ mode: 'open' })
      shadow.innerHTML = `
        <style>
          :host { all: initial; }
          .overlay {
            position: fixed; inset: 0; z-index: 1300; display: flex; align-items: center; justify-content: center;
            background: rgba(0, 0, 0, 0.32); font-family: var(--dsw-font-family, system-ui, -apple-system, sans-serif);
          }
          .overlay[hidden] { display: none; }
          .dialog {
            width: min(400px, calc(100vw - 48px)); box-sizing: border-box; padding: 18px;
            border-radius: 12px; background: var(--dsw-alias-bg-overlay, #ffffff);
            border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
            box-shadow: 0 16px 48px rgba(0, 0, 0, 0.22);
            color: var(--dsw-alias-label-primary, #1a1a1a);
          }
          .dialog:focus { outline: none; }
          .title { margin: 0 0 8px; font-size: 15px; font-weight: 600; line-height: 1.4; }
          .body { margin: 0 0 18px; font-size: 13px; line-height: 1.65; color: var(--dsw-alias-label-secondary, #555555); }
          .actions { display: flex; justify-content: flex-end; gap: 8px; }
          .btn {
            height: 30px; padding: 0 12px; border-radius: 8px; font: inherit; font-size: 13px; cursor: default;
            border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.16));
            background: transparent; color: var(--dsw-alias-label-primary, #1a1a1a);
          }
          .btn:hover { background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.04)); }
          .btn:focus { outline: none; }
          .btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); outline-offset: 2px; }
          .btn.primary {
            border-color: transparent; background: var(--dsw-alias-brand-primary, #4d6bfe);
            color: #ffffff;
          }
          .btn.primary:hover { filter: brightness(1.05); }
        </style>
        <div class="overlay" hidden>
          <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="qr-title" tabindex="-1">
            <div class="title" id="qr-title"></div>
            <div class="body" id="qr-body"></div>
            <div class="actions">
              <button type="button" class="btn" data-role="secondary"></button>
              <button type="button" class="btn primary" data-role="primary"></button>
            </div>
          </div>
        </div>
      `
      document.body.append(host)
      layer = host
      return host
    }

    function closeDialog() {
      if (layer === null) return
      layer.shadowRoot.querySelector('.overlay').setAttribute('hidden', '')
      dialogCleanup?.()
      dialogCleanup = null
    }

    /**
     * @param {{title: string, body: string, primary: string, secondary: string,
     *          onPrimary: () => void, onSecondary?: () => void}} options
     */
    function openDialog(options) {
      const host = ensureLayer()
      const shadow = host.shadowRoot
      const overlay = shadow.querySelector('.overlay')
      const primary = shadow.querySelector('[data-role="primary"]')
      const secondary = shadow.querySelector('[data-role="secondary"]')
      shadow.querySelector('.title').textContent = options.title
      shadow.querySelector('.body').textContent = options.body
      primary.textContent = options.primary
      secondary.textContent = options.secondary

      const handlePrimary = () => {
        closeDialog()
        options.onPrimary()
      }
      const handleSecondary = () => {
        closeDialog()
        options.onSecondary?.()
      }
      const handleBackdrop = (event) => {
        if (event.target === overlay) closeDialog()
      }
      const handleKey = (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          closeDialog()
        }
      }

      primary.addEventListener('click', handlePrimary)
      secondary.addEventListener('click', handleSecondary)
      overlay.addEventListener('pointerdown', handleBackdrop)
      document.addEventListener('keydown', handleKey, true)
      dialogCleanup = () => {
        primary.removeEventListener('click', handlePrimary)
        secondary.removeEventListener('click', handleSecondary)
        overlay.removeEventListener('pointerdown', handleBackdrop)
        document.removeEventListener('keydown', handleKey, true)
      }

      overlay.removeAttribute('hidden')
      shadow.querySelector('.dialog').focus({ preventScroll: true })
    }

    // ----------------------------------------------------------------- state

    async function readState() {
      try {
        const response = await fetch(`${ROUTE}?state=1`, { cache: 'no-store' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json()
      } catch (error) {
        console.error('quick-restart: state read failed', error)
        return { ok: false, busy: false, pending: false, running: 0 }
      }
    }

    async function post(action) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    let indicatorTimer = null

    function stopIndicatorPolling() {
      if (indicatorTimer !== null) {
        clearInterval(indicatorTimer)
        indicatorTimer = null
      }
    }

    /** Keep the caption label in sync while a deferred restart waits for idle agents. */
    function startIndicatorPolling() {
      stopIndicatorPolling()
      indicatorTimer = setInterval(async () => {
        const state = await readState()
        const button = captionButton()
        if (button === null) return
        if (state.pending === true) {
          button.dataset.state = 'pending'
        } else if (button.dataset.state === 'pending') {
          delete button.dataset.state
          stopIndicatorPolling()
        }
        syncLabel()
      }, 5000)
    }

    async function confirmRestart() {
      const button = captionButton()
      try {
        const result = await post('restart')
        if (button !== null) {
          button.dataset.state = result.deferred === true ? 'pending' : 'restarting'
          syncLabel()
        }
        if (result.deferred === true) startIndicatorPolling()
      } catch (error) {
        console.error('quick-restart: restart request failed', error)
        if (button !== null) {
          delete button.dataset.state
          syncLabel()
        }
      }
    }

    async function cancelPendingRestart() {
      try {
        await post('cancel')
      } catch (error) {
        console.error('quick-restart: cancel request failed', error)
      }
      stopIndicatorPolling()
      const button = captionButton()
      if (button !== null) {
        delete button.dataset.state
        syncLabel()
      }
    }

    async function onButtonClick() {
      const state = await readState()
      if (state.pending === true) {
        openDialog({
          title: t().pendingTitle,
          body: t().pendingBody,
          primary: t().keepWaiting,
          secondary: t().cancelPending,
          onPrimary: () => {},
          onSecondary: () => {
            void cancelPendingRestart()
          },
        })
        return
      }
      if (state.busy === true) {
        openDialog({
          title: t().busyTitle,
          body: t().busyBody(state.running ?? 1),
          primary: t().confirmLater,
          secondary: t().cancel,
          onPrimary: () => {
            void confirmRestart()
          },
        })
        return
      }
      openDialog({
        title: t().title,
        body: t().idleBody,
        primary: t().confirmNow,
        secondary: t().cancel,
        onPrimary: () => {
          void confirmRestart()
        },
      })
    }

    // ----------------------------------------------------------------- mount

    /** Insert the button once; returns the bar so callers can stop watching. */
    function install() {
      const bar = menuBar()
      if (bar === null) return null
      for (const stale of bar.querySelectorAll(`[${MARK}]`)) stale.remove()
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('role', 'menuitem')
      button.setAttribute(MARK, '')
      button.tabIndex = 0
      button.textContent = t().idle
      button.title = chinese() ? '重启 DeepSeek' : 'Restart DeepSeek'
      for (const type of ['pointerdown', 'mousedown']) {
        button.addEventListener(type, (event) => event.preventDefault())
      }
      button.addEventListener('click', (event) => {
        event.preventDefault()
        void onButtonClick()
      })
      bar.append(button)
      return bar
    }

    function mount() {
      let mounted = false
      let languageObserver = null

      const afterInstall = () => {
        mounted = true
        mountObserver.disconnect()
        if (languageObserver === null) {
          languageObserver = new MutationObserver(() => syncLabel())
          languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
        }
        void readState().then((state) => {
          const button = captionButton()
          if (button === null || state.pending !== true) return
          button.dataset.state = 'pending'
          syncLabel()
          startIndicatorPolling()
        })
      }

      const mountObserver = new MutationObserver(() => {
        if (mounted) return
        if (install() !== null) afterInstall()
      })
      mountObserver.observe(document.documentElement, { childList: true, subtree: true })

      if (install() !== null) afterInstall()

      return () => {
        mountObserver.disconnect()
        languageObserver?.disconnect()
        stopIndicatorPolling()
        closeDialog()
        layer?.remove()
        layer = null
        captionButton()?.remove()
      }
    }

    return {
      inject: [],
      apply(ctx) {
        if (typeof ctx.effect === 'function') ctx.effect(() => mount())
        else mount()
      },
    }
  },
})
