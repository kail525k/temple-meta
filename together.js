// 함께 순례하기 (위레브): 같은 권역에 접속한 사람끼리 서로 보이고, 기와·연등을 모두가 함께 봄
// - 실시간: Supabase Realtime 채널 하나(권역별) — 접속자 목록(presence) + 위치·자세(broadcast)
// - 기와·연등: temple_offerings 표에 저장(쓰기는 검사 함수 temple_offer로만). 새로 올라온 것은 올린 사람이
//   방송(broadcast 'o')으로 알리고, 받는 쪽은 들어올 때 load()로 한 번에 받음
//   (예전엔 표의 새 줄을 구독(postgres_changes)해 받았지만, 그 구독은 서버가 표의 변경 기록(WAL)을
//    계속 읽고 풀어야 해서 저장소 읽기·쓰기가 크게 늘었음)
// 이름·연락처 같은 개인정보는 받지 않고, 기기마다 무작위 번호와 지어 준 법명(닉네임)만 씀

const SB_URL = 'https://tozyoprymcvznkeqmrqp.supabase.co';
const SB_KEY = 'sb_publishable_7FGPTjvPHWj-oF_EiiSjcg_MI63-mqE'; // 공개용 키 (읽기 + 검사 함수 호출만 가능)

const A = ['고요한', '맑은', '따뜻한', '푸른', '은은한', '느긋한', '다정한', '환한', '작은', '깊은', '포근한', '반짝이는'];
const N = ['연잎', '풍경', '솔바람', '목탁', '연등', '동백', '산새', '이슬', '달빛', '구름', '염주', '범종', '물소리', '다람쥐', '단풍', '차향'];
export function myIdentity() {
  let id = '', nick = '';
  if (/[?&]guest/.test(location.search)) return { id: crypto.randomUUID(), nick: `${A[Math.random() * A.length | 0]} ${N[Math.random() * N.length | 0]}` }; // 점검용: 한 브라우저에서 두 사람처럼
  try { id = localStorage.getItem('templeMeta.cid') || ''; nick = localStorage.getItem('templeMeta.nick') || ''; } catch (e) { }
  if (!/^[0-9a-f-]{36}$/.test(id)) { id = crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)); try { localStorage.setItem('templeMeta.cid', id); } catch (e) { } }
  if (!nick) { nick = `${A[Math.random() * A.length | 0]} ${N[Math.random() * N.length | 0]}`; try { localStorage.setItem('templeMeta.nick', nick); } catch (e) { } }
  return { id, nick };
}
export function saveNick(nick) { try { localStorage.setItem('templeMeta.nick', nick); } catch (e) { } }

const ERR = {
  personal_info: '전화번호처럼 보이는 숫자는 적을 수 없어요',
  link: '링크나 연락처는 적을 수 없어요',
  bad_word: '고운 말로 적어 주세요',
  too_many: '잠시 뒤에 다시 올려 주세요 (10분에 6개까지)',
  busy: '지금 올리는 분이 많아요. 잠시 뒤에 다시 해 주세요',
  empty: '내용을 적어 주세요',
};
export const offerError = e => { const m = String(e && (e.message || e)); for (const k in ERR) if (m.includes(k)) return ERR[k]; return null; };

export async function connectTogether({ region, me, onPeers, onState, onOffer, onStatus, extra, onEvent }) {
  const meta = async () => ({ nick: me.nick, at: Date.now(), ...(extra ? await extra().catch(() => ({})) : {}) }); // extra: 인증된 스님 표식(서명) 등
  // 외부 라이브러리는 필요할 때 불러옴 (못 불러와도 앱은 혼자 순례로 계속 동작)
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false }, realtime: { params: { eventsPerSecond: 20 } } });
  const ch = sb.channel('temple-meta:' + region, { config: { presence: { key: me.id }, broadcast: { self: false } } });
  let joined = false;
  const mineOffers = new Set(); // 내가 올린 기와·연등 번호: 방송이 나에게 돌아와도 한 번만 그리도록
  ch.on('presence', { event: 'sync' }, () => onPeers(ch.presenceState()))
    .on('broadcast', { event: 's' }, ({ payload }) => payload && payload.id !== me.id && onState(payload))
    .on('broadcast', { event: 'e' }, ({ payload }) => payload && payload.id !== me.id && onEvent && onEvent(payload)) // 한 번 일어난 일 (예: 범종 울림)
    .on('broadcast', { event: 'o' }, ({ payload }) => payload && payload.id && !mineOffers.has(payload.id) && onOffer && onOffer(payload)) // 다른 분이 올린 기와·연등
    .subscribe(async status => {
      joined = status === 'SUBSCRIBED'; onStatus && onStatus(status);
      if (joined) await ch.track(await meta());
    });
  return {
    get joined() { return joined; },
    send(state) { if (joined) ch.send({ type: 'broadcast', event: 's', payload: state }); },
    emit(k, data = {}) { if (joined) ch.send({ type: 'broadcast', event: 'e', payload: { ...data, id: me.id, n: me.nick, k } }); },
    async retrack() { if (joined) ch.track(await meta()); },
    async load() {
      const { data, error } = await sb.from('temple_offerings').select('id,region,kind,temple,color,body,nick,created_at').eq('region', region).order('created_at', { ascending: false }).limit(300);
      if (error) throw error; return data || [];
    },
    async count(kind) { // 지금까지 이 지역에 올라온 수 (기와는 지워지지 않고 계속 쌓임)
      const { count, error } = await sb.from('temple_offerings').select('id', { count: 'exact', head: true }).eq('region', region).eq('kind', kind);
      if (error) throw error; return count || 0;
    },
    async offer({ kind, temple = null, color = null, body }) {
      const { data, error } = await sb.rpc('temple_offer', { p_region: region, p_kind: kind, p_temple: temple, p_color: color, p_body: body, p_nick: me.nick, p_client: me.id });
      if (error) throw error;
      // 올린 것은 같은 권역의 다른 분께 방송으로 바로 알림 (self:false라 내 방송은 나에게 돌아오지 않음).
      // 보내는 모양은 예전 표 구독이 주던 행과 같게 맞춰, 받는 쪽(app.js onOffer)이 그대로 그릴 수 있게 함
      const row = Array.isArray(data) ? data[0] : (data && typeof data === 'object' ? data : null);
      if (row && row.id && joined) {
        const msg = {
          id: row.id, region: row.region || region, kind: row.kind || kind,
          temple: row.temple != null ? row.temple : temple, color: row.color != null ? row.color : color,
          body: row.body || body, nick: row.nick || me.nick,
          created_at: row.created_at && !Number.isNaN(Date.parse(row.created_at)) ? row.created_at : new Date().toISOString(),
        };
        mineOffers.add(msg.id);
        if (mineOffers.size > 200) mineOffers.delete(mineOffers.values().next().value);
        try { ch.send({ type: 'broadcast', event: 'o', payload: msg }); } catch (e) { }
      }
      return data;
    },
  };
}
