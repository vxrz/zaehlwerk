import { createHash } from 'node:crypto';
import { resolveConfig } from '../core/config.js';
import type { DatabaseInput, ZaehlwerkConfig } from '../core/config.js';
import type { Goal } from '../query/funnel.js';
import type {
  HashKept,
  IdentitySource,
  ProfileId,
  TimeResolution,
} from '../profiles.js';
import { loadProfiles } from '../profiles.js';
import { VERSION } from '../version.js';

/** A host function, named but never shown. */
export type HostRule = 'host_rule';

/**
 * What one configuration records, keeps, shows and refuses (`spec/SPEC.md`,
 * "Compliance description"). Plain data, the same in every SDK.
 */
export interface ComplianceDescription {
  format: 1;
  app: string;
  profile: {
    id: string;
    for: string;
    /** Present for a profile the host defines. */
    custom?: true;
    extends?: ProfileId;
    weakening_refused: true;
  };
  page_views: {
    name: 'route_template';
    server: 'html' | 'all' | 'none' | HostRule;
    excluded_routes: string[];
    bots: 'excluded';
    collector: {
      enabled: boolean;
      routes: string[] | HostRule | 'any' | null;
      routes_required: boolean;
      origins: string[];
    };
  };
  fields: {
    time: TimeResolution;
    kind_and_name: true;
    props: 'allow_listed';
    visitor_hash: true;
    referrer_host: boolean;
    utm_source: boolean;
    country: boolean;
    device_class: true;
  };
  visitor: {
    identity: IdentitySource[];
    hash: 'sha256_daily_salt';
    hash_kept: HashKept;
    salt_kept: 'until_day_close';
    linkable_across_days: false;
    device_storage: 'none';
  };
  events: {
    declared: string[];
    props: Record<string, string[]>;
    other_names: 'recorded_without_props';
    other_props: 'dropped';
    /** Present only when the host declares such names. */
    without_person?: string[];
  };
  /** Present only when goals are configured: id to definition. */
  goals?: Record<string, Goal>;
  /** Present only when funnels are configured (decision 0015). */
  funnels?: {
    /** Funnel id to its goal ids, in order. */
    steps: Record<string, string[]>;
    linked: 'same_utc_day';
    time_order: 'not_checked';
    min_k: number;
    /**
     * Present only when a custom profile allows funnels that the built-in
     * profile it extends refuses: that profile's id.
     */
    refused_by?: ProfileId;
  };
  /** Present only when entry pages are configured (decision 0016). */
  entry_pages?: {
    entry: 'route_of_first_time_bucket';
    single_page: 'exactly_one_view';
    linked: 'same_utc_day';
    min_k: number;
    /**
     * Present only when a custom profile allows entry pages that the
     * built-in profile it extends refuses: that profile's id.
     */
    refused_by?: ProfileId;
  };
  retention: {
    raw_events: { days: number } | 'day_close';
    rollup_hour_months: number | false;
    rollup_day_months: number | false;
    access_log: 'host';
    jobs: 'auto' | 'manual' | 'host_driver';
  };
  answers: {
    time_resolution: TimeResolution;
    k: { value: number; default: number; min: number };
    rows_below_k: 'shown_without_numbers' | 'left_out';
    per_person_views: boolean;
    max_period_days: number;
    visitors_across_days: 'visitor_days';
  };
  access: {
    authorize: 'host_callback';
    actor: 'host_id_or_anonymous';
    access_log: { enabled: boolean; required: boolean; exportable: boolean };
    access_log_entry: string[];
  };
  never_recorded: string[];
  /** Present only when the host sets `now`: times come from its clock. */
  clock?: 'host';
  software: { name: 'zaehlwerk'; version: string };
  fingerprint: string;
}

/** A configuration as `createZaehlwerk` takes it; `database` may be left out. */
export type DescribableConfig = Omit<ZaehlwerkConfig, 'database'> & {
  database?: DatabaseInput;
};

/** Stands in for the database: validation only checks that one is given. */
const NO_DATABASE: DatabaseInput = {
  sync: {
    run: () => ({ changes: 0 }),
    get: () => undefined,
    all: () => [],
    tx: (fn) => fn(),
  },
};

const sorted = (list: readonly string[]): string[] => [...new Set(list)].sort();

/** JSON with keys sorted at every level and no white space. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Describes what this configuration records, keeps, shows and refuses.
 * Validates like `createZaehlwerk` and throws `ZaehlwerkConfigError` for a
 * configuration it would refuse. Opens nothing and calls no callback.
 */
