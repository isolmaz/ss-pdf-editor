/**
 * Turkish dictionary — the complete locale.
 *
 * Never hardcode user-facing text: components read keys from here through
 * `t()`. Every other locale supplies the keys it maintains, and a missing key
 * falls back per key (see `index.ts`).
 */

import { a11yPart } from './parts/a11y';
import { annotationsPart } from './parts/annotations';
import { auditPart } from './parts/audit';
import { batchPart } from './parts/batch';
import { boxesPart } from './parts/boxes';
import { commonPart } from './parts/common';
import { comparePart } from './parts/compare';
import { contentWritersPart } from './parts/contentwriters';
import { convertPart } from './parts/convert';
import { deskewPart } from './parts/deskew';
import { dialogsPart } from './parts/dialogs';
import { docopsPart } from './parts/docops';
import { enginesPart } from './parts/engines';
import { errorsPart } from './parts/errors';
import { filePart } from './parts/file';
import { findReplacePart } from './parts/findreplace';
import { formDetectPart } from './parts/formdetect';
import { formsPart } from './parts/forms';
import { homePart } from './parts/home';
import { imposePart } from './parts/impose';
import { measurePart } from './parts/measure';
import { ocrPart } from './parts/ocr';
import { officePart } from './parts/office';
import { optimizePart } from './parts/optimize';
import { pageeditPart } from './parts/pageedit';
import { pageopsPart } from './parts/pageops';
import { pagesPart } from './parts/pages';
import { pdfaPart } from './parts/pdfa';
import { propertiesPart } from './parts/properties';
import { propsPart } from './parts/props';
import { redactPart } from './parts/redact';
import { repairPart } from './parts/repair';
import { reviewPart } from './parts/review';
import { sanitizePart } from './parts/sanitize';
import { scanPart } from './parts/scan';
import { securityPart } from './parts/security';
import { shellPart } from './parts/shell';
import { signaturePart } from './parts/signature';
import { sigValidatePart } from './parts/sigvalidate';
import { stampPart } from './parts/stamp';
import { texteditPart } from './parts/textedit';
import { uatagsPart } from './parts/uatags';
import { verifyPart } from './parts/verify';
import { xfaPart } from './parts/xfa';

