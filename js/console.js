// 攝影集控制台。資料存取由外面傳進來：正式版用 store.js，試看版用記憶體
import {
    DEFAULT_SLUG, SLUG_RE, PRESETS, GAPS, ALIGNS, LAYOUTS, LEGACY_SITE, DEFAULT_CATEGORIES, DEFAULT_THEME, MAX_CATEGORIES,
    normalizeSite, legacyToAlbums, paletteOf, parseHex
} from './config.js';
import { h, icon } from './dom.js';

export function startConsole({ store, uploadPhoto, measurePhotos, note = '' }) {

const app = document.getElementById('app');
const TABS = { albums: '相簿', look: '外觀', settings: '設定' };
const MAX_PHOTOS = 500;
const wide = matchMedia('(min-width: 821px)');
const copyOf = value => structuredClone(value);
const state = {};
const reset = user => Object.assign(state, {
    user, invite: null, slug: null, saved: null, draft: null, albums: [],
    tab: 'albums', albumId: null, mode: 'edit', phone: !wide.matches, picked: new Set(), upload: null
});
reset(null);

const dirty = () => !!state.saved && JSON.stringify(state.saved) !== JSON.stringify(state.draft);
const uploading = () => !!state.upload?.active;
const inCategory = id => state.albums.filter(a => a.category === id).sort((a, b) => a.order - b.order);
const current = () => state.albums.find(a => a.id === state.albumId);
const siteUrl = slug => new URL(slug === DEFAULT_SLUG ? './' : `./?u=${slug}`, location.href).href;

let page, saveSlot, frame, frameReady = false, pending = 0;

addEventListener('beforeunload', e => { if (dirty() || uploading() || pending) e.preventDefault(); });

/* ---------- 提示與確認 ---------- */

let timer;
function toast(text, undo) {
    clearTimeout(timer);
    const box = document.getElementById('toast');
    box.replaceChildren(h('div', {}, text, undo && h('button', { type: 'button', onclick: () => { box.replaceChildren(); undo(); } }, '復原')));
    timer = setTimeout(() => box.replaceChildren(), undo ? 8000 : 4000);
}

function ask(title, text, yes) {
    return new Promise(resolve => {
        const dialog = h('dialog', { 'aria-labelledby': 'ask', onclose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); } },
            h('form', { method: 'dialog' }, h('h2', { id: 'ask' }, title), h('p', {}, text),
                h('div', { class: 'split' }, h('button', { value: 'no', autofocus: true }, '取消'), h('button', { class: 'solid', value: 'yes' }, yes))));
        document.body.append(dialog);
        dialog.showModal();
    });
}

function explain(error) {
    console.error(error);
    if (error.code === 'permission-denied') return '沒有權限，請重新整理後再試。';
    if (error.code === 'unavailable') return '連不上網路，請稍後再試。';
    return `發生錯誤，請再試一次。（${error.code || error.message}）`;
}

// 寫入一個一個來，順序才不會亂。離線時 Firestore 會一直等，所以先擋下來
let queue = Promise.resolve();
function write(task) {
    pending++;
    const run = queue.then(() => {
        if (!navigator.onLine) throw Object.assign(new Error('offline'), { code: 'unavailable' });
        return task();
    });
    queue = run.catch(() => {}).finally(() => { pending--; });
    return run;
}

// 畫面已經先改了，寫入失敗時重新讀取，避免畫面和實際內容不同
async function writeAlbums(task) {
    const { user, slug } = state;
    try {
        await write(task);
        return true;
    } catch (error) {
        const reason = explain(error);
        if (state.user !== user) return false;
        try {
            const albums = await loadAlbums(slug);
            if (state.user !== user) return false;
            state.albums = albums;
            state.picked.clear();
            render();
        } catch { /* 連讀取都失敗時，保留畫面和下面的提示 */ }
        toast('沒有儲存成功。' + reason);
        return false;
    }
}

const loadAlbums = async slug => (await store.getAlbums(slug)).map(a => ({ ...a, photos: a.photos || [], order: a.order ?? 0 }));

/* ---------- 登入與第一次使用 ---------- */

function message(title, text, ...more) {
    page = null;
    app.replaceChildren(h('main', { class: 'gate' }, h('h1', {}, title), h('p', { role: 'status' }, text), ...more));
}

const logoutButton = () => h('button', {
    type: 'button', class: 'link', onclick: async () => {
        // 先讓排隊中的變更寫完，最多等 5 秒
        await Promise.race([queue, new Promise(resolve => setTimeout(resolve, 5000))]);
        if ((dirty() || uploading() || pending) && !await ask('確定登出？', '還沒儲存的變更和進行中的上傳會遺失。', '登出')) return;
        await store.logout();
    }
}, '登出');

