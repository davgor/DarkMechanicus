import { join } from 'node:path'
import { type Db, openDatabase, type OpenDatabaseOptions } from '../../core/db/database'
import { type Migration, migrate, readSchemaVersion } from '../../core/db/migrations'
import { fail } from '../../core/errors'

const V1 = `
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('claude','codex','cursor','autonomous','custom')),
  protocol TEXT NOT NULL CHECK (protocol IN ('claude','codex','acp')),
  display_name TEXT NOT NULL,
  executable_path TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  version TEXT,
  connected_via TEXT NOT NULL CHECK (connected_via IN ('found','downloaded','custom')),
  connected_at TEXT NOT NULL,
  last_probed TEXT NOT NULL,
  CHECK (kind = 'custom' OR id = kind),
  CHECK (kind <> 'custom' OR substr(id, 1, 3) = 'cu_')
);
CREATE TABLE folder_agent_defaults (
  folder TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL
);
CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

/**
 * v2 stores the agent name a custom CLI's handshake reported with its version (`reported_name`), so it is
 * shown as "<name> <version>". NULL for every built-in row, and for every custom row written before this
 * version, which keeps its version and shows it alone until an edit runs the handshake again.
 */
const V2 = `
ALTER TABLE agents ADD COLUMN reported_name TEXT;
`

/**
 * v3 is the cutover to terminal chats (`docs/design/chat-shells.md`, SH-8): a custom CLI is a program and its
 * arguments, run in a chat's terminal, with no protocol and no handshake. The `protocol` column goes, and with it
 * `reported_name` and a custom row's `version`, which only the handshake set.
 *
 * A custom row whose protocol was not Claude Code's (ACP or Codex app-server) has arguments that start a JSON-RPC
 * server, not an interactive program, so it is marked `needs_review`: no chat starts it until the person has
 * confirmed its arguments again (and could edit them) in the native confirmation, which clears the mark. It is
 * marked unless its protocol is `claude`, so no protocol value runs unreviewed. A Claude-protocol row is the program
 * itself and starts as is. Built-in rows never need review.
 *
 * `ALTER TABLE ... DROP COLUMN` keeps the table, its row ids and its checks: rebuilding `agents` would delete
 * every row of it first, and the delete would cascade to `folder_agent_defaults`.
 */
const V3 = `
ALTER TABLE agents ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1));
UPDATE agents SET needs_review = 1 WHERE kind = 'custom' AND protocol IS NOT 'claude';
UPDATE agents SET version = NULL WHERE kind = 'custom';
ALTER TABLE agents DROP COLUMN reported_name;
ALTER TABLE agents DROP COLUMN protocol;
`

/**
 * v4 lets `kind` be `omp`. SQLite cannot alter a CHECK, so `agents` is rebuilt with the same columns and checks and
 * every row copied. Dropping the old table cascades to `folder_agent_defaults`, so its rows are held in a temp table
 * and put back (a transaction cannot switch `foreign_keys` off).
 */
const V4 = `
CREATE TEMP TABLE folder_agent_defaults_keep AS SELECT folder, agent_id, updated_at FROM folder_agent_defaults;
CREATE TABLE agents_v4 (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('claude','codex','cursor','autonomous','omp','custom')),
  display_name TEXT NOT NULL,
  executable_path TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  version TEXT,
  connected_via TEXT NOT NULL CHECK (connected_via IN ('found','downloaded','custom')),
  connected_at TEXT NOT NULL,
  last_probed TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  CHECK (kind = 'custom' OR id = kind),
  CHECK (kind <> 'custom' OR substr(id, 1, 3) = 'cu_')
);
INSERT INTO agents_v4 (id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed, needs_review)
  SELECT id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed, needs_review FROM agents;
