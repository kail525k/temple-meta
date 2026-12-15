// 새해 소원 순례 (2026.12.22 ~ 2027.1.4)
// · 위쪽 띠: 자정 타종까지 남은 시간 + 소원을 빈 사람 수 · 아래 큰 버튼 하나: 법당에 들어가 절하고 소원 빌기
// · 삼배(또는 108배)를 마치면 새해 소원지(40자) → 법당 앞 연등 줄에 걸림(같은 권역에 실시간) → 소원 카드(저장·공유)
// · 소원 보기 창: 이 권역 소원 목록 + 신고(서로 다른 3명이 신고하면 자동 숨김)
// · 날짜별 집계: 유입 경로·소원·108배·타종·머문 시간 (서버 함수 temple_ny_track)
const SB_URL = 'https://tozyoprymcvznkeqmrqp.supabase.co';
const SB_KEY = 'sb_publishable_7FGPTjvPHWj-oF_EiiSjcg_MI63-mqE';
export const NY_LINK = 'https://vibe-chart.app/s/603'; // 공유 링크는 바이브 차트 수월 카드로 (순위 클릭으로 잡히게)
const START = Date.parse('2026-12-22T00:00:00+09:00'), END = Date.parse('2027-01-05T00:00:00+09:00');
export const MIDNIGHT = Date.parse('2027-01-01T00:00:00+09:00');
export const EVE0 = MIDNIGHT - 10 * 60e3, EVE1 = MIDNIGHT + 10 * 60e3; // 12/31 23:50 ~ 1/1 00:10 함께 카운트다운·108타

