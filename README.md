# SafEkran

Video izlerken, alışveriş ya da haber sitelerinde gezinirken müstehcen olabilecek görselleri ve video karelerini **anında** bulanıklaştıran Chrome eklentisi (Manifest V3).

Görseller cihazınızda çalışan yapay zekâ modelleriyle (NSFWJS MobileNetV2, NudeNet ve MediaPipe bölütleyici) incelenir. **Hiçbir görsel ya da veri internete gönderilmez.**

## Nasıl çalışır

1. Sayfa daha ekrana çizilmeden (`document_start`) bir CSS kuralı tüm `<img>` ve `<video>` öğelerini bulanık başlatır. Böylece analiz bitmeden hiçbir şey “sızmaz”.
2. Ekrana yakın olan görseller modele gönderilir. Temiz çıkanların bulanıklığı kalkar, müstehcen olanlar bulanık kalır.
3. Videolarda, video oynarken ve ekrandayken saniyede yaklaşık bir kare incelenir. Uygunsuz bir kare görüldüğü an video bulanıklaşır; iki temiz kare üst üste gelince açılır.

4. **Kadında açıklık kontrolü** (varsayılan açık): NSFW modelinin temiz bulduğu görsellere ikinci bir bakış. Bir vücut bölgesi dedektörü (NudeNet) ve ten/saç bölütleyici (MediaPipe) birlikte çalışır:
   - Önce görselde **kadın olup olmadığına** bakılır: çenenin altına inen uzun saçlı bir kadın yüzü, kadına özgü vücut bölgeleri ya da (yüz görünmüyorsa) NSFW modelinin "kışkırtıcı" puanı. Erkeklerde hiçbir şey kapatılmaz.
   - Kadında şunlardan **biri bile** varsa görselin **tamamı** kapatılır: göğüs dekoltesi, sıfır kol / askılı üst (çıplak omuz, koltuk altı), açık göbek, mini etek / şort (çıplak uyluk), mayo, bikini, iç giyim. Yüz, eller, saç ve kısa kol tek başına sorun sayılmaz.
   - Ürün adında ya da görselin açıklamasında *gecelik, bikini, mayo, iç çamaşırı, sütyen, külot, tanga, jartiyer, babydoll...* geçiyorsa (ve "erkek" geçmiyorsa) görsel model çalışmadan hemen kapatılır.
   - **Videolar:** kapak görseli (poster) oynatmadan önce incelenir; video oynarken de saniyede yaklaşık bir kare kontrol edilir. Uygunsuz bulunan video bulanıklaşır ve **durdurulur**; siz Alt + tık ile açana kadar tekrar oynamaz.

Hızlı kalması için:

- Yalnızca ekranda ya da ekrana yakın olan görseller incelenir (aşağıda kalanlar siz kaydırınca).
- Simge, avatar gibi çok küçük görseller ve SVG'ler modele hiç gönderilmez.
- Sonuçlar adrese göre önbelleğe alınır; aynı görsel ikinci kez incelenmez.
- Model, ekran kartı varsa WebGL ile, yoksa WebAssembly (SIMD) ile çalışır ve görselleri toplu (batch) işler.
- Eklenti kapalıyken ya da bir sitede kapatıldığında o sayfaya hiç kod eklenmez.

## Kullanım

- **Araç çubuğu simgesi:** aç/kapat, kadında açıklık kontrolü, hassasiyet (Düşük / Orta / Yüksek), bulanıklık şiddeti, “bu sitede kapat”.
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
src/detector.ts    kadında açıklık kararı (NudeNet, onnxruntime-web)
src/segmenter.ts   ten oranı ölçümü (MediaPipe)
src/popup.ts       ayarlar penceresi
src/shared.ts      ayarlar, eşik değerleri, mesaj tipleri
scripts/           derleme, modeli npm paketinden çıkarma, uçtan uca test
```

`npm run typecheck` tip denetimi yapar. `npm test` eklentiyi Chromium'a yükleyip örnek bir sayfada uçtan uca dener (Playwright gerekir).

## Bilinen sınırlar

- CSS arka plan görselleri (`background-image`) ve `<canvas>` ile çizilen içerik şimdilik incelenmez.
- Kaynağı başka bir siteden gelen ve CORS izni olmayan videolarda kare okunamadığı için sekmenin ekran görüntüsü kullanılır (saniyede en fazla bir). Bu tür videolar ilk karede bulanık başlamaz.
- Bir görselin neden gizlendiğini görmek için öğeyi Geliştirici Araçları'nda inceleyin: `data-saff-why` özelliği modelin puanlarını gösterir.
- Açıklık kontrolü uzaktan çekilmiş küçük insanları ve yüzü görünmeyen, kışkırtıcılık puanı düşük kareleri kaçırabilir. Kısa saçlı ya da saçını toplamış kadınlar erkek sanılabilir. Oturan kişilerde mini etek ölçümü şaşabilir.
- Ekran kartı yoksa dedektör ve bölütleyici görsel başına ~0,6–0,8 sn sürer (videoda saniyede 1–2 güncelleme); temiz görseller o süre boyunca bulanık bekler. WebGPU olan bilgisayarlarda çok daha hızlıdır.
- Model mükemmel değildir; yanlış pozitif/negatif olabilir. Tek tek düzeltmek için Alt + tık kullanılabilir.

## Lisanslar

Modeller: [NSFWJS](https://github.com/infinitered/nsfwjs) (MIT, Infinite Red) ve [MediaPipe selfie multiclass segmenter](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter) (Apache 2.0; derleme sırasında bir kez indirilir ve sağlaması doğrulanır). TensorFlow.js ve MediaPipe Tasks: Apache 2.0. onnxruntime-web: MIT.

**Önemli:** [NudeNet](https://github.com/notAI-tech/NudeNet) modeli (`320n.onnx`, PyPI paketinden derleme sırasında indirilir ve sağlaması doğrulanır) **AGPL-3.0** lisanslıdır. Eklentiyi başkalarına dağıtırsanız (ör. Chrome Web Mağazası) kaynak kodunu da AGPL-3.0 ile açmanız gerekir.