DROP TABLE agents;
ALTER TABLE agents_v4 RENAME TO agents;
INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) SELECT folder, agent_id, updated_at FROM folder_agent_defaults_keep;
DROP TABLE folder_agent_defaults_keep;
`

/**
 * v5 adds cults (`src/main/cults/cultStore.ts`, contract in `src/shared/cults/cult.ts`). Cults are app-level, not
 * per folder, because a `sanctum` cult has no folder. A cult's roster slots are materialized from its archetype when
 * it is founded, so later catalog changes never rewrite it. A run is `starting`, `running`, `paused`,
 * `shutting_down` or `ended`; every state but `ended` is active, and a cult has at most one active run
 * (`cult_runs_one_active`). A NULL time limit is unlimited. Member display names are unique per run regardless of
 * case, and a member holds a roster slot or a run-scoped worker type, never both. Run-scoped worker types are kept
 * when retired, so their `dyn_<n>` ids are never handed out twice in a run, and they never join the cult definition.
 * Event kinds are validated by the store rather than a CHECK, so the pipeline can gain kinds without a table rebuild.
 * Deleting a cult cascades to its slots and runs, and a run to its members, petitions, events, reports and types.
 */
const V5 = `
CREATE TABLE cults (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'ct_'),
  name TEXT NOT NULL,
  charter TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('folder','sanctum')),
  folder_path TEXT,
  archetype TEXT NOT NULL CHECK (archetype IN ('general','plan_forge','delivery','audit_red_team','research_creative','custom')),
  target_epic_id TEXT,
  magos_name TEXT NOT NULL,
  magos_model_id TEXT,
  default_time_limit_ms INTEGER CHECK (default_time_limit_ms IS NULL OR default_time_limit_ms >= 60000),
  default_cap INTEGER NOT NULL CHECK (default_cap BETWEEN 1 AND 24),
  acolyte_grace_ms INTEGER NOT NULL CHECK (acolyte_grace_ms BETWEEN 30000 AND 3600000),
  magos_window_ms INTEGER NOT NULL CHECK (magos_window_ms BETWEEN 30000 AND 3600000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'folder') = (folder_path IS NOT NULL)),
  CHECK (archetype <> 'plan_forge' OR (scope = 'folder' AND target_epic_id IS NOT NULL))
);

CREATE TABLE cult_role_slots (
  cult_id TEXT NOT NULL REFERENCES cults(id) ON DELETE CASCADE,
  slot_id TEXT NOT NULL,
  worker_type TEXT NOT NULL,
  label TEXT NOT NULL,
  mission TEXT NOT NULL,
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  PRIMARY KEY (cult_id, slot_id),
  UNIQUE (cult_id, ordinal)
);

CREATE TABLE cult_runs (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'cr_'),
  cult_id TEXT NOT NULL REFERENCES cults(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('starting','running','paused','shutting_down','ended')),
  end_reason TEXT CHECK (end_reason IN ('completed','expired','stopped','killed','interrupted','failed')),
  time_limit_ms INTEGER CHECK (time_limit_ms IS NULL OR time_limit_ms >= 60000),
  grace_ms INTEGER NOT NULL CHECK (grace_ms BETWEEN 30000 AND 3600000),
  magos_window_ms INTEGER NOT NULL CHECK (magos_window_ms BETWEEN 30000 AND 3600000),
  accumulated_running_ms INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_running_ms >= 0),
  running_since TEXT,
  cap INTEGER NOT NULL CHECK (cap BETWEEN 1 AND 24),
  work_dir TEXT NOT NULL,
  chronicle TEXT,
  shrine_path TEXT,
  shrine_revision TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK ((state = 'running') = (running_since IS NOT NULL)),
  CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
  CHECK (state NOT IN ('shutting_down','ended') OR end_reason IS NOT NULL)
);
CREATE UNIQUE INDEX cult_runs_one_active ON cult_runs(cult_id) WHERE state <> 'ended';
CREATE INDEX cult_runs_cult ON cult_runs(cult_id, started_at);

CREATE TABLE cult_run_worker_types (
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  type_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  description TEXT NOT NULL,
  mission TEXT NOT NULL,
  rationale TEXT NOT NULL,
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  creator_chat_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','retired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  retired_at TEXT,
  PRIMARY KEY (run_id, type_id),
  UNIQUE (run_id, normalized_name),
  CHECK ((state = 'retired') = (retired_at IS NOT NULL)),
  CHECK (required = 0 OR state = 'active')
);

