![Venvy: Python ortamları, paketler ve projeler tek yan panelde](docs/banner.png)

[English](README.md) | [Русский](README.ru.md)

Venvy, VSCodium ve VS Code tabanlı diğer editörler için bir Python yan paneli. Venv'i oluşturur, kodunun import ettiği paketleri kurar, projeni çalıştırır, bozuk ya da güvensiz bir şey olunca haber verir.

**Ücretsiz ve açık kaynak. Hesap yok, telemetri yok, yapay zekâ yok.**

## Boş klasörden çalışan uygulamaya

![Boş bir klasör çalışan bir FastAPI projesine dönüşüyor: şablonu seç, dosyalara bak, başlat](docs/demo.gif)

20 şablondan birini seç, oluşacak dosyalara bak, başlat. Kayıtta paketlerin indiği bölüm hızlandırıldı.

## Neler yapar?

| Ara ve kur | Sorunları bul | Geri dön |
| :---: | :---: | :---: |
| ![jinja2 arama sonucu ve bilinen güvenlik açığı uyarısı](docs/search.png) | ![Açıklanmış bir hata ve proje sorunları listesi](docs/checks.png) | ![Geri alma düğmesiyle paket geçmişi](docs/history.png) |
| PyPI ve Homebrew tek aramada. Uyarıları ve çalışacak komutu önceden görürsün. | Hatanın nedeni ve kodundaki satırı, eksik paketler ve `.env` anahtarları. | Terminaldeki `pip install` dahil her paket değişikliği listede. |

## Özellikler

**Projeler**
- FastAPI, Flask, Django, Streamlit, Dash, NiceGUI, GraphQL, WebSocket, Telegram ve Discord botu, Kivy, CustomTkinter, PySide6, Pygame, veri analizi, makine öğrenmesi, web kazıma, komut satırı aracı ve zamanlanmış işler için şablonlar. Var olan dosyaların üzerine yazılmaz.
- Uygulamanı başlat, durdur, yeniden başlat. Port doluysa Venvy hangi programın kullandığını söyler ve boş olan sonraki portu önerir.
- Hatalar internetsiz, sabit kurallarla açıklanır. Venvy hatayı tanımıyorsa tahmin etmez, özgün mesajı gösterir.

**Ortamlar**
- Tek tıkla venv oluştur ya da önce Python sürümünü seç. Yeni terminaller venv aktif açılır.
- Python güncellemesi veya taşınan klasör yüzünden bozulan venv'i aynı paketlerle yeniden kur. Yenisi çalışana kadar eskisi durur.

**Paketler**
- Kur, güncelle, kaldır ya da eski bir sürüm seç; kurarken `requirements.txt` dosyasına ekle. `uv.lock` olan projelerde `uv add` kullanılır.
- `import cv2` seni `opencv-python` paketine, `import yaml` ise `PyYAML` paketine götürür.
- Eskimiş, açığı olan, çakışan, listeye yazılmamış ya da kullanılmıyor gibi görünen paketleri bul.
- Geri alma yalnızca venv'deki paketleri değiştirir, dosyalarına dokunmaz. Klasörden ya da URL'den kurulan paketler izlenmez.

**Gizli bilgiler**
- `.env` veya `.env.example` içinde eksik anahtarları ve Git'in commit edeceği `.env` dosyalarını bul.

## Kurulum

1. VSCodium'da **Uzantılar** bölümünü aç.
2. **Venvy** diye ara ve **Yükle**'ye bas.
3. Bir proje klasörü aç ve yan çubuktaki Venvy simgesine tıkla.

Python 3 ya da [uv](https://docs.astral.sh/uv/) gerekir. Homebrew araması için macOS veya Linux'ta `brew` kurulu olmalı. Venvy ilk kullanımda paket listelerini indirir, yaklaşık 18 MB.

Panel Türkçe, İngilizce ve Rusça kullanılabilir.

## Paketleri böyle kurmak güvenli mi?

Paketler resmi PyPI ve Homebrew sunucularından gelir (pip veya uv ayarında başka bir kaynak tanımlıysa oradan). Ama PyPI'da herkes paket yayınlayabilir. Bu yüzden Venvy önce denetler:

- **Zararlı olduğu bildirilen paketler durdurulur.** Venvy, `requirements.txt` içindekiler dahil PyPI paketlerini kurmadan ve güncellemeden önce [OSV](https://osv.dev) kayıtlarına bakar. Denetim tamamlanamazsa devam edip etmemeye sen karar verirsin.
- **Riskli paketlerde uyarı çıkar:** bilinen açıklar, geri çekilmiş sürümler, 30 günden yeni paketler ve en çok indirilen 15.000 paketin dışında kalan adlar.
- **Güvenmediğin klasörlerde hiçbir şey çalışmaz.** Kısıtlı Mod'da Venvy kapalıdır.

Sınırları da var. Henüz kimsenin bildirmediği zararlı yazılımı tanıyamaz. Bir paketin beraberinde getirdiği bağımlılıklar ve `requirements.txt` içinde sürüm aralığı yazan satırlar kurulmadan önce denetlenmez. Tanımadığın bir paketse önce proje sayfasını oku.

## Bilgisayarından ne çıkıyor?

Telemetri yok. Venvy listeleri `pypi.org`, `formulae.brew.sh` ve `hugovk.dev` adreslerinden indirir. PyPI paketlerini açtığında, kurduğunda, güncellediğinde ya da geri yüklediğinde adları ve sürümleri `pypi.org` ve `osv.dev` adreslerine gider. Buna, `requirements.txt` ile kurulum yaparken o dosyadaki, venv'i yeniden kurarken `uv.lock` içindeki paketler de dahildir. **Paketleri denetle**, kurulu paketlerinin adlarını ve sürümlerini `osv.dev` adresine gönderir. `.env` dosyalarındaki değerler ne gösterilir ne gönderilir.

## Katkı

```bash
npm install
npm test
```

Çalıştırmak için editörde <kbd>F5</kbd> tuşuna bas. Hataları [Issues](https://github.com/fo59/venvy/issues) sayfasında Türkçe, İngilizce ya da Rusça bildirebilirsin.

MIT lisanslı. Geliştiren: [fo59](https://github.com/fo59).
