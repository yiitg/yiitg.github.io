/* PayShare core: para, bölüşme, benzerlik. Tarayıcıda ve Node'da çalışır. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.PayCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // Sabit kişiler: her zaman listede, silinemez.
    const FIXED_PEOPLE = ['Rüzgar', 'Emre', 'Yavuz', 'Yiğit'];

    /** "139,99" | "1.234,56" | "139.99" | 139.99 -> kuruş (tam sayı) ya da null */
    function parseMoney(input) {
        if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
        let s = String(input == null ? '' : input).replace(/[^\d.,\-]/g, '');
        const neg = s.startsWith('-');
        s = s.replace(/-/g, '');
        if (!/\d/.test(s)) return null;
        const lastC = s.lastIndexOf(','), lastD = s.lastIndexOf('.');
        let intPart = s, frac = '';
        if (lastC >= 0 && lastD >= 0) {
            const sep = Math.max(lastC, lastD);
            intPart = s.slice(0, sep).replace(/[.,]/g, '');
            frac = s.slice(sep + 1);
        } else if (lastC >= 0) {
            if ((s.match(/,/g) || []).length > 1) intPart = s.replace(/,/g, '');
            else { intPart = s.slice(0, lastC); frac = s.slice(lastC + 1); }
        } else if (lastD >= 0) {
            const parts = s.split('.');
            if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) intPart = parts.join('');
            else { intPart = parts[0]; frac = parts[1]; }
        }
        const v = Number((intPart || '0') + '.' + (frac || '0'));
        if (!Number.isFinite(v)) return null;
        const k = Math.round(v * 100);
        return neg ? -k : k;
    }

    /** kuruş -> "2.469,14 ₺" */
    function fmt(kurus, opts) {
        opts = opts || {};
        const v = (kurus || 0) / 100;
        const s = v.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return (opts.plus && kurus > 0 ? '+' : '') + s + (opts.noSymbol ? '' : ' ₺');
    }

    /** kuruş -> input için "139,99" */
    function toInput(kurus) {
        if (kurus == null) return '';
        const neg = kurus < 0, a = Math.abs(kurus);
        return (neg ? '-' : '') + Math.floor(a / 100) + ',' + String(a % 100).padStart(2, '0');
    }

    /**
     * Bir tutarı kuruşu kaybetmeden böler. Artan kuruşlar `offset` ile
     * döndürülerek dağıtılır ki hep aynı kişi fazla ödemesin.
     */
    function splitAmount(total, people, offset) {
        const out = {};
        const k = people.length;
        if (!k) return out;
        const sign = total < 0 ? -1 : 1, abs = Math.abs(total);
        const base = Math.floor(abs / k);
        let rem = abs - base * k;
        const start = (offset || 0) % k;
        people.forEach(p => (out[p] = base * sign));
        for (let i = 0; rem > 0; i++, rem--) out[people[(start + i) % k]] += sign;
        return out;
    }

    /** Tüm hesap. items: [{id,name,total,assigned:[]}], people: [], payer */
    function compute(items, people, payer) {
        const per = {};
        people.forEach(p => (per[p] = { name: p, total: 0, items: [] }));
        let unassigned = 0, itemsTotal = 0, unassignedCount = 0;
        items.forEach((it, idx) => {
            const total = it.total || 0;
            itemsTotal += total;
            const who = (it.assigned || []).filter(p => per[p]);
            if (!who.length) { unassigned += total; unassignedCount++; return; }
            const parts = splitAmount(total, who, idx);
            who.forEach(p => {
                per[p].total += parts[p];
                per[p].items.push({ id: it.id, name: it.name, share: parts[p], of: total, n: who.length });
            });
        });
        const transfers = [];
        people.forEach(p => {
            if (p === payer || !per[p].total) return;
            transfers.push(per[p].total > 0
                ? { from: p, to: payer, amount: per[p].total }
                : { from: payer, to: p, amount: -per[p].total });
        });
        return { per, unassigned, unassignedCount, itemsTotal, transfers };
    }

    // ---- Metin benzerliği (OCR hatalarını eşlemek için) ----
    const FOLD = { 'İ': 'I', 'I': 'I', 'ı': 'I', 'i': 'I', 'Ş': 'S', 'ş': 'S', 'Ğ': 'G', 'ğ': 'G', 'Ü': 'U', 'ü': 'U', 'Ö': 'O', 'ö': 'O', 'Ç': 'C', 'ç': 'C' };
    /** Büyük harfe ve ASCII'ye indirger: "Bulaşık" -> "BULASIK" */
    function fold(s) {
        return String(s || '').replace(/[İIıiŞşĞğÜüÖöÇç]/g, c => FOLD[c]).toUpperCase();
    }
    /** Karşılaştırma anahtarı: "FROSCH BUL.DTJ." -> "FROSCH BUL DTJ" */
    function normKey(s) {
        return fold(s).replace(/[^A-Z0-9]+/g, ' ').trim();
    }
    function levenshtein(a, b) {
        if (a === b) return 0;
        if (!a.length) return b.length;
        if (!b.length) return a.length;
        let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            for (let j = 1; j <= b.length; j++) {
                cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            prev = cur;
        }
        return prev[b.length];
    }
    function similarity(a, b) {
        a = normKey(a); b = normKey(b);
        const m = Math.max(a.length, b.length);
        return m ? 1 - levenshtein(a, b) / m : 1;
    }
    /** map: {anahtar: değer}. Önce birebir, sonra yeterince benzer olanı döndürür. */
    function fuzzyGet(map, name, minSim) {
        const key = normKey(name);
        if (!key) return undefined;
        if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
        let best, bestSim = minSim || 0.86;
        for (const k of Object.keys(map)) {
            const s = similarity(k, key);
            if (s >= bestSim) { best = map[k]; bestSim = s; }
        }
        return best;
    }

    return { FIXED_PEOPLE, parseMoney, fmt, toInput, splitAmount, compute, fold, normKey, levenshtein, similarity, fuzzyGet };
});
