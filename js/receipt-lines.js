/* PayShare: receipt price-line extraction & multi-pass consensus; never invent amounts. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.ReceiptLines = factory();
})(typeof self !== 'undefined' ? self : this, function makeSimple() {
    'use strict';

    const TR_MAP = { 'İ': 'I', 'I': 'I', 'ı': 'I', 'i': 'I', 'Ş': 'S', 'ş': 'S', 'Ğ': 'G', 'ğ': 'G', 'Ü': 'U', 'ü': 'U', 'Ö': 'O', 'ö': 'O', 'Ç': 'C', 'ç': 'C' };
    const fold = s => String(s || '').replace(/[İIıiŞşĞğÜüÖöÇç]/g, c => TR_MAP[c]).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    // Normalize unambiguous OCR artifacts around asterisk price markers without touching valid 4-digit prices (e.g. Erülkü *2516,69 / *1462,32):
    function normPriceArtifacts(s) {
        return String(s || '')
            .replace(/^(\s*[＊*xX×«»+]?\s*)([1-9]\d?)\s+(\d{3}\s*[,./'’]\s*\d{2}\s*)$/u, '$1$2.$3')
            .replace(/\b((?:T[O0A][PR]L[A4][MN]|KRED[I1]|KART[I1]|NAK[I1]T)[.\s]+[＊*xX×«»+]?\s*)(?:[Iİ|1]\s*[Zz2]|([1-9]\d?))\s+(\d{3}\s*[,./'’]\s*\d{2}\b)/iu, (_, pfx, d1, rest) => pfx + (d1 || '*2') + '.' + rest)
            .replace(/([＊*£xX]\s*\d{1,3})\)(\s*[,./]\s*[0-9OBIlSİ!|]{2}\b)/g, '$10$2')
            .replace(/(\d\s*[,./]\s*[0OÜü])[Dd]\b/g, '$10')
            .replace(/(\d\s*[,./]\s*)[Dd]([0OÜüDd])\b/g, '$100')
            .replace(/(\d\s*[,./])\s*[()](\d{2}\b)/g, '$1$2')
            .replace(/([＊*#×xX«»<“”"'¥£$€+]\s*[-−–]?\s*)[|Ilİ!](\s*[., ]\s*\d{3}\s*[,./'’ ]\s*\d{2}\b)/g, '$11$2')
            .replace(/(^|\s)[142]\s*([-−–]\s*\d{1,3}\s*[,./ ]\s*\d{2}\b)/g, '$1*$2')
            .replace(/(^|\s)[14][＊*]{1,2}(\d{2}\s*[,./]\s*\d{2}\b)/g, '$1*1$2')
            .replace(/(^|\s)[＊*]{2}(\d{2}\s*[,./]\s*\d{2}\b)/g, '$1*1$2')
            .replace(/([＊*])\s*[41](\d{3}\s*[,./]\s*\d{2}\b)/g, '$1$2');
    }

    const DIG = '[0-9OBIlSİ!|]';
    const plainPrice = '[\\-−–]?\\s*(?:' + DIG + '{1,3}(?:\\s*[.,]\\s*' + DIG + '{3})+|' + DIG + '+)\\s*[,./\'’]\\s*' + DIG + '{2}';
    const markedPrice = '[\\-−–]?\\s*(?:(?:' + DIG + '{1,3}(?:\\s*[.,]\\s*' + DIG + '{3})+|' + DIG + '+)\\s*[,./\'’»]\\s*' + DIG + '{2}|(?:\\d{1,3}(?:\\s*[.,]\\s*\\d{3})+|\\d{1,3})\\s+\\d{2})';
    const noisePunct = '[|.,:;\'\"“”’!()\\-/*»>«©®~—–_]';
    const suffix = '(?:(?:\\s*' + noisePunct + ')*\\s*(?:[\\p{L}]{1,3}|[0-9][\"“”\'])(?:\\s+[\\p{L}]{1,3})?|\\s{2,}[0-9](?!\\d))?(?:\\s*' + noisePunct + ')*\\s*$';
    const MARK_CHARS = '[＊*#×xX«»<“”"\'¥£$€+]';
    const marked = new RegExp(MARK_CHARS + '\\s*(' + markedPrice + ')' + suffix, 'iu');
    const plain = new RegExp('(?:^|\\s)(' + plainPrice + ')' + suffix, 'iu');
    const tax = /(?:(?:\s+|^)[(%％xX¥$#*kKYyVv&234<aAmMsSnN8]?|[%％xX¥$#*])\s*(?:0?0|0?1|0?5|0?8|0?9|10|16|18|20|[oO])\s*$/i;

    function cents(s) {
        const x = s.replace(/[OoÜü]/g, '0').replace(/[Bb]/g, '8').replace(/[Il|İ!]/g, '1').replace(/[Ss]/g, '5');
        const d = x.replace(/\D/g, '');
        return d.length >= 3 && d.length <= 11 ? Number(d) * (/^\s*[-−–]/.test(x) ? -1 : 1) : null;
    }

    function hasFuzzyCents(rawLine) {
        return !/(?:[,./'’»]|\d\.\d{3})\s*\d{2}(?!\d)/.test(String(rawLine || ''));
    }

    // Prefer a literal star and an unambiguous decimal price, even with isolated OCR edge noise far to the right.
    const strictStar = /[＊*]\s*([-−–]?\s*(?:(?:\d{1,3}(?:\s*[.,]\s*\d{3})+|\d+)\s*[,./'’]\s*\d{2}|\d{1,3}(?:\s*[.,]\s*\d{3})+\s+\d{2}))(?!\d)/gu;
    const harmlessTail = /^\s*(?:[^\d\s]+\s*)*(?:\s{2,}[0-9\p{L}]{1,2}\s*)?$/u;

    function extract(rawLine, allowPlain = false) {
        const line = normPriceArtifacts(rawLine);
        const hits = [...line.matchAll(strictStar)];
        if (hits.length === 1) {
            const m = hits[0], tail = line.slice(m.index + m[0].length);
            if (!/\d/.test(tail) || harmlessTail.test(tail)) {
                return { value: cents(m[1]), head: line.slice(0, m.index).replace(/[#*—–\-]+\s*$/, ''), marked: true };
            }
        }
        if (hits.length > 1) return null;
        // Reject lines with two distinct marked prices (ambiguous merged column)
        const multiMarked = line.match(new RegExp(MARK_CHARS + '\\s*\\d+[,.]\\d{2}\\b.*' + MARK_CHARS + '\\s*\\d+[,.]\\d{2}\\b', 'iu'));
        if (multiMarked) return null;
        const mm = line.match(marked);
        if (mm) return { value: cents(mm[1]), head: line.slice(0, mm.index).replace(/[—–\-]+\s*$/, ''), marked: true };
        if (allowPlain) {
            const pm = line.match(plain);
            if (pm) return { value: cents(pm[1]), head: line.slice(0, pm.index), marked: false };
        }
        return null;
    }

    function nameOf(head) {
        let s = head.trim().replace(/[\s—–\-]+$/, '').replace(/(?:\s+[oO0|()]+)+\s*$/, '').trim();
        s = s.replace(/(?:\s+|^)[(]*[%％xX¥$#*kKYyVv&234<aAmMsSnN8]\s*(?:0?0|0?1|0?5|0?8|0?9|10|16|18|20|[oO])\s*$/i, '')
             .replace(/\s+(?:[Aa4][1lI][6bBDd]|[xXvV&][05]|0?0|0?5|10|16|18|20)\s*$/, '')
             .replace(/[\s—–\-]+$/, '');
        return s.replace(/^[^\p{L}\d]+/u, '').replace(/[\s|.,:;*#«»“”"'()\[\]—–\-]+$/g, '').trim();
    }

    function lev(a, b) {
        a = String(a); b = String(b);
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

    function nameSim(a, b) {
        const ka = fold(a).replace(/[^A-Z0-9]+/g, ' ').trim();
        const kb = fold(b).replace(/[^A-Z0-9]+/g, ' ').trim();
        const m = Math.max(ka.length, kb.length);
        return m ? 1 - lev(ka, kb) / m : 1;
    }

    // Recognize common OCR variants of the discount label without treating a product name as a discount.
    function discountLabel(s) {
        const f = fold(s).replace(/[1|!]/g, 'I').replace(/0/g, 'O');
        const head = f.split(/[%＊*#×xX]/)[0];
        const words = head.match(/[A-Z]{2,}/g) || [];
        const target = 'INDIRIM';
        function near(w) {
            if (w === target) return true;
            if (Math.abs(w.length - target.length) > 1) return false;
            if (w.length === target.length) return [...w].filter((c, i) => c !== target[i]).length <= 2 && w[0] === 'I' || [...w].filter((c, i) => c !== target[i]).length <= 1;
            const a = w.length > target.length ? w : target, b = w.length > target.length ? target : w;
            return [...a].some((_, i) => a.slice(0, i) + a.slice(i + 1) === b);
        }
        const first = words[0] || '';
        return first === target ||
            ((first.length >= 6 && first.length <= 8) && near(first)) ||
            (words.length >= 2 && words[0].length >= 2 && near(words[0] + words[1])) ||
            (words.length >= 2 && (words[1].length >= 6 && words[1].length <= 8) && near(words[1])) ||
            words.some(w => (w.length >= 6 && w.length <= 8 && near(w)) || /^INDIR(?:IM|M)?$/.test(w));
    }

    function discountAmountOnly(s) {
        return /^[\s*#×xX«»<“”"'¥£$€+\-−–0-9OBIlS|.,/:;]+$/iu.test(s);
    }

    function fixQtyDigits(s) {
        return s.replace(/[Zz]/g, '2').replace(/[Oo]/g, '0').replace(/[Ss]/g, '5').replace(/[Il|]/g, '1');
    }

    // Parse "2 ADET X 54,99 TL", "6 X 54,49", "O 6 XxX 54,49", "0,622 KILOGRAM X 185,00 TL", "-0,650 KİLOGRAM X 250,00 TL", or "0,235 KİLOGRAM X 1.150,00 TL"
    function parseQtyExpected(raw, f) {
        const m = f.match(/(?:^|\s|[|"'«».,:—–\-)])([-−–]?)\s*([0-9OZSIL|]{0,3}[.,][0-9OZSIL|]{2,3}|[0-9OZSIL|]{1,3})\s*(?:(?:ADET|ADE|DET|AD|KILOGRAM|KILOGR|KILO|KG|GRAM|GR|LITRE|LT|[KX][I1A]L[O0A][G6SER]{1,2}[RA][MNK])\s*[X×*4£»YA]+|([X×]{1,3})\s+)\s*([0-9OZSIL|. ]+[,. ]\s*[0-9OZSIL|]{2})\b/);
        if (!m) return null;
        // Avoid matching product lines ending in "500GRx %0 *68,00" where m[4] would be the line price after %0
        const afterUnit = f.slice(m.index + m[0].length);
        const isShortBareX = Boolean(m[3]);
        if (/[*＊]/.test(m[0]) && /\p{L}{3}/u.test(f.slice(0, m.index))) return null;
        if (!isShortBareX && /\p{L}{4}/u.test(f.slice(0, m.index))) return null;
        if (isShortBareX && /\d{4,}/.test(f.slice(0, m.index))) return null;
        if (/\*\s*\d/.test(afterUnit) || /\d+[,.]\d{2}/.test(afterUnit)) return null;
        let qStr = fixQtyDigits(m[2]).replace(',', '.');
        if (qStr.startsWith('.')) qStr = '0' + qStr;
        const qty = parseFloat(qStr);
        const unit = cents(fixQtyDigits(m[4]));
        if (!Number.isFinite(qty) || qty <= 0 || qty > 200 || !unit || unit <= 0) return null;
        const sign = m[1] ? -1 : 1;
        return sign * Math.round(qty * unit);
    }

    function isCancelMarker(f) {
        return /(?:\*{1,3}\s*)?\b[I1|!][PR]T[A4]L\b/.test(f);
    }

    function hasName(s) {
        const str = String(s || '').trim();
        if (/^(?:[\p{L}\d]{1,2}\s+)*\d+\s*[xX×]+\s*$/u.test(str)) return false;
        if (/^(?:ADET|ADE|DET|KILOGRAM|KILOGR|KILO|KG|GRAM|GR|LITRE|LT)$/i.test(fold(str))) return false;
        return /\p{L}{3}/u.test(str) || /\b\p{L}{2}\s+\d+[.,]?\d*\s*\p{L}{1,3}\b/u.test(str);
    }

    function isRuleSeparator(raw) {
        return /^[\s\-_=~.*]{5,}$/.test(raw) && /[\-_=~]{4,}/.test(raw);
    }

    function parse(text) {
        const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const p = { merchant: null, date: null, time: null, receiptNo: null, total: null, totalKdv: null, totalConfirmed: false, items: [], unparsed: [], lines, source: 'ocr' };
        let ended = false, last = null, payment = null, footerPending = false, justSawTax = false, sawPayment = false;
        let pendingDiscount = null, pendingQty = null, sawQtyLine = false, pendingName = null, sawSeparatorAfterItems = false;
        let cancelPending = false, cancelQtyExp = null, orphanPrice = null;

        function unresolved(d) { p.unparsed.push({ text: d.text, amount: null, kind: 'discount' }); }
        function applyDiscount(item, value, text) {
            if (item && value !== 0 && Math.abs(value) <= item.total) {
                item.total -= Math.abs(value);
                item.discount = (item.discount || 0) + Math.abs(value);
                return true;
            }
            unresolved({ text });
            return false;
        }
        function applyCancellation(candName, absVal, rawText, requireNameMatch) {
            if (!absVal || absVal <= 0 || !p.items.length) { unresolved({ text: rawText }); return false; }
            let bestIdx = -1, bestSim = -1;
            for (let k = p.items.length - 1; k >= 0; k--) {
                const it = p.items[k];
                if (it.total < absVal) continue;
                const s = candName ? nameSim(it.raw, candName) : 0;
                if (s > bestSim) { bestSim = s; bestIdx = k; }
                if (s >= 0.75) break;
            }
            if (bestIdx < 0 || (requireNameMatch && bestSim < 0.50)) {
                if (!requireNameMatch && p.items[p.items.length - 1].total >= absVal) bestIdx = p.items.length - 1;
                else { unresolved({ text: rawText }); return false; }
            }
            const target = p.items[bestIdx];
            target.total -= absVal;
            if (target.total === 0) {
                p.items.splice(bestIdx, 1);
                last = p.items.length ? p.items[p.items.length - 1] : null;
            }
            return true;
        }

        function flushPendingQtyItem() {
            if (pendingName && pendingName.fromQty && pendingName.qtyExp > 0 && pendingName.qtyExp < 500000) {
                last = { raw: pendingName.name, name: null, qty: 1, unit: null, unitLabel: '', weight: false, total: pendingName.qtyExp, kdv: null, flags: [], alt: null, simple: true };
                p.items.push(last);
            }
            pendingName = null;
        }

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
            const raw = lines[lineIdx];
            const f = fold(raw), line = raw.replace(/^[\s|"'“”«».,:;—–_]+/, '');
            if (!p.date) {
                const d = raw.match(/\b(\d{2})[/.](\d{2})[/.](20\d{2})\b/);
                if (d && +d[2] >= 1 && +d[2] <= 12 && +d[1] >= 1 && +d[1] <= 31) p.date = `${d[3]}-${d[2]}-${d[1]}`;
            }
            if (!p.time) {
                const tm = f.match(/\bSAA[T7]?\s*[:;.]?\s*(\d{2})[:.](\d{2})/);
                if (tm && +tm[1] < 24 && +tm[2] < 60) p.time = `${tm[1]}:${tm[2]}`;
            }
            if (!p.receiptNo) {
                const rn = f.match(/\bFIS\s*N[O0]?\s*[:;.]?\s*(\d{3,8})\b/);
                if (rn) p.receiptNo = rn[1];
            }
            if (!p.merchant && /^[\p{L}\s.]+(?:LTD|LIMITED|MARKET|TRADING|ITHALAT)\b/iu.test(line) && !/\b(?:V\.?D|CAD|SOK|SK|KAMPUS|FAX)\b/.test(f)) {
                p.merchant = line.replace(/\s{2,}/g, ' ').trim();
            }

            if (pendingDiscount) {
                const discNorm = raw.replace(/([142*])\s*[:]\s*(\d{1,3}\s*[,./]\s*\d{2}\b)/, '*-$2');
                const a = discountAmountOnly(discNorm) ? extract(discNorm, true) : extract(discNorm, false);
                if (a && a.value != null && (discountAmountOnly(discNorm) || a.value < 0)) {
                    applyDiscount(pendingDiscount.item, a.value, pendingDiscount.text + ' ' + raw);
                    pendingDiscount = null;
                    continue;
                }
                unresolved(pendingDiscount); pendingDiscount = null;
            }

            if (!ended && isCancelMarker(f)) {
                flushPendingQtyItem();
                cancelPending = true; cancelQtyExp = null; pendingQty = null; sawQtyLine = false;
                continue;
            }

            if (isRuleSeparator(raw)) {
                flushPendingQtyItem();
                if (p.items.length > 0) sawSeparatorAfterItems = true;
                pendingQty = null; sawQtyLine = false; cancelPending = false; cancelQtyExp = null;
                continue;
            }

            const curOrphanPrice = orphanPrice;
            orphanPrice = null;
            const rawExtract = extract(raw, true);
            const headAlpha = rawExtract ? fold(rawExtract.head).replace(/[^A-Z]/g, '') : f.replace(/[^A-Z]/g, '');
            const inBottomHalf = lineIdx >= lines.length * 0.50;

            // KDV summary table header ("KDV TUTARI KDV'Lİ TOPLAM", "KDV Orani KDV Dahil Tutar")
            const kdvTable = p.items.length > 0 && (/\b(?:[KU0O]D[VY]\s*TUTAR|[KU0O]D[VY]\s*ORAN|[KU0O]D[VY]\s*DAH[I1]L|[KU0O]D[VY]['\s]*L[I1]\s*T[O0]P|TUTARI\s+.*T[O0]P|MATRAH)\b/.test(f) || /^\s*KDV\s*$/.test(f));
            const totalLabel = !kdvTable && !sawPayment && (/\b(?:TOPLAM|T0PLAM|TORLAM|T0RLAM|WOPLAM|TAPLAM|OPLAM|TOPLAN|T0PLAN|ROPLAM|TOPLM)\b/.test(f) || /\b[TRW]?[O0A][PRB]L\s+AM\b/.test(f) || (p.items.length > 0 && /\bT[O0]PLA["”'’*.\s]/.test(f))) &&
                !/\b(?:ARA|[KU0O]D[VY]|TUTAR|L[I1]\s+T[O0]PLAM)\b/.test(f);
            const nextF = fold(lines[lineIdx + 1] || '');
            const nextLooksFooter = /\b(?:TOPLAM|T0PLAM|TORLAM|KREDI|KART[I1]|NAKIT)\b/.test(nextF) || /^\s*(?:M|NM|AM|LAM)\b/.test(nextF);
            const occludedTax = !kdvTable && p.items.length > 0 && !pendingName &&
                rawExtract && rawExtract.value > 0 && !tax.test(rawExtract.head) &&
                ((headAlpha.length >= 2 && headAlpha.length <= 6 && /^(?:T[A-Z]{0,3}[CKB]?[DO0B][VYU]|D[VY])$/.test(headAlpha)) ||
                 (nextLooksFooter && headAlpha.length >= 1 && headAlpha.length <= 4 && /[VWYU]$/.test(headAlpha)));
            const taxLabel = !kdvTable && p.items.length > 0 && (/\b(?:TOPKDV|T0PKDV|TOPKD[NV]*[VYU]|OPKD[VYU]|PKD[VYU]|FOPKDV|TOPKOV|ROPKOV|OÖOPKDY|OOPKDY|TOPKOVY)\b/.test(f) || occludedTax);
            const payLabel = !kdvTable && p.items.length > 0 && /\b(?:KREDI|KART[I1]\b|NAKIT|ODEME|REDI\s*KAR|EDI\s*K\s*A|BANKA|KAFDI\s*KART|KAEDI\s*KART|KACDI\s*KART)\b/.test(f) && !(rawExtract && tax.test(rawExtract.head));
            // Never trigger footer end on line 1 header "***TEŞEKKÜRLER***" when p.items.length === 0!
            const otherFooter = p.items.length > 0 && /\b(?:TESEKKUR|YINE\s+BEKLER|EKU\s*NO|Z\s*NO|ONAY\s*KODU|TERMINAL|REFERANS|FIS\s*BELGESI|BELGE\s*NO|KASIYER)\b/.test(f);

            if (kdvTable) {
                flushPendingQtyItem();
                ended = true; last = null; pendingQty = null; sawQtyLine = false; footerPending = false; justSawTax = false; cancelPending = false;
                continue;
            }
            if (totalLabel || taxLabel || payLabel || otherFooter) {
                flushPendingQtyItem();
                ended = true; last = null; pendingQty = null; sawQtyLine = false; cancelPending = false;
                const a = rawExtract;
                if (taxLabel) {
                    if (a && a.value > 0 && p.totalKdv == null) p.totalKdv = a.value;
                    justSawTax = true;
                } else {
                    justSawTax = false;
                }
                if (totalLabel) {
                    const sumSoFar = p.items.reduce((s, it) => s + (it.total || 0), 0);
                    if (a && a.value > 0) {
                        if (p.items.length >= 4 && sumSoFar >= 20000 && a.value < sumSoFar * 0.35) {
                            if (p.totalKdv == null) p.totalKdv = a.value;
                            footerPending = true;
                            justSawTax = true;
                        } else {
                            p.total = a.value;
                            if (hasFuzzyCents(raw)) p.totalFuzzy = true;
                            footerPending = false;
                        }
                    } else {
                        footerPending = true;
                    }
                }
                if (payLabel) {
                    sawPayment = true;
                    footerPending = false;
                    if (a && a.value > 0 && !/\bPARA\s*UST/.test(f)) {
                        payment = a.value;
                        if (p.total != null && p.total === payment) p.totalConfirmed = true;
                    }
                }
                continue;
            }

            if (ended) {
                if (footerPending && !sawPayment && discountAmountOnly(raw)) {
                    const a = rawExtract;
                    if (a && a.value > 0) { p.total = a.value; footerPending = false; justSawTax = false; continue; }
                }
                if (p.total == null && !sawPayment) {
                    const a = extract(raw, false) || (justSawTax ? rawExtract : null);
                    const minPlausibleTotal = Math.max(p.totalKdv || 0, p.items.length >= 2 ? 500 : 0);
                    if (a && a.value > 0 && a.value >= minPlausibleTotal) {
                        const h = fold(a.head).replace(/[^A-Z]/g, '');
                        if (justSawTax && h.length <= 5) {
                            p.total = a.value; footerPending = false; justSawTax = false; continue;
                        }
                        if (/^(?:M|AM|LAM|PLAM)O?$/.test(h)) { p.total = a.value; footerPending = false; justSawTax = false; continue; }
                        if (h === '' && payment == null) { payment = a.value; justSawTax = false; continue; }
                    }
                } else if (payment == null && !sawPayment) {
                    const a = extract(raw, false);
                    if (a && a.value === p.total) p.totalConfirmed = true;
                }
                justSawTax = false;
                continue;
            }

            // Barcode lines MUST be filtered BEFORE any standalone-amount footer check so "#145#" or "#2010200002344#" never ends the receipt!
            if (/^\s*[#4*]\s*[\dOBIlS]{2,14}\s*[#4*$]?(?:\s*[^\d]{0,5})?$/i.test(raw) && (/[#$]/.test(raw) || /^\s*[#4]\d{7,}/.test(raw))) continue;
            if (/^[#|4*]?\d{7,}[#|4*$]?(?:\s+\S{1,3})?$/.test(raw) || /^\d{1,5}$/.test(raw)) continue;

            // Standalone marked positive amount (NOT starting with #) after items (e.g. POS-occluded TOPLAM/KREDİ KARTI)
            if (p.items.length > 0 && discountAmountOnly(raw) && !/[#4]\d{2,}/.test(raw) && !/^\s*#/.test(raw) && !pendingName) {
                const a = extract(raw, false);
                const sumSoFar = p.items.reduce((s, it) => s + (it.total || 0), 0);
                const minRatio = (sawSeparatorAfterItems || (inBottomHalf && lineIdx >= lines.length - 8)) ? 0.60 : 0.75;
                if (a && a.marked && a.value >= Math.max(500, sumSoFar * minRatio)) {
                    ended = true; last = null; pendingQty = null; sawQtyLine = false;
                    if (payment == null) payment = a.value;
                    continue;
                }
            }

            // A price-only negative amount is not a product; require a recognizable discount label (unless ** İPTAL ** was just seen).
            if (!ended && discountAmountOnly(raw)) {
                const a = rawExtract;
                if (a && a.value < 0) {
                    flushPendingQtyItem();
                    if (cancelPending) { applyCancellation('', Math.abs(a.value), raw, false); cancelPending = false; cancelQtyExp = null; }
                    else unresolved({ text: raw });
                    pendingQty = null; sawQtyLine = false;
                    continue;
                }
            }

            if (/^[\s#*|0-9.,\-]+$/.test(raw) || /\b(?:TARIH|SAAT|FIS\s*NO|V\.?\s*NO|VKN\s*:|KAMPUS[U]?|GÜZELYURT|GUZELYURT|LEFKOSA|DEMIRHAN|KALKANLI|YUVACIK|DIS\s*KAPI|SIRA\s*:|AID\s*:)\b/.test(f)) {
                flushPendingQtyItem();
                continue;
            }

            // Quantity / weight line MUST be checked BEFORE pendingName so "3 ADET X 29,99 TL" is never consumed as a split item price!
            const qExp = parseQtyExpected(raw, f);
            if (qExp != null) {
                flushPendingQtyItem();
                if (qExp < 0 || cancelPending) {
                    cancelPending = true;
                    cancelQtyExp = Math.abs(qExp);
                    pendingQty = null;
                    sawQtyLine = true;
                } else {
                    pendingQty = qExp;
                    sawQtyLine = true;
                }
                continue;
            }
            const isThreeDecWeight = /(?:^|\s)[-−–]?[\dOZSIL|]{0,2}[.,]\d{3}\s+[A-Z]{2,}/.test(f) && (/\bT[L1I]\b/.test(f) || /[X×*£Y]\s*\d/.test(f) || /\d+[,.]\d{2}/.test(f));
            if (isThreeDecWeight ||
                (/\b(?:ADET|ADE|DET|KILOGRAM|KILOGR|KILO|KG|GRAM|GR|LITRE|LT)\s*[xX×*4£]+\s*\d/i.test(f) &&
                (/^[\s\-−–\d.,Z|IlO]+(?:ADET|ADE|DET|KILOGRAM|KILOGR|KILO|KG|GRAM|GR|LITRE|LT)/i.test(f) || /\bT[L1I]\b/i.test(f))) ||
                /^\s*[-−–]?[\d.,Z|IlO]+\s*[xX×]\s*\d+[,.]\d{2}\s*$/.test(f) || /\bT[L1I]\s*\/\s*KG\b/.test(f) || /\b[KX][I1A]L[O0A][G6SER]{1,2}[RA][MNK]\b/i.test(f)) {
                flushPendingQtyItem();
                if (/^\s*[-−–]/.test(f)) cancelPending = true;
                pendingQty = null; sawQtyLine = true;
                continue;
            }

            // If previous line had a product name without price (curved receipt split) and this barcode/short line carries its price
            if (pendingName) {
                const pn = pendingName;
                const lineForSplit = raw.replace(/\b[Hh](\d{1,3}[,./]\d{2})\b/, '*$1');
                const splitExt = extract(lineForSplit, true);
                if (splitExt && splitExt.value != null && splitExt.value !== 0 && (splitExt.marked || pn.fromQty)) {
                    const hTrim = splitExt.head.replace(/[#4*]\d{2,14}[#4*$]?/g, '').trim();
                    const hToks = hTrim ? hTrim.split(/\s+/) : [];
                    const hClean = fold(hTrim).replace(/[^A-Z]/g, '');
                    const absSplit = Math.abs(splitExt.value);
                    const matchesQty = pn.qtyExp != null && lev(absSplit, pn.qtyExp) <= 1;
                    if ((matchesQty || hClean.length <= 4 || (hToks.length <= 2 && hClean.length <= 10 && pn.fromQty) || (hToks.length === 1 && hClean.length <= 6)) && !discountLabel(line)) {
                        const val = matchesQty ? pn.qtyExp : absSplit;
                        if (pn.isCancel || splitExt.value < 0) {
                            applyCancellation(pn.name, val, raw, !pn.isCancel);
                        } else {
                            last = { raw: pn.name, name: null, qty: 1, unit: null, unitLabel: '', weight: false, total: val, kdv: null, flags: [], alt: null, simple: true };
                            p.items.push(last);
                        }
                        pendingName = null; cancelPending = false; cancelQtyExp = null;
                        continue;
                    }
                }
                flushPendingQtyItem();
            }

            const discount = discountLabel(line);
            const discLine = discount ? line.replace(/([142*])\s*[:]\s*(\d{1,3}\s*[,./]\s*\d{2}\b)/, '*-$2') : line;
            let a = extract(discLine, true);
            const fromQty = sawQtyLine;
            sawQtyLine = false;

            if (discount) {
                pendingQty = null; cancelPending = false; cancelQtyExp = null;
                if (a && a.value != null) applyDiscount(last, a.value, raw);
                else pendingDiscount = { item: last, text: raw };
                continue;
            }

            // Handle ** İPTAL ** cancellation item line (either explicit cancelPending or named negative item matching an existing item)
            if (cancelPending || (a && a.value < 0 && hasName(nameOf(a.head)))) {
                const cName = nameOf(a ? a.head : line);
                const cExp = cancelQtyExp;
                const wasExplicitCancel = cancelPending;
                cancelPending = false; cancelQtyExp = null; pendingQty = null;
                let absVal = (a && a.value != null) ? Math.abs(a.value) : null;
                if (cExp != null && (absVal == null || (absVal !== cExp && lev(absVal, cExp) <= 1))) absVal = cExp;
                if (absVal == null && hasName(cName)) {
                    pendingName = { name: cName, fromQty: fromQty, qtyExp: cExp, isCancel: true };
                    continue;
                }
                if (absVal != null) {
                    applyCancellation(cName, absVal, raw, !wasExplicitCancel);
                    continue;
                }
            }

            const curQtyExp = pendingQty;
            pendingQty = null;
            if (curQtyExp != null) {
                if (a && a.value > 0 && a.value !== curQtyExp && lev(a.value, curQtyExp) <= 1) {
                    a = { value: curQtyExp, head: a.head, marked: a.marked };
                } else if (!a || a.value == null) {
                    const intPrefix = Math.floor(curQtyExp / 100);
                    const pm = line.match(new RegExp('^(.*?)\\s*' + MARK_CHARS + '?\\s*' + intPrefix + '\\s*[,./]?\\s*\\d{0,3}[^\\d]*$', 'iu'));
                    if (pm) a = { value: curQtyExp, head: pm[1], marked: true };
                }
            }

            if (!a || a.value == null) {
                const isHeaderLike = /\b(?:LTD|LIMITED|MARKET|TRADING|ITHALAT|IHRACAT|CAD|SOK|SOKAK|BEL|MERKEZ|TIC)\b/.test(f);
                if (curOrphanPrice != null && !isHeaderLike && hasName(nameOf(line)) && !/\*\s*[-−]/.test(line)) {
                    const nm = nameOf(line.replace(/\s+\d{1,3}[,./]\d?.*$/, ''));
                    if (hasName(nm)) {
                        last = { raw: nm, name: null, qty: 1, unit: null, unitLabel: '', weight: false, total: curOrphanPrice, kdv: null, flags: [], alt: null, simple: true };
                        p.items.push(last);
                        continue;
                    }
                }
                if (/\*\s*[-−]?\s*\d/.test(line)) { p.unparsed.push({ text: raw, amount: null }); last = null; continue; }
                const firstItemAfterHeader = p.items.length === 0 && (p.time != null || p.date != null || p.receiptNo != null);
                if ((fromQty || tax.test(line) || (firstItemAfterHeader && !isHeaderLike)) && hasName(nameOf(line))) {
                    pendingName = { name: nameOf(line), fromQty, qtyExp: curQtyExp, isCancel: false };
                }
                continue;
            }
            if (a.value < 0) { unresolved({ text: raw }); continue; }

            if (sawSeparatorAfterItems && !hasName(nameOf(a.head))) {
                const h = fold(a.head).replace(/[^A-Z]/g, '');
                if (/^(?:M|AM|LAM|PLAM)O?$/.test(h)) {
                    ended = true; last = null;
                    if (p.total == null) p.total = a.value;
                    continue;
                }
            }

            // Skewed #barcode# line carrying the next product's *price (e.g. "#145# *125,00" right above "YUSUF AKMANDOR ... %5")
            if (a.marked && /[＊*]\s*\d/.test(raw) && /#\s*[\dOBIlS]{2,14}/.test(a.head) && !hasName(nameOf(a.head.replace(/#\s*[\dOBIlS]{2,14}\s*#?/g, '')))) {
                orphanPrice = a.value;
                continue;
            }

            if (!a.marked && !tax.test(a.head) && !fromQty) {
                if (hasName(a.head)) p.unparsed.push({ text: raw, amount: null });
                continue;
            }
            const name = nameOf(a.head);
            if (!hasName(name) || /\b(?:TOPLAM|TOPKDV|KDV\s*TUTARI|KREDI|KARTI|NAKIT|ONAY\s*KODU|TERMINAL|SATIS)\b/.test(fold(name))) continue;
            last = { raw: name, name: null, qty: 1, unit: null, unitLabel: '', weight: false, total: a.value, kdv: null, flags: (a.marked || fromQty) ? [] : ['amount-low'], alt: null, simple: true };
            p.items.push(last);
        }

        flushPendingQtyItem();
        if (pendingDiscount) unresolved(pendingDiscount);
        if (p.total == null && payment != null) p.total = payment;
        return p;
    }

    const CONFUSABLE = { '0': '869', '1': '74', '2': '7', '3': '895', '4': '91', '5': '683', '6': '580', '7': '12', '8': '03695', '9': '8304' };

    function tryUniqueSingleDigitFix(p) {
        if (p.total == null || !p.items.length) return p;
        if (p.unparsed.some(u => u.kind === 'discount')) return p;
        const sum = p.items.reduce((s, i) => s + i.total, 0);
        if (sum === p.total) return p;
        const hits = [];
        p.items.forEach((it, idx) => {
            if (!it.total || it.discount) return;
            const str = String(it.total);
            for (let pos = 0; pos < str.length; pos++) {
                for (const alt of (CONFUSABLE[str[pos]] || '')) {
                    if (pos === 0 && alt === '0') continue;
                    const v = parseInt(str.slice(0, pos) + alt + str.slice(pos + 1), 10);
                    if (v > 0 && sum - it.total + v === p.total) hits.push({ idx, v });
                }
            }
        });
        if (hits.length === 1) {
            const copy = JSON.parse(JSON.stringify(p));
            copy.items[hits[0].idx].total = hits[0].v;
            return copy;
        }
        return p;
    }

    function pickBestTotal(list) {
        const kdvSet = new Set(list.map(p => p.totalKdv).filter(v => v != null && v > 0));
        const sums = list.filter(p => p.items.length > 0).map(p => p.items.reduce((s, i) => s + i.total, 0)).sort((a, b) => a - b);
        const refSum = sums.length ? sums[sums.length >> 1] : 0;
        const votes = new Map();
        for (const p of list) {
            if (p.total == null || p.total <= 0) continue;
            const sum = p.items.reduce((s, i) => s + i.total, 0);
            let w = p.totalFuzzy ? 0.45 : 1.0;
            if (p.totalConfirmed) w += 3;
            if (p.items.length > 0 && sum === p.total) w += 8;
            else if (refSum > 0 && Math.abs(p.total - refSum) <= Math.max(4000, refSum * 0.25)) w += 4;
            if (refSum >= 20000 && (p.total > refSum * 2.4 || p.total < refSum * 0.38 || (kdvSet.has(p.total) && refSum > p.total * 2))) {
                w *= 0.08;
            }
            votes.set(p.total, (votes.get(p.total) || 0) + w);
        }
        if (!votes.size) return null;
        return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    function scorePass(p) {
        const sum = p.items.reduce((s, i) => s + i.total, 0);
        const unresolved = p.unparsed.filter(u => u.kind === 'discount').length;
        return (p.items.length ? 0 : -10000) +
            (p.total != null ? (sum === p.total ? 10000 : -Math.min(500, Math.abs(sum - p.total) / 100)) : 0) +
            p.items.length * 10 - p.unparsed.length * 5 - unresolved * 40 - p.items.filter(i => i.flags.length).length * 2;
    }

    // Align two item lists by order + name/price similarity (Needleman-Wunsch)
    function alignItems(slots, items, passIdx) {
        const n = slots.length, m = items.length;
        const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
        const bt = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1:match, 2:up, 3:left
        const GAP = -0.35;
        for (let i = 1; i <= n; i++) { dp[i][0] = i * GAP; bt[i][0] = 2; }
        for (let j = 1; j <= m; j++) { dp[0][j] = j * GAP; bt[0][j] = 3; }
        for (let i = 1; i <= n; i++) {
            for (let j = 1; j <= m; j++) {
                const sSlot = slots[i - 1], it = items[j - 1];
                const ns = nameSim(sSlot.repName, it.raw);
                const priceEq = sSlot.obs.some(o => o.item.total === it.total);
                const priceNear = sSlot.obs.some(o => Math.abs(o.item.total - it.total) <= 100 || lev(o.item.total, it.total) <= 1);
                const posClose = Math.abs((i - 0.5) / Math.max(1, n) - (j - 0.5) / Math.max(1, m)) < 0.16;
                const ok = ns >= 0.42 || (priceEq && ns >= 0.18) || (posClose && priceNear && ns >= 0.22) || (posClose && ns >= 0.34);
                const matchScore = ok ? (ns + (priceEq ? 0.5 : (priceNear ? 0.25 : 0))) : -1.2;
                const c1 = dp[i - 1][j - 1] + matchScore;
                const c2 = dp[i - 1][j] + GAP;
                const c3 = dp[i][j - 1] + GAP;
                if (c1 >= c2 && c1 >= c3 && matchScore > -0.5) { dp[i][j] = c1; bt[i][j] = 1; }
                else if (c2 >= c3) { dp[i][j] = c2; bt[i][j] = 2; }
                else { dp[i][j] = c3; bt[i][j] = 3; }
            }
        }
        const out = [];
        let i = n, j = m;
        while (i > 0 || j > 0) {
            const dir = bt[i][j];
            if (i > 0 && j > 0 && dir === 1) {
                const slot = slots[i - 1];
                slot.obs.push({ passIdx, item: items[j - 1] });
                if (items[j - 1].raw.length > slot.repName.length && !items[j - 1].flags.length) slot.repName = items[j - 1].raw;
                out.push(slot);
                i--; j--;
            } else if (i > 0 && (j === 0 || dir === 2)) {
                out.push(slots[i - 1]);
                i--;
            } else {
                out.push({ repName: items[j - 1].raw, obs: [{ passIdx, item: items[j - 1] }] });
                j--;
            }
        }
        return out.reverse();
    }

    function mergeConsensus(candidates, bestTotal) {
        if (candidates.length < 2) return null;
        const ranked = candidates.slice().sort((a, b) => scorePass(b) - scorePass(a)).slice(0, 5);
        const base = ranked[0];
        if (!base.items.length) return null;

        let slots = base.items.map(it => ({ repName: it.raw, obs: [{ passIdx: 0, item: it }] }));
        for (let k = 1; k < ranked.length; k++) {
            if (!ranked[k].items.length) continue;
            slots = alignItems(slots, ranked[k].items, k);
        }

        const kept = [];
        const optional = [];
        for (const sl of slots) {
            const hasBase = sl.obs.some(o => o.passIdx === 0);
            if (hasBase || sl.obs.length >= 2) kept.push(sl);
            else optional.push({ slot: sl, afterIdx: kept.length - 1 });
        }
        if (!kept.length) return null;

        // Build observed amount options per slot (strictly from actual OCR readings)
        const slotChoices = kept.map(sl => {
            const rawAmts = sl.obs.map(o => o.item.total);
            const byAmt = new Map();
            for (const o of sl.obs) {
                const amt = o.item.total;
                let w = (o.passIdx === 0 ? 1.15 : 1.0) + (o.item.flags.length ? 0 : 0.4) + (o.item.discount ? 0.5 : 0);
                // If *1XX,XX was misread as 4XX,XX in one pass while another pass read 1XX,XX (exact 300.00 diff), prefer 1XX,XX
                if (amt >= 40000 && amt < 50000 && rawAmts.includes(amt - 30000)) w -= 1.2;
                const cur = byAmt.get(amt) || { w: 0, item: o.item };
                cur.w += w;
                if (o.item.raw.length > cur.item.raw.length) cur.item = o.item;
                byAmt.set(amt, cur);
            }
            return [...byAmt.entries()].sort((a, b) => b[1].w - a[1].w).map(([amt, info]) => ({ amt, item: info.item, w: info.w }));
        });

        let chosenItems = slotChoices.map(ch => JSON.parse(JSON.stringify(ch[0].item)));
        let sum = chosenItems.reduce((s, i) => s + i.total, 0);
        let recoveredDiscountCount = 0;

        function optimizeVarSlots() {
            if (bestTotal == null || sum === bestTotal) return;
            const varIdx = [];
            slotChoices.forEach((ch, idx) => { if (ch.length > 1) varIdx.push(idx); });
            if (varIdx.length > 0 && varIdx.length <= 9) {
                const fixedSum = chosenItems.reduce((s, it, idx) => varIdx.includes(idx) ? s : s + it.total, 0);
                let bestCombo = null, bestDiff = Math.abs(sum - bestTotal);
                function dfs(pos, acc, picks) {
                    if (pos === varIdx.length) {
                        const d = Math.abs(acc - bestTotal);
                        if (d < bestDiff) { bestDiff = d; bestCombo = picks.slice(); }
                        return;
                    }
                    const sIdx = varIdx[pos];
                    for (let c = 0; c < Math.min(3, slotChoices[sIdx].length); c++) {
                        picks.push(c);
                        dfs(pos + 1, acc + slotChoices[sIdx][c].amt, picks);
                        picks.pop();
                        if (bestDiff === 0) return;
                    }
                }
                dfs(0, fixedSum, []);
                if (bestCombo && bestDiff < Math.abs(sum - bestTotal)) {
                    varIdx.forEach((sIdx, k) => {
                        chosenItems[sIdx] = JSON.parse(JSON.stringify(slotChoices[sIdx][bestCombo[k]].item));
                    });
                    sum = chosenItems.reduce((s, i) => s + i.total, 0);
                }
            }
        }

        optimizeVarSlots();

        // If sum < bestTotal and clean single-pass items exist at gap slots, include the subset that best approaches bestTotal
        if (bestTotal != null && sum < bestTotal && optional.length > 0) {
            const cleanOpts = optional.filter(o => !o.slot.obs[0].item.flags.length && o.slot.obs[0].item.total > 0).slice(0, 10);
            let bestMask = 0, bestDiff = Math.abs(bestTotal - sum);
            const mCount = cleanOpts.length;
            for (let mask = 1; mask < (1 << mCount); mask++) {
                let add = 0;
                for (let b = 0; b < mCount; b++) if (mask & (1 << b)) add += cleanOpts[b].slot.obs[0].item.total;
                const d = Math.abs(bestTotal - (sum + add));
                if (d < bestDiff && (sum + add <= bestTotal + 2500)) { bestDiff = d; bestMask = mask; }
            }
            if (bestMask > 0) {
                const toIns = [];
                for (let b = 0; b < mCount; b++) if (bestMask & (1 << b)) toIns.push(cleanOpts[b]);
                toIns.sort((a, b) => b.afterIdx - a.afterIdx);
                for (const o of toIns) {
                    const ins = JSON.parse(JSON.stringify(o.slot.obs[0].item));
                    if (ins.discount) recoveredDiscountCount++;
                    chosenItems.splice(o.afterIdx + 1, 0, ins);
                    slotChoices.splice(o.afterIdx + 1, 0, [{ amt: ins.total, item: ins, w: 1 }]);
                    sum += ins.total;
                }
                optimizeVarSlots();
            }
        }

        let remUnparsed = base.unparsed.slice();
        if (recoveredDiscountCount > 0) {
            let drop = recoveredDiscountCount;
            remUnparsed = remUnparsed.filter(u => (u.kind === 'discount' && drop > 0) ? (drop--, false) : true);
        }
        if (sum === bestTotal && ranked.some(r => !r.unparsed.some(u => u.kind === 'discount'))) {
            remUnparsed = [];
        }

        const merged = Object.assign({}, base, {
            total: bestTotal != null ? bestTotal : base.total,
            totalKdv: base.totalKdv || (ranked.find(r => r.totalKdv != null) || {}).totalKdv || null,
            merchant: base.merchant || (ranked.find(r => r.merchant) || {}).merchant || null,
            date: base.date || (ranked.find(r => r.date) || {}).date || null,
            time: base.time || (ranked.find(r => r.time) || {}).time || null,
            receiptNo: base.receiptNo || (ranked.find(r => r.receiptNo) || {}).receiptNo || null,
            items: chosenItems,
            unparsed: remUnparsed
        });
        return merged;
    }

    function choose(list) {
        if (!list || !list.length) return parse('');
        const bestTotal = pickBestTotal(list);
        const allFuzzyTotal = bestTotal != null && list.filter(p => p.total === bestTotal).every(p => p.totalFuzzy);
        const candidates = list.map(p => {
            if (bestTotal == null) return p;
            if (p.total == null || (bestTotal >= 5000 && (p.total > bestTotal * 2.4 || p.total < bestTotal * 0.38))) {
                return Object.assign({}, p, { total: bestTotal });
            }
            return p;
        });

        // 1. If any single pass already verifies exact sum === total with no unresolved discounts, prefer it immediately.
        const exact = candidates.filter(p => p.items.length > 0 && p.total != null &&
            p.items.reduce((s, i) => s + i.total, 0) === p.total &&
            !p.unparsed.some(u => u.kind === 'discount'));
        if (exact.length) return exact.sort((a, b) => scorePass(b) - scorePass(a))[0];

        // 2. Try multi-pass aligned consensus + unique single-digit confusable repair
        const merged = mergeConsensus(candidates, bestTotal);
        const pool = candidates.slice();
        if (merged) pool.push(merged);
        const repairedPool = pool.map(tryUniqueSingleDigitFix).map(p => {
            if (allFuzzyTotal && p.total === bestTotal && p.items.length >= 3 &&
                !p.items.some(i => i.flags && i.flags.length) && !p.unparsed.some(u => u.kind === 'discount')) {
                const sum = p.items.reduce((s, i) => s + i.total, 0);
                if (Math.floor(sum / 100) === Math.floor(bestTotal / 100)) {
                    return Object.assign({}, p, { total: sum });
                }
            }
            return p;
        });
        return repairedPool.sort((a, b) => scorePass(b) - scorePass(a))[0] || parse('');
    }

    return { parse, choose };
});

