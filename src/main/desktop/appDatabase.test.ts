import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Db, openDatabase } from '../../core/db/database'
import { migrate } from '../../core/db/migrations'
import { DomainError } from '../../core/errors'
import { thrownBy } from '../../test/thrownBy'
import { APP_MIGRATIONS, openAppDatabase } from './appDatabase'

const tempDirs: string[] = []
const openDbs: Db[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dm-appdb-test-'))
  tempDirs.push(dir)
  return dir
}

function open(dir: string): Db {
  const db = openAppDatabase(dir)
  openDbs.push(db)
  return db
}

function insertAgent(db: Db, id: string, kind: string): void {
  db.run(
    `INSERT INTO agents (id, kind, display_name, executable_path, connected_via, connected_at, last_probed)
     VALUES (?, ?, 'Agent', '/bin/agent', 'found', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    id,
    kind
  )
}

/** The custom rows of the fixture: one per protocol a custom CLI could speak before chats became terminals. */
const ACP_ROW = { id: 'cu_01m6acp00000000000000000aa', protocol: 'acp', display_name: 'a8s over ACP', executable_path: '/Users/me/.local/bin/a8s', args_json: '["start","{folder}","--mode","acp"]', version: '0.79.0', reported_name: 'omp' }
const CODEX_ROW = { id: 'cu_01m6codex000000000000000bb', protocol: 'codex', display_name: 'My Codex', executable_path: '/opt/tools/codex', args_json: '["app-server"]', version: '0.9.1', reported_name: 'codex_cli_rs' }
const CLAUDE_ROW = { id: 'cu_01m6c1aude00000000000000cc', protocol: 'claude', display_name: 'My Claude', executable_path: '/Users/me/.local/bin/claude', args_json: '["--model","haiku"]', version: null, reported_name: null }

/**
 * Writes `<dir>/app.sqlite` at today's schema (v2, as the build before terminal chats left it): a built-in Codex
 * row, one custom row per protocol, and a folder default on the ACP row.
 */
function writeTodaysAppSqlite(dir: string): void {
  const raw = openDatabase(join(dir, 'app.sqlite'))
  migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 2))
  raw.run(
    `INSERT INTO agents (id, kind, protocol, display_name, executable_path, args_json, version, reported_name, connected_via, connected_at, last_probed)
     VALUES ('codex', 'codex', 'codex', 'Codex', '/usr/local/bin/codex', '[]', '0.9.1', NULL, 'found', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z')`
  )
  for (const row of [ACP_ROW, CODEX_ROW, CLAUDE_ROW]) {
    raw.run(
      `INSERT INTO agents (id, kind, protocol, display_name, executable_path, args_json, version, reported_name, connected_via, connected_at, last_probed)
       VALUES (?, 'custom', ?, ?, ?, ?, ?, ?, 'custom', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z')`,
      row.id,
      row.protocol,
      row.display_name,
      row.executable_path,
      row.args_json,
      row.version,
      row.reported_name
    )
  }
  raw.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repos/a', ?, '2026-10-03T00:00:00Z')", ACP_ROW.id)
  raw.run("INSERT INTO app_meta (key, value) VALUES ('legacy_import', 'done')")
  expect(raw.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(2)
  raw.close()
}

/** The fixture at today's schema, opened (and so upgraded) by this build. */
function upgraded(): Db {
  const dir = tempDir()
  writeTodaysAppSqlite(dir)
  return open(dir)
}

function columnsOf(db: Db, table: string): string[] {
  return db.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).map((column) => column.name)
}

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('openAppDatabase', () => {
  it('creates app.sqlite at user_version 14 with the agent and cult tables', () => {
    const dir = tempDir()
    const db = open(dir)
    expect(existsSync(join(dir, 'app.sqlite'))).toBe(true)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence' ORDER BY name")
      .map((row) => row.name)
    expect(tables).toEqual([
      'agents',
      'app_meta',
      'cult_documents',
      'cult_events',
      'cult_job_exports',
      'cult_job_resumes',
      'cult_job_verdicts',
      'cult_jobs',
      'cult_members',
      'cult_petitions',
      'cult_pipeline',
      'cult_pipeline_cursors',
      'cult_plan_bindings',
      'cult_portfolio_folders',
      'cult_role_slots',
      'cult_run_worker_types',
      'cult_runs',
      'cult_specialist_reports',
      'cult_syntheses',
      'cults',
      'folder_agent_defaults',
      'usage_events'
    ])
  })

  it('stores an agent with no protocol and no handshake result, and whether it needs review', () => {
    const db = open(tempDir())
    expect(columnsOf(db, 'agents')).toEqual([
      'id',
      'kind',
      'display_name',
      'executable_path',
      'args_json',
      'version',
      'connected_via',
      'connected_at',
      'last_probed',
      'needs_review'
    ])
  })

})

describe('openAppDatabase on a file already there', () => {
  it('applies nothing when reopened', () => {
    const dir = tempDir()
    open(dir).close()
    openDbs.length = 0
    const db = open(dir)
    expect(migrate(db, APP_MIGRATIONS)).toEqual({ from: 14, to: 14 })
  })

  it('refuses a database at a newer user_version with incompatible_schema', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    raw.exec('PRAGMA user_version = 15')
    raw.close()
    const error = thrownBy(() => open(dir))
    expect(error).toBeInstanceOf(DomainError)
    expect((error as DomainError).code).toBe('incompatible_schema')
  })

  it('upgrades a v1 file, keeping its agent rows', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version === 1))
    raw.run(
      `INSERT INTO agents (id, kind, protocol, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed)
       VALUES ('cu_1', 'custom', 'acp', 'a8s custom', '/bin/a8s', '["{folder}"]', '18.11.2', 'custom', 't', 't')`
    )
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(db.get('SELECT id, args_json, needs_review FROM agents')).toEqual({ id: 'cu_1', args_json: '["{folder}"]', needs_review: 1 })
  })
})

