/**
 * The root of the editor chunk: every surface that only an open document shows. Nothing on the home
 * path imports this module by value; `editor-store.ts` reaches it through one dynamic `import()`,
 * so the layout and everything it brings (the viewer, the mark layers, the panels, the operation
 * writers, their icons) leave the first-paint graph.
 */

export { EditorSurface, type EditorSurfaceProps } from './EditorSurface';
