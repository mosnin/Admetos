// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
'use client'

import { MotionConfig } from 'motion/react'
import { type CSSProperties, type ReactNode, useSyncExternalStore } from 'react'
// Admetos uses the same Orbit palette for React and server-rendered controls.
const tokens = {
  '--font-ui': 'var(--orbit-sans)',
  '--font-head': 'var(--orbit-display)',
  '--font-num': 'var(--orbit-sans)',
  '--font-mono': 'var(--orbit-mono)',
  '--bench-weight': 500,
  '--ink': 'var(--orbit-ink)',
  '--fill-on': 'var(--orbit-ink)',
  '--mute': 'var(--orbit-secondary)',
  '--ink-4': 'var(--orbit-tertiary)',
  '--bench-faint': 'var(--orbit-faint)',
  '--pane-edge': 'var(--orbit-line)',
  '--card': 'var(--orbit-card)',
  '--fill-slab': 'var(--card)',
  '--slab-dark': '#1c1c1e',
  '--pop': 'var(--orbit-floating)',
  '--signal': 'var(--orbit-accent)',
  '--danger': 'var(--orbit-danger)',
  '--success': 'var(--orbit-success)',
  color: 'var(--orbit-ink)',
  fontFamily: 'var(--orbit-sans)',
  fontOpticalSizing: 'auto',
  fontVariantNumeric: 'tabular-nums',
  position: 'relative',
  isolation: 'isolate',
  width: 'fit-content',
  maxWidth: '100%',
} as CSSProperties

const noop = () => () => {}
function observeTheme(update: () => void) {
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'style'],
  })
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  query.addEventListener('change', update)
  return () => {
    observer.disconnect()
    query.removeEventListener('change', update)
  }
}

function readTheme() {
  const root = document.documentElement
  if (root.classList.contains('dark') || root.dataset.theme === 'dark')
    return 'dark'
  if (root.classList.contains('light') || root.dataset.theme === 'light')
    return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

export function useOrbitAppearance() {
  return useSyncExternalStore(observeTheme, readTheme, () => 'light')
}

/** Keep source selectors and effect keyframes local to each control. */
export function BenchoSurface({
  id,
  css,
  children,
}: {
  id: string
  css: string
  children: ReactNode
}) {
  const theme = useOrbitAppearance()
  const mounted = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  )
  if (!mounted) return null
  const channels = theme === 'dark' ? '255, 255, 255' : '0, 0, 0'
  return (
    <div
      data-orbit-bencho={id}
      data-theme={theme}
      data-fill={theme}
      data-stroke="on"
      style={
        {
          ...tokens,
          colorScheme: theme,
          '--fill-on-rgb': channels,
          '--ink-rgb': channels,
        } as CSSProperties
      }
    >
      <style>{css}</style>
      <style>{`
        [data-orbit-bencho] :where(input, textarea):focus-visible { outline-color: var(--mute) }
        [data-orbit-bencho] :is(.clr, .aci-box, .pwr-field, .shp-pill, .sub-pill):has(:is(input, textarea):focus-visible) {
          outline: 1px solid color-mix(in srgb, var(--ink) 38%, transparent);
          outline-offset: 1px;
        }
        [data-orbit-bencho] :is(.clr, .aci-box, .pwr-field, .shp-pill, .sub-pill) :is(input, textarea):focus {
          outline: none;
        }
      `}</style>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </div>
  )
}