function showLogin() {
    if (/Line\/|Instagram|FBAN|FBAV/i.test(navigator.userAgent)) {
        return message('攝影集', '請改用 Chrome 或 Safari 開啟這個頁面。LINE、IG、FB 的內建瀏覽器無法使用 Google 登入。');
    }
    const error = h('p', { class: 'field-error', role: 'alert' });
    message('攝影集', '登入後管理你的照片和網站。', h('button', {
        type: 'button', class: 'solid', onclick: async () => {
            error.textContent = '';
            try { await store.login(); } catch (e) {
                if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) return;
                error.textContent = e.code === 'auth/popup-blocked' ? '登入視窗被瀏覽器擋住了，請允許彈出視窗後再試。' : explain(e);
            }
        }
    }, '使用 Google 帳號登入'), error);
}

async function onUser(user) {
    reset(user);
    if (!user) return showLogin();
    const still = () => state.user === user;
    message('攝影集', '載入中…');
    try {
        const invite = await store.getInvite(user.email);
        if (!still()) return;
        if (!invite) return message('還沒有權限', `${user.email} 不在邀請名單裡。請把這個 email 傳給網站的管理員，加入後再重新整理這一頁。`, logoutButton());
        state.invite = invite;
        const slug = await store.getMySlug(user.uid);
        if (!still()) return;
        if (slug) return await open(slug);
        // 原本那本攝影集的主人，直接沿用名稱和照片
        if (invite.slug === DEFAULT_SLUG) {
            message(LEGACY_SITE.title, '正在讀取原本的照片…');
            const albums = legacyToAlbums(await store.getLegacyPhotos());
            if (!still()) return;
            const status = app.querySelector('.gate p');
            await measurePhotos(albums.flatMap(a => a.photos), (done, total) => { status.textContent = `正在整理原本的照片，${done} / ${total}`; });
            if (!still()) return;
            // 網站和相簿一起寫入，中途離開也不會讓首頁變空白。舊資料不會動
            await store.createSite(user.uid, DEFAULT_SLUG, normalizeSite(LEGACY_SITE), albums);
            return still() && await open(DEFAULT_SLUG);
        }
        showSetup();
    } catch (error) {
        if (still()) message('載入失敗', explain(error), h('div', { class: 'split' },
            h('button', { type: 'button', class: 'solid', onclick: () => location.reload() }, '重新載入'), logoutButton()));
    }
}

function showSetup() {
    const title = h('input', { class: 'text', id: 'title', type: 'text', maxlength: 60 });
    const slug = h('input', {
        class: 'text', id: 'slug', type: 'text', maxlength: 30, autocapitalize: 'none', spellcheck: 'false', 'aria-describedby': 'slug-url',
        oninput: () => { slug.value = slug.value.toLowerCase(); showUrl(); }
    });
    const url = h('p', { class: 'note', id: 'slug-url' });
    const showUrl = () => { url.textContent = slug.value ? siteUrl(slug.value) : '會成為網址的最後一段，例如 ?u=ming'; };
    const error = h('p', { class: 'field-error', role: 'alert' });
    const submit = h('button', { class: 'solid' }, '建立攝影集');
    const fail = (text, input) => { error.textContent = text; input?.focus(); };
    showUrl();
    message('建立攝影集', '網址名稱建立後不能改，其他都可以之後再調整。', h('form', {
        onsubmit: async e => {
            e.preventDefault();
            error.textContent = '';
            const name = title.value.trim();
            if (!name) return fail('請輸入網站名稱。', title);
            if (!SLUG_RE.test(slug.value)) return fail('網址名稱要 3 到 30 個字，只能用英文、數字、- 和 _，開頭和結尾要是英文或數字。', slug);
            const user = state.user;
            submit.disabled = true;
            try {
                if (slug.value === DEFAULT_SLUG || await store.getSite(slug.value)) return fail('這個網址名稱有人用了，請換一個。', slug);
                await store.createSite(user.uid, slug.value, normalizeSite({ title: name, categories: copyOf(DEFAULT_CATEGORIES), theme: DEFAULT_THEME }));
                if (state.user === user) await open(slug.value);
            } catch (err) { fail(explain(err)); } finally { submit.disabled = false; }
        }
    },
        h('div', { class: 'gate-field' }, h('label', { for: 'title' }, '網站名稱'), title),
        h('div', { class: 'gate-field' }, h('label', { for: 'slug' }, '網址名稱'), slug, url),
        h('div', { class: 'split' }, submit, logoutButton()), error));
    title.focus();
}

