// 公開頁面：?u=名稱 顯示那個人的攝影集，沒有 ?u= 的首頁保持空白
import { DEFAULT_SLUG, SLUG_RE, LEGACY_SITE, legacyToAlbums } from './config.js';
import { createGallery } from './gallery.js';
import { h } from './dom.js';

const root = document.getElementById('app');
const params = new URLSearchParams(location.search);

const message = (text, ...more) => root.replaceChildren(h('main', { class: 'message' }, h('p', {}, text), ...more));

async function load() {
    const slug = params.get('u').toLowerCase();
    if (!SLUG_RE.test(slug)) return message('找不到這個攝影集，請確認網址。');
    try {
        const store = await import('./store.js');
        let site = null;
        try {
            site = await store.getSite(slug);
        } catch (error) {
            // 讀不到新資料時，lyh___ty 仍然可以用舊資料顯示
            if (slug !== DEFAULT_SLUG || error.code !== 'permission-denied') throw error;
        }
        if (site) createGallery(root).render(site, await store.getAlbums(slug));
        else if (slug === DEFAULT_SLUG) createGallery(root).render(LEGACY_SITE, legacyToAlbums(await store.getLegacyPhotos()));
        else message('找不到這個攝影集，請確認網址。');
    } catch (error) {
        console.error('載入失敗：', error);
        message('照片載入失敗，請檢查網路後再試一次。',
            h('button', { type: 'button', class: 'retry', onclick: () => location.reload() }, '重新載入'));
    }
}

if (params.has('preview') && parent !== window) {
    // 後台的即時預覽：資料由後台傳進來，不讀資料庫
    const gallery = createGallery(root);
    addEventListener('message', e => {
        if (e.origin !== location.origin || e.source !== parent || e.data?.type !== 'preview') return;
        // 編輯單一相簿時，預覽只顯示那一本
        if (e.data.category) history.replaceState(null, '', '#' + encodeURIComponent(e.data.category));
        gallery.render(e.data.site, e.data.albums);
    });
    parent.postMessage({ type: 'preview-ready' }, location.origin);
} else if (params.get('u')) {
    message('載入中…');
    load();
}
