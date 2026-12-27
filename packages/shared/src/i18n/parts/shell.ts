/**
 * Shell vocabulary: tasks, panels, progress
 * and history.
 */

export const shellPart = {
  'nav.pageNumber': 'Sayfa numarası',
  'nav.pageButton': '{page}. sayfa, toplam {count}. Görünüm seçenekleri',
  'nav.goToPage': 'Sayfaya git',
  'nav.pageInvalid': '1–{count} arası yazın',
  'nav.prevPage': 'Önceki sayfa',
  'nav.nextPage': 'Sonraki sayfa',
  'nav.zoomMenu': 'Yakınlaştırma düzeyi',
  'nav.zoomCustom': 'Yakınlaştırma (%)',
  'nav.zoomInvalid': '%25 ile %400 arasında bir değer yazın.',
  'mode.edit': 'Düzenle',
  'shell.home': 'Başlangıç ekranı',
  'shell.undo': 'Geri al',
  'shell.redo': 'Yinele',
  'shell.rename.prompt': 'Belge adı',
  'shell.rename.done': 'Belge adı değişti: {name}',
  'shell.shortcuts.title': 'Klavye kısayolları',
  'shell.shortcuts.hint':
    'Aşağıdaki belge işlemleri için açık bir PDF gerekir; bu liste için gerekmez. Yazı alanı kendi tuşlarını kullanır; Ctrl+S ve Ctrl+K her yerde çalışır.',
  'shell.shortcuts.firstPage': 'İlk sayfa',
  'shell.shortcuts.lastPage': 'Son sayfa',
  'shell.about.offline': 'Çevrimdışı hazırlık',
  'shell.about.prepare': 'Çevrimdışı için hazırla',
  'shell.about.source': 'Kaynak kodu (AGPL-3.0)',

  'panel.view.loading': 'Okunuyor…',
  'panel.search.start': 'Aramak istediğiniz sözcüğü yazın.',
  'panel.history': 'Geçmiş',
  'panel.history.empty': 'Bu belgede işlem geçmişi yok.',
  'panel.history.undoable': '{count} adım geri alınabilir',
  'panel.history.redoable': '{count} adım yinelenebilir',
  'panel.history.final': 'Geri alınamaz',
  'panel.history.report': 'Son işlemin raporu',
  'panel.history.limit':
    'Bellekten tasarruf için bu belgenin en eski adımları artık geri alınamaz; Geçmiş paneli bu adımları işaretler.',
  'panel.toolSettings': 'Araç ayarları',
  'panel.redaction': 'Karartma',

  'progress.done': '{done} / {total} bitti',
  'progress.stopping': 'Durduruluyor…',
  'progress.stopped': 'Durduruldu. Belge değişmedi.',
  'progress.label': 'İşlem durumu',

  /* Offline readiness (`offline.ts`): what the worker answers, said as it is. */
  'offline.unavailable':
    'Çevrimdışı hazırlık durumu okunamadı: bu pencerede çalışan bir servis çalışanı yok.',
  'offline.unknown': 'Çevrimdışı durum denetlenemedi. İnternete bağlanıp yeniden deneyin.',
  'offline.ready': 'Düzenleyici çevrimdışı kullanıma hazır.',
  'offline.incomplete': 'Bu cihazda henüz olmayanlar ({count}): {facts}.',
  'offline.leftOut': 'İndirilmeyenler: {facts}.',
  'offline.part.core': 'başlangıç sayfası',
  'offline.part.app': 'düzenleyici araçları',
  'offline.part.convert': 'dosya dönüştürme',
  'offline.part.pdfjs': 'sayfa görüntüleme',
  'offline.part.mupdf': 'düzenleme ve kaydetme',
  'offline.part.fonts': 'belge yazı tipleri',
  'offline.part.tesseract': 'metin tanıma',
  'offline.part.pdfa': 'PDF/A dönüştürme',
  'offline.prepared': '{count} dosya çevrimdışı önbelleğe alındı.',
  'offline.prepareFailed': '{count} dosya hazırlandı, {failed} dosya indirilemedi; hazırlık tamamlanmadı.',

  /* A figure the reader released could not be; the session keeps running. */
  'notice.engineReleaseFailed':
    'Bir belgenin belleği serbest bırakılamadı; bellek bir sonraki işlemde yeniden kullanılır.',
  'toolbar.markup': 'Metni işaretle',
  'toolbar.measure': 'Ölç',
  'cmd.measureDistance.label': 'Mesafe ölç',
  'cmd.measurePerimeter.label': 'Çevre ölç',
  'cmd.measureArea.label': 'Alan ölç',
  'tool.redact.apply': 'Karartmayı uygula',
  'settings.open': 'Ayarlar',
  'settings.title': 'Ayarlar',
  'settings.intro': 'Tercihler bu cihazda saklanır; belgeleriniz hiçbir yere gönderilmez.',
  'settings.section.appearance': 'Görünüm',
  'settings.section.annotations': 'İşaretler',
  'settings.section.privacy': 'Gizlilik ve depolama',
  'settings.section.offline': 'Çevrimdışı kullanım',
  'settings.section.help': 'Yardım',
  'settings.language': 'Dil',
  'settings.theme': 'Tema',
  'settings.author': 'Yazar',
  'settings.author.hint': 'Yeni işaretlerde ve notlarda bu ad görünür.',
  'settings.sensitive': 'Hassas oturum',
  'settings.sensitive.hint':
    'Açıkken bu belgenin taslağı ve kopyaları cihaza yazılmaz; kayıtlı olanlar silinir.',
  'settings.purge.hint':
    'Bu belgenin cihazda tutulan taslak ve kopyalarını siler. Belge açık kalır; yapacağınız ilk değişiklik yeniden saklanır.',
  'settings.purge.action': 'Sil',
  'settings.deleteAll': 'Tüm yerel verileri sil',
  'settings.deleteAll.hint':
    'Bu tarayıcıda saklanan taslakları, belge kopyalarını, son dosyaları, imzaları, sertifikaları, dil modellerini, ayarları ve çevrimdışı dosyaları siler.',
  'settings.deleteAll.action': 'Her şeyi sil…',
  'settings.deleteAll.question':
    'Bu işlem geri alınamaz. Yalnızca taslakta duran çalışmalar kaybolur; açık belgeler açık kalır.',
  'settings.deleteAll.confirm': 'Her şeyi sil',
  'settings.offline': 'Çevrimdışı paketler',
  'settings.offline.hint':
    'Düzenleme araçları kendiliğinden iner; tarayıcıda veri tasarrufu açıksa inmez. Hazırla, onları dosya dönüştürmeyle birlikte hemen indirir.',
  'settings.offline.check': 'Durumu denetle',
  'settings.offline.prepare': 'Hazırla',
  'settings.offline.ocr': 'Çevrimdışı metin tanıma',
  'settings.offline.ocr.hint': 'Türkçe ve İngilizce, yaklaşık 22 MB. Diğer diller ilk kullanımda indirilir.',
  'settings.offline.pdfa': 'Çevrimdışı PDF/A dönüştürme',
  'settings.offline.pdfa.hint': 'İnternet yokken PDF/A olarak kaydetmenizi sağlar, yaklaşık 15 MB.',
  'settings.shortcuts.open': 'Göster',
  'shell.saveAs': 'Farklı kaydet…',

  /* The recovery screen (`recovery.tsx`) and the viewer's engine failure: what a crashed or
     half-loaded shell says, and the one thing that gets out of it. */
  'recovery.title': 'Düzenleyici durdu',
  'recovery.drafts':
    'Açık belgeleriniz bu cihazda taslak olarak saklanır ve sayfa yenilenince geri gelir; hassas oturumdaki (örneğin parolayla açılan) bir belge saklanmaz, yeniden açmanız gerekir.',
  'recovery.reload': 'Yeniden yükle',
  'recovery.save': 'Açık belgeleri kaydet',
  'recovery.saved': '{name}: bir kopyası indirildi.',
  'recovery.redactions':
    '{name}: karartma işaretleri uygulanmadı; indirilen kopyada işaretlerin altındaki içerik duruyor.',
} as const;
