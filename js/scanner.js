/*
 * Fiş tarayıcı: otomatik fiş kağıdı tespiti -> aydınlatma düzeltme (arka plan bölme) ->
 * uzun/uzak fişler için örtüşmeli şerit (tile) tarama -> çoklu geçiş mutabakatı ve doğrulama.
 */
(function (root) {
    'use strict';
    const P = root.ReceiptParser, C = root.PayCore;
    const TESS_BASES = ['https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist', 'https://unpkg.com/tesseract.js@5.1.1/dist'];
    const MAX_PIXELS = 4200000, MAX_SIDE = 4096, PAD = 24;

    function scanError(code, cause) { const e = new Error(code); e.code = code; e.cause = cause; return e; }
    function deadline(p, ms, code) {
        let timer;
        return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(scanError(code)), ms); })]).finally(() => clearTimeout(timer));
    }

    const HEIC_CDNS = [
        'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js',
        'https://unpkg.com/heic2any@0.0.4/dist/heic2any.min.js'
    ];

    function loadExternalScript(src, globalName) {
        return new Promise((res, rej) => {
            if (root[globalName]) return res();
            const s = document.createElement('script');
            const timer = setTimeout(() => { s.remove(); rej(scanError('engine-load')); }, 15000);
            s.src = src;
            s.onload = () => { clearTimeout(timer); res(); };
            s.onerror = () => { clearTimeout(timer); s.remove(); rej(scanError('engine-load')); };
            document.head.appendChild(s);
        });
    }

    function loadScript(src) { return loadExternalScript(src, 'Tesseract'); }

    async function decodeHeicBlob(file) {
        for (const url of HEIC_CDNS) {
            try {
                await loadExternalScript(url, 'heic2any');
                if (typeof root.heic2any === 'function') {
                    const out = await deadline(root.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 }), 30000, 'image-decode');
                    return Array.isArray(out) ? out[0] : out;
                }
            } catch (e) { /* try next CDN */ }
        }
        throw scanError('image-decode');
    }

    async function decodeStandardImage(blob) {
        try { if (typeof createImageBitmap === 'function') return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
        catch (e) { /* fallback to Image */ }
        return deadline(new Promise((res, rej) => {
            const img = new Image(), url = URL.createObjectURL(blob);
            img.onload = () => { URL.revokeObjectURL(url); res(img); };
            img.onerror = () => { URL.revokeObjectURL(url); rej(scanError('image-decode')); };
            img.src = url;
        }), 15000, 'image-decode');
    }

    async function loadBitmap(file) {
        if (typeof root.__nodeLoadBitmap === 'function') return root.__nodeLoadBitmap(file);
        try {
            return await decodeStandardImage(file);
        } catch (err) {
            const isHeic = /\.(heic|heif)$/i.test((file && file.name) || '') || /heic|heif/i.test((file && file.type) || '');
            if (!isHeic) throw err;
            const jpegBlob = await decodeHeicBlob(file);
            const bmp = await decodeStandardImage(jpegBlob);
            try { bmp._previewBlob = jpegBlob; } catch (e) { /* immutable ImageBitmap fallback */ }
            return bmp;
        }
    }

    // ---------- Otomatik fiş kağıdı bölgesi tespiti ----------
    function detectReceiptCrop(src) {
        const W0 = src.width, H0 = src.height;
        const full = { x: 0, y: 0, w: W0, h: H0, aspect: H0 / Math.max(1, W0) };
        const ws = 240, hs = Math.max(80, Math.round(H0 * ws / Math.max(1, W0)));
        const cv = document.createElement('canvas');
        cv.width = ws; cv.height = hs;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return full;
        ctx.drawImage(src, 0, 0, ws, hs);
        const d = ctx.getImageData(0, 0, ws, hs).data;
        cv.width = 0; cv.height = 0;

        const n = ws * hs;
        const L = new Float32Array(n);
        const sat = new Uint8Array(n);
        const skin = new Int16Array(n);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            L[j] = (r * 299 + g * 587 + b * 114) / 1000;
            sat[j] = Math.max(r, g, b) - Math.min(r, g, b);
            skin[j] = r - b;
        }

        const R_INK = 6;
        const bgL = new Float32Array(n);
        for (let y = 0; y < hs; y++) {
            const row = y * ws;
            for (let x = 0; x < ws; x++) {
                let mx = 0;
                const a = Math.max(0, x - R_INK), b = Math.min(ws - 1, x + R_INK);
                for (let k = a; k <= b; k++) if (L[row + k] > mx) mx = L[row + k];
                bgL[row + x] = mx;
            }
        }

        const cVals = [];
        for (let y = Math.floor(hs * 0.2); y < Math.floor(hs * 0.8); y++) {
            const row = y * ws;
            for (let x = Math.floor(ws * 0.25); x < Math.floor(ws * 0.75); x++) {
                if (sat[row + x] < 60 && skin[row + x] < 55) cVals.push(bgL[row + x]);
            }
        }
        cVals.sort((a, b) => a - b);
        const refPaper = cVals.length ? cVals[Math.floor(cVals.length * 0.75)] : 180;
        const hiRes = (W0 * H0) > 2000000;
        const paperThr = hiRes ? Math.max(105, refPaper * 0.72) : Math.max(102, refPaper * 0.70);
        const inkThr = hiRes ? 30 : 18, dxThr = hiRes ? 16 : 14;

        const isPaper = new Uint8Array(n);
        const isText = new Uint8Array(n);
        const colRaw = new Float32Array(ws);
        for (let y = 2; y < hs - 2; y++) {
            const row = y * ws;
            for (let x = 2; x < ws - 2; x++) {
                const idx = row + x;
                if (bgL[idx] >= paperThr && sat[idx] < 62 && skin[idx] < 55) {
                    isPaper[idx] = 1;
                    const ink = bgL[idx] - L[idx];
                    const dx = Math.abs(L[idx + 1] - L[idx - 1]);
                    if (ink > inkThr && (!hiRes || L[idx] < bgL[idx] * 0.82) && dx > dxThr) {
                        isText[idx] = 1;
                        colRaw[x] += 1;
                    }
                }
            }
        }

        let bestSpine = ws >> 1, bestSpVal = -1;
        for (let x = Math.floor(ws * 0.2); x < Math.floor(ws * 0.8); x++) {
            let pCnt = 0, tCnt = 0;
            for (let y = Math.floor(hs * 0.15); y < Math.floor(hs * 0.85); y++) pCnt += isPaper[y * ws + x];
            for (let k = Math.max(0, x - 12); k <= Math.min(ws - 1, x + 12); k++) tCnt += colRaw[k];
            const val = pCnt * 2 + tCnt;
            if (val > bestSpVal) { bestSpVal = val; bestSpine = x; }
        }

        const colConn = new Float32Array(ws);
        const paperColCnt = new Uint16Array(ws);
        let validRows = 0;
        for (let y = 4; y < hs - 4; y++) {
            const row = y * ws;
            if (!isPaper[row + bestSpine]) continue;
            let xL = bestSpine, misses = 0;
            for (let x = bestSpine; x >= 0; x--) {
                if (isPaper[row + x]) { xL = x; misses = 0; }
                else if (++misses > 2) break;
            }
            let xR = bestSpine; misses = 0;
            for (let x = bestSpine; x < ws; x++) {
                if (isPaper[row + x]) { xR = x; misses = 0; }
                else if (++misses > 2) break;
            }
            if (xR - xL < Math.floor(ws * 0.15)) continue;
            validRows++;
            for (let x = xL; x <= xR; x++) {
                if (isPaper[row + x]) paperColCnt[x]++;
                if (isText[row + x]) colConn[x] += 1;
            }
        }
        if (validRows < 10) return full;

        const minPaperRows = validRows * (hiRes ? 0.40 : 0.38);
        const smoothCol = new Float32Array(ws);
        let peak = 0;
        for (let x = 0; x < ws; x++) {
            if (paperColCnt[x] < minPaperRows) continue;
            const a = Math.max(0, x - 3), b = Math.min(ws - 1, x + 3);
            let s = 0;
            for (let k = a; k <= b; k++) s += colConn[k];
            smoothCol[x] = s / (b - a + 1);
            if (smoothCol[x] > peak) peak = smoothCol[x];
        }
        if (peak < 2) return full;

        // First estimate aspect at 0.14*peak to distinguish tall distant strips from close-up curved receipts
        let estX0 = -1, estX1 = -1;
        for (let x = 0; x < ws; x++) {
            if (smoothCol[x] >= Math.max(1.8, peak * 0.14)) { if (estX0 < 0) estX0 = x; estX1 = x; }
        }
        if (estX0 < 0) return full;
        let estY0 = -1, estY1 = -1;
        for (let y = 2; y < hs - 2; y++) {
            let cnt = 0;
            for (let x = estX0; x <= estX1; x++) cnt += isText[y * ws + x];
            if (cnt >= 2) { if (estY0 < 0) estY0 = y; estY1 = y; }
        }
        const estAspect = (estY1 >= estY0 ? (estY1 - estY0 + 1) : hs) / Math.max(1, estX1 - estX0 + 1);
        const isTallStrip = estAspect > 2.20;

        const thr = isTallStrip ? Math.max(1.8, peak * (hiRes ? 0.08 : 0.14)) : Math.max(1.6, peak * 0.075);
        let cx0 = -1, cx1 = -1;
        for (let x = 0; x < ws; x++) {
            if (smoothCol[x] >= thr) { if (cx0 < 0) cx0 = x; cx1 = x; }
        }
        if (cx0 < 0) return full;

        let ry0 = -1, ry1 = -1, tRowCount = 0;
        for (let y = 2; y < hs - 2; y++) {
            const row = y * ws;
            let cnt = 0;
            for (let x = cx0; x <= cx1; x++) cnt += isText[row + x];
            if (cnt >= 2) { if (ry0 < 0) ry0 = y; ry1 = y; tRowCount++; }
        }
        if (tRowCount < 4) { ry0 = 0; ry1 = hs - 1; }

        if (!isTallStrip && !hiRes) {
            const rawSpan = Math.max(20, cx1 - cx0 + 1);
            const maxPaperExtend = Math.max(2, Math.round(rawSpan * 0.06));
            for (let step = 0; step < maxPaperExtend && cx1 + 1 < ws && paperColCnt[cx1 + 1] >= validRows * 0.42; step++) cx1++;
        }

        const bw = Math.max(20, cx1 - cx0 + 1), bh = Math.max(20, ry1 - ry0 + 1);
        const rawAspect = (ry1 - ry0 + 1) / Math.max(1, cx1 - cx0 + 1);
        const padL = rawAspect > 2.25 ? Math.max(4, Math.round(bw * 0.050)) : Math.max(7, Math.round(bw * 0.095));
        const padR = rawAspect > 2.25 ? Math.max(5, Math.round(bw * 0.065)) : Math.max(10, Math.round(bw * 0.135));
        const padYTop = Math.max(6, Math.round(bh * 0.055));
        const padYBot = Math.max(6, Math.round(bh * 0.05));
        const fx0 = Math.max(0, cx0 - padL) / ws, fx1 = Math.min(ws, cx1 + 1 + padR) / ws;
        const fy0 = Math.max(0, ry0 - padYTop) / hs, fy1 = Math.min(hs, ry1 + 1 + padYBot) / hs;
        const rx = Math.round(fx0 * W0), ry = Math.round(fy0 * H0);
        const rw = Math.max(32, Math.min(W0 - rx, Math.round((fx1 - fx0) * W0)));
        const rh = Math.max(32, Math.min(H0 - ry, Math.round((fy1 - fy0) * H0)));
        return { x: rx, y: ry, w: rw, h: rh, aspect: rh / rw };
    }

    // ---------- Ön işleme (aydınlatma düzeltme + keskinleştirme + kenar temizleme) ----------
    function preSharpenSource(src, crop, amt) {
        const sw = crop ? crop.w : src.width, sh = crop ? crop.h : src.height;
        const sc = document.createElement('canvas');
        sc.width = sw; sc.height = sh;
        const sctx = sc.getContext('2d', { willReadFrequently: true });
        if (!sctx) return null;
        if (crop) sctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, sw, sh);
        else sctx.drawImage(src, 0, 0, sw, sh);
        const img = sctx.getImageData(0, 0, sw, sh), d = img.data;
        const copy = new Uint8ClampedArray(d);
        for (let y = 1; y < sh - 1; y++) {
            for (let x = 1; x < sw - 1; x++) {
                const i = (y * sw + x) * 4;
                for (let c = 0; c < 3; c++) {
                    const blur = (
                        copy[((y - 1) * sw + x - 1) * 4 + c] + copy[((y - 1) * sw + x) * 4 + c] * 2 + copy[((y - 1) * sw + x + 1) * 4 + c] +
                        copy[(y * sw + x - 1) * 4 + c] * 2 + copy[i + c] * 4 + copy[(y * sw + x + 1) * 4 + c] * 2 +
                        copy[((y + 1) * sw + x - 1) * 4 + c] + copy[((y + 1) * sw + x) * 4 + c] * 2 + copy[((y + 1) * sw + x + 1) * 4 + c]
                    ) / 16;
                    const v = copy[i + c] + amt * (copy[i + c] - blur);
                    d[i + c] = v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
                }
            }
        }
        sctx.putImageData(img, 0, 0);
        return sc;
    }

    function drawScaled(src, targetW, crop, withPad, preSharpAmt) {
        const sw = crop ? crop.w : src.width, sh = crop ? crop.h : src.height;
        const scale = Math.min(targetW / sw, (MAX_SIDE - 64) / Math.max(sw, sh), Math.sqrt(MAX_PIXELS / (sw * sh)));
        const nw = Math.max(16, Math.round(sw * scale)), nh = Math.max(16, Math.round(sh * scale));
        const pad = withPad ? PAD : 0;
        const cv = document.createElement('canvas');
        cv.width = nw + pad * 2; cv.height = nh + pad * 2;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw scanError('image-memory');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cv.width, cv.height);
        let pre = null;
        if (preSharpAmt > 0 && scale > 1.7 && sw * sh <= 900000) pre = preSharpenSource(src, crop, preSharpAmt);
        try {
            if (pre) ctx.drawImage(pre, 0, 0, sw, sh, pad, pad, nw, nh);
            else if (crop) ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, pad, pad, nw, nh);
            else ctx.drawImage(src, 0, 0, src.width, src.height, pad, pad, nw, nh);
        } finally { if (pre) { pre.width = 0; pre.height = 0; } }
        cv._scale = scale; cv._pad = pad; cv._nw = nw; cv._nh = nh;
        return cv;
    }

    /** Gri + persentil kontrast germe (renkli fiş kağıtları için güvenli yedek) */
    function enhancePlain(cv) {
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const img = ctx.getImageData(0, 0, cv.width, cv.height), d = img.data;
        const g = new Uint8ClampedArray(cv.width * cv.height);
        const hist = new Uint32Array(256);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            const v = Math.round((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000);
            g[j] = v; hist[v]++;
        }
        const n = g.length;
        let lo = 0, hi = 255, acc = 0;
        for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.015) { lo = i; break; } }
        acc = 0;
        for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.02) { hi = i; break; } }
        const span = Math.max(1, hi - lo);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            const v = Math.max(0, Math.min(255, Math.round(((g[j] - lo) * 255) / span)));
            g[j] = v;
            d[i] = d[i + 1] = d[i + 2] = v;
        }
        ctx.putImageData(img, 0, 0);
        cv._gray = g;
        return cv;
    }

    /**
     * Satır eğimini (-2.6° .. +2.6°) yalnızca iç yazı bölgesinden ölçer ve belirgin kazanç (%22+) varsa düzeltir.
     */
    function deskewGray(gray, w, h) {
        const step = 4;
        const dw = Math.floor(w / step), dh = Math.floor(h / step);
        if (dw < 32 || dh < 32) return 0;
        const sm = new Float32Array(dw * dh);
        for (let y = 0; y < dh; y++) {
            const sy = y * step * w;
            for (let x = 0; x < dw; x++) sm[y * dw + x] = gray[sy + x * step];
        }
        const yStart = Math.max(2, Math.floor(dh * 0.12)), yEnd = Math.min(dh - 2, Math.ceil(dh * 0.88));
        const xStart = Math.max(3, Math.floor(dw * 0.08)), xEnd = Math.min(dw - 3, Math.ceil(dw * 0.92));
        const gx = [], gy = [], gv = [];
        for (let y = yStart; y < yEnd; y++) {
            const rPrev = (y - 1) * dw, rNext = (y + 1) * dw;
            for (let x = xStart; x < xEnd; x++) {
                const g = Math.abs(sm[rNext + x] - sm[rPrev + x]);
                if (g > 24) { gx.push(x); gy.push(y); gv.push(g); }
            }
        }
        if (gx.length < 50) return 0;

        const cx = dw * 0.5, off = 24, pLen = dh + 48;
        const proj = new Float64Array(pLen);
        let bestS = 0, bestE = -1, zeroE = 0;
        for (let k = -11; k <= 11; k++) {
            const s = k * 0.004;
            proj.fill(0);
            for (let i = 0; i < gx.length; i++) {
                const yp = Math.round(gy[i] - s * (gx[i] - cx)) + off;
                if (yp >= 0 && yp < pLen) proj[yp] += gv[i];
            }
            let e = 0;
            for (let p = 0; p < pLen; p++) e += proj[p] * proj[p];
            if (k === 0) zeroE = e;
            if (e > bestE) { bestE = e; bestS = s; }
        }
        if (Math.abs(bestS) < 0.006 || bestE < zeroE * 1.18) return 0;

        const copy = new Uint8ClampedArray(gray);
        const cxFull = w * 0.5;
        for (let x = 0; x < w; x++) {
            const dy = bestS * (x - cxFull);
            for (let y = 0; y < h; y++) {
                const ys = y + dy;
                if (ys >= 0 && ys < h - 1) {
                    const y0 = ys | 0, f = ys - y0;
                    gray[y * w + x] = Math.round(copy[y0 * w + x] * (1 - f) + copy[(y0 + 1) * w + x] * f);
                } else {
                    gray[y * w + x] = 255;
                }
            }
        }
        return bestS;
    }

    /**
     * JPEG halkalanma (ringing) sapmasına kapılmayan 78. persentil yerel kağıt arka planı +
     * silik termal mürekkep vuruşlarını (%1.2+) beyaza kesmeden güçlendiren gama eğrisi.
     */
    function normalizeReceipt(cv, opts) {
        opts = opts || {};
        const maskOutside = opts.maskOutside !== false;
        const gain = opts.gain || 3.3, gamma = opts.gamma || 0.68;
        const w = cv.width, h = cv.height;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const img = ctx.getImageData(0, 0, w, h), d = img.data;
        const n = w * h;
        const L = new Float32Array(n);
        const chromaBad = new Uint8Array(n);

        let sumRB = 0, cntRB = 0;
        const xA = Math.floor(w * 0.35), xB = Math.floor(w * 0.65), yA = Math.floor(h * 0.25), yB = Math.floor(h * 0.75);
        for (let y = yA; y < yB; y += 4) {
            for (let x = xA; x < xB; x += 4) {
                const i = (y * w + x) * 4;
                const lum = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
                if (lum > 110) { sumRB += (d[i] - d[i + 2]); cntRB++; }
            }
        }
        const baseWarmth = cntRB > 10 ? Math.max(0, Math.min(30, sumRB / cntRB)) : 0;

        const sampleHist = new Uint32Array(256);
        let sampleCnt = 0;
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const lv = (r * 299 + g * 587 + b * 114) / 1000;
            L[j] = lv;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            const skin = (r - b) - baseWarmth;
            if (maskOutside && !(lv < 115 && sat < 55) && (sat > 82 || skin > 62)) chromaBad[j] = 1;
            else if ((j & 15) === 0) { sampleHist[Math.min(255, Math.max(0, lv | 0))]++; sampleCnt++; }
        }

        let p75 = 190, acc = 0;
        for (let i = 0; i < 256; i++) { acc += sampleHist[i]; if (acc >= sampleCnt * 0.75) { p75 = i; break; } }
        const paperFloor = Math.max(60, p75 * 0.42);

        const sharpAmt = opts.sharpen === false ? 0 : (opts.postSharp != null ? opts.postSharp : 0.28);
        let srcL = L;
        if (sharpAmt > 0.05) {
            const sh = new Float32Array(n);
            sh.set(L);
            for (let y = 1; y < h - 1; y++) {
                const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
                for (let x = 1; x < w - 1; x++) {
                    const blur = (L[r0 + x - 1] + L[r0 + x] * 2 + L[r0 + x + 1] +
                                  L[r1 + x - 1] * 2 + L[r1 + x] * 4 + L[r1 + x + 1] * 2 +
                                  L[r2 + x - 1] + L[r2 + x] * 2 + L[r2 + x + 1]) / 16;
                    const v = L[r1 + x] + sharpAmt * (L[r1 + x] - blur);
                    sh[r1 + x] = v < 0 ? 0 : (v > 255 ? 255 : v);
                }
            }
            srcL = sh;
        }

        // Left/Right local max check strictly for erasing outer dark background borders without black outlines
        const R = Math.max(8, Math.min(48, Math.round(w * 0.03)));
        const leftMax = new Float32Array(n);
        const rightMax = new Float32Array(n);
        const pref = new Float32Array(w);
        const suff = new Float32Array(w);
        const B = R + 1;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) pref[x] = (x % B === 0) ? L[row + x] : Math.max(pref[x - 1], L[row + x]);
            suff[w - 1] = L[row + w - 1];
            for (let x = w - 2; x >= 0; x--) suff[x] = ((x + 1) % B === 0) ? L[row + x] : Math.max(suff[x + 1], L[row + x]);
            for (let x = 0; x < w; x++) {
                const lx = Math.max(0, x - R), rx = Math.min(w - 1, x + R);
                let lm, rm;
                if (Math.floor(lx / B) === Math.floor(x / B)) {
                    lm = L[row + lx];
                    for (let k = lx + 1; k <= x; k++) if (L[row + k] > lm) lm = L[row + k];
                } else lm = Math.max(suff[lx], pref[x]);
                if (Math.floor(x / B) === Math.floor(rx / B)) {
                    rm = L[row + x];
                    for (let k = x + 1; k <= rx; k++) if (L[row + k] > rm) rm = L[row + k];
                } else rm = Math.max(suff[x], pref[rx]);
                leftMax[row + x] = lm;
                rightMax[row + x] = rm;
            }
        }

        // Coarse 16x16 78th-percentile paper background grid (immune to JPEG overshoot halos)
        const GW = 16;
        const cols = Math.ceil(w / GW), rows = Math.ceil(h / GW);
        const gridBg = new Float32Array(cols * rows);
        const buf = [];
        for (let gy = 0; gy < rows; gy++) {
            const y0 = Math.max(0, gy * GW - 8), y1 = Math.min(h, (gy + 1) * GW + 8);
            for (let gx = 0; gx < cols; gx++) {
                buf.length = 0;
                const x0 = Math.max(0, gx * GW - 8), x1 = Math.min(w, (gx + 1) * GW + 8);
                for (let y = y0; y < y1; y += 2) {
                    const row = y * w;
                    for (let x = x0; x < x1; x += 2) {
                        if (!chromaBad[row + x]) buf.push(L[row + x]);
                    }
                }
                if (buf.length >= 4) {
                    buf.sort((a, b) => a - b);
                    gridBg[gy * cols + gx] = buf[Math.floor(buf.length * 0.78)];
                } else {
                    gridBg[gy * cols + gx] = p75;
                }
            }
        }

        const outGray = new Uint8ClampedArray(n);
        for (let y = 0; y < h; y++) {
            const fy = Math.max(0, Math.min(rows - 1.001, (y / GW) - 0.5));
            const gy0 = fy | 0, gy1 = Math.min(rows - 1, gy0 + 1), ty = fy - gy0;
            const row = y * w;
            for (let x = 0; x < w; x++) {
                const j = row + x;
                if (maskOutside && (chromaBad[j] || (leftMax[j] < paperFloor && rightMax[j] < paperFloor))) {
                    outGray[j] = 255;
                    continue;
                }
                const fx = Math.max(0, Math.min(cols - 1.001, (x / GW) - 0.5));
                const gx0 = fx | 0, gx1 = Math.min(cols - 1, gx0 + 1), tx = fx - gx0;
                const b0 = gridBg[gy0 * cols + gx0] * (1 - tx) + gridBg[gy0 * cols + gx1] * tx;
                const b1 = gridBg[gy1 * cols + gx0] * (1 - tx) + gridBg[gy1 * cols + gx1] * tx;
                const bg = b0 * (1 - ty) + b1 * ty;
                if (maskOutside && bg < paperFloor) { outGray[j] = 255; continue; }
                const ink = Math.max(0, (bg - srcL[j]) / Math.max(55, bg));
                const cleanInk = ink < 0.012 ? 0 : Math.min(1, (ink - 0.012) * gain);
                const dark = cleanInk === 0 ? 0 : Math.pow(cleanInk, gamma);
                outGray[j] = Math.round(255 * (1 - dark));
            }
        }

        cv._deskewSlope = opts.deskew ? deskewGray(outGray, w, h) : 0;
        cv._gray = outGray;
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            d[i] = d[i + 1] = d[i + 2] = outGray[j];
        }
        ctx.putImageData(img, 0, 0);
        return cv;
    }

    /**
     * Doğrusal yerel arka plan bölme (yakın çekim normal fişlerde gölge ve şişe eğriliğini en temiz silen yöntem).
     */
    function normalizeLinear(cv, opts) {
        opts = opts || {};
        const loR = opts.loRatio != null ? opts.loRatio : 0.26, hiR = opts.hiRatio != null ? opts.hiRatio : 0.96;
        const maskOutside = opts.maskOutside !== false;
        const w = cv.width, h = cv.height;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const img = ctx.getImageData(0, 0, w, h), d = img.data;
        const n = w * h;
        const L = new Float32Array(n);
        const chromaBad = new Uint8Array(n);

        let sumRB = 0, cntRB = 0;
        const xA = Math.floor(w * 0.35), xB = Math.floor(w * 0.65), yA = Math.floor(h * 0.25), yB = Math.floor(h * 0.75);
        for (let y = yA; y < yB; y += 4) {
            for (let x = xA; x < xB; x += 4) {
                const i = (y * w + x) * 4;
                const lum = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
                if (lum > 110) { sumRB += (d[i] - d[i + 2]); cntRB++; }
            }
        }
        const baseWarmth = cntRB > 10 ? Math.max(0, Math.min(30, sumRB / cntRB)) : 0;

        const sampleHist = new Uint32Array(256);
        let sampleCnt = 0;
        for (let i = 0, j = 0; i < d.length; i += 4, j++) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const lv = (r * 299 + g * 587 + b * 114) / 1000;
            L[j] = lv;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            const skin = (r - b) - baseWarmth;
            if (maskOutside && !(lv < 115 && sat < 55) && (sat > 82 || skin > 62)) chromaBad[j] = 1;
            else if ((j & 15) === 0) { sampleHist[Math.min(255, Math.max(0, lv | 0))]++; sampleCnt++; }
        }

        let p75 = 190, acc = 0;
        for (let i = 0; i < 256; i++) { acc += sampleHist[i]; if (acc >= sampleCnt * 0.75) { p75 = i; break; } }
        const paperFloor = Math.max(58, p75 * 0.40);

        const scale = cv._scale || 1;
        const sharpAmt = opts.sharpen === false ? 0 : Math.min(0.50, Math.max(0.18, (scale - 1) * 0.18));
        let srcL = L;
        if (sharpAmt > 0.05) {
            const sh = new Float32Array(n);
            sh.set(L);
            for (let y = 1; y < h - 1; y++) {
                const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
                for (let x = 1; x < w - 1; x++) {
                    const blur = (L[r0 + x - 1] + L[r0 + x] * 2 + L[r0 + x + 1] +
                                  L[r1 + x - 1] * 2 + L[r1 + x] * 4 + L[r1 + x + 1] * 2 +
                                  L[r2 + x - 1] + L[r2 + x] * 2 + L[r2 + x + 1]) / 16;
                    const v = L[r1 + x] + sharpAmt * (L[r1 + x] - blur);
                    sh[r1 + x] = v < 0 ? 0 : (v > 255 ? 255 : v);
                }
            }
            srcL = sh;
        }

        const R = Math.max(8, Math.min(48, Math.round(w * 0.026)));
        const leftMax = new Float32Array(n);
        const rightMax = new Float32Array(n);
        const hmax = new Float32Array(n);
        const pref = new Float32Array(w);
        const suff = new Float32Array(w);
        const B = R + 1;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) pref[x] = (x % B === 0) ? L[row + x] : Math.max(pref[x - 1], L[row + x]);
            suff[w - 1] = L[row + w - 1];
            for (let x = w - 2; x >= 0; x--) suff[x] = ((x + 1) % B === 0) ? L[row + x] : Math.max(suff[x + 1], L[row + x]);
            for (let x = 0; x < w; x++) {
                const lx = Math.max(0, x - R), rx = Math.min(w - 1, x + R);
                let lm, rm;
                if (Math.floor(lx / B) === Math.floor(x / B)) {
                    lm = L[row + lx];
                    for (let k = lx + 1; k <= x; k++) if (L[row + k] > lm) lm = L[row + k];
                } else lm = Math.max(suff[lx], pref[x]);
                if (Math.floor(x / B) === Math.floor(rx / B)) {
                    rm = L[row + x];
                    for (let k = x + 1; k <= rx; k++) if (L[row + k] > rm) rm = L[row + k];
                } else rm = Math.max(suff[x], pref[rx]);
                leftMax[row + x] = lm;
                rightMax[row + x] = rm;
                hmax[row + x] = lm > rm ? lm : rm;
            }
        }

        const R_BG = Math.max(14, Math.round(w * 0.045));
        const W1 = w + 1;
        const integ = new Float64Array((w + 1) * (h + 1));
        for (let y = 1; y <= h; y++) {
            let rsum = 0;
            const srcRow = (y - 1) * w, curRow = y * W1, prevRow = (y - 1) * W1;
            for (let x = 1; x <= w; x++) {
                rsum += hmax[srcRow + x - 1];
                integ[curRow + x] = integ[prevRow + x] + rsum;
            }
        }

        const outGray = new Uint8ClampedArray(n);
        const invSpan = 255 / Math.max(0.05, hiR - loR);
        for (let y = 0; y < h; y++) {
            const y0 = Math.max(0, y - R_BG), y1 = Math.min(h, y + R_BG + 1);
            const row = y * w, iY0 = y0 * W1, iY1 = y1 * W1;
            const dy = y1 - y0;
            for (let x = 0; x < w; x++) {
                const j = row + x;
                if (maskOutside && (chromaBad[j] || hmax[j] < paperFloor)) {
                    outGray[j] = 255;
                    continue;
                }
                const x0 = Math.max(0, x - R_BG), x1 = Math.min(w, x + R_BG + 1);
                const bg = (integ[iY1 + x1] - integ[iY0 + x1] - integ[iY1 + x0] + integ[iY0 + x0]) / ((x1 - x0) * dy);
                const ratio = srcL[j] / Math.max(48, bg);
                outGray[j] = ratio <= loR ? 0 : (ratio >= hiR ? 255 : Math.round((ratio - loR) * invSpan));
            }
        }

        cv._deskewSlope = opts.deskew ? deskewGray(outGray, w, h) : 0;
        cv._gray = outGray;
        for (let i = 0, j = 0; i < d.length; i += 4, j++) d[i] = d[i + 1] = d[i + 2] = outGray[j];
        ctx.putImageData(img, 0, 0);
        return cv;
    }

    function buildCanvas(bitmap, crop, opts) {
        const cv = drawScaled(bitmap, opts.targetW || 1500, crop, true, opts.preSharp || 0);
        if (opts.mode === 'plain') return enhancePlain(cv);
        if (opts.mode === 'gamma') return normalizeReceipt(cv, opts);
        return normalizeLinear(cv, opts);
    }

    /**
     * Sabit genişlikli (monospace) fiş fiyat sütununda yıldızın (*) 1/2/4 rakamı olarak okunmasını
     * kelime kutusu genişliği (6 hücre = *XX,XX vs 7 hücre = *XXX,XX) ve sol hücredeki mürekkep yokluğuyla ayıklar.
     */
    function disambiguateStarLines(lines, cv) {
        if (!lines || !lines.length || !cv || !cv._gray) return lines.map(l => String(l.text || '').replace(/\r?\n/g, ' ').trim());
        const gray = cv._gray, w = cv.width, h = cv.height;
        const cws = [];
        let starredCount = 0;
        for (const ln of lines) {
            const words = ln.words || [];
            for (let i = words.length - 1; i >= Math.max(0, words.length - 2); i--) {
                const wt = String(words[i].text || '').trim();
                if (/^[＊*xX«£$#]\d{2,3}[,./]\d{2}$/.test(wt) || /^[＊*]\d\.\d{3}[,./]\d{2}$/.test(wt)) {
                    const bw = words[i].bbox.x1 - words[i].bbox.x0;
                    if (bw > 12) cws.push(bw / wt.length);
                    if (/^[＊*xX«£$]/.test(wt)) starredCount++;
                    break;
                }
            }
        }
        cws.sort((a, b) => a - b);
        const cw = cws.length ? cws[cws.length >> 1] : (w / 44);
        const hasStarredPrices = starredCount >= 1 || cws.length >= 2;

        return lines.map(ln => {
            let txt = String(ln.text || '').replace(/\r?\n/g, ' ').trim();
            if (!txt || !hasStarredPrices || !ln.words || !ln.words.length) return txt;
            // Find last price-like word on the right half of the receipt
            for (let idx = ln.words.length - 1; idx >= Math.max(0, ln.words.length - 2); idx--) {
                const wd = ln.words[idx];
                const wt = String(wd.text || '').trim();
                const is6 = /^[1234]\d{2}[,./]\d{2}$/.test(wt);
                const is7 = /^[14]\d{3}[,./]\d{2}$/.test(wt);
                if (!is6 && !is7) continue;
                if (wd.bbox.x0 < w * 0.52) break;
                const bw = wd.bbox.x1 - wd.bbox.x0;
                if (is6 && bw > cw * 6.55) break;
                if (is7 && bw > cw * 7.55) break;
                // Check 1 character cell immediately to the left of wd.bbox.x0: only rewrite leading [1234] -> *
                // if the left cell is genuinely blank white paper (no separate faint * glyph sitting left of a real digit 1!).
                const lx0 = Math.max(0, Math.round(wd.bbox.x0 - cw * 1.30));
                const lx1 = Math.max(lx0 + 1, Math.round(wd.bbox.x0 - cw * 0.22));
                const ly0 = Math.max(0, wd.bbox.y0);
                const ly1 = Math.min(h, Math.round(wd.bbox.y0 + (wd.bbox.y1 - wd.bbox.y0) * 0.82));
                let minG = 255, darkPx = 0, totPx = 0;
                for (let y = ly0; y < ly1; y++) {
                    const row = y * w;
                    for (let x = lx0; x < lx1; x++) {
                        totPx++;
                        const gv = gray[row + x];
                        if (gv < minG) minG = gv;
                        if (gv < 172) darkPx++;
                    }
                }
                if (totPx > 0 && minG >= 150 && (darkPx / totPx) < 0.008) {
                    const fixedWord = '*' + wt.slice(1);
                    const pos = txt.lastIndexOf(wt);
                    if (pos >= 0) txt = txt.slice(0, pos) + fixedWord + txt.slice(pos + wt.length);
                }
                break;
            }
            return txt;
        });
    }

    // ---------- OCR & Örtüşmeli Şerit (Tile) Tarama ----------
    async function makeWorker(onProgress) {
        if (typeof root.__nodeMakeWorker === 'function') return root.__nodeMakeWorker(onProgress);
        let last;
        for (const base of TESS_BASES) {
            let worker, pending;
            try {
                await loadScript(base + '/tesseract.min.js');
                pending = root.Tesseract.createWorker('tur', 1, {
                    workerPath: base + '/worker.min.js',
                    logger: m => { if (m.status === 'recognizing text' && onProgress) onProgress(m.progress); }
                });
                worker = await deadline(pending, 45000, 'engine-load');
                await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
                return worker;
            } catch (e) {
                last = e;
                if (worker) worker.terminate().catch(() => {});
                else if (pending) pending.then(w => w.terminate()).catch(() => {});
            }
        }
        throw scanError('engine-load', last);
    }

    function parseOcr(text) { return root.ReceiptLines.parse(text); }

    /**
     * Uzun veya küçük yazılı fişleri dikeyde %28 örtüşmeli şeritlere bölüp yüksek çözünürlükte okur,
     * Tesseract satır kutularının (bbox) dikey merkezine göre dikiş noktasından kayıpsız/tekrarsız birleştirir.
     */
    async function recognizeTiled(worker, bitmap, crop, opts) {
        const bandH = Math.min(crop.h, Math.max(160, Math.round(crop.w * (opts.bandAspect || 1.1))));
        if (crop.h <= bandH * 1.18) {
            let cv;
            try {
                await worker.setParameters({ tessedit_pageseg_mode: opts.psm || '6', preserve_interword_spaces: '1' });
                cv = buildCanvas(bitmap, crop, opts);
                const { data } = await deadline(worker.recognize(cv._toNodeInput ? cv._toNodeInput() : cv), 60000, 'scan-timeout');
                if (opts.starFix && data && data.lines && data.lines.length) {
                    return { text: disambiguateStarLines(data.lines, cv).join('\n'), lines: data.lines };
                }
                return data;
            } finally { if (cv) { cv.width = 0; cv.height = 0; } }
        }

        const overlap = Math.round(bandH * 0.28);
        const step = Math.max(60, bandH - overlap);
        const bands = [];
        for (let y = crop.y; y < crop.y + crop.h; y += step) {
            let y0 = y, h = bandH;
            if (y0 + h >= crop.y + crop.h) {
                y0 = Math.max(crop.y, crop.y + crop.h - bandH);
                h = crop.y + crop.h - y0;
                if (!bands.length || y0 > bands[bands.length - 1].y0 + 20) bands.push({ y0, h });
                break;
            }
            bands.push({ y0, h });
        }

        await worker.setParameters({ tessedit_pageseg_mode: opts.psm || '6', preserve_interword_spaces: '1' });
        const keptLines = [];
        for (let k = 0; k < bands.length; k++) {
            const b = bands[k];
            const keepMinY = k === 0 ? -Infinity : (b.y0 + bands[k - 1].y0 + bands[k - 1].h) / 2;
            const keepMaxY = k === bands.length - 1 ? Infinity : (bands[k + 1].y0 + b.y0 + b.h) / 2;
            let cv;
            try {
                cv = buildCanvas(bitmap, { x: crop.x, y: b.y0, w: crop.w, h: b.h }, opts);
                const pad = cv._pad || 0, nh = cv._nh || cv.height;
                const { data } = await deadline(worker.recognize(cv._toNodeInput ? cv._toNodeInput() : cv), 45000, 'scan-timeout');
                const lines = (data && data.lines && data.lines.length) ? data.lines : [];
                if (!lines.length && data && data.text) {
                    const rawLs = data.text.split(/\r?\n/).filter(s => s.trim());
                    rawLs.forEach((txt, idx) => {
                        const gy = b.y0 + ((idx + 0.5) / Math.max(1, rawLs.length)) * b.h;
                        if (gy >= keepMinY && gy < keepMaxY) keptLines.push({ text: txt.trim(), gy, lh: b.h / Math.max(8, rawLs.length), conf: data.confidence || 50 });
                    });
                    continue;
                }
                const fixedTexts = opts.starFix ? disambiguateStarLines(lines, cv) : lines.map(l => String(l.text || '').replace(/\r?\n/g, ' ').trim());
                for (let li = 0; li < lines.length; li++) {
                    const ln = lines[li];
                    const txt = fixedTexts[li];
                    if (!txt) continue;
                    const cx = (ln.bbox.x0 + ln.bbox.x1) / 2;
                    const cy = ((ln.bbox.y0 + ln.bbox.y1) / 2) + (cv._deskewSlope || 0) * (cx - cv.width * 0.5) - pad;
                    const gy = b.y0 + (cy / Math.max(1, nh)) * b.h;
                    const lh = Math.max(4, (ln.bbox.y1 - ln.bbox.y0) * (b.h / Math.max(1, nh)));
                    if (gy < keepMinY || gy >= keepMaxY) continue;
                    const prev = keptLines.length ? keptLines[keptLines.length - 1] : null;
                    if (prev && Math.abs(gy - prev.gy) < Math.max(lh, prev.lh) * 0.62 && C.similarity(prev.text, txt) > 0.58) {
                        if ((ln.confidence || 0) > (prev.conf || 0)) keptLines[keptLines.length - 1] = { text: txt, gy, lh, conf: ln.confidence || 0 };
                        continue;
                    }
                    keptLines.push({ text: txt, gy, lh, conf: ln.confidence || 0 });
                }
            } finally { if (cv) { cv.width = 0; cv.height = 0; } }
        }
        return { text: keptLines.map(l => l.text).join('\n'), lines: null };
    }

    /** Toplam okunamadıysa: fişin alt bölgesini yüksek kontrastla büyütüp ayrıca oku */
    async function totalsPass(worker, bitmap, crop) {
        const frac = crop.aspect > 2.20 ? 0.70 : 0.60;
        const y0 = crop.y + Math.round(crop.h * frac);
        const sub = { x: crop.x, y: y0, w: crop.w, h: Math.max(40, crop.y + crop.h - y0) };
        const isLowRes = crop.w < 430;
        const tw = isLowRes ? 960 : 1550;
        let cv;
        try {
            await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
            cv = buildCanvas(bitmap, sub, isLowRes
                ? { mode: 'gamma', targetW: tw, gain: 3.6, gamma: 0.65, preSharp: 0.45 }
                : { mode: 'linear', targetW: tw, loRatio: 0.30, hiRatio: 0.96 });
            const { data } = await deadline(worker.recognize(cv._toNodeInput ? cv._toNodeInput() : cv), 30000, 'scan-timeout');
            const txt = (isLowRes && data && data.lines && data.lines.length) ? disambiguateStarLines(data.lines, cv).join('\n') : data.text;
            const p = root.ReceiptLines.parse('DUMMY PRODUCT %0 *1,00\n' + txt);
            return { total: p.total, totalKdv: p.totalKdv };
        } finally { if (cv) { cv.width = 0; cv.height = 0; } }
    }

    function isCleanMatch(parsed) {
        if (!parsed || !parsed.items.length || parsed.total == null) return false;
        const v = P.validate(parsed);
        const unresolved = (parsed.unparsed || []).some(u => u.kind === 'discount');
        return v.sumOk === true && v.flagged === 0 && !unresolved;
    }

    /**
     * mode: 'fast' (1 geçiş) | 'normal' (doğrulanana kadar en çok 3-4 geçiş) | 'precise' (en çok 4 geçiş)
     */
    async function scanImage(file, opts, onStatus) {
        opts = opts || {};
        const status = (stage, progress) => onStatus && onStatus({ stage, progress: progress || 0 });
        status('prepare');
        const bitmap = await loadBitmap(file);

        status('engine');
        let worker;
        const results = [];
        try {
            const crop = detectReceiptCrop(bitmap);
            const isTall = crop.aspect > 2.15 || (crop.w < bitmap.width * 0.48 && crop.h > bitmap.height * 0.65);
            const isLowRes = crop.w < 430;
            worker = await makeWorker(p => status('read', p));

            const wx0 = Math.max(0, Math.round(crop.x - crop.w * 0.06));
            const wy0 = Math.max(0, Math.round(crop.y - crop.h * 0.025));
            const widenCrop = {
                x: wx0,
                y: wy0,
                w: Math.min(bitmap.width - wx0, Math.round(crop.w * 1.24)),
                h: Math.min(bitmap.height - wy0, Math.round(crop.h * 1.05))
            };

            let passRunners;
            if (isTall && isLowRes) {
                passRunners = [
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'gamma', starFix: true, targetW: 840, bandAspect: 1.18, gain: 3.4, gamma: 0.68, preSharp: 0.50, postSharp: 0.25, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'gamma', starFix: true, targetW: 1000, bandAspect: 0.92, gain: 3.1, gamma: 0.72, preSharp: 0.45, postSharp: 0.20, deskew: true, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'linear', starFix: true, targetW: 1450, bandAspect: 1.08, loRatio: 0.42, hiRatio: 0.96, preSharp: 0.35, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'gamma', starFix: true, targetW: 750, bandAspect: 1.32, gain: 3.8, gamma: 0.64, preSharp: 0.55, postSharp: 0.28, deskew: false, psm: '6' })
                ];
            } else if (isTall) {
                passRunners = [
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'linear', starFix: true, targetW: 1380, bandAspect: 1.05, loRatio: 0.28, hiRatio: 0.96, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'linear', starFix: true, targetW: 1480, bandAspect: 0.85, loRatio: 0.38, hiRatio: 0.95, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, widenCrop, { mode: 'gamma', starFix: true, targetW: 1320, bandAspect: 1.10, gain: 3.3, gamma: 0.68, deskew: true, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, widenCrop, { mode: 'plain', starFix: true, targetW: 1380, bandAspect: 1.15, psm: '6' })
                ];
            } else {
                passRunners = [
                    () => recognizeTiled(worker, bitmap, crop, { mode: 'linear', starFix: true, targetW: 1220, bandAspect: 2.5, loRatio: 0.26, hiRatio: 0.96, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, widenCrop, { mode: 'linear', starFix: true, maskOutside: false, targetW: 1360, bandAspect: 1.05, loRatio: 0.34, hiRatio: 0.95, deskew: true, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, widenCrop, { mode: 'gamma', starFix: true, maskOutside: false, targetW: 1260, bandAspect: 1.30, gain: 3.3, gamma: 0.68, deskew: false, psm: '6' }),
                    () => recognizeTiled(worker, bitmap, widenCrop, { mode: 'plain', starFix: true, targetW: 1300, bandAspect: 2.5, psm: '6' })
                ];
            }

            const limit = opts.mode === 'fast' ? 1 : (opts.mode === 'precise' || (isTall && isLowRes)) ? 4 : 3;
            let merged = null;
            for (let i = 0; i < limit; i++) {
                status('read', 0);
                try {
                    const data = await passRunners[i]();
                    results.push(parseOcr(data.text));
                } catch (e) {
                    if (!results.some(r => r.items.length)) throw scanError(e.code || 'ocr-read', e);
                    merged = root.ReceiptLines.choose(results);
                    merged.unparsed.push({ text: 'OCR: ' + (e.code || 'ocr-read'), amount: null, kind: 'scan' });
                    break;
                }
                merged = root.ReceiptLines.choose(results);
                if (opts.mode !== 'precise' && isCleanMatch(merged)) break;
                if (i >= 1 && isCleanMatch(merged)) break;
                if (i === 0 && limit > 1) status('retry');
            }

            if (merged && merged.total == null && !merged.unparsed.some(u => u.kind === 'scan')) {
                status('totals');
                try {
                    const t = await totalsPass(worker, bitmap, crop);
                    if (t.total != null) {
                        results.forEach(r => { if (r.total == null) r.total = t.total; });
                        merged = root.ReceiptLines.choose(results);
                    }
                    if (t.totalKdv != null && merged.totalKdv == null) merged.totalKdv = t.totalKdv;
                } catch (e) { /* toplam bölgesi okunamazsa devam */ }
            }

            merged.source = 'ocr';
            merged.passes = results.length;
            if (bitmap && bitmap._previewBlob) merged._previewBlob = bitmap._previewBlob;
            return merged;
        } finally {
            if (worker) worker.terminate().catch(() => {});
            if (bitmap && typeof bitmap.close === 'function') bitmap.close();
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
        const cv = drawScaled(bmp, Math.min(1600, bmp.width), null, false);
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

