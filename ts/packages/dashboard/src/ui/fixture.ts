import { tokens } from '../styles.js';
import { defineUi } from './index.js';

/** Browser tests only: the light tokens on the document, and the elements. */
export function setup(): void {
  defineUi();
  const light = /:host\s*\{[^}]*\}/.exec(tokens.cssText)?.[0] ?? '';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(light.replace(':host', ':root'));
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

const mounted: Element[] = [];
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function mount<E extends HTMLElement>(
  tag: string,
  props: Record<string, unknown>,
  width = '700px',
  children?: Node,
): E {
  const el = document.createElement(tag) as E;
  Object.assign(el, props);
  el.style.width = width;
  if (children) el.append(children);
  document.body.append(el);
  mounted.push(el);
  return el;
}
export const cleanup = () => {
  for (const el of mounted.splice(0)) el.remove();
};
