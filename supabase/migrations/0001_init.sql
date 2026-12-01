-- =====================================================================
-- Decorate AI — initial schema (portable PostgreSQL).
--
-- Runs unchanged on local PGlite (zero-cost prototype) and on Supabase
-- Postgres. Supabase-only pieces (auth.users link, RLS policies that call
-- auth.uid()) live in supabase/rls/ and are applied only on Supabase.
-- Money is stored as integer minor units (bigint) — never floats.
-- =====================================================================


-- ---------- Reference data -------------------------------------------
create table currencies (
  code text primary key,              -- ISO 4217
  minor_unit smallint not null,       -- digits after the decimal point
  symbol text not null
);

create table markets (
  code text primary key,              -- ISO 3166-1 alpha-2
  name_en text not null,
  name_ar text not null,
  default_currency text not null references currencies(code),
  active boolean not null default true
);

-- ---------- Identity ---------------------------------------------------
create table profiles (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text,                 -- local auth only; null when Supabase Auth owns identity
  display_name text,
  user_type text not null default 'customer' check (user_type in ('customer','designer','merchant')),
  locale text not null default 'en' check (locale in ('en','ar')),
  country text references markets(code),
  currency text references currencies(code),
  preferences jsonb not null default '{}'::jsonb,
  is_platform_admin boolean not null default false,
  status text not null default 'active' check (status in ('active','suspended','deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table sessions (
  id text primary key,                -- sha256 of the opaque cookie token
  user_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user_idx on sessions(user_id);

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  kind text not null check (kind in ('merchant','studio')),
  status text not null default 'pending' check (status in ('pending','active','rejected','suspended')),
  created_at timestamptz not null default now()
);

create table organization_members (
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  role text not null check (role in ('owner','admin','staff','designer')),
  permissions text[] not null default '{}',   -- explicit staff permissions, e.g. {'catalog:write'}
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index org_members_user_idx on organization_members(user_id);

create table merchant_profiles (
  organization_id uuid primary key references organizations(id) on delete cascade,
  website_url text,
  integration_type text not null default 'manual' check (integration_type in ('manual','csv','woocommerce_store_api','api')),
  integration_authorized_at timestamptz,
  notes text
);

-- ---------- Catalog ----------------------------------------------------
create table categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name_en text not null,
  name_ar text,
  parent_id uuid references categories(id) on delete set null,
  -- Normalised design role used by the planner (seating, table, lighting, planter, decor, ...)
  design_role text
);

create table products (
  id uuid primary key default gen_random_uuid(),
  merchant_org_id uuid not null references organizations(id) on delete cascade,
  external_id text not null,          -- merchant's own product id
  sku text,
  slug text not null,
  name_en text not null,
  name_ar text,
  description_en text,
  description_ar text,
  primary_category_id uuid references categories(id) on delete set null,
  design_role text,                   -- copied from category for fast filtering
  materials text[] not null default '{}',
  colors text[] not null default '{}',
  style_tags text[] not null default '{}',
  width_cm numeric(10,2),             -- null = unknown (never invented)
  height_cm numeric(10,2),
  depth_cm numeric(10,2),
  min_price_minor bigint,             -- lowest purchasable price (base or any variant)
  max_price_minor bigint,
  currency text not null references currencies(code),
  availability text not null default 'unknown' check (availability in ('in_stock','backorder','out_of_stock','unknown')),
  official_url text,
  moderation_status text not null default 'pending' check (moderation_status in ('draft','pending','approved','rejected')),
  is_demo boolean not null default false,  -- fictional demo data must never be shown as a real merchant product
  source text not null default 'manual',
  last_synced_at timestamptz,
  search tsvector,                   -- maintained by products_search_trg
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_org_id, external_id)
);
create index products_role_idx on products(design_role, moderation_status, availability);
create index products_price_idx on products(min_price_minor);
create index products_search_idx on products using gin(search);

create function products_search_update() returns trigger language plpgsql as $$
begin
  new.search :=
    setweight(to_tsvector('simple', coalesce(new.name_en,'')), 'A') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(new.style_tags,' '),'') || ' ' ||
      coalesce(array_to_string(new.materials,' '),'') || ' ' || coalesce(array_to_string(new.colors,' '),'') || ' ' ||
      coalesce(new.design_role,'')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.description_en,'')), 'C');
  return new;
end $$;
create trigger products_search_trg before insert or update on products
  for each row execute function products_search_update();

create table product_categories (
  product_id uuid not null references products(id) on delete cascade,
  category_id uuid not null references categories(id) on delete cascade,
  primary key (product_id, category_id)
);

create table product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  external_id text not null,
  sku text,
  label text not null,                -- human readable, e.g. "Size: D 30cm W 30cm H 100cm"
  attributes jsonb not null default '{}'::jsonb,
  color text,
  material text,
  size text,
  width_cm numeric(10,2),
  height_cm numeric(10,2),
  depth_cm numeric(10,2),
  price_minor bigint,                 -- null = price unknown
  regular_price_minor bigint,
  currency text not null references currencies(code),
  availability text not null default 'unknown' check (availability in ('in_stock','backorder','out_of_stock','unknown')),
  image_url text,
  purchase_url text,
  position int not null default 0,
  unique (product_id, external_id)
);
create index variants_product_idx on product_variants(product_id);

create table product_images (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  url text not null,
  thumb_url text,
  alt text,
  position int not null default 0
);
create index product_images_product_idx on product_images(product_id, position);

create table product_market_availability (
  product_id uuid not null references products(id) on delete cascade,
  market_code text not null references markets(code),
  primary key (product_id, market_code)
);

