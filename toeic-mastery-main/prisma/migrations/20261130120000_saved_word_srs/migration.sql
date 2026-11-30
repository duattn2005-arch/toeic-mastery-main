-- Ôn tập ngắt quãng cho "Từ đã lưu" + nút chuyển chế độ ôn (từ trên web / từ đã lưu).
-- Chỉ thêm cột có mặc định / cho phép NULL, không đổi dữ liệu cũ:
-- mọi từ đã lưu hiện có đến hạn ôn ngay hôm nay, mọi tài khoản giữ chế độ "WEB".
ALTER TABLE "profiles" ADD COLUMN "vocab_review_mode" TEXT NOT NULL DEFAULT 'WEB';
ALTER TABLE "profiles" ADD COLUMN "web_review_paused_at" TIMESTAMP(3);

ALTER TABLE "saved_words" ADD COLUMN "repetitions" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "saved_words" ADD COLUMN "interval_days" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "saved_words" ADD COLUMN "ease_factor" DOUBLE PRECISION NOT NULL DEFAULT 2.5;
ALTER TABLE "saved_words" ADD COLUMN "next_review_date" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "saved_words" ADD COLUMN "last_reviewed_at" TIMESTAMP(3);
ALTER TABLE "saved_words" ADD COLUMN "is_learned" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "saved_words_user_id_next_review_date_idx" ON "saved_words"("user_id", "next_review_date");