async function rpc(name, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, { method: 'POST', keepalive: name === 'temple_ny_track', headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { }
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || t || r.status); return j;
}
const LS = { get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const kstDay = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

// 어디서 왔는지: 주소 꼬리표(?from=) 먼저, 없으면 이전 페이지 주소
function source() {
  const q = new URLSearchParams(location.search), f = (q.get('from') || q.get('utm_source') || '').toLowerCase();
  const map = { vibe: 'vibe', 'vibe-chart': 'vibe', vibechart: 'vibe', threads: 'threads', instagram: 'instagram', insta: 'instagram', ig: 'instagram', kakao: 'kakao', hub: 'hub' };
  if (map[f]) return map[f];
  let h = ''; try { h = new URL(document.referrer).hostname; } catch (e) { }
  if (/vibe-chart/.test(h)) return 'vibe'; if (/threads\.(net|com)/.test(h)) return 'threads'; if (/instagram\.com/.test(h)) return 'instagram';
  if (/kakao/.test(h)) return 'kakao'; if (/welev-hub/.test(h)) return 'hub'; if (!h || h === location.hostname) return 'direct'; return 'other';
}

export function createNewYear(A) {
  // A: { me, region, toast, sound, temple(), goBow(), isTouch(), net(), snapshot(), hang(row) }
  const q = new URLSearchParams(location.search);
  const preview = q.get('ny') === '1' || /-git-|localhost|127\.0\.0\.1/.test(location.hostname);
  let skew = 0; const now = () => Date.now() + skew; // 서버 시계와의 차이
  const fake = preview && q.get('nyt') ? Date.parse(q.get('nyt') + '+09:00') - Date.now() : null; if (fake !== null && !isNaN(fake)) skew = fake; // 미리보기 시험용: ?nyt=2026-12-31T23:59:30
  const active = () => preview || (now() >= START && now() < END);
  const src = source();
  const S = { wishers: 0, wishes: 0, bells: 0, bells_today: 0, rang_today: false };
  const firstVisit = !LS.get('suwol.ny.seen'); LS.set('suwol.ny.seen', 1);
  const my = LS.get('suwol.ny.my', []); // 내가 빈 소원 (카드 다시 보기)
  let pendingWish = false, rows = [], tickT = 0;

  const track = (ev, n = 1) => { if (active()) rpc('temple_ny_track', { p_client: A.me.id, p_ev: ev, p_src: src, p_n: n }).catch(() => { }); };
  async function refresh() {
    try { const s = await rpc('temple_ny_stats', { p_client: A.me.id }); if (s) { Object.assign(S, s); if (fake === null || isNaN(fake)) skew = Date.parse(s.now) - Date.now(); } } catch (e) { }
    render();
  }

  // ── 화면 ──
  const bar = document.createElement('div'); bar.id = 'nyBar'; bar.className = 'card';
  bar.innerHTML = `<div class="tx"><div class="l1">🪷 <b>새해 소원 순례</b><i><span>·</span>12/31 자정 함께 타종</i></div><div class="l2"><span id="nyClock"></span><span id="nyCount"></span></div></div><button id="nyListBtn">🏮 소원 보기</button>`;
  const cta = document.createElement('button'); cta.id = 'nyCta'; cta.innerHTML = '🙇 법당에 들어가 절하고 소원 빌기';
  const list = document.createElement('div'); list.id = 'nyList'; list.className = 'card';
  const card = document.createElement('div'); card.id = 'nyCard';
  card.innerHTML = `<div class="box card"><header><b>🪷 올해 나의 소원 카드</b><button id="nyCardX">닫기</button></header><img id="nyCardImg" alt="올해 나의 소원 카드"><div class="btns"><button id="nyShare" class="main">📤 공유하기</button><button id="nySave">💾 저장</button><button id="nyThreads">🧵 스레드</button><button id="nyCopy">🔗 링크 복사</button></div><small>인스타 스토리는 저장한 그림을 올려 주세요 · 링크는 바이브 차트 수월 카드로 열려요</small></div>`;
  const eve = document.createElement('div'); eve.id = 'nyEve'; eve.innerHTML = '<b id="nyEveT"></b><span id="nyEveS"></span>';
  document.body.append(bar, cta, list, card, eve);
  const $ = id => document.getElementById(id);

  function clock() {
    const t = now();
    if (t < MIDNIGHT) { const s = Math.floor((MIDNIGHT - t) / 1000), d = Math.floor(s / 86400); return `🔔 자정 타종까지 ${d ? d + '일 ' : ''}${pad(Math.floor(s % 86400 / 3600))}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}`; }
    if (t < EVE1) return '🔔 지금 제야의 종이 울리고 있어요';
    return '🎉 새해 복 많이 받으세요 · 1/4까지';
  }
  function render() {
    const on = active(); document.body.classList.toggle('ny', on); if (!on) return;
    $('nyClock').textContent = clock();
    // 숫자가 작을 땐 사회적 증거가 오히려 역효과라 30명부터 보여 줌 (부풀리지 않음)
    $('nyCount').textContent = S.wishers >= 30 ? `🏮 지금까지 ${S.wishers.toLocaleString()}명이 소원을 빌었어요` : my.length ? `🏮 내 소원 ${my.length}개가 걸려 있어요` : '🏮 올해 첫 소원을 걸어 보세요';
    const free = !list.classList.contains('show') && !card.classList.contains('show') && !A.busy();
    const mode = !my.length ? 'wish' : !S.rang_today && A.hasBell() ? 'bell' : null; cta.dataset.mode = mode || '';
    cta.innerHTML = mode === 'bell' ? '🔔 범종각에서 오늘의 타종 하기' : '🙇 법당에 들어가 절하고 소원 빌기';
    cta.classList.toggle('show', !!mode && free && !(now() >= EVE0 && now() < EVE1));
  }
  tickT = setInterval(() => { if (active()) $('nyClock').textContent = clock(); }, 1000);
  setInterval(refresh, 60e3);

  cta.onclick = () => { cta.classList.remove('show'); track('cta'); if (cta.dataset.mode === 'bell') A.goBell(); else { pendingWish = true; A.goBow(); } };
  $('nyListBtn').onclick = () => { list.classList.contains('show') ? list.classList.remove('show') : openList(); render(); };

  // ── 소원 목록 + 신고 ──
  const ago = t => { const m = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60e3)); return m < 1 ? '방금' : m < 60 ? m + '분 전' : m < 1440 ? Math.round(m / 60) + '시간 전' : Math.round(m / 1440) + '일 전'; };
  function drawList() {
    const reported = LS.get('suwol.ny.rep', []);
    const items = rows.filter(r => r.kind === 'newyear').slice(0, 60);
    list.innerHTML = `<header><b>🏮 ${esc(A.regionName)} 새해 소원</b><small>${S.wishers >= 30 ? `전국 ${S.wishers.toLocaleString()}명` : '같은 권역 순례자'}의 소원이에요${S.bells ? ` · 🔔 누적 타종 ${S.bells.toLocaleString()}번` : ''}</small><button id="nyListX">닫기</button></header>
      ${my.length ? `<button id="nyMine" class="mine">🪷 내 소원 카드 다시 보기</button>` : ''}
      <ul>${items.length ? items.map(r => `<li><p>${esc(r.body)}</p><span>${esc(r.nick || '순례자')} · ${esc(r.temple || '')} · ${ago(r.created_at)}</span>${reported.includes(r.id) ? '<em>신고함</em>' : `<button data-id="${r.id}" title="부적절한 소원 신고">🚩</button>`}</li>`).join('') : '<li class="empty">아직 이 권역에 걸린 소원이 없어요 · 첫 소원을 걸어 보세요</li>'}</ul>`;
    $('nyListX').onclick = () => { list.classList.remove('show'); render(); };
    if ($('nyMine')) $('nyMine').onclick = () => { list.classList.remove('show'); showCard({ ...my[my.length - 1], shot: A.snapshot() }); };
    list.querySelectorAll('li button').forEach(b => b.onclick = async () => {
      const id = +b.dataset.id; if (!confirmReport()) return;
      try { const r = await rpc('temple_offer_report', { p_id: id, p_client: A.me.id }); const rep = LS.get('suwol.ny.rep', []); rep.push(id); LS.set('suwol.ny.rep', rep.slice(-200)); if (r && r.hidden) rows = rows.filter(x => x.id !== id); A.toast('🚩 신고했어요 · 여러 분이 신고하면 바로 내려가고, 운영자가 확인해요', 3200); drawList(); }
      catch (e) { A.toast('신고하지 못했어요. 잠시 뒤에 다시 해 주세요'); }
    });
  }
  let repArmed = 0; const confirmReport = () => { if (Date.now() - repArmed < 4000) return true; repArmed = Date.now(); A.toast('🚩 한 번 더 누르면 신고돼요'); return false; };
  async function openList() {
    list.classList.add('show'); cta.classList.remove('show'); drawList();
    const N = A.net(); if (N) { try { rows = (await N.load()).filter(r => r.kind === 'newyear'); drawList(); } catch (e) { } }
  }

  // ── 소원 카드 (1080×1350: 피드·카톡·스토리 모두 무난한 4:5) ──
  function wrap(c, text, maxW, maxLines) {
    const out = []; let line = ''; // 띄어쓰기 단위로 줄을 나눔 (한 낱말이 한 줄보다 길 때만 글자 단위로)
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
      const t = line ? line + ' ' + word : word;
      if (c.measureText(t).width <= maxW) { line = t; continue; }
      if (line) out.push(line); line = '';
      for (const ch of [...word]) { const u = line + ch; if (c.measureText(u).width > maxW && line) { out.push(line); line = ch; } else line = u; }
    }
    if (line) out.push(line); if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] = out[maxLines - 1].slice(0, -1) + '…'; } return out;
  }
  async function makeCard(w) {
    const W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
    const F = '"Noto Sans KR","Apple SD Gothic Neo","Pretendard","Malgun Gothic",sans-serif', FS = '"Noto Serif KR","Nanum Myeongjo","AppleMyungjo","Batang",serif';
    c.fillStyle = '#0d1d3a'; c.fillRect(0, 0, W, H);
    const shot = w.shot ? await new Promise(r => { const im = new Image(); im.onload = () => r(im); im.onerror = () => r(null); im.src = w.shot; }) : null;
    const PH = 830;
    if (shot) { const s = Math.max(W / shot.width, PH / shot.height), sw = W / s, sh = PH / s; c.drawImage(shot, (shot.width - sw) / 2, (shot.height - sh) / 2, sw, sh, 0, 0, W, PH); }
    let g = c.createLinearGradient(0, 0, 0, 220); g.addColorStop(0, 'rgba(8,16,36,.72)'); g.addColorStop(1, 'rgba(8,16,36,0)'); c.fillStyle = g; c.fillRect(0, 0, W, 220);
    g = c.createLinearGradient(0, PH - 260, 0, PH); g.addColorStop(0, 'rgba(13,29,58,0)'); g.addColorStop(1, 'rgba(13,29,58,1)'); c.fillStyle = g; c.fillRect(0, PH - 260, W, 260);
    c.fillStyle = '#ffe7a8'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = `800 46px ${F}`; c.fillText('🪷 올해 나의 소원', W / 2, 80);
    c.font = `600 30px ${F}`; c.fillStyle = 'rgba(255,240,210,.9)'; c.fillText(`${w.temple || ''}${w.temple ? ' 법당 앞 연등 줄에 걸었어요' : '새해 소원 순례'}`, W / 2, 132);
    // 소원지 (한지 + 붉은 테두리)
    const x0 = 70, y0 = PH - 150, pw = W - 140, ph = 420;
    c.save(); c.shadowColor = 'rgba(0,0,0,.35)'; c.shadowBlur = 30; c.shadowOffsetY = 10; c.fillStyle = '#fff6e2';
    c.beginPath(); c.roundRect(x0, y0, pw, ph, 26); c.fill(); c.restore();
    c.strokeStyle = '#b8432f'; c.lineWidth = 8; c.beginPath(); c.roundRect(x0 + 18, y0 + 18, pw - 36, ph - 36, 16); c.stroke();
    c.fillStyle = '#d9b04e'; c.beginPath(); c.arc(W / 2, y0 + 44, 11, 0, 7); c.fill();
    c.fillStyle = '#3e2414'; c.font = `700 62px ${FS}`;
    let lines = wrap(c, w.body, pw - 120, 3); if (lines.length === 3) { c.font = `700 54px ${FS}`; lines = wrap(c, w.body, pw - 120, 3); }
    const lh = lines.length === 3 ? 70 : 82, cy = y0 + 190;
    lines.forEach((ln, i) => c.fillText(ln, W / 2, cy + (i - (lines.length - 1) / 2) * lh));
    c.font = `600 30px ${F}`; c.fillStyle = '#8a6a4a'; c.fillText(`— ${w.nick || '순례자'}`, W / 2, y0 + ph - 62);
    // 아래 줄: 인사 + 접속 주소
    c.fillStyle = '#ffe7a8'; c.font = `800 44px ${F}`; c.fillText('수월하세요 🪷', W / 2, H - 128);
    c.fillStyle = 'rgba(255,240,210,.85)'; c.font = `600 28px ${F}`; c.fillText('수월(水月) · 집에서 절하고 새해 소원 빌기', W / 2, H - 74);
    c.fillStyle = 'rgba(255,240,210,.6)'; c.font = `500 24px ${F}`; c.fillText('vibe-chart.app/s/603 · temple-meta.vercel.app', W / 2, H - 34);
    return await new Promise(r => cv.toBlob(b => r(b), 'image/jpeg', .9));
  }
  let curBlob = null, curW = null;
  async function showCard(w) {
    if (!w) return; curW = w; card.classList.add('show'); cta.classList.remove('show'); $('nyCardImg').removeAttribute('src');
    try { curBlob = await makeCard(w); $('nyCardImg').src = URL.createObjectURL(curBlob); } catch (e) { A.toast('카드를 만들지 못했어요'); }
  }
  const shareText = () => `🪷 올해 나의 소원: "${curW ? curW.body : ''}"\n집에서 절하고 새해 소원 빌기 · 수월하세요\n${NY_LINK}`;
  const fname = () => `수월-새해소원-${kstDay()}.jpg`;
  $('nyCardX').onclick = () => { card.classList.remove('show'); render(); };
  $('nySave').onclick = () => { if (!curBlob) return; const a = document.createElement('a'); a.href = URL.createObjectURL(curBlob); a.download = fname(); a.click(); track('share'); A.toast('💾 소원 카드를 저장했어요 · 인스타 스토리에 올려 보세요', 3000); };
  $('nyShare').onclick = async () => {
    if (!curBlob) return; const file = new File([curBlob], fname(), { type: 'image/jpeg' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], text: shareText() });
      else if (navigator.share) await navigator.share({ title: '수월 · 새해 소원', text: shareText(), url: NY_LINK });
      else { await navigator.clipboard.writeText(shareText()); A.toast('🔗 공유 문구를 복사했어요'); }
      track('share');
    } catch (e) { if (e && e.name !== 'AbortError') $('nyCopy').onclick(); }
  };
  $('nyThreads').onclick = () => { window.open('https://www.threads.net/intent/post?text=' + encodeURIComponent(shareText()), '_blank', 'noopener'); track('share'); };
  $('nyCopy').onclick = async () => { try { await navigator.clipboard.writeText(shareText()); A.toast('🔗 링크와 소원 문구를 복사했어요 · 카톡에 붙여 넣어 보세요', 3000); track('share'); } catch (e) { A.toast(NY_LINK, 5000); } };

  // 머문 시간: 화면을 떠날 때 쌓인 초만 보냄
  let seenAt = Date.now();
  const flushStay = () => { const s = Math.round((Date.now() - seenAt) / 1000); seenAt = Date.now(); if (s >= 5) track('stay', s); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushStay(); else seenAt = Date.now(); });
  addEventListener('pagehide', flushStay);

  // ── 제야의 타종: 12/31 23:50 다 같이 카운트다운 → 자정부터 1.7초마다 한 번씩 108번 (모두 서버 시계 기준이라 같은 순간에 울림) ──
  const GAP = 1.7; let lastStrike = -1;
  setInterval(() => {
    if (!active()) return; const t = now(), on = t >= EVE0 && t < EVE1; document.body.classList.toggle('nyEve', on); if (!on) return;
    const T = $('nyEveT'), Sx = $('nyEveS');
    if (t < MIDNIGHT) {
      const sec = Math.ceil((MIDNIGHT - t) / 1000);
      if (sec <= 10) { T.textContent = sec; T.className = 'big'; Sx.textContent = '다 함께 · 새해까지'; }
      else { T.textContent = `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`; T.className = ''; Sx.textContent = `🔔 제야의 종 · 자정에 108번 울려요 · 지금 이 권역 ${A.people()}명 함께`; }
      cta.classList.remove('show'); return;
    }
    const k = Math.floor((t - MIDNIGHT) / 1000 / GAP);
    if (k < 108) {
      if (k !== lastStrike) { lastStrike = k; A.bellFx(k % 12 === 0 ? 1 : .75); }
      T.textContent = `${k + 1} / 108`; T.className = 'mid'; Sx.textContent = k < 3 ? '🎉 2027년 새해가 밝았어요 · 제야의 종이 울려요' : '🔔 제야의 종 · 번뇌를 하나씩 내려놓아요';
    } else { T.textContent = '🎉 새해 복 많이 받으세요'; T.className = 'mid'; Sx.textContent = '올해도 수월하세요 🪷 · 1/4까지 새해 소원 순례'; }
  }, 200);

  if (preview) window.__nyNow = now; // 미리보기 시험용 (영상 촬영·자정 연출 확인)
  render(); refresh();
  return {
    // 범종을 쳤을 때: 하루 한 번은 누적 타종으로, 나머지는 연습
    async onBell() {
      if (!active()) return null;
      try { const r = await rpc('temple_bell_strike', { p_client: A.me.id, p_region: A.region }); if (r) { S.bells = r.total; S.bells_today = r.today; if (r.counted) { S.rang_today = true; track('bell'); } render(); } return r; } catch (e) { return null; }
    },
    get active() { return active(); }, now, src, S, refresh, track, render,
    // 첫 10초: 바이브 차트에서 왔거나 행사 중 처음 온 사람은 법당 앞에서 시작
    get startAtHall() { return active() && (src === 'vibe' || firstVisit || q.get('ny') === '1'); },
    // 삼배·108배를 마쳤을 때: 소원지를 열지 (행사 중 하루 5개까지)
    shouldAskWish(total) { if (!active()) return false; if (total === 108) track('b108'); const today = my.filter(w => kstDay(w.at) === kstDay()).length; const ask = pendingWish || today === 0 || total === 108; pendingWish = false; return ask && today < 5; },
    onWished(w) { my.push({ body: w.body, temple: w.temple, nick: w.nick, at: Date.now() }); LS.set('suwol.ny.my', my.slice(-20)); track('wish'); render(); refresh(); showCard({ ...w, shot: A.snapshot() }); },
    onRow(r) { if (r && r.kind === 'newyear') { rows.unshift(r); if (list.classList.contains('show')) drawList(); } },
    get busy() { return card.classList.contains('show') || list.classList.contains('show'); },
  };
}
