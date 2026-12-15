/* PayShare arayüzü */
(function () {
    'use strict';
    const C = PayCore, P = ReceiptParser, S = ReceiptScanner;
    const $ = (sel, root) => (root || document).querySelector(sel);
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

    // ---------- Depolama ----------
    const LS = {
        session: 'payshare.session.v2',
        settings: 'payshare.settings.v2',
        history: 'payshare.history.v2',
        aliases: 'payshare.aliases.v1',
        memory: 'payshare.memory.v1',
        ibans: 'payshare.ibans.v1'
    };
    const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
    const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* kota dolu olabilir */ } };

    let settings = Object.assign(
        { mode: 'normal', useAI: false, aiKey: '', aiModel: 'claude-sonnet-5-5', memory: true, defaultAssign: 'none', theme: 'auto', shape: 'round', lang: 'tr', hiddenFixed: [] },
        load(LS.settings, {})
    );
    const savedSession = load(LS.session, {});
    let state = Object.assign(
        { payer: 'Yiğit', guests: [], hiddenFixed: settings.hiddenFixed || [], items: [], receipt: null },
        savedSession
    );
    if (!Array.isArray(savedSession.hiddenFixed)) state.hiddenFixed = Array.isArray(settings.hiddenFixed) ? settings.hiddenFixed.slice() : [];

    let aliases = load(LS.aliases, {});
    let memory = load(LS.memory, {});
    let ibans = load(LS.ibans, {});
    let thumbUrl = null, undoSnap = null, saveTimer = null;
    let editPeopleMode = false, ibanOpen = false, lastIbanPayer = null;
    let itemFilter = 'all', itemQuery = '';

    const people = () => C.FIXED_PEOPLE.filter(p => !(state.hiddenFixed || []).includes(p)).concat(state.guests);
    function sanitize() {
        state.hiddenFixed = Array.isArray(state.hiddenFixed)
            ? Array.from(new Set(state.hiddenFixed.filter(g => typeof g === 'string' && C.FIXED_PEOPLE.includes(g))))
            : [];
        state.guests = (state.guests || []).filter(g => typeof g === 'string' && g.trim() && !C.FIXED_PEOPLE.includes(g));
        if (!people().length) state.hiddenFixed = [];
        const active = people();
        state.items = (state.items || []).map(it => Object.assign(
            { id: uid(), raw: '', name: '', qty: 1, unit: null, total: 0, kdv: null, flags: [], alt: null, assigned: [] },
            it,
            { assigned: (it.assigned || []).filter(p => active.includes(p)) }
        ));
        if (!active.includes(state.payer)) state.payer = active[0] || 'Yiğit';
    }
    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const persist = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => store(LS.session, {
            payer: state.payer,
            guests: state.guests,
            hiddenFixed: state.hiddenFixed,
            items: state.items,
            receipt: state.receipt
        }), 250);
    };
    const saveSettings = () => store(LS.settings, settings);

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

    // ---------- Kişiler & İsteğe Bağlı IBAN ----------
    const PEOPLE_COLORS = { 'Rüzgar': '#0e8547', 'Emre': '#1a64db', 'Yavuz': '#8b2fc9', 'Yiğit': '#d63626' };
    const GUEST_COLORS = ['#c96a04', '#0b8499', '#cc2570', '#568203', '#4a43c9', '#8a4f2b'];
    const colorOf = n => PEOPLE_COLORS[n] || GUEST_COLORS[Math.max(0, state.guests.indexOf(n)) % GUEST_COLORS.length];
    const chip = (name, pressed, onclick, extra) => h('button', Object.assign({ type: 'button', class: 'chip', style: '--pc:' + colorOf(name), 'aria-pressed': String(!!pressed), onclick }, extra || {}), h('i', { class: 'dot' }), name);

    function formatIban(raw) {
        const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 34);
        return clean.replace(/(.{4})/g, '$1 ').trim();
    }
    const currentPayerIban = () => (ibans[state.payer] || '').trim();

    function syncIbanUI(forceInput) {
        const val = currentPayerIban();
        const lbl = $('#iban-label'), inp = $('#iban-input'), badge = $('#iban-badge'), box = $('#iban-box'), tog = $('#iban-toggle');
        if (lbl) lbl.textContent = t('people.ibanLabel', { name: state.payer });
        if (inp && (forceInput || lastIbanPayer !== state.payer || document.activeElement !== inp)) {
            inp.value = val;
            lastIbanPayer = state.payer;
        }
        if (badge) badge.hidden = !val;
        if (box) box.hidden = !ibanOpen;
        if (tog) tog.setAttribute('aria-expanded', String(ibanOpen));
        const chkWrap = $('#chk-iban-wrap'), copyBtn = $('#btn-copy-iban');
        if (chkWrap) chkWrap.hidden = !val;
        if (copyBtn) copyBtn.hidden = !val;
    }

    function renderPeople() {
        const panel = $('#people'), editBtn = $('#btn-edit-people'), restoreBtn = $('#btn-restore-people');
        if (panel) panel.classList.toggle('is-editing', editPeopleMode);
        if (editBtn) {
            editBtn.textContent = t(editPeopleMode ? 'people.editDone' : 'people.edit');
            editBtn.classList.toggle('active', editPeopleMode);
        }
        if (restoreBtn) restoreBtn.hidden = !(state.hiddenFixed && state.hiddenFixed.length);

        const box = $('#payer-chips');
        box.replaceChildren(...people().map(p => {
            const isP = p === state.payer;
            const el = chip(p, isP, () => { state.payer = p; renderPeople(); updateDerived(); }, { role: 'radio', 'aria-checked': String(isP) });
            if (isP) el.append(h('em', { class: 'payer-badge' }, t('people.payerTag')));
            if (!editPeopleMode) return el;
            return h('span', { class: 'chip-wrap' },
                el,
                h('button', { type: 'button', class: 'chip-rm', 'aria-label': p + ' ×', title: p + ' ×', onclick: () => removePerson(p) }, '×'));
        }));
        syncIbanUI(false);
    }

    function addGuest(name) {
        name = name.trim().replace(/\s+/g, ' ');
        if (!name) return toast(t('toast.guestInvalid'), { type: 'error' });
        const hiddenMatch = (state.hiddenFixed || []).find(p => C.fold(p) === C.fold(name));
        if (hiddenMatch) {
            state.hiddenFixed = state.hiddenFixed.filter(p => p !== hiddenMatch);
            settings.hiddenFixed = state.hiddenFixed.slice();
            saveSettings();
            renderPeople(); renderItems(); updateDerived();
            return;
        }
        const taken = people().some(p => C.fold(p) === C.fold(name));
        if (taken) return toast(t('toast.guestInvalid'), { type: 'error' });
        state.guests.push(name);
        renderPeople(); renderItems(); updateDerived();
    }

    function removePerson(name) {
        if (people().length <= 1) return toast(t('people.minOne'), { type: 'error' });
        snapshotForUndo();
        if (C.FIXED_PEOPLE.includes(name)) {
            if (!state.hiddenFixed.includes(name)) state.hiddenFixed.push(name);
            settings.hiddenFixed = state.hiddenFixed.slice();
            saveSettings();
        } else {
            state.guests = state.guests.filter(g => g !== name);
        }
        state.items.forEach(it => (it.assigned = it.assigned.filter(p => p !== name)));
        if (state.payer === name) state.payer = people()[0] || 'Yiğit';
        renderPeople(); renderItems(); updateDerived();
        toast(name, { action: { label: t('toast.undo'), fn: undo } });
    }

    // ---------- Geri al ----------
    const snapshotForUndo = () => {
        undoSnap = JSON.stringify({
            payer: state.payer,
            guests: state.guests,
            hiddenFixed: state.hiddenFixed,
            items: state.items,
            receipt: state.receipt
        });
    };
    function undo() {
        if (!undoSnap) return;
        Object.assign(state, JSON.parse(undoSnap));
        sanitize();
        settings.hiddenFixed = state.hiddenFixed.slice();
        saveSettings();
        renderAll();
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

    function itemStripe(it) {
        if (!it.assigned || !it.assigned.length) return 'var(--line)';
        if (it.assigned.length === 1) return colorOf(it.assigned[0]);
        const cols = it.assigned.map(colorOf), step = 100 / cols.length;
        return 'linear-gradient(180deg, ' + cols.map((c, i) => `${c} ${(i * step).toFixed(1)}% ${((i + 1) * step).toFixed(1)}%`).join(', ') + ')';
    }

    function buildRow(it) {
        const warn = P.isWarn(it);
        const row = h('div', {
            class: 'item' + (warn ? ' is-warn' : '') + (!it.assigned.length ? ' is-unassigned' : ''),
            dataset: { id: it.id }
        });
        row.style.setProperty('--stripe', itemStripe(it));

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

        const chips = h('div', { class: 'chips small', role: 'group' },
            people().map(p => chip(p, it.assigned.includes(p), () => toggleAssign(it, p, row), { dataset: { p } })),
            h('button', { type: 'button', class: 'chip all', onclick: () => toggleAll(it, row) }, t('item.all')));
        row.append(chips);
        return row;
    }

    function syncChips(row, it) {
        $$('.chip[data-p]', row).forEach(b => b.setAttribute('aria-pressed', String(it.assigned.includes(b.dataset.p))));
        row.classList.toggle('is-unassigned', !it.assigned.length);
        row.style.setProperty('--stripe', itemStripe(it));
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
        itemFilter = 'all';
        itemQuery = '';
        if ($('#item-search')) $('#item-search').value = '';
        const it = newItem();
        state.items.push(it);
        renderItems();
        const row = $('.item[data-id="' + it.id + '"]');
        if (row) $('.in-name', row).focus();
        updateDerived();
    }
    function removeItem(id) {
        snapshotForUndo();
        state.items = state.items.filter(i => i.id !== id);
        const row = $('.item[data-id="' + id + '"]');
        if (row) row.remove();
        if (!state.items.length) { itemFilter = 'all'; itemQuery = ''; }
        renderItems();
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

    function filteredItems() {
        let list = state.items;
        if (itemFilter === 'unassigned') list = list.filter(i => !i.assigned.length);
        else if (itemFilter === 'warn') list = list.filter(P.isWarn);
        const q = itemQuery.trim();
        if (q) {
            const fq = C.fold(q);
            list = list.filter(i => C.fold(i.name || i.raw || '').includes(fq));
        }
        return list;
    }

    function renderItems() {
        const list = filteredItems();
        $('#item-list').replaceChildren(...list.map(buildRow));
        $('#items-empty').hidden = state.items.length > 0;
        const fe = $('#items-filter-empty');
        if (fe) fe.hidden = !(state.items.length > 0 && list.length === 0);
    }

    function updateItemControls() {
        const total = state.items.length;
        const assignedCount = state.items.filter(i => i.assigned.length > 0).length;
        const unassignedCount = total - assignedCount;
        const warnCount = state.items.filter(P.isWarn).length;

        const prog = $('#assign-progress');
        if (prog) {
            prog.hidden = !total;
            if (total > 0) {
                const pct = Math.round((assignedCount / total) * 100);
                const done = assignedCount === total;
                prog.classList.toggle('done', done);
                $('#assign-prog-text').textContent = done ? t('items.progressDone') : t('items.progress', { done: assignedCount, total });
                $('#assign-prog-pct').textContent = pct + '%';
                $('#assign-prog-fill').style.width = pct + '%';
            }
        }

        const ctrl = $('#item-controls');
        if (ctrl) {
            ctrl.hidden = !total;
            $('#cnt-all').textContent = String(total);
            $('#cnt-unassigned').textContent = String(unassignedCount);
            $('#cnt-warn').textContent = String(warnCount);
            $$('.f-pill', ctrl).forEach(b => {
                b.classList.toggle('active', b.dataset.filter === itemFilter);
                if (b.dataset.filter === 'warn') b.classList.toggle('has-warn', warnCount > 0);
            });
            const sw = $('#item-search-wrap');
            if (sw) sw.hidden = total < 6;
            if (total < 6 && itemQuery) {
                itemQuery = '';
                if ($('#item-search')) $('#item-search').value = '';
            }
        }
    }

    // ---------- Fiş raporu (canlı doğrulama) ----------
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
            compact ? h('button', { type: 'button', class: 'btn small', onclick: () => $('#report').scrollIntoView({ behavior: 'smooth', block: 'center' }) }, t('report.review')) : null);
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

    // ---------- Sonuç & Oransal Harcama Dağılımı ----------
    function renderResult() {
        const body = $('#result-body');
        if (!state.items.length) { body.replaceChildren(h('p', { class: 'empty' }, t('result.empty'))); return; }
        const res = C.compute(state.items, people(), state.payer);
        const nodes = [];
        const review = receiptAlert(receiptCheck(), true);
        if (review) nodes.push(review);

        // Oransal harcama dağılım çubuğu
        if (res.itemsTotal > 0) {
            const segs = [];
            const leg = [];
            people().forEach(p => {
                const amt = res.per[p].total;
                if (amt <= 0) return;
                const pct = Math.round((amt / res.itemsTotal) * 100);
                segs.push(h('span', {
                    class: 'dist-seg',
                    style: `flex-grow:${amt};--pc:${colorOf(p)}`,
                    title: `${p}: ${C.fmt(amt)} (%${pct})`
                }));
                leg.push(h('span', { class: 'dist-item', style: '--pc:' + colorOf(p) },
                    h('i', { class: 'dist-dot' }), p, h('em', null, '%' + pct)));
            });
            if (res.unassigned > 0) {
                const upct = Math.round((res.unassigned / res.itemsTotal) * 100);
                segs.push(h('span', {
                    class: 'dist-seg unassigned',
                    style: `flex-grow:${res.unassigned}`,
                    title: `${t('result.unassignedShort')}: ${C.fmt(res.unassigned)} (%${upct})`
                }));
                leg.push(h('span', { class: 'dist-item' },
                    h('i', { class: 'dist-dot', style: '--pc:var(--line-strong)' }), t('result.unassignedShort'), h('em', null, '%' + upct)));
            }
            if (segs.length) {
                nodes.push(h('div', { class: 'dist-wrap' },
                    h('p', { class: 'sub-label' }, t('result.shareDist')),
                    h('div', { class: 'dist-bar', role: 'img', 'aria-label': t('result.shareDist') }, segs),
                    h('div', { class: 'dist-legend' }, leg)));
            }
        }

        if (res.transfers.length) {
            nodes.push(h('p', { class: 'sub-label' }, t('result.transfersTitle')));
            nodes.push(h('div', { class: 'transfer-cards' }, res.transfers.map(tr =>
                h('div', { class: 't-card' },
                    h('span', { class: 't-route' },
                        h('i', { class: 't-dot', style: '--pc:' + colorOf(tr.from) }), tr.from,
                        h('i', { class: 't-arrow', 'aria-hidden': 'true' }, '→'),
                        h('i', { class: 't-dot', style: '--pc:' + colorOf(tr.to) }), tr.to),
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
        updateItemControls();
        renderReport();
        renderResult();
        renderDock();
        syncIbanUI(false);
        persist();
    }
    function renderAll() { applyI18n(); renderPeople(); renderItems(); updateDerived(); }

    // ---------- Paylaşım (Metin, WhatsApp, IBAN & PNG Görsel Fiş Kartı) ----------
    function shareText(detail, includeIban) {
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
        const iban = includeIban ? currentPayerIban() : '';
        if (iban) lines.push('', `IBAN (${state.payer}): ${iban}`);
        if (res.unassignedCount) lines.push('', '⚠ ' + t('result.unassigned', { n: res.unassignedCount, v: C.fmt(res.unassigned) }));
        const check = receiptCheck();
        if (check && check.needsReview) lines.unshift('⚠ ' + (check.sumOk === false ? t('report.sumBad', { items: C.fmt(check.itemsSum), total: C.fmt(check.total), diff: C.fmt(Math.abs(check.diff)) }) : t('report.review')), '');
        if (check && check.discounts) lines.unshift('⚠ ' + t('report.discountUnread', { n: check.discounts }));
        return head.concat(lines).join('\n');
    }

    async function copyText(text, toastKey) {
        try { await navigator.clipboard.writeText(text); }
        catch (e) { const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
        toast(t(toastKey || 'toast.copied'), { type: 'success' });
    }

    function drawRoundRect(ctx, x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    function downloadPngCard() {
        if (!state.items.length) return toast(t('toast.nothingToCopy'), { type: 'error' });
        const res = C.compute(state.items, people(), state.payer);
        const r = state.receipt || {};
        const includeIban = !!($('#chk-iban') && $('#chk-iban').checked);
        const iban = includeIban ? currentPayerIban() : '';
        const activePeople = people().filter(p => res.per[p].total !== 0);
        const transfers = res.transfers || [];

        const W = 760;
        const padX = 40;
        const innerW = W - padX * 2;
        const headerH = 114;
        const summaryH = 98;
        const distH = res.itemsTotal > 0 ? 58 : 0;
        const transfersH = transfers.length ? (34 + transfers.length * 58 + 10) : 52;
        const breakdownH = activePeople.length ? (42 + activePeople.length * 36 + 12) : 0;
        const warnH = res.unassignedCount ? 52 : 0;
        const ibanH = iban ? 76 : 0;
        const footH = 74;
        const H = 26 + headerH + summaryH + distH + transfersH + breakdownH + warnH + ibanH + footH + 26;

        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = W * scale;
        canvas.height = H * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);

        const sans = '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif';
        const serif = 'Fraunces, Georgia, serif';
        const mono = '"IBM Plex Mono", ui-monospace, Consolas, monospace';

        // Dış kese kâğıdı çerçeve
        ctx.fillStyle = '#EAE0CF';
        ctx.fillRect(0, 0, W, H);

        // Üst ince market tentesi şeridi
        const stripes = [
            ['#144833', 32], ['#FAF4E6', 10], ['#C84B28', 22], ['#FAF4E6', 10], ['#E5B63C', 14], ['#FAF4E6', 10]
        ];
        for (let sx = 0; sx < W;) {
            for (const [col, sw] of stripes) {
                if (sx >= W) break;
                ctx.fillStyle = col;
                ctx.fillRect(sx, 0, sw, 8);
                sx += sw;
            }
        }

        // İç kasa fişi kartı
        const cardX = 24, cardY = 24, cardW = W - 48, cardH = H - 48;
        ctx.save();
        ctx.shadowColor = 'rgba(28, 22, 14, 0.16)';
        ctx.shadowBlur = 24;
        ctx.shadowOffsetY = 10;
        drawRoundRect(ctx, cardX, cardY, cardW, cardH, 18);
        ctx.fillStyle = '#FFFDF9';
        ctx.fill();
        ctx.restore();

        // Koyu manav yeşili üst başlık alanı
        ctx.save();
        drawRoundRect(ctx, cardX, cardY, cardW, cardH, 18);
        ctx.clip();

        const grad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + headerH);
        grad.addColorStop(0, '#12422E');
        grad.addColorStop(1, '#1C5F44');
        ctx.fillStyle = grad;
        ctx.fillRect(cardX, cardY, cardW, headerH);

        // Altın ince ayırıcı
        ctx.fillStyle = '#F0C451';
        ctx.fillRect(cardX, cardY + headerH - 3, cardW, 3);

        // Marka & İşyeri/Tarih
        ctx.fillStyle = '#FBF6EA';
        ctx.font = '700 30px ' + serif;
        ctx.textAlign = 'left';
        ctx.fillText('PayShare', cardX + 28, cardY + 52);

        ctx.fillStyle = '#F0C451';
        ctx.font = '600 12px ' + mono;
        ctx.fillText(t('result.pngSub'), cardX + 28, cardY + 76);

        const dateStr = r.date ? r.date.split('-').reverse().join('.') : new Date().toLocaleDateString(settings.lang === 'tr' ? 'tr-TR' : 'en-GB');
        const merchant = (r.merchant || '').slice(0, 32);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#FBF6EA';
        ctx.font = '700 17px ' + sans;
        if (merchant) ctx.fillText(merchant, cardX + cardW - 28, cardY + 50);
        ctx.fillStyle = 'rgba(251, 246, 234, 0.8)';
        ctx.font = '500 13px ' + mono;
        ctx.fillText(dateStr, cardX + cardW - 28, cardY + (merchant ? 74 : 58));

        let y = cardY + headerH + 26;

        // Özet satırı: TOPLAM + ÖDEYEN
        drawRoundRect(ctx, padX + 12, y - 4, innerW - 24, 72, 12);
        ctx.fillStyle = '#F7F3EA';
        ctx.fill();
        ctx.strokeStyle = '#DDD3C1';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#7D7B70';
        ctx.font = '700 11px ' + mono;
        ctx.fillText(t('items.total'), padX + 28, y + 18);
        ctx.fillStyle = '#1C201B';
        ctx.font = '700 26px ' + mono;
        ctx.fillText(C.fmt(res.itemsTotal), padX + 28, y + 51);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#7D7B70';
        ctx.font = '700 11px ' + mono;
        ctx.fillText(t('result.paid').toUpperCase(), W - padX - 28, y + 18);
        ctx.fillStyle = colorOf(state.payer);
        ctx.font = '700 22px ' + sans;
        ctx.fillText(state.payer, W - padX - 28, y + 49);

        y += summaryH;

        // Oransal harcama dağılım çubuğu
        if (res.itemsTotal > 0) {
            const barX = padX + 12, barW = innerW - 24, barH = 12;
            drawRoundRect(ctx, barX, y, barW, barH, 6);
            ctx.fillStyle = '#EAE2D4';
            ctx.fill();
            ctx.save();
            drawRoundRect(ctx, barX, y, barW, barH, 6);
            ctx.clip();
            let bx = barX;
            people().forEach(p => {
                const amt = res.per[p].total;
                if (amt <= 0) return;
                const sw = (amt / res.itemsTotal) * barW;
                ctx.fillStyle = colorOf(p);
                ctx.fillRect(bx, y, Math.max(2, sw - 1.5), barH);
                bx += sw;
            });
            ctx.restore();

            // Kısa yüzde satırı
            let lx = barX;
            const ly = y + 32;
            ctx.textAlign = 'left';
            ctx.font = '600 12.5px ' + sans;
            people().forEach(p => {
                const amt = res.per[p].total;
                if (amt <= 0) return;
                const pct = Math.round((amt / res.itemsTotal) * 100);
                const label = `${p} %${pct}`;
                const lw = ctx.measureText(label).width + 22;
                if (lx + lw > W - padX - 12) return;
                ctx.fillStyle = colorOf(p);
                ctx.beginPath(); ctx.arc(lx + 5, ly - 4, 4.5, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#4C4E47';
                ctx.fillText(label, lx + 14, ly);
                lx += lw + 8;
            });
            y += distH;
        }

        // Ödenecek Tutarlar
        ctx.textAlign = 'left';
        ctx.fillStyle = '#7D7B70';
        ctx.font = '700 11.5px ' + sans;
        ctx.fillText(t('result.transfersTitle').toUpperCase(), padX + 12, y);
        y += 16;

        if (transfers.length) {
            transfers.forEach(tr => {
                drawRoundRect(ctx, padX + 12, y, innerW - 24, 48, 11);
                ctx.fillStyle = '#FAE5DD';
                ctx.fill();
                ctx.strokeStyle = '#E5B9A9';
                ctx.lineWidth = 1;
                ctx.stroke();

                // From -> To
                const cy = y + 29;
                let tx = padX + 28;
                ctx.fillStyle = colorOf(tr.from);
                ctx.beginPath(); ctx.arc(tx + 4, cy - 5, 5, 0, Math.PI * 2); ctx.fill();
                tx += 16;
                ctx.fillStyle = '#1C201B';
                ctx.font = '700 16px ' + sans;
                ctx.textAlign = 'left';
                ctx.fillText(tr.from, tx, cy);
                tx += ctx.measureText(tr.from).width + 10;

                ctx.fillStyle = '#C84B28';
                ctx.font = '700 16px ' + sans;
                ctx.fillText('→', tx, cy);
                tx += 24;

                ctx.fillStyle = colorOf(tr.to);
                ctx.beginPath(); ctx.arc(tx + 4, cy - 5, 5, 0, Math.PI * 2); ctx.fill();
                tx += 16;
                ctx.fillStyle = '#1C201B';
                ctx.font = '700 16px ' + sans;
                ctx.fillText(tr.to, tx, cy);

                // Tutar
                ctx.textAlign = 'right';
                ctx.fillStyle = '#C84B28';
                ctx.font = '700 18px ' + mono;
                ctx.fillText(C.fmt(tr.amount), W - padX - 28, cy);

                y += 58;
            });
            y += 10;
        } else {
            ctx.fillStyle = '#7D7B70';
            ctx.font = '500 14px ' + sans;
            ctx.fillText(t('result.nobody'), padX + 12, y + 18);
            y += 36;
        }

        // Kişi başı döküm
        if (activePeople.length) {
            ctx.save();
            ctx.setLineDash([5, 5]);
            ctx.strokeStyle = '#D6CBB8';
            ctx.beginPath(); ctx.moveTo(padX + 12, y); ctx.lineTo(W - padX - 12, y); ctx.stroke();
            ctx.restore();
            y += 24;

            ctx.textAlign = 'left';
            ctx.fillStyle = '#7D7B70';
            ctx.font = '700 11.5px ' + sans;
            ctx.fillText(t('result.breakdownTitle').toUpperCase(), padX + 12, y);
            y += 18;

            activePeople.forEach(p => {
                const pr = res.per[p];
                ctx.fillStyle = colorOf(p);
                ctx.beginPath(); ctx.arc(padX + 18, y + 6, 4.5, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#1C201B';
                ctx.font = '600 15px ' + sans;
                ctx.textAlign = 'left';
                ctx.fillText(p + (p === state.payer ? ' (' + t('result.paid') + ')' : ''), padX + 30, y + 11);

                ctx.textAlign = 'right';
                ctx.font = '600 15.5px ' + mono;
                ctx.fillText(C.fmt(pr.total), W - padX - 14, y + 11);
                y += 36;
            });
            y += 8;
        }

        // Atanmamış kalem uyarısı
        if (res.unassignedCount) {
            drawRoundRect(ctx, padX + 12, y, innerW - 24, 38, 9);
            ctx.fillStyle = '#FAEBD0';
            ctx.fill();
            ctx.fillStyle = '#8C5508';
            ctx.font = '600 13px ' + sans;
            ctx.textAlign = 'left';
            ctx.fillText('⚠ ' + t('result.unassigned', { n: res.unassignedCount, v: C.fmt(res.unassigned) }), padX + 24, y + 24);
            y += 52;
        }

        // IBAN kutusu
        if (iban) {
            drawRoundRect(ctx, padX + 12, y, innerW - 24, 62, 11);
            ctx.fillStyle = '#E6F2EC';
            ctx.fill();
            ctx.strokeStyle = '#B7DAC8';
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.textAlign = 'left';
            ctx.fillStyle = '#185C40';
            ctx.font = '700 11px ' + sans;
            ctx.fillText(`IBAN · ${state.payer.toUpperCase()}`, padX + 26, y + 22);
            ctx.fillStyle = '#1C201B';
            ctx.font = '600 15.5px ' + mono;
            ctx.fillText(iban, padX + 26, y + 46);
            y += 76;
        }

        // Alt barkod & imza
        const bcW = 160, bcX = (W - bcW) / 2, bcY = y + 8;
        const bars = [2, 2, 1, 3, 3, 2, 1, 3, 2, 1, 2, 3, 1, 2, 3, 2, 1, 2, 2, 3, 1, 2, 2, 1, 3, 2, 1, 2, 2, 2, 1, 3];
        let cx = bcX;
        ctx.fillStyle = 'rgba(28, 32, 27, 0.35)';
        bars.forEach((bw, idx) => {
            if (idx % 2 === 0 && cx + bw <= bcX + bcW) ctx.fillRect(cx, bcY, bw * 2, 20);
            cx += bw * 2.4;
        });
        ctx.textAlign = 'center';
        ctx.fillStyle = '#8B877B';
        ctx.font = '500 11px ' + mono;
        ctx.fillText('AFİYET OLSUN · PAYSHARE', W / 2, bcY + 38);

        ctx.restore();

        const slug = (r.date || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');
        const fname = `payshare-${slug || 'ozet'}.png`;
        const trigger = url => {
            const a = h('a', { href: url, download: fname });
            document.body.append(a);
            a.click();
            a.remove();
            toast(t('toast.pngSaved'), { type: 'success' });
        };
        if (canvas.toBlob) {
            canvas.toBlob(blob => {
                if (!blob) return trigger(canvas.toDataURL('image/png'));
                const url = URL.createObjectURL(blob);
                trigger(url);
                setTimeout(() => URL.revokeObjectURL(url), 4000);
            }, 'image/png');
        } else {
            trigger(canvas.toDataURL('image/png'));
        }
    }

    // ---------- Geçmiş ----------
    function saveHistory() {
        if (!state.items.length) return toast(t('toast.nothingToCopy'), { type: 'error' });
        const res = C.compute(state.items, people(), state.payer), r = state.receipt || {};
        const list = load(LS.history, []);
        list.unshift({
            id: uid(), ts: Date.now(), title: r.merchant || '', date: r.date || '', total: res.itemsTotal, payer: state.payer, transfers: res.transfers,
            snapshot: JSON.parse(JSON.stringify({ payer: state.payer, guests: state.guests, hiddenFixed: state.hiddenFixed, items: state.items, receipt: state.receipt }))
        });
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
                h('button', { type: 'button', class: 'btn small', onclick: () => {
                    snapshotForUndo();
                    const snap = JSON.parse(JSON.stringify(e.snapshot));
                    if (!Array.isArray(snap.hiddenFixed)) snap.hiddenFixed = [];
                    Object.assign(state, snap);
                    sanitize();
                    itemFilter = 'all'; itemQuery = '';
                    renderAll();
                    $('#dlg-history').close();
                } }, t('history.load')),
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
        itemFilter = 'all'; itemQuery = '';
        if ($('#item-search')) $('#item-search').value = '';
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
            const key = { 'image-decode': 'toast.imageDecode', 'engine-load': 'toast.engineLoad', 'image-memory': 'toast.imageMemory', 'scan-timeout': 'toast.scanTimeout', 'ocr-read': 'toast.ocrRead' }[e.code] || 'toast.scanFail';
            toast(t(key), { type: 'error' });
        } finally { scanning = false; setProgress(null); setBusy(false); }
    }
    async function handleText(text) {
        const parsed = ReceiptLines.parse(text);
        parsed.source = 'text';
        await applyParsed(parsed);
    }

    // ---------- Tema & Köşe Şekli ----------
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

    // ---------- Olay Bağlantıları ----------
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

        // kişiler, düzenleme modu & IBAN
        $('#guest-form').onsubmit = e => { e.preventDefault(); const i = $('#guest-input'); addGuest(i.value); i.value = ''; };
        if ($('#btn-edit-people')) $('#btn-edit-people').onclick = () => { editPeopleMode = !editPeopleMode; renderPeople(); };
        if ($('#btn-restore-people')) $('#btn-restore-people').onclick = () => {
            snapshotForUndo();
            state.hiddenFixed = [];
            settings.hiddenFixed = [];
            saveSettings();
            renderPeople(); renderItems(); updateDerived();
        };
        if ($('#iban-toggle')) $('#iban-toggle').onclick = () => {
            ibanOpen = !ibanOpen;
            syncIbanUI(true);
            if (ibanOpen && $('#iban-input')) $('#iban-input').focus();
        };
        if ($('#iban-input')) {
            const onIbanChange = (e, normalize) => {
                const raw = e.target.value;
                const formatted = formatIban(raw);
                if (normalize || e.target.selectionStart === raw.length) e.target.value = formatted;
                if (formatted) ibans[state.payer] = formatted;
                else delete ibans[state.payer];
                store(LS.ibans, ibans);
                syncIbanUI(false);
            };
            $('#iban-input').addEventListener('input', e => onIbanChange(e, false));
            $('#iban-input').addEventListener('blur', e => onIbanChange(e, true));
        }

        // fiş filtreleri & arama
        $$('.f-pill').forEach(btn => {
            btn.addEventListener('click', () => {
                itemFilter = btn.dataset.filter || 'all';
                renderItems();
                updateItemControls();
            });
        });
        if ($('#item-search')) {
            $('#item-search').addEventListener('input', e => {
                itemQuery = e.target.value || '';
                renderItems();
            });
        }

        // kalem araçları
        $('#btn-add-item').onclick = addItem;
        $('#btn-all').onclick = () => { state.items.forEach(i => { i.assigned = people(); i.auto = false; remember(i); }); renderItems(); updateDerived(); };
        $('#btn-clear').onclick = () => { snapshotForUndo(); state.items.forEach(i => { i.assigned = []; i.auto = false; }); renderItems(); updateDerived(); toast(t('items.clearAssign'), { action: { label: t('toast.undo'), fn: undo } }); };
        $('#btn-reset').onclick = () => {
            snapshotForUndo();
            state.items = []; state.receipt = null;
            itemFilter = 'all'; itemQuery = '';
            if ($('#item-search')) $('#item-search').value = '';
            if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
            renderAll();
            toast(t('toast.reset'), { action: { label: t('toast.undo'), fn: undo } });
        };

        // sonuç & paylaşım
        const includeIbanNow = () => !!($('#chk-iban') && $('#chk-iban').checked);
        $('#btn-copy').onclick = () => state.items.length ? copyText(shareText($('#chk-detail').checked, includeIbanNow())) : toast(t('toast.nothingToCopy'), { type: 'error' });
        $('#btn-wa').onclick = () => state.items.length ? window.open('https://wa.me/?text=' + encodeURIComponent(shareText($('#chk-detail').checked, includeIbanNow())), '_blank', 'noopener') : toast(t('toast.nothingToCopy'), { type: 'error' });
        if ($('#btn-png')) $('#btn-png').onclick = downloadPngCard;
        if ($('#btn-copy-iban')) $('#btn-copy-iban').onclick = () => { const v = currentPayerIban(); if (v) copyText(v, 'toast.ibanCopied'); };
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

        // kısayollar (Ctrl+X yalnızca metin seçili değilken kalem ekler; seçiliyse normal "kes" çalışır)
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
