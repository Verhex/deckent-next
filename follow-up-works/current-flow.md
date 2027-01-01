# Anlık iş akışı

Yalnız şu anda yürüyen işi ve kimde olduğunu taşır; biten satır silinir. Sıra [PLAN](../PLAN.md), biten iş [COMPLETED-PLAN](../COMPLETED-PLAN.md) dosyasındadır. En çok yedi satır; günü geçen satır düzeltilir ya da silinir.

Son güncelleme: 2026-12-31.

| İş | Kimde | Durum | Sonraki adım |
|---|---|---|---|
| Belirsiz ERP kaydını kapatma, koşan işin harcama tavanı, sonuç gösterme onayı (387, 388) | Ana oturum; ortak temel, sonra üç paralel kol | Ortak temel yazılıyor | Üç kolu başlat; hepsi tek PR'da birleşir |
| Sabit ajanlar SA1 | Ana oturum | Plan onaylı (384); kod yok | Güven düzeltmelerinden sonra başla |
