# Anlık iş akışı

Yalnız şu anda yürüyen işi ve kimde olduğunu taşır; biten satır silinir. Sıra [PLAN](../PLAN.md), biten iş [COMPLETED-PLAN](../COMPLETED-PLAN.md) dosyasındadır. En çok yedi satır; günü geçen satır düzeltilir ya da silinir.

Son güncelleme: 2026-12-31.

| İş | Kimde | Durum | Sonraki adım |
|---|---|---|---|
| Bilinen sınırlar, plan ve takip sadeleştirmesi (tek PR) | Ana oturum | İncelemede | Temiz inceleme ve yeşil CI ile birleştir |
| Güven düzeltmeleri 1–3 | Ana oturum | Başlamadı | Üç kusuru önce denemeyle göster |
| Sabit ajanlar SA1 | Ana oturum | Plan onaylı (384); kod yok | Güven düzeltmelerinden sonra başla |
