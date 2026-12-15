// 새해 소원 순례 관리자: 소원 목록(숨김·신고 포함) · 숨김/다시 보이기 · 날짜별 집계
// 로그인은 temple-admin(텔레그램 코드)과 같은 관리자 세션 토큰을 그대로 씀
import { createClient } from 'npm:@supabase/supabase-js@2';
const SB = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b => b.toString(16).padStart(2, '0')).join('');
async function authed(tok: unknown) {
  if (typeof tok !== 'string' || tok.length < 40) return false;
  const { data } = await SB.from('admin_sessions').select('expires_at').eq('token_hash', await sha('s:' + tok)).maybeSingle();
  return !!data && Date.parse(data.expires_at) > Date.now();
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let b: Record<string, unknown> = {}; try { b = await req.json(); } catch { /* 빈 요청 */ }
  try {
    if (!(await authed(b.token))) return json({ error: 'auth' }, 401);
    switch (b.action) {
      case 'ny_list': {
        let q = SB.from('temple_offerings').select('id,region,temple,body,nick,hidden,reports,created_at').eq('kind', 'newyear');
        if (b.only === 'reported') q = q.gt('reports', 0); else if (b.only === 'hidden') q = q.eq('hidden', true);
        const { data, error } = await q.order('id', { ascending: false }).limit(500); if (error) throw error;
        const { data: st } = await SB.rpc('temple_ny_stats', { p_client: null });
        return json({ items: data, stats: st });
      }
      case 'ny_hide': {
        const { error } = await SB.from('temple_offerings').update({ hidden: b.hidden !== false }).eq('id', Number(b.id)).eq('kind', 'newyear');
        if (error) throw error; return json({ ok: true });
      }
      case 'ny_daily': { const { data, error } = await SB.rpc('temple_ny_daily'); if (error) throw error; return json({ days: data }); }
    }
    return json({ error: 'unknown' }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 400); }
});