async function open(slug) {
    const user = state.user;
    const [site, albums] = await Promise.all([store.getSite(slug), loadAlbums(slug)]);
    if (state.user !== user) return;
    state.slug = slug;
    state.saved = normalizeSite(site);
    state.draft = copyOf(state.saved);
    state.albums = albums;
    route();
}

/* ---------- 網址與骨架 ---------- */

// 每一頁都有自己的網址，瀏覽器的上一頁可以用
function route() {
    if (!state.saved) return;
    const [tab, id] = location.hash.slice(1).split('/');
    state.tab = Object.hasOwn(TABS, tab) ? tab : 'albums';
    state.albumId = state.albums.some(a => a.id === id) ? id : null;
    state.picked.clear();
    render();
    scrollTo(0, 0);
}
addEventListener('popstate', route);
function go(tab, id) {
    history.pushState(null, '', '#' + tab + (id ? '/' + id : ''));
    route();
}
wide.addEventListener('change', () => { if (page) render(); });

function render() {
    const key = document.activeElement?.dataset?.k;
    const listTop = page?.querySelector('.list')?.scrollTop;
    frameReady = false;
    frame = null;
    // 電腦版右邊不留空，沒有指定時打開第一本
    if (state.tab === 'albums' && !state.albumId && wide.matches) state.albumId = state.saved.categories.flatMap(c => inCategory(c.id))[0]?.id || null;
    const views = { albums: albumsView, look: lookView, settings: settingsView };
    page = h('main', { class: `page ${state.tab}-page${state.albumId ? ' opened' : ''}` }, views[state.tab]());
    saveSlot = h('div');
    app.replaceChildren(h('div', { class: 'shell' },
        h('header', { class: 'rail' },
            h('h1', {}, state.saved.title),
            h('nav', { 'aria-label': '控制台' }, Object.entries(TABS).map(([id, name]) => h('button', {
                type: 'button', 'data-k': id, 'aria-current': id === state.tab ? 'page' : null, onclick: () => go(id)
            }, name))),
            h('div', { class: 'rail-foot' },
                h('a', { class: 'link', href: siteUrl(state.slug), target: '_blank', rel: 'noopener' }, '查看網站'),
                logoutButton(), h('p', { class: 'note' }, note || state.user.email))),
        page), saveSlot);
    renderSave();
    if (listTop) page.querySelector('.list')?.scrollTo(0, listTop);
    if (key) app.querySelector(`[data-k="${CSS.escape(key)}"]:not(:disabled)`)?.focus({ preventScroll: true });
}

function renderSave() {
    saveSlot.replaceChildren(...(dirty() ? [h('div', { class: 'save' }, '有變更還沒儲存',
        h('button', { type: 'button', onclick: () => { state.draft = copyOf(state.saved); render(); } }, '還原'),
        h('button', { type: 'button', class: 'solid', onclick: save }, '儲存'))] : []));
}

async function save(e) {
    const next = copyOf(state.draft);
    next.title = next.title.trim();
    next.footer = next.footer.trim();
    for (const c of next.categories) c.name = c.name.trim();
    if (!next.title || next.categories.some(c => !c.name)) {
        if (state.tab !== 'settings') go('settings');
        [...page.querySelectorAll('input[required]')].find(i => !i.value.trim())?.focus();
        return toast('網站名稱和分類名稱不能空白。');
    }
    if (state.albums.some(a => !next.categories.some(c => c.id === a.category))) return toast('有相簿還在要移除的分類裡，請先移走。');
    const { user, slug } = state;
    const button = e.currentTarget;
    const before = JSON.stringify(state.draft);
    button.disabled = true;
    try {
        await write(() => store.saveSite(slug, next));
        if (state.user !== user) return;
        state.saved = next;
        // 等待期間如果又改了別的，保留那些變更
        if (JSON.stringify(state.draft) === before) state.draft = copyOf(next);
        render();
        toast('已儲存，網站更新了。');
    } catch (error) {
        button.disabled = false;
        toast('沒有儲存成功。' + explain(error));
    }
}

function edit(change) { change(state.draft); renderSave(); sendPreview(); }

/* ---------- 預覽（相簿和外觀共用） ---------- */

const toggle = (name, pressed, onclick) => h('button', { type: 'button', 'data-k': 't-' + name, 'aria-pressed': String(pressed), onclick }, name);

