// 🖼️ The manager page's 전시장 tab: the halls (make, rename, restyle, reorder, remove) and the
// paintings (replace, edit their words, hang or take down, move between halls).
// Saving sends the whole list (and any new pictures) to the server, which commits it to GitHub;
// Render then redeploys, so the site shows it a few minutes later.
(() => {
  let OPT = { colors: {}, motions: {}, hallMax: 8, maxHalls: 12, nameMax: 12, noteMax: 80 };   // from the server (shared rules)
  const ROMAN = ['', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ'];
  const QUESTIONS = ['먼저 어디를 보면 좋을까요?', '색은 어떻게 쓰였나요?', '아이에게 설명해 주세요', '이 그림이 움직인다면?'];
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const box = $('gallery');

  let base = [], items = [], baseHalls = [], halls = [], version = '', canSave = false, repo = '', branch = 'main';
  let baseExhibitions = [], exhibitions = [], selectedExhibition = null;
  let baseCatalog, defaultCatalog, activeCatalog;
  let uploading = false;
  const pics = new Map();     // path → { data (base64), url (preview) }
  const motion = new Map();   // painting id → what the 🪄 auto motion found (this visit only)
  let open = null;            // the id being edited
  let loaded = false, busy = false;

  const selectedEntry = () => exhibitions.find(entry => entry.id === selectedExhibition);
  const syncCatalog = () => Object.assign(activeCatalog, { halls, items });
  function selectCatalog(id) {
    const selected = exhibitions.find(entry => entry.id === id);
    selectedExhibition = selected?.id ?? null;
    activeCatalog = selected?.catalog ?? defaultCatalog;
    const saved = selected
      ? baseExhibitions.find(entry => entry.id === id)?.catalog ?? { halls: [], items: [] }
      : baseCatalog;
    ({ halls, items } = activeCatalog);
    ({ halls: baseHalls, items: base } = saved);
    open = null;
    if (!halls.some(hall => hall.id === selectedHall)) selectedHall = halls[0]?.id;
    motion.clear();
  }

  function exhibitionDraft(entry, catalog) {
    if (entry.catalog) return entry;
    const { paintings, ...link } = entry;
    const selected = new Set(paintings);
    const works = catalog.items.filter(item => selected.has(item.i)).map(item => {
      const work = { ...item };
      delete work.hidden; // Old links also showed selected paintings taken off the default walls.
      return work;
    });
    const rooms = new Set(works.map(item => item.room));
    return { ...link, catalog: { halls: catalog.halls.filter(hall => rooms.has(hall.id)), items: works } };
  }

  const exhibitionsChanged = () => JSON.stringify(exhibitions) !== JSON.stringify(baseExhibitions);
  const changed = () => exhibitionsChanged() || JSON.stringify(defaultCatalog) !== JSON.stringify(baseCatalog);
  /** [id, name, most paintings] for each hall, in building order */
  const rooms = () => halls.map(h => [h.id, h.name, OPT.hallMax]);
  const holds = id => items.filter(x => x.room === id).length;   // every painting, taken down ones too
  let selectedHall = null;
  const shown = room => items.filter(x => x.room === room && !x.hidden).length;
  const slots = () => OPT.hallMax;
  const thumbOf = it => {
    if (it.thumb && pics.has(it.thumb)) return pics.get(it.thumb).url;
    if (it.thumb) return '/' + it.thumb;
    return '/a/t' + pad(it.i) + '.jpg';
  };
  // a picture saved but not deployed yet is not on this server: show it from GitHub instead
  const fallback = it => it.thumb ? 'https://raw.githubusercontent.com/' + repo + '/' + branch + '/client/public/' + it.thumb : '';

  async function load() {
    box.innerHTML = '<p class="empty">불러오는 중…</p>';
    try {
      const r = await fetch('/admin/api/gallery', { cache: 'no-store' });
      const g = await r.json();
      if (!r.ok) throw new Error(g.error || '불러오지 못했어요.');
      baseCatalog = { halls: g.gallery.halls, items: g.gallery.items };
      defaultCatalog = structuredClone(baseCatalog);
      baseExhibitions = (g.gallery.exhibitions ?? []).map(entry => exhibitionDraft(entry, baseCatalog));
      exhibitions = structuredClone(baseExhibitions);
      if (g.options) OPT = g.options;
      ({ version, canSave, repo, branch } = g);
      pics.clear();
      selectCatalog(selectedExhibition);
      loaded = true;
      render();
    } catch (e) { box.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
  }

  function render() {
    const parts = [];
    if (!canSave) parts.push('<div class="err">지금은 <b>보기만</b> 할 수 있어요. 저장하려면 Render의 환경 변수에 <code>GITHUB_TOKEN</code>을 넣어 주세요.</div>');
    parts.push(exhibitionsSection(), '<div class="hall-workspace">', hallsSection(), hallPanel(), '</div>');
    box.innerHTML = parts.join('');
    for (const c of box.querySelectorAll('canvas[data-brush]')) drawPreview(c, motion.get(+c.dataset.brush));
    for (const img of box.querySelectorAll('img[data-fb]')) img.addEventListener('error', () => { if (img.dataset.fb && img.src !== img.dataset.fb) img.src = img.dataset.fb; }, { once: true });
    bar();
  }

  function exhibitionsSection() {
    const exhibition = selectedEntry();
    const options = exhibitions.map(entry => '<option value="' + esc(entry.id) + '"' + (entry === exhibition ? ' selected' : '') + '>' + esc(entry.name) + '</option>').join('');
    const toolbar = '<section class="exhibition-header"><p class="note">편집 중인 전시</p>'
      + '<h2 data-current-exhibition>' + esc(exhibition?.name || '기본 전시') + '</h2>'
      + '<p class="note">기본 전시와 작가별 전시는 작품과 관을 각각 관리해요. 저장한 사진은 공개 서버에 올라가요. 공개 목록에 표시하지 않아도 링크가 있으면 둘러볼 수 있어요.</p>'
      + '<label>전시 바꾸기 <select data-exhibition-picker><option value="">기본 전시</option>' + options + '</select></label> '
      + '<button class="mini" data-exhibition-new' + (exhibitions.length >= 50 ? ' disabled' : '') + '>새 전시</button>';
    if (!exhibition) return toolbar + '</section>';

    const saved = baseExhibitions.some(entry => entry.id === exhibition.id && entry.catalog.items.some(item => !item.hidden));
    return toolbar + '<div class="exhibition-editor">'
      + '<label>전시 이름 <input data-exhibition-name maxlength="40" value="' + esc(exhibition.name) + '"></label>'
      + '<label>작가 이름 <input data-exhibition-artist maxlength="60" value="' + esc(exhibition.artist) + '"></label>'
      + '<label><input type="checkbox" data-exhibition-listed' + (exhibition.listed ? ' checked' : '') + '> 공개 목록에 표시</label>'
      + '<div><button class="mini" data-exhibition-copy' + (saved ? '' : ' disabled') + '>링크 복사</button> '
      + '<button class="mini danger-lite" data-exhibition-remove>전시 삭제</button></div>'
      + '<p class="note" data-exhibition-status aria-live="polite">' + (saved ? '저장한 변경은 배포 후 링크에 반영돼요.' : '그림을 한 점 이상 걸고 저장하면 링크를 복사할 수 있어요.') + '</p></div></section>';
  }

  async function copyExhibitionLink(id) {
    const url = new URL('/', location.origin);
    url.searchParams.set('exhibition', id);
    const status = box.querySelector('[data-exhibition-status]');
    try {
      await navigator.clipboard.writeText(url.href);
      status.textContent = '링크를 복사했어요.';
    } catch {
      const field = document.createElement('input');
      field.value = url.href;
      field.readOnly = true;
      field.setAttribute('aria-label', '전시 링크');
      status.replaceChildren(field);
      field.select();
    }
  }

  const wallHex = color => OPT.colors[color] ?? color;

  function hallsSection() {
    const links = halls.map(h => '<li><button type="button" class="hall-choice" data-select-hall="' + h.id + '" aria-pressed="' + (h.id === selectedHall) + '">'
      + '<span class="hall-chip" data-hall-chip="' + h.id + '" style="background:' + esc(wallHex(h.color)) + '"></span>'
      + '<span data-hall-label="' + h.id + '">' + esc(h.name) + '</span><small>' + shown(h.id) + ' / ' + OPT.hallMax + '점</small>'
      + '</button></li>').join('');
    return '<nav class="hall-nav" aria-label="전시관 선택"><h3>전시관</h3><ul>' + links + '</ul>'
      + '<button type="button" class="add" data-hnew="1"' + (halls.length >= OPT.maxHalls ? ' disabled' : '') + '>＋ 새 전시관</button></nav>';
  }

  function hallPanel() {
    const hall = hallBy(selectedHall);
    if (!hall) return '';
    const { id, name } = hall;
    const index = halls.indexOf(hall);
    const count = shown(id);
    const full = count >= OPT.hallMax;
    const cannotDelete = holds(id) || halls.length <= 1;
    const list = items.filter(item => item.room === id);
    return '<section class="hall-panel" aria-labelledby="hall-heading">'
      + '<div class="hall-heading"><h3 id="hall-heading">' + esc(name) + '</h3><div class="gbtns">'
      + '<button class="mini" data-hup="' + id + '"' + (index === 0 ? ' disabled' : '') + '>앞으로</button>'
      + '<button class="mini" data-hdown="' + id + '"' + (index === halls.length - 1 ? ' disabled' : '') + '>뒤로</button>'
      + (full && halls.length < OPT.maxHalls ? '<button class="mini" data-hcopy="' + id + '">' + esc(nextName(name)) + ' 만들기</button>' : '')
      + '<button class="mini danger-lite" data-hdel="' + id + '"' + (cannotDelete ? ' disabled title="작품이 없는 전시관만 지울 수 있고 최소 한 관이 필요해요."' : '') + '>관 삭제</button></div></div>'
      + hallEditor(hall, list.find(item => !item.hidden))
      + '<div class="hall-heading hall-works-heading"><h4>작품 <small>' + count + ' / ' + OPT.hallMax + '점 전시 중</small></h4>'
      + '<button type="button" class="hall-upload" data-add="' + id + '"' + (full ? ' disabled title="벽이 꽉 찼어요. 다른 그림을 내리면 걸 수 있어요."' : '') + '>'
      + (selectedExhibition ? '＋ 사진 여러 장 올리기' : '＋ 새 그림 걸기') + '</button></div>'
      + (list.map(card).join('') || '<p class="empty">이 전시관에 등록된 작품이 없어요.</p>') + '</section>';
  }

  function hallEditor(h, sample) {
    const hex = wallHex(h.color);
    return '<div class="hedit hall-settings" data-hall="' + h.id + '"><div class="gfields">'
      + '<label><span>관 이름</span><input data-h="name" maxlength="' + OPT.nameMax + '" value="' + esc(h.name) + '"></label>'
      + '<label><span>벽에 걸린 그림의 움직임</span><select data-h="motion">' + Object.entries(OPT.motions).map(([k, l]) => '<option value="' + k + '"' + (k === h.motion ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>'
      + '<label><span>소개 한 줄</span><input data-h="note" maxlength="' + OPT.noteMax + '" value="' + esc(h.note) + '"></label></div>'
      + '<fieldset class="hall-colors"><legend>벽 색</legend>'
      + '<div class="wall-preview" data-wall-preview style="background:' + esc(hex) + '" role="img" aria-label="벽 색 미리보기">'
      + (sample ? '<img src="' + esc(thumbOf(sample)) + '" data-fb="' + esc(fallback(sample)) + '" alt="">' : '<span class="wall-sample" aria-hidden="true"></span>')
      + '</div><label class="custom-color">색상 팔레트 <input type="color" data-wall-color value="' + esc(hex) + '"></label> <output data-wall-hex>' + esc(hex) + '</output>'
      + '<div class="swatches" aria-label="기본 색상">' + Object.entries(OPT.colors).map(([k, c]) => '<button type="button" class="swatch" aria-pressed="' + (k === h.color) + '" aria-label="벽 색 ' + c + '" data-hcolor="' + k + '" title="' + c + '" style="background:' + c + '"></button>').join('') + '</div></fieldset></div>';
  }

  function setWallColor(hall, color) {
    hall.color = color;
    const hex = wallHex(color);
    box.querySelector('[data-wall-preview]').style.backgroundColor = hex;
    box.querySelector('[data-wall-color]').value = hex;
    box.querySelector('[data-wall-hex]').textContent = hex;
    box.querySelector('[data-hall-chip="' + hall.id + '"]').style.backgroundColor = hex;
    for (const swatch of box.querySelectorAll('[data-hcolor]')) {
      swatch.setAttribute('aria-pressed', String(swatch.dataset.hcolor === color));
    }
    bar();
  }

  /** "연못관" → "연못관 Ⅱ", "연못관 Ⅱ" → "연못관 Ⅲ" (the first free one). */
  function nextName(name) {
    const stem = name.replace(/\s*[ⅡⅢⅣⅤⅥⅦⅧⅨⅩ]$/, '');
    for (const r of ROMAN.slice(1)) {
      const cand = (stem.slice(0, OPT.nameMax - 2) + ' ' + r);
      if (!halls.some(h => h.name === cand)) return cand;
    }
    return stem.slice(0, OPT.nameMax - 3) + ' 새';
  }
  const newId = () => { let id; do { id = 'h' + Array.from({ length: 6 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join(''); } while (halls.some(h => h.id === id)); return id; };
  const hallBy = id => halls.find(h => h.id === id);
  function moveHall(id, dir) {
    const a = halls.findIndex(h => h.id === id), b = a + dir;
    if (b < 0 || b >= halls.length) return;
    [halls[a], halls[b]] = [halls[b], halls[a]];
  }
  /** What changed in the halls, in words (for the save bar and the GitHub record). */
  function hallChanges() {
    const out = [];
    for (const h of halls) {
      const b = baseHalls.find(x => x.id === h.id);
      if (!b) out.push('새 관 "' + h.name + '"');
      else if (b.name !== h.name) out.push('"' + b.name + '" → "' + h.name + '"');
      else if (JSON.stringify(b) !== JSON.stringify(h)) out.push('"' + h.name + '" 분위기');
    }
    for (const b of baseHalls) if (!halls.some(h => h.id === b.id)) out.push('"' + b.name + '" 지움');
    if (!out.length && halls.map(h => h.id).join() !== baseHalls.map(h => h.id).join()) out.push('관 순서');
    return out;
  }

  function card(it) {
    const was = base.find(b => b.i === it.i);
    const badges = [
      it.hidden ? '<span class="badge">내림</span>' : '',
      !was ? '<span class="badge open">새 그림</span>' : JSON.stringify(was) !== JSON.stringify(it) ? '<span class="badge gold">고침</span>' : '',
      it.image ? '<span class="badge plain">바꾼 그림</span>' : '',
    ].join('');
    const row = '<div class="gcard' + (it.hidden ? ' off' : '') + '">'
      + '<img alt="" src="' + esc(thumbOf(it)) + '" data-fb="' + esc(fallback(it)) + '">'
      + '<div class="gtext"><b>' + esc(it.title) + '</b> ' + badges + '<span class="gdesc">' + esc(it.desc) + '</span></div>'
      + '<div class="gbtns">'
      + '<button class="mini" data-up="' + it.i + '" title="앞으로">↑</button><button class="mini" data-down="' + it.i + '" title="뒤로">↓</button>'
      + '<button class="mini" data-hide="' + it.i + '">' + (it.hidden ? '다시 걸기' : '내리기') + '</button>'
      + '<button class="mini edit" data-edit="' + it.i + '">' + (open === it.i ? '닫기' : '고치기') + '</button>'
      + '</div></div>';
    return row + (open === it.i ? editor(it) : '');
  }

  function editor(it) {
    const f = (k, label, rows, max) => '<label><span>' + label + '</span>' + (rows
      ? '<textarea data-f="' + k + '" rows="' + rows + '" maxlength="' + max + '">' + esc(it[k]) + '</textarea>'
      : '<input data-f="' + k + '" maxlength="' + max + '" value="' + esc(it[k]) + '">') + '</label>';
    const isOriginal = it.i < 100;
    return '<div class="geditor" data-for="' + it.i + '">'
      + '<div class="gpic"><img alt="" src="' + esc(thumbOf(it)) + '" data-fb="' + esc(fallback(it)) + '">'
      + '<label class="btnlike">그림 바꾸기<input type="file" accept="image/jpeg,image/png,image/webp" data-file="' + it.i + '" hidden></label>'
      + (it.image && isOriginal ? '<button class="mini" data-restore="' + it.i + '">원래 그림으로</button>' : '')
      + (!isOriginal ? '<button class="mini danger-lite" data-remove="' + it.i + '">이 그림 지우기</button>' : '')
      + '<small>' + it.w + ' × ' + it.h + ' px' + (it.orig ? ' · 원본 사진 그대로 보관' : '') + '</small>'
      + '</div>'
      + '<div class="gfields">'
      + f('title', '제목', 0, 40)
      + '<label><span>전시실</span><select data-f="room">' + rooms().map(r => '<option value="' + r[0] + '"' + (r[0] === it.room ? ' selected' : !it.hidden && shown(r[0]) >= r[2] ? ' disabled' : '') + '>' + esc(r[1]) + (r[0] !== it.room && shown(r[0]) >= r[2] ? ' (꽉 참)' : '') + '</option>').join('') + '</select></label>'
      + f('desc', '그림 옆 짧은 설명', 2, 300)
      + f('doc', '도슨트 해설', 4, 800)
      + '<div class="two">' + f('how', '해 보기 (살아난 그림에서 할 수 있는 것)', 0, 200) + f('hint', '짧은 힌트', 0, 30) + '</div>'
      + '<details><summary>도슨트에게 물어보기 답변 4개</summary>'
      + QUESTIONS.map((q, k) => '<label><span>' + esc(q) + '</span><textarea data-a="' + k + '" rows="3" maxlength="800">' + esc(it.answers[k] ?? '') + '</textarea></label>').join('')
      + '</details></div>'
      + (it.image ? motionBox(it) : '<div class="gmotion"><b>🪄 자동 움직임</b><p>이 그림은 손으로 만든 <b>전용 움직임</b>이 이미 있어요. 왼쪽 <b>[그림 바꾸기]</b>로 새 그림을 올리면, 여기서 단어·붓으로 움직임을 만들 수 있어요.</p></div>') + '</div>';
  }

  function bar() {
    syncCatalog();
    const n = items.filter(it => { const b = base.find(x => x.i === it.i); return !b || JSON.stringify(b) !== JSON.stringify(it); }).length + base.filter(b => !items.some(x => x.i === b.i)).length;
    $('gbar').hidden = !loaded;
    const moved = !n && JSON.stringify(items) !== JSON.stringify(base); // only the hanging order changed
    const hc = hallChanges().length;
    $('gcount').textContent = (exhibitionsChanged() ? '작가별 전시 바뀜 · ' : '') + [hc ? '관 ' + hc + '곳' : '', n ? '그림 ' + n + '점' : ''].filter(Boolean).join(' · ') + (n || hc ? ' 바뀜' : moved ? '거는 순서가 바뀌었어요' : exhibitionsChanged() ? '저장 대기 중' : '바뀐 내용 없음');
    $('gsave').disabled = !changed() || !canSave || busy || uploading || busyMotion();
    $('gundo').disabled = !changed() || busy || uploading || busyMotion();
  }

  const byId = i => items.find(x => x.i === +i);
  function move(i, dir) {
    const it = byId(i), same = items.map((x, k) => [x, k]).filter(([x]) => x.room === it.room);
    const at = same.findIndex(([x]) => x === it), to = same[at + dir];
    if (!to) return;
    const a = items.indexOf(it);
    [items[a], items[to[1]]] = [items[to[1]], items[a]];
  }

  // ---- shrink a picture in the browser: full (≤1800px), wall (≤640px), thumb (≤560px) ----
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('그림 파일을 열 수 없어요.')); im.src = url; });
      const out = (max, q) => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        let d = c.toDataURL('image/jpeg', q);
        while (d.length * 0.75 > 2.8e6 && q > 0.5) { q -= 0.08; d = c.toDataURL('image/jpeg', q); }
        return { data: d.slice(d.indexOf(',') + 1), url: d, w: c.width, h: c.height };
      };
      if (Math.min(img.naturalWidth, img.naturalHeight) < 300) throw new Error('그림이 너무 작아요. 가로세로 300px 이상이면 좋아요.');
      return { full: out(1800, 0.88), wall: out(640, 0.85), thumb: out(560, 0.82) };
    } finally { URL.revokeObjectURL(url); }
  }
  // ---- the original: the chosen file itself, byte for byte (what "🖼️ 원본" shows) ----
  const ORIG_MAX = 12 * 1024 * 1024;
  const ORIG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  async function untouched(file) {
    const ext = ORIG_EXT[file.type];
    if (!ext) throw new Error('JPG, PNG, WEBP 사진만 올릴 수 있어요.');
    if (file.size > ORIG_MAX) throw new Error('원본 사진이 너무 커요 (' + (file.size / 1048576).toFixed(1) + 'MB). 12MB 이하로 올려 주세요.');
    const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('사진 파일을 읽을 수 없어요.')); r.readAsDataURL(file); });
    return { ext, data: url.slice(url.indexOf(',') + 1), url };
  }
  async function putPicture(it, file) {
    const o = await untouched(file);
    const s = await shrink(file);
    const tag = crypto.randomUUID().slice(0, 12);
    const name = 'gallery/' + it.i + '-' + tag;
    pics.set(name + '.jpg', s.full); pics.set(name + '-wall.jpg', s.wall); pics.set(name + '-t.jpg', s.thumb);
    pics.set(name + '-orig.' + o.ext, o);
    it.orig = name + '-orig.' + o.ext;
    // the original's hand-made motion (and its "해 보기") does not fit a new picture
    if (!it.image && base.some(b => b.i === it.i)) { it.how = ''; it.hint = ''; }
    Object.assign(it, { image: name + '.jpg', wall: name + '-wall.jpg', thumb: name + '-t.jpg', w: s.full.w, h: s.full.h });
    delete it.mask; delete it.depth; delete it.fx; motion.delete(it.i);
  }

  const MAX_SAVE_SIZE = 22e6;
  const picturePaths = item => [item.image, item.orig, item.wall, item.thumb, item.mask, item.depth].filter(Boolean);
  const uploadSize = pictures => pictures.reduce((size, picture) => size + picture.data.length, 0);
  function pendingPictures() {
    const catalogs = [defaultCatalog, ...exhibitions.map(entry => entry.catalog)];
    const used = new Set(catalogs.flatMap(catalog => catalog.items.flatMap(picturePaths)));
    return [...pics].filter(([path]) => used.has(path)).map(([path, picture]) => ({ path, data: picture.data }));
  }

  async function addPictures(room, files, batch) {
    if (!files.length || !hallBy(room)) return;
    uploading = true;
    box.inert = true;
    bar();
    $('gmsg').textContent = '사진을 준비하는 중…';
    const issues = [];
    let added = 0;
    for (const file of files) {
      if (shown(room) >= slots(room) || items.length >= 200) {
        issues.push('관이나 전시가 꽉 차서 남은 사진은 추가되지 않았어요.');
        break;
      }
      const i = Math.max(99, ...items.map(item => item.i), ...base.map(item => item.i)) + 1;
      const title = batch ? file.name.replace(/\.[^.]+$/, '').trim().slice(0, 40) || '새 그림' : '새 그림';
      const item = { i, room, title, w: 1000, h: 1000, desc: '', doc: '', how: '', hint: '', answers: ['', '', '', ''] };
      try {
        const size = uploadSize(pendingPictures());
        await putPicture(item, file);
        const extra = picturePaths(item).map(path => pics.get(path));
        if (size + uploadSize(extra) > MAX_SAVE_SIZE) {
          for (const path of picturePaths(item)) pics.delete(path);
          issues.push('한 번에 저장할 수 있는 크기에 도달했어요. 먼저 저장한 뒤 남은 사진을 추가해 주세요.');
          break;
        }
        items.push(item);
        if (batch) item.fx = {};
        open = item.i;
        added += 1;
      } catch (error) {
        issues.push(file.name + ' · ' + error.message);
      }
    }
    uploading = false;
    box.inert = false;
    $('gmsg').className = issues.length ? 'bad' : '';
    $('gmsg').textContent = [added ? added + '점 추가했어요.' : '', ...issues].filter(Boolean).join(' ');
    render();
    if (added && !batch) void makeMotion(byId(open));
  }

  // ---- 🪄 auto motion: read a picture for what could move (in this browser; nothing is sent anywhere) ----
  const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.1';
  const DEPTH_MODEL = 'onnx-community/depth-anything-v2-small';
  const LV = [['off', '끄기'], ['low', '약하게'], ['mid', '보통'], ['high', '강하게']];
  const FX_LABEL = { flow: '🌊 흐름 (하늘·물)', sway: '🌿 살랑임 (잎·결)', shimmer: '✨ 반짝임', depth: '🧊 입체 (깊이)' };
  let autoMod = null, depthPipe = null;
  const auto = () => (autoMod ??= import('/admin/auto-motion.js').catch(e => { autoMod = null; throw e; }));
  const busyMotion = () => [...motion.values()].some(m => m.state === 'busy');
  const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('시간 초과')), ms))]);
  const picUrl = it => pics.has(it.image) ? pics.get(it.image).url : '/' + it.image;
  function loadImg(src, fb) {
    return new Promise((ok, no) => {
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => ok(im);
      im.onerror = () => { if (fb && im.src !== fb) { im.src = fb; fb = ''; } else no(new Error('그림을 불러오지 못했어요.')); };
      im.src = src;
    });
  }
  /** Depth from a small model run right here (downloaded once, about 25MB). Near = 1. */
  async function depthOf(img, w, h) {
    if (!depthPipe) depthPipe = (async () => {
      const T = await import(TRANSFORMERS);
      try { if (navigator.gpu && await navigator.gpu.requestAdapter()) return await T.pipeline('depth-estimation', DEPTH_MODEL, { device: 'webgpu' }); } catch { /* fall back to the CPU */ }
      return T.pipeline('depth-estimation', DEPTH_MODEL, { dtype: 'q8' });
    })().catch(e => { depthPipe = null; throw e; });
    const pipe = await depthPipe;
    const k = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const out = await pipe(c.toDataURL('image/jpeg', 0.9));
    const dc = out.depth.toCanvas(), s = document.createElement('canvas'); s.width = w; s.height = h;
    const g = s.getContext('2d'); g.drawImage(dc, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, depth = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) depth[i] = d[i * 4] / 255;
    return depth;
  }
  /** RGBA pixels → a PNG, drawn twice as big (smoothly) so the motion fades between pixels. */
  function png(rgba, w, h) {
    const a = document.createElement('canvas'); a.width = w; a.height = h; a.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
    const b = document.createElement('canvas'); b.width = w * 2; b.height = h * 2;
    const g = b.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(a, 0, 0, b.width, b.height);
    const url = b.toDataURL('image/png');
    return { data: url.slice(url.indexOf(',') + 1), url };
  }
  const grey = (v, w, h) => { const o = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = Math.round(v[i] * 255); o[i * 4 + 3] = 255; } return o; };
  /** The picture, dimmed, with what moves painted over it: blue flows, green sways, gold shimmers. */
  function drawPreview(c, m) {
    if (!m?.img) return;
    const { img, mask, w, h } = m;
    const W = Math.min(520, img.naturalWidth), H = Math.round(W * h / w);
    if (c.width !== W) { c.width = W; c.height = H; }
    const o = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const f = mask[i * 4] / 255, s = mask[i * 4 + 1] / 255, m = mask[i * 4 + 2] / 255, t = f + s + m || 1;
      o[i * 4] = (90 * f + 120 * s + 255 * m) / t; o[i * 4 + 1] = (180 * f + 225 * s + 215 * m) / t; o[i * 4 + 2] = (255 * f + 110 * s + 70 * m) / t;
      o[i * 4 + 3] = Math.min(1, Math.max(f, s, m)) * 190;
    }
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, c.width, c.height);
    const a = document.createElement('canvas'); a.width = w; a.height = h; a.getContext('2d').putImageData(new ImageData(o, w, h), 0, 0);
    g.imageSmoothingQuality = 'high'; g.drawImage(a, 0, 0, c.width, c.height);
  }
  /** Read the picture: motion map, depth, strengths, "해 보기". Anything going wrong = it hangs still. */
  async function makeMotion(it) {
    const id = it.i;
    motion.set(id, { state: 'busy' }); render();
    try {
      const M = await auto();
      const img = await loadImg(picUrl(it), fallback({ thumb: it.image }));
      const c = M.shrinkTo(img, M.READ_SIZE), w = c.width, h = c.height;
      const px = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
      let depth;
      try { depth = M.normalizeDepth(await within(depthOf(img, w, h), 180000)); } catch (e) { console.warn('입체 분석은 건너뛰어요:', e); }
      const hints = M.parsePrompt(it.prompt);
      const r = M.analyze(px, w, h, depth, hints);
      const stem = it.image.replace(/\.[a-z]+$/, '');
      delete it.mask; delete it.depth;
      if (r.found.some(f => f !== 'depth')) { it.mask = stem + '-m.png'; pics.set(it.mask, png(r.mask, w, h)); }
      if (r.hasDepth) { it.depth = stem + '-d.png'; pics.set(it.depth, png(grey(depth, w, h), w, h)); }
      it.fx = r.fx;
      if (r.drift) it.drift = r.drift;
      if (!it.how.trim() || M.isAutoHow(it.how)) { const t = M.howFor(r.found, it.drift); it.how = t.how; it.hint = t.hint; }
      motion.set(id, { state: r.found.length ? 'done' : 'none', still: !!hints.still, words: hints.words, areas: r.areas, found: r.found, hasDepth: r.hasDepth, levels: r.levels, min: r.min,
        img, mask: r.mask, w, h, stem, tool: 'flow', size: 'mid' });
    } catch (e) {
      console.warn('움직임 분석 실패:', e);
      it.fx = {}; delete it.mask; delete it.depth;
      motion.set(id, { state: 'fail' });
    }
    if (byId(id)) render();
  }
  const DRIFT_LABEL = [['', '없음'], ['petals', '🌸 꽃잎'], ['snow', '❄️ 눈'], ['fireflies', '✨ 반딧불'], ['rain', '🌧️ 비']];
  const TOOLS = [['flow', '🌊 흐름'], ['sway', '🌿 살랑임'], ['shimmer', '✨ 반짝임'], ['erase', '🧽 지우개']];
  const SIZES = [['thin', '가늘게', 0.035], ['mid', '보통', 0.065], ['thick', '굵게', 0.11]];
  function motionBox(it) {
    const m = motion.get(it.i), btn = (label) => '<button class="mini" data-auto="' + it.i + '">🪄 ' + label + '</button>';
    const words = '<div class="mprompt"><input data-prompt="' + it.i + '" maxlength="60" value="' + esc(it.prompt ?? '') + '" placeholder="몇 단어로 알려 주세요: 회색 하늘, 바다, 바람, 꽃잎 날림">'
      + '<button class="mini" data-auto="' + it.i + '">이 말로 다시 읽기</button></div>'
      + '<small class="mhelp">알아듣는 말: 하늘·구름·노을 / 바다·물·강·호수 / 바람·잎·풀·털 / 반짝·빛·별·금 / 입체 / 고요 · 날리는 것: 꽃잎·벚꽃, 눈 내림, 반딧불, 비</small>';
    const drift = '<label class="mdrift"><span>날리는 것</span><select data-drift="' + it.i + '">' + DRIFT_LABEL.map(([v, t]) => '<option value="' + v + '"' + ((it.drift ?? '') === v ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>';
    let body;
    if (m?.state === 'busy') body = '<p class="mbusy">그림을 읽는 중이에요… 처음 한 번은 입체 분석 AI를 내려받느라 30초~1분쯤 걸려요.</p>';
    else if (m?.state === 'done' || m?.state === 'none') {
      const keys = ['flow', 'sway', 'shimmer'].filter(k => m.found.includes(k) || m.areas[k] > 0.0005).concat(m.hasDepth ? ['depth'] : []);
      body = (m.words?.length ? '<p class="mwords">알아들은 말: ' + m.words.map(w => '<span class="chip">' + esc(w) + '</span>').join(' ') + '</p>' : '')
        + (m.state === 'none' ? '<p>' + (m.still ? '고요하게, <b>움직임 없이</b> 걸어요.' : '움직일 곳을 찾지 못해서 <b>움직임 없이</b> 걸어요. 아래 그림에 붓으로 칠하면 그곳이 움직여요.') + '</p>' : '')
        + '<div class="mrow"><div><canvas class="mprev" data-brush="' + it.i + '" title="붓으로 칠해서 고치기"></canvas>'
        + '<div class="mtools">' + TOOLS.map(([v, t]) => '<button class="mini' + (m.tool === v ? ' on' : '') + '" data-tool="' + v + '" data-for-tool="' + it.i + '">' + t + '</button>').join('')
        + '<span class="msep"></span>' + SIZES.map(([v, t]) => '<button class="mini' + (m.size === v ? ' on' : '') + '" data-size="' + v + '" data-for-tool="' + it.i + '">' + t + '</button>').join('') + '</div>'
        + '<small>그림 위를 붓으로 칠해서 움직일 곳을 고쳐요. 파랑 = 흐름, 초록 = 살랑임, 노랑 = 반짝임</small></div>'
        + '<div class="mlist">' + keys.map(k => '<label><span>' + FX_LABEL[k] + (k !== 'depth' ? ' <small>' + (Math.round(m.areas[k] * 1000) / 10) + '%</small>' : '') + '</span><select data-lv="' + k + '" data-for-lv="' + it.i + '">'
          + LV.map(([v, t]) => '<option value="' + v + '"' + (m.levels[k] === v ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>').join('')
        + drift + '</div></div>';
    }
    else if (m?.state === 'fail') body = '<p>그림을 읽지 못해서 <b>움직임 없이</b> 걸어요.</p>' + drift;
    else if (it.fx) {
      const on = [it.fx.flow && 'flow', it.fx.sway && 'sway', it.fx.shimmer && 'shimmer', it.fx.para && 'depth'].filter(Boolean);
      body = '<p>' + (on.length ? '저장된 움직임: ' + on.map(k => FX_LABEL[k]).join(', ') : '움직임 없이 걸려 있어요.') + ' <small>(붓으로 고치려면 "다시 만들기")</small></p>' + btn('다시 만들기') + drift;
    } else body = '<p>아직 자동 움직임이 없어요 (빛만 은은하게 스쳐요).</p>' + btn('움직임 자동 만들기');
    return '<div class="gmotion"><b>🪄 자동 움직임</b>' + words + body + '</div>';
  }
  /** After the brush or a level change: strengths, what's found, "해 보기", and the motion map file. */
  async function motionChanged(it, m, painted) {
    const M = await auto();
    if (painted) {
      m.areas = M.areasOf(m.mask); m.min = M.MANUAL_AREA;
      for (const k of ['flow', 'sway', 'shimmer']) if (m.areas[k] >= m.min[k] && m.levels[k] === 'off' && !m.found.includes(k)) m.levels[k] = 'mid';
      m.found = ['flow', 'sway', 'shimmer'].filter(k => m.areas[k] >= m.min[k]).concat(m.hasDepth ? ['depth'] : []);
      m.state = m.found.length ? 'done' : 'none'; m.still = false;
      it.mask = m.stem + '-m.png'; pics.set(it.mask, png(new Uint8ClampedArray(m.mask), m.w, m.h));
    }
    it.fx = M.fxFor(m.areas, m.levels, m.hasDepth, m.min);
    if (!it.how.trim() || M.isAutoHow(it.how)) { const t = M.howFor(m.found.filter(k => m.levels[k] !== 'off'), it.drift); it.how = t.how; it.hint = t.hint; }
  }


  // ---- clicks and typing ----
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || busy || uploading) return;
    const d = b.dataset;
    if ('exhibitionNew' in d) {
      if (busyMotion()) return;
      const id = 'e-' + crypto.randomUUID().slice(0, 12);
      const hall = { id: 'hall', name: '전시관', color: Object.keys(OPT.colors)[0] || 'moss', motion: 'still', note: '' };
      exhibitions.push({ id, name: '새 전시', listed: false, catalog: { halls: [hall], items: [] } });
      selectCatalog(id);
    } else if ('exhibitionRemove' in d) {
      if (busyMotion() || !confirm('이 전시와 링크를 삭제할까요?')) return;
      exhibitions = exhibitions.filter(entry => entry.id !== selectedExhibition);
      selectCatalog(null);
    } else if ('exhibitionCopy' in d) {
      await copyExhibitionLink(selectedExhibition);
      return;
    } else if (d.hup) moveHall(d.hup, -1);
    else if (d.hdown) moveHall(d.hdown, 1);
    else if (d.selectHall) {
      selectedHall = d.selectHall;
      open = null;
      render();
      box.querySelector('[data-select-hall="' + selectedHall + '"]').focus();
      return;
    }
    else if (d.hcolor) { setWallColor(hallBy(selectedHall), d.hcolor); return; }
    else if (d.hnew) {
      const used = new Set(halls.map(h => h.color)), color = Object.keys(OPT.colors).find(k => !used.has(k)) || Object.keys(OPT.colors)[0];
      let name = '새 관', k = 2; while (halls.some(h => h.name === name)) name = '새 관 ' + k++;
      const h = { id: newId(), name, color, motion: 'still', note: '' };
      halls.push(h); selectedHall = h.id;
    } else if (d.hcopy) {
      const src = hallBy(d.hcopy), h = { ...src, id: newId(), name: nextName(src.name) };
      halls.splice(halls.indexOf(src) + 1, 0, h); selectedHall = h.id;
    } else if (d.hdel) {
      if (holds(d.hdel) || halls.length <= 1) return;
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '정말 지울까요?'; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; b.textContent = '지우기'; } }, 3000); return; }
      halls = halls.filter(h => h.id !== d.hdel); if (selectedHall === d.hdel) selectedHall = halls[0].id;
    }
    else if (d.up) move(d.up, -1);
    else if (d.down) move(d.down, 1);
    else if (d.edit) open = open === +d.edit ? null : +d.edit;
    else if (d.hide) {
      const it = byId(d.hide);
      if (it.hidden && shown(it.room) >= slots(it.room)) { alertIn(b, '벽이 꽉 찼어요'); return; }
      it.hidden = !it.hidden;
    } else if (d.auto) { makeMotion(byId(d.auto)); return; }
    else if (d.forTool) { const m = motion.get(+d.forTool); if (d.tool) m.tool = d.tool; if (d.size) m.size = d.size; }
    else if (d.restore) { const it = byId(d.restore), was = base.find(x => x.i === it.i); delete it.image; delete it.orig; delete it.wall; delete it.thumb; delete it.mask; delete it.depth; delete it.fx; delete it.prompt; delete it.drift; motion.delete(it.i); if (was && !was.image) Object.assign(it, { w: was.w, h: was.h, how: was.how, hint: was.hint }); }
    else if (d.remove) {
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '정말 지울까요?'; return; }
      items = items.filter(x => x.i !== +d.remove); open = null;
    } else if (d.add) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/jpeg,image/png,image/webp';
      input.multiple = Boolean(selectedExhibition);
      const targetCatalog = activeCatalog;
      input.onchange = () => {
        if (targetCatalog === activeCatalog && !busy && !uploading) void addPictures(d.add, [...input.files], input.multiple);
      };
      input.click();
      return;
    } else return;
    render();
  });
  box.addEventListener('change', async e => {
    const t = e.target;
    if (busy || uploading) return;
    if ('exhibitionPicker' in t.dataset) {
      if (!busyMotion()) selectCatalog(t.value || null);
      render();
      return;
    }
    if ('exhibitionListed' in t.dataset) {
      selectedEntry().listed = t.checked;
      bar();
      return;
    }
    if (t.dataset.file) {
      const it = byId(t.dataset.file), file = t.files && t.files[0];
      if (!file) return;
      uploading = true;
      box.inert = true;
      bar();
      try {
        await putPicture(it, file);
      } catch (err) {
        alert(err.message);
        return;
      } finally {
        box.inert = false;
        uploading = false;
        render();
      }
      void makeMotion(it);
      return;
    }
    if (t.dataset.lv) {
      const it = byId(t.dataset.forLv), m = motion.get(it.i);
      m.levels[t.dataset.lv] = t.value;
      await motionChanged(it, m, false);
      render(); return;
    }
    if (t.dataset.drift !== undefined) {
      const it = byId(t.dataset.drift);
      if (t.value) it.drift = t.value; else delete it.drift;
      const m = motion.get(it.i), M = await auto();
      if (!it.how.trim() || M.isAutoHow(it.how)) { const on = m?.found ? m.found.filter(k => m.levels[k] !== 'off') : []; const x = M.howFor(on, it.drift); it.how = x.how; it.hint = x.hint; }
      render(); return;
    }
    // (hall fields are kept as they are typed; no redraw here, or a click right after typing a name would land on a redrawn page)
    if (t.dataset.h) return;
    if (t.dataset.f === 'room') {
      const it = byId(t.closest('.geditor').dataset.for);
      if (!it.hidden && shown(t.value) >= slots(t.value)) { alert(rooms().find(r => r[0] === t.value)[1] + '은 벽이 꽉 찼어요. 먼저 그림을 하나 내려 주세요.'); render(); return; }
      it.room = t.value; items = items.filter(x => x !== it).concat(it); selectedHall = t.value; render();
    }
  });
  box.addEventListener('input', e => {
    if (busy || uploading) return;
    const t = e.target;
    if ('exhibitionArtist' in t.dataset) {
      const exhibition = selectedEntry();
      if (t.value.trim()) exhibition.artist = t.value;
      else delete exhibition.artist;
      bar();
      return;
    }
    if ('exhibitionName' in t.dataset) {
      const exhibition = selectedEntry();
      exhibition.name = t.value;
      box.querySelector('[data-exhibition-picker]').selectedOptions[0].textContent = t.value;
      box.querySelector('[data-current-exhibition]').textContent = t.value || '새 전시';
      bar();
      return;
    }
    if ('wallColor' in t.dataset) { setWallColor(hallBy(selectedHall), t.value); return; }
    const hed = t.closest('.hedit');
    if (hed) {
      const h = hallBy(hed.dataset.hall);
      if (t.dataset.h === 'name' || t.dataset.h === 'note') h[t.dataset.h] = t.value;
      if (t.dataset.h === 'motion') h.motion = t.value;
      // Keep the panel and its navigation label in sync without replacing the focused input.
      if (t.dataset.h === 'name') {
        const label = t.value || '이름 없는 관';
        $('hall-heading').textContent = label;
        box.querySelector('[data-hall-label="' + h.id + '"]').textContent = label;
      }
      bar(); return;
    }
    if (t.dataset.prompt) { byId(t.dataset.prompt).prompt = t.value; bar(); return; }
    const ed = t.closest('.geditor'); if (!ed) return;
    const it = byId(ed.dataset.for);
    if (t.dataset.f && t.dataset.f !== 'room') it[t.dataset.f] = t.value;
    if (t.dataset.a) it.answers[+t.dataset.a] = t.value;
    bar();
  });
  // ---- the brush: paint on the preview to fix what moves ----
  let stroke = null;
  box.addEventListener('pointerdown', async e => {
    const c = e.target.closest('canvas[data-brush]'); if (!c) return;
    const it = byId(c.dataset.brush), m = motion.get(it.i); if (!m?.mask) return;
    e.preventDefault(); c.setPointerCapture?.(e.pointerId);
    stroke = { c, it, m, M: await auto() }; dab(e);
  });
  box.addEventListener('pointermove', e => { if (stroke) dab(e); });
  const endStroke = async () => { if (!stroke) return; const { it, m } = stroke; stroke = null; await motionChanged(it, m, true); render(); };
  box.addEventListener('pointerup', endStroke); box.addEventListener('pointercancel', endStroke);
  function dab(e) {
    const { c, m, M } = stroke, r = c.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width * m.w, y = (e.clientY - r.top) / r.height * m.h;
    M.brush(m.mask, m.w, m.h, x, y, Math.max(1.5, SIZES.find(s => s[0] === m.size)[2] * Math.max(m.w, m.h)), m.tool);
    drawPreview(c, m);
  }
  function alertIn(b, msg) { const old = b.textContent; b.textContent = msg; setTimeout(() => { b.textContent = old; }, 1800); }

  $('gundo').addEventListener('click', () => {
    if ($('gundo').dataset.armed !== '1') { $('gundo').dataset.armed = '1'; $('gundo').textContent = '정말 모두 되돌릴까요?'; setTimeout(() => { $('gundo').dataset.armed = ''; $('gundo').textContent = '모두 되돌리기'; }, 3000); return; }
    defaultCatalog = structuredClone(baseCatalog); exhibitions = structuredClone(baseExhibitions); selectCatalog(selectedExhibition); pics.clear(); $('gundo').dataset.armed = ''; $('gundo').textContent = '모두 되돌리기'; render();
  });
  $('gsave').addEventListener('click', async () => {
    if (busy || uploading) return;
    syncCatalog();
    const catalogs = [defaultCatalog, ...exhibitions.map(entry => entry.catalog)];
    const bad = catalogs.flatMap(catalog => catalog.halls).find(h => !h.name.trim());
    if (bad) { $('gmsg').textContent = '이름이 빈 관이 있어요.'; $('gmsg').className = 'bad'; return; }
    const emptyExhibition = exhibitions.find(entry => !entry.name.trim() || (entry.listed && !entry.catalog.items.some(item => !item.hidden)));
    if (emptyExhibition) { $('gmsg').textContent = '전시 이름을 쓰고, 공개할 전시에는 그림을 한 점 이상 걸어 주세요.'; $('gmsg').className = 'bad'; return; }
    const titles = hallChanges().concat(exhibitionsChanged() ? ['작가별 전시 설정'] : []).concat(items.filter(it => { const b = base.find(x => x.i === it.i); return !b || JSON.stringify(b) !== JSON.stringify(it); }).map(it => it.title));
    if (busyMotion()) { $('gmsg').textContent = '그림을 읽는 중이에요. 끝나면 저장해 주세요.'; $('gmsg').className = 'bad'; return; }
    const pictures = pendingPictures();
    if (uploadSize(pictures) > MAX_SAVE_SIZE) { $('gmsg').textContent = '새로 올린 사진이 한 번에 저장하기엔 너무 커요.'; $('gmsg').className = 'bad'; return; }
    busy = true; box.inert = true; bar(); $('gmsg').textContent = '저장하는 중…'; $('gmsg').className = '';
    try {
      const r = await fetch('/admin/api/gallery', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ gallery: { ...defaultCatalog, exhibitions }, pictures, version, summary: titles.join(', ') }) });
      const g = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(g.error || '저장하지 못했어요.');
      $('gmsg').innerHTML = '저장했어요. 2~5분 뒤 사이트에 반영돼요. <a href="' + esc(g.url) + '" target="_blank" rel="noopener">GitHub에서 보기</a>';
      $('gmsg').className = 'ok';
      await load(); busy = false; box.inert = false; bar();
    } catch (err) { $('gmsg').textContent = err.message; $('gmsg').className = 'bad'; busy = false; box.inert = false; bar(); }
  });
  window.addEventListener('beforeunload', e => { if (loaded && changed()) { e.preventDefault(); e.returnValue = ''; } });

  window.showGallery = () => { if (!loaded) load(); };
})();
