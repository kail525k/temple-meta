// 사찰 제보 운영: 새 제보 텔레그램 알림 · 텔레그램 코드로 관리자 로그인 · 제보 목록/상태 변경
// 스님 인증: 관리자가 초대 코드 발급 → 스님 기기가 코드+서명 공개키 등록 → 서명으로 접속 확인 (사칭 방지)
// 비밀값: TELEGRAM_BOT_TOKEN (운영자가 Supabase 대시보드 Edge Function Secrets에 직접 넣음)
import { createClient } from 'npm:@supabase/supabase-js@2';

const SB = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
// 붙여 넣을 때 앞뒤 공백·줄바꿈이나 BotFather 안내 문구가 같이 들어가도 토큰 부분만 골라 씀
const RAW = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
const TOKEN = (RAW.match(/\d{5,}:[A-Za-z0-9_-]{30,}/) || [RAW.replace(/^bot/i, '').replace(/\s+/g, '')])[0];
const ADMIN_URL = 'https://temple-meta.vercel.app/admin.html';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b => b.toString(16).padStart(2, '0')).join('');
const cut = (s: string | null, n = 700) => !s ? '' : s.length > n ? s.slice(0, n) + '…' : s;
const STATUS = ['new', 'review', 'done', 'reject'];

/* ── 스님 인증 ── */
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 글자(0·O·1·I) 뺌
const mkCode = () => { const s = [...crypto.getRandomValues(new Uint8Array(8))].map(b => ABC[b % 32]).join(''); return s.slice(0, 4) + '-' + s.slice(4); };
const normCode = (c: unknown) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const b64d = (x: string) => Uint8Array.from(atob(x), c => c.charCodeAt(0));
const clean = (x: unknown, n: number) => String(x ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
async function pubKey(pub: string) { return await crypto.subtle.importKey('raw', b64d(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); }
async function verifySig(pub: string, msg: string, sig: unknown) {
  try { return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await pubKey(pub), b64d(String(sig)), new TextEncoder().encode(msg)); } catch { return false; }
}
const LIVE_MS = 4 * 60e3;
async function monkRedeem(b: Record<string, unknown>) {
  const code = normCode(b.code); if (code.length !== 8) throw new Error('bad_code');
  const pub = String(b.pubkey || ''); try { await pubKey(pub); } catch { throw new Error('bad_key'); }
  const { data: m } = await SB.from('temple_monks').select('*').eq('code_hash', await sha('m:' + code)).is('redeemed_at', null).is('revoked_at', null).maybeSingle();
  if (!m || !m.code_expires || Date.parse(m.code_expires) < Date.now()) throw new Error('no_code');
  const { data: got } = await SB.from('temple_monks').update({ pubkey: pub, redeemed_at: new Date().toISOString(), code_hash: null }).eq('id', m.id).is('redeemed_at', null).select('id');
  if (!got || !got.length) throw new Error('no_code');
  return { id: m.id, region: m.region, temple: m.temple, name: m.name };
}
async function monkPing(b: Record<string, unknown>) {
  const id = String(b.id || ''), t = Number(b.t), region = clean(b.region, 20), temple = clean(b.temple, 30);
  if (!/^[0-9a-f-]{36}$/.test(id) || !Number.isFinite(t) || Math.abs(Date.now() - t) > 10 * 60e3) throw new Error('bad_ping');
  const { data: m } = await SB.from('temple_monks').select('id,region,temple,name,pubkey,revoked_at,last_t').eq('id', id).maybeSingle();
  if (!m || !m.pubkey) throw new Error('no_monk');
  if (m.revoked_at) throw new Error('revoked');
  if (m.last_t && t <= Number(m.last_t)) throw new Error('old_ping');
  if (!(await verifySig(m.pubkey, `ping|${id}|${t}|${region}|${temple}`, b.sig))) throw new Error('bad_sig');
  await SB.from('temple_monks').update({ last_seen: new Date().toISOString(), last_t: t, cur_region: region || null, cur_temple: temple || null }).eq('id', id);
  return { ok: true, monk: { id, region: m.region, temple: m.temple, name: m.name } };
}
async function monksPublic() { // 누구나: 인증된 스님 명단(공개키 포함 · 서명 확인용) + 지금 접속 여부
  const { data, error } = await SB.from('temple_monks').select('id,region,temple,name,pubkey,last_seen,cur_region,cur_temple').not('redeemed_at', 'is', null).is('revoked_at', null).limit(500);
  if (error) throw error;
  return (data || []).map(m => { const live = !!m.last_seen && Date.now() - Date.parse(m.last_seen) < LIVE_MS; return { id: m.id, region: m.region, temple: m.temple, name: m.name, pubkey: m.pubkey, live, cur_region: live ? m.cur_region : null, cur_temple: live ? m.cur_temple : null }; });
}

/* ── 순위: 절 횟수 · 방석에 앉아 있던 시간 · 화면을 켜고 머문 시간 ──
   기기마다 무작위 기록 번호 + 비밀 열쇠(해시만 저장) · 실제로 흐른 시간보다 많이 올릴 수 없게 잘라서 더함 */
const kstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const statNick = (n: unknown) => clean(n, 24).replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/\d{4,}/g, '').replace(/\s*(큰\s*)?스\s*님|주지\s*(스님)?|🪷/g, '').replace(/\s+/g, ' ').trim().slice(0, 12) || '순례자';
const int = (x: unknown) => Math.max(0, Math.floor(Number(x) || 0));
async function statReport(b: Record<string, unknown>) {
  const id = String(b.id || '').toLowerCase(), key = String(b.key || '');
  if (!UUID.test(id) || key.length < 20 || key.length > 100) throw new Error('bad_stat');
  const kh = await sha('k:' + key), now = Date.now(), day = kstDay();
  const { data: row } = await SB.from('temple_stats').select('*').eq('id', id).maybeSingle();
  if (row && row.key_hash !== kh) throw new Error('bad_stat');
  const gap = row?.last_at ? (now - Date.parse(row.last_at)) / 1000 : 120;
  if (gap < 20) return { skipped: true };
  const cap = Math.min(gap + 15, 900); // 실제로 흐른 시간만큼만 (한 번에 최대 15분)
  const a = (b.add || {}) as Record<string, unknown>;
  const stay = Math.min(int(a.stay), cap), sit = Math.min(int(a.sit), stay), bows = Math.min(int(a.bows), Math.ceil(cap / 1.5)), click = Math.min(int(a.click), 20); // click: 보시·템플스테이 링크 같은 가벼운 이벤트 표식
  let monk_id = row?.monk_id ?? null;
  const mb = b.monk as Record<string, unknown> | undefined; // 인증된 스님 기기의 서명이 맞으면 스님 기록으로 표시
  if (mb && UUID.test(String(mb.id)) && Math.abs(now - Number(mb.t)) < 10 * 60e3) {
    const { data: m } = await SB.from('temple_monks').select('id,pubkey,revoked_at').eq('id', String(mb.id)).maybeSingle();
    if (m?.pubkey && !m.revoked_at && await verifySig(m.pubkey, `p|stat:${id}|${mb.t}`, mb.sig)) monk_id = m.id;
  }
  const same = row?.day === day;
  const rec = {
    nick: statNick(b.nick), monk_id, day, last_at: new Date(now).toISOString(),
    bows: (row?.bows || 0) + bows, sit_sec: (row?.sit_sec || 0) + sit, stay_sec: (row?.stay_sec || 0) + stay, clicks: (row?.clicks || 0) + click,
    d_bows: (same ? row.d_bows : 0) + bows, d_sit: (same ? row.d_sit : 0) + sit, d_stay: (same ? row.d_stay : 0) + stay, d_clicks: (same ? row.d_clicks : 0) + click,
  };
  const { error } = row ? await SB.from('temple_stats').update(rec).eq('id', id).eq('key_hash', kh) : await SB.from('temple_stats').insert({ id, key_hash: kh, ...rec });
  if (error) throw error;
  return { ok: true, took: { bows, sit, stay, click } };
}
const METRIC: Record<string, [string, string]> = { bows: ['bows', 'd_bows'], sit: ['sit_sec', 'd_sit'], stay: ['stay_sec', 'd_stay'] };
async function ranks(b: Record<string, unknown>) { // 누구나: 오늘·전체 순위 위 10명 (기록 번호는 내보내지 않음) + 내 순위
  const day = kstDay(), id = String(b.id || '').toLowerCase(), key = String(b.key || '');
  const { data: monks } = await SB.from('temple_monks').select('id,temple,name,revoked_at').not('redeemed_at', 'is', null).limit(500);
  const MK = new Map((monks || []).filter(m => !m.revoked_at).map(m => [m.id as string, `${m.temple} ${m.name} 스님`]));
  let me: Record<string, unknown> | null = null;
  if (UUID.test(id) && key) { const { data } = await SB.from('temple_stats').select('*').eq('id', id).maybeSingle(); if (data && data.key_hash === await sha('k:' + key)) me = data; }
  const out: Record<string, Record<string, unknown> | unknown> = { day, today: {}, all: {}, me: null };
  const mine: Record<string, Record<string, unknown>> = { today: {}, all: {} };
  await Promise.all(Object.entries(METRIC).flatMap(([k, [allCol, dayCol]]) => ['all', 'today'].map(async per => {
    const col = per === 'all' ? allCol : dayCol;
    let q = SB.from('temple_stats').select(`id,nick,monk_id,${col}`).gt(col, 0);
    if (per === 'today') q = q.eq('day', day);
    const { data, error } = await q.order(col, { ascending: false }).limit(10); if (error) throw error;
    (out[per] as Record<string, unknown>)[k] = (data || []).map((r: Record<string, unknown>) => ({ nick: r.nick, v: r[col], monk: r.monk_id ? MK.get(r.monk_id as string) || null : null, me: !!me && r.id === me.id }));
    if (me) {
      const v = per === 'today' && me.day !== day ? 0 : Number(me[col]) || 0;
      let rank: number | null = null;
      if (v > 0) { let c = SB.from('temple_stats').select('id', { count: 'exact', head: true }).gt(col, v); if (per === 'today') c = c.eq('day', day); const { count } = await c; rank = (count || 0) + 1; }
      mine[per][k] = { v, rank };
    }
  })));
  if (me) out.me = { nick: me.nick, monk: me.monk_id ? MK.get(me.monk_id as string) || null : null, ...mine };
  return out;
}

