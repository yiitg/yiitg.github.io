// Çalıştır: node tests/parser.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const P = require('../js/parser.js');
const C = require('../js/core.js');
const fx = n => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; } };

// ---------- Temiz fiş metni ----------
const truth = P.parse(fx('agrimar-truth.txt'));
test('temiz fiş: 15 kalem', () => assert.strictEqual(truth.items.length, 15));
test('temiz fiş: başlık bilgileri', () => {
    assert.strictEqual(truth.merchant, 'AGRIMAR TRADING LTD.');
    assert.strictEqual(truth.date, '2026-10-09');
    assert.strictEqual(truth.time, '19:33');
    assert.strictEqual(truth.receiptNo, '00075');
});
test('temiz fiş: toplam ve KDV', () => { assert.strictEqual(truth.total, 246914); assert.strictEqual(truth.totalKdv, 10852); });
test('temiz fiş: üç doğrulama da geçiyor', () => {
    const v = P.validate(truth);
    assert.strictEqual(v.sumOk, true); assert.strictEqual(v.kdvOk, true); assert.strictEqual(v.flagged, 0);
});
test('adetli kalem: 2 x 139,99', () => {
    const it = truth.items[0];
    assert.deepStrictEqual([it.qty, it.unit, it.total, it.kdv], [2, 13999, 27998, 5]);
});
test('kilolu kalem: 0,470 kg x 990,00 = 465,30', () => {
    const it = truth.items[14];
    assert.deepStrictEqual([it.qty, it.unit, it.total, it.kdv, it.weight], [0.47, 99000, 46530, 0, true]);
});
test('fişte olmayan kalem uydurulmuyor', () => {
    assert.deepStrictEqual(truth.items.map(i => i.raw).filter(r => /KOLA|EKMEK|SUT/i.test(r)), []);
    assert.strictEqual(truth.unparsed.length, 0);
});

// ---------- Gürültülü gerçek OCR çıktıları ----------
const p6 = P.parse(fx('agrimar-ocr-psm6.txt'));
const p4 = P.parse(fx('agrimar-ocr-psm4.txt'));
test('OCR: %5 yerine X5 / 15 / “5 / YO okunsa da KDV doğru', () => {
    assert.deepStrictEqual(p6.items.map(i => i.kdv), truth.items.map(i => i.kdv));
});
test('OCR: şüpheli tutarlar uyarı ile işaretleniyor (sessizce yanlış bırakılmıyor)', () => {
    assert.ok(P.isWarn(p6.items[0]) && p6.items[0].alt === 27998);
    assert.ok(P.isWarn(p6.items[1]));
});
test('OCR: iki taramanın birleşimi neredeyse tüm tutarları doğrular', () => {
    const c = P.consensus([p6, p4]);
    const wrong = c.items.map((it, i) => it.total === truth.items[i].total ? null : i).filter(x => x !== null);
    assert.deepStrictEqual(wrong, [3]); // yalnızca 129,99 -> 129,93 (aşağıdaki toplam kontrolü bunu da yakalar)
    assert.strictEqual(P.validate(c).kdvOk, true);
});
test('OCR: toplam okunursa tek rakam hatası (129,93 -> 129,99) otomatik düzelir', () => {
    const c = P.consensus([p6, p4]);
    c.total = 246914;
    P.finalize(c);
    assert.strictEqual(c.items[3].total, 12999);
    assert.strictEqual(P.validate(c).sumOk, true);
    assert.deepStrictEqual(c.items.map(i => i.total), truth.items.map(i => i.total));
});
test('belirsizse (birden çok çözüm) dokunmaz', () => {
    const p = { items: [{ raw: 'A', total: 1000, qty: 1, unit: null, flags: [] }, { raw: 'B', total: 1000, qty: 1, unit: null, flags: [] }], total: 2006, totalKdv: null };
    p.items.forEach(i => (i.kdv = null));
    P.finalize(p);
    assert.deepStrictEqual(p.items.map(i => i.total), [1000, 1000]);
});

