-- 새해 소원 순례 (2026.12.22 ~ 2027.1.4)
-- 1) 소원(kind='newyear'): 기존 temple_offerings에 종류 추가, 같은 검사 함수로만 올림
-- 2) 신고: 한 사람 한 번, 서로 다른 3명이 신고하면 자동으로 숨김 (관리자가 다시 보이게 할 수 있음)
-- 3) 타종: 하루 한 번 진짜 타종(누적 집계), 나머지는 연습
-- 4) 집계: 날짜별 유입 경로·소원·108배·타종·머문 시간

alter table public.temple_offerings drop constraint if exists temple_offerings_kind_check;
alter table public.temple_offerings add constraint temple_offerings_kind_check check (kind = any (array['tile', 'lantern', 'rack', 'newyear']));
alter table public.temple_offerings add column if not exists reports int not null default 0;
create index if not exists temple_offerings_newyear_idx on public.temple_offerings (kind, created_at desc);

create or replace function public.temple_offer(p_region text, p_kind text, p_temple text, p_color text, p_body text, p_nick text, p_client uuid)
returns public.temple_offerings language plpgsql security definer set search_path to '' as $function$
declare
  v_body text := btrim(regexp_replace(coalesce(p_body, ''), '\s+', ' ', 'g'));
  v_nick text := nullif(btrim(regexp_replace(coalesce(p_nick, ''), '\s+', ' ', 'g')), '');
  v_hash text := md5(p_client::text || ':temple-meta');
  v_all text;
  v_row public.temple_offerings;
begin
  if p_client is null then raise exception 'no_client'; end if;
  if p_kind not in ('tile', 'lantern', 'rack', 'newyear') then raise exception 'bad_kind'; end if;
  if char_length(v_body) < 1 then raise exception 'empty'; end if;
  v_body := left(v_body, case when p_kind = 'tile' then 24 else 40 end);
  v_all := v_body || ' ' || coalesce(v_nick, '');
  -- 전화번호·주민번호·이메일·링크처럼 보이는 것, 거친 말은 막기
  if v_all ~ '[0-9]{2,4}[- .]?[0-9]{3,4}[- .]?[0-9]{4}' or v_all ~ '[0-9]{6}[- ]?[1-4][0-9]{6}' then raise exception 'personal_info'; end if;
  if v_all ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+' then raise exception 'personal_info'; end if;
  if v_all ~* '(https?:|www\.|\.com|\.kr|\.net|open\.kakao|카톡|텔레그램|t\.me)' then raise exception 'link'; end if;
  if v_all ~* '(씨발|시발|씨바|ㅅㅂ|ㅆㅂ|병신|븅신|ㅂㅅ|개새|개색|좆|존나|졸라|썅|니미|느금|엠창|지랄|미친놈|미친년|fuck|shit|bitch)' then raise exception 'bad_word'; end if;
  -- 이름을 밝히는 꼴(예: "제 이름은 홍길동", "실명 ○○○")은 새해 소원에서 막음
  if p_kind = 'newyear' and v_all ~ '(제\s*이름|내\s*이름|실명|본명)\s*(은|는|이|:)?\s*[가-힣]{2,4}' then raise exception 'personal_info'; end if;
  -- 도배 방지: 한 사람 10분에 6개, 한 권역 1분에 40개, 새해 소원은 한 사람 하루 5개
  if (select count(*) from public.temple_offerings where client_hash = v_hash and created_at > now() - interval '10 minutes') >= 6 then raise exception 'too_many'; end if;
  if (select count(*) from public.temple_offerings where region = p_region and created_at > now() - interval '1 minute') >= 40 then raise exception 'busy'; end if;
  if p_kind = 'newyear' and (select count(*) from public.temple_offerings where client_hash = v_hash and kind = 'newyear' and created_at > now() - interval '1 day') >= 5 then raise exception 'too_many'; end if;
  insert into public.temple_offerings (region, kind, temple, color, body, nick, client_hash)
  values (p_region, p_kind, case when p_kind in ('lantern', 'newyear') then left(p_temple, 12) end, case when p_kind <> 'tile' then p_color end, v_body, left(v_nick, 16), v_hash)
  returning * into v_row;
  return v_row;
end;
$function$;

-- 신고
create table if not exists public.temple_offer_reports (
  offer_id bigint not null references public.temple_offerings(id) on delete cascade,
  client_hash text not null,
  created_at timestamptz not null default now(),
  primary key (offer_id, client_hash)
);
alter table public.temple_offer_reports enable row level security;