async function tg(method: string, body: Record<string, unknown>) {
  if (!TOKEN) throw new Error('no_token');
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error('telegram:' + (j.description || r.status));
  return j.result;
}
async function kv(key: string) { const { data } = await SB.from('admin_kv').select('value').eq('key', key).maybeSingle(); return (data?.value as string) ?? null; }
async function setKv(key: string, value: string | null) {
  if (value === null) await SB.from('admin_kv').delete().eq('key', key);
  else await SB.from('admin_kv').upsert({ key, value, updated_at: new Date().toISOString() });
}
const chatId = () => kv('tg_chat_id');

// 봇에게 /start 를 보낸 1:1 채팅을 운영자 채팅으로 연결 (이미 연결돼 있으면 그대로)
async function link() {
  const have = await chatId(); if (have) return have;
  const ups = await tg('getUpdates', { timeout: 0, allowed_updates: ['message'] }) as Array<{ message?: { text?: string, chat?: { id: number, type: string } } }>;
  const m = [...ups].reverse().find(u => u.message?.chat?.type === 'private' && /^\/start/.test(u.message?.text || ''));
  if (!m) return null;
  const id = String(m.message!.chat!.id); await setKv('tg_chat_id', id);
  await tg('sendMessage', { chat_id: id, text: `🙏 수월 제보 알림이 연결되었어요.\n새 사찰 제보가 들어오면 여기로 바로 알려 드릴게요.\n관리자 화면: ${ADMIN_URL}` });
  return id;
}

