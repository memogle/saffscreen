# SafEkran

Video izlerken, alışveriş ya da haber sitelerinde gezinirken müstehcen olabilecek görselleri ve video karelerini **anında** bulanıklaştıran Chrome eklentisi (Manifest V3).

Görseller cihazınızda çalışan yapay zekâ modelleriyle (NSFWJS MobileNetV2 ve MediaPipe bölütleyici) incelenir. **Hiçbir görsel ya da veri internete gönderilmez.**

## Nasıl çalışır

1. Sayfa daha ekrana çizilmeden (`document_start`) bir CSS kuralı tüm `<img>` ve `<video>` öğelerini bulanık başlatır. Böylece analiz bitmeden hiçbir şey “sızmaz”.
2. Ekrana yakın olan görseller modele gönderilir. Temiz çıkanların bulanıklığı kalkar, müstehcen olanlar bulanık kalır.
3. Videolarda, video oynarken ve ekrandayken saniyede yaklaşık bir kare incelenir. Uygunsuz bir kare görüldüğü an video bulanıklaşır; iki temiz kare üst üste gelince açılır.

4. **Bölgesel kapatma** (varsayılan açık): temiz çıkan görsel ve videolarda ikinci bir model (MediaPipe çok sınıflı bölütleyici) açık teni (kol, bacak, omuz, göğüs dekoltesi, bel; yüz hariç) bulur ve yalnızca o bölgeyi gri bir bulanıklıkla kapatır. Videoda bu maske saniyede birkaç kez güncellenir.

Hızlı kalması için:

- Yalnızca ekranda ya da ekrana yakın olan görseller incelenir (aşağıda kalanlar siz kaydırınca).
- Simge, avatar gibi çok küçük görseller ve SVG'ler modele hiç gönderilmez.
- Sonuçlar adrese göre önbelleğe alınır; aynı görsel ikinci kez incelenmez.
- Model, ekran kartı varsa WebGL ile, yoksa WebAssembly (SIMD) ile çalışır ve görselleri toplu (batch) işler.
- Eklenti kapalıyken ya da bir sitede kapatıldığında o sayfaya hiç kod eklenmez.

## Kullanım

- **Araç çubuğu simgesi:** aç/kapat, bölgesel kapatma, hassasiyet (Düşük / Orta / Yüksek), bulanıklık miktarı, “bu sitede kapat”.
- **Alt + tık:** tek bir görseli ya da videoyu aç/kapat.
- **Sağ tık → “SafEkran: bunu göster / gizle”.**
- Simgedeki sayı, o sekmede gizlenen öğe sayısıdır.

Hassasiyet seviyeleri:

| Seviye | Gizlenen |
| --- | --- |
| Düşük | Yalnızca açıkça müstehcen görseller |
| Orta (önerilen) | Müstehcen ve belirgin şekilde kışkırtıcı görseller |
| Yüksek | Mayo, iç çamaşırı ve şüpheli her şey |

## Kurulum (geliştirici modu)

Gerekenler: Node.js 20 veya üstü.

```bash
npm install
npm run build
```

Sonra Chrome'da:

1. Adres çubuğuna `chrome://extensions` yazın.
2. Sağ üstten **Geliştirici modu**nu açın.
3. **Paketlenmemiş öğe yükle**'ye tıklayın ve projedeki `dist` klasörünü seçin.

Kodda değişiklik yaptıktan sonra `npm run build` çalıştırıp `chrome://extensions` sayfasındaki yenile düğmesine basmanız yeterli. `npm run zip` Chrome Web Mağazası'na yüklenebilecek bir zip üretir.

## Proje yapısı

```
static/            manifest, popup, CSS, simgeler (dist/ içine aynen kopyalanır)
src/content.ts     sayfadaki görselleri/videoları bulur, karar verir, bulanıklığı açar
src/background.ts  servis çalışanı: içerik betiğini kaydeder, sınıflandırıcıya iletir, sağ tık menüsü
src/offscreen.ts   gizli sayfa: yapay zekâ modelleri burada çalışır
src/segmenter.ts   açık ten bölütleme (MediaPipe)
src/overlay.ts     bölgesel bulanıklık katmanı
src/popup.ts       ayarlar penceresi
src/shared.ts      ayarlar, eşik değerleri, mesaj tipleri
scripts/           derleme, modeli npm paketinden çıkarma, uçtan uca test
```

`npm run typecheck` tip denetimi yapar. `npm test` eklentiyi Chromium'a yükleyip örnek bir sayfada uçtan uca dener (Playwright gerekir).

## Bilinen sınırlar

- CSS arka plan görselleri (`background-image`) ve `<canvas>` ile çizilen içerik şimdilik incelenmez.
- Kaynağı başka bir siteden gelen ve CORS izni olmayan videolarda kare okunamadığı için sekmenin ekran görüntüsü kullanılır (saniyede en fazla bir). Bu tür videolar ilk karede bulanık başlamaz.
- Bir görselin neden gizlendiğini görmek için öğeyi Geliştirici Araçları'nda inceleyin: `data-saff-why` özelliği modelin puanlarını gösterir.
- Bölgesel kapatma elleri ve boynu da kapatır; uzaktan çekilmiş küçük insanları kaçırabilir; deri ya da ten rengi nesneleri bazen ten sanabilir.
- Model mükemmel değildir; yanlış pozitif/negatif olabilir. Tek tek düzeltmek için Alt + tık kullanılabilir.

## Lisanslar

Modeller: [NSFWJS](https://github.com/infinitered/nsfwjs) (MIT, Infinite Red) ve [MediaPipe selfie multiclass segmenter](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter) (Apache 2.0; derleme sırasında bir kez indirilir ve sağlaması doğrulanır). TensorFlow.js ve MediaPipe Tasks: Apache 2.0.
