-- ──────────────────────────────────────────────────────────────
-- platform_competitions
-- ──────────────────────────────────────────────────────────────
create table if not exists platform_competitions (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(title) <= 200),
  description  text not null check (char_length(description) <= 10000),
  image_url    text not null,
  reg_start    timestamptz not null,
  reg_end      timestamptz not null,
  voting_end   timestamptz not null,
  author_id    uuid references profiles(id) on delete set null,
  author_name  text not null default 'Admin',
  created_at   timestamptz not null default now(),

  constraint reg_end_after_start   check (reg_end   > reg_start),
  constraint voting_end_after_reg  check (voting_end > reg_end)
);

-- ──────────────────────────────────────────────────────────────
-- competition_entries  (player submissions)
-- ──────────────────────────────────────────────────────────────
create table if not exists competition_entries (
  id               uuid primary key default gen_random_uuid(),
  competition_id   uuid not null references platform_competitions(id) on delete cascade,
  user_id          uuid not null references profiles(id) on delete cascade,
  username         text not null,
  created_at       timestamptz not null default now(),

  unique (competition_id, user_id)
);

-- ──────────────────────────────────────────────────────────────
-- competition_votes  (one vote per user per competition)
-- ──────────────────────────────────────────────────────────────
create table if not exists competition_votes (
  id               uuid primary key default gen_random_uuid(),
  competition_id   uuid not null references platform_competitions(id) on delete cascade,
  voter_id         uuid not null references profiles(id) on delete cascade,
  entry_id         uuid not null references competition_entries(id) on delete cascade,
  created_at       timestamptz not null default now(),

  unique (competition_id, voter_id)
);

-- ──────────────────────────────────────────────────────────────
-- Indexes
-- ──────────────────────────────────────────────────────────────
create index if not exists idx_competitions_reg_start  on platform_competitions(reg_start);
create index if not exists idx_competitions_reg_end    on platform_competitions(reg_end);
create index if not exists idx_competitions_voting_end on platform_competitions(voting_end);
create index if not exists idx_entries_competition     on competition_entries(competition_id);
create index if not exists idx_votes_competition       on competition_votes(competition_id);
create index if not exists idx_votes_entry             on competition_votes(entry_id);

-- ──────────────────────────────────────────────────────────────
-- Row Level Security
-- ──────────────────────────────────────────────────────────────
alter table platform_competitions  enable row level security;
alter table competition_entries    enable row level security;
alter table competition_votes      enable row level security;

-- Anyone can read competitions
create policy "public read competitions"
  on platform_competitions for select using (true);

-- Anyone can read entries
create policy "public read entries"
  on competition_entries for select using (true);

-- Anyone can read votes
create policy "public read votes"
  on competition_votes for select using (true);

-- All writes go through the service-role key (backend only),
-- so no additional insert/update/delete policies are needed.
