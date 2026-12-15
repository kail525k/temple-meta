// Meshy로 만든 아기 스님 GLB(믹사모 뼈대 + 걷기·달리기)를 불러와 앱의 아바타로 쓰기
// - 걷기/달리기: 이동 속도에 맞춰 섞어 재생 (제자리 걸음이 되도록 골반의 앞뒤 이동은 제거)
// - 합장·절·삼배: 로드할 때 팔(IK)·허리·무릎 자세를 미리 계산해 두고, 매 프레임 가중치만큼 섞음
// - 눈 깜빡임·감은 눈: 텍스처에서 눈동자 위치를 찾아 그 위에 '감은 눈' 그림을 덧씌움
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// 눈 감은 얼굴: Meshy 'AI 텍스처 편집'으로 같은 모델 텍스처에 눈을 감겨 만든 그림(UV 동일) — 눈 감을 때 텍스처만 바꿔 끼움
// 함께 쓰는 동작(예: 빗자루질): 같은 믹사모 뼈대라 한 번 불러와 모든 아기 스님(나·다른 분·동자승)에 끼움
const SHARED = new Map();
export function shareClip(name, clip) { if (clip) SHARED.set(name, clip); }
export async function loadClip(url) { const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder); const g = await l.loadAsync(url); return g.animations[0] || null; }
const closedCache = new Map();
function loadClosedTex(url, like) {
  if (!closedCache.has(url)) closedCache.set(url, new THREE.TextureLoader().loadAsync(url).then(t => { t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; return t; }).catch(() => null));
  return closedCache.get(url).then(t => { if (t && like) { t.wrapS = like.wrapS; t.wrapT = like.wrapT; t.anisotropy = like.anisotropy; t.needsUpdate = true; } return t; });
}
export async function loadMonkGLB(url, { height = 1.11, onProgress, closedUrl = null } = {}) {
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(url, e => onProgress && e.total && onProgress(e.loaded / e.total));
  const scene = gltf.scene, root = new THREE.Group(), turn = new THREE.Group();
  turn.add(scene); root.add(turn);

  // 메시·뼈 찾기
  const meshes = [], bones = [];
  scene.traverse(o => {
    if (o.isMesh) {
      o.castShadow = true; o.receiveShadow = false; o.frustumCulled = false; meshes.push(o);
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach(m => { if (m.isMeshStandardMaterial) { m.metalness = 0; m.roughness = Math.max(m.roughness ?? .6, .62); m.envMapIntensity = .6; if (m.map) { m.emissive = new THREE.Color(1, 1, 1); m.emissiveMap = m.map; m.emissiveIntensity = .16; } } }); // 시트처럼 밝고 부드럽게
    }
    if (o.isBone) bones.push(o);
  });
  const bone = name => { const n = norm(name); return bones.find(b => norm(b.name).endsWith(n)) || null; };
  const B = {};
  for (const k of ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot']) B[k] = bone(k);
  const info = { bones: bones.map(b => b.name), clips: gltf.animations.map(a => `${a.name} ${a.duration.toFixed(2)}s`), found: Object.fromEntries(Object.entries(B).map(([k, v]) => [k, !!v])) };

  // 크기 맞추기 (키 height m) + 발이 바닥에 닿게
  scene.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(scene, true);
  const s = height / Math.max(1e-6, box.max.y - box.min.y);
  scene.scale.multiplyScalar(s); scene.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(scene, true);
  scene.position.y -= box.min.y; scene.position.x -= (box.min.x + box.max.x) / 2; scene.updateMatrixWorld(true);

  const W = new THREE.Vector3(), wp = o => o.getWorldPosition(new THREE.Vector3()), wq = o => o.getWorldQuaternion(new THREE.Quaternion());

  // 얼굴 방향 확인: 텍스처에서 찾은 눈이 머리 중심보다 앞(+Z)에 있어야 함
  const eyes = findEyes(meshes, B.Head);
  info.eyes = eyes ? eyes.map(e => e.c.toArray().map(v => +v.toFixed(3))) : null;
  if (eyes && B.Head) { const hz = wp(B.Head).z, ez = (eyes[0].c.z + eyes[1].c.z) / 2; if (ez < hz) { turn.rotation.y = Math.PI; } }
  root.updateMatrixWorld(true);

  // 쉬는 자세(A포즈) 저장
  const rest = new Map(); bones.forEach(b => rest.set(b, { q: b.quaternion.clone(), p: b.position.clone() }));
  const restQ = b => rest.get(b).q;

  // 모델 공간(root 기준) 축을 뼈의 로컬 축으로 바꿔 회전시키는 도우미 (쉬는 자세 기준으로 한 번 계산)
  const rootQinv = wq(root).invert();
  const localAxis = (b, axis) => axis.clone().applyQuaternion(rootQinv.clone().multiply(wq(b)).invert());
  const axisRot = (b, axis, ang) => new THREE.Quaternion().setFromAxisAngle(localAxis(b, axis), ang);

  // ── 합장 자세: 두 손이 가슴 앞에서 만나도록 팔 IK ──
  const hapQ = new Map(), lapQ = new Map();
  const solveArm = (side, out = hapQ, mode = 'hap') => {
    const sh = B[side + 'Arm'], el = B[side + 'ForeArm'], hd = B[side + 'Hand']; if (!sh || !el || !hd) return;
    const S = wp(sh), E = wp(el), H = wp(hd), a = S.distanceTo(E), b = E.distanceTo(H);
    const sgn = Math.sign(S.x - (B.Hips ? wp(B.Hips).x : 0)) || (side === 'Left' ? 1 : -1);
    const chestY = B.Spine2 ? wp(B.Spine2).y : S.y - a * .4;
    const T = mode === 'lap' ? new THREE.Vector3(sgn * (a + b) * .1, S.y - (a + b) * .78, S.z + (a + b) * .42) : new THREE.Vector3(sgn * (a + b) * .06, (S.y + chestY) / 2 - (a + b) * .05, S.z + (a + b) * .62);
    let d = S.distanceTo(T); const maxd = (a + b) * .985; if (d > maxd) { T.sub(S).setLength(maxd).add(S); d = maxd; }
    const ca = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1), ang = Math.acos(ca);
    const dir = T.clone().sub(S).normalize(), pole = (mode === 'lap' ? new THREE.Vector3(sgn, -.35, -.25) : new THREE.Vector3(sgn * .6, -1, -.35)).normalize();
    const bend = pole.sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
    const E2 = S.clone().add(dir.clone().multiplyScalar(Math.cos(ang) * a)).add(bend.multiplyScalar(Math.sin(ang) * a));
    // 위팔
    const shW = wq(sh), shW2 = new THREE.Quaternion().setFromUnitVectors(E.clone().sub(S).normalize(), E2.clone().sub(S).normalize()).multiply(shW);
    const shParent = wq(sh.parent), shL = shParent.clone().invert().multiply(shW2);
    // 아래팔
    const elW = wq(el), elRestDir = H.clone().sub(E).normalize(), elRestRel = shW.clone().invert().multiply(elW); // 위팔 기준 상대 회전
    const elW1 = shW2.clone().multiply(elRestRel); // 위팔만 돌렸을 때 아래팔
    const curDir = elRestDir.clone().applyQuaternion(shW.clone().invert()).applyQuaternion(shW2);
    const elW2 = new THREE.Quaternion().setFromUnitVectors(curDir, T.clone().sub(E2).normalize()).multiply(elW1);
    const elL = shW2.clone().invert().multiply(elW2);
    // 손: 손끝이 위를 향하게
    const hdW = wq(hd), hdRel = elW.clone().invert().multiply(hdW), hdW1 = elW2.clone().multiply(hdRel);
    const handDir = T.clone().sub(E2).normalize();
    const hdW2 = new THREE.Quaternion().setFromUnitVectors(handDir, (mode === 'lap' ? new THREE.Vector3(-sgn, -.1, .35) : new THREE.Vector3(-sgn * .15, 1, .25)).normalize()).multiply(hdW1);
    const hdL = elW2.clone().invert().multiply(hdW2);
    out.set(sh, shL); out.set(el, elL); out.set(hd, hdL);
  };
  solveArm('Left'); solveArm('Right'); solveArm('Left', lapQ, 'lap'); solveArm('Right', lapQ, 'lap');

  // ── 무릎 꿇기: 정강이를 뒤로 접고 골반을 무릎 높이만큼 내림 ──
  const kneelQ = new Map();
  for (const sd of ['Left', 'Right']) if (B[sd + 'Leg']) kneelQ.set(B[sd + 'Leg'], restQ(B[sd + 'Leg']).clone().multiply(axisRot(B[sd + 'Leg'], X, 1.45)));
  for (const sd of ['Left', 'Right']) if (B[sd + 'Foot']) kneelQ.set(B[sd + 'Foot'], restQ(B[sd + 'Foot']).clone().multiply(axisRot(B[sd + 'Foot'], X, .7)));
  const kneeH = B.LeftLeg ? wp(B.LeftLeg).y : height * .15;
  const hipsDrop = Math.max(0, kneeH - height * .025);
  // 월드에서 '아래로 hipsDrop' 만큼을 골반 부모의 로컬 좌표로 바꿔 둠 (뼈대가 눕혀져 있어도 맞게)
  let dropVec = new THREE.Vector3();
  if (B.Hips) { const hw = wp(B.Hips), par = B.Hips.parent; dropVec = par.worldToLocal(hw.clone().add(new THREE.Vector3(0, -hipsDrop, 0))).sub(par.worldToLocal(hw.clone())); }

  // ── 가부좌(앉기): 허벅지 앞으로 + 바깥으로, 무릎 접기, 골반을 거의 바닥까지 ──
  const sitQ = new Map(), Z = new THREE.Vector3(0, 0, 1);
  for (const sd of ['Left', 'Right']) {
    const up = B[sd + 'UpLeg'], lg = B[sd + 'Leg'], ft = B[sd + 'Foot'], sg = B[sd + 'UpLeg'] && wp(B[sd + 'UpLeg']).x > (B.Hips ? wp(B.Hips).x : 0) ? 1 : -1;
    if (up) sitQ.set(up, restQ(up).clone().multiply(axisRot(up, X, -1.42)).multiply(axisRot(up, Z, sg * .62)));
    if (lg) sitQ.set(lg, restQ(lg).clone().multiply(axisRot(lg, X, 2.25)).multiply(axisRot(lg, Y, -sg * .5)));
    if (ft) sitQ.set(ft, restQ(ft).clone().multiply(axisRot(ft, X, .35)));
  }
  let sitVec = new THREE.Vector3();
  if (B.Hips) { const hw = wp(B.Hips), par = B.Hips.parent, drop = Math.max(0, hw.y - height * .075); sitVec = par.worldToLocal(hw.clone().add(new THREE.Vector3(0, -drop, 0))).sub(par.worldToLocal(hw.clone())); }

  // ── 큰절(오체투지): 무릎 꿇고 발뒤꿈치에 앉기 → 윗몸을 숙여 이마를 바닥에 → 두 손을 머리 옆 바닥에 짚고 손바닥을 뒤집어 들어 올림(접족례) ──
  //    로드할 때 자세를 한 번 맞춰 보며 골반 높이·숙일 각도·손 짚을 자리를 재 둠 (아기 스님 체형에 맞게)
  const heelQ = new Map();
  for (const sd of ['Left', 'Right']) {
    const up = B[sd + 'UpLeg'], lg = B[sd + 'Leg'], ft = B[sd + 'Foot'];
    if (up) heelQ.set(up, restQ(up).clone().multiply(axisRot(up, X, -1.5)));
    if (lg) heelQ.set(lg, restQ(lg).clone().multiply(axisRot(lg, X, 2.72)));
    if (ft) heelQ.set(ft, restQ(ft).clone().multiply(axisRot(ft, X, 1.05)));
  }
  const hipsAx = B.Hips ? localAxis(B.Hips, X) : null, neckAx = B.Neck ? localAxis(B.Neck, X) : null;
  const spineAx = [['Spine', .4], ['Spine1', .32], ['Spine2', .28]].filter(([k]) => B[k]).map(([k, w]) => ({ b: B[k], w, ax: localAxis(B[k], X) }));
  // 머리·몸통에서 바닥에 닿을 만한 점들 (스키닝 반영 위치로 잼)
  const probe = (pred, max = 500) => { const out = []; for (const m of meshes) { if (!m.isSkinnedMesh) continue; const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, n = m.geometry.attributes.position.count; const ids = new Set(pred.map(b => m.skeleton.bones.indexOf(b)).filter(i => i >= 0)); if (!ids.size) continue; const step = Math.max(1, Math.floor(n / (max * 6))); for (let i = 0; i < n && out.length < max; i += step) { let w = 0; for (let k = 0; k < 4; k++) if (ids.has(si.getComponent(i, k))) w += sw.getComponent(i, k); if (w > .6) out.push([m, i]); } } return out; };
  const headPts = probe([B.Head, ...bones.filter(b => /headtop|headfront/i.test(b.name))].filter(Boolean));
  const _v = new THREE.Vector3();
  const minY = pts => { let y = 1e9; for (const [m, i] of pts) { m.getVertexPosition(i, _v); m.localToWorld(_v); if (_v.y < y) y = _v.y; } return y; };
  const frontZ = pts => { let z = -1e9; for (const [m, i] of pts) { m.getVertexPosition(i, _v); m.localToWorld(_v); if (_v.z > z) z = _v.z; } return z; };
  const PROST = { heelVec: new THREE.Vector3(), Fh: .9, Fs: .9, Fn: .35, hand: { L: new THREE.Vector3(), R: new THREE.Vector3() }, back: 0, ok: false };
  const poseAt = (heel, fold) => { // 쉬는 자세에서 큰절 자세를 만들어 봄 (재기용)
    bones.forEach(b => { const r = rest.get(b); b.quaternion.copy(r.q); b.position.copy(r.p); });
    for (const [b, q] of kneelQ) b.quaternion.copy(q);
    for (const [b, q] of heelQ) b.quaternion.slerp(q, heel);
    if (B.Hips) B.Hips.position.add(PROST.heelVec.clone().multiplyScalar(heel));
    applyFold(fold); scene.updateMatrixWorld(true);
  };
  function applyFold(f) {
    if (!f || !B.Hips || !hipsAx) return;
    const r = new THREE.Quaternion().setFromAxisAngle(hipsAx, PROST.Fh * f), ri = r.clone().invert();
    B.Hips.quaternion.multiply(r); for (const sd of ['Left', 'Right']) if (B[sd + 'UpLeg']) B[sd + 'UpLeg'].quaternion.premultiply(ri);
    for (const { b, w, ax } of spineAx) b.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(ax, PROST.Fs * w * f));
    if (neckAx) B.Neck.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(neckAx, PROST.Fn * f));
  }
  if (B.Hips && B.LeftLeg && headPts.length) {
    try {
      scene.updateMatrixWorld(true); const restFront = frontZ(headPts);
      // 1) 발뒤꿈치에 앉았을 때 무릎(정강이)이 바닥에 닿도록 골반 높이
      poseAt(1, 0);
      const knee = Math.min(wp(B.LeftLeg).y, B.RightLeg ? wp(B.RightLeg).y : 1e9), want = height * .045;
      const hw = wp(B.Hips), par = B.Hips.parent;
      PROST.heelVec = par.worldToLocal(hw.clone().add(new THREE.Vector3(0, want - knee, 0))).sub(par.worldToLocal(hw.clone())).add(dropVec.clone().multiplyScalar(0));
      PROST.heelVec.add(new THREE.Vector3()); // (골반 기준 위치는 쉬는 자세 + heelVec)
      // 2) 이마가 바닥에 살짝 닿을 만큼 숙이는 각도 (골반·허리·목 비율은 그대로, 크기만 찾음)
      const base0 = { Fh: PROST.Fh, Fs: PROST.Fs, Fn: PROST.Fn }; let lo = 0, hi = 1.9;
      for (let it = 0; it < 22; it++) { const m = (lo + hi) / 2; PROST.Fh = base0.Fh * m; PROST.Fs = base0.Fs * m; PROST.Fn = base0.Fn * m; poseAt(1, 1); if (minY(headPts) > height * .012) lo = m; else hi = m; }
      const k = (lo + hi) / 2; PROST.Fh = base0.Fh * k; PROST.Fs = base0.Fs * k; PROST.Fn = base0.Fn * k;
      // 3) 손 짚을 자리: 이마 양옆, 어깨 너비만큼 · 바닥 높이
      poseAt(1, 1);
      const hz = frontZ(headPts), sL = B.LeftArm ? wp(B.LeftArm) : new THREE.Vector3(.1, 0, 0), sR = B.RightArm ? wp(B.RightArm) : new THREE.Vector3(-.1, 0, 0);
      const toRoot = v => root.worldToLocal(v.clone());
      // 아기 스님은 팔이 짧아 머리 옆, 어깨와 이마 사이 바닥을 짚게 함
      PROST.hand.L = toRoot(new THREE.Vector3(sL.x * 1.9, height * .025, sL.z + (hz - sL.z) * .5));
      PROST.hand.R = toRoot(new THREE.Vector3(sR.x * 1.9, height * .025, sR.z + (hz - sR.z) * .5));
      PROST.back = Math.max(0, (hz - restFront) * .5); // 엎드리면 몸이 앞으로 나가므로, 그만큼 뒤로 물러 앉아 방석 위에서 절하게
      PROST.ok = true; info.prost = { k: +k.toFixed(3), heel: PROST.heelVec.toArray().map(v => +v.toFixed(3)), hand: PROST.hand.L.toArray().map(v => +v.toFixed(3)) };
    } catch (e) { info.prostErr = e.message; }
    bones.forEach(b => { const r = rest.get(b); b.quaternion.copy(r.q); b.position.copy(r.p); }); scene.updateMatrixWorld(true);
  }

  // 허리 숙이기 축 (뼈마다 로컬 축)
  const spineBones = [['Spine', .5], ['Spine1', .3], ['Spine2', .2]].filter(([k]) => B[k]).map(([k, w]) => ({ b: B[k], w, ax: localAxis(B[k], X) }));
  const headAx = B.Head ? { x: localAxis(B.Head, X), z: localAxis(B.Head, new THREE.Vector3(0, 0, 1)) } : null;

  // ── 애니메이션 ──
  const mixer = new THREE.AnimationMixer(scene);
  const clip = re => gltf.animations.find(a => re.test(a.name));
  const walkClip = clip(/walk/i) || gltf.animations[0], runClip = clip(/run/i) || null;
  const hipsName = B.Hips ? B.Hips.name : null;
  const stripRoot = c => {
    if (!c || !hipsName) return c;
    c = c.clone();
    for (const t of c.tracks) if (t.name.endsWith('.position') && t.name.startsWith(THREE.PropertyBinding.sanitizeNodeName(hipsName))) {
      const r = rest.get(B.Hips).p, v = t.values; for (let i = 0; i < v.length; i += 3) { v[i] = r.x; v[i + 2] = r.z; }
    }
    return c;
  };
  const walk = walkClip ? mixer.clipAction(stripRoot(walkClip)) : null, run = runClip && runClip !== walkClip ? mixer.clipAction(stripRoot(runClip)) : null;
  const hipsAnimated = !!hipsName && [walkClip, runClip].some(c => c && c.tracks.some(t => t.name.startsWith(THREE.PropertyBinding.sanitizeNodeName(hipsName) + '.position')));
  [walk, run].forEach(a => { if (a) { a.play(); a.setEffectiveWeight(0); } });
  let runMix = 0;
  const extra = new Map(); // 함께 쓰는 동작 (shareClip)

  // ── 감은 눈 덧씌우기 ──
  const lids = [];
  if (eyes && B.Head) {
    const tex = lidTexture(eyes[0].skin);
    for (const e of eyes) {
      const w = e.w * 1.35, h = e.h * 1.3;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false, roughness: .6, polygonOffset: true, polygonOffsetFactor: -4 }));
      const p = e.c.clone().addScaledVector(e.n, .004 * height);
      m.position.copy(p); m.lookAt(p.clone().add(e.n)); m.renderOrder = 3; m.visible = false;
      B.Head.attach(m); lids.push(m);
    }
  }

  // 감은 눈 텍스처 준비
  const skinMats = []; meshes.forEach(o => (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) { m.userData.openMap = m.map; skinMats.push(m); } }));
  let closedTex = null, lastShut = false;
  if (closedUrl && skinMats.length) loadClosedTex(closedUrl, skinMats[0].map).then(t => { if (t) { closedTex = t; lids.forEach(m => { m.visible = false; }); } });

  const touched = [...new Set([...hapQ.keys(), ...lapQ.keys(), ...sitQ.keys(), ...kneelQ.keys(), ...heelQ.keys(), ...spineBones.map(o => o.b), B.Head, B.Neck, B.Hips, B.LeftUpLeg, B.RightUpLeg, B.LeftArm, B.LeftForeArm, B.LeftHand, B.RightArm, B.RightForeArm, B.RightHand].filter(Boolean))];
  const base = new Map(touched.map(b => [b, { q: b.quaternion.clone(), p: b.position.clone() }])); let haveBase = false;
  // ── 손으로 잡기(매 프레임 IK): 두 손을 월드 좌표의 목표(예: 당목 줄)에 맞춤 — 팔꿈치는 아래·바깥으로 ──
  const _S = new THREE.Vector3(), _E = new THREE.Vector3(), _H = new THREE.Vector3(), _T = new THREE.Vector3(), _E2 = new THREE.Vector3(), _d = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Vector3();
  const _q = new THREE.Quaternion(), _bw = new THREE.Quaternion(), _pw = new THREE.Quaternion(), _loc = new THREE.Quaternion();
  function aimBone(bn, from, to, w) { // 뼈를 돌려 from 방향이 to 방향을 보게 (월드 기준) → 로컬로 바꿔 w만큼
    bn.getWorldQuaternion(_bw); _q.setFromUnitVectors(from, to); _bw.premultiply(_q);
    bn.parent.getWorldQuaternion(_pw); _loc.copy(_pw.invert()).multiply(_bw); bn.quaternion.slerp(_loc, w); bn.updateMatrixWorld(true);
  }
  function reach(side, target, w) {
    const sh = B[side + 'Arm'], el = B[side + 'ForeArm'], hd = B[side + 'Hand']; if (!sh || !el || !hd || !target) return;
    sh.getWorldPosition(_S); el.getWorldPosition(_E); hd.getWorldPosition(_H);
    const a = _S.distanceTo(_E), b = _E.distanceTo(_H); if (a < 1e-5 || b < 1e-5) return;
    _T.copy(target); let d = _S.distanceTo(_T); const maxd = (a + b) * .995, mind = Math.abs(a - b) + 1e-4;
    if (d > maxd) { _T.sub(_S).setLength(maxd).add(_S); d = maxd; } else if (d < mind) { _T.sub(_S).setLength(mind).add(_S); d = mind; }
    const ang = Math.acos(THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
    _d.subVectors(_T, _S).normalize();
    root.getWorldPosition(_c); _p.subVectors(_S, _c); _p.y = 0; if (_p.lengthSq() < 1e-8) _p.set(side === 'Left' ? 1 : -1, 0, 0); _p.normalize().multiplyScalar(.75); _p.y = -1; // 팔꿈치: 몸 바깥·아래
    _p.addScaledVector(_d, -_p.dot(_d)).normalize();
    _E2.copy(_S).addScaledVector(_d, Math.cos(ang) * a).addScaledVector(_p, Math.sin(ang) * a);
    aimBone(sh, _E.sub(_S).normalize(), _E2.sub(_S).normalize(), w);
    el.getWorldPosition(_E); hd.getWorldPosition(_H);
    aimBone(el, _H.sub(_E).normalize(), _d.subVectors(_T, _E).normalize(), w);
  }
  function update(dt, st) {
    // 걷기·달리기 섞기
    const wantRun = st.speed > 5 && run ? 1 : 0; runMix += (wantRun - runMix) * Math.min(1, dt * 6);
    for (const [n, c] of SHARED) if (!extra.has(n)) { const a = mixer.clipAction(stripRoot(c)); a.play(); a.setEffectiveWeight(0); extra.set(n, a); }
    const sw = extra.has('sweep') ? (st.sweep || 0) : 0; if (extra.has('sweep')) extra.get('sweep').setEffectiveWeight(sw); // 빗자루질: 걸으면 다리만 조금 섞음
    const legMix = 1 - .65 * sw;
    if (walk) { walk.setEffectiveWeight(st.walkAmp * (1 - runMix) * legMix); walk.timeScale = Math.max(.6, st.speed / 3.6) * 1.15 * (st.back ? -1 : 1); } // back: 뒷걸음
    if (run) { run.setEffectiveWeight(st.walkAmp * runMix * legMix); run.timeScale = Math.max(.6, st.speed / 7); }
    // 지난 프레임에 덧씌운 자세를 되돌린 뒤 애니메이션을 진행 (믹서는 값이 안 바뀌면 다시 쓰지 않아서 누적되지 않게)
    if (haveBase) for (const b of touched) { const v = base.get(b); b.quaternion.copy(v.q); b.position.copy(v.p); }
    mixer.update(dt);
    for (const b of touched) { const v = base.get(b); v.q.copy(b.quaternion); v.p.copy(b.position); } haveBase = true;
    // 앉기 (가부좌 + 무릎 위 선정인)
    if (st.sit > 0) {
      for (const [b, q] of sitQ) b.quaternion.slerp(q, st.sit);
      for (const [b, q] of hapQ) b.quaternion.slerp(q, st.sit); // 앉으면 합장 (예전: 무릎 위 선정인 lapQ)
      if (B.Hips) B.Hips.position.addScaledVector(sitVec, st.sit);
    }
    // 합장
    if (st.hap > 0) for (const [b, q] of hapQ) b.quaternion.slerp(q, st.hap);
    // 무릎 꿇기
    const heel = PROST.ok ? (st.heel || 0) : 0;
    if (st.kneel > 0) {
      for (const [b, q] of kneelQ) b.quaternion.slerp(q, st.kneel);
      if (B.Hips) B.Hips.position.addScaledVector(dropVec, st.kneel * (1 - heel));
    }
    // 큰절: 발뒤꿈치에 앉기 → 윗몸 숙이기 → 손을 바닥에 · 손바닥 뒤집어 들기
    if (heel > 0) { for (const [b, q] of heelQ) b.quaternion.slerp(q, heel); if (B.Hips) B.Hips.position.addScaledVector(PROST.heelVec, heel); }
    if (PROST.ok && st.fold > 0) applyFold(st.fold);
    if (PROST.ok) root.position.z = -PROST.back * Math.max(st.fold || 0, (st.heel || 0) * .35);
    if (PROST.ok && st.hands > 0) {
      // 접족례: 먼저 손바닥을 엄지 쪽(안쪽)부터 하늘로 뒤집고, 다 뒤집은 뒤에 귀 높이쯤까지 살짝 들어 올림
      const pm = st.palm || 0, sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
      const turn = sm(0, .6, pm), up = sm(.45, 1, pm);
      root.updateWorldMatrix(true, true); const lift = up * height * .12;
      for (const [sd, k] of [['Left', 'L'], ['Right', 'R']]) {
        const t = PROST.hand[k].clone(); t.y += lift; t.z -= up * height * .03; root.localToWorld(t); reach(sd, t, st.hands);
        // 뒤집는 회전은 아래팔(비틀기)과 손목에 나눠서 손목만 꺾여 보이지 않게
        const ang = (sd === 'Left' ? -1 : 1) * Math.PI * 1.3 * turn, fa = B[sd + 'ForeArm'], hd = B[sd + 'Hand'];
        if (fa && hd) { fa.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(Y, ang * .4)); hd.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(Y, ang * .6)); }
        else if (hd) hd.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(Y, ang));
      }
    }
    // 허리 숙이기
    if (st.bend) { const tot = st.bend * (st.kneel > .3 ? 1.35 : .85); for (const { b, w, ax } of spineBones) b.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(ax, tot * w)); }
    // 고개 (끄덕임·갸웃)
    if (headAx && (st.headX || st.headZ)) {
      B.Head.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(headAx.x, st.headX || 0)).multiply(new THREE.Quaternion().setFromAxisAngle(headAx.z, st.headZ || 0));
    }
    // 손으로 잡기 (당목 줄 등)
    if (st.grip && st.grip.w > 0) { root.updateWorldMatrix(true, true); reach('Left', st.grip.L, st.grip.w); reach('Right', st.grip.R, st.grip.w); }
    // 눈: 감은 얼굴 텍스처가 있으면 텍스처를 바꾸고, 없으면 예전처럼 눈꺼풀을 덮음
    const shut = !!(st.closed || st.blink);
    if (closedTex) { if (shut !== lastShut) { lastShut = shut; for (const m of skinMats) { const t = shut ? closedTex : m.userData.openMap; m.map = t; if (m.emissiveMap) m.emissiveMap = t; } } }
    else lids.forEach(m => { m.visible = shut; });
  }
  return { root, scene, mixer, update, info, lids, B, hasClip: n => extra.has(n), prostOk: () => PROST.ok };
}

