create table if not exists gyms (
  id serial primary key,
  name text not null,
  template text not null default 'Hi {name}, your {plan} membership at {gym} {when}. Please renew at the counter or by UPI so you can carry on without a break.',
  created_at timestamptz not null default now()
);

create table if not exists users (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  name text not null,
  email text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists users_email_key on users (lower(email));

create table if not exists plans (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  name text not null,
  months int not null check (months between 1 and 60),
  price int not null check (price >= 0),
  position int not null default 0
);
create index if not exists plans_gym_idx on plans (gym_id);

create table if not exists members (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  name text not null,
  phone text not null default '',
  plan_id int references plans(id) on delete set null,
  plan_name text not null,
  start_date date not null,
  expiry_date date not null,
  joined_on date not null,
  due int not null default 0 check (due >= 0),
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists members_gym_idx on members (gym_id);

create table if not exists payments (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  member_id int not null references members(id) on delete cascade,
  paid_on date not null,
  amount int not null check (amount >= 0),
  plan_name text not null,
  months int not null default 0,
  mode text not null default 'Cash',
  created_at timestamptz not null default now()
);
create index if not exists payments_member_idx on payments (member_id);
create index if not exists payments_gym_date_idx on payments (gym_id, paid_on);

create table if not exists checkins (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  member_id int not null references members(id) on delete cascade,
  at timestamptz not null default now(),
  day date not null
);
create unique index if not exists checkins_member_day on checkins (member_id, day);
create index if not exists checkins_gym_at_idx on checkins (gym_id, at);

-- Member portal + Calorie Tracker (safe to run repeatedly)
alter table members add column if not exists access_token_hash text;
alter table members add column if not exists calorie_goal int check (calorie_goal is null or calorie_goal between 800 and 10000);
create unique index if not exists members_token_key on members (access_token_hash) where access_token_hash is not null;

create table if not exists meal_photos (
  id serial primary key,
  gym_id int not null references gyms(id) on delete cascade,
  member_id int not null references members(id) on delete cascade,
  meal_type text not null default 'meal',
  note text,
  image bytea not null,
  mime text not null,
  trainer_comment text,
  commented_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists meal_photos_member_idx on meal_photos (member_id, created_at desc);
create index if not exists meal_photos_gym_idx on meal_photos (gym_id, created_at desc);

-- Calorie Tracker: the AI estimate (or the member's corrected values) for each meal
alter table meal_photos add column if not exists dish text;
alter table meal_photos add column if not exists calories int check (calories is null or calories between 0 and 10000);
alter table meal_photos add column if not exists protein_g numeric(6,1);
alter table meal_photos add column if not exists carbs_g numeric(6,1);
alter table meal_photos add column if not exists fat_g numeric(6,1);
alter table meal_photos add column if not exists fiber_g numeric(6,1);
alter table meal_photos add column if not exists items jsonb;
alter table meal_photos add column if not exists confidence text;
alter table meal_photos add column if not exists ai_estimated boolean not null default false;

-- Every AI scan, saved or not, so each member's daily limit also protects the API bill
create table if not exists calorie_scans (
  id serial primary key,
  member_id int not null references members(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists calorie_scans_member_idx on calorie_scans (member_id, created_at desc);

-- Free-tier storage: photos older than IMAGE_KEEP_DAYS are dropped, the numbers stay
alter table meal_photos alter column image drop not null;
