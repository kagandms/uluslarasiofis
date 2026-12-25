# Kapak Hazırla ekranını kaldırma planı

Durum (2026-12-25): uygulandı ve denetlendi; yayınlanmadı. Dal: `agent/kapak-kaldirma` (`production` üzerinden). Okuma değişikliğinden (`agent/yerel-ocr`) sonra ve ayrı yayınlanır.

## Sonuç

Kapak Hazırla ekranı, düğmeleri ve yalnız ona ait kod gider. YKN, başvurular, fiziksel teslim, YÖKSİS kontrolü, Tebliğ, PDF Birleştir, Yazdırma ve eklenti aynı çalışır.

## Kalacak ortak parçalar

| Parça | Neden |
|---|---|
| `src/services/ocrService.js` → `runOCR` | YKN pasaport okuması kullanır (`yknManager.js`) |
| `src/utils/parser.js` | Fiziksel form ve göç aktarımı da kullanır; bu işte dokunulmaz |
| `passportCropperModal.js`, `#passport-cropper-modal`, `loadCropper` | YKN fotoğraf kırpma |
| `html2canvas`, `cropperjs` paketleri | Başvuru PDF'i, fiziksel teslim fişi ve YKN |
| `src/ui/toastManager.js`, `STORAGE_KEYS.THEME`, PWA kurulum düğmesi, bağlantı durumu | Tüm yetkili ekranı |
| `/api/ocr` ve sunucu okuyucuları | Diğer ekranlar |

## Gidecek parçalar

- `yetkili/index.html`: ana sayfa kartı, üst menü düğmesi, `#view-cover`, `#cropper-modal`, `#print-area`.
- `src/staff/main.js`: kapak durumu, dosya/yapıştırma/sürükleme, toplu işlem, `Ctrl+P` ve indirme/yazdırma dinleyicileri.
- Yalnız kapağın kullandığı dosyalar: `pdfGenerator.js`, `dateUtils.js`, `historyManager.js`, `formManager.js`, `imageProcessor.js`, `cropperModal.js`, `draftManager.js`; `ocrService.js` ayrıldıktan sonra `stepWizard.js`.
- `constants.js` içindeki, yalnız kapağın yüklediği cdnjs adresleri (jsPDF ve html2canvas). Güvenlik başlığındaki cdnjs izni ancak başka kullanan yoksa kaldırılır.
- Rehberdeki 3. bölüm; Topi'nin `cover` ekranı ve "kapak" komutu.

## Düzeni değişecekler

- Ana sayfa 9 karttan 8'e iner. Üçlü ızgarada son satırda iki kart kalır; boşluk ekran görüntüsüyle kontrol edilir.
- Klavye kısayolları kayar: Tebliğ 4→3, Belgeler 5→4, Yazdırma 6→5, Çalışma Saatleri 7→6, YÖKSİS 8→7, Gelen Sorular 9→8. İpucu `1–8` olur.
- Rehber bölümleri yeniden numaralanır.
- `btn-go-home-global` kapak ekranının içindedir; `workspaceNavigation.js`, `work-hours.js` ve `applicationsManager.js` içindeki dinleyicileri de gider. `btn-workspace-home` kalır.

## Tarayıcıda kalan veriler

Kapak geçmişi, çöp kutusu ve taslak (`ikamet-history`, `ikamet-history-trash`, `ikamet_draft`) sunucuda değil, ofis tarayıcılarında durur ve öğrenci bilgisi içerir. Ekran gidince 30 günlük temizlik de çalışmaz. Öneri: yetkili sayfası ilk açılışta bu üç anahtarı siler; `theme` kalır. Silme geri alınamaz, sahip 2026-12-25 tarihinde onayladı; yayından önce personel uyarılır.

## Uygulama: Opus 5.6, orta düzey alt ajanlar