describe('upgrading an app.sqlite at today’s schema (v2): the protocol goes, ACP and Codex custom rows need review', () => {
  it('drops the protocol column, and the agent name the handshake reported', () => {
    const db = upgraded()
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(columnsOf(db, 'agents')).not.toContain('protocol')
    expect(columnsOf(db, 'agents')).not.toContain('reported_name')
    expect(db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'agents'")?.sql).not.toMatch(/protocol|reported_name/)
  })

  it('marks the ACP and Codex custom rows for review, and leaves the Claude-protocol row and the built-in to start as they are', () => {
    const db = upgraded()
    expect(db.all('SELECT id, needs_review FROM agents ORDER BY rowid')).toEqual([
      { id: 'codex', needs_review: 0 },
      { id: ACP_ROW.id, needs_review: 1 },
      { id: CODEX_ROW.id, needs_review: 1 },
      { id: CLAUDE_ROW.id, needs_review: 0 }
    ])
  })

  it('keeps every row’s program, arguments, name and timestamps, and clears only the custom rows’ handshake version', () => {
    const db = upgraded()
    expect(db.all('SELECT id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed FROM agents ORDER BY rowid')).toEqual([
      { id: 'codex', kind: 'codex', display_name: 'Codex', executable_path: '/usr/local/bin/codex', args_json: '[]', version: '0.9.1', connected_via: 'found', connected_at: '2026-10-01T00:00:00Z', last_probed: '2026-10-02T00:00:00Z' },
      ...[ACP_ROW, CODEX_ROW, CLAUDE_ROW].map((row) => ({
        id: row.id,
        kind: 'custom',
        display_name: row.display_name,
        executable_path: row.executable_path,
        args_json: row.args_json,
        version: null,
        connected_via: 'custom',
        connected_at: '2026-10-01T00:00:00Z',
        last_probed: '2026-10-02T00:00:00Z'
      }))
    ])
  })

})

describe('upgrading an app.sqlite at today’s schema (v2): what else the upgrade keeps', () => {
  it('keeps the folder defaults and app_meta: rebuilding agents would have cascaded the defaults away', () => {
    const db = upgraded()
    expect(db.all('SELECT folder, agent_id FROM folder_agent_defaults')).toEqual([{ folder: '/repos/a', agent_id: ACP_ROW.id }])
    expect(db.all('SELECT key, value FROM app_meta')).toEqual([{ key: 'legacy_import', value: 'done' }])
    db.run('DELETE FROM agents WHERE id = ?', ACP_ROW.id)
    expect(db.all('SELECT * FROM folder_agent_defaults')).toEqual([])
  })

  it('keeps the row checks after the upgrade', () => {
    const db = upgraded()
    expect(thrownBy(() => insertAgent(db, 'other', 'claude'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run("UPDATE agents SET needs_review = 2 WHERE id = 'codex'"))).toBeInstanceOf(Error)
  })
})

describe('upgrading an app.sqlite at v3: omp becomes a kind', () => {
  function writeV3(dir: string): void {
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 3))
    const columns = 'id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed, needs_review'
    raw.run(`INSERT INTO agents (${columns}) VALUES ('autonomous', 'autonomous', 'Autonomous', '/bin/a8s', '[]', '0.79.0', 'found', 't1', 't2', 0)`)
    raw.run(`INSERT INTO agents (${columns}) VALUES ('cu_1', 'custom', 'My CLI', '/opt/my cli', '["--x"]', NULL, 'custom', 't3', 't4', 1)`)
    raw.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repos/a', 'autonomous', 't5')")
    raw.run("INSERT INTO app_meta (key, value) VALUES ('k', 'v')")
    expect(raw.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(3)
    raw.close()
  }

  it('keeps every agent row and column, including a custom and an autonomous row, and the folder defaults', () => {
    const dir = tempDir()
    writeV3(dir)
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(columnsOf(db, 'agents')).toEqual(['id', 'kind', 'display_name', 'executable_path', 'args_json', 'version', 'connected_via', 'connected_at', 'last_probed', 'needs_review'])
    expect(db.all('SELECT * FROM agents ORDER BY rowid')).toEqual([
      { id: 'autonomous', kind: 'autonomous', display_name: 'Autonomous', executable_path: '/bin/a8s', args_json: '[]', version: '0.79.0', connected_via: 'found', connected_at: 't1', last_probed: 't2', needs_review: 0 },
      { id: 'cu_1', kind: 'custom', display_name: 'My CLI', executable_path: '/opt/my cli', args_json: '["--x"]', version: null, connected_via: 'custom', connected_at: 't3', last_probed: 't4', needs_review: 1 }
    ])
    expect(db.all('SELECT folder, agent_id, updated_at FROM folder_agent_defaults')).toEqual([{ folder: '/repos/a', agent_id: 'autonomous', updated_at: 't5' }])
    expect(db.all('SELECT key, value FROM app_meta')).toEqual([{ key: 'k', value: 'v' }])
  })

  it('accepts an omp row, still cascades deletes to the defaults, and keeps the other checks', () => {
    const dir = tempDir()
    writeV3(dir)
    const db = open(dir)
    insertAgent(db, 'omp', 'omp')
    db.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repos/b', 'omp', 't6')")
    expect(db.all('SELECT id, kind FROM agents WHERE kind = ?', 'omp')).toEqual([{ id: 'omp', kind: 'omp' }])
    db.run("DELETE FROM agents WHERE id = 'omp'")
    expect(db.all('SELECT folder FROM folder_agent_defaults')).toEqual([{ folder: '/repos/a' }])
    expect(thrownBy(() => insertAgent(db, 'other', 'omp'))).toBeInstanceOf(Error)
    expect(thrownBy(() => insertAgent(db, 'unknown', 'unknown'))).toBeInstanceOf(Error)
  })

  it('accepts an omp row on a fresh database', () => {
    const db = open(tempDir())
    insertAgent(db, 'omp', 'omp')
    expect(db.all('SELECT id FROM agents')).toEqual([{ id: 'omp' }])
  })

  it('accepts an antigravity row on a fresh database, and still refuses a kind it does not know', () => {
    const db = open(tempDir())
    insertAgent(db, 'antigravity', 'antigravity')
    expect(db.all('SELECT id FROM agents')).toEqual([{ id: 'antigravity' }])
    expect(thrownBy(() => insertAgent(db, 'bogus', 'bogus'))).toBeInstanceOf(Error)
  })
})

describe('app database constraints', () => {
  it('cascades agent deletion to folder_agent_defaults', () => {
    const db = open(tempDir())
    insertAgent(db, 'claude', 'claude')
    db.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repo', 'claude', 'now')")
    db.run("DELETE FROM agents WHERE id = 'claude'")
    expect(db.all('SELECT * FROM folder_agent_defaults')).toEqual([])
  })

  it('accepts a built-in row and a cu_ custom row, neither needing review unless told', () => {
    const db = open(tempDir())
    insertAgent(db, 'codex', 'codex')
    insertAgent(db, 'cu_1', 'custom')
    expect(db.all('SELECT id, needs_review FROM agents')).toEqual([
      { id: 'codex', needs_review: 0 },
      { id: 'cu_1', needs_review: 0 }
    ])
  })

  it('refuses a built-in row whose id is not its kind', () => {
    const db = open(tempDir())
    expect(thrownBy(() => insertAgent(db, 'other', 'claude'))).toBeInstanceOf(Error)
  })

  it('refuses a custom row whose id does not start with cu_', () => {
    const db = open(tempDir())
    expect(thrownBy(() => insertAgent(db, 'mine', 'custom'))).toBeInstanceOf(Error)
  })

  it('refuses a needs_review other than 0 or 1', () => {
    const db = open(tempDir())
    insertAgent(db, 'cu_1', 'custom')
    expect(thrownBy(() => db.run("UPDATE agents SET needs_review = 2 WHERE id = 'cu_1'"))).toBeInstanceOf(Error)
  })
})

describe('upgrading an app.sqlite at v4: the cult tables arrive', () => {
  it('keeps every agent, default and meta row and adds empty cult tables with the active-run index', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 4))
    insertAgent(raw, 'omp', 'omp')
    raw.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repos/a', 'omp', 't')")
    raw.run("INSERT INTO app_meta (key, value) VALUES ('k', 'v')")
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(db.all('SELECT id, kind FROM agents')).toEqual([{ id: 'omp', kind: 'omp' }])
    expect(db.all('SELECT folder, agent_id FROM folder_agent_defaults')).toEqual([{ folder: '/repos/a', agent_id: 'omp' }])
    expect(db.all('SELECT key, value FROM app_meta')).toEqual([{ key: 'k', value: 'v' }])
    expect(db.all('SELECT id FROM cults')).toEqual([])
    const indexes = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'cult_%' ORDER BY name")
    expect(indexes.map((index) => index.name)).toEqual(expect.arrayContaining(['cult_runs_one_active', 'cult_members_run', 'cult_members_name']))
  })
})

