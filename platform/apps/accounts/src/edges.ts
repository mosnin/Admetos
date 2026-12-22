// Decorative siblings of the scrolling content. No client initialization.
const layers = Array.from({ length: 8 }, (_, n) => `<div class="layer blur-${n+1}"></div>`).join("");
export const edges = ["top","bottom"].map(side =>
  `<div class="progressive-blur ${side}-blur" aria-hidden="true">${layers}</div>`).join("");
export const edgeStyle = '<link rel="stylesheet" href="/assets/progressive-blur.css">';
