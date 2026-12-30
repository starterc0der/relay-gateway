-- Idempotent schema, applied on every start.
create table if not exists settings (key text primary key, value jsonb not null);

create table if not exists admin_users (
  id serial primary key,
  email text unique not null,
  name text not null,
  password_hash text not null,
  role text not null check (role in ('owner','admin','viewer')),
  totp_secret text,
  totp_enabled boolean not null default false,
  last_active timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  id text primary key,               -- sha256 of the cookie token
  user_id int not null references admin_users(id) on delete cascade,
  ip text, user_agent text,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create table if not exists provider_keys (
  id serial primary key,
  provider text not null,
  label text unique not null,
  secret_enc text not null,
  last4 text not null,
  tier text not null default 'free' check (tier in ('free','paid')),
  status text not null default 'healthy',
  status_reason text,
  status_changed_at timestamptz not null default now(),
  priority int not null default 1,
  weight int not null default 1,
  monthly_budget numeric,
  tags text[] not null default '{}',
  disabled_models text[] not null default '{}',
  meta jsonb not null default '{}',
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

-- keyed hash of the secret: lets us spot a key added twice without storing or comparing the plain key
alter table provider_keys add column if not exists secret_hash text;
create unique index if not exists provider_keys_secret_hash on provider_keys (provider, secret_hash);

create table if not exists key_state_events (
  id bigserial primary key,
  key_id int not null references provider_keys(id) on delete cascade,
  from_state text, to_state text not null, reason text,
  at timestamptz not null default now()
);
create index if not exists key_state_events_key_at on key_state_events (key_id, at desc);

create table if not exists probe_results (
  id bigserial primary key,
  key_id int not null references provider_keys(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null,                -- check | probe
  ok boolean not null,
  latency_ms int, status int, detail text
);
create index if not exists probe_results_key_at on probe_results (key_id, at desc);

create table if not exists routes (
  id serial primary key,
  name text unique not null,
  description text not null default '',
  strategy text not null default 'priority',
  max_attempts int not null default 3,
  timeout_ms int not null default 30000,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
-- streaming only: give up on a try that sends no first token in time and move to the next model (null = off)
alter table routes add column if not exists first_token_ms int;

create table if not exists route_targets (
  id serial primary key,
  route_id int not null references routes(id) on delete cascade,
  position int not null,
  provider text not null,
  model text not null,
  key_tier text not null default 'any' check (key_tier in ('free','paid','any')),
  key_tag text
);

create table if not exists model_prices (
  provider text not null,
  model text not null,
  name text,
  input_per_m numeric not null default 0,
  output_per_m numeric not null default 0,
  context_length int,
  is_free boolean not null default false,
  ref_model text,                    -- paid counterpart used for "equivalent cost"
  override boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (provider, model)
);

create table if not exists clients (
  id serial primary key,
  name text not null,
  contact_email text,
  status text not null default 'active' check (status in ('active','suspended')),
  plan text not null default 'standard',
  allowed_routes text[] not null default '{}',   -- empty = all routes
  monthly_token_quota bigint,
  rpm_limit int,
  markup_pct numeric,
  portal_password_hash text,
  notes text not null default '',
  created_at timestamptz not null default now()
);

-- guardrails: set by the admin; portal_guardrails: added by the client in the portal (both apply)
alter table clients add column if not exists guardrails jsonb not null default '{}';
alter table clients add column if not exists portal_guardrails jsonb not null default '{}';

create table if not exists client_keys (
  id serial primary key,
  client_id int not null references clients(id) on delete cascade,
  name text not null default 'default',
  key_hash text unique not null,
  prefix text not null,
  status text not null default 'active' check (status in ('active','revoked')),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table if not exists usage_events (
  request_id text primary key,
  at timestamptz not null,
  client_id int, client_key_id int,
  route text, provider text, model text, key_id int,
  attempts int not null default 1,
  attempt_log jsonb not null default '[]',
  status text not null,              -- success | failed_over | failed
  http_status int, error_class text,
  latency_ms int,
  tokens_in int not null default 0, tokens_out int not null default 0,
  cost numeric not null default 0,       -- what the provider charges
  list_cost numeric not null default 0,  -- what it would cost at paid prices (free models)
  estimated boolean not null default false,
  stream boolean not null default false
);
create index if not exists usage_events_at on usage_events (at desc);
create index if not exists usage_events_client_at on usage_events (client_id, at desc);
create index if not exists usage_events_key_at on usage_events (key_id, at desc);

create table if not exists alert_rules (
  id serial primary key,
  type text not null,                -- builtin type or 'metric'
  name text not null,
  severity text not null check (severity in ('info','warning','critical')),
  metric text, scope text not null default 'all', op text not null default 'gt',
  threshold numeric, window_min int not null default 5,
  enabled boolean not null default true,
  builtin boolean not null default false
);

create table if not exists alerts (
  id bigserial primary key,
  rule_id int references alert_rules(id) on delete set null,
  type text not null,
  severity text not null,
  title text not null,
  detail text not null default '',
  action text not null default '',
  subject_type text, subject_id text,
  dedupe_key text not null,
  status text not null default 'open' check (status in ('open','acknowledged','resolved')),
  snoozed_until timestamptz,
  opened_at timestamptz not null default now(),
  acked_at timestamptz, acked_by text,
  resolved_at timestamptz, resolved_by text,
  timeline jsonb not null default '[]'
);
create unique index if not exists alerts_one_open on alerts (dedupe_key) where status <> 'resolved';
create index if not exists alerts_opened on alerts (opened_at desc);

create table if not exists audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null, action text not null, target text not null default ''
);

create table if not exists portal_sessions (
  id text primary key,               -- sha256 of the cookie token
  client_id int not null references clients(id) on delete cascade,
  created_at timestamptz not null default now()
);