CREATE TABLE cult_members (
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('magos','acolyte')),
  display_name TEXT NOT NULL,
  mission TEXT NOT NULL DEFAULT '',
  model TEXT,
  tier TEXT,
  tier_reason TEXT,
  slot_id TEXT,
  worker_type TEXT,
  run_worker_type_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('joining','active','concluded','dismissed','left')),
  joined_at TEXT NOT NULL,
  left_at TEXT,
  PRIMARY KEY (run_id, chat_id),
  FOREIGN KEY (run_id, run_worker_type_id) REFERENCES cult_run_worker_types(run_id, type_id),
  CHECK (slot_id IS NULL OR run_worker_type_id IS NULL),
  CHECK ((slot_id IS NULL) = (worker_type IS NULL)),
  CHECK (role = 'acolyte' OR (slot_id IS NULL AND run_worker_type_id IS NULL)),
  CHECK ((state IN ('joining','active')) = (left_at IS NULL))
);
CREATE UNIQUE INDEX cult_members_name ON cult_members(run_id, display_name COLLATE NOCASE);
CREATE UNIQUE INDEX cult_members_one_magos ON cult_members(run_id) WHERE role = 'magos' AND state IN ('joining','active');
CREATE INDEX cult_members_run ON cult_members(run_id, state, joined_at);

CREATE TABLE cult_petitions (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'cp_'),
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('acolytes','allow_save','folder_access')),
  payload TEXT,
  reason TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','approved','denied')),
  granted INTEGER CHECK (granted IS NULL OR granted >= 1),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  CHECK ((kind = 'allow_save') = (payload IS NULL)),
  CHECK ((state = 'pending') = (decided_at IS NULL)),
  CHECK (granted IS NULL OR (kind = 'acolytes' AND state = 'approved'))
);
CREATE INDEX cult_petitions_run ON cult_petitions(run_id, state, created_at);

CREATE TABLE cult_events (
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  at TEXT NOT NULL,
  member_name TEXT,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE cult_specialist_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  member_chat_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(CAST(text AS BLOB)) BETWEEN 1 AND 32768),
  target_revision TEXT,
  submitted_at TEXT NOT NULL,
  FOREIGN KEY (run_id, member_chat_id) REFERENCES cult_members(run_id, chat_id) ON DELETE CASCADE
);
CREATE INDEX cult_specialist_reports_slot ON cult_specialist_reports(run_id, slot_id, id);
`

/** An event's structured data as JSON (an `order_all` event's order id, message ids and recipients); null otherwise. */
const V6 = `
ALTER TABLE cult_events ADD COLUMN data TEXT CHECK (data IS NULL OR json_valid(data));
`

/**
 * Plan Forge (DM-738): the target a run is bound to at start (its epic, saved and draft revisions, and the folder's event
 * high-water mark), and each synthesis the Magos records: its accepted and rejected recommendations as inert JSON text.
 * A specialist report now belongs to a roster slot or to a run worker type (a Magos-created specialist), never both.
 */
const V7 = `
CREATE TABLE cult_specialist_reports_v7 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  member_chat_id TEXT NOT NULL,
  slot_id TEXT,
  run_worker_type_id TEXT,
  text TEXT NOT NULL CHECK (length(CAST(text AS BLOB)) BETWEEN 1 AND 32768),
  target_revision TEXT,
  submitted_at TEXT NOT NULL,
  FOREIGN KEY (run_id, member_chat_id) REFERENCES cult_members(run_id, chat_id) ON DELETE CASCADE,
  CHECK ((slot_id IS NULL) <> (run_worker_type_id IS NULL))
);
INSERT INTO cult_specialist_reports_v7 (id, run_id, member_chat_id, slot_id, run_worker_type_id, text, target_revision, submitted_at)
  SELECT id, run_id, member_chat_id, slot_id, NULL, text, target_revision, submitted_at FROM cult_specialist_reports;
DROP TABLE cult_specialist_reports;
ALTER TABLE cult_specialist_reports_v7 RENAME TO cult_specialist_reports;
CREATE INDEX cult_specialist_reports_slot ON cult_specialist_reports(run_id, slot_id, id);
CREATE INDEX cult_specialist_reports_type ON cult_specialist_reports(run_id, run_worker_type_id, id);

CREATE TABLE cult_plan_bindings (
  run_id TEXT PRIMARY KEY REFERENCES cult_runs(id) ON DELETE CASCADE,
  epic_id TEXT NOT NULL,
  saved_revision INTEGER,
  draft_revision INTEGER,
  event_seq INTEGER NOT NULL CHECK (event_seq >= 0),
  bound_at TEXT NOT NULL
);

