-- Nguồn của nghĩa tiếng Việt trong từ điển: "toeic-list" (bộ từ TOEIC của web),
-- "ai-toeic" (AI viết nghĩa theo ngữ cảnh TOEIC), "mt" (máy dịch, dự phòng).
-- NULL = nghĩa cũ (máy dịch) -> được làm lại theo TOEIC ở lần tra kế tiếp.
ALTER TABLE "dictionary_entries" ADD COLUMN "meaning_source" TEXT;
