import { ZaehlwerkDashboard } from './dashboard.js';
import { defineUi } from './ui/index.js';

export const DASHBOARD_NAME = '@zaehlwerk/dashboard' as const;

if (typeof customElements !== 'undefined') defineUi();

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zaehlwerk-dashboard')
)
  customElements.define('zaehlwerk-dashboard', ZaehlwerkDashboard);

export { ZaehlwerkDashboard };
export { ApiClient, statsParams, type FetchLike } from './api/client.js';
export { ApiError, type PageState } from './api/errors.js';
export type * from './api/types.js';
export * from './period.js';
export * from './view-state.js';