describe('upgrading an app.sqlite at v5: cult events gain structured data', () => {
  it('keeps every cult event, with no data, and accepts only JSON data', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 5))
    expect(columnsOf(raw, 'cult_events')).not.toContain('data')
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(columnsOf(db, 'cult_events')).toEqual(['run_id', 'seq', 'at', 'member_name', 'kind', 'summary', 'data'])
  })
})

describe('upgrading an app.sqlite at v6: Plan Forge bindings, syntheses and run-type reports (DM-738)', () => {
  it('keeps every slot report, adds the run worker type column, and refuses a report of both or neither', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 6))
    raw.run("INSERT INTO cults (id, name, charter, scope, folder_path, archetype, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES ('ct_1', 'C', 'c', 'folder', '/f', 'general', 'M', 6, 60000, 60000, 't', 't')")
    raw.run("INSERT INTO cult_runs (id, cult_id, state, grace_ms, magos_window_ms, cap, work_dir, started_at, running_since) VALUES ('cr_1', 'ct_1', 'running', 60000, 60000, 6, '/f', 't', 't')")
    raw.run("INSERT INTO cult_members (run_id, chat_id, role, display_name, slot_id, worker_type, state, joined_at) VALUES ('cr_1', 'ch_1', 'acolyte', 'A', 'security', 'security', 'active', 't')")
    raw.run("INSERT INTO cult_specialist_reports (run_id, member_chat_id, slot_id, text, target_revision, submitted_at) VALUES ('cr_1', 'ch_1', 'security', 'Ok.', 'saved 0, draft 1', 't')")
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(db.all('SELECT id, slot_id, run_worker_type_id, text, target_revision FROM cult_specialist_reports')).toEqual([
      { id: 1, slot_id: 'security', run_worker_type_id: null, text: 'Ok.', target_revision: 'saved 0, draft 1' }
    ])
    const insert = "INSERT INTO cult_specialist_reports (run_id, member_chat_id, slot_id, run_worker_type_id, text, submitted_at) VALUES ('cr_1', 'ch_1', ?, ?, 'x', 't')"
    expect(thrownBy(() => db.run(insert, 'security', 'dyn_1'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(insert, null, null))).toBeInstanceOf(Error)
    expect(columnsOf(db, 'cult_plan_bindings')).toEqual(['run_id', 'epic_id', 'saved_revision', 'draft_revision', 'event_seq', 'bound_at'])
    expect(thrownBy(() => db.run("INSERT INTO cult_syntheses (run_id, member_chat_id, draft_revision, recommendations, recorded_at) VALUES ('cr_1', 'ch_1', 1, 'not json', 't')"))).toBeInstanceOf(Error)
  })
})

