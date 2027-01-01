// The public registry has the same shape as the Orbit example's navigation data.
const sections = Array.from(document.querySelectorAll('nav[data-section]'))
export const navSections = sections.map((section) => ({
  title: section.getAttribute('data-section')!,
  items: Array.from(section.querySelectorAll('a')).map((a) => ({
    title: a.textContent!.trim(),
    href: a.getAttribute('href')!,
    description: a.dataset.description ?? '',
  })),
}))
function items(name: string) {
  return navSections.find((s) => s.title === name)?.items ?? []
}
export const guideItems = items('Products')
export const foundationItems = items('Platform')
export const componentItems = items('Resources')
export const specialItems = items('Company')
export const SOURCE_PATHS = {}