function preview() {
    frame = h('iframe', { src: 'index.html?preview', title: '網站預覽' });
    const screen = h('div', { class: 'screen' }, frame);
    // 電腦版用 1280px 排版再縮小，才會和真正的網站一樣
    const fit = () => {
        const { clientWidth: w, clientHeight: t } = screen;
        const width = state.phone ? Math.min(390, w) : Math.max(1280, w);
        const scale = Math.min(1, w / width);
        Object.assign(screen.firstChild.style, { width: width + 'px', height: t / scale + 'px', transform: scale < 1 ? `scale(${scale})` : 'none' });
    };
    new ResizeObserver(fit).observe(screen);
    const set = phone => e => {
        state.phone = phone;
        fit();
        for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
    };
    return { screen, sizes: h('div', { class: 'words' }, toggle('電腦', !state.phone, set(false)), toggle('手機', state.phone, set(true))) };
}

addEventListener('message', e => {
    if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow || e.data?.type !== 'preview-ready') return;
    frameReady = true;
    sendPreview();
});
function sendPreview() {
    if (!frameReady) return;
    const album = state.tab === 'albums' && current();
    frame.contentWindow?.postMessage({
        type: 'preview', site: state.draft, albums: album ? [album] : state.albums, category: album ? album.category : null
    }, location.origin);
}

/* ---------- 相簿：左邊清單，右邊內容 ---------- */

// 記住照片比例，重畫時版面才不會跳
const ratios = new Map();
function picture(photo) {
    const ratio = photo.w && photo.h ? photo.w / photo.h : ratios.get(photo.url);
    return h('img', {
        loading: 'lazy', decoding: 'async', draggable: 'false', alt: '', style: ratio ? `aspect-ratio:${ratio}` : null,
        onload: e => ratios.set(photo.url, e.target.naturalWidth / e.target.naturalHeight),
        src: photo.url
    });
}

function albumsView() {
    const album = current();
    return [
        h('section', { class: 'list', 'aria-label': '所有相簿' },
            h('div', { class: 'list-head' }, h('h2', {}, '相簿'), h('button', { type: 'button', class: 'link', 'data-k': 'new', onclick: newAlbum }, '新增')),
            state.saved.categories.map(c => {
                const list = inCategory(c.id);
                return h('div', { class: 'chapter' }, h('h3', {}, c.name), list.length ? list.map((a, i) => {
                    const here = a === album;
                    return h('div', { class: here ? 'entry here' : 'entry' },
                        h('button', { type: 'button', class: 'entry-open', 'data-k': 'a' + a.id, 'aria-current': here ? 'true' : null, onclick: () => go('albums', a.id) },
                            a.photos[0] ? picture(a.photos[0]) : h('span', { class: 'blank' }),
                            h('span', { class: 'entry-title' }, a.title, h('small', {}, `${a.photos.length} 張`))),
                        here && list.length > 1 ? h('div', { class: 'entry-order' },
                            h('button', { type: 'button', class: 'square', 'data-k': 'up', disabled: i === 0, 'aria-label': `${a.title} 上移`, onclick: () => swap(list, i, -1) }, icon('up')),
                            h('button', { type: 'button', class: 'square', 'data-k': 'down', disabled: i === list.length - 1, 'aria-label': `${a.title} 下移`, onclick: () => swap(list, i, 1) }, icon('down'))) : null);
                }) : h('p', { class: 'empty' }, '還沒有相簿'));
            })),
        h('section', { class: state.mode === 'preview' && album ? 'detail stage' : 'detail', 'aria-label': album?.title || '相簿內容' },
            album ? detail(album) : h('p', { class: 'sheet-empty' }, '新增一本相簿，就可以開始放照片'))
    ];
}

function swap(list, i, step) {
    const order = [...list];
    [order[i], order[i + step]] = [order[i + step], order[i]];
    // 重新編號這一組，從原本最小的號碼開始
    const start = Math.min(...list.map(a => a.order));
    order.forEach((a, n) => { a.order = start + n; });
    render();
    const { slug } = state;
    const changes = order.map(a => ({ id: a.id, order: a.order }));
    writeAlbums(() => store.saveOrder(slug, changes));
}

async function newAlbum(e) {
    const button = e.currentTarget;
    button.disabled = true;
    const { user, slug } = state;
    try {
        const album = {
            title: '未命名', category: current()?.category || state.saved.categories[0].id, photos: [],
            order: Math.min(0, ...state.albums.map(a => a.order)) - 1
        };
        const id = await write(() => store.addAlbum(slug, { ...album }));
        if (state.user !== user) return;
        album.id = id;
        state.albums.push(album);
        state.mode = 'edit';
        go('albums', album.id);
        page.querySelector('.album-title').select();
    } catch (error) {
        button.disabled = false;
        toast('沒有新增成功。' + explain(error));
    }
}