describe('upgrading an app.sqlite at v7: the cult pipeline (DM-634)', () => {
  it('keeps every run and event, adds the empty pipeline and its cursors, and refuses a row that is both or neither', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 7))
    raw.run("INSERT INTO cults (id, name, charter, scope, folder_path, archetype, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES ('ct_1', 'C', 'c', 'folder', '/f', 'general', 'M', 6, 60000, 60000, 't', 't')")
    raw.run("INSERT INTO cult_runs (id, cult_id, state, grace_ms, magos_window_ms, cap, work_dir, started_at, running_since) VALUES ('cr_1', 'ct_1', 'running', 60000, 60000, 6, '/f', 't', 't')")
    raw.run("INSERT INTO cult_events (run_id, seq, at, member_name, kind, summary) VALUES ('cr_1', 1, 't', 'M', 'summoned', 'M was summoned.')")
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(db.all('SELECT run_id, seq, kind FROM cult_events')).toEqual([{ run_id: 'cr_1', seq: 1, kind: 'summoned' }])
    expect(columnsOf(db, 'cult_pipeline')).toEqual(['run_id', 'seq', 'at', 'event_seq', 'message_id', 'sender_chat_id', 'recipient_chat_id', 'in_reply_to', 'body'])
    expect(columnsOf(db, 'cult_pipeline_cursors')).toEqual(['run_id', 'chat_id', 'endpoint_id', 'through_seq'])
    expect(db.all('SELECT * FROM cult_pipeline')).toEqual([])
    const insert = "INSERT INTO cult_pipeline (run_id, seq, at, event_seq, message_id) VALUES ('cr_1', ?, 't', ?, ?)"
    expect(thrownBy(() => db.run(insert, 1, 1, 'mm_1'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(insert, 1, null, null))).toBeInstanceOf(Error)
    db.run(insert, 1, 1, null)
    db.run("DELETE FROM cult_runs WHERE id = 'cr_1'")
    expect(db.all('SELECT * FROM cult_pipeline')).toEqual([])
  })
})

