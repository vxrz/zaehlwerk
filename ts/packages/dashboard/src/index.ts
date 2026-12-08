import { ZaehlwerkChart } from './chart/chart.js';
import { ZaehlwerkDashboard } from './dashboard.js';
import './filter-bar.js';
import './screens/events.js';
import './screens/overview.js';
import './screens/pages.js';
import { defineUi } from './ui/index.js';

if (typeof customElements !== 'undefined') defineUi();

export const DASHBOARD_NAME = '@zaehlwerk/dashboard' as const;

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zaehlwerk-dashboard')
)
  customElements.define('zaehlwerk-dashboard', ZaehlwerkDashboard);

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zaehlwerk-chart')
)
  customElements.define('zaehlwerk-chart', ZaehlwerkChart);

export { ZaehlwerkChart, ZaehlwerkDashboard };
export {
  parseChart,
  type ChartSpec,
  type ChartType,
} from './chart/question.js';
export { ApiClient, statsParams, type FetchLike } from './api/client.js';
export { ApiError, type PageState } from './api/errors.js';
export type * from './api/types.js';
export * from './period.js';
export * from './view-state.js';
