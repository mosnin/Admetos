// The public site builds its product links directly from the registry.
// The optional catalog binding must forward the site unchanged.
export function catalog(html) {
  return html
}
export default {
  fetch(request, env) {
    return env.EDGE.fetch(request)
  }
}