function patch(album, change) {
    Object.assign(album, change);
    render();
    const { slug } = state;
    const data = copyOf(change);
    return writeAlbums(() => store.saveAlbum(slug, album.id, data));
}

function changePhotos(album, after) {
    const before = album.photos;
    album.photos = after;
    render();
    const { slug } = state;
    return writeAlbums(async () => {
        const merged = await store.savePhotos(slug, album.id, before, after);
        // 別的裝置也改過這本相簿時，顯示合併後的結果。後面還有變更在排隊就先不動
        const same = merged.length === after.length && merged.every((p, i) => p.url === after[i].url);
        if (same || pending > 1 || current() !== album) return;
        const mine = new Map(album.photos.map(p => [p.url, p]));
        album.photos = merged.map(p => mine.get(p.url) || p);
        render();
    });
}

function detail(album) {
    const modes = h('div', { class: 'words' },
        toggle('編輯', state.mode === 'edit', () => { state.mode = 'edit'; render(); }),
        toggle('預覽', state.mode === 'preview', () => { state.mode = 'preview'; state.picked.clear(); render(); scrollTo(0, 0); }));
    const back = h('button', { type: 'button', class: 'back', onclick: () => go('albums') }, icon('left'), '所有相簿');
    if (state.mode === 'preview') {
        const { screen, sizes } = preview();
        return [back, h('div', { class: 'detail-bar' }, modes, sizes), screen];
    }

    const locked = uploading();
    const title = h('input', {
        class: 'album-title', type: 'text', maxlength: 100, 'data-k': 'title', 'aria-label': '相簿標題', value: album.title,
        onkeydown: e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) title.blur(); },
        onchange: () => {
            const value = title.value.trim();
            if (!value || value === album.title) { title.value = album.title; return; }
            // 不重畫整頁：這時使用者可能正按著別的按鈕，重畫會讓那一下沒反應
            album.title = value;
            page.querySelector('.here .entry-title').firstChild.data = value;
            const { slug } = state;
            writeAlbums(() => store.saveAlbum(slug, album.id, { title: value }));
        }
    });
    const category = h('select', { 'data-k': 'category', onchange: () => patch(album, { category: category.value }) },
        state.saved.categories.map(c => h('option', { value: c.id }, c.name)));
    category.value = album.category;
    const file = h('input', { class: 'file', type: 'file', accept: 'image/*', multiple: true, tabindex: '-1', 'aria-hidden': 'true', onchange: () => upload(album, [...file.files]) });
    const fromDisk = e => e.dataTransfer.types.includes('Files');
    const area = h('div', {
        class: 'drop',
        ondragover: e => { if (fromDisk(e)) { e.preventDefault(); area.classList.add('dropping'); } },
        ondragleave: e => { if (!area.contains(e.relatedTarget)) area.classList.remove('dropping'); },
        ondrop: e => { if (fromDisk(e)) { e.preventDefault(); area.classList.remove('dropping'); upload(album, [...e.dataTransfer.files]); } }
    },
        areaContent(album));

    return [
        back,
        h('div', { class: 'detail-bar' }, modes, file, h('button', { type: 'button', class: 'solid add', disabled: locked, onclick: () => file.click() }, locked ? '上傳中…' : '加入照片')),
        title,
        h('div', { class: 'album-meta' },
            h('label', { class: 'inline-select' }, h('span', { class: 'note' }, '分類'), category),
            h('span', { class: 'note' }, h('span', { class: 'count' }, `${album.photos.length} 張。`), `點選照片可以移除或換順序${matchMedia('(hover: hover)').matches ? '，也可以直接拖曳' : ''}`)),
        area,
        h('div', { class: 'album-end' }, h('button', { type: 'button', class: 'link remove', disabled: locked, onclick: () => removeAlbum(album) }, '刪除這本相簿')),
        state.picked.size && !locked ? tray(album) : null
    ];
}

const areaContent = album => [
    uploadStatus(album),
    album.photos.length
        ? h('ol', { class: 'sheet' }, album.photos.map((p, i) => photoFrame(album, p, i, uploading())))
        : h('p', { class: 'sheet-empty' }, '把照片拖進來，或按「加入照片」')
].filter(Boolean);

// 上傳期間只更新照片和按鈕，正在輸入的標題不會被打斷
function refreshAlbum() {
    const album = state.tab === 'albums' && state.mode === 'edit' && current();
    const area = page?.querySelector('.drop');
    if (!album || !area) return;
    const locked = uploading();
    area.replaceChildren(...areaContent(album));
    const add = page.querySelector('.add');
    add.disabled = page.querySelector('.remove').disabled = locked;
    add.textContent = locked ? '上傳中…' : '加入照片';
    page.querySelector('.here small').textContent = `${album.photos.length} 張`;
    page.querySelector('.count').textContent = `${album.photos.length} 張。`;
}

