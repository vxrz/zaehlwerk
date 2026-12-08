import type { Meta } from './api/types.js';
import { SECTIONS, type Section } from './view-state.js';

/** The dimension a section needs, where it needs one. */
const NEEDS: Partial<Record<Section, string>> = {
  pages: 'route',
  events: 'name',
  goals: 'goal',
  sources: 'referrer_host',
  devices: 'device',
  countries: 'country',
};

/** Whether the caller may use the stats endpoints. */
export const canView = (meta: Meta) => meta.rights.view;

/** Whether the caller may read the access log (needs `audit` or `admin`). */
export const canAudit = (meta: Meta) =>
  meta.access_log && (meta.rights.audit || meta.rights.admin);

/** The caller can see something at all. */
export const hasAnyRight = (meta: Meta) => canView(meta) || canAudit(meta);

/** Group by module is offered only once meta lists the dimension. */
export const canGroupByModule = (meta: Meta) =>
  meta.dimensions.includes('module');

/**
 * The sections meta and the person's rights allow, in the host's order
 * (`listed`) or the design's. A listed section that is not allowed is left
 * out.
 */
export function allowedSections(meta: Meta, listed: Section[]): Section[] {
  const allowed = (s: Section): boolean => {
    if (s === 'access-log') return canAudit(meta);
    if (!canView(meta)) return false;
    if (s === 'unused') return meta.routes.length + meta.events.length > 0;
    const need = NEEDS[s];
    return need === undefined || meta.dimensions.includes(need);
  };
  return (listed.length > 0 ? listed : [...SECTIONS]).filter(allowed);
}
