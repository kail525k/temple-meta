-- 수월 · 수익화 슬롯 클릭 표식 (보시·후원, 템플스테이 링크)
-- 앱이 stat 에 click 을 함께 보내면 이 표에 누적돼요 (순위 계산에는 안 쓰고, 어느 정도 눌리는지 보는 용도)
-- 기존 표에 뒤늦게 붙는 열이라 not null default 0 으로 안전하게 더함
alter table public.temple_stats add column if not exists clicks integer not null default 0;
alter table public.temple_stats add column if not exists d_clicks integer not null default 0;