// 머리(Head 뼈 가중치가 큰) 앞쪽 삼각형을 촘촘히 샘플링해 텍스처가 아주 어두운 곳(눈동자)을 찾음
function findEyes(meshes, headBone) {
  if (!headBone) return null;
  const pts = [], skinCols = [];
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), p = new THREE.Vector3(), n = new THREE.Vector3();
  const headC = headBone.getWorldPosition(new THREE.Vector3());
  for (const mesh of meshes) {
    const g = mesh.geometry, pos = g.attributes.position, uv = g.attributes.uv, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
    const map = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material).map;
    if (!pos || !uv || !map || !map.image) continue;
    const img = map.image, cw = 512, ch = 512, cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, cw, ch);
    const data = cx.getImageData(0, 0, cw, ch).data;
    const sample = (u, v) => { u = ((u % 1) + 1) % 1; v = ((v % 1) + 1) % 1; const x = Math.min(cw - 1, u * cw | 0), y = Math.min(ch - 1, (map.flipY ? 1 - v : v) * ch | 0), i = (y * cw + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
    let headIdx = -1; if (mesh.isSkinnedMesh) headIdx = mesh.skeleton.bones.indexOf(headBone);
    const headW = i => { if (headIdx < 0 || !si) return 1; let w = 0; for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === headIdx) w += sw.getComponent(i, k); return w; };
    const idx = g.index ? g.index.array : null, triCount = idx ? idx.length / 3 : pos.count / 3;
    const toW = (i, out) => { mesh.getVertexPosition(i, out); return mesh.localToWorld(out); }; // 양자화·스키닝까지 반영한 실제 위치
    for (let t = 0; t < triCount; t++) {
      const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
      if (headW(a) + headW(b) + headW(c) < 1.5) continue;
      toW(a, v0); toW(b, v1); toW(c, v2);
      n.subVectors(v1, v0).cross(p.subVectors(v2, v0)).normalize();
      for (let s1 = 0; s1 < 4; s1++) for (let s2 = 0; s2 < 4 - s1; s2++) {
        const wa = (s1 + .33) / 4.33, wb = (s2 + .33) / 4.33, wc = 1 - wa - wb; if (wc < 0) continue;
        p.set(0, 0, 0).addScaledVector(v0, wa).addScaledVector(v1, wb).addScaledVector(v2, wc);
        const u = uv.getX(a) * wa + uv.getX(b) * wb + uv.getX(c) * wc, v = uv.getY(a) * wa + uv.getY(b) * wb + uv.getY(c) * wc;
        const [r, gg, bb] = sample(u, v), l = .3 * r + .59 * gg + .11 * bb;
        const rel = p.clone().sub(headC);
        if (l < 48) pts.push({ p: p.clone(), n: n.clone(), rel });
        else if (l > 150 && r > bb + 15 && rel.y < 0) skinCols.push([r, gg, bb]);
      }
    }
  }
  if (pts.length < 12) return null;
  // 앞쪽(얼굴 쪽) 판단: 어두운 점들의 평균 방향
  const avg = pts.reduce((s, q) => s.add(q.rel), new THREE.Vector3()).divideScalar(pts.length);
  const fwdZ = Math.sign(avg.z) || 1;
  const front = pts.filter(q => q.rel.z * fwdZ > 0 && q.n.z * fwdZ > 0.15);
  // 좌우 두 덩어리 (x 부호), 입처럼 가운데 아래 있는 건 제외
  const sides = [-1, 1].map(sx => front.filter(q => q.rel.x * sx > .01));
  if (sides.some(sd => sd.length < 5)) return null;
  const skin = skinCols.length ? skinCols.reduce((s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2]], [0, 0, 0]).map(v => Math.round(v / skinCols.length)) : [247, 220, 205];
  return sides.map(sd => {
    // 가장 큰 덩어리 주변만 (중앙값 기준)
    const med = new THREE.Vector3(...['x', 'y', 'z'].map(k => sd.map(q => q.p[k]).sort((a, b) => a - b)[sd.length >> 1]));
    const near = sd.filter(q => q.p.distanceTo(med) < .06);
    const c = near.reduce((s, q) => s.add(q.p), new THREE.Vector3()).divideScalar(near.length);
    const nn = near.reduce((s, q) => s.add(q.n), new THREE.Vector3()).normalize();
    const xs = near.map(q => q.p.x), ys = near.map(q => q.p.y);
    return { c, n: nn, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), skin };
  });
}

// 감은 눈: 피부색으로 눈을 덮고, 시트의 합장 얼굴처럼 아래로 둥근 눈썹 모양 선을 그림
function lidTexture(skin) {
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S; const c = cv.getContext('2d');
  const g = c.createRadialGradient(S / 2, S / 2, S * .3, S / 2, S / 2, S * .5);
  const col = `rgb(${skin[0]},${skin[1]},${skin[2]})`;
  g.addColorStop(0, col); g.addColorStop(.8, col); g.addColorStop(1, `rgba(${skin[0]},${skin[1]},${skin[2]},0)`);
  c.fillStyle = g; c.beginPath(); c.ellipse(S / 2, S / 2, S * .5, S * .5, 0, 0, 7); c.fill();
  c.strokeStyle = '#2a1f1c'; c.lineWidth = S * .06; c.lineCap = 'round';
  c.beginPath(); c.ellipse(S / 2, S * .44, S * .3, S * .2, 0, Math.PI * .12, Math.PI * .88); c.stroke();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
