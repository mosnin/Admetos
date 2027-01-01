// The supplied example has literal strings. Bind only its messages and destinations.
// Component imports, JSX structure, classes and visual props stay with the example.
const copy = new Map([
  ['Orbit', 'Admetos'],
  ['Design System', 'Workspace'],
  ['Search Orbit', 'Search Admetos'],
  [
    'Components, tokens and motion for product interfaces',
    'One workspace for people and agents',
  ],
  ['Try the sandbox', 'Open workspace'],
  ['/guides/sandbox', 'https://admetos.si/dashboard'],
  ['Design checklist', 'Browse products'],
  ['/guides/checklist', '/products/'],
  ['Principles', 'Your workspace'],
  [
    'Three rules govern every decision in the system. They are why Orbit looks the way it does, and the bar each component is held to.',
    'Connect your products, choose what agents can do and review their work from one account.',
  ],
  ['Design by subtraction', 'Choose a workspace'],
  [
    'Start with everything. Remove until only what is necessary remains. Then remove one more thing. What survives is the design.',
    'Start in your personal workspace or open a workspace you share with your team.',
  ],
  [
    'Orbit ships one spacing scale, a handful of radii, and a small set of semantic colors. The constraint is the feature. Shared values keep controls consistent across screens.',
    'Each workspace has its own members, products and permissions. Switch workspaces to see what you can use there.',
  ],
  ['Derived, not decorated', 'Connect a product'],
  [
    'Every element should feel like it emerged from an underlying rule, not a preference. Beauty is an outcome of correctness, not ornament.',
    'Find the product you need and check its access before connecting it.',
  ],
  [
    'Color resolves from light-dark(), spacing from a single scale, motion from physical curves. You author one styling pass and dark mode is free, because the values are computed rather than handpicked.',
    'The directory shows what is connected. An administrator can review a registered product’s permissions and decide whether to install it.',
  ],
  ['Precision as respect', 'Give an agent access'],
  [
    'An imprecise pixel, word, or interaction signals that we do not understand the people we build for. Precision is not a quality bar, it is a form of respect.',
    'Register an agent or connect your AI client to the workspace that owns the work.',
  ],
  [
    'Box uses typed props to connect layout, spacing and color to the same tokens across the app.',
    'Choose the permissions it needs. Check workspace activity to see what happened and review any requests waiting for a decision.',
  ],
  ['Guides', 'Products'],
  ['Foundations', 'Platform'],
  ['Components', 'Resources'],
  ['Special components', 'Company'],
])
export function siteCopy() {
  function message(node) {
    const key = node.value.trim().replace(/\s+/g, ' ')
    if (copy.has(key)) node.value = copy.get(key)
  }
  return {
    visitor: {
      JSXText({ node }) {
        message(node)
      },
      StringLiteral({ node, parent }) {
        if (
          (parent.type === 'JSXAttribute' &&
            ['href', 'title', 'aria-label', 'placeholder'].includes(
              parent.name.name,
            )) ||
          (parent.type === 'ObjectProperty' &&
            ['title', 'lead', 'body'].includes(parent.key.name))
        )
          message(node)
      },
    },
  }
}
