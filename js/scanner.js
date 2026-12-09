/*
 * Fiş tarayıcı: görüntü ön işleme -> (Tesseract.js | Claude vision) -> ayrıştırma -> doğrulama.
 * Akıllı kısım: tek taramaya güvenmez. Toplam/KDV/adet kontrolleri tutmazsa farklı ön işlemeyle
 * yeniden okur, sonuçları oylayarak birleştirir, toplam okunamadıysa alt bölgeyi büyütüp ayrıca okur.
 */
(function (root) {
    'use strict';
    const P = root.ReceiptParser, C = root.PayCore;
    const TESS_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

    function loadScript(src) {
        return new Promise((res, rej) => {
            if (root.Tesseract) return res();
            const s = document.createElement('script');
            s.src = src; s.onload = res; s.onerror = () => rej(new Error('tesseract-load'));
            document.head.appendChild(s);
        });
    }

    async function loadBitmap(file) {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch (e) {
            return new Promise((res, rej) => {
                const img = new Image();
                img.onload = () => res(img); img.onerror = rej;
                img.src = URL.createObjectURL(file);
            });
        }
    }

    // ---------- Ön işleme ----------
    function drawScaled(src, targetW, crop) {
        const sw = crop ? crop.w : src.width, sh = crop ? crop.h : src.height;
        const scale = targetW / sw;
        const cv = document.createElement('canvas');
        cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale);
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        if (crop) ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, cv.width, cv.height);
        else ctx.drawImage(src, 0, 0, cv.width, cv.height);
        return cv;
    }

    function toGray(cv) {
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const img = ctx.getImageData(0, 0, cv.width, cv.height), d = img.data;
        const g = new Uint8ClampedArray(cv.width * cv.height);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
        return { ctx, img, g };
    }

    function write(ctx, img, g) {
        const d = img.data;
        for (let i = 0, j = 0; i < d.length; i += 4, j++) d[i] = d[i + 1] = d[i + 2] = g[j];
        ctx.putImageData(img, 0, 0);
    }

    /** Gri + kontrast germe (%1 - %99 persentil) */
    function enhance(cv) {
        const { ctx, img, g } = toGray(cv);
        const hist = new Uint32Array(256);
        g.forEach(v => hist[v]++);
        const n = g.length;
        let lo = 0, hi = 255, acc = 0;
        for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
        acc = 0;
        for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.01) { hi = i; break; } }
        const span = Math.max(1, hi - lo);
        for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, ((g[i] - lo) * 255) / span));
        write(ctx, img, g);
        return cv;
    }

    /** Uyarlanabilir eşik: buruşuk/gölgeli kağıtta yerel ortalamaya göre siyah-beyaz */
    function binarize(cv) {
        const { ctx, img, g } = toGray(cv);
        const w = cv.width, h = cv.height;
        const integral = new Float64Array((w + 1) * (h + 1));
        for (let y = 1; y <= h; y++) {
            let row = 0;
            for (let x = 1; x <= w; x++) {
                row += g[(y - 1) * w + (x - 1)];
                integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + row;
            }
        }
        const r = Math.max(8, Math.round(w / 40));
        const out = new Uint8ClampedArray(g.length);
        for (let y = 0; y < h; y++) {
            const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
            for (let x = 0; x < w; x++) {
                const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
                const sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
                const mean = sum / ((x1 - x0) * (y1 - y0));
                out[y * w + x] = g[y * w + x] < mean * 0.88 ? 0 : 255;
            }
        }
        write(ctx, img, out);
        return cv;
    }

    // ---------- OCR ----------
    async function makeWorker(onProgress) {
        await loadScript(TESS_SRC);
        const worker = await root.Tesseract.createWorker('tur', 1, {
            logger: m => { if (m.status === 'recognizing text' && onProgress) onProgress(m.progress); }
        });
        await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
        return worker;
    }

    function parseOcr(text) { return root.ReceiptLines.parse(text); }

    /** Toplam okunamadıysa: "TOP..." satırının olduğu bölgeyi 2x büyütüp tekrar oku */
    async function totalsPass(worker, bitmap, lastData) {
        const H = bitmap.height, W = bitmap.width;
        let y0 = H * 0.62;
        const line = lastData && lastData.lines && lastData.lines.find(l => /T[O0]P/i.test(l.text));
        if (line && lastData.imageHeight) y0 = Math.max(0, (line.bbox.y0 / lastData.imageHeight) * H - H * 0.03);
        const crop = { x: 0, y: y0, w: W, h: Math.min(H - y0, H * 0.28) };
        const cv = enhance(drawScaled(bitmap, Math.max(1400, W * 2), crop));
        const { data } = await worker.recognize(cv);
        const p = P.parse('X\n' + data.text);
        return { total: p.total, totalKdv: p.totalKdv };
    }

    /**
     * mode: 'fast' (1 geçiş) | 'normal' (gerekirse 2. geçiş) | 'precise' (3 geçiş + oylama)
     * onStatus({stage, progress})
     */
    async function scanImage(file, opts, onStatus) {
        opts = opts || {};
        const status = (stage, progress) => onStatus && onStatus({ stage, progress: progress || 0 });
        status('prepare');
        const bitmap = await loadBitmap(file);
        const W = bitmap.width;
        const baseW = Math.min(2000, Math.max(1500, W));

        status('engine');
        const worker = await makeWorker(p => status('read', p));
        const results = [];
        try {
            const passes = [
                () => enhance(drawScaled(bitmap, baseW)),
                () => enhance(drawScaled(bitmap, 1800, {x: bitmap.width * .08, y: bitmap.height * .18, w: bitmap.width * .83, h: bitmap.height * .70})),
                () => binarize(drawScaled(bitmap, baseW)),
                () => enhance(drawScaled(bitmap, Math.min(2600, baseW * 1.4)))
            ];
            const limit = opts.mode === 'fast' ? 1 : 4;
            let lastData = null, merged = null;
            for (let i = 0; i < limit; i++) {
                status('read', 0);
                await worker.setParameters({ tessedit_pageseg_mode: i === 3 ? '4' : '6', preserve_interword_spaces: '1' });
                const { data } = await worker.recognize(passes[i]());
                lastData = data;
                results.push(parseOcr(data.text));
                merged = root.ReceiptLines.choose(results);
                const v = P.validate(merged);
                // Yeterince güvenilirse erken çık: tüm doğrulamalar geçti
                if (i >= 1 && v.sumOk === true && v.flagged === 0 && !merged.unparsed.length) break;
                if (i === 0 && opts.mode !== 'fast') status('retry');
            }
            if (merged.total == null) {
                status('totals');
                try {
                    const t = await totalsPass(worker, bitmap, lastData);
                    if (t.total != null) merged.total = t.total;
                    if (t.totalKdv != null && merged.totalKdv == null) merged.totalKdv = t.totalKdv;
                } catch (e) { /* toplam bölgesi okunamazsa devam */ }
            }
            merged.source = 'ocr';
            merged.passes = results.length;
            return merged;
        } finally {
            worker.terminate().catch(() => {});
        }
    }

    // ---------- Claude vision (isteğe bağlı) ----------
    const AI_SYSTEM = `Sen bir Türk market fişi okuyucususun. Görüntüdeki fişi AYNEN okur ve JSON döndürürsün.
KESİN KURALLAR:
- Yalnızca fişte yazanı çıkar. Asla ürün, tutar, indirim uydurma. Okuyamadığın alan için null yaz.
- "2 ADET X 139,99 TL" gibi adet/kilo satırı, hemen ALTINDAKİ ürüne aittir.
- Ürün adını fişte yazdığı gibi yaz (kısaltmaları açma, yazım hatası düzeltme).
- Tutarlar KDV dahil satır tutarıdır (satırın sonundaki *işaretli sayı). Ondalık nokta ile yaz (ör. 279.98).
- kdv_orani, satırdaki % değeridir (ör. %5 -> 5).
- Sadece JSON döndür, başka metin yazma. Biçim:
{"merchant":str|null,"date":"YYYY-MM-DD"|null,"total":number|null,"total_kdv":number|null,
 "items":[{"name":str,"quantity":number,"unit_price":number|null,"line_total":number,"kdv_orani":number|null}]}`;

    async function imageToJpegBase64(file) {
        const bmp = await loadBitmap(file);
        const cv = drawScaled(bmp, Math.min(1600, bmp.width));
        return cv.toDataURL('image/jpeg', 0.85).split(',')[1];
    }

    async function scanWithAI(file, settings, onStatus) {
        onStatus && onStatus({ stage: 'ai', progress: 0 });
        const data = await imageToJpegBase64(file);
        const res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-api-key': settings.aiKey,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
                model: settings.aiModel || 'claude-sonnet-5-5',
                max_tokens: 4000,
                system: AI_SYSTEM,
                messages: [{ role: 'user', content: [
                    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
                    { type: 'text', text: 'Bu fişi JSON olarak oku.' }
                ] }]
            })
        });
        if (!res.ok) {
            let msg = res.status + '';
            try { msg = (await res.json()).error.message; } catch (e) { /* yoksay */ }
            throw new Error('ai:' + msg);
        }
        const body = await res.json();
        const text = body.content.filter(b => b.type === 'text').map(b => b.text).join('');
        const json = JSON.parse(text.replace(/```json|```/g, '').trim());
        const items = (json.items || []).filter(i => i && i.name && i.line_total != null).map(i => {
            const item = {
                raw: String(i.name).trim(), name: null, qty: Number(i.quantity) || 1,
                unit: i.unit_price != null ? C.parseMoney(Number(i.unit_price)) : null,
                unitLabel: '', weight: !Number.isInteger(Number(i.quantity) || 1),
                total: C.parseMoney(Number(i.line_total)), kdv: i.kdv_orani != null ? Number(i.kdv_orani) : null,
                flags: [], alt: null
            };
            if (item.unit != null && item.qty !== 1) P.reconcileQty(item, { unitConf: 'ok' });
            return item;
        });
        const parsed = {
            merchant: json.merchant || null, date: json.date || null, time: null, receiptNo: null,
            total: json.total != null ? C.parseMoney(Number(json.total)) : null,
            totalKdv: json.total_kdv != null ? C.parseMoney(Number(json.total_kdv)) : null,
            items, unparsed: [], source: 'ai'
        };
        return P.finalize(parsed);
    }

    root.ReceiptScanner = { scanImage, scanWithAI };
})(typeof self !== 'undefined' ? self : this);
