/*
 * Türk market fişi ayrıştırıcı (ÖKC / yazarkasa fişi).
 *
 * İlke: SADECE fişte olanı çıkar, uydurma. Okuyamadığını boş bırak ve işaretle.
 * Her sonuç üç bağımsız kontrolle doğrulanır:
 *   1) kalem toplamı  = TOPLAM
 *   2) KDV oranlarından hesaplanan KDV = TOPKDV
 *   3) adet x birim fiyat = satır tutarı
 */
(function (root, factory) {
    const Core = (typeof module === 'object' && module.exports) ? require('./core.js') : root.PayCore;
    if (typeof module === 'object' && module.exports) module.exports = factory(Core);
    else root.ReceiptParser = factory(Core);
})(typeof self !== 'undefined' ? self : this, function (Core) {
    'use strict';

    const KDV_RATES = [0, 1, 5, 8, 10, 16, 18, 20];
    const LETTERS = 'A-Za-zÇĞİÖŞÜçğıöşü';
    const SEP_CHARS = '*#xX×¥$"“”\'‘’|:;=_~\\-';

    // ---------- Sayı yardımcıları ----------
    const DIGIT_FIX = { Z: '2', z: '2', O: '0', o: '0', S: '5', l: '1', I: '1', '|': '1' };
    function fixDigits(s) { return s.replace(/[ZzOoSlI|]/g, c => DIGIT_FIX[c]); }

    /** Satır sonundaki tutarı bulur: "*2.469,14", "x68, 99", "#163,9" */
    function extractTrailingAmount(line) {
        const re = new RegExp('(?:^|[\\s' + SEP_CHARS + '])((?:\\d{1,3}(?:\\s*\\.\\s*\\d{3}|\\s\\d{3})+|\\d+))\\s*[,.]\\s*(\\d{1,2})\\s*(?:TL|TI|T1|₺)?[\\s.,|!\'"“”_\\]\\)]*$', 'i');
        const m = line.match(re);
        if (!m) return null;
        const intPart = m[1].replace(/[^\d]/g, '');
        let dec = m[2];
        const conf = dec.length === 2 ? 'ok' : 'low';
        if (dec.length === 1) dec += '0';
        return { kurus: parseInt(intPart, 10) * 100 + parseInt(dec, 10), conf, index: m.index };
    }

    // ---------- Satır tipleri ----------
    const TOTAL_START = /^(T[O0]P\.?\s?K[DO]V|TOPKD[VY]|T[O0]PLAM|TOPL[A4]M|ARA\s*T[O0]P|GENEL\s*T[O0]P)/i;
    const KDV_TOTAL = /^(T[O0]P\.?\s?K[DO]V|TOPKD[VY])/i;
    const GRAND_TOTAL = /^(T[O0]PLAM|TOPL[A4]M|GENEL\s*T[O0]P)/i;
    const PAYMENT = /^(NAK[İI]T|KRED[İI]|BANKA|KART|[ÖO]DEME|PARA\s*[ÜU]ST|TUTAR|YEMEK\s*[ÇC]EK)/i;
    const NOISE = /^[\-_=.~*\s]{4,}$|^(KDV|MATRAH|EK[ÜU]\s*NO|Z\s*NO|MF\b|PD\b|\d{3}\s*\/\s*\d{4})/i;
    const QTY_RE = new RegExp('^([0-9OoZzSlI|]{1,3}(?:[.,][0-9]{1,3})?)\\s*(ADET|ADE|AD|K[İI]LOGRAM|KILOGR|KG|GRAM|GR|L[İI]TRE|LT|PAKET|PK)?\\s*[xX×]\\s*(\\d[\\d.\\s]*[,.]\\s*\\d{1,2})(?:\\s*\\S{1,4}){0,2}\\s*$', 'i');
    const WEIGHT_UNIT = /K[İI]LOGR|^KG$|GRAM|^GR$|L[İI]TRE|^LT$/i;

    function parseQtyLine(line) {
        const m = line.match(QTY_RE);
        if (!m) return null;
        const qty = parseFloat(fixDigits(m[1]).replace(',', '.'));
        const amt = extractTrailingAmount(' ' + m[3]);
        if (!isFinite(qty) || qty <= 0 || !amt) return null;
        const unitLabel = (m[2] || '').toUpperCase();
        return { qty, unitLabel, weight: WEIGHT_UNIT.test(unitLabel), unit: amt.kurus, unitConf: amt.conf };
    }

    /** Satır sonundaki KDV işaretini ("%5", "X5", "“5", "15", "YO") ayırır */
    function splitKdv(head) {
        const parts = head.trim().split(/\s+/);
        if (parts.length < 2) return { name: head.trim(), kdv: null };
        const tok = parts[parts.length - 1];
        const hasPrefix = /^[%xXvVyY“”"'‘’|\/°]/.test(tok);
        const body = tok.replace(/^[%xXvVyY“”"'‘’|\/°]+/, '');
        const digits = body.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
        if (!/^\d{1,3}$/.test(digits)) return { name: head.trim(), kdv: null };
        let n = parseInt(digits, 10), rate = null;
        if (KDV_RATES.includes(n)) rate = n;
        else if (hasPrefix || n === 15) {
            // "%5" -> "15" gibi karışmalar: sondan 1-2 haneyi dene
            if (KDV_RATES.includes(n % 100)) rate = n % 100;
            else if (KDV_RATES.includes(n % 10)) rate = n % 10;
        }
        if (rate == null) return { name: head.trim(), kdv: null };
        return { name: parts.slice(0, -1).join(' '), kdv: rate };
    }

    function cleanName(s) {
        return s.replace(/^[^A-Za-zÇĞİÖŞÜçğıöşü0-9(]+/, '').replace(/\s{2,}/g, ' ').replace(/[\s*#|]+$/, '').trim();
    }
    const letterCount = s => (s.match(new RegExp('[' + LETTERS + ']', 'g')) || []).length;

    function parseItemLine(line) {
        const amt = extractTrailingAmount(line);
        if (!amt) return null;
        let head = line.slice(0, amt.index).replace(new RegExp('[\\s' + SEP_CHARS + ']+$'), '');
        // tutarın başındaki ayraç da head'e dahil olabilir
        const { name, kdv } = splitKdv(head);
        const nm = cleanName(name);
        if (letterCount(nm) < 3) return null;
        if (TOTAL_START.test(nm) || PAYMENT.test(nm) || NOISE.test(nm)) return null;
        return { raw: nm, total: amt.kurus, totalConf: amt.conf, kdv };
    }

    // ---------- Başlık bilgileri ----------
    const DATE_RE = /(\d{2})\s*[\/.\-]\s*(\d{2})\s*[\/.\-]\s*(20\d{2})/;
    function parseHeader(lines, out) {
        for (const line of lines) {
            if (!out.date) {
                const m = line.match(DATE_RE);
                if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) out.date = `${m[3]}-${m[2]}-${m[1]}`;
            }
            if (!out.time) {
                const m = line.match(/(?:SAAT|SAA[T7])\s*[:;.]?\s*(\d{2}):(\d{2})(?::(\d{2}))?/i);
                if (m && +m[1] < 24 && +m[2] < 60) out.time = `${m[1]}:${m[2]}`;
            }
            if (!out.receiptNo) {
                const m = line.match(/F[İI][ŞS]\s*N[O0]\s*[:;.]?\s*(\d{1,8})/i);
                if (m) out.receiptNo = m[1];
            }
        }
        // İşyeri: ilk anlamlı satır (çoğu fişte unvan en üstte)
        for (const line of lines.slice(0, 5)) {
            const letters = letterCount(line);
            const toks = line.split(/\s+/);
            const okToks = toks.filter(t => t.replace(/[^A-Za-zÇĞİÖŞÜçğıöşü]/g, '').length >= 3 || /^(LTD|ŞTİ|STI|A\.?Ş\.?|VE|TİC|SAN)\.?$/i.test(t)).length;
            if (letters >= 6 && !/[)(\]\[|]/.test(line) && okToks / toks.length >= 0.75 && letters / line.replace(/\s/g, '').length > 0.7 && !/TAR[İI]H|F[İI][ŞS]|SAAT|\bCAD\b|\bSK\b|\bSOK\b|\bMAH\b|\bNO\s*:|\bBEL\b|V\.\s?D|^\S{1,2}\s/i.test(line)) {
                out.merchant = line.replace(/\s{2,}/g, ' ').trim();
                break;
            }
        }
    }

    // ---------- Ana ayrıştırıcı ----------
    function parse(text) {
        const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/\u00a0/g, ' ').trim()).filter(Boolean);
        const out = { merchant: null, date: null, time: null, receiptNo: null, total: null, totalKdv: null, items: [], unparsed: [], lines };
        parseHeader(lines, out);

        let pending = null, ended = false, started = false, paymentTotal = null;
        let lastItem = null;
        const finishItem = (it, q) => {
            const item = { raw: it.raw, name: null, qty: 1, unit: null, unitLabel: '', weight: false, total: it.total, kdv: it.kdv, flags: [], alt: null };
            if (it.totalConf === 'low') item.flags.push('amount-low');
            if (q) {
                item.qty = q.qty; item.unit = q.unit; item.unitLabel = q.unitLabel; item.weight = q.weight;
                reconcileQty(item, q);
            }
            out.items.push(item);
            lastItem = item;
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (TOTAL_START.test(line)) {
                const a = extractTrailingAmount(line);
                if (KDV_TOTAL.test(line)) { if (a && out.totalKdv == null) out.totalKdv = a.kurus; }
                else if (GRAND_TOTAL.test(line)) { if (a && out.total == null) out.total = a.kurus; }
                ended = true; pending = null; continue;
            }
            if (ended) {
                if (PAYMENT.test(line)) {
                    const a = extractTrailingAmount(line);
                    if (a && paymentTotal == null && !/PARA\s*[ÜU]ST/i.test(line)) paymentTotal = a.kurus;
                }
                continue;
            }
            if (NOISE.test(line)) continue;

            const q = parseQtyLine(line);
            if (q) {
                started = true;
                // Fişte adet satırı kalemden ÖNCE gelir; kalemden sonra gelirse önceki kaleme bağla
                if (lastItem && !lastItem.qtyFromLine && lastItem.qty === 1 && lastItem._after === i - 1 && Math.abs(Math.round(q.qty * q.unit) - lastItem.total) <= 1) {
                    lastItem.qty = q.qty; lastItem.unit = q.unit; lastItem.unitLabel = q.unitLabel; lastItem.weight = q.weight; lastItem.qtyFromLine = true;
                } else pending = q;
                continue;
            }
            const it = parseItemLine(line);
            if (it) {
                started = true;
                finishItem(it, pending);
                lastItem._after = i;
                pending = null;
                continue;
            }
            // Fiyatı okunamamış ama adet satırı olan kalem (ör. "ADANA" tek başına)
            if (pending && letterCount(line) >= 3 && !PAYMENT.test(line) && !/\d{3,}/.test(line)) {
                finishItem({ raw: cleanName(line), total: null, totalConf: 'ok', kdv: null }, pending);
                lastItem._after = i;
                pending = null;
                continue;
            }
            if (started) {
                const a = extractTrailingAmount(line);
                if (a || letterCount(line) >= 4) out.unparsed.push({ text: line, amount: a ? a.kurus : null });
            }
        }
        if (out.total == null && paymentTotal != null) out.total = paymentTotal;
        out.items.forEach(it => { delete it._after; delete it.qtyFromLine; });
        return out;
    }

    /** Uyarı sayılan işaretler (bilgi amaçlı olanlar: computed, corrected, repaired) */
    const WARN_FLAGS = ['amount-low', 'qty-mismatch'];
    const isWarn = it => it.flags.some(f => WARN_FLAGS.includes(f));
    const lev = (a, b) => Core.levenshtein(String(a), String(b));

    /** adet x birim fiyat ile satır tutarını karşılaştırır; OCR'ın rakam karışmalarını düzeltir */
    function reconcileQty(item, q) {
        const expected = Math.round(item.qty * item.unit);
        item.alt = null;
        if (item.total == null) {
            item.total = expected;
            item.flags.push('computed');
            if (q && q.unitConf === 'low') item.flags.push('amount-low');
            return;
        }
        if (Math.abs(item.total - expected) <= 1) {
            item.flags = item.flags.filter(f => !WARN_FLAGS.includes(f));
            return;
        }
        if (item.flags.includes('amount-low') && q.unitConf !== 'low') {
            item.total = expected; item.flags = ['computed'];
            return;
        }
        item.flags = item.flags.filter(f => f !== 'qty-mismatch');
        const intQty = Number.isInteger(item.qty) && item.qty >= 2;
        // Tutar adede tam bölünüyor ve birim fiyatla 1 hane farklıysa: birim fiyat yanlış okunmuş
        if (intQty && item.total % item.qty === 0 && lev(item.unit, item.total / item.qty) <= 1) {
            item.unit = item.total / item.qty;
            item.flags.push('corrected');
            return;
        }
        // Tutar, adet x birim ile 1 hane farklıysa: tutar yanlış okunmuş
        if (lev(item.total, expected) <= 1) {
            item.total = expected;
            item.flags.push('corrected');
            return;
        }
        item.flags.push('qty-mismatch');
        item.alt = expected;
    }

    // ---------- Doğrulama ----------
    function kdvFromItems(items) {
        if (!items.length || items.some(it => it.kdv == null)) return null;
        const groups = {};
        let perLine = 0;
        items.forEach(it => {
            groups[it.kdv] = (groups[it.kdv] || 0) + it.total;
            perLine += Math.round(it.total * it.kdv / (100 + it.kdv));
        });
        let group = 0;
        Object.keys(groups).forEach(r => { group += Math.round(groups[r] * r / (100 + +r)); });
        return { group, perLine };
    }

    function validate(p) {
        const itemsSum = p.items.reduce((s, it) => s + (it.total || 0), 0);
        const c = { itemsSum, total: p.total, sumOk: null, diff: null, kdvOk: null, kdvComputed: null, flagged: p.items.filter(isWarn).length };
        if (p.total != null) { c.diff = itemsSum - p.total; c.sumOk = c.diff === 0; }
        const k = kdvFromItems(p.items);
        if (k && p.totalKdv != null) {
            c.kdvComputed = k.group;
            c.kdvOk = Math.min(Math.abs(k.group - p.totalKdv), Math.abs(k.perLine - p.totalKdv)) <= 2;
        }
        return c;
    }

    function score(p) {
        const c = validate(p);
        let s = p.items.length;
        if (c.sumOk === true) s += 100;
        if (c.kdvOk === true) s += 50;
        if (c.sumOk === false) s -= Math.min(30, Math.round(Math.abs(c.diff) / 100));
        s -= c.flagged * 4;
        return s;
    }

    /** Toplam biliniyorsa ve tek kalem şüpheliyse, farkı o kaleme yazar */
    function repairWithTotal(p) {
        if (p.total == null) return p;
        const c = validate(p);
        if (c.sumOk !== false) return p;
        const sus = p.items.filter(it => isWarn(it) || it.flags.includes('computed'));
        if (sus.length !== 1) return p;
        const it = sus[0];
        const fixed = it.total - c.diff;
        if (fixed <= 0) return p;
        if (it.qty !== 1 && it.unit != null && Math.abs(Math.round(it.qty * it.unit) - fixed) > 1 && it.alt !== fixed) return p;
        it.total = fixed; it.flags = ['repaired']; it.alt = null;
        return p;
    }

    /**
     * Toplam biliniyor ve kalem toplamı TEK rakam kadar sapıyorsa: yalnızca tek bir kalemde,
     * OCR'ın sık karıştırdığı rakam çiftlerinden biri değişince toplam birebir tutuyorsa düzeltir.
     * Birden fazla çözüm varsa dokunmaz (tahmin yok).
     */
    const CONFUSABLE = { '0': '869', '1': '7', '2': '7', '3': '895', '4': '9', '5': '638', '6': '580', '7': '12', '8': '03695', '9': '8304' };
    function repairDigits(p) {
        if (p.total == null) return p;
        const c = validate(p);
        if (c.sumOk !== false) return p;
        const found = [];
        p.items.forEach((it, idx) => {
            if (it.total == null || (it.unit != null && it.qty !== 1)) return;
            const str = String(it.total);
            for (let pos = 0; pos < str.length; pos++) {
                for (const alt of (CONFUSABLE[str[pos]] || '')) {
                    const v = parseInt(str.slice(0, pos) + alt + str.slice(pos + 1), 10);
                    if (c.itemsSum - it.total + v === p.total) found.push({ idx, v });
                }
            }
        });
        if (found.length === 1) {
            const it = p.items[found[0].idx];
            it.prev = it.total;
            it.total = found[0].v;
            it.flags = it.flags.filter(f => !WARN_FLAGS.includes(f)).concat('digit-fixed');
        }
        return p;
    }

    /** Ayrıştırma sonrası tüm otomatik düzeltmeler */
    function finalize(p) { return repairDigits(repairWithTotal(p)); }

    // ---------- Birden çok taramayı birleştirme ----------
    function consensus(list) {
        list = list.filter(Boolean);
        if (list.length <= 1) return list[0] || null;
        const sorted = list.slice().sort((a, b) => score(b) - score(a));
        const base = JSON.parse(JSON.stringify(sorted[0]));
        ['merchant', 'date', 'time', 'receiptNo', 'total', 'totalKdv'].forEach(f => {
            if (base[f] == null) { const o = sorted.find(p => p[f] != null); if (o) base[f] = o[f]; }
        });
        const others = sorted.slice(1);
        base.items.forEach(it => {
            const cands = [{ it, w: weight(it) }];
            others.forEach(p => {
                let best = null, bs = 0.6;
                p.items.forEach(o => { const s = Core.similarity(o.raw, it.raw); if (s > bs) { best = o; bs = s; } });
                if (best) cands.push({ it: best, w: weight(best) });
            });
            const votes = {};
            cands.forEach(c => {
                if (c.it.total != null) votes[c.it.total] = (votes[c.it.total] || 0) + c.w;
                if (c.it.alt != null) votes[c.it.alt] = (votes[c.it.alt] || 0) + 0.9;
            });
            const top = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
            if (top != null && +top !== it.total && votes[top] > (votes[it.total] || 0)) {
                const win = cands.find(c => c.it.total === +top);
                if (win) { it.total = win.it.total; it.qty = win.it.qty; it.unit = win.it.unit; it.flags = win.it.flags.slice(); it.alt = win.it.alt; }
                else { it.total = +top; it.flags = ['corrected']; it.alt = null; }
            }
            const kv = {};
            cands.forEach(c => { if (c.it.kdv != null) kv[c.it.kdv] = (kv[c.it.kdv] || 0) + 1; });
            const tk = Object.keys(kv).sort((a, b) => kv[b] - kv[a])[0];
            if (tk != null && (it.kdv == null || kv[tk] > kv[it.kdv])) it.kdv = +tk;
            // oy sonucu ile tutarlı hale gelen kalemin uyarısını kaldır
            if (it.unit != null && Math.abs(Math.round(it.qty * it.unit) - it.total) <= 1) it.flags = it.flags.filter(f => !WARN_FLAGS.includes(f));
        });
        return finalize(base);
        function weight(x) {
            let w = 1;
            if (!isWarn(x)) w += 1;
            if (x.unit != null && Math.abs(Math.round(x.qty * x.unit) - x.total) <= 1 && x.qty !== 1) w += 2;
            return w;
        }
    }

    // ---------- İsim güzelleştirme ----------
    // Yalnızca büyük/küçük harf ve bilinen kelimelerde 1 harflik OCR hatası düzeltilir. Kısaltma AÇILMAZ.
    const LEXICON = ['Sıvı', 'Sabun', 'Lavanta', 'Premium', 'Fairy', 'Kimyon', 'Bulaşık', 'Deterjan', 'Şampuan', 'Diş', 'Macun', 'Yoğurt', 'Süt', 'Peynir', 'Ekmek', 'Zeytin', 'Domates', 'Salatalık', 'Patates', 'Soğan', 'Limon', 'Elma', 'Muz', 'Portakal', 'Çilek', 'Avakado', 'Kabak', 'Tavuk', 'Döner', 'Kıyma', 'Makarna', 'Pirinç', 'Bulgur', 'Mercimek', 'Nohut', 'Fasulye', 'Un', 'Şeker', 'Tuz', 'Karabiber', 'Baharat', 'Sardalya', 'Ton', 'Balığı', 'Çay', 'Kahve', 'Su', 'Maden', 'Soda', 'Gazoz', 'Kola', 'Bira', 'Çikolata', 'Bisküvi', 'Gofret', 'Cips', 'Kraker', 'Dondurma', 'Ketçap', 'Mayonez', 'Hardal', 'Salça', 'Yağ', 'Ayçiçek', 'Zeytinyağı', 'Tereyağı', 'Margarin', 'Yumurta', 'Tuvalet', 'Kağıdı', 'Peçete', 'Mendil', 'Sünger', 'Çöp', 'Poşet', 'Torba', 'Pil', 'Ekonomik', 'Ekonomi', 'Jumbo', 'Tuzsuz', 'Organik', 'Light', 'Zero', 'Black', 'Tea', 'Peach', 'Oshee', 'Dardanel', 'Beypazarı', 'Softtex', 'Rixol', 'Frosch', 'Aloevera', 'Ülker', 'Eti', 'Pınar', 'Sütaş', 'Torku', 'Banvit', 'Nescafe', 'Lipton', 'Coca', 'Cola', 'Fanta', 'Sprite', 'Pepsi', 'Efes', 'Tuborg', 'Ariel', 'Persil', 'Domestos', 'Colgate', 'Signal', 'Selpak', 'Papia', 'Hayat', 'Dalin', 'Pampers', 'Nivea', 'Dove', 'Rexona', 'Palmolive', 'Yudum', 'Komili', 'Knorr', 'Maggi', 'Danone', 'Activia', 'Nutella', 'Ariel', 'Vanish', 'Ace', 'Cif', 'Pril', 'Finish', 'Calgon', 'Comfort', 'Lenor', 'Yumoş'];
    const LEX_BY_FOLD = {};
    LEXICON.forEach(w => { LEX_BY_FOLD[Core.fold(w)] = w; });
    const LEX_KEYS = Object.keys(LEX_BY_FOLD);

    function snapWord(w) {
        const f = Core.fold(w);
        if (LEX_BY_FOLD[f]) return LEX_BY_FOLD[f];
        if (f.length < 5 || !/^[A-Z]+$/.test(f)) return null;
        const near = LEX_KEYS.filter(k => Math.abs(k.length - f.length) <= 1 && k.length >= 5 && Core.levenshtein(k, f) === 1);
        return near.length === 1 ? LEX_BY_FOLD[near[0]] : null;
    }

    function prettyName(raw) {
        return raw.split(/(\s+)/).map(tok => {
            if (/^\s+$/.test(tok) || !tok) return tok;
            return tok.split(/([.()\/\-]+)/).map(part => {
                if (!part || /^[.()\/\-]+$/.test(part)) return part;
                if (/^\d/.test(part)) return part.toLocaleLowerCase('tr');
                if (/^(gr|g|kg|ml|lt|l|cl|adet|x)$/i.test(part)) return part.toLocaleLowerCase('tr');
                if (part.length === 1) return part.toLocaleUpperCase('tr');
                const snapped = snapWord(part);
                if (snapped) return snapped;
                const low = part.toLocaleLowerCase('tr');
                return low.charAt(0).toLocaleUpperCase('tr') + low.slice(1);
            }).join('');
        }).join('');
    }

    return { parse, finalize, validate, isWarn, score, consensus, repairWithTotal, prettyName, reconcileQty, extractTrailingAmount, KDV_RATES };
});