function fmt(r: Record<string, string | number | null>) {
  const L = [`🙏 수월 · 새 사찰 제보 #${r.id}`, `사찰: ${r.temple_name}${r.sido ? ` (${r.sido})` : ''}`];
  if (r.address) L.push(`주소: ${cut(r.address as string, 200)}`);
  if (r.map_url) L.push(`지도: ${cut(r.map_url as string, 300)}`);
  L.push(`제보: ${r.role}${r.reporter ? ' · ' + cut(r.reporter as string, 40) : ''}`);
  if (r.contact) L.push(`연락처: ${cut(r.contact as string, 100)}`);
  if (r.halls) L.push(`\n전각·부처님: ${cut(r.halls as string)}`);
  if (r.photos) L.push(`\n사진: ${cut(r.photos as string, 500)}`);
  if (r.note) L.push(`\n하고 싶은 말: ${cut(r.note as string)}`);
  L.push(`\n관리자 화면: ${ADMIN_URL}`);
  return L.join('\n');
}

// 아직 알리지 않은 제보만 골라 보냄 (여러 번 불려도 한 번씩만 감)
async function notify() {
  if (!TOKEN) return { sent: 0, reason: 'no_token' };
  const id = (await chatId()) || (await link().catch(() => null));
  if (!id) return { sent: 0, reason: 'not_linked' };
  const { data } = await SB.from('temple_reports').select('*').is('notified_at', null).order('id').limit(10);
  let sent = 0;
  for (const r of data || []) {
    const { data: got } = await SB.from('temple_reports').update({ notified_at: new Date().toISOString() }).eq('id', r.id).is('notified_at', null).select('id');
    if (!got || !got.length) continue;
    try { await tg('sendMessage', { chat_id: id, text: fmt(r), disable_web_page_preview: true }); sent++; }
    catch (e) { await SB.from('temple_reports').update({ notified_at: null }).eq('id', r.id); throw e; }
  }
  return { sent };
}

