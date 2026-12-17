// 依照片比例排版：同一排高度相同、左右對齊，橫的直的都不裁切

const LANDSCAPE = 1.5;

// ratios：每張的寬/高；columns：一排大約放幾張橫式照片
// 回傳 [{ from, to, fill }]，fill 是這一排占的寬度比例（最後一排照片不夠時不硬撐滿）
export function packRows(ratios, columns) {
    const target = columns * LANDSCAPE;
    const most = columns === 1 ? 2 : columns + 2; // 一排最多幾張，全是直式時才會用到
    const n = ratios.length;
    const best = Array(n + 1).fill(Infinity);
    const prev = Array(n + 1).fill(0);
    best[0] = 0;
    for (let to = 1; to <= n; to++) {
        let sum = 0;
        for (let from = to - 1; from >= 0 && to - from <= most; from--) {
            sum += ratios[from];
            const off = Math.log(sum / target);
            // 最後一排比較短沒關係，其他排要盡量剛好
            const cost = best[from] + off * off * (to === n && off < 0 ? .4 : 1);
            if (cost < best[to]) { best[to] = cost; prev[to] = from; }
        }
    }
    const rows = [];
    for (let to = n; to > 0; to = prev[to]) {
        const from = prev[to];
        const sum = ratios.slice(from, to).reduce((a, b) => a + b, 0);
        rows.unshift({ from, to, fill: to === n && sum < target * .75 ? sum / target : 1 });
    }
    return rows;
}
