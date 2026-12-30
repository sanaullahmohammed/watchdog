import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';
import {
  PLACEHOLDER,
  sourceFiles,
  sqlTemplates,
} from '@/shared/testing/source-scan';

/**
 * A module reads only its own tables, plus the foreign ones listed here.
 *
 * Modules never import each other, but SQL reaches across a boundary without
 * an import, so a join on another module's table is the one coupling that
 * `dependency-cruiser` cannot see. Each such read is a decision, recorded
 * below with its reason. Epic 3 retrospective, item 23.
 *
 * Read with the TypeScript parser: the text of every template tagged `sql` or
 * `<expr>.sql`, fragments included, and never an untagged template. Needs no
 * database; runs with the unit suite.
 */

// This project compiles to CommonJS, so __dirname rather than import.meta.
const MODULES_ROOT = join(__dirname, '../../modules');
const AUTH_SCHEMA = join(__dirname, '../../../db/better-auth-schema.sql');

const authTables = [
  ...readFileSync(AUTH_SCHEMA, 'utf8').matchAll(/create table "([^"]+)"/g),
].map((match) => match[1]);

/** Module -> the tables it owns. `better-auth` is not a module: its group. */
const OWNED: Readonly<Record<string, readonly string[]>> = {
  ai: ['ai_digest_progress', 'ai_drafts', 'ai_settings', 'ai_usage'],
  incident: [
    'incidents',
    'incident_updates',
    'incident_service_impacts',
    'postmortems',
  ],
  maintenance: ['maintenance', 'maintenance_services'],
  monitoring: [
    'monitors',
    'check_results',
    'monitor_ssl_warnings',
    'uptime_rollups',
    'uptime_rollup_progress',
  ],
  service: ['services', 'service_groups'],
  notification: [
    'subscribers',
    'notification_deliveries',
    'notification_cursors',
  ],
  'status-page': [],
  'better-auth': authTables,
};

/**
 * Module -> the foreign tables it may read, each decided on purpose.
 *
 * Reads inside the fragments of `src/shared/db/public-page-sql.ts` are
 * invisible to this scan: it walks `src/modules` only, and blanks every
 * interpolation. A module that interpolates `publicTimelineEntry` reads
 * `incident_updates` through it and must list that table here; one that
 * interpolates `visibleService` must list `services`, and one that
 * interpolates `confirmedIncident` or `confirmedIncidentInSearch` must list
 * `incident_updates`.
 */
const FOREIGN: Readonly<Record<string, readonly string[]>> = {
  // What a draft is written from (stories 7.4, 7.5 and 7.7): the incident, its
  // timeline entries, the services it affects, for an update the organization's
  // other live ones too, and their monitors with their failed checks. The reads
  // of the drafts look up what one became: an entry or a version of the
  // postmortem (story 7.9). A question about uptime reads the services it
  // names and their daily counts (story 7.10), and one about incidents or
  // maintenance those records and the services they affect (story 7.11). A
  // weekly digest reads the incidents, windows and daily counts of its week,
  // and in `uptime_rollup_progress` whether they are all counted (story 7.12).
  ai: [
    'incidents',
    'incident_updates',
    'incident_service_impacts',
    'services',
    'monitors',
    'check_results',
    'postmortems',
    'uptime_rollups',
    'uptime_rollup_progress',
    'maintenance',
    'maintenance_services',
  ],
  // Posting and saving a postmortem read the AI draft that the text began as
  // (stories 7.6 and 7.8).
  incident: ['ai_drafts'],
  maintenance: [],
  notification: [
    // The subscribe route resolves the organization by slug.
    'organization',
    // The notification pass (story 6.6) reads the durable history of public
    // changes, and the services each names, to judge them by the public rule.
    'incident_updates',
    'incidents',
    'incident_service_impacts',
    'maintenance',
    'maintenance_services',
    'services',
  ],
  // The due query and the at-threshold query (Story 5.16) skip archived
  // services (Story 5.8).
  monitoring: ['services'],
  // The status computation reads what bears on a service's status.
  service: [
    'incidents',
    'incident_service_impacts',
    'maintenance',
    'maintenance_services',
    // Monitor state feeds service status (Story 5.10).
    'monitors',
  ],
  // The public page is assembled from every other module's tables, and
  // resolves the organization by slug.
  'status-page': [
    'services',
    'service_groups',
    'incidents',
    'incident_service_impacts',
    'incident_updates',
    'maintenance',
    'maintenance_services',
    'organization',
    'uptime_rollups',
  ],
};

