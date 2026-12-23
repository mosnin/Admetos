declare module "*shaders/background.js" {
  export function mount(canvas: HTMLCanvasElement): undefined | (() => void);
}