CREATE TABLE cult_syntheses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  member_chat_id TEXT NOT NULL,
  draft_revision INTEGER NOT NULL CHECK (draft_revision >= 1),
  recommendations TEXT NOT NULL CHECK (json_valid(recommendations) AND length(CAST(recommendations AS BLOB)) <= 32768),
  recorded_at TEXT NOT NULL
);
CREATE INDEX cult_syntheses_run ON cult_syntheses(run_id, id);
`

/**
 * The cult pipeline (DM-634): each run's member messages and events in the one order the person was shown, appended
 * as they are first read and never reordered, so its sequence pages without gaps or duplicates. A message row copies
 * the body from the member's inbox (read without acknowledging or marking it seen), so the pipeline outlives mail
 * retention; an event row points at its `cult_events` row. Each cursor holds a member's mailbox endpoint, kept after
 * its chat is gone so its messages keep their sender, and how far its inbox was read.
 */
const V8 = `
CREATE TABLE cult_pipeline (
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  at TEXT NOT NULL,
  event_seq INTEGER,
  message_id TEXT,
  sender_chat_id TEXT,
  recipient_chat_id TEXT,
  in_reply_to TEXT,
  body TEXT,
  PRIMARY KEY (run_id, seq),
  UNIQUE (run_id, event_seq),
  UNIQUE (run_id, message_id),
  CHECK ((event_seq IS NULL) <> (message_id IS NULL))
);

CREATE TABLE cult_pipeline_cursors (
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  endpoint_id TEXT NOT NULL,
  through_seq INTEGER NOT NULL CHECK (through_seq >= 0),
  PRIMARY KEY (run_id, chat_id)
);
`

/**
 * Founding documents and portfolio folders (DM-1124, `src/main/cults/cultDocuments.ts`). A document's bytes live outside
 * the cult's work dir at `realpath(userData)/cult-documents/<cultId>/<sha256>.<ext>`; its row keeps the name, the sniffed
 * type, the size and the hash, in the person's order. A portfolio folder is a realpath outside user data. A run's
 * `documents_json` is the frozen list it started with (null until the rules ticket fills it).
 */
const V9 = `
CREATE TABLE cult_documents (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'cd_'),
  cult_id TEXT NOT NULL REFERENCES cults(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  mime TEXT NOT NULL CHECK (mime IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown','image/png','image/jpeg')),
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 10485760),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  position INTEGER NOT NULL CHECK (position >= 0),
  created_at TEXT NOT NULL,
  UNIQUE (cult_id, position)
);

CREATE TABLE cult_portfolio_folders (
  cult_id TEXT NOT NULL REFERENCES cults(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (cult_id, path),
  UNIQUE (cult_id, position)
);

ALTER TABLE cult_runs ADD COLUMN documents_json TEXT CHECK (documents_json IS NULL OR json_valid(documents_json));
`

/**
 * The Job hunt board (DM-1129). `cults.archetype` gains `job_hunt`: SQLite cannot alter a CHECK, so `cults` is rebuilt
 * with the same columns and checks and every row copied. Its slots, runs (and all they hold), documents and portfolio
 * folders reference it with ON DELETE CASCADE, so the rebuild runs with foreign keys off (`openAppDatabase` switches
 * them off around `migrate`, as a transaction cannot) and checks every reference before it commits; dropping the old
 * table with foreign keys on would cascade them all away, so `rebuildCults` refuses that.
 *
 * A run's jobs (`cj_` ids) are what its Job hunter recorded; each job's verdicts are recruiter keeps and rejects and
 * fact checks of one resume revision (named by its hash); each job's targeted resumes are numbered revisions.
 * Deleting a run cascades to its jobs, and a job to its verdicts and resumes.
 */
const V10_CULTS = `
CREATE TABLE cults_v10 (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'ct_'),
  name TEXT NOT NULL,
  charter TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('folder','sanctum')),
  folder_path TEXT,
  archetype TEXT NOT NULL CHECK (archetype IN ('general','plan_forge','delivery','audit_red_team','research_creative','custom','job_hunt')),
  target_epic_id TEXT,
  magos_name TEXT NOT NULL,
  magos_model_id TEXT,
  default_time_limit_ms INTEGER CHECK (default_time_limit_ms IS NULL OR default_time_limit_ms >= 60000),
  default_cap INTEGER NOT NULL CHECK (default_cap BETWEEN 1 AND 24),
  acolyte_grace_ms INTEGER NOT NULL CHECK (acolyte_grace_ms BETWEEN 30000 AND 3600000),
  magos_window_ms INTEGER NOT NULL CHECK (magos_window_ms BETWEEN 30000 AND 3600000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'folder') = (folder_path IS NOT NULL)),
  CHECK (archetype <> 'plan_forge' OR (scope = 'folder' AND target_epic_id IS NOT NULL))
);
INSERT INTO cults_v10 (id, name, charter, scope, folder_path, archetype, target_epic_id, magos_name, magos_model_id, default_time_limit_ms, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at)
  SELECT id, name, charter, scope, folder_path, archetype, target_epic_id, magos_name, magos_model_id, default_time_limit_ms, default_cap, acolyte_grace_ms, magos_window_ms, created_at, updated_at FROM cults;
