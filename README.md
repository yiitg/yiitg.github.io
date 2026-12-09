# PayShare — fiş okuyan hesap bölüşme

Market fişinin fotoğrafını çek, kalemleri arkadaşlara ata, kim kime ne kadar ödeyecek otomatik hesaplansın.
Sunucu yok: her şey tarayıcıda çalışır (GitHub Pages uyumlu, derleme adımı yok).

## Özellikler

- **Fiş okuma**: fotoğraf seç / kamera / sürükle-bırak / Ctrl+V / metin yapıştır. Adetli (`2 ADET X 139,99`) ve kilolu (`0,470 KİLOGRAM X 990,00`) satırlar, KDV oranları, tarih, fiş no, toplam okunur.
- **Uydurma yok**: yalnızca fişte yazan çıkarılır. Her sonuç üç bağımsız kontrolle doğrulanır: kalem toplamı = fiş toplamı, hesaplanan KDV = TOPKDV, adet × birim fiyat = satır tutarı. Tutmayan satırlar sarı işaretlenir, tek dokunuşla düzeltme önerilir.
- **Kendini düzelten OCR**: kontroller tutmazsa farklı ön işlemeyle yeniden okur, sonuçları oylar, toplam okunamadıysa o bölgeyi büyütüp ayrıca okur. Toplamla tam tutturan tek bir rakam hatası varsa (ör. 129,93 → 129,99) ve çözüm tekse otomatik düzeltir.
- **Öğrenme**: düzelttiğin ürün adları ve kimin aldığı hatırlanır (bu tarayıcıda), sonraki fişte otomatik gelir.
- **Sabit kişiler**: Rüzgar, Emre, Yavuz, Yiğit her zaman hazır; Sıfırla bile silmez. Gerekirse misafir eklenir.
- **Canlı hesap**: kuruş kaybetmeden bölüşme, kişi bazında ürün dökümü, atanmamış kalem uyarısı, alt çubukta anlık toplamlar.
- Paylaş (kopyala / WhatsApp), geçmiş (kaydet, aç, dışa/içe aktar), geri al, koyu tema, TR/EN.
- İsteğe bağlı **Claude ile okuma** (Ayarlar): kendi Anthropic API anahtarını gir; buruşuk fişlerde en doğru sonucu verir. Sonuç yine aynı doğrulamalardan geçer.

## Klasör yapısı

```text
index.html        sayfa iskeleti
styles.css        stiller (açık/koyu)
js/core.js        para, bölüşme, benzerlik (saf mantık)
js/parser.js      fiş ayrıştırıcı + doğrulama + düzeltme
js/scanner.js     görüntü ön işleme, Tesseract.js, Claude vision
js/i18n.js        TR/EN metinler
js/app.js         arayüz
tests/            node tests/parser.test.js
```

## Çalıştırma

`index.html` dosyasını tarayıcıda aç (ya da Live Server). Testler için Node yeterli:

```bash
node tests/parser.test.js
```

Not: OCR motoru (Tesseract.js) ve Türkçe dil verisi ilk kullanımda CDN'den indirilir.

## Gizlilik

Veriler yalnızca tarayıcının localStorage'ında durur. “Claude ile oku” açıksa fiş fotoğrafı Anthropic API'sine gönderilir.

## Lisans

GNU GPL v2.0 — bkz. `LICENSE`.

## Fiyat satırı OCR (deneysel)
Fotoğraf ve yapıştırılan metin için yıldızlı ürün tutarları esas alınır; barkod, adet/kg, KDV ve ödeme satırları ürün olmaz. İndirim önceki ürüne düşülür. OCR toplamı tutturmak için rakam uydurmaz. Alternatif taramalar denenir. `node tests/receipt-lines.test.js` ile dört gerçek fişin elle yazılmış metinleri ve OCR örnekleri sınanır. Bu test tarayıcı görüntü tanıma doğruluğu garantisi değildir.