create table catalog_imports (
  id uuid primary key default gen_random_uuid(),
  merchant_org_id uuid not null references organizations(id) on delete cascade,
  source text not null,
  status text not null check (status in ('running','completed','failed')),
  stats jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  started_by uuid references profiles(id),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

-- ---------- Projects & rooms -----------------------------------------
create table projects (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references profiles(id) on delete cascade,
  organization_id uuid references organizations(id) on delete set null,  -- studio projects
  name text not null,
  client_name text,
  market_code text not null references markets(code),
  currency text not null references currencies(code),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_owner_idx on projects(owner_user_id);

create table rooms (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  room_type text not null default 'living_room',
  width_cm numeric(10,2),
  length_cm numeric(10,2),
  height_cm numeric(10,2),
  budget_minor bigint,
  preferences jsonb not null default '{}'::jsonb,
  room_analysis jsonb,                -- cached vision analysis (keyed by source image)
  room_analysis_image_id uuid,
  created_at timestamptz not null default now()
);
create index rooms_project_idx on rooms(project_id);

create table room_images (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  storage_path text not null,
  thumb_path text not null,
  mime text not null,
  width int not null,
  height int not null,
  bytes int not null,
  sha256 text not null,
  created_at timestamptz not null default now()
);
create index room_images_room_idx on room_images(room_id, created_at desc);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null unique references rooms(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant','system')),
  content text not null,
  intent text,
  payload jsonb,
  design_version_id uuid,
  created_at timestamptz not null default now()
);
create index messages_conv_idx on messages(conversation_id, created_at);

-- ---------- Designs ----------------------------------------------------
create table design_versions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  parent_id uuid references design_versions(id) on delete set null,
  version_number int not null,
  status text not null check (status in ('planning','ready','failed')),
  -- current: image reflects items; stale: items changed, image shows parent's items;
  -- generating: a render job is running; failed: render failed; none: no render yet
  image_status text not null default 'none' check (image_status in ('none','generating','current','stale','failed')),
  change_summary text,
  prompt text,
  brief jsonb,
  plan jsonb,
  source_image_id uuid references room_images(id) on delete set null,
  image_path text,
  image_meta jsonb,                   -- provider/model/fidelity label
  validation jsonb,
  warnings jsonb not null default '[]'::jsonb,
  subtotal_minor bigint not null default 0,
  currency text not null references currencies(code),
  budget_minor bigint,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  unique (room_id, version_number)
);

create table design_items (
  id uuid primary key default gen_random_uuid(),
  design_version_id uuid not null references design_versions(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  variant_id uuid references product_variants(id) on delete set null,
  quantity int not null default 1 check (quantity > 0),
  -- price/name snapshots keep the design stable when the catalog changes
  unit_price_minor bigint,
  currency text not null references currencies(code),
  name_snapshot text not null,
  variant_label_snapshot text,
  image_url_snapshot text,
  product_url_snapshot text,
  design_role text,
  placement text,
  rationale text,
  position int not null default 0
);
create index design_items_version_idx on design_items(design_version_id);

create table generation_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('design','render')),
  status text not null default 'QUEUED' check (status in ('QUEUED','PROCESSING','COMPLETED','FAILED','CANCELLED')),
  owner_user_id uuid not null references profiles(id) on delete cascade,
  room_id uuid not null references rooms(id) on delete cascade,
  design_version_id uuid references design_versions(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  idempotency_key text not null unique,
  attempts int not null default 0,
  max_attempts int not null default 2,
  locked_by text,
  lease_expires_at timestamptz,
  progress int not null default 0,
  progress_message text,
  error text,
  cost_meta jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index jobs_claim_idx on generation_jobs(status, created_at);
create index jobs_room_idx on generation_jobs(room_id, created_at desc);

create table saved_products (
  user_id uuid not null references profiles(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create table share_links (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  design_version_id uuid not null references design_versions(id) on delete cascade,
  created_by uuid not null references profiles(id) on delete cascade,
  revoked_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------- Billing & usage -------------------------------------------
create table plans (
  code text primary key,
  audience text not null check (audience in ('customer','designer','merchant')),
  name text not null,
  price_note text,                    -- final prices are set by the founder later
  entitlements jsonb not null,
  active boolean not null default true
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete cascade,
  organization_id uuid references organizations(id) on delete cascade,
  plan_code text not null references plans(code),
  status text not null check (status in ('active','cancelled','expired')),
  source text not null default 'manual',
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  check (user_id is not null or organization_id is not null)
);

-- Auditable credit ledger. reserve (-n) before work, then either
-- finalize (0, marks the reserve as charged) or release (+n, refund).
create table usage_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  job_id uuid references generation_jobs(id) on delete set null,
  entry_type text not null check (entry_type in ('reserve','finalize','release','grant')),
  amount int not null,
  reason text,
  created_at timestamptz not null default now(),
  unique (job_id, entry_type)
);
create index usage_user_idx on usage_ledger(user_id, created_at);

create table analytics_events (
  id bigint generated always as identity primary key,
  event text not null check (event in ('product_impression','product_recommended','product_selected','product_replaced','product_outbound_click')),
  product_id uuid references products(id) on delete set null,
  merchant_org_id uuid references organizations(id) on delete cascade,
  user_id uuid references profiles(id) on delete set null,
  design_version_id uuid references design_versions(id) on delete set null,
  created_at timestamptz not null default now()
);
create index analytics_merchant_idx on analytics_events(merchant_org_id, event, created_at);

create table audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid references profiles(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  meta jsonb,
  created_at timestamptz not null default now()
);

create table feature_flags (
  key text primary key,
  enabled boolean not null default false,
  description text
);