Ana oturum yönetir, sonuçları inceler, tüm testleri çalıştırır ve commit atar. Alt ajanlar aynı çalışma kopyasında yalnız kendi dosyalarını değiştirir; commit, push, yayın ve paket kurulumu yapmaz.

### 0. Başlangıç (ana oturum)
Tüm testler ve yayın derlemesi çalışır; yetkili ana sayfası, YKN ve menünün masaüstü/telefon görüntüsü uydurma veriyle alınır.

### 1. Dalga (aynı anda üç ajan)

| Ajan | Sahip olduğu dosyalar | İş | Bitti sayılır |
|---|---|---|---|
| A: Ekran | `yetkili/index.html`, `src/staff/main.js`, `src/ui/workspaceNavigation.js`, `src/ui/staffGuideModal.js`, `src/staff/work-hours.js`, `src/staff/applicationsManager.js`; `test/workspaceNavigation`, `staffWorkspaceSideNav`, `staffPermanentDeleteUi`, `staffChatLogUi`, `staffApplicationsUi` | Ekranı ve başlatma kodunu çıkarır, kısayol ve rehberi düzeltir | Bu testler geçer; `main.js` gidecek dosyalardan hiçbirini almaz |
| B: Okuma | `src/services/ocrService.js`; yeni `test/ocrService.test.js` | Önce YKN'nin kullandığı davranışı testle sabitler: alanlar, `_rawText`, 60 sn sınır, hata bildirimi. Sonra ilerleme çubuğu, adım geçişi, iptal ve 2. sayfa dallarını çıkarır; `yknManager.js` çağrıları değişmez | Yeni test sadeleştirmeden önce de sonra da geçer; `ykn*` testleri geçer |
| C: Topi | `staffAssistantIntent.js`, `staffAssistantTools.js`, `staff-assistant-contract.js`; ilgili asistan testleri | `cover` hedefini çıkarır | "Kapağı aç" var olmayan ekrana götürmez; diğer ekran komutları çalışır |

### 2. Dalga (tek ajan, 1. dalga incelendikten sonra)

**D: Temizlik.** Gidecek dosyaları siler; silmeden önce her birinin `src`, `yetkili`, `ykn_eklenti-main` ve `public/sw.js` içinde kullanılmadığını doğrular. Yalnız kapağa ait CSS'i (`src/index.css`), sabitleri ve testleri çıkarır. Karışık testlerde (`parser.test.js`, `edge-cases-ui.test.js`) yalnız kapağa ait vakayı siler, ötekiler kalır. Onay varsa tek seferlik tarayıcı temizliğini ve testini ekler. `README.md` güncellenir; eski tarihli belgelere dokunulmaz.

### 3. Dalga (yazmayan tek ajan)

**E: Bağımsız kontrol.** Yalnız farkı okur: kırık import, sahipsiz `getElementById`, YKN okuması ve fotoğraf kırpma, `Ctrl+P`, yapıştırma, PDF Birleştir, eklenti köprüsü. Bulguyu dosya ve satırla verir.

### 4. Kapanış (ana oturum)
1. Tüm testler, yayın derlemesi, `ci:local`.
2. 0. adımdaki ekranlar yeniden açılır; her kart, 1–8 ve Esc denenir; konsolda hata olmaz.
3. YKN okuması uydurma pasaport ve sahte `/api/ocr` yanıtıyla uçtan uca denenir.
4. Küçük commit'ler: ekran, okuma, Topi, temizlik. Sonra taslak PR.

## Durma kuralları
- Aynı hata üç denemede çözülmezse ajan durur ve rapor verir.
- Kendi dosyası dışında değişiklik gerekirse yapmaz, bildirir.
- Geçmesi için test zayıflatılmaz; yalnız kapağa ait vaka silinir.

## Geri dönüş
Veritabanı ve Cloudflare ayarı değişmez. Sorun olursa önceki sürüm geri yüklenir. Tarayıcıda silinen kapak geçmişi geri gelmez.
