/**
 * Error vocabulary of the operation panels: the codes they can raise in addition
 * to the base set. Every code needs a Turkish
 * message and a "what to do" hint — `errors.test.ts` holds the line count.
 */

export const errorsPart = {
  'error.pending-redactions.message':
    'Karartma işaretleri henüz uygulanmadı. Şimdilik kaydetme, indirme, yazdırma, dosya oluşturma, sayfa ekleme, değiştirme ve kırpma kapalı. Sayfaları döndürebilir, taşıyabilir ve silebilirsiniz.',
  'error.pending-redactions.hint':
    'Hiçbir şey yazılmadı. Karartmaları uygulayın veya işaretleri temizleyip yeniden deneyin; uygulanmamış işaretli dosya, silinecek içeriği hâlâ taşır.',
  'error.range-invalid.message': 'Sayfa aralığı okunamadı.',
  'error.range-invalid.hint': '1-3, 5 veya 8-10 gibi bir aralık girin.',
  'error.value-out-of-range.message': 'Bir alanın değeri izin verilen aralığın dışında.',
  'error.value-out-of-range.hint': 'İşaretli alanı izin verilen en küçük ve en büyük değer arasında girin.',
  'error.selection-empty.message': 'Önce sayfa seçin.',
  'error.selection-empty.hint': 'Sayfalar panelinden bir veya daha fazla sayfa seçin.',
  'error.input-missing.message': 'Bu işlemin üzerinde çalışacağı bir şey henüz yok.',
  'error.input-missing.hint':
    'Paneldeki alandan istenen dosyayı ya da görselleri seçin veya bir sayfa tarayın, sonra yeniden çalıştırın.',
  'error.no-text.message': 'Seçilen sayfalarda okunabilir metin yok.',
  'error.no-text.hint': 'Sayfalar taranmış görünüyor; önce OCR uygulayıp yeniden deneyin.',
  'error.no-match.message': 'Aranan metin seçilen sayfalarda bulunamadı.',
  'error.no-match.hint':
    'Yazımı kontrol edin; büyük/küçük harf ve tam sözcük seçeneklerini kapatıp yeniden deneyin. Taranmış sayfalarda önce OCR gerekir.',
  'error.no-xfa.message': 'Bu belgede XFA formu yok.',
  'error.no-xfa.hint': 'Bu işlem yalnızca XFA içeren PDF formlarında çalışır.',
  'error.no-bookmarks.message': 'Bu belgede bölünecek yer imi yok.',
  'error.no-bookmarks.hint': 'Belgeyi bölmek için başka bir yöntem seçin.',
  'error.xfa-dynamic.message': 'Bu dinamik bir XFA formu: içeriği yalnızca XFA şablonunda duruyor.',
  'error.xfa-dynamic.hint':
    'Formu “XFA formunu doldur” ile açın ya da “XFA’yı normal PDF yap” işlemini kullanın.',
  'error.xfa-static.message': 'Bu statik bir XFA formu: sayfaları zaten PDF’nin içinde.',
  'error.xfa-static.hint':
    'Alanları “Form alanlarını düzleştir” ile düzleştirin ya da “XFA’yı kaldır” ile yalnızca standart form alanlarını bırakın.',
  'error.text-overflow.message': 'Yeni metin sayfanın altından taşıyor.',
  'error.text-overflow.hint':
    'Metni kısaltın ya da yazı boyutunu veya satır aralığını küçültün. Belgeniz değişmedi.',
  'error.ocr-language-empty.message': 'Tanıma dili seçilmedi.',
  'error.ocr-language-empty.hint': 'En az bir dil seçip yeniden deneyin.',
  'error.text-present.message': 'Seçilen sayfaların hepsinde zaten metin var.',
  'error.text-present.hint':
    'Okunacak bir şey yoktu. Yine de okutmak için “Mevcut metin” altında “Yeniden oku” seçeneğini seçin.',
  'error.glyph-missing.message': 'Yazıda hiçbir yazı tipinde bulunmayan karakterler var: {chars}',
  'error.glyph-missing.hint':
    'Bu karakterleri metinden çıkarın ya da yazı tipinde bulunan karakterlerle değiştirin. Hiçbir şey yazılmadı; belgeniz değişmedi.',
  'error.replacement-invalid.message':
    'Yerine yazılacak metinde yerleştirilemeyen satır sonu, sekme veya görünmez karakterler var: {chars}',
  'error.replacement-invalid.hint':
    'Yeni metni tek satıra yazın ve bu karakterleri çıkarın. Hiçbir şey yazılmadı; belgeniz değişmedi.',
  'error.text-empty.message': 'Sayfaya yazılacak metin boş.',
  'error.text-empty.hint': 'Formdaki metin alanını doldurup yeniden çalıştırın.',
  'error.certificate-unreadable.message': 'Sertifika dosyası açılamadı: parola yanlış ya da dosya bozuk.',
  'error.certificate-unreadable.hint':
    'Dosya dışa aktarılırken belirlenen parolayı yazın ya da başka bir .p12 veya .pfx dosyası seçin.',
  'error.data-file-invalid.message': 'Bu veri dosyası okunamadı.',
  'error.data-file-invalid.hint':
    'Dosya bozuk ya da başka türde. Bu uygulamadan veya başka bir PDF okuyucudan dışa aktarılmış bir veri dosyası seçin.',
  'error.line-invalid.message': '{line}. satır bir ad ve eşittir işaretiyle başlamalı.',
  'error.line-invalid.hint':
    'Her satıra tek bir kayıt yazın: ad=değer; hesaplamak için toplam = fiyat * adet.',
  'error.field-unknown.message': 'Formda bu adla bir alan yok: {names}',
  'error.field-unknown.hint':
    'Hesaplamadaki adların yazımını kontrol edin. Hiçbir şey yazılmadı; belgeniz değişmedi.',
  'error.field-name-taken.message': 'Belgede “{name}” adlı bir alan zaten var.',
  'error.field-name-taken.hint': 'Yeni alana başka bir ad verin.',
  'error.field-name-invalid.message': 'Alan adı boş olamaz ve nokta içeremez.',
  'error.field-name-invalid.hint': 'Nokta içermeyen bir ad yazın, örneğin toplam_1.',
  'error.options-missing.message': 'Bu alan türü için en az bir seçenek gerekir.',
  'error.options-missing.hint': 'Seçenekleri virgülle ayırarak yazın, örneğin Evet, Hayır.',
  'error.password-policy.message': 'Parola politikası gereği işlem durduruldu.',
  'error.password-policy.hint': 'Açma parolası boş olamaz; parolalarda = ve , kullanılamaz.',
} as const;