// ---------- Farklı fiş düzenleri ----------
test('adet satırı kalemden SONRA gelirse de bağlanır', () => {
    const p = P.parse('MARKET A.Ş.\nSÜT 1L %1 *60,00\n2 ADET X 30,00 TL\nTOPLAM *60,00');
    assert.strictEqual(p.items.length, 1);
    assert.strictEqual(p.items[0].qty, 2);
});
test('binlik ayraçlı ve boşluklu tutarlar', () => {
    const p = P.parse('X\nTV STAND %20 *1.299,90\nKABLO %20 * 49 ,99\nTOPLAM *1.349,89');
    assert.deepStrictEqual(p.items.map(i => i.total), [129990, 4999]);
    assert.strictEqual(p.total, 134989);
});
test('ödeme/toplam satırları kalem sanılmıyor', () => {
    const p = P.parse('X\nEKMEK %1 *10,00\nARA TOPLAM *10,00\nNAKİT *10,00\nPARA ÜSTÜ *0,00');
    assert.strictEqual(p.items.length, 1);
});
test('toplam okunamazsa NAKİT ÖDEME tutarı kullanılır', () => {
    const p = P.parse('X\nEKMEK %1 *10,00\nTOPLAM *1?,@@\nNAKİT ÖDEME TUTARI *10,00');
    assert.strictEqual(p.total, 1000);
});
test('boş / anlamsız metin hata vermez', () => {
    assert.strictEqual(P.parse('').items.length, 0);
    assert.strictEqual(P.parse('lorem ipsum\n123').items.length, 0);
});

// ---------- İsim güzelleştirme ----------
test('isimler: büyük/küçük harf + 1 harflik OCR hatası, kısaltma açılmaz', () => {
    assert.strictEqual(P.prettyName('FALRY SIVI SABUN LAVANTA'), 'Fairy Sıvı Sabun Lavanta');
    assert.strictEqual(P.prettyName('BEYPAZARI PREMLUM 750ML MA'), 'Beypazarı Premium 750ml Ma');
    assert.strictEqual(P.prettyName('KIMYON TOZ (40 GR.)'), 'Kimyon Toz (40 gr.)');
    assert.strictEqual(P.prettyName('FROSCH BUL.DTJ.ALOEVERA 75'), 'Frosch Bul.Dtj.Aloevera 75');
    assert.strictEqual(P.prettyName('M OCE1005 5 PARCA OCEAN KA'), 'M Oce1005 5 Parca Ocean Ka');
});

// ---------- Para & bölüşme ----------
test('para ayrıştırma', () => {
    assert.strictEqual(C.parseMoney('2.469,14'), 246914);
    assert.strictEqual(C.parseMoney('139,99'), 13999);
    assert.strictEqual(C.parseMoney('139.99'), 13999);
    assert.strictEqual(C.parseMoney('1.234'), 123400);
    assert.strictEqual(C.parseMoney('abc'), null);
});
test('bölüşme: kuruş kaybolmaz', () => {
    const r = C.splitAmount(10000, ['a', 'b', 'c']);
    assert.strictEqual(r.a + r.b + r.c, 10000);
});
test('hesap: kişi toplamları + atanmamış = kalem toplamı', () => {
    const items = truth.items.map((it, i) => ({ id: i, name: it.raw, total: it.total, assigned: i % 3 === 0 ? [] : C.FIXED_PEOPLE.slice(0, 1 + (i % 4)) }));
    const r = C.compute(items, C.FIXED_PEOPLE, 'Yiğit');
    const sum = Object.values(r.per).reduce((s, p) => s + p.total, 0);
    assert.strictEqual(sum + r.unassigned, r.itemsTotal);
    assert.strictEqual(r.itemsTotal, 246914);
});
test('hesap: ödeyen kendine borçlanmaz', () => {
    const r = C.compute([{ id: 1, name: 'x', total: 1000, assigned: ['Emre', 'Yiğit'] }], C.FIXED_PEOPLE, 'Yiğit');
    assert.deepStrictEqual(r.transfers, [{ from: 'Emre', to: 'Yiğit', amount: 500 }]);
});

console.log(`\n${passed} test geçti`);
