// 壓縮照片並上傳到 ImgBB。之後要換圖片空間，只需要改這個檔案
const MAX_EDGE = 2400;
const QUALITY = 0.86;

async function compress(file) {
    let bitmap;
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
        throw new Error('瀏覽器讀不了這個格式，請先轉成 JPG');
    }
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    // PNG 的透明處補白，否則轉成 JPG 會變黑
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
    if (!blob) throw new Error('照片壓縮失敗');
    return { blob, w: canvas.width, h: canvas.height };
}

// 重新輸出的 JPG 不含 EXIF，照片的拍攝地點不會跟著公開
export async function uploadPhoto(file, key) {
    const { blob, w, h } = await compress(file);
    // 圖片空間忙線或限制次數時，等一下再試
    for (const wait of [3000, 10000, 0]) {
        try {
            return { url: await send(blob, key), w, h };
        } catch (error) {
            if (!error.retry || !wait) throw error;
            await new Promise(resolve => setTimeout(resolve, wait));
        }
    }
}

async function send(blob, key) {
    const retry = text => Object.assign(new Error(text), { retry: true });
    const form = new FormData();
    form.append('image', blob, 'photo.jpg');
    let response, data;
    try {
        response = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(key)}`, {
            method: 'POST', body: form, signal: AbortSignal.timeout(120000)
        });
        data = await response.json();
    } catch {
        throw retry('連線中斷或逾時');
    }
    if (data.success) return data.data.url;
    const reason = data.error?.message || `圖片空間回應錯誤 ${response.status}`;
    throw response.status === 429 || response.status >= 500 || /rate limit/i.test(reason) ? retry(reason) : new Error(reason);
}

// 舊照片沒有記錄尺寸，載入一次量出來。最多等 40 秒，量不到的略過（網站顯示時仍會自動調整）
export async function measurePhotos(photos, onProgress) {
    const queue = [...photos];
    const deadline = Date.now() + 40000;
    let done = 0;
    const measure = photo => new Promise(resolve => {
        const img = new Image();
        const finish = () => { clearTimeout(timer); img.onload = img.onerror = null; resolve(); };
        const timer = setTimeout(() => { finish(); img.src = ''; }, Math.min(10000, Math.max(0, deadline - Date.now())));
        img.onload = () => { photo.w = img.naturalWidth; photo.h = img.naturalHeight; finish(); };
        img.onerror = finish;
        img.src = photo.url;
    });
    await Promise.all(Array.from({ length: 6 }, async () => {
        while (queue.length && Date.now() < deadline) {
            await measure(queue.shift());
            onProgress(++done, photos.length);
        }
    }));
}