create or replace function public.temple_offer_report(p_id bigint, p_client uuid)
returns json language plpgsql security definer set search_path to '' as $$
declare v_hash text := md5(p_client::text || ':temple-meta'); v_n int;
begin
  if p_client is null then raise exception 'no_client'; end if;
  if (select count(*) from public.temple_offer_reports where client_hash = v_hash and created_at > now() - interval '1 day') >= 20 then raise exception 'too_many'; end if;
  insert into public.temple_offer_reports (offer_id, client_hash) values (p_id, v_hash) on conflict do nothing;
  select count(*) into v_n from public.temple_offer_reports where offer_id = p_id;
  update public.temple_offerings set reports = v_n, hidden = (hidden or v_n >= 3) where id = p_id;
  return json_build_object('reports', v_n, 'hidden', v_n >= 3);
end; $$;

-- 타종: 하루(한국 시간) 한 사람 한 번만 누적에 들어감
create table if not exists public.temple_bells (
  day date not null,
  client_hash text not null,
  region text,
  created_at timestamptz not null default now(),
  primary key (day, client_hash)
);
alter table public.temple_bells enable row level security;

create or replace function public.temple_bell_strike(p_client uuid, p_region text)
returns json language plpgsql security definer set search_path to '' as $$
declare v_hash text := md5(p_client::text || ':temple-meta'); v_day date := (now() at time zone 'Asia/Seoul')::date; v_new int;
begin
  if p_client is null then raise exception 'no_client'; end if;
  insert into public.temple_bells (day, client_hash, region) values (v_day, v_hash, left(p_region, 20)) on conflict do nothing;
  get diagnostics v_new = row_count;
  return json_build_object('counted', v_new = 1, 'total', (select count(*) from public.temple_bells), 'today', (select count(*) from public.temple_bells where day = v_day));
end; $$;

-- 모두가 보는 숫자 + 서버 시각(카운트다운을 휴대폰 시계가 아니라 서버 시계에 맞춤)
create or replace function public.temple_ny_stats(p_client uuid default null)
returns json language sql security definer set search_path to '' stable as $$
  select json_build_object(
    'now', now(),
    'wishers', (select count(distinct client_hash) from public.temple_offerings where kind = 'newyear'),
    'wishes', (select count(*) from public.temple_offerings where kind = 'newyear' and not hidden),
    'bells', (select count(*) from public.temple_bells),
    'bells_today', (select count(*) from public.temple_bells where day = (now() at time zone 'Asia/Seoul')::date),
    'rang_today', p_client is not null and exists (select 1 from public.temple_bells where day = (now() at time zone 'Asia/Seoul')::date and client_hash = md5(p_client::text || ':temple-meta'))
  );
$$;

-- 집계 기록
create table if not exists public.temple_ny_log (
  id bigint generated always as identity primary key,
  day date not null default ((now() at time zone 'Asia/Seoul')::date),
  client_hash text not null,
  ev text not null check (ev in ('visit', 'wish', 'b108', 'bell', 'stay', 'share', 'cta')),
  src text,
  n int not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists temple_ny_log_day_idx on public.temple_ny_log (day, ev);
alter table public.temple_ny_log enable row level security;

create or replace function public.temple_ny_track(p_client uuid, p_ev text, p_src text default null, p_n int default 1)
returns void language plpgsql security definer set search_path to '' as $$
declare v_hash text := md5(p_client::text || ':temple-meta'); v_day date := (now() at time zone 'Asia/Seoul')::date;
begin
  if p_client is null or p_ev not in ('visit', 'wish', 'b108', 'bell', 'stay', 'share', 'cta') then return; end if;
  if (select count(*) from public.temple_ny_log where client_hash = v_hash and day = v_day) >= 300 then return; end if;
  if p_ev = 'visit' and exists (select 1 from public.temple_ny_log where client_hash = v_hash and day = v_day and ev = 'visit') then return; end if;
  insert into public.temple_ny_log (day, client_hash, ev, src, n)
  values (v_day, v_hash, p_ev, case when p_src in ('vibe', 'threads', 'instagram', 'kakao', 'hub', 'direct', 'other') then p_src else 'other' end,
          greatest(0, least(coalesce(p_n, 1), case when p_ev = 'stay' then 3 * 3600 else 1 end)));
end; $$;

grant execute on function public.temple_offer_report(bigint, uuid), public.temple_bell_strike(uuid, text), public.temple_ny_stats(uuid), public.temple_ny_track(uuid, text, text, int) to anon, authenticated;