export function describeConfiguration(
  config: DescribableConfig,
): ComplianceDescription {
  const c = resolveConfig({
    ...config,
    database: config.database ?? NO_DATABASE,
  });
  const p = c.profile;
  const country = p.country.allowed && c.country !== undefined;
  const referrer = p.referrer_host;
  const routes = c.collector === false ? undefined : c.collector.routes;
  const collectorRoutes =
    c.collector === false
      ? null
      : routes === undefined
        ? ('any' as const)
        : typeof routes === 'function'
          ? ('host_rule' as const)
          : sorted(routes);

  const props: Record<string, string[]> = {};
  for (const name of Object.keys(c.props).sort())
    props[name] = sorted(c.props[name] ?? []);

  const goals: Record<string, Goal> = {};
  for (const id of Object.keys(c.goals).sort()) {
    const g = c.goals[id];
    if (g !== undefined) goals[id] = g;
  }
  const funnels: Record<string, string[]> = {};
  for (const id of Object.keys(c.funnels).sort())
    funnels[id] = [...(c.funnels[id] ?? [])];
  const base = c.custom?.extends;
  const refusedBy =
    base !== undefined && !loadProfiles()[base].funnels.allowed
      ? base
      : undefined;
  const entryRefusedBy =
    base !== undefined && !loadProfiles()[base].entry_pages.allowed
      ? base
      : undefined;

  const body: Omit<ComplianceDescription, 'software' | 'fingerprint'> = {
    format: 1,
    app: c.app,
    profile: {
      id: c.profileId,
      for: p.for,
      ...(c.custom === undefined ? {} : { custom: true as const }),
      ...(c.custom?.extends === undefined ? {} : { extends: c.custom.extends }),
      weakening_refused: true,
    },
    page_views: {
      name: 'route_template',
      server: typeof c.views === 'function' ? 'host_rule' : c.views,
      excluded_routes: sorted(
        c.exclude.map((r) => (typeof r === 'string' ? r : String(r))),
      ),
      bots: 'excluded',
      collector: {
        enabled: c.collector !== false,
        routes: collectorRoutes,
        routes_required: p.collector.routes_required,
        origins: c.collector === false ? [] : sorted(c.collector.origins ?? []),
      },
    },
    fields: {
      time: p.time_resolution,
      kind_and_name: true,
      props: 'allow_listed',
      visitor_hash: true,
      referrer_host: referrer,
      // No SDK records utm_source yet, whatever the profile allows; when
      // one does, this and never_recorded follow p.utm_source.
      utm_source: false,
      country,
      device_class: true,
    },
    visitor: {
      identity: p.visitor.identity.filter(
        (s) => s !== 'user_id' || c.identify !== undefined,
      ),
      hash: 'sha256_daily_salt',
      hash_kept: p.visitor.hash_kept,
      salt_kept: 'until_day_close',
      linkable_across_days: false,
      device_storage: p.device_storage,
    },
    events: {
      declared: sorted([...c.events, ...Object.keys(c.props)]),
      props,
      other_names: 'recorded_without_props',
      other_props: 'dropped',
      ...(c.eventsWithoutPerson.length > 0
        ? { without_person: sorted(c.eventsWithoutPerson) }
        : {}),
    },
    ...(Object.keys(goals).length > 0 ? { goals } : {}),
    ...(Object.keys(funnels).length > 0
      ? {
          funnels: {
            steps: funnels,
            linked: 'same_utc_day' as const,
            time_order: 'not_checked' as const,
            min_k: p.funnels.min_k,
            ...(refusedBy === undefined ? {} : { refused_by: refusedBy }),
          },
        }
      : {}),
    ...(c.entryPages
      ? {
          entry_pages: {
            entry: 'route_of_first_time_bucket' as const,
            single_page: 'exactly_one_view' as const,
            linked: 'same_utc_day' as const,
            min_k: p.entry_pages.min_k,
            ...(entryRefusedBy === undefined
              ? {}
              : { refused_by: entryRefusedBy }),
          },
        }
      : {}),
    retention: {
      raw_events:
        p.raw_retention === 'day_close'
          ? 'day_close'
          : { days: c.retention.rawDays ?? p.raw_retention },
      rollup_hour_months: p.rollups.hour.enabled
        ? (c.retention.rollupHourMonths ?? p.rollups.hour.retention_months)
        : false,
      rollup_day_months: p.rollups.day.enabled
        ? (c.retention.rollupDayMonths ?? p.rollups.day.retention_months)
        : false,
      access_log: 'host',
      jobs: typeof c.jobs === 'string' ? c.jobs : 'host_driver',
    },
    answers: {
      time_resolution: p.time_resolution,
      k: { value: c.k, default: p.k.default, min: p.k.min },
      rows_below_k:
        p.query.suppressed_rows === 'hide'
          ? 'left_out'
          : 'shown_without_numbers',
      per_person_views: p.per_person_views,
      max_period_days: c.maxPeriodDays,
      visitors_across_days: 'visitor_days',
    },
    access: {
      authorize: 'host_callback',
      actor: 'host_id_or_anonymous',
      access_log: {
        enabled: c.accessLog,
        required: p.access_log.required,
        exportable: c.accessLog && p.access_log.exportable,
      },
      access_log_entry: ['at', 'app', 'actor', 'action', 'question', 'outcome'],
    },
    never_recorded: [
      'full_urls',
      'query_strings',
      'ip_addresses',
      'user_agents',
      'visitor_user_ids',
      'cookies_or_device_storage',
      ...(referrer ? [] : ['referrer_host']),
      'utm_source',
      ...(country ? [] : ['country']),
    ],
    ...(c.now === undefined ? {} : { clock: 'host' as const }),
  };
  const digest = createHash('sha256').update(canonicalJson(body)).digest('hex');
  return {
    ...body,
    software: { name: 'zaehlwerk', version: VERSION },
    fingerprint: `sha256:${digest}`,
  };
}
