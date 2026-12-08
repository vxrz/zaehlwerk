import { css } from 'lit';

/** Tokens, light and dark (design "Theming"). A host overrides the ones it needs. */
export const tokens = css`
  :host {
    --zw-font: system-ui, sans-serif;
    --zw-surface: #ffffff;
    --zw-page: #f8f9fa;
    --zw-text: #191919;
    --zw-text-muted: #666666;
    --zw-border: #e7e7e7;
    --zw-accent: #257de0;
    --zw-focus: var(--zw-accent);
    --zw-compare: #8a8a8a;
    --zw-hatch: rgb(102 102 102 / 0.3);
    --zw-series-1: #257de0;
    --zw-series-2: #c9531a;
    --zw-series-3: #008a6e;
    --zw-warning: #9a6700;
    --zw-radius: 8px;
    color-scheme: light;
  }
  :host([theme='dark']) {
    --zw-surface: #242424;
    --zw-page: #1a1a1a;
    --zw-text: #efefef;
    --zw-text-muted: #a3a3a3;
    --zw-border: #383838;
    --zw-accent: #338ced;
    --zw-compare: #7a7a7a;
    --zw-hatch: rgb(163 163 163 / 0.3);
    --zw-series-1: #338ced;
    --zw-series-2: #e76624;
    --zw-series-3: #00a888;
    --zw-warning: #fbb315;
    color-scheme: dark;
  }
  /* The dark values below repeat the theme=dark block above; keep the two in sync. */
  @media (prefers-color-scheme: dark) {
    :host(:not([theme='light']):not([theme='dark'])),
    :host([theme='auto']) {
      --zw-surface: #242424;
      --zw-page: #1a1a1a;
      --zw-text: #efefef;
      --zw-text-muted: #a3a3a3;
      --zw-border: #383838;
      --zw-accent: #338ced;
      --zw-compare: #7a7a7a;
      --zw-hatch: rgb(163 163 163 / 0.3);
      --zw-series-1: #338ced;
      --zw-series-2: #e76624;
      --zw-series-3: #00a888;
      --zw-warning: #fbb315;
      color-scheme: dark;
    }
  }
  @media (forced-colors: active) {
    :host {
      --zw-accent: Highlight;
      --zw-focus: Highlight;
      --zw-border: CanvasText;
      --zw-text: CanvasText;
      --zw-text-muted: CanvasText;
      --zw-surface: Canvas;
      --zw-page: Canvas;
      --zw-warning: CanvasText;
      --zw-compare: GrayText;
      --zw-series-1: Highlight;
      --zw-series-2: CanvasText;
      --zw-series-3: GrayText;
    }
  }
`;

export const styles = css`
  :host {
    display: block;
    font-family: var(--zw-font);
    color: var(--zw-text);
    background: var(--zw-page);
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  main {
    padding: 16px;
  }
  h2 {
    margin: 0;
    font-size: 1.25rem;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  p {
    margin: 0 0 8px;
  }
  .muted {
    color: var(--zw-text-muted);
  }
  .export-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px 16px;
    margin-bottom: 8px;
  }
  .vh {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .export-row p {
    margin: 0;
  }
  .export[aria-disabled='true'] {
    cursor: default;
    color: var(--zw-text-muted);
  }
  header,
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
  }
  header {
    margin-bottom: 12px;
  }
  .filters {
    margin-bottom: 12px;
  }
  button,
  select,
  input {
    font: inherit;
    color: var(--zw-text);
    background: var(--zw-surface);
    border: 1px solid var(--zw-border);
    border-radius: var(--zw-radius);
    min-height: 32px;
    min-width: 24px;
    padding: 4px 12px;
  }
  button {
    cursor: pointer;
  }
  input[type='checkbox'] {
    min-height: 0;
    width: 18px;
    height: 18px;
    padding: 0;
    accent-color: var(--zw-accent);
  }
  :focus-visible {
    outline: 2px solid var(--zw-focus);
    outline-offset: 2px;
  }
  .banner {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
    padding: 8px 12px;
    background: var(--zw-surface);
    border: 1px solid var(--zw-warning);
    border-radius: var(--zw-radius);
  }
  .banner .icon {
    color: var(--zw-warning);
  }
  .menu-wrap {
    position: relative;
  }
  .popup {
    position: absolute;
    z-index: 2;
    top: 100%;
    left: 0;
    min-width: 220px;
    margin-top: 4px;
    padding: 4px;
    background: var(--zw-surface);
    border: 1px solid var(--zw-border);
    border-radius: var(--zw-radius);
  }
  .popup[hidden] {
    display: none;
  }
  [role='menu'] button {
    display: block;
    width: 100%;
    text-align: left;
    border-color: transparent;
    min-height: 32px;
  }
  [role='menu'] button[aria-checked='true'] {
    font-weight: 600;
    border-color: var(--zw-accent);
  }
  .menu-foot {
    padding: 4px 12px;
    font-size: 0.875rem;
    color: var(--zw-text-muted);
  }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--zw-border);
  }
  [role='tab'] {
    border-color: transparent;
    border-bottom: 3px solid transparent;
    border-radius: var(--zw-radius) var(--zw-radius) 0 0;
    background: transparent;
  }
  [role='tab'][aria-selected='true'] {
    font-weight: 600;
    border-bottom-color: var(--zw-accent);
  }
  .select-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }
  .card {
    padding: 16px;
    background: var(--zw-surface);
    border: 1px solid var(--zw-border);
    border-radius: var(--zw-radius);
  }
  dialog {
    max-width: min(560px, calc(100vw - 32px));
    padding: 16px;
    color: var(--zw-text);
    background: var(--zw-surface);
    border: 1px solid var(--zw-border);
    border-radius: var(--zw-radius);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  dialog form,
  .field {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .error {
    color: var(--zw-text);
    border-left: 3px solid var(--zw-warning);
    padding-left: 8px;
  }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      transition: none !important;
      animation: none !important;
    }
  }
  @media (forced-colors: active) {
    button,
    select,
    input,
    .card,
    dialog,
    .popup {
      border-color: CanvasText;
    }
    [role='tab'][aria-selected='true'] {
      border-bottom-color: Highlight;
    }
  }
`;
