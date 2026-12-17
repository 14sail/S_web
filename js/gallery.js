// 把一個網站的資料畫成攝影集。正式頁面和後台預覽共用
import { GAPS, normalizeSite, paletteOf } from './config.js';
import { h, icon } from './dom.js';
import { packRows } from './layout.js';

export function applyTheme(theme) {
    const colors = paletteOf(theme);
    const root = document.documentElement;
    const vars = {
        '--bg': colors.bg, '--text': colors.text, '--sub': colors.sub, '--line': colors.line,
        '--accent': theme.accent || colors.text,
        '--cols': theme.columns, '--gap': GAPS[theme.gap].px + 'px'
    };
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    root.dataset.align = theme.align;
    root.dataset.cols = theme.columns;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors.bg);
}

const safePhotos = album => (Array.isArray(album.photos) ? album.photos : [])
    .filter(p => p && typeof p.url === 'string' && /^(https|blob):/.test(p.url));

const narrow = matchMedia('(max-width: 700px)');
const medium = matchMedia('(max-width: 1024px)');
let arrangers = [];
for (const query of [narrow, medium]) query.addEventListener('change', () => arrangers.forEach(run => run()));

// 載過的照片記住比例，重畫時不會再跳動
const knownRatios = new Map();

function photoGrid(photos, links) {
    const theme = currentTheme;
    const box = h('div', { class: theme.layout === 'fit' ? 'rows' : 'grid' });
    const ratioOf = p => p.w > 0 && p.h > 0 ? p.w / p.h : knownRatios.get(p.url) || 0;
    let queued = false;
    const later = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; arrange(); });
    };
    const items = photos.map((p, i) => {
        const img = h('img', {
            // loading 要在 src 前面，Safari 和 Firefox 才會延後載入
            loading: links[i].at < 2 ? 'eager' : 'lazy', decoding: 'async', width: p.w || null, height: p.h || null, alt: '',
            onload: () => {
                if (ratioOf(p) || !img.naturalWidth) return;
                knownRatios.set(p.url, img.naturalWidth / img.naturalHeight);
                if (theme.layout === 'fit') later();
            },
            src: p.url
        });
        return h('button', { class: 'photo', type: 'button', 'aria-label': links[i].label, onclick: links[i].open }, img);
    });
    function arrange() {
        const columns = narrow.matches ? 1 : medium.matches ? Math.min(2, theme.columns) : theme.columns;
        // 太極端的比例（長條、全景）收斂一點，避免整排過高或過扁
        const ratios = photos.map(p => Math.min(3, Math.max(.5, ratioOf(p) || 1.5)));
        items.forEach((item, i) => { item.style.flexGrow = ratios[i] * 100; item.style.aspectRatio = ratios[i]; });
        const focused = document.activeElement;
        box.replaceChildren(...packRows(ratios, columns).map(row =>
            h('div', { class: 'row', style: `width:${(row.fill * 100).toFixed(2)}%` }, items.slice(row.from, row.to))));
        if (items.includes(focused)) focused.focus({ preventScroll: true });
    }
    if (theme.layout === 'fit') { arrange(); arrangers.push(arrange); } else box.append(...items);
    return box;
}

let currentTheme;
export function createGallery(root) {
    let site, albums = [], current = null;
    const lightbox = createLightbox();

    function currentFromHash() {
        let id = '';
        try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* 不完整的網址，顯示第一個分類 */ }
        return site.categories.find(c => c.id === id) || site.categories[0];
    }

    function draw() {
        current = currentFromHash();
        currentTheme = site.theme;
        arrangers = [];
        const shown = albums
            .filter(a => a.category === current.id)
            .map(a => ({ title: String(a.title || ''), photos: safePhotos(a) }))
            .filter(a => a.photos.length);
        const all = shown.flatMap(a => a.photos.map((p, i) => ({ url: p.url, alt: `${a.title}，第 ${i + 1} 張` })));
        let index = 0;

        root.replaceChildren(
            h('header', { class: 'site-header' }, h('h1', {}, site.title)),
            h('nav', { class: 'site-nav', 'aria-label': '分類' },
                site.categories.map(c => h('a', {
                    href: '#' + encodeURIComponent(c.id),
                    'aria-current': c === current ? 'page' : null
                }, c.name))),
            h('main', { id: 'main', tabindex: '-1' },
                shown.length ? shown.map(album => h('section', { class: 'album' },
                    h('h2', {}, album.title),
                    photoGrid(album.photos, album.photos.map(() => {
                        const at = index++;
                        return { at, label: `放大${all[at].alt}`, open: () => lightbox.open(all, at) };
                    }))
                )) : h('p', { class: 'message' }, '這個分類還沒有照片')),
            h('footer', {}, site.footer)
        );
    }

    addEventListener('hashchange', () => {
        if (!site) return;
        draw();
        const nav = root.querySelector('.site-nav');
        // 已經捲過導覽列時，回到新分類的開頭
        if (nav.getBoundingClientRect().top <= 0) scrollTo(0, root.querySelector('.site-header').offsetHeight);
        root.querySelector('main').focus({ preventScroll: true });
    });

    return {
        render(rawSite, rawAlbums) {
            site = normalizeSite(rawSite);
            albums = [...rawAlbums].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            document.title = site.title;
            applyTheme(site.theme);
            const y = scrollY;
            draw();
            scrollTo(0, y);
        }
    };
}

function createLightbox() {
    let items = [], at = 0, touchX = null;
    const img = h('img', { alt: '' });
    const count = h('span', { class: 'count', 'aria-live': 'polite' });
    const go = step => {
        at = (at + step + items.length) % items.length;
        img.src = items[at].url;
        img.alt = items[at].alt;
        count.textContent = `${at + 1} / ${items.length}`;
        // 先載入下一張
        if (items.length > 1) new Image().src = items[(at + 1) % items.length].url;
    };
    const dialog = h('dialog', {
        class: 'lightbox', 'aria-label': '照片檢視',
        onclick: e => { if (e.target === dialog) dialog.close(); },
        onclose: () => { document.documentElement.classList.remove('locked'); img.removeAttribute('src'); },
        onkeydown: e => {
            if (e.key === 'ArrowRight') go(1);
            if (e.key === 'ArrowLeft') go(-1);
        },
        ontouchstart: e => { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; },
        ontouchend: e => {
            if (touchX === null) return;
            const moved = e.changedTouches[0].clientX - touchX;
            if (Math.abs(moved) > 50) go(moved < 0 ? 1 : -1);
            touchX = null;
        }
    },
        img,
        h('div', { class: 'lightbox-bar' },
            h('button', { type: 'button', 'aria-label': '上一張', onclick: () => go(-1) }, icon('left')),
            count,
            h('button', { type: 'button', 'aria-label': '下一張', onclick: () => go(1) }, icon('right')),
            h('button', { type: 'button', 'aria-label': '關閉', class: 'lightbox-close', onclick: () => dialog.close() }, icon('close'))));
    document.body.append(dialog);
    return {
        open(list, index) {
            items = list; at = index;
            go(0);
            document.documentElement.classList.add('locked');
            dialog.showModal();
        }
    };
}
