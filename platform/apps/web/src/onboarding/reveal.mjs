// Reveal Pro. A one-time handoff between a committed signup and a usable app.
// A server makes the claim atomically as part of successful direct signup.
// Never mint a fresh claim on login, on retry, or from a browser query string.
export function eligible(ticket, destination = 'workspace') {
  return ticket?.event === 'signup.completed' && ticket.entry === 'direct'
    && typeof destination === 'string' && destination.trim() !== '' && ticket.destination === destination
    && ticket.first === true && ticket.committed === true && ticket.verified === true
    && ticket.claimed === true && typeof ticket.id === 'string' && ticket.id.trim() !== ''
}

// Keep audio on the same user activation as the closing onboarding gesture.
// No media clock, renderer, network response or timer may hold the app hostage.
export function handoff({ ticket, destination, duration = 12000, present, audio, enter, host = globalThis,
                          quiet = false, reduced, visible = host.document }) {
  let done = false, frame, timer, scene, audible = false
  const report = (error) => host.console?.warn('Reveal unavailable', error?.name || 'Error')
  const attempt = (fn) => { try { return fn() } catch (e) { report(e) } }
  const silence = () => { audible = false; attempt(() => audio?.pause()) }
  const leave = () => finish('background')
  const visibility = () => { if (visible.hidden) leave() }
  const motion = () => { if (reduced?.matches) finish('reduced') }
  function finish(reason) {
    if (done) return
    done = true
    attempt(() => host.cancelAnimationFrame(frame))
    attempt(() => host.clearTimeout(timer))
    attempt(() => host.removeEventListener('pagehide', leave))
    attempt(() => visible.removeEventListener('visibilitychange', visibility))
    attempt(() => reduced?.removeEventListener('change', motion))
    silence()
    attempt(() => scene?.dispose?.())
    enter(reason)
  }
  if (!eligible(ticket, destination)) return finish('ordinary')
  if (reduced?.matches || visible?.hidden) return finish(visible?.hidden ? 'background' : 'reduced')
  if (!Number.isFinite(duration) || duration < 10000 || duration > 15000) return finish('invalid')
  const start = host.performance.now()
  const tick = () => {
    if (done) return
    const elapsed = Math.max(0,host.performance.now()-start)
    if (elapsed >= duration) return finish('complete')
    try {
      if (audible && (elapsed > 500 && !audio.currentTime || elapsed - audio.currentTime * 1000 > 600)) silence()
      scene.draw(elapsed, elapsed/duration)
      frame = host.requestAnimationFrame(tick)
    } catch (error) { report(error); finish('fallback') }
  }
  try {
    timer = host.setTimeout(() => finish('complete'), duration)
    host.addEventListener('pagehide', leave)
    visible.addEventListener('visibilitychange', visibility)
    reduced?.addEventListener('change', motion)
    if (audio && !quiet) attempt(() => {
      audible = true
      audio.play()?.then(() => { if (!audible || done) silence() }, silence)
    })
    scene = present()
    tick()
  } catch (error) { report(error); finish('fallback') }
}
