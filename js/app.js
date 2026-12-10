/* PayShare arayüzü */
(function () {
    'use strict';
    const C = PayCore, P = ReceiptParser, S = ReceiptScanner;
    const $ = (sel, root) => (root || document).querySelector(sel);
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

    // ---------- Depolama ----------
    const LS = { session: 'payshare.session.v2', settings: 'payshare.settings.v2', history: 'payshare.history.v2', aliases: 'payshare.aliases.v1', memory: 'payshare.memory.v1' };
    const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
    const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* kota dolu olabilir */ } };

    let settings = Object.assign({ mode: 'normal', useAI: false, aiKey: '', aiModel: 'claude-sonnet-5-5', memory: true, defaultAssign: 'none', theme: 'auto', shape: 'round', lang: 'tr' }, load(LS.settings, {}));
    let state = Object.assign({ payer: 'Yiğit', guests: [], items: [], receipt: null }, load(LS.session, {}));
    let aliases = load(LS.aliases, {});
    let memory = load(LS.memory, {});
    let thumbUrl = null, undoSnap = null, saveTimer = null;

    const people = () => C.FIXED_PEOPLE.concat(state.guests);
    function sanitize() {
        state.guests = (state.guests || []).filter(g => typeof g === 'string' && !C.FIXED_PEOPLE.includes(g));
        state.items = (state.items || []).map(it => Object.assign({ id: uid(), raw: '', name: '', qty: 1, unit: null, total: 0, kdv: null, flags: [], alt: null, assigned: [] }, it,
            { assigned: (it.assigned || []).filter(p => people().includes(p)) }));
        if (!people().includes(state.payer)) state.payer = 'Yiğit';
    }
    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const persist = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => store(LS.session, { payer: state.payer, guests: state.guests, items: state.items, receipt: state.receipt }), 250); };

    // ---------- i18n ----------
    function t(key, vars) {
        let s = (I18N[settings.lang] || I18N.tr)[key];
        if (s == null) s = I18N.tr[key] != null ? I18N.tr[key] : key;
        return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m)) : s;
    }
    function applyI18n() {
        document.documentElement.lang = settings.lang;
        $$('[data-i18n]').forEach(el => (el.textContent = t(el.dataset.i18n)));
        $$('[data-i18n-ph]').forEach(el => el.setAttribute('placeholder', t(el.dataset.i18nPh)));
        $$('[data-i18n-title]').forEach(el => el.setAttribute('title', t(el.dataset.i18nTitle)));
        $$('[data-i18n-aria]').forEach(el => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
        $('#btn-lang').textContent = settings.lang === 'tr' ? 'EN' : 'TR';
        $('#help-body').innerHTML = t('help');
        $('#privacy-body').innerHTML = t('privacy');
    }

    // ---------- DOM yardımcıları (kullanıcı metni asla innerHTML'e girmez) ----------
    function h(tag, props, ...kids) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'style') el.style.cssText = v;
            else if (k === 'dataset') Object.assign(el.dataset, v);
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'type' || k === 'inputMode') el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        kids.flat().forEach(c => { if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c)); });
        return el;
    }

    function toast(msg, opts) {
        opts = opts || {};
        const el = h('div', { class: 'toast' + (opts.type ? ' ' + opts.type : '') }, h('span', null, msg));
        if (opts.action) el.append(h('button', { type: 'button', onclick: () => { opts.action.fn(); el.remove(); } }, opts.action.label));
        $('#toasts').append(el);
        setTimeout(() => el.remove(), opts.action ? 7000 : 3800);
    }

    // ---------- Kişiler ----------
    const PEOPLE_COLORS = { 'Rüzgar': '#0e9f8e', 'Emre': '#7a5af8', 'Yavuz': '#e08a1e', 'Yiğit': '#e0457b' };
    const GUEST_COLORS = ['#2f7be5', '#7aa11a', '#a0785a', '#5b7c99', '#c24fb0', '#d4a017'];
    const colorOf = n => PEOPLE_COLORS[n] || GUEST_COLORS[Math.max(0, state.guests.indexOf(n)) % GUEST_COLORS.length];
    const chip = (name, pressed, onclick, extra) => h('button', Object.assign({ type: 'button', class: 'chip', style: '--pc:' + colorOf(name), 'aria-pressed': String(!!pressed), onclick }, extra || {}), h('i', { class: 'dot' }), name);

    function renderPeople() {
        const box = $('#payer-chips');
        box.replaceChildren(...people().map(p => {
            const isP = p === state.payer;
            const el = chip(p, isP, () => { state.payer = p; renderPeople(); updateDerived(); }, { role: 'radio', 'aria-checked': String(isP) });
            if (isP) el.append(h('em', { class: 'payer-badge' }, t('people.payerTag')));
            return el;
        }));
        $('#guest-list').replaceChildren(...state.guests.map(g => h('span', { class: 'guest', style: '--pc:' + colorOf(g) }, h('i', { class: 'dot' }), g,
            h('button', { type: 'button', 'aria-label': g + ' ×', onclick: () => removeGuest(g) }, '×'))));
    }
    function addGuest(name) {
        name = name.trim().replace(/\s+/g, ' ');
        const taken = people().some(p => C.fold(p) === C.fold(name));
        if (!name || taken) return toast(t('toast.guestInvalid'), { type: 'error' });
        state.guests.push(name);
        renderPeople(); renderItems(); updateDerived();
    }
    function removeGuest(name) {
        snapshotForUndo();
        state.guests = state.guests.filter(g => g !== name);
        state.items.forEach(it => (it.assigned = it.assigned.filter(p => p !== name)));
        if (state.payer === name) state.payer = 'Yiğit';
        renderPeople(); renderItems(); updateDerived();
        toast(name, { action: { label: t('toast.undo'), fn: undo } });
    }

    // ---------- Geri al ----------
    const snapshotForUndo = () => { undoSnap = JSON.stringify({ payer: state.payer, guests: state.guests, items: state.items, receipt: state.receipt }); };
    function undo() {
        if (!undoSnap) return;
        Object.assign(state, JSON.parse(undoSnap));
        sanitize(); renderAll();
    }

    // ---------- Kalemler ----------
    function newItem(over) {
        return Object.assign({ id: uid(), raw: '', name: '', qty: 1, unit: null, unitLabel: '', weight: false, total: 0, kdv: null, flags: [], alt: null, assigned: settings.defaultAssign === 'all' ? people() : [], auto: false }, over || {});
    }
    function itemFromParsed(pi) {
        let name = C.fuzzyGet(aliases, pi.raw);
        if (typeof name !== 'string' || !name) name = pi.simple ? pi.raw : P.prettyName(pi.raw);
        let assigned = settings.defaultAssign === 'all' ? people() : [], auto = false;
        if (settings.memory) {
            const m = C.fuzzyGet(memory, pi.raw);
            if (Array.isArray(m)) { assigned = m.filter(n => people().includes(n)); auto = assigned.length > 0; }
        }
        return newItem({ raw: pi.raw, name, qty: pi.qty, unit: pi.unit, unitLabel: pi.unitLabel || '', weight: !!pi.weight, total: pi.total || 0, kdv: pi.kdv, flags: pi.flags || [], alt: pi.alt || null, prev: pi.prev || null, assigned, auto });
    }
    function learnAlias(it, name) { if (it.raw && name) { aliases[C.normKey(it.raw)] = name; store(LS.aliases, aliases); } }
    function remember(it) { if (settings.memory && it.raw) { memory[C.normKey(it.raw)] = it.assigned.slice(); store(LS.memory, memory); } }

    const unitText = it => {
        const l = /GRAM|^GR$/i.test(it.unitLabel || '') ? 'g' : /L[İI]TRE|^LT$/i.test(it.unitLabel || '') ? 'lt' : 'kg';
        return it.weight
            ? t('item.weight', { q: it.qty.toLocaleString('tr-TR', { maximumFractionDigits: 3 }), l, u: C.fmt(it.unit) })
            : t('item.qty', { q: it.qty, u: C.fmt(it.unit) });
    };

    function buildRow(it) {
        const warn = P.isWarn(it);
        const row = h('div', { class: 'item' + (warn ? ' is-warn' : '') + (!it.assigned.length ? ' is-unassigned' : ''), dataset: { id: it.id } });
        const nameIn = h('input', {
            type: 'text', class: 'in-name', value: it.name, placeholder: t('item.name'), 'aria-label': t('item.name'), title: it.raw ? t('item.raw', { raw: it.raw }) : null,
            onchange: e => { const v = e.target.value.trim(); if (v && v !== it.name) learnAlias(it, v); it.name = v; updateDerived(); }
        });
        const priceIn = h('input', {
            type: 'text', inputMode: 'decimal', class: 'in-price', value: it.total ? C.toInput(it.total) : '', placeholder: '0,00', 'aria-label': t('item.price'),
            oninput: e => { const k = C.parseMoney(e.target.value); e.target.classList.toggle('bad', k === null && e.target.value.trim() !== ''); if (k !== null) { it.total = k; updateDerived(); } },
            onchange: e => {
                const k = C.parseMoney(e.target.value);
                if (k !== null) {
                    it.total = k;
                    if (it.unit != null && Math.abs(Math.round(it.qty * it.unit) - k) > 1) { it.qty = 1; it.unit = null; it.weight = false; }
                    it.flags = []; it.alt = null; it.prev = null;
                }
                row.replaceWith(buildRow(it)); updateDerived();
            }
        });
        row.append(h('div', { class: 'item-main' },
            h('span', { class: 'status', 'aria-hidden': 'true' }),
            nameIn,
            h('label', { class: 'price' }, priceIn, h('span', null, '₺')),
            h('button', { type: 'button', class: 'icon-btn x', 'aria-label': t('item.remove'), title: t('item.remove'), onclick: () => removeItem(it.id) }, '×')));

        const meta = [];
        if (it.unit != null && it.qty !== 1) meta.push(h('span', { class: 'meta' }, unitText(it)));
        if (it.kdv != null) meta.push(h('span', { class: 'meta' }, '%' + it.kdv));
        if (Number.isInteger(it.qty) && it.qty >= 2 && it.qty <= 12) meta.push(h('button', { type: 'button', class: 'link', onclick: () => splitItem(it) }, t('item.split', { n: it.qty })));
        if (meta.length) row.append(h('div', { class: 'item-meta' }, meta));

        const hints = [];
        it.flags.forEach(f => {
            if (!['amount-low', 'qty-mismatch', 'computed', 'corrected', 'digit-fixed', 'repaired'].includes(f)) return;
            const text = t('flag.' + f, { exp: it.alt != null ? C.fmt(it.alt) : '', prev: C.fmt(it.prev || 0), now: C.fmt(it.total) });
            hints.push(h('p', { class: 'hint' + (f === 'amount-low' || f === 'qty-mismatch' ? ' warn' : '') }, text));
        });
        if (it.alt != null && it.flags.includes('qty-mismatch')) {
            hints.push(h('button', { type: 'button', class: 'btn small', onclick: () => { it.total = it.alt; it.alt = null; it.flags = ['corrected']; row.replaceWith(buildRow(it)); updateDerived(); } }, t('item.fix', { v: C.fmt(it.alt) })));
        }
        if (it.auto) hints.push(h('p', { class: 'hint' }, t('flag.auto')));
        if (warn && it.raw) hints.push(h('p', { class: 'hint raw' }, t('item.raw', { raw: it.raw })));
        if (hints.length) row.append(h('div', { class: 'item-hints' }, hints));

        const chips = h('div', { class: 'chips small', role: 'group' }, people().map(p => chip(p, it.assigned.includes(p), () => toggleAssign(it, p, row), { dataset: { p } })),
            h('button', { type: 'button', class: 'chip all', onclick: () => toggleAll(it, row) }, t('item.all')));
        row.append(chips);
        return row;
    }
    function syncChips(row, it) {
        $$('.chip[data-p]', row).forEach(b => b.setAttribute('aria-pressed', String(it.assigned.includes(b.dataset.p))));
        row.classList.toggle('is-unassigned', !it.assigned.length);
    }
    function toggleAssign(it, p, row) {
        it.assigned = it.assigned.includes(p) ? it.assigned.filter(x => x !== p) : it.assigned.concat(p);
        it.auto = false; remember(it); syncChips(row, it); updateDerived();
    }
    function toggleAll(it, row) {
        it.assigned = it.assigned.length === people().length ? [] : people();
        it.auto = false; remember(it); syncChips(row, it); updateDerived();
    }
    function addItem() {
        const it = newItem();
        state.items.push(it);
        const row = buildRow(it);
        $('#item-list').append(row);
        $('.in-name', row).focus();
        updateDerived();
    }
    function removeItem(id) {
        snapshotForUndo();
        state.items = state.items.filter(i => i.id !== id);
        const row = $('.item[data-id="' + id + '"]');
        if (row) row.remove();
        updateDerived();
        toast(t('toast.itemRemoved'), { action: { label: t('toast.undo'), fn: undo } });
    }
    function splitItem(it) {
        const n = it.qty, idx = state.items.indexOf(it);
        const parts = C.splitAmount(it.total, Array.from({ length: n }, (_, i) => String(i)), 0);
        const items = Array.from({ length: n }, (_, i) => newItem({ raw: it.raw, name: it.name, total: parts[String(i)], kdv: it.kdv, assigned: [] }));
        snapshotForUndo();
        state.items.splice(idx, 1, ...items);
        renderItems(); updateDerived();
        toast(t('toast.split'), { action: { label: t('toast.undo'), fn: undo } });
    }
    function renderItems() {
        $('#item-list').replaceChildren(...state.items.map(buildRow));
        $('#items-empty').hidden = state.items.length > 0;
    }

    // ---------- Fiş raporu (canlı doğrulama) ----------
    // Use the same live receipt check everywhere, including when sharing.
    function receiptCheck() {
        const r = state.receipt;
        if (!r) return null;
        const v = P.validate({ items: state.items, total: r.total, totalKdv: r.totalKdv });
        const discounts = (r.unparsed || []).filter(u => u.kind === 'discount').length;
        const scanIncomplete = (r.unparsed || []).some(u => u.kind === 'scan');
        return { ...v, discounts, scanIncomplete, needsReview: v.sumOk !== true || discounts > 0 || scanIncomplete };
    }
    function receiptAlert(v, compact) {
        if (!v || !v.needsReview) return null;
        const mismatch = v.sumOk === false;
        const heading = t(mismatch ? 'report.mismatchTitle' : v.discounts ? 'report.discountTitle' : 'report.unknownTitle');
        const summary = mismatch ? t(v.diff > 0 ? 'report.over' : 'report.under', { diff: C.fmt(Math.abs(v.diff)) }) : t('report.sumUnknown');
        return h('div', { class: 'receipt-alert ' + (mismatch ? 'mismatch' : 'uncertain'), role: 'status' },
            h('strong', { class: 'receipt-alert-title' }, '⚠ ' + heading),
            mismatch ? h('div', { class: 'receipt-alert-amounts' },
                h('span', null, t('report.itemsRead'), h('b', null, C.fmt(v.itemsSum))),
                h('span', null, t('report.total'), h('b', null, C.fmt(v.total))),
                h('span', null, t('report.difference'), h('b', null, C.fmt(Math.abs(v.diff))))) : null,
            mismatch || v.sumOk !== true ? h('p', null, summary) : null,
            v.discounts ? h('p', null, t('report.discountUnread', { n: v.discounts })) : null,
            v.scanIncomplete ? h('p', null, t('toast.ocrRead')) : null,
            compact ? h('button', { type: 'button', class: 'btn small', onclick: () => $('#report').scrollIntoView({behavior:'smooth',block:'center'}) }, t('report.review')) : null);
    }
    function renderReport() {
        const box = $('#report'), r = state.receipt, stamp = $('#receipt-stamp');
        if (!r) {
            box.hidden = true; box.replaceChildren();
            if (stamp) stamp.hidden = true;
            return;
        }
        box.hidden = false;
        const v = receiptCheck();
        const flagged = state.items.filter(P.isWarn).length;
        if (stamp) {
            stamp.hidden = false;
            const okStamp = !v.needsReview && v.sumOk === true;
            stamp.className = 'receipt-stamp' + (okStamp ? '' : ' warn');
            stamp.textContent = t(okStamp ? 'report.stampOk' : 'report.stampCheck');
        }
        const checks = [];
        if (v.sumOk === true) checks.push(['ok', t('report.sumOk', { v: C.fmt(v.total) })]);
        else if (v.sumOk === false) checks.push(['bad', t('report.sumBad', { items: C.fmt(v.itemsSum), total: C.fmt(v.total), diff: C.fmt(Math.abs(v.diff)) })]);
        else checks.push(['info', t('report.sumUnknown')]);
        if (v.kdvOk === true) checks.push(['ok', t('report.kdvOk', { v: C.fmt(r.totalKdv) })]);
        else if (v.kdvOk === false) checks.push(['bad', t('report.kdvBad', { calc: C.fmt(v.kdvComputed), printed: C.fmt(r.totalKdv) })]);
        if (flagged) checks.push(['warn', t('report.flagged', { n: flagged })]);
        const allGood = !v.needsReview && v.kdvOk !== false && !flagged;
        const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);
        const src = r.source ? t('report.src.' + r.source, { n: r.passes || 1 }) : '';

        box.className = 'report' + (allGood ? ' good' : v.needsReview ? ' needs-review' : '');
        box.replaceChildren(...[
            receiptAlert(v, false),
            h('div', { class: 'report-head' },
                field(t('report.merchant'), h('input', { type: 'text', value: r.merchant || '', onchange: e => { r.merchant = e.target.value.trim(); persist(); } })),
                field(t('report.date'), h('input', { type: 'date', value: r.date || '', onchange: e => { r.date = e.target.value; persist(); } })),
                field(t('report.total'), h('input', { type: 'text', inputMode: 'decimal', value: r.total != null ? C.toInput(r.total) : '', placeholder: '0,00', onchange: e => { r.total = C.parseMoney(e.target.value); updateDerived(); } })),
                thumbUrl ? h('button', { type: 'button', class: 'thumb', 'aria-label': t('report.view'), onclick: () => { $('#receipt-img').src = thumbUrl; $('#dlg-image').showModal(); } }, h('img', { src: thumbUrl, alt: '' })) : null),
            h('ul', { class: 'checks' }, checks.map(([k, text]) => h('li', { class: k }, h('i', { 'aria-hidden': 'true' }), text))),
            src ? h('p', { class: 'muted src' }, src) : null,
            (r.unparsed && r.unparsed.length) ? h('details', { class: 'unparsed', open: v.discounts > 0 }, h('summary', null, t('report.unparsed') + ' (' + r.unparsed.length + ')'),
                h('ul', null, r.unparsed.map((u, i) => h('li', null, h('code', null, u.text),
                    u.amount != null ? h('button', { type: 'button', class: 'link', onclick: () => addUnparsed(i) }, t('report.addLine')) : null,
                    h('button', { type: 'button', class: 'link', onclick: () => { r.unparsed.splice(i, 1); updateDerived(); } }, t('report.dismiss')))))) : null].filter(Boolean));
    }
    function addUnparsed(i) {
        const u = state.receipt.unparsed[i];
        const a = P.extractTrailingAmount(u.text);
        const raw = (a ? u.text.slice(0, a.index) : u.text).replace(/[\s*#|]+$/, '').trim() || u.text;
        state.items.push(newItem({ raw, name: P.prettyName(raw), total: u.amount }));
        state.receipt.unparsed.splice(i, 1);
        renderItems(); updateDerived();
    }

    // ---------- Sonuç ----------
    function renderResult() {
        const body = $('#result-body');
        if (!state.items.length) { body.replaceChildren(h('p', { class: 'empty' }, t('result.empty'))); return; }
        const res = C.compute(state.items, people(), state.payer);
        const nodes = [];
        const review = receiptAlert(receiptCheck(), true);
        if (review) nodes.push(review);
        if (res.transfers.length) {
            nodes.push(h('p', { class: 'sub-label' }, t('result.transfersTitle')));
            nodes.push(h('div', { class: 'transfer-cards' }, res.transfers.map(tr =>
                h('div', { class: 't-card' },
                    h('span', { class: 't-route' }, tr.from, h('i', { class: 't-arrow', 'aria-hidden': 'true' }, '→'), tr.to),
                    h('b', { class: 't-val' }, C.fmt(tr.amount))))));
        }
        nodes.push(h('p', { class: 'sub-label' }, t('result.breakdownTitle')));
        people().forEach(p => {
            const r = res.per[p], isPayer = p === state.payer;
            let action = '';
            if (isPayer) action = t('result.share');
            else if (r.total > 0) action = t('result.give', { to: state.payer });
            else if (r.total < 0) action = t('result.get', { from: p });
            const amount = isPayer || r.total >= 0 ? r.total : -r.total;
            nodes.push(h('details', { class: 'person' + (isPayer ? ' payer' : '') + (!r.total ? ' zero' : ''), style: '--pc:' + colorOf(p) },
                h('summary', null,
                    h('span', { class: 'who' }, h('i', { class: 'dot' }), p, isPayer ? h('em', null, t('result.paid')) : null),
                    h('span', { class: 'amt' }, C.fmt(amount)),
                    h('span', { class: 'act' }, r.total ? action : '')),
                r.items.length ? h('ul', { class: 'share-list' }, r.items.map(x => h('li', null, h('span', null, x.name || '—'), x.n > 1 ? h('small', null, '÷' + x.n) : null, h('b', null, C.fmt(x.share))))) : null));
        });
        nodes.push(h('p', { class: 'result-total' }, t('result.totalLine', { v: C.fmt(res.itemsTotal), payer: state.payer })));
        if (res.unassignedCount) nodes.push(h('p', { class: 'alert' }, t('result.unassigned', { n: res.unassignedCount, v: C.fmt(res.unassigned) })));
        else if (!res.transfers.length) nodes.push(h('p', { class: 'muted' }, t('result.nobody')));
        body.replaceChildren(...nodes);
    }

    function renderDock() {
        const dock = $('#dock');
        if (!state.items.length) { dock.hidden = true; return; }
        const res = C.compute(state.items, people(), state.payer);
        dock.hidden = false;
        dock.replaceChildren(...[
            ...people().map(p => h('button', { type: 'button', class: 'pill' + (p === state.payer ? ' payer' : ''), style: '--pc:' + colorOf(p), onclick: () => $('#result').scrollIntoView({ behavior: 'smooth' }) },
                h('span', null, h('i', { class: 'dot' }), p), h('b', null, C.fmt(res.per[p].total, { noSymbol: true })))),
            res.unassignedCount ? h('button', { type: 'button', class: 'pill warn', onclick: () => $('#items').scrollIntoView({ behavior: 'smooth' }) }, h('span', null, '?'), h('b', null, C.fmt(res.unassigned, { noSymbol: true }))) : null].filter(Boolean));
    }

    function updateDerived() {
        const total = state.items.reduce((s, i) => s + (i.total || 0), 0);
        $('#items-total').textContent = C.fmt(total);
        const cntEl = $('#items-count');
        cntEl.textContent = state.items.length ? t('items.count', { n: state.items.length }) : '';
        cntEl.hidden = !state.items.length;
        $('#items-empty').hidden = state.items.length > 0;
        const hero = $('#hero');
        if (hero) hero.classList.toggle('has-items', state.items.length > 0);
        $$('.item').forEach(row => { const it = state.items.find(i => i.id === row.dataset.id); if (it) row.classList.toggle('is-warn', P.isWarn(it)); });
        renderReport(); renderResult(); renderDock(); persist();
    }
    function renderAll() { applyI18n(); renderPeople(); renderItems(); updateDerived(); }

    // ---------- Paylaşım ----------
    function shareText(detail) {
        const res = C.compute(state.items, people(), state.payer), r = state.receipt || {};
        const head = ['PayShare' + (r.merchant ? ' · ' + r.merchant : '') + (r.date ? ' · ' + r.date.split('-').reverse().join('.') : ''), t('result.totalLine', { v: C.fmt(res.itemsTotal), payer: state.payer }), ''];
        const lines = res.transfers.map(x => `${x.from} → ${x.to}: ${C.fmt(x.amount)}`);
        if (detail) {
            people().forEach(p => {
                const pr = res.per[p];
                if (!pr.items.length) return;
                lines.push('', `${p} (${C.fmt(pr.total)})`);
                pr.items.forEach(x => lines.push(`  ${x.name || '—'}${x.n > 1 ? ' ÷' + x.n : ''}: ${C.fmt(x.share)}`));
            });
        }
        if (res.unassignedCount) lines.push('', '⚠ ' + t('result.unassigned', { n: res.unassignedCount, v: C.fmt(res.unassigned) }));
        const check = receiptCheck();
        if (check && check.needsReview) lines.unshift('⚠ ' + (check.sumOk === false ? t('report.sumBad', {items:C.fmt(check.itemsSum),total:C.fmt(check.total),diff:C.fmt(Math.abs(check.diff))}) : t('report.review')), '');
        if (check && check.discounts) lines.unshift('⚠ ' + t('report.discountUnread', {n:check.discounts}));
        return head.concat(lines).join('\n');
    }
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); }
        catch (e) { const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
        toast(t('toast.copied'), { type: 'success' });
    }

    // ---------- Geçmiş ----------
    function saveHistory() {
        if (!state.items.length) return toast(t('toast.nothingToCopy'), { type: 'error' });
        const res = C.compute(state.items, people(), state.payer), r = state.receipt || {};
        const list = load(LS.history, []);
        list.unshift({ id: uid(), ts: Date.now(), title: r.merchant || '', date: r.date || '', total: res.itemsTotal, payer: state.payer, transfers: res.transfers,
            snapshot: JSON.parse(JSON.stringify({ payer: state.payer, guests: state.guests, items: state.items, receipt: state.receipt })) });
        store(LS.history, list.slice(0, 100));
        toast(t('toast.saved'), { type: 'success' });
    }
    function renderHistory() {
        const list = load(LS.history, []), box = $('#history-list');
        if (!list.length) { box.replaceChildren(h('p', { class: 'empty' }, t('history.empty'))); return; }
        box.replaceChildren(...list.map(e => h('div', { class: 'hist' },
            h('div', null, h('b', null, e.title || t('history.untitled')), h('small', null, new Date(e.ts).toLocaleString(settings.lang === 'tr' ? 'tr-TR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) + ' · ' + C.fmt(e.total))),
            h('ul', null, (e.transfers || []).map(x => h('li', null, `${x.from} → ${x.to}: ${C.fmt(x.amount)}`))),
            h('div', { class: 'btn-row' },
                h('button', { type: 'button', class: 'btn small', onclick: () => { snapshotForUndo(); Object.assign(state, JSON.parse(JSON.stringify(e.snapshot))); sanitize(); renderAll(); $('#dlg-history').close(); } }, t('history.load')),
                h('button', { type: 'button', class: 'btn small danger', onclick: () => { store(LS.history, load(LS.history, []).filter(x => x.id !== e.id)); renderHistory(); } }, t('history.delete'))))));
    }

    // ---------- Tarama ----------
    function setProgress(stage, progress) {
        const box = $('#scan-progress');
        box.hidden = stage == null;
        if (stage == null) return;
        $('#scan-stage').textContent = t('stage.' + stage);
        const bar = $('#scan-bar');
        box.classList.toggle('indeterminate', !progress);
        bar.style.width = progress ? Math.round(progress * 100) + '%' : '';
    }
    const setBusy = b => { ['#btn-upload', '#btn-camera', '#btn-text'].forEach(s => ($(s).disabled = b)); $('#dropzone').classList.toggle('busy', b); };

    function askChoice() {
        return new Promise(resolve => {
            const dlg = $('#dlg-choice');
            let done = false;
            const finish = v => { if (done) return; done = true; dlg.close(); resolve(v); };
            $$('[data-choice]', dlg).forEach(b => (b.onclick = () => finish(b.dataset.choice)));
            dlg.oncancel = () => finish('cancel');
            dlg.showModal();
        });
    }

    async function applyParsed(parsed) {
        if (!parsed || !parsed.items.length) { toast(t('toast.noItems'), { type: 'error' }); return false; }
        let mode = 'replace';
        if (state.items.some(i => i.total || i.name)) { mode = await askChoice(); if (mode === 'cancel') return false; }
        snapshotForUndo();
        const items = parsed.items.map(itemFromParsed);
        const rec = { merchant: parsed.merchant, date: parsed.date, time: parsed.time, receiptNo: parsed.receiptNo, total: parsed.total, totalKdv: parsed.totalKdv, source: parsed.source, passes: parsed.passes || 1, unparsed: parsed.unparsed || [] };
        if (mode === 'append' && state.receipt) {
            const o = state.receipt;
            state.receipt = Object.assign({}, rec, { merchant: o.merchant || rec.merchant, date: o.date || rec.date,
                total: o.total != null && rec.total != null ? o.total + rec.total : null, totalKdv: o.totalKdv != null && rec.totalKdv != null ? o.totalKdv + rec.totalKdv : null, unparsed: (o.unparsed || []).concat(rec.unparsed) });
            state.items = state.items.concat(items);
        } else if (mode === 'append') { state.receipt = rec; state.items = state.items.concat(items); }
        else { state.receipt = rec; state.items = items; }
        renderItems(); updateDerived();
        const review = receiptCheck();
        toast(review && review.needsReview ? t('report.review') : t('toast.scanned', { n: items.length }), { type: review && review.needsReview ? 'error' : 'success', action: { label: t('toast.undo'), fn: undo } });
        $('#items').scrollIntoView({ behavior: 'smooth' });
        return true;
    }

    let scanning = false;
    async function handleFile(file) {
        if (!file || scanning) return;
        if (file.type && !file.type.startsWith('image/') && !/\.(heic|heif|jpg|jpeg|png|webp)$/i.test(file.name || '')) return toast(t('toast.notImage'), { type: 'error' });
        scanning = true;
        setBusy(true);
        let url = null;
        try {
            let parsed = null;
            if (settings.useAI && settings.aiKey) {
                try { parsed = await S.scanWithAI(file, settings, e => setProgress(e.stage, e.progress)); }
                catch (e) { toast(t('toast.aiFail', { msg: String(e.message).replace(/^ai:/, '').slice(0, 80) }), { type: 'error' }); }
            }
            if (!parsed) parsed = await S.scanImage(file, { mode: settings.mode }, e => setProgress(e.stage, e.progress));
            url = URL.createObjectURL((parsed && parsed._previewBlob) || file);
            if (parsed && parsed._previewBlob) delete parsed._previewBlob;
            if (thumbUrl) URL.revokeObjectURL(thumbUrl);
            thumbUrl = url;
            await applyParsed(parsed);
        } catch (e) {
            console.error(e);
            if (url) URL.revokeObjectURL(url);
            const key = {'image-decode':'toast.imageDecode','engine-load':'toast.engineLoad','image-memory':'toast.imageMemory','scan-timeout':'toast.scanTimeout','ocr-read':'toast.ocrRead'}[e.code] || 'toast.scanFail';
            toast(t(key), { type: 'error' });
        } finally { scanning = false; setProgress(null); setBusy(false); }
    }
    async function handleText(text) {
        const parsed = ReceiptLines.parse(text);
        parsed.source = 'text';
        await applyParsed(parsed);
    }

    // ---------- Diyaloglar & ayarlar ----------
    const SAMPLE = `ÖRNEK MARKET LTD.
TARİH: 09/10/2026 FİŞ NO: 00075
SAAT : 19:33:12
2 ADET X 139,99 TL
FROSCH BUL.DTJ.ALOEVERA 75 %5 *279,98
FAIRY SIVI SABUN LAVANTA %5 *169,99
2 ADET X 79,99 TL
D.JUMBO SARDALYA EKO. 125G %5 *159,98
DARDANEL SARI KUTU EKONOMİ %5 *129,99
BEYPAZARI PREMIUM 750ML MA %10 *68,99
OSHEE BLACK TEA PEACH ZERO %10 *54,99
RIXOL SIVI SABUN LAVANTA E %5 *49,99
SOFTTEX OLUKLU BULAŞIK SÜN %16 *19,99
BESTA ALİ HAN ET DÖNER 700 %5 *549,99
KAJUN BAHARATI 50 GR. %5 *44,99
KIMYON TOZ (40 GR.) %5 *34,99
2 ADET X 79,99 TL
AVAKADO %0 *159,98
M OCE1005 5 PARCA OCEAN KA %16 *149,99
0,200 KİLOGRAM X 650,00 TL
KABAK JUMBO TUZSUZ %5 *130,00
0,470 KİLOGRAM X 990,00 TL
ADANA %0 *465,30
----------------------------------------
TOPKDV *108,52
TOPLAM *2.469,14
NAKİT ÖDEME TUTARI *2.469,14`;

    function applyTheme() {
        if (settings.theme === 'auto') document.documentElement.removeAttribute('data-theme');
        else document.documentElement.dataset.theme = settings.theme;
    }
    function applyShape() {
        const sh = settings.shape === 'sharp' ? 'sharp' : 'round';
        document.documentElement.dataset.shape = sh;
        if ($('#ico-round')) $('#ico-round').style.display = sh === 'sharp' ? 'none' : '';
        if ($('#ico-sharp')) $('#ico-sharp').style.display = sh === 'sharp' ? '' : 'none';
    }
    async function runLiveDemo() {
        await handleText(SAMPLE);
        const ps = people();
        if (ps.length >= 2 && state.items.length && state.items.every(i => !i.assigned.length)) {
            state.items.forEach((it, idx) => {
                if (idx % 4 === 0) it.assigned = ps.slice();
                else if (idx % 3 === 0) it.assigned = [ps[0], ps[1]];
                else it.assigned = [ps[idx % ps.length]];
            });
            renderItems(); updateDerived();
        }
    }
    const saveSettings = () => store(LS.settings, settings);

    function bindUI() {
        $('#year').textContent = new Date().getFullYear();
        $$('dialog').forEach(d => {
            d.addEventListener('click', e => { if (e.target === d && d.id !== 'dlg-choice') d.close(); });
            $$('[data-close]', d).forEach(b => b.addEventListener('click', () => d.close()));
        });
        $('#btn-lang').onclick = () => { settings.lang = settings.lang === 'tr' ? 'en' : 'tr'; saveSettings(); renderAll(); };
        $('#btn-theme').onclick = () => {
            const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
            settings.theme = dark ? 'light' : 'dark'; saveSettings(); applyTheme();
        };
        if ($('#btn-shape')) $('#btn-shape').onclick = () => {
            settings.shape = settings.shape === 'sharp' ? 'round' : 'sharp';
            saveSettings(); applyShape();
        };
        if ($('#btn-hero-upload')) $('#btn-hero-upload').onclick = () => $('#file-upload').click();
        if ($('#btn-try-sample')) $('#btn-try-sample').onclick = runLiveDemo;
        if ($('#btn-demo-inline')) $('#btn-demo-inline').onclick = runLiveDemo;
        $('#btn-help').onclick = () => $('#dlg-help').showModal();
        $('#link-privacy').onclick = e => { e.preventDefault(); $('#dlg-privacy').showModal(); };
        $('#btn-history').onclick = () => { renderHistory(); $('#dlg-history').showModal(); };
        $('#btn-settings').onclick = () => {
            $('#set-mode').value = settings.mode; $('#set-default').value = settings.defaultAssign; $('#set-memory').checked = settings.memory;
            $('#set-useai').checked = settings.useAI; $('#set-key').value = settings.aiKey; $('#set-model').value = settings.aiModel;
            $('#dlg-settings').showModal();
        };
        const bindSetting = (sel, key, get) => $(sel).addEventListener('change', e => { settings[key] = get(e.target); saveSettings(); });
        bindSetting('#set-mode', 'mode', el => el.value); bindSetting('#set-default', 'defaultAssign', el => el.value);
        bindSetting('#set-memory', 'memory', el => el.checked); bindSetting('#set-useai', 'useAI', el => el.checked);
        bindSetting('#set-key', 'aiKey', el => el.value.trim()); bindSetting('#set-model', 'aiModel', el => el.value.trim() || 'claude-sonnet-5-5');
        $('#btn-forget').onclick = () => { aliases = {}; memory = {}; store(LS.aliases, aliases); store(LS.memory, memory); toast(t('toast.forgot')); };

        // tarama girişleri
        $('#btn-upload').onclick = () => $('#file-upload').click();
        $('#btn-camera').onclick = () => $('#file-camera').click();
        $('#btn-text').onclick = () => $('#dlg-text').showModal();
        ['#file-upload', '#file-camera'].forEach(s => $(s).addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; }));
        const dz = $('#dropzone');
        dz.onclick = () => $('#file-upload').click();
        dz.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file-upload').click(); } };
        window.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('drag'); });
        window.addEventListener('dragleave', e => { if (!e.relatedTarget) dz.classList.remove('drag'); });
        window.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('drag'); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) handleFile(f); });
        document.addEventListener('paste', e => {
            const f = Array.from((e.clipboardData && e.clipboardData.files) || []).find(x => x.type.startsWith('image/'));
            if (f) { e.preventDefault(); handleFile(f); }
        });
        $('#btn-parse').onclick = () => { const v = $('#text-input').value; if (v.trim()) { $('#dlg-text').close(); handleText(v); } };
        $('#btn-sample').onclick = () => { $('#text-input').value = SAMPLE; };

        // kişiler / kalemler
        $('#guest-form').onsubmit = e => { e.preventDefault(); const i = $('#guest-input'); addGuest(i.value); i.value = ''; };
        $('#btn-add-item').onclick = addItem;
        $('#btn-all').onclick = () => { state.items.forEach(i => { i.assigned = people(); i.auto = false; remember(i); }); renderItems(); updateDerived(); };
        $('#btn-clear').onclick = () => { snapshotForUndo(); state.items.forEach(i => { i.assigned = []; i.auto = false; }); renderItems(); updateDerived(); toast(t('items.clearAssign'), { action: { label: t('toast.undo'), fn: undo } }); };
        $('#btn-reset').onclick = () => {
            snapshotForUndo();
            state.items = []; state.guests = []; state.receipt = null; state.payer = people().includes(state.payer) ? state.payer : 'Yiğit';
            if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
            renderAll();
            toast(t('toast.reset'), { action: { label: t('toast.undo'), fn: undo } });
        };

        // sonuç
        $('#btn-copy').onclick = () => state.items.length ? copyText(shareText($('#chk-detail').checked)) : toast(t('toast.nothingToCopy'), { type: 'error' });
        $('#btn-wa').onclick = () => state.items.length ? window.open('https://wa.me/?text=' + encodeURIComponent(shareText($('#chk-detail').checked)), '_blank', 'noopener') : toast(t('toast.nothingToCopy'), { type: 'error' });
        $('#btn-save').onclick = saveHistory;

        // geçmiş dışa/içe aktarma
        $('#btn-export').onclick = () => {
            const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(load(LS.history, []), null, 2)], { type: 'application/json' })), download: 'payshare-history.json' });
            document.body.append(a); a.click(); a.remove();
        };
        $('#btn-import').onclick = () => $('#file-import').click();
        $('#file-import').onchange = async e => {
            try {
                const data = JSON.parse(await e.target.files[0].text());
                if (!Array.isArray(data)) throw new Error('format');
                const cur = load(LS.history, []), ids = new Set(cur.map(x => x.id));
                const add = data.filter(x => x && x.id && x.snapshot && !ids.has(x.id));
                store(LS.history, cur.concat(add).sort((a, b) => b.ts - a.ts).slice(0, 100));
                renderHistory(); toast(t('toast.imported', { n: add.length }), { type: 'success' });
            } catch (err) { toast(t('toast.badFile'), { type: 'error' }); }
            e.target.value = '';
        };
        $('#btn-hclear').onclick = () => { if (confirm(t('history.confirmClear'))) { store(LS.history, []); renderHistory(); } };

        // kısayollar (Ctrl+X yalnızca metin seçili değilse kalem ekler; seçiliyse normal "kes" çalışır)
        document.addEventListener('keydown', e => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            const k = e.key.toLowerCase(), el = document.activeElement;
            if (k === 'x') {
                if (el && typeof el.selectionStart === 'number' && el.selectionStart !== el.selectionEnd) return;
                if (el && el.tagName === 'DIALOG') return;
                e.preventDefault(); addItem();
            } else if (k === 'y') { e.preventDefault(); $('#guest-input').focus(); }
        });
    }

    // ---------- Başlat ----------
    sanitize();
    applyTheme();
    applyShape();
    bindUI();
    renderAll();
})();
