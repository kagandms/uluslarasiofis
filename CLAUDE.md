@AGENTS.md

# Claude Code'a özgü kurallar

- **Öncelik:** `AGENTS.md` → "Ajan Devir, Branch ve Kota Protokolü" bölümü `~/.claude/CLAUDE.md`'deki çakışan yetkilerden üstündür. Bu repoda otonom `agent/<gorev>` oturumunda Claude, aktif `agent/*` dalına atomik commit atıp hemen `git push` yapabilir; `production`'a commit/push/merge, `Production release (manual)` tetikleme ve production deploy onayı yoktur.
- **Herkese açık repo:** `.agent/` dosyalarına, commit mesajlarına ve PR açıklamalarına gerçek kişi/öğrenci verisi, anahtar, dahili operasyon ayrıntısı veya istismar edilebilir güvenlik ayrıntısı yazma.
- Rutin işte hafif ve odaklı kal; derin analiz yalnız mimari, güvenlik veya karmaşık hata ayıklamada.
- Bulut (Routine) koşuları temiz klondan başlar: `AGENTS.md`'deki doğrulama listesini kullan, `deploy:dry-run`/`wrangler` (uzak) çalıştırma, durumu `.agent/`'a yaz, dalı push et, Draft PR ile çık.
- Alt ajan (Agent aracı) kullanma; kullanıcı açıkça istemedikçe.