let dragged = null;
function photoFrame(album, photo, i, locked) {
    const clear = () => li.classList.remove('before', 'after');
    // 往後拖會放在目標後面，往前拖會放在目標前面，第一張和最後一張都到得了
    const forward = () => album.photos.indexOf(dragged) < i;
    const li = h('li', {
        class: 'frame', draggable: locked ? 'false' : 'true',
        ondragstart: e => { dragged = photo; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); },
        ondragend: () => { dragged = null; },
        ondragover: e => { if (dragged) { e.preventDefault(); if (dragged !== photo) li.classList.add(forward() ? 'after' : 'before'); } },
        ondragleave: clear,
        ondrop: e => {
            if (!dragged) return;
            e.preventDefault();
            clear();
            const moving = dragged, offset = forward() ? 1 : 0;
            dragged = null;
            if (moving === photo) return;
            const rest = album.photos.filter(p => p !== moving);
            rest.splice(rest.indexOf(photo) + offset, 0, moving);
            changePhotos(album, rest);
        }
    }, h('button', {
        type: 'button', disabled: locked, 'data-k': photo.url, 'aria-pressed': String(state.picked.has(photo)), 'aria-label': `第 ${i + 1} 張`,
        onclick: () => { if (!state.picked.delete(photo)) state.picked.add(photo); render(); }
    }, picture(photo), h('span', { class: 'no' }, i + 1)));
    return li;
}

function tray(album) {
    const picked = state.picked;
    const first = album.photos.findIndex(p => picked.has(p));
    const last = album.photos.findLastIndex(p => picked.has(p));
    const shift = step => {
        const list = [...album.photos];
        const order = [...list.keys()];
        if (step > 0) order.reverse();
        for (const i of order) if (picked.has(list[i]) && list[i + step] && !picked.has(list[i + step])) [list[i], list[i + step]] = [list[i + step], list[i]];
        changePhotos(album, list);
    };
    return h('div', { class: 'tray', role: 'region', 'aria-label': '選取的照片' },
        h('strong', {}, `已選 ${picked.size} 張`),
        h('button', { type: 'button', 'data-k': 'before', disabled: first === 0, onclick: () => shift(-1) }, '往前'),
        h('button', { type: 'button', 'data-k': 'after', disabled: last === album.photos.length - 1, onclick: () => shift(1) }, '往後'),
        h('button', { type: 'button', onclick: () => removePhotos(album) }, '移除'),
        h('button', { type: 'button', onclick: () => { picked.clear(); render(); } }, '取消選取'));
}

async function removePhotos(album) {
    const before = album.photos;
    const n = state.picked.size;
    const left = before.filter(p => !state.picked.has(p));
    state.picked.clear();
    if (!await changePhotos(album, left)) return;
    toast(`已移除 ${n} 張。`, () => {
        const now = state.albums.find(a => a.id === album.id);
        if (!now || uploading()) return toast('現在無法復原，請等上傳結束。');
        const kept = new Set(before.map(p => p.url));
        changePhotos(now, [...before, ...now.photos.filter(p => !kept.has(p.url))]);
    });
}

async function removeAlbum(album) {
    const inside = album.photos.length ? `裡面的 ${album.photos.length} 張照片會從網站消失，` : '';
    if (!await ask(`刪除「${album.title}」？`, `${inside}這個動作無法復原。`, '刪除')) return;
    const { user, slug } = state;
    try {
        await write(() => store.deleteAlbum(slug, album.id));
        if (state.user !== user) return;
        state.albums = state.albums.filter(a => a.id !== album.id);
        go('albums');
        toast('已刪除相簿。');
    } catch (error) { toast('沒有刪除成功。' + explain(error)); }
}

/* ---------- 上傳 ---------- */

function uploadStatus(album) {
    const up = state.upload;
    if (!up || up.albumId !== album.id) return null;
    if (up.active) return h('div', { class: 'progress' },
        h('p', {}, `正在上傳第 ${Math.min(up.done + 1, up.total)} 張，共 ${up.total} 張。請先不要關閉這一頁`),
        h('progress', { max: up.total, value: up.done, 'aria-label': '上傳進度' }));
    if (!up.failed.length) return null;
    return h('div', { class: 'progress', role: 'alert' },
        h('p', { class: 'field-error' }, `${up.failed.length} 張沒有上傳成功`),
        h('ul', {}, up.failed.map(f => h('li', {}, `${f.file.name}：${f.reason}`))),
        h('button', { type: 'button', class: 'link', onclick: () => upload(album, up.failed.map(f => f.file)) }, '重新上傳這些照片'));
}