DROP TABLE cults;
ALTER TABLE cults_v10 RENAME TO cults;
`

const V10_JOBS = `
CREATE TABLE cult_jobs (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'cj_'),
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  recorded_by TEXT NOT NULL,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  location TEXT NOT NULL,
  remote TEXT NOT NULL CHECK (remote IN ('remote','hybrid','onsite','unknown')),
  salary_text TEXT NOT NULL,
  salary_min INTEGER,
  salary_max INTEGER,
  currency TEXT,
  source TEXT NOT NULL,
  match_rationale TEXT NOT NULL,
  evidence TEXT NOT NULL,
  withdrawn_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX cult_jobs_run ON cult_jobs(run_id, created_at);

CREATE TABLE cult_job_verdicts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES cult_jobs(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('recruiter','fact_check')),
  verdict TEXT NOT NULL CHECK (verdict IN ('keep','reject','verified','refuted')),
  resume_sha256 TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX cult_job_verdicts_job ON cult_job_verdicts(job_id, created_at);

CREATE TABLE cult_job_resumes (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES cult_jobs(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (job_id, revision)
);
`

/**
 * v11: a run's ready jobs exported to a new epic of a tracked folder (`cultJobExport.ts`). The row is written once the
 * epic exists, so a retry after a later failure reuses that epic; `saved_at` is set once its plan is saved. Deleting the
 * run cascades to its exports; the epic stays in its folder.
 */
const V11 = `
CREATE TABLE cult_job_exports (
  id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'cx_'),
  run_id TEXT NOT NULL REFERENCES cult_runs(id) ON DELETE CASCADE,
  folder_path TEXT NOT NULL,
  epic_id TEXT NOT NULL,
  job_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  saved_at TEXT
);
CREATE INDEX cult_job_exports_run ON cult_job_exports(run_id, created_at);
`

/** The V10 `cults` rebuild, refused with foreign keys on unless no cult exists (an empty table has nothing to cascade). */
function rebuildCults(db: Db): void {
  const enforced = db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys === 1
  if (enforced && db.get('SELECT 1 FROM cults LIMIT 1') !== undefined) {
    fail('internal', 'Rebuilding cults with foreign keys on would delete every cult row that references it.')
  }
  db.exec(V10_CULTS)
  if (db.all('PRAGMA foreign_key_check').length > 0) fail('internal', 'The cults rebuild left a dangling reference.')
}

const V12 = `
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  folder TEXT,
  chat_id TEXT,
  epic_id TEXT,
  run_id TEXT,
  attempt_id TEXT,
  ticket_key TEXT,
  card_id TEXT,
  host TEXT NOT NULL CHECK (host IN ('claude', 'codex', 'omp', 'cursor', 'autonomous', 'custom')),
  source TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
  cached_input_tokens INTEGER CHECK (cached_input_tokens IS NULL OR cached_input_tokens >= 0),
  cache_write_tokens INTEGER CHECK (cache_write_tokens IS NULL OR cache_write_tokens >= 0),
  output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
  reasoning_tokens INTEGER CHECK (reasoning_tokens IS NULL OR reasoning_tokens >= 0),
  total_tokens INTEGER CHECK (total_tokens IS NULL OR total_tokens >= 0),
  cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),
  cost_source TEXT CHECK (cost_source IS NULL OR cost_source IN ('host', 'price_table')),
  price_version TEXT,
  billing TEXT NOT NULL CHECK (billing IN ('api_key', 'subscription', 'unknown')),
  dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  UNIQUE (host, dedupe_key)
);
CREATE INDEX usage_events_at ON usage_events (at);
CREATE INDEX usage_events_folder_at ON usage_events (folder, at);
`

/**
 * v13 lets `kind` be `antigravity`. The `agents` rebuild is V4's, with the same columns and checks and the new kind in
 * the CHECK. Dropping `agents` empties `folder_agent_defaults` only while foreign keys are on, and a file from v5 on
 * migrates with them off (`openAppDatabase`), so its rows are held in a temp table, cleared and put back.
 */
const V13 = `
CREATE TEMP TABLE folder_agent_defaults_keep AS SELECT folder, agent_id, updated_at FROM folder_agent_defaults;
CREATE TABLE agents_v13 (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('claude','codex','cursor','autonomous','omp','antigravity','custom')),
  display_name TEXT NOT NULL,
  executable_path TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  version TEXT,
  connected_via TEXT NOT NULL CHECK (connected_via IN ('found','downloaded','custom')),
  connected_at TEXT NOT NULL,
  last_probed TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  CHECK (kind = 'custom' OR id = kind),
  CHECK (kind <> 'custom' OR substr(id, 1, 3) = 'cu_')
);
INSERT INTO agents_v13 (id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed, needs_review)
  SELECT id, kind, display_name, executable_path, args_json, version, connected_via, connected_at, last_probed, needs_review FROM agents;