export const tr = {
  ...annotationsPart,
  ...dialogsPart,
  ...pageeditPart,
  ...contentWritersPart,
  ...batchPart,
  ...a11yPart,
  ...comparePart,
  ...measurePart,
  ...texteditPart,
  ...propsPart,
  ...auditPart,
  ...boxesPart,
  ...deskewPart,
  ...formsPart,
  ...commonPart,
  ...docopsPart,
  ...enginesPart,
  ...errorsPart,
  ...filePart,
  ...homePart,
  ...imposePart,
  ...ocrPart,
  ...optimizePart,
  ...pageopsPart,
  ...pagesPart,
  ...propertiesPart,
  ...redactPart,
  ...securityPart,
  ...shellPart,
  ...signaturePart,
  ...convertPart,
  ...officePart,
  ...findReplacePart,
  ...reviewPart,
  ...scanPart,
  ...sanitizePart,
  ...formDetectPart,
  ...stampPart,
  ...uatagsPart,
  ...verifyPart,
  ...sigValidatePart,
  ...xfaPart,
  ...pdfaPart,
  ...repairPart,

  'open.pdfFilter': 'PDF belgesi',
  'open.progress': 'Belge açılıyor…',
  'open.pickerFailed': 'Dosya seçici açılamadı; dosyayı sürükleyip bırakabilirsiniz.',
  'open.empty': 'Bu dosya boş.',
  'open.notPdf': 'Bu dosya bir PDF değil.',
  'open.unreadable':
    'Dosya okunamadı: {name}. Taşınmış, silinmiş ya da başka bir program tarafından kilitlenmiş olabilir.',
  'open.refusedBusy': 'Başka bir işlem sürdüğü için açılmadı: {name}. İşlem bitince yeniden açın.',
  'open.indexDamaged':
    'Bu dosya açıldı ama bozuk; başka okuyucular açamayabilir. Göndermeden önce Dosya menüsündeki “PDF’yi onar” komutunu kullanın.',
  'close.title': 'Değişiklikler kaydedilsin mi? — {name}',
  'close.body':
    'Kaydet ve kapat yalnızca dosyaya yazma tamamlandığında belgeyi kapatır. Vazgeç belgeyi ve taslağı korur.',
  'close.exportHint':
    'Dışa aktar indirmeyi başlatır; dosyanın diske yazıldığını doğrulayamayız, belge açık kalır. Kontrol ettikten sonra Kaydetmeden kapat ile taslağı silebilirsiniz.',
  'close.discard': 'Kaydetmeden kapat',
  'close.save': 'Kaydet ve kapat',
  'conflict.body':
    'Üzerine yazarsanız dosya sizin sürümünüzle değiştirilir ve dosyada o zamandan beri yapılan değişiklikler kaybolur. Farklı kaydet, sürümünüzü yeni bir dosyaya yazar ve bu dosyaya dokunmaz.',
  'conflict.overwrite': 'Üzerine yaz',
  'inspection.loading': 'Belge bilgileri inceleniyor…',
  'inspection.failed': 'Belge bilgileri okunamadı. Kaydetme ve dışa aktarma durduruldu; yeniden deneyin.',
  'inspection.fonts.failed':
    'Belgenin yazı tipleri okunamadı. Kaydetme ve dışa aktarma çalışır; yeniden deneyin.',
  'inspection.attachments.failed':
    'Belgenin ek dosyaları okunamadı. Kaydetme ve dışa aktarma çalışır; yeniden deneyin.',
  'inspection.retry': 'Yeniden incele',
  'save.done': 'Kaydedildi: {name}',
  'save.changedMeanwhile': 'Dosya yazılmadı: hazırlanırken belge değişti. Yeniden deneyin.',
  'export.explained': 'Yerinde kaydetme yok: belge yeni bir dosya olarak indirildi.',
  'panel.pages': 'Sayfalar',
  'panel.outline': 'İçindekiler',
  'panel.outline.loading': 'İçindekiler okunuyor…',
  'panel.outline.empty': 'Bu belgede içindekiler yok.',
  'panel.outline.noTarget': '{title}: bu yer işareti bir sayfaya ya da web adresine gitmiyor.',
  'panel.goToPage': '{page}. sayfaya git',
  'draft.restored': '{count} taslak geri yüklendi; belge ve değişiklik günlüğü hazır.',
  'draft.restoredNoHistory':
    '{count} taslak kaydedilmemiş değişiklikleriyle geri yüklendi; {withoutHistory} tanesinde önceki adımlar geri alınamaz.',
  'draft.corrupt':
    '{count} taslak dosyası bozulmuş ve okunamadı. Ayarlar’daki “Tüm yerel verileri sil” onları kaldırır.',
  'draft.openElsewhere':
    '“{name}” düzenleyicinin başka bir penceresinde açık. Üzerinde çalışmaya devam etmek için o pencereye geçin.',
  'draft.engineValues': '{count} form/not düzenlemesi geri yüklendi. Kaydetmeden kapatırsanız kaybolur.',
  'draft.engineValuesDropped': '{count} düzenleme taslakta taşınamadı; kaydetmek için belgeyi açık tutun.',
  'draft.engineValuesLost':
    'Taslaktan gelen {count} form/not düzenlemesinin hiçbiri geri yüklenemedi; düzenlemeleri belgede yeniden yapın.',
  'draft.sourceNotStored':
    'Belge açık, ancak kurtarma kopyası henüz saklanamadı: bir taslak kaydı başarılı olana kadar kaydedilmemiş değişiklikler sekme kapatılırsa veya tarayıcı çökerse korunmaz. {reason}',
  'draft.storageRefused': 'Tarayıcının depolama alanı yazmayı reddetti.',
  'viewer.singlePage': 'Tek sayfa',
  'viewer.book': 'Çift sayfa (kitap)',
  'viewer.fullscreen': 'Tam ekran',
  'shell.menu.file': 'Dosya',
  'shell.menu.edit': 'Düzen',
  'shell.menu.view': 'Görünüm',
  'shell.menu.page': 'Sayfa',
  'shell.menu.tools': 'Araçlar',
  'shell.menu.settings': 'Ayarlar',
  'shell.menu.help': 'Yardım',
  'cmd.reason.noDocument': 'Önce bir belge açın.',
  'cmd.reason.cannotEdit': 'Bu belge şu anda düzenlenemiyor.',
  'cmd.reason.notProtected': 'Bu belge parolayla korunmuyor.',
  'cmd.reason.noPages': 'Önce bir veya daha fazla sayfa seçin.',
  'cmd.reason.noMarks': 'Önce bir işaret seçin.',
  'cmd.reason.selectTool': 'Önce Seçim aracına geçin.',
  'cmd.reason.nothingToUndo': 'Geri alınacak bir şey yok.',
  'cmd.reason.nothingToRedo': 'Yinelenecek bir şey yok.',
  'theme.light': 'Açık tema',
  'theme.dark': 'Koyu tema',
  'theme.system': 'Sistem teması',
  'setting.theme.light': 'Açık tema',
  'setting.theme.dark': 'Koyu tema',
  'setting.theme.system': 'Sistem teması',
  'setting.sensitiveSession': 'Hassas oturum (taslak kaydetmeyi aç/kapat)',
  'setting.purgeDocument': 'Bu belgenin kayıtlı kopyalarını sil',
  'vault.purged':
    'Bu belgenin bu tarayıcıda saklanan {count} öğesi silindi. Bu güvenli silme değildir: diske yazılmış baytların üzerine yazılmaz. İndirdiğiniz kopyalara, açtığınız dosyaya ve yedeklere dokunulmadı.',
  'vault.incomplete':
    'Saklanan kopyaların listesi eksiksiz okunamadı; hiçbir şey silinmedi. Ayarlar’daki “Tüm yerel verileri sil” okunamayan dosyaları da kaldırır.',
  'vault.purgedClosedDrafts':
    'Bu belgenin saklanan {count} öğesi ve kapanmış pencerelerden kalan {drafts} taslağı silindi. Bu güvenli silme değildir. İndirilen kopyalara, açtığınız dosyaya ve yedeklere dokunulmadı.',
  'vault.copyKeptClosedDrafts':
    'Bu belgenin taslağı ve kapanmış pencerelerden kalan {count} taslağı silindi. Saklanan kopyası duruyor: düzenleyicinin açık olan başka bir sekmesi veya penceresi onu kullanıyor.',
  'vault.copyKept':
    'Bu belgenin taslağı silindi, ancak saklanan kopyası duruyor: düzenleyicinin açık olan başka bir sekmesi veya penceresi onu kullanıyor.',
  'vault.copyUnchecked':
    'Bu belgenin taslağı silindi, ancak bir kopyası kalmış olabilir: diğer taslaklar ve pencereler denetlenemedi. Tarayıcıda bu sitenin verilerini temizlemek onu kaldırır.',
  'vault.closedDrafts':
    'Hassas oturum: kalıcı taslak kapalı. Kapanmış pencerelerden kalan {count} taslağı da silindi.',
  'vault.allDeleted':
    'Düzenleyicinin bu tarayıcıda sakladığı her şey silindi. İndirdiğiniz dosyalara, özgün dosyalara ve yedeklere dokunulmadı; diske yazılmış baytların üzerine yazılmaz.',
  'vault.allDeletedPartly': 'Şunlar silinemedi ve hâlâ saklanıyor: {items}. Diğer her şey silindi.',
  'vault.allOtherWindows':
    'Hiçbir şey silinmedi: düzenleyici başka bir pencerede açık. Diğer pencereleri kapatıp yeniden deneyin.',
  'vault.allWindowsUnknown':
    'Hiçbir şey silinmedi: bu tarayıcı, düzenleyicinin başka bir pencerede açık olup olmadığını bildiremiyor. Tüm pencerelerini kapatın, sonra tarayıcı ayarlarından bu sitenin verilerini temizleyin.',
  'vault.store.documents': 'taslaklar, belge kopyaları ve sertifikalar',
  'vault.store.handles': 'son dosyaların bağlantıları',
  'vault.store.models': 'dil modelleri',
  'vault.store.settings': 'son dosyalar, imzalar ve ayarlar',
  'vault.store.offline': 'çevrimdışı dosyalar',
  'vault.purgeNoChannel':
    'Bu tarayıcı diğer pencereleri denetleyemiyor, bu yüzden hiçbir şey silinmedi: başka bir pencerenin kullandığı bir kopya kaybolabilirdi.',
  'batch.folder.watch': 'Klasörü izle',
  'batch.folder.watching': 'Klasör izleniyor',
  'batch.folder.stop': 'İzlemeyi durdur',
  'batch.folder.scanned': '{count} PDF dosyası kuyruğa eklendi.',
  'shell.open': 'Aç',
  'shell.openTabs': 'Açık belgeler',
  'shell.tasks': 'Görevler',
  'shell.closeTab': 'Sekmeyi kapat',
  'shell.commandPalette': 'Komut ara',
  'shell.commandPaletteHint': 'Komut ara (Ctrl+K)',
  'shell.commandPaletteShort': 'Komut ara',
  'shell.backToDocument': 'Belgeye dön',
  'shell.status.memory': 'Bellek',
  'shell.deviceTier.desktop': 'Masaüstü limitleri',
  'shell.deviceTier.mobile': 'Mobil limitleri',
  'shell.deviceTier.desktopHint':
    'Sayfa ve boyut sınırları bu cihazın belleğine göre masaüstü profilinden seçildi.',
  'shell.deviceTier.mobileHint':
    'Sayfa ve boyut sınırları bu cihazın belleğine göre mobil profilden seçildi.',
  'nav.controls': 'Sayfa ve görünüm denetimleri',
  'shell.save': 'Kaydet',
  'shell.export': 'Dışa aktar',

  'tab.dirty': 'Kaydedilmemiş değişiklikler',

  'viewer.rendering': 'Sayfalar hazırlanıyor…',
  'viewer.find.label': 'Belgede ara',
  'viewer.find.placeholder': 'Ara…',
  'viewer.find.matches': '{current} / {total} eşleşme',
  'viewer.find.noMatches': 'Eşleşme yok',
  'viewer.find.scanning': 'Taranıyor…',
  'viewer.find.previous': 'Önceki eşleşme',
  'viewer.find.next': 'Sonraki eşleşme',
  'viewer.find.close': 'Aramayı kapat',
  'viewer.page': 'Sayfa',
  'viewer.of': '/',
  'viewer.zoomIn': 'Yakınlaştır',
  'viewer.zoomOut': 'Uzaklaştır',
  'viewer.zoomReset': 'Gerçek boyut (%100)',
  'viewer.fitWidth': 'Genişliğe sığdır',
  'viewer.fitPage': 'Sayfaya sığdır',
  'viewer.privacyNote': 'Belge cihazınızdan ayrılmaz.',

  'limit.warn.pages': 'Belge çok sayfalı: düzenleme yavaşlayabilir.',
  'limit.viewingOnly.pages': 'Bu belge mobil için büyük; düzenleme kapalı, görüntüleme açık.',
  'limit.viewingOnly.bytes': 'Bu belge mobil için büyük; düzenleme kapalı, görüntüleme açık.',
  'limit.blocked.pages': 'Belge sayfa sınırını aşıyor.',
  'limit.blocked.bytes': 'Belge boyut sınırını aşıyor.',

  'error.unsupported.message': 'Bu özellik bu belge için kullanılamıyor.',
  'error.unsupported.hint': 'Belgeyi farklı kaydedip yeniden deneyin.',
  'error.password-required.message': 'Bu belge parola korumalı.',
  'error.password-required.hint': 'Parolayı girip tekrar deneyin.',
  'error.wrong-password.message': 'Parola hatalı.',
  'error.wrong-password.hint': 'Parolayı kontrol edip tekrar deneyin.',
  'error.encrypted-unsupported.message': 'Şifreli belgeler bu işlem için açılamıyor.',
  'error.encrypted-unsupported.hint': 'Önce parolayı kaldırıp yeniden deneyin.',
  'error.corrupt-document.message': 'Belge bozuk görünüyor.',
  'error.corrupt-document.hint': 'Dosyayı başka bir okuyucuda açmayı deneyin.',
  'error.unsupported-format.message': 'Bu dosya biçimi desteklenmiyor.',
  'error.unsupported-format.hint': 'PDF dosyası seçin.',
  'error.file-too-large.message': 'Dosya boyut sınırını aşıyor.',
  'error.file-too-large.hint': 'Dosyayı küçültüp yeniden deneyin.',
  'error.page-limit.message': 'Belge sayfa sınırını aşıyor.',
  'error.page-limit.hint': 'Belgeyi bölerek açın.',
  'error.quota-exceeded.message': 'Tarayıcı depolama alanı doldu.',
  'error.quota-exceeded.hint': 'Yer açın veya dosyayı dışa aktarın.',
  'error.out-of-memory.message': 'Bellek yetersiz kaldı.',
  'error.out-of-memory.hint': 'Diğer sekmeleri kapatıp yeniden deneyin.',
  'error.aborted.message': 'İşlem iptal edildi.',
  'error.aborted.hint': 'İstediğiniz zaman yeniden başlatabilirsiniz.',
  'error.timeout.message': 'İşlem zaman aşımına uğradı.',
  'error.timeout.hint': 'Daha küçük bir aralıkla yeniden deneyin.',
  'error.write-failed.message': 'Dosyaya yazılamadı.',
  'error.write-failed.hint': 'Hedefi kontrol edip Dışa aktar ile yeniden deneyin.',
  'error.redaction-geometry-unknown.message':
    'Eski karartma işaretlerinin koordinatları güvenle yorumlanamıyor.',
  'error.redaction-geometry-unknown.hint':
    'İşaretleri temizleyip belge üzerinde yeniden çizin veya metni yeniden arayın. Belgeniz değiştirilmedi.',
  'error.redaction-incomplete.message':
    'Karartma uygulanmadı: işaretin altındaki bir görsel ya da çizim bu belgeden tam olarak silinemiyor.',
  'error.redaction-incomplete.hint':
    'Belgeniz değiştirilmedi. İşareti görselin tamamını kaplayacak biçimde büyütüp yeniden deneyin.',
  'error.redaction-no-marks.message': 'Önce sayfada bir alan işaretleyin.',
  'error.redaction-no-marks.hint':
    'Kalıcı karartma aracıyla silinecek yerin üzerine kutu çizin, sonra uygulayın.',
  'error.measurement-refused.message': '{page}. sayfadaki ölçüm kaydedilemiyor.',
  'error.measurement-refused.hint': 'Ölçümü seçip silin ve yeniden ölçün.',
  'error.typed-text-refused.message':
    '{page}. sayfaya yazılan metinde hiçbir yazı tipinde bulunmayan karakterler var: {chars}',
  'error.typed-text-refused.hint': 'Bu metni seçip silin ve bu karakterler olmadan yeniden yazın.',
  'error.link-address-missing.message': 'Bağlantının açacağı adresi yazın.',
  'error.link-address-missing.hint': 'Adres https://, http:// veya mailto: ile başlamalı.',
  'error.link-address-refused.message': 'Bağlantı bu adresi açamaz.',
  'error.link-address-refused.hint': 'https://, http:// veya mailto: ile başlayan bir adres girin.',
  'error.verification-failed.message': 'Kaydetme doğrulanamadı; özgün dosya korunuyor.',
  'error.verification-failed.hint': 'Belge kirli kaldı; Dışa aktar ile yeni dosya oluşturun.',
  'error.conflict.message': 'Dosya siz açtıktan sonra değişmiş.',
  'error.conflict.hint':
    'Dosyayı sizin sürümünüzle değiştirmek için Üzerine yaz’ı, yeni bir dosyaya yazmak için Farklı kaydet’i seçin ya da Vazgeç’e basın.',
  'error.asset-missing.message': 'Gerekli paket indirilmemiş.',
  'error.asset-missing.hint':
    'İnternete bağlanıp yeniden deneyin ya da Ayarlar, Çevrimdışı kullanım bölümünden indirin.',
  'error.asset-hash-mismatch.message': 'Paket doğrulanamadı.',
  'error.asset-hash-mismatch.hint': 'Paketi yeniden indirin.',
  'error.asset-offline.message': 'Düzenleyicinin bu parçası henüz bu cihazda yok.',
  'error.asset-offline.hint': 'İnternete bağlanıp sayfayı yenileyin.',
  'error.asset-stale.message':
    'Düzenleyicinin bu parçası yüklenemedi; bu sayfa açıldığından beri uygulama güncellenmiş olabilir.',
  'error.asset-stale.hint': 'Yeni sürümü almak için sayfayı yenileyin; sürerse bağlantınızı denetleyin.',
  'error.font-missing.message': 'Gerekli yazı tipi bulunamadı.',
  'error.font-missing.hint': 'Yazı tipi paketini indirin veya başka bir yazı tipi seçin.',
  'error.ocr-language-missing.message': 'Seçilen OCR dili yüklü değil.',
  'error.ocr-language-missing.hint':
    'İnternete bağlanıp yeniden deneyin. Türkçe ve İngilizce, Ayarlar, Çevrimdışı kullanım bölümünden önceden indirilebilir.',
  'error.voice-unavailable.message': 'Cihazda belgenin dilinde yerel bir ses bulunamadı.',
  'error.voice-unavailable.hint': 'İşletim sistemine o dil için yerel bir ses kurun.',
  'error.permission-denied.message': 'Dosya erişim izni verilmedi.',
  'error.permission-denied.hint': 'İzin verin veya Dışa aktar ile indirin.',
  'error.pdfa-failed.message': 'PDF/A dönüştürücü çalışamadı.',
  'error.pdfa-failed.hint': 'Dosyayı yeniden deneyin; sürerse sayfayı yenileyip bir kez daha deneyin.',
  'error.pdfa-not-compliant.message': 'Dosya PDF/A kurallarına uygun hale getirilemedi.',
  'error.pdfa-not-compliant.hint':
    'Denetim sonucundaki ihlallere bakın; başka bir PDF/A düzeyini deneyebilirsiniz.',
  'error.internal.message': 'Beklenmeyen bir hata oluştu.',
  'error.internal.hint': 'İşlemi yeniden deneyin; sürerse bildirin.',

  'panel.attachments': 'Ekler',
  'panel.attachments.empty': 'Bu belgede ek yok.',
  'panel.attachments.save': 'Eki kaydet',
  'panel.layers': 'Katmanlar',
  'panel.layers.empty': 'Bu belgede katman yok.',
  'panel.signatures': 'İmzalar',
  'panel.signatures.empty': 'Bu belgede imza alanı yok.',
  'panel.signatures.unsigned': 'İmzalanmamış alan',
  'panel.signatures.signed': 'İmzalı',
  'panel.search': 'Sonuçlar',
  'panel.search.empty': 'Eşleşme yok.',
  'panel.search.count': '{count} eşleşme',
  'panel.search.running': 'Aranıyor…',
  'print.title': 'Yazdırma',
  'print.range': 'Sayfa aralığı',
  'print.rangeAll': 'Tüm sayfalar',
  'print.rangeCurrent': 'Geçerli görünüm',
  'print.rangeCustom': 'Aralık',
  'print.rangePlaceholder': 'örn. 1-3, 5, 8-10',
  'print.scale': 'Ölçek',
  'print.scaleFit': 'Sayfaya sığdır',
  'print.scaleActual': 'Gerçek boyut',
  'print.start': 'Yazdır',
  'print.cancel': 'Vazgeç',
  'print.invalidRange': 'Aralık okunamadı: {value}',
  'print.emptyRange': 'Seçilen aralıkta sayfa yok.',
  'print.preparing': 'Sayfalar hazırlanıyor: {done}/{total}',
  'reading.toggle': 'Okuma modu',
  'reading.voice': 'Sesli okuma',
  'reading.play': 'Oku',
  'reading.pause': 'Duraklat',
  'reading.stop': 'Durdur',
  'reading.rate': 'Hız',
  'reading.noLocalVoice': 'Cihazda yerel {language} sesi yok; sesli okuma kullanılamıyor.',
  'reading.empty': 'Bu sayfada okunacak metin bulunamadı.',
  'reading.page': '{page}. sayfa',
  'tools.snapshot': 'Görüntü al',
  'tools.snapshotCopy': 'Panoya kopyala',
  'tools.snapshotCopied': 'Görüntü panoya kopyalandı.',
  'tools.snapshotDownload': 'PNG indir',
  'tools.snapshotReduced': 'Görünüm tam çözünürlük için fazla büyük, bu yüzden görüntü daha az ayrıntılı.',
  'tools.snapshotSaved': 'Görüntü kaydedildi: {name}',
  'tools.magnifier': 'Büyüteç',
  'lang.select': 'Dil',

  // Tools Rail
  'tools.backToAll': 'Tüm araçlara dön',
  'tools.group.pages': 'Sayfaları düzenle',
  'tools.rotate': 'Sayfaları döndür',
  'tools.rotateDesc': 'Sayfaları 90° sağa veya sola çevir',
  'tools.delete': 'Sayfaları sil',
  'tools.deleteDesc': 'Seçili sayfaları belgeden kaldır',
  'tools.extract': 'Sayfaları ayıkla',
  'tools.extractDesc': 'Belirli sayfaları yeni PDF olarak ayır',
  'tools.split': 'Belgeyi böl',
  'tools.splitDesc': 'Aralıklara veya sayfa sayısına göre böl',
  'tools.combine': 'Belge ekle',
  'tools.combineDesc': 'Başka bir PDF dosyasını buraya ekle',
  'tools.group.export': 'Dönüştür ve dışa aktar',
  'tools.exportOptions': 'Dışa aktarma seçenekleri',
  'tools.exportOptionsDesc': 'PDF, sıkıştırılmış, görsel, metin',
  'tools.compress': 'Dosyayı küçült',
  'tools.compressDesc': 'Dosya boyutunu kaliteden ödün vermeden küçült',
  'tools.exportImages': 'Sayfaları görsel olarak dışa aktar',
  'tools.exportImagesDesc': 'PNG, JPEG veya WebP resim dosyası olarak aktar',
  'tools.exportText': 'Metni dışa aktar',
  'tools.exportTextDesc': 'Metni düz metin veya Markdown olarak ayıkla',
  'tools.group.sign': 'Doldur ve imzala',
  'tools.sign': 'Belgeyi imzala',
  'tools.signDesc': 'Yerel PKCS#12 sertifikası ile imzala',
  'tools.formFill': 'Form alanlarını doldur',
  'tools.formFillDesc': 'Mevcut form kutucuklarını yönet',
  'tools.formCreate': 'Form alanı ekle',
  'tools.formCreateDesc': 'Metin kutusu, onay kutusu veya buton ekle',
  'tools.group.security': 'Güvenlik ve karartma',
  'tools.protect': 'Parola ile koru',
  'tools.protectDesc': 'AES-256 şifreleme ve izin kısıtlama',
  'tools.unlock': 'Parolayı kaldır',
  'tools.unlockDesc': 'Korumalı PDF şifresini çöz',
  'tools.redact': 'Kalıcı karartma',
  'tools.redactDesc': 'Metin ve görselleri geri getirilemez sil',
  'tools.group.stamp': 'Numaralandırma ve filigran',
  'tools.pageNumbers': 'Sayfa numarası ve üst/alt bilgi',
  'tools.pageNumbersDesc': 'Başlık ve altbilgiye sayfa numarası bas',
  'tools.watermark': 'Filigran ekle',
  'tools.watermarkDesc': 'Sayfaların arkasına veya üstüne metin filigranı bas',
  'tools.searchCommands': 'Tüm komutları ara (Ctrl+K)',

  // Export Dialog
  'export.title': 'Dışa aktarma seçenekleri',
  'export.thisPdf': 'Bu PDF ({size:bytes})',
  'export.compressed': 'Sıkıştırılmış PDF',
  'export.fileFormats': 'Dosya biçimleri',
  'export.imageFormat': 'Görsel biçimi',
  'export.textFormat': 'Metin biçimi',
  'export.downloadPdf': 'PDF indir',
  'export.downloadCompressed': 'Sıkıştırılmış PDF indir',
  'export.compressedDone':
    'Sıkıştırılmış kopya indirildi: {name} ({before:bytes} → {after:bytes}). Açık belge değişmedi.',
  'export.downloadImages': 'Görselleri indir',
  'export.downloadText': 'Metin dosyasını indir',
  'export.levelHigh': 'Daha küçük dosya',
  'export.levelMedium': 'Dengeli',
  'export.levelLow': 'Daha yüksek kalite',

  // Context Menu
  'context.selection': 'Seçili metin işlemleri',
  'context.highlight': 'Vurgula',
  'context.underline': 'Altını çiz',
  'context.strikeout': 'Üstünü çiz',
  'context.copy': 'Metni kopyala',
  'context.redact': 'Seçimi karart',
  'context.addNote': 'Not ekle',
  'context.pageAndEdit': 'Sayfa ve düzenleme',
  'context.rotateCW': 'Sağa döndür',
  'context.rotateCCW': 'Sola döndür',
  'context.deletePage': 'Bu sayfayı sil',
  'context.addText': 'Metin ekle',
  'context.editText': 'Metni düzenle',
  'context.drawInk': 'Serbest çizim',
  'context.fitWidth': 'Genişliğe sığdır',

  // Toolbars & Nav
  'toolbar.hand': 'El aracı',

  'update.available': 'Yeni bir güncelleme mevcut. Değişiklikleri uygulamak için yenileyin.',
  'update.refresh': 'Yenile',
  'update.saveFirst':
    'Yeni sürüm hazır ama bu sekmede kaydedilmemiş çalışma var, bu yüzden yenilenmedi. Kaydedip yeniden yükleyin.',
} as const;

export type MessageKey = keyof typeof tr;