async function upload(album, files) {
    files = files.filter(f => f.type.startsWith('image/') || /\.hei[cf]$/i.test(f.name));
    if (!files.length || uploading()) return;
    if (album.photos.length + files.length > MAX_PHOTOS) return toast(`一本相簿最多 ${MAX_PHOTOS} 張，請分成幾本。`);
    const { user, slug } = state;
    const still = () => state.user === user;
    const up = state.upload = { albumId: album.id, active: true, done: 0, total: files.length, failed: [] };
    const refresh = () => { if (still()) refreshAlbum(); };
    state.picked.clear();
    page.querySelector('.tray')?.remove();
    refresh();
    try {
        const key = await store.getUploadKey();
        if (!key) throw new Error('還沒設定上傳金鑰，請聯絡網站的管理員');
        for (const file of files) {
            if (!still()) return;
            try {
                const photo = await uploadPhoto(file, key);
                if (!still()) return;
                await write(() => store.addPhoto(slug, album.id, photo));
                const now = state.albums.find(a => a.id === album.id);
                if (now) now.photos = [...now.photos, photo];
            } catch (error) {
                console.error(file.name, error);
                up.failed.push({ file, reason: { 'permission-denied': '沒有權限', unavailable: '連不上網路' }[error.code] || error.message });
            }
            up.done++;
            refresh();
        }
    } catch (error) {
        up.failed = files.map(file => ({ file, reason: error.message }));
    } finally {
        up.active = false;
        if (still()) {
            refresh();
            const ok = up.total - up.failed.length;
            toast(up.failed.length ? `上傳了 ${ok} 張，${up.failed.length} 張失敗。` : `${ok} 張照片已上傳。`);
        }
    }
}

/* ---------- 外觀 ---------- */

const radios = (cls, name, options, value, pick) => h('div', { class: cls }, options.map(o => h('label', { title: o.title },
    h('input', { type: 'radio', name, value: o.value, checked: o.value === value, 'aria-label': o.title || null, onchange: () => edit(d => pick(d.theme, o)) }),
    h('span', { style: o.style }, o.label))));
const named = table => Object.entries(table).map(([value, o]) => ({ value, label: o.name }));

function lookView() {
    const t = state.draft.theme;
    const base = () => paletteOf(state.draft.theme);
    const accent = h('input', { type: 'color', id: 'accent', value: t.accent || base().text, oninput: () => { edit(d => { d.theme.accent = accent.value; }); follows.disabled = false; } });
    const follows = h('button', { type: 'button', class: 'link', disabled: !t.accent, onclick: () => { edit(d => { d.theme.accent = ''; }); accent.value = base().text; follows.disabled = true; } }, '跟著底色');
    const hexError = h('p', { class: 'field-error', id: 'hex-error', role: 'alert' });
    const hex = h('input', {
        class: 'text', id: 'hex', type: 'text', maxlength: 7, spellcheck: 'false', autocapitalize: 'none', 'aria-describedby': 'hex-error', value: base().bg,
        oninput: () => { hexError.textContent = ''; if (hex.value.trim().replace('#', '').length === 6 && parseHex(hex.value)) paint(parseHex(hex.value)); },
        onchange: () => {
            const value = parseHex(hex.value);
            if (!value) { hexError.textContent = '請輸入色碼，例如 #e9eef2'; return; }
            hex.value = value;
            paint(value);
        }
    });
    const picker = h('input', { type: 'color', 'aria-label': '用調色盤選底色', value: base().bg, oninput: () => { hexError.textContent = ''; hex.value = picker.value; paint(picker.value); } });
    // 選建議色或自訂色後，讓其他控制項跟上
    const follow = () => { picker.value = base().bg; if (!state.draft.theme.accent) accent.value = base().text; };
    const paint = value => {
        const preset = Object.keys(PRESETS).find(k => PRESETS[k].bg === value);
        edit(d => { d.theme.bg = preset ? '' : value; if (preset) d.theme.preset = preset; });
        for (const radio of page.querySelectorAll('input[name=preset]')) radio.checked = radio.value === preset;
        follow();
    };
    const { screen, sizes } = preview();
    return [
        h('section', { class: 'list' }, h('div', { class: 'list-head' }, h('h2', {}, '外觀')),
            h('fieldset', {}, h('legend', {}, '底色'),
                radios('papers', 'preset', Object.entries(PRESETS).map(([value, p]) => ({ value, title: p.bg, label: '', style: `background:${p.bg};color:${p.text}` })), t.bg ? null : t.preset,
                    (theme, o) => { theme.preset = o.value; theme.bg = ''; hexError.textContent = ''; hex.value = o.title; follow(); }),
                h('div', { class: 'custom' }, h('label', { for: 'hex' }, '自訂'), hex, picker), hexError),
            h('fieldset', {}, h('legend', {}, '排版'), radios('words', 'layout', named(LAYOUTS), t.layout, (theme, o) => { theme.layout = o.value; })),
            h('fieldset', {}, h('legend', {}, '每排照片（電腦）'), radios('words', 'columns', [1, 2, 3].map(n => ({ value: n, label: `${n} 張` })), t.columns, (theme, o) => { theme.columns = o.value; }),
                h('p', { class: 'note' }, '依照片比例排版時，直式照片一排會多放幾張')),
            h('fieldset', {}, h('legend', {}, '照片間距'), radios('words', 'gap', named(GAPS), t.gap, (theme, o) => { theme.gap = o.value; })),
            h('fieldset', {}, h('legend', {}, '標題位置'), radios('words', 'align', named(ALIGNS), t.align, (theme, o) => { theme.align = o.value; })),
            h('fieldset', {}, h('legend', {}, '分類底線的顏色'), h('div', { class: 'accent' }, accent, follows))),
        h('section', { class: 'detail stage', 'aria-label': '預覽' }, h('div', { class: 'detail-bar' }, h('span', {}), sizes), screen)
    ];
}