describe('upgrading an app.sqlite at v8: founding documents and portfolio folders (DM-1124)', () => {
  it('keeps every cult with its slots and runs, adds the empty document tables and the run documents column', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 8))
    raw.run("INSERT INTO cults (id, name, charter, scope, folder_path, archetype, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES ('ct_1', 'C', 'c', 'folder', '/f', 'general', 'M', 6, 60000, 60000, 't', 't')")
    raw.run("INSERT INTO cult_role_slots (cult_id, slot_id, worker_type, label, mission, required, ordinal) VALUES ('ct_1', 'security', 'security', 'Security', 'Guard.', 1, 0), ('ct_1', 'qa', 'qa', 'QA', 'Test.', 0, 1)")
    raw.run("INSERT INTO cult_runs (id, cult_id, state, grace_ms, magos_window_ms, cap, work_dir, started_at, running_since) VALUES ('cr_1', 'ct_1', 'running', 60000, 60000, 6, '/f', 't', 't')")
    raw.close()
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(db.all('SELECT id, name, folder_path FROM cults')).toEqual([{ id: 'ct_1', name: 'C', folder_path: '/f' }])
    expect(db.all('SELECT slot_id, ordinal FROM cult_role_slots ORDER BY ordinal')).toEqual([{ slot_id: 'security', ordinal: 0 }, { slot_id: 'qa', ordinal: 1 }])
    expect(db.all('SELECT id, state, documents_json FROM cult_runs')).toEqual([{ id: 'cr_1', state: 'running', documents_json: null }])
    expect(columnsOf(db, 'cult_documents')).toEqual(['id', 'cult_id', 'name', 'mime', 'bytes', 'sha256', 'position', 'created_at'])
    expect(columnsOf(db, 'cult_portfolio_folders')).toEqual(['cult_id', 'path', 'position'])
    const insert = "INSERT INTO cult_documents (id, cult_id, name, mime, bytes, sha256, position, created_at) VALUES (?, 'ct_1', 'r.pdf', ?, ?, ?, ?, 't')"
    const sha = 'a'.repeat(64)
    expect(thrownBy(() => db.run(insert, 'cd_1', 'application/x-msdownload', 10, sha, 0))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(insert, 'cd_1', 'application/pdf', 0, sha, 0))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(insert, 'cd_1', 'application/pdf', 10_485_761, sha, 0))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(insert, 'xx_1', 'application/pdf', 10, sha, 0))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run("UPDATE cult_runs SET documents_json = 'not json'"))).toBeInstanceOf(Error)
    db.run(insert, 'cd_1', 'application/pdf', 10_485_760, sha, 0)
    db.run("INSERT INTO cult_portfolio_folders (cult_id, path, position) VALUES ('ct_1', '/repos/site', 0)")
    db.run("DELETE FROM cults WHERE id = 'ct_1'")
    expect(db.all('SELECT * FROM cult_documents')).toEqual([])
    expect(db.all('SELECT * FROM cult_portfolio_folders')).toEqual([])
  })
})

/** A V9 file holding a Plan Forge cult with its six slots, a past run with a member and event, a document and a portfolio folder. */
function writeV9PlanForge(dir: string): void {
  const raw = openDatabase(join(dir, 'app.sqlite'))
  migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 9))
  raw.run("INSERT INTO cults (id, name, charter, scope, folder_path, archetype, target_epic_id, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES ('ct_pf', 'Forge', 'Plan it.', 'folder', '/f', 'plan_forge', 'ep_1', 'M', 6, 60000, 60000, 't0', 't1')")
  const slots = ['ui_ux', 'implementation_engineering', 'delivery_scrum', 'security', 'quality', 'architecture_team_lead']
  slots.forEach((slot, ordinal) => raw.run("INSERT INTO cult_role_slots (cult_id, slot_id, worker_type, label, mission, required, ordinal) VALUES ('ct_pf', ?, ?, ?, 'Review.', 1, ?)", slot, slot, slot, ordinal))
  raw.run("INSERT INTO cult_runs (id, cult_id, state, end_reason, grace_ms, magos_window_ms, cap, work_dir, started_at, ended_at, documents_json) VALUES ('cr_past', 'ct_pf', 'ended', 'completed', 60000, 60000, 6, '/f', 't2', 't3', '[]')")
  raw.run("INSERT INTO cult_members (run_id, chat_id, role, display_name, state, joined_at, left_at) VALUES ('cr_past', 'chat_m', 'magos', 'M', 'concluded', 't2', 't3')")
  raw.run("INSERT INTO cult_events (run_id, seq, at, kind, summary) VALUES ('cr_past', 1, 't2', 'summoned', 'M joined.')")
  raw.run(`INSERT INTO cult_documents (id, cult_id, name, mime, bytes, sha256, position, created_at) VALUES ('cd_1', 'ct_pf', 'r.pdf', 'application/pdf', 10, '${'a'.repeat(64)}', 0, 't0')`)
  raw.run("INSERT INTO cult_portfolio_folders (cult_id, path, position) VALUES ('ct_pf', '/repos/site', 0)")
  raw.close()
}

