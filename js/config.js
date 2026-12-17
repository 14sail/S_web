// 共用設定：主題、預設網站內容

export const firebaseConfig = {
    apiKey: "AIzaSyAJ7F4RmMlx7M_TK9h_ivBokM4AkdBoQ6c",
    authDomain: "fir-web-gallery.firebaseapp.com",
    projectId: "fir-web-gallery",
    storageBucket: "fir-web-gallery.firebasestorage.app",
    messagingSenderId: "202553975102",
    appId: "1:202553975102:web:40ca5a8d599292f69d0c6f"
};

// 原本就有的攝影集，第一次登入時會匯入舊照片（firestore.rules 也有這個名稱，要改請一起改）
export const DEFAULT_SLUG = 'lyh___ty';
export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;

export const PRESETS = {
    paper: { bg: '#f8f8f8', text: '#1a1a1a', sub: '#6b6b6b', line: '#e0e0e0' },
    white: { bg: '#ffffff', text: '#111111', sub: '#666666', line: '#e6e6e6' },
    mist:  { bg: '#e9eef2', text: '#1d2a35', sub: '#556472', line: '#cdd7df' },
    sage:  { bg: '#e8ece4', text: '#232b22', sub: '#586255', line: '#cdd5c8' },
    rose:  { bg: '#f1e7e6', text: '#35211f', sub: '#765a57', line: '#dfcdca' },
    ink:   { bg: '#141414', text: '#f0f0f0', sub: '#a3a3a3', line: '#333333' },
    night: { bg: '#131b26', text: '#e8edf3', sub: '#9aa8b8', line: '#2b3848' }
};

export const GAPS = { tight: { name: '緊密', px: 8 }, normal: { name: '標準', px: 30 }, wide: { name: '寬鬆', px: 60 } };
export const LAYOUTS = { fit: { name: '依照片比例' }, grid: { name: '固定欄寬' } };
export const ALIGNS = { center: { name: '置中' }, left: { name: '靠左' } };

export const DEFAULT_THEME = { preset: 'paper', bg: '', accent: '', layout: 'fit', columns: 2, gap: 'normal', align: 'center' };
export const DEFAULT_CATEGORIES = [
    { id: 'life', name: 'Life' },
    { id: 'about', name: 'About' }
];
// lyh___ty 原本就有的分類
const LEGACY_CATEGORIES = [...DEFAULT_CATEGORIES, { id: 'camping', name: 'Camping' }];
export const MAX_CATEGORIES = 8;

// 接受 #e9eef2、e9eef2、#eef，其他一律回傳空字串
export function parseHex(value) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(value ?? '').trim());
    if (!m) return '';
    return '#' + (m[1].length === 3 ? [...m[1]].map(x => x + x).join('') : m[1]).toLowerCase();
}

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, amount) => '#' + channels(a).map((v, i) => Math.round(v + (channels(b)[i] - v) * amount).toString(16).padStart(2, '0')).join('');
function luminance(hex) {
    const [r, g, b] = channels(hex).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
}
export function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
    return (x + .05) / (y + .05);
}

// 目前的整組顏色。自訂底色時，自動算出看得清楚的文字和線條顏色
export function paletteOf(theme) {
    if (!theme.bg) return PRESETS[theme.preset];
    const bg = theme.bg;
    const best = (x, y) => contrast(bg, x) >= contrast(bg, y) ? x : y;
    let text = best('#1a1a1a', '#f0f0f0');
    if (contrast(bg, text) < 7) text = best('#000000', '#ffffff');
    let fade = .4;
    while (fade > 0 && contrast(bg, mix(text, bg, fade)) < 4.5) fade -= .05;
    return { bg, text, sub: mix(text, bg, Math.max(0, fade)), line: mix(bg, text, .14) };
}

const pick = (table, key, fallback) => Object.hasOwn(table, key) ? key : fallback;

// 資料庫的內容不一定可信，顯示前一律整理成合法的值
export function normalizeSite(raw = {}) {
    const t = raw.theme || {};
    const categories = (Array.isArray(raw.categories) ? raw.categories : [])
        .filter(c => c && typeof c.id === 'string' && typeof c.name === 'string')
        .slice(0, MAX_CATEGORIES)
        .map(c => ({ id: c.id, name: c.name }));
    return {
        title: String(raw.title || '未命名'),
        footer: String(raw.footer || ''),
        categories: categories.length ? categories : structuredClone(DEFAULT_CATEGORIES),
        theme: {
            preset: pick(PRESETS, t.preset, DEFAULT_THEME.preset),
            bg: parseHex(t.bg),
            accent: parseHex(t.accent),
            layout: pick(LAYOUTS, t.layout, DEFAULT_THEME.layout),
            columns: [1, 2, 3].includes(t.columns) ? t.columns : DEFAULT_THEME.columns,
            gap: pick(GAPS, t.gap, DEFAULT_THEME.gap),
            align: pick(ALIGNS, t.align, DEFAULT_THEME.align)
        }
    };
}

// 數字開頭的標題排前面、新到舊；其他標題照筆畫
export function compareTitles(a, b) {
    const aNum = /^\d/.test(a), bNum = /^\d/.test(b);
    if (aNum && bNum) return b.localeCompare(a, 'zh-TW', { numeric: true });
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a.localeCompare(b, 'zh-TW', { numeric: true });
}

// 把這個分頁的改動（before → after）套用到資料庫目前的照片上，
// 別的裝置剛加的照片會保留，別的裝置剛移除的也不會跑回來
export function mergePhotos(server, before, after) {
    const known = new Set(before.map(p => p.url));
    const wanted = new Set(after.map(p => p.url));
    const existing = new Set(server.map(p => p.url));
    return [
        ...after.filter(p => !known.has(p.url) || existing.has(p.url)),
        ...server.filter(p => !known.has(p.url) && !wanted.has(p.url))
    ];
}

// 把舊版「一張照片一筆」的資料整理成相簿
export function legacyToAlbums(photos) {
    const groups = new Map();
    for (const p of photos) {
        const category = String(p.category || '').toLowerCase();
        if (!LEGACY_CATEGORIES.some(c => c.id === category)) continue;
        const title = String(p.subtitle || 'Archive').slice(0, 100);
        const key = JSON.stringify([category, title]);
        if (!groups.has(key)) groups.set(key, { category, title, photos: [] });
        groups.get(key).photos.push({ url: p.url });
    }
    return [...groups.values()]
        .sort((a, b) => compareTitles(a.title, b.title))
        .map((album, order) => ({ ...album, order }));
}

export const LEGACY_SITE = {
    title: DEFAULT_SLUG,
    footer: '',
    categories: LEGACY_CATEGORIES,
    theme: DEFAULT_THEME
};
