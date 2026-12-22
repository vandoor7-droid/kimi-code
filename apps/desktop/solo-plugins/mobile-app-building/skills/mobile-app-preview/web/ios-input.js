// Same-origin viewer integration. Keep the pinned viewer's input protocol intact.
window.KimiIosInput = {
  attach({ frame, now = Date.now, staleMs = 6000 }) {
    const doc = frame.contentDocument
    if (!doc) return () => {}
    const zh = navigator.language?.toLowerCase().startsWith('zh')
    let canvas, surface, restorePaint, lastPaint = now(), disposed = false
    let painted = false, mouseHeld = false
    const registration = new AbortController()
    const bindCanvas = () => {
      const next = doc.querySelector('canvas')
      if (!next || next === canvas) return
      restorePaint?.()
      mouseHeld = false
      canvas = next
      painted = false
      // The canvas displays pixels; the pinned viewer's full-size sibling is
      // the actual mouse receiver. Expose that receiver to keyboard/a11y tools.
      surface = Array.from(canvas.parentElement?.children || []).find(node =>
        node.tagName === 'DIV' && node.style?.position === 'absolute' && node.style.inset === '0px') || canvas
      surface.tabIndex = 0
      surface.setAttribute('role', 'application')
      surface.setAttribute('aria-label', zh ? 'iOS 预览输入区域' : 'iOS preview input')
      const context = canvas.getContext('2d')
      if (!context) return
      const original = context.drawImage
      const draw = function (...args) {
        const result = original.apply(this, args)
        lastPaint = now()
        painted = true
        return result
      }
      context.drawImage = draw
      restorePaint = () => { if (context.drawImage === draw) context.drawImage = original }
      lastPaint = now()
    }
    const pointer = event => {
      // serve-sim places a transparent mouse layer over the canvas.
      // Focus tracking must cover that sibling, not just canvas hits.
      if (event.target !== canvas && !canvas?.parentElement?.contains(event.target)) return
      // A canvas click otherwise need not establish the iframe's keyboard focus.
      surface.focus({ preventScroll: true })
      // Touch and soft-key taps do not depend on the native host key window.
      // Paint silence alone does not prove the user input route is broken.
      if (event.isTrusted && event.type === 'mousedown') mouseHeld = true
    }
    const releaseMouse = () => { mouseHeld = false }
    doc.addEventListener('pointerdown', pointer, true)
    doc.addEventListener('mousedown', pointer, true)
    frame.contentWindow.addEventListener('mouseup', releaseMouse, true)
    frame.contentWindow.addEventListener('blur', releaseMouse)
    const observer = new MutationObserver(bindCanvas)
    observer.observe(doc.body, { childList: true, subtree: true })
    bindCanvas()
    const visibility = () => {
      mouseHeld = false
      painted = false
      lastPaint = now()
    }
    document.addEventListener('visibilitychange', visibility)
    // One page invocation sends both phases through the pinned viewer's normal
    // handlers. There is deliberately no timer/model turn while a press is held.
    // This exercises viewer routing, not the browser's trusted mouse hit testing.
    if (document.modelContext?.registerTool) {
      Promise.resolve().then(() => document.modelContext.registerTool({
        name: 'ios_preview_tap',
        description: 'Tap the iOS device screen once. x/y are CSS pixels in the top preview page viewport, from a current screenshot (not device pixels). Sends down and up together. A rejected result includes a reason and sends no input; dispatched confirms event dispatch only, so inspect the next screenshot for the app response.',
        inputSchema: { type: 'object', properties: {
          x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 },
        }, required: ['x', 'y'], additionalProperties: false },
        annotations: { readOnlyHint: false },
        execute: ({ x, y }) => {
          const reject = (reason, message) => ({ status: 'rejected', reason, message, interaction: 'unverified' })
          if (disposed || registration.signal.aborted || frame.contentDocument !== doc)
            return reject('preview_replaced', 'Preview replaced; list tools again.')
          if (document.visibilityState !== 'visible' || !painted || now() - lastPaint > staleMs)
            return reject('stale_frame', 'No fresh visible frame; inspect the preview before tapping.')
          if (mouseHeld) return reject('mouse_in_progress', 'A mouse gesture is in progress; release it before tapping.')
          if (!Number.isFinite(x) || !Number.isFinite(y)) return reject('invalid_coordinates', 'Invalid tap coordinates.')
          const bounds = frame.getBoundingClientRect()
          const clientX = (x - bounds.left) * frame.offsetWidth / bounds.width - frame.clientLeft
          const clientY = (y - bounds.top) * frame.offsetHeight / bounds.height - frame.clientTop
          const hit = doc.elementFromPoint(clientX, clientY)
          if (document.elementFromPoint(x, y) !== frame || (hit !== surface && hit !== canvas))
            return reject('outside_visible_screen', 'Tap is outside the visible device screen; inspect its current position.')
          const dispatch = (type, buttons) => surface.dispatchEvent(new frame.contentWindow.MouseEvent(type, {
            bubbles: true, cancelable: true, view: frame.contentWindow,
            clientX, clientY, button: 0, buttons,
          }))
          try { dispatch('mousedown', 1) } finally { dispatch('mouseup', 0) }
          return { status: 'dispatched', interaction: 'unverified', x, y }
        },
      }, { signal: registration.signal })).catch(error => {
        if (!disposed) console.warn('iOS preview tap registration failed:', error)
      })
    }
    return () => {
      registration.abort()
      disposed = true; observer.disconnect(); restorePaint?.()
      doc.removeEventListener('pointerdown', pointer, true)
      doc.removeEventListener('mousedown', pointer, true)
      frame.contentWindow.removeEventListener('mouseup', releaseMouse, true)
      frame.contentWindow.removeEventListener('blur', releaseMouse)
      document.removeEventListener('visibilitychange', visibility)
    }
  },
}