const KEYWORDS = new Set([
  'set',
  'select',
  'only',
  'lateral',
  'values',
  'where',
  'order',
  'limit',
  'of',
  'skip',
  'nowait',
  'locked',
  'and',
  'or',
  'not',
  'on',
  'conflict',
  'as',
  'using',
  'returning',
  'for',
  'key',
  'share',
  'no',
  'distinct',
  'default',
  // A function over its own arguments, which reads no table.
  'unnest',
]);

/** Table names a piece of SQL reads or writes. */
function tablesIn(text: string): string[] {
  const clean = text.replace(/--[^\n]*/g, ' ').toLowerCase();
  const tables: string[] = [];
  const pattern =
    /\b(?:from|join|into|update)\s+("[^"]+"(?:\."[^"]+")?|[a-z_][\w]*(?:\.[a-z_][\w]*)?|\(|\uE000)/g;
  for (const match of clean.matchAll(pattern)) {
    const name = match[1];
    if (name === '(' || name === PLACEHOLDER || KEYWORDS.has(name)) continue;
    tables.push(name.replace(/"/g, '').replace(/^public\./, ''));
  }
  return tables;
}

type Read = { module: string; table: string; file: string };

function readsIn(source: string, module: string, file: string): Read[] {
  return sqlTemplates(source).flatMap((text) =>
    tablesIn(text).map((table) => ({ module, table, file })),
  );
}

/** The reads that neither belong to the module nor are allowlisted. */
function violations(reads: readonly Read[]): string[] {
  const known = new Set(Object.values(OWNED).flat());
  return reads.flatMap(({ module, table, file }) => {
    const own = OWNED[module] ?? [];
    const allowed = FOREIGN[module] ?? [];
    if (own.includes(table) || allowed.includes(table)) return [];
    return [
      known.has(table)
        ? `module ${module} reads foreign table ${table} in ${file}; allowlist it deliberately or stop`
        : `module ${module} reads table ${table} in ${file}, which no module owns; add it to a map`,
    ];
  });
}

function allReads(): Read[] {
  return sourceFiles(MODULES_ROOT).flatMap((path) => {
    const rel = relative(MODULES_ROOT, path);
    return readsIn(readFileSync(path, 'utf8'), rel.split(sep)[0], rel);
  });
}

describe('foreign table reads', () => {
  it('keeps every module to its own tables and its allowlist', () => {
    const reads = allReads();
    assert.ok(sourceFiles(MODULES_ROOT).length > 0, 'found no source files');
    assert.ok(reads.length > 0, 'found no table reads');
    assert.deepEqual(violations(reads), []);
  });

  it('lists no foreign table that its module no longer reads', () => {
    const reads = allReads();
    const stale = Object.entries(FOREIGN).flatMap(([module, tables]) =>
      tables
        .filter(
          (table) =>
            !reads.some((r) => r.module === module && r.table === table),
        )
        .map(
          (table) => `module ${module} allowlists ${table} but never reads it`,
        ),
    );
    assert.deepEqual(stale, []);
  });

  it('fails on an unlisted foreign read, naming module, table and file', () => {
    const reads = readsIn(
      'const rows = await tx.sql`select * from incidents i join services s on s.id = i.x`;',
      'monitoring',
      'monitoring/database/synthetic.ts',
    );
    assert.deepEqual(violations(reads), [
      'module monitoring reads foreign table incidents in monitoring/database/synthetic.ts; allowlist it deliberately or stop',
    ]);
  });

  it('fails on a table that no map lists', () => {
    const reads = readsIn(
      'await sql`insert into mystery_table (a) values (1)`;',
      'service',
      'service/x.ts',
    );
    assert.match(violations(reads)[0], /service reads table mystery_table/);
  });

  it('ignores comments, untagged templates and interpolation after from', () => {
    const source = [
      'const a = `select * from incidents`;',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under scan
      'const b = sql`select 1 -- from incidents\n from services where x is distinct from ${y} for no key update`;',
    ].join('\n');
    assert.deepEqual(
      readsIn(source, 'service', 'f.ts').map((r) => r.table),
      ['services'],
    );
  });

  it('unquotes identifiers and drops public.', () => {
    assert.deepEqual(
      tablesIn('select 1 from "organization" o join public.monitors m on 1=1'),
      ['organization', 'monitors'],
    );
  });
});
