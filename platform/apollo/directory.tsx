import { type ReactNode } from 'react'
import AppDirectory, {
  categoryIcons,
} from '@orbit/core/screens/app-directory-clean'
import { Standalone, go } from './screen'

export type Product = {
  id: string
  name: string
  category: string
  description: string
  connected: boolean
  href: string
  logo?: ReactNode
  available?: boolean
}

// Selecting an application opens the owning service's access review. The
// directory cannot confer or withdraw a permission from a click.
export function Directory({
  products,
  title = 'Products',
  subtitle,
  learn = '/products/',
  embedded = false,
}: {
  products: Product[]
  title?: string
  subtitle: string
  learn?: string
  embedded?: boolean
}) {
  const labels = Array.from(
    new Set(products.map((p) => p.category).filter(Boolean)),
  )
  const categories = [
    { id: 'essentials', label: 'Essentials', icon: categoryIcons.essentials },
    { id: 'all', label: 'All apps', icon: categoryIcons.all },
    ...labels.map((label) => ({
      id: label,
      label,
      icon:
        label === 'Applications'
          ? categoryIcons.product
          : label === 'Infrastructure'
            ? categoryIcons.development
            : categoryIcons.docs,
    })),
  ]
  const apps = products.map((p, index) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    vendor: 'Admetos',
    categories: [p.category],
    essential: p.connected || (p.available ?? index < 6),
    connected: p.connected,
    logo: p.logo ?? null,
  }))
  if (!apps.some((app) => app.essential))
    apps.slice(0, 6).forEach((app) => {
      app.essential = true
    })
  const content = (
    <div
      onClickCapture={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('.ui-adc__link')) {
          event.preventDefault()
          event.stopPropagation()
          go(learn)
          return
        }
        const name = target
          .closest('.ui-adc__connect')
          ?.closest('li')
          ?.querySelector('.ui-adc__name-text')?.textContent
        const product = products.find((p) => p.name === name)
        if (!product) return
        event.stopPropagation()
        event.preventDefault()
        go(product.href)
      }}
    >
      <AppDirectory
        title={title}
        subtitle={subtitle}
        categories={categories}
        apps={apps}
        onToggle={(app) => {
          const product = products.find((p) => p.id === app.id)
          if (product) go(product.href)
        }}
      />
    </div>
  )
  return embedded ? content : <Standalone wide>{content}</Standalone>
}