async function sendCode() {
  const id = await chatId(); if (!id) throw new Error('not_linked');
  const { data: recent } = await SB.from('admin_codes').select('created_at').gte('created_at', new Date(Date.now() - 86400e3).toISOString()).order('created_at', { ascending: false });
  if (recent && recent.length >= 15) throw new Error('too_many');
  if (recent && recent[0] && Date.now() - Date.parse(recent[0].created_at) < 40e3) throw new Error('wait');
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  await SB.from('admin_codes').insert({ code_hash: await sha('c:' + code), expires_at: new Date(Date.now() + 10 * 60e3).toISOString() });
  await tg('sendMessage', { chat_id: id, text: `🔐 수월 관리자 로그인 코드: ${code}\n10분 안에 입력해 주세요. 직접 요청하지 않았다면 무시하세요.` });
}
async function login(raw: unknown) {
  const code = String(raw || '').replace(/\D/g, ''); if (code.length !== 6) throw new Error('bad_code');
  const { data: c } = await SB.from('admin_codes').select('*').eq('used', false).gt('expires_at', new Date().toISOString()).order('id', { ascending: false }).limit(1).maybeSingle();
  if (!c) throw new Error('expired');
  if (c.tries >= 5) throw new Error('too_many_tries');
  if (c.code_hash !== await sha('c:' + code)) { await SB.from('admin_codes').update({ tries: c.tries + 1 }).eq('id', c.id); throw new Error('wrong_code'); }
  await SB.from('admin_codes').update({ used: true }).eq('id', c.id);
  const tok = crypto.randomUUID() + crypto.randomUUID();
  await SB.from('admin_sessions').insert({ token_hash: await sha('s:' + tok), expires_at: new Date(Date.now() + 30 * 86400e3).toISOString() });
  return tok;
}
async function authed(tok: unknown) {
  if (typeof tok !== 'string' || tok.length < 40) return false;
  const { data } = await SB.from('admin_sessions').select('expires_at').eq('token_hash', await sha('s:' + tok)).maybeSingle();
  return !!data && Date.parse(data.expires_at) > Date.now();
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let b: Record<string, unknown> = {}; try { b = await req.json(); } catch { /* 빈 요청 */ }
  try {
    switch (b.action) {
      case 'status': { // 토큰이 맞는지 텔레그램에 물어봐서 봇 아이디를 알려 줌 (토큰 자체는 절대 내보내지 않음)
        let bot = null, tokenError = null;
        if (TOKEN) { try { bot = (await tg('getMe', {}) as { username?: string }).username || null; } catch (e) { tokenError = String((e as Error).message || e); } }
        return json({ token: !!TOKEN, tokenOk: !!bot, bot, tokenError, linked: !!(await chatId()) });
      }
      case 'link': { if (!TOKEN) throw new Error('no_token'); const id = await link(); if (id) await notify().catch(() => null); return json({ linked: !!id }); }
      case 'notify': return json(await notify());
      case 'code': await sendCode(); return json({ ok: true });
      case 'login': return json({ token: await login(b.code) });
      case 'monk_redeem': return json({ monk: await monkRedeem(b) });
      case 'monk_ping': return json(await monkPing(b));
      case 'monks': return json({ monks: await monksPublic() });
      case 'stat': return json(await statReport(b));
      case 'ranks': return json(await ranks(b));
    }
    if (!(await authed(b.token))) return json({ error: 'auth' }, 401);
    switch (b.action) {
      case 'list': {
        const { data, error } = await SB.from('temple_reports').select('id,created_at,updated_at,temple_name,sido,address,map_url,reporter,role,contact,halls,photos,note,status,admin_note,notified_at').order('id', { ascending: false }).limit(300);
        if (error) throw error; return json({ items: data });
      }
      case 'update': {
        const p: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof b.status === 'string' && STATUS.includes(b.status)) p.status = b.status;
        if (typeof b.admin_note === 'string') p.admin_note = b.admin_note.slice(0, 2000);
        if (b.clear_contact === true) p.contact = null;
        const { error } = await SB.from('temple_reports').update(p).eq('id', Number(b.id)); if (error) throw error;
        return json({ ok: true });
      }
      case 'test': { const id = await chatId(); if (!id) throw new Error('not_linked'); await tg('sendMessage', { chat_id: id, text: '🔔 테스트 알림이에요. 새 사찰 제보가 오면 이렇게 알려 드려요.' }); await notify().catch(() => null); return json({ ok: true }); }
      case 'unlink': await setKv('tg_chat_id', null); return json({ ok: true });
      case 'monk_invite': {
        const region = clean(b.region, 20), temple = clean(b.temple, 30), name = clean(b.name, 12).replace(/\s*스님$/, '');
        if (!region || !temple || !name) throw new Error('need_fields');
        const code = mkCode();
        const { data, error } = await SB.from('temple_monks').insert({ region, temple, name, code_hash: await sha('m:' + normCode(code)), code_expires: new Date(Date.now() + 14 * 86400e3).toISOString() }).select('id').single();
        if (error) throw error; return json({ id: data.id, code });
      }
      case 'monk_list': {
        const { data, error } = await SB.from('temple_monks').select('id,region,temple,name,created_at,code_expires,redeemed_at,revoked_at,last_seen,cur_temple').order('created_at', { ascending: false }).limit(300);
        if (error) throw error; return json({ items: data });
      }
      case 'monk_revoke': { const { error } = await SB.from('temple_monks').update({ revoked_at: new Date().toISOString(), code_hash: null }).eq('id', String(b.id)); if (error) throw error; return json({ ok: true }); }
      case 'logout': await SB.from('admin_sessions').delete().eq('token_hash', await sha('s:' + String(b.token))); return json({ ok: true });
    }
    return json({ error: 'unknown' }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 400); }
});