/* ---------- 設定 ---------- */

function settingsView() {
    const d = state.draft;
    const url = siteUrl(state.slug);
    const move = (i, step) => { const c = d.categories; [c[i], c[i + step]] = [c[i + step], c[i]]; render(); };
    return [
        h('div', { class: 'list-head' }, h('h2', {}, '設定')),
        h('div', { class: 'sheet-form' },
            h('div', { class: 'line' }, h('label', { for: 'title' }, '網站名稱'), h('input', { class: 'text', id: 'title', type: 'text', required: true, maxlength: 60, value: d.title, oninput: e => edit(x => { x.title = e.target.value; }) })),
            h('div', { class: 'line' }, h('span', {}, '網址'), h('div', { class: 'split' }, h('span', {}, url), h('button', {
                type: 'button', class: 'link', onclick: async () => {
                    try { await navigator.clipboard.writeText(url); toast('已複製。'); } catch { toast('無法自動複製，請手動選取。'); }
                }
            }, '複製'))),
            h('div', { class: 'line' }, h('span', {}, '分類'), h('div', {},
                d.categories.map((c, i) => h('div', { class: 'split' },
                    h('input', { class: 'text', type: 'text', required: true, maxlength: 20, 'data-k': 'c' + c.id, 'aria-label': `第 ${i + 1} 個分類`, value: c.name, oninput: e => edit(x => { x.categories[i].name = e.target.value; }) }),
                    h('button', { type: 'button', class: 'square', 'data-k': 'cu' + c.id, disabled: i === 0, 'aria-label': `${c.name} 上移`, onclick: () => move(i, -1) }, icon('up')),
                    h('button', { type: 'button', class: 'square', 'data-k': 'cd' + c.id, disabled: i === d.categories.length - 1, 'aria-label': `${c.name} 下移`, onclick: () => move(i, 1) }, icon('down')),
                    h('button', {
                        type: 'button', class: 'square', disabled: d.categories.length === 1, 'aria-label': `移除 ${c.name}`, onclick: () => {
                            const used = state.albums.filter(a => a.category === c.id).length;
                            if (used) return toast(`「${c.name}」裡還有 ${used} 本相簿，請先移走。`);
                            d.categories.splice(i, 1);
                            render();
                        }
                    }, icon('close')))),
                h('button', {
                    type: 'button', class: 'link', disabled: d.categories.length >= MAX_CATEGORIES, onclick: () => {
                        const id = 'c' + crypto.randomUUID().slice(0, 8);
                        d.categories.push({ id, name: '' });
                        render();
                        page.querySelector(`[data-k="c${id}"]`).focus();
                    }
                }, '新增分類'))),
            h('div', { class: 'line' }, h('label', { for: 'footer' }, '頁尾文字'), h('input', { class: 'text', id: 'footer', type: 'text', maxlength: 120, value: d.footer, oninput: e => edit(x => { x.footer = e.target.value; }) })))
    ];
}

/* ---------- 開始 ---------- */

store.onUser(onUser).catch(error => message('載入失敗', explain(error)));

}