DROP TABLE agents;
ALTER TABLE agents_v13 RENAME TO agents;
DELETE FROM folder_agent_defaults;
INSERT INTO folder_agent_defaults (folder, agent_id, updated_at) SELECT folder, agent_id, updated_at FROM folder_agent_defaults_keep;
DROP TABLE folder_agent_defaults_keep;
`

/** A cult's host (DM-1242): every cult that exists runs on Skitarii (`omp`); a new one may run on Antigravity. */
const V14 = `
ALTER TABLE cults ADD COLUMN agent TEXT NOT NULL DEFAULT 'omp' CHECK (agent IN ('omp','antigravity'));
`

/** Schema of the app-wide database in user data. Separate from the per-folder `MIGRATIONS`. */
export const APP_MIGRATIONS: Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 },
  { version: 3, sql: V3 },
  { version: 4, sql: V4 },
  { version: 5, sql: V5 },
  { version: 6, sql: V6 },
  { version: 7, sql: V7 },
  { version: 8, sql: V8 },
  { version: 9, sql: V9 },
  { version: 10, sql: V10_JOBS, data: rebuildCults },
  { version: 11, sql: V11 },
  { version: 12, sql: V12 },
  { version: 13, sql: V13 },
  { version: 14, sql: V14 }
]

/**
 * Opens `<userDataDir>/app.sqlite` and brings it to the latest app schema. A file written by a
 * newer build throws `incompatible_schema`; callers let that propagate. A file that may hold cults (v5 on) migrates
 * with foreign keys off, so V10's `cults` rebuild cannot cascade; they are on again before anything else uses it. An
 * older file keeps them on: V4's `agents` rebuild relies on the cascade, and its `cults` table is still empty at V10.
 * Only a test passes `synchronous: 'off'`.
 */
export function openAppDatabase(userDataDir: string, options: Pick<OpenDatabaseOptions, 'synchronous'> = {}): Db {
  const db = openDatabase(join(userDataDir, 'app.sqlite'), options)
  try {
    const mayHoldCults = readSchemaVersion(db) >= 5
    if (mayHoldCults) db.exec('PRAGMA foreign_keys = OFF')
    migrate(db, APP_MIGRATIONS)
    if (mayHoldCults) db.exec('PRAGMA foreign_keys = ON')
  } catch (error: unknown) {
    db.close()
    throw error
  }
  return db
}
