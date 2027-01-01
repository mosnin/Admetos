import { Avatar } from '@orbit/core/screens/avatar-clean'
import { appName } from '../lib/format'
export function BrandLogo({
  brand,
  size = 24,
}: {
  brand: string
  size?: number
}) {
  return (
    <Avatar
      name={appName(brand)}
      seed={brand}
      shape="square"
      size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20}
    />
  )
}
