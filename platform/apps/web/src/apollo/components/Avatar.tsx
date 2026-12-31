// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
'use client'

import { type ComponentProps, useCallback, useState } from 'react'
import { GradientAvatar, type Pattern } from '@outpacelabs/avatars'
import { getInitials } from '../utils/initials'
import { twMerge } from 'tailwind-merge'

export interface AvatarProps {
  size?: 'small' | 'medium' | 'large'
  shape?: 'circle' | 'square'
  decorative?: boolean
  name: string
  avatar_url?: string | null
  /** Set a stable account ID to keep the same artwork after a name change. */
  seed?: string | number
  preset?: Pattern | 'initials'
  className?: string
  height?: number | undefined
  width?: number | undefined
  loading?: React.ImgHTMLAttributes<HTMLImageElement>['loading']
  CustomImageComponent?: React.ElementType
}

const AvatarComponent = ({
  name,
  avatar_url,
  size = 'small',
  seed = name,
  preset = 'mesh',
  shape = 'circle',
  decorative = false,
  className,
  height,
  width,
  loading = 'eager',
  CustomImageComponent,
}: AvatarProps) => {
  const pixels = size === 'large' ? 64 : size === 'medium' ? 40 : 24

  // We render the image with opacity: 0 until it's successfully loaded.
  // Not doing so can result in a flash of the `alt` text when a 404
  // is returned from browser cache.
  const [hasLoaded, setHasLoaded] = useState(false)
  const [showPreset, setShowPreset] = useState(false)

  const onLoad = useCallback(() => {
    setHasLoaded(true)
    setShowPreset(false)
  }, [setHasLoaded, setShowPreset])

  const onError = useCallback(() => {
    setShowPreset(true)
    setHasLoaded(true)
  }, [setHasLoaded, setShowPreset])

  // Callback ref to catch images that settled before React attached its
  // listeners (browser cache, or a failure before hydration). `complete` is
  // also true for broken images, so it alone doesn't mean success.
  const imgRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !node.complete) {
        return
      }
      if (node.naturalWidth > 0) {
        onLoad()
      } else {
        // Some browsers report naturalWidth 0 for SVGs without intrinsic size
        node.decode().then(onLoad, onError)
      }
    },
    [onLoad, onError],
  )

  const ImageElement = CustomImageComponent || 'img'

  return (
    <div
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      className={twMerge(
        'dark:bg-orbit-900 dark:border-orbit-700 dark:text-orbit-100 relative z-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-50 font-sans text-[10px] text-gray-700',
        size === 'medium'
          ? 'size-10 text-sm'
          : size === 'large'
            ? 'size-16 text-xl'
            : '',
        shape === 'square' ? 'rounded-xl overflow-hidden' : '',
        className,
      )}
    >
      <span className="absolute inset-0 z-2 rounded-[inherit] ring ring-black/10 ring-inset dark:ring-white/10"></span>
      {!avatar_url || showPreset ? (
        preset === 'initials' ? (
          <span>{getInitials(name)}</span>
        ) : (
          <GradientAvatar
            seed={seed}
            pattern={preset}
            size={width ?? height ?? pixels}
            radius="inherit"
            style={{ width: '100%', height: '100%' }}
          />
        )
      ) : (
        <>
          <ImageElement
            ref={imgRef}
            alt=""
            src={avatar_url}
            height={height}
            width={width}
            loading={loading}
            onLoad={onLoad}
            onError={onError}
            className={twMerge(
              'z-1 aspect-square size-full rounded-[inherit] object-cover',
              hasLoaded ? 'opacity-100' : 'opacity-0',
            )}
          />
        </>
      )}
    </div>
  )
}

export const Avatar = (props: ComponentProps<typeof AvatarComponent>) => {
  return <AvatarComponent {...props} key={props.avatar_url} />
}