/** Every row the V9 fixture wrote, table by table. */
function v9Rows(db: Db): Record<string, unknown[]> {
  const tables = ['cults', 'cult_role_slots', 'cult_runs', 'cult_members', 'cult_events', 'cult_documents', 'cult_portfolio_folders']
  return Object.fromEntries(tables.map((table) => [table, db.all(`SELECT * FROM ${table} ORDER BY rowid`)]))
}

const JOB_HUNT_CULT = "INSERT INTO cults (id, name, charter, scope, folder_path, archetype, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES ('ct_jh', 'Hunt', 'Find work.', 'sanctum', NULL, ?, 'M', 6, 60000, 60000, 't', 't')"

describe('upgrading an app.sqlite at v9: the Job hunt archetype and job board (DM-1129)', () => {
  it('keeps the Plan Forge cult, its six slots, its past run and everything they hold', () => {
    const dir = tempDir()
    writeV9PlanForge(dir)
    const before = openDatabase(join(dir, 'app.sqlite'))
    const rows = v9Rows(before)
    before.close()
    expect(rows.cult_role_slots).toHaveLength(6)
    const db = open(dir)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(v9Rows(db)).toEqual({ ...rows, cults: rows.cults.map((row) => ({ ...(row as object), agent: 'omp' })) })
    expect(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('still cascades a cult delete to its slots, runs, documents and folders after the rebuild', () => {
    const dir = tempDir()
    writeV9PlanForge(dir)
    const db = open(dir)
    db.run("DELETE FROM cults WHERE id = 'ct_pf'")
    for (const rows of Object.values(v9Rows(db))) expect(rows).toEqual([])
  })

  it('accepts a job_hunt cult, keeps the other archetype checks and refuses an unknown archetype', () => {
    const db = open(tempDir())
    db.run(JOB_HUNT_CULT, 'job_hunt')
    expect(db.get("SELECT archetype FROM cults WHERE id = 'ct_jh'")).toEqual({ archetype: 'job_hunt' })
    expect(thrownBy(() => db.run(JOB_HUNT_CULT.replace('ct_jh', 'ct_x'), 'astrology'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(JOB_HUNT_CULT.replace('ct_jh', 'ct_y'), 'plan_forge'))).toBeInstanceOf(Error)
  })

  it('refuses the rebuild with foreign keys on while cults exist, rather than cascading them away', () => {
    const dir = tempDir()
    writeV9PlanForge(dir)
    const raw = openDatabase(join(dir, 'app.sqlite'))
    openDbs.push(raw)
    expect((thrownBy(() => migrate(raw, APP_MIGRATIONS)) as DomainError).code).toBe('internal')
    expect(raw.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(9)
    expect(raw.all('SELECT id FROM cults')).toEqual([{ id: 'ct_pf' }])
  })
})

describe('upgrading an app.sqlite at v9: a rebuild that cannot keep every reference (DM-1129)', () => {
  it('refuses to commit a rebuild that leaves a reference to no cult, keeping the file at v9', () => {
    const dir = tempDir()
    writeV9PlanForge(dir)
    const raw = openDatabase(join(dir, 'app.sqlite'))
    raw.exec('PRAGMA foreign_keys = OFF')
    raw.run("INSERT INTO cult_portfolio_folders (cult_id, path, position) VALUES ('ct_gone', '/repos/x', 0)")
    raw.close()
    expect((thrownBy(() => open(dir)) as DomainError).code).toBe('internal')
    const after = openDatabase(join(dir, 'app.sqlite'))
    openDbs.push(after)
    expect(after.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(9)
    expect(after.all('SELECT id FROM cults')).toEqual([{ id: 'ct_pf' }])
  })
})

/** A run of a fresh job_hunt cult, for the job board tables. */
function jobBoard(): Db {
  const db = open(tempDir())
  db.run(JOB_HUNT_CULT, 'job_hunt')
  db.run("INSERT INTO cult_runs (id, cult_id, state, grace_ms, magos_window_ms, cap, work_dir, started_at, running_since) VALUES ('cr_1', 'ct_jh', 'running', 60000, 60000, 6, '/w', 't', 't')")
  return db
}

const JOB = "INSERT INTO cult_jobs (id, run_id, recorded_by, company, title, url, location, remote, salary_text, source, match_rationale, evidence, created_at) VALUES (?, 'cr_1', 'chat_h', 'Acme', 'Engineer', 'https://acme.example/jobs/1', 'Berlin', ?, '', 'board', 'Fits.', 'Posting.', 't')"
const VERDICT = "INSERT INTO cult_job_verdicts (id, job_id, member_id, kind, verdict, resume_sha256, reason, created_at) VALUES (?, 'cj_1', 'chat_r', ?, ?, NULL, 'Why.', 't')"
const RESUME = "INSERT INTO cult_job_resumes (id, job_id, member_id, revision, sha256, path, change_summary, created_at) VALUES (?, 'cj_1', 'chat_o', ?, 'abc', '/w/r.md', 'Tuned.', 't')"

describe('the job board tables (DM-1129)', () => {
  it('has the job, verdict and resume columns', () => {
    const db = open(tempDir())
    expect(columnsOf(db, 'cult_jobs')).toEqual(['id', 'run_id', 'recorded_by', 'company', 'title', 'url', 'location', 'remote', 'salary_text', 'salary_min', 'salary_max', 'currency', 'source', 'match_rationale', 'evidence', 'withdrawn_reason', 'created_at'])
    expect(columnsOf(db, 'cult_job_verdicts')).toEqual(['id', 'job_id', 'member_id', 'kind', 'verdict', 'resume_sha256', 'reason', 'created_at'])
    expect(columnsOf(db, 'cult_job_resumes')).toEqual(['id', 'job_id', 'member_id', 'revision', 'sha256', 'path', 'change_summary', 'created_at'])
  })

  it('checks the job id, remote kind, verdict kind and value, and one resume per revision', () => {
    const db = jobBoard()
    expect(thrownBy(() => db.run(JOB, 'xx_1', 'remote'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(JOB, 'cj_1', 'moon'))).toBeInstanceOf(Error)
    db.run(JOB, 'cj_1', 'hybrid')
    expect(thrownBy(() => db.run(VERDICT, 'v1', 'boss', 'keep'))).toBeInstanceOf(Error)
    expect(thrownBy(() => db.run(VERDICT, 'v1', 'recruiter', 'maybe'))).toBeInstanceOf(Error)
    db.run(VERDICT, 'v1', 'recruiter', 'keep')
    db.run(RESUME, 'r1', 1)
    expect(thrownBy(() => db.run(RESUME, 'r2', 1))).toBeInstanceOf(Error)
    db.run(RESUME, 'r2', 2)
  })

  it('cascades a run delete to its jobs, and a job delete to its verdicts and resumes', () => {
    const db = jobBoard()
    db.run(JOB, 'cj_1', 'remote')
    db.run(VERDICT, 'v1', 'recruiter', 'keep')
    db.run(RESUME, 'r1', 1)
    db.run("DELETE FROM cult_runs WHERE id = 'cr_1'")
    expect(db.all('SELECT id FROM cult_jobs')).toEqual([])
    expect(db.all('SELECT id FROM cult_job_verdicts')).toEqual([])
    expect(db.all('SELECT id FROM cult_job_resumes')).toEqual([])
  })
})

describe.each([11, 12])('upgrading an app.sqlite at v%i: antigravity becomes a kind', (version) => {
  it('keeps every agent and folder default, accepts an antigravity row, and still cascades deletes to the defaults', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= version))
    insertAgent(raw, 'omp', 'omp')
    insertAgent(raw, 'claude', 'claude')
    raw.run("INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) VALUES ('/repos/a', 'omp', 't1'), ('/repos/b', 'claude', 't2')")
    raw.close()
    const db = open(dir)
    expect(db.all('SELECT id FROM agents ORDER BY id')).toEqual([{ id: 'claude' }, { id: 'omp' }])
    expect(db.all('SELECT folder, agent_id, updated_at FROM folder_agent_defaults ORDER BY folder')).toEqual([
      { folder: '/repos/a', agent_id: 'omp', updated_at: 't1' }, { folder: '/repos/b', agent_id: 'claude', updated_at: 't2' }
    ])
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    insertAgent(db, 'antigravity', 'antigravity')
    db.run("DELETE FROM agents WHERE id = 'omp'")
    expect(db.all('SELECT folder FROM folder_agent_defaults')).toEqual([{ folder: '/repos/b' }])
  })
})

describe('upgrading an app.sqlite at v13: the cult host (DM-1242)', () => {
  const INSERT = "INSERT INTO cults (id, name, charter, scope, folder_path, archetype, magos_name, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at) VALUES (?, 'C', 'c', 'folder', '/f', 'general', 'M', 6, 60000, 60000, 't', 't')"

  it('reads every cult that exists before the migration as agent omp, and refuses a host that is not one', () => {
    const dir = tempDir()
    const raw = openDatabase(join(dir, 'app.sqlite'))
    migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 13))
    raw.run(INSERT, 'ct_1')
    raw.run(INSERT, 'ct_2')
    raw.close()
    const db = open(dir)
    expect(db.all('SELECT id, agent FROM cults ORDER BY id')).toEqual([{ id: 'ct_1', agent: 'omp' }, { id: 'ct_2', agent: 'omp' }])
    db.run("UPDATE cults SET agent = 'antigravity' WHERE id = 'ct_2'")
    expect(db.get("SELECT agent FROM cults WHERE id = 'ct_2'")).toEqual({ agent: 'antigravity' })
    expect(thrownBy(() => db.run("UPDATE cults SET agent = 'claude' WHERE id = 'ct_1'"))).toBeInstanceOf(Error)
  })
})

/** Writes `<dir>/app.sqlite` at v11, as the release before the usage ledger left it, with one agent in it. */
function writeV11(dir: string): void {
  const raw = openDatabase(join(dir, 'app.sqlite'))
  migrate(raw, APP_MIGRATIONS.filter((migration) => migration.version <= 11))
  insertAgent(raw, 'omp', 'omp')
  expect(raw.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(11)
  expect(columnsOf(raw, 'usage_events')).toEqual([])
  raw.close()
}

const USAGE_EVENT = "INSERT INTO usage_events (at, recorded_at, host, source, billing, dedupe_key) VALUES ('t', 't', ?, 'chat_stream', 'unknown', ?)"

describe.each([
  { from: 'an empty folder', prepare: () => undefined, agents: [] },
  { from: 'a v11 file', prepare: writeV11, agents: [{ id: 'omp' }] }
])('the usage ledger table, opened from $from (DM-1380)', ({ prepare, agents }) => {
  function opened(): { dir: string; db: Db } {
    const dir = tempDir()
    prepare(dir)
    return { dir, db: open(dir) }
  }

  it('arrives by user_version 14 and keeps the rows already there', () => {
    const { db } = opened()
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(14)
    expect(columnsOf(db, 'usage_events')).toEqual(['id', 'at', 'recorded_at', 'folder', 'chat_id', 'epic_id', 'run_id', 'attempt_id', 'ticket_key', 'card_id', 'host', 'source', 'model', 'input_tokens', 'cached_input_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'total_tokens', 'cost_usd', 'cost_source', 'price_version', 'billing', 'dedupe_key'])
    expect(db.all('SELECT id FROM agents')).toEqual(agents)
  })

  it('refuses a second row of one host and dedupe key, and takes the same key from another host', () => {
    const { db } = opened()
    db.run(USAGE_EVENT, 'claude', 'k1')
    expect(String(thrownBy(() => db.run(USAGE_EVENT, 'claude', 'k1')))).toContain('UNIQUE constraint failed: usage_events.host, usage_events.dedupe_key')
    db.run(USAGE_EVENT, 'codex', 'k1')
    expect(db.all('SELECT host, dedupe_key FROM usage_events ORDER BY id')).toEqual([{ host: 'claude', dedupe_key: 'k1' }, { host: 'codex', dedupe_key: 'k1' }])
  })

  it('is indexed on at and on folder with at', () => {
    const { db } = opened()
    const columns = (index: string) => db.all<{ name: string }>(`SELECT name FROM pragma_index_info('${index}') ORDER BY seqno`).map((column) => column.name)
    expect(db.all("SELECT name FROM pragma_index_list('usage_events') WHERE origin = 'c' ORDER BY name")).toEqual([{ name: 'usage_events_at' }, { name: 'usage_events_folder_at' }])
    expect(columns('usage_events_at')).toEqual(['at'])
    expect(columns('usage_events_folder_at')).toEqual(['folder', 'at'])
  })

  it('applies nothing on reopening and keeps the recorded usage', () => {
    const { dir, db } = opened()
    db.run(USAGE_EVENT, 'claude', 'k1')
    db.close()
    openDbs.length = 0
    const again = open(dir)
    expect(migrate(again, APP_MIGRATIONS)).toEqual({ from: 14, to: 14 })
    expect(again.all('SELECT dedupe_key FROM usage_events')).toEqual([{ dedupe_key: 'k1' }])
  })
})
