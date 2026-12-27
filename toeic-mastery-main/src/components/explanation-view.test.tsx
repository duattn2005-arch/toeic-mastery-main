/** Định dạng giải thích có mục (đề ETS 2027): tách đúng từng phần và render không lỗi; văn bản thường giữ nguyên. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ExplanationView, parseExplanation } from "@/components/exam/explanation-view";

const SAMPLE = "Đáp án đúng: C\n\n## Câu hỏi\nThe new smartphone by Brower Tech offers several interesting features that set it apart.\n> Chiếc điện thoại thông minh mới của Brower Tech có một số tính năng thú vị khiến nó khác biệt.\n\n## Lựa chọn\n(A) interest\n> (n, v) sự quan tâm; làm cho quan tâm\n(B) interested\n> (adj) cảm thấy quan tâm\n(C) interesting\n> (adj) thú vị\n(D) interestingly\n> (adv) một cách thú vị, điều thú vị là\n\n## Giải thích\n### 1. Xác định dạng câu hỏi\nBốn đáp án cùng gốc “interest” nhưng khác hậu tố, có cả -ed và -ing, nên đây là câu tính từ đuôi -ed / -ing, cần xét vị trí rồi xét ai cảm nhận.\n### 2. Phân tích câu để biết chỗ trống cần gì\nXét vị trí: chỗ trống đứng sau “several” (một vài) và ngay trước danh từ “features” (tính năng), bổ nghĩa cho features, nên cần tính từ; loại “interest” (A) vì là danh từ hoặc động từ, không ghép với features để tạo nghĩa, và “interestingly” (D) vì là trạng từ, không bổ nghĩa cho danh từ. Xét nghĩa: tính năng là thứ gây ra sự thú vị cho người dùng chứ không tự cảm nhận, nên dùng đuôi -ing; loại “interested” (B) vì đuôi -ed chỉ người cảm thấy quan tâm, như customers interested in the phone.\n### 3. Chọn đáp án\nChọn tính từ “interesting” (thú vị).\n**Mẹo:** vật gây ra cảm xúc dùng -ing (interesting features); người cảm nhận dùng -ed (interested customers).\n\n## Từ vựng\n- feature | n · B1 | US /ˈfiːtʃər/ UK /ˈfiːtʃə/ | tính năng\n  Ví dụ: The new smartphone by Brower Tech offers several interesting features that set it apart. | Chiếc điện thoại thông minh mới của Brower Tech có một số tính năng thú vị khiến nó khác biệt.\n  Cụm từ: new feature = tính năng mới; key features = các tính năng chính\n  Đồng nghĩa: function = chức năng\n  Họ từ: feature = (v) có đặc điểm\n  Mẹo TOEIC: feature là động từ thì nghĩa là có, nổi bật với: The hotel features a pool.\n- set apart | phr.v · B2 | US /ˌset əˈpɑːrt/ UK /ˌset əˈpɑːt/ | làm cho khác biệt\n  Ví dụ: The n";

test("parses sectioned explanation", () => {
  const doc = parseExplanation(SAMPLE);
  assert.ok(doc);
  assert.equal(doc.correct, "C");
  assert.deepEqual(doc.sections.map((s) => s.kind), ["question", "options", "explain", "vocab"]);
  const opts = doc.sections[1];
  assert.ok(opts.kind === "options" && opts.items.length === 4 && opts.items[2].en === "interesting" && opts.items[2].vi === "(adj) thú vị");
  const vocab = doc.sections[3];
  assert.ok(vocab.kind === "vocab" && vocab.rows[0].word === "feature" && vocab.rows[0].fields["Đồng nghĩa"] === "function = chức năng");
});

test("renders rich layout, and plain text unchanged", () => {
  const html = renderToStaticMarkup(<ExplanationView text={SAMPLE} />);
  assert.match(html, /bg-success\/10/);
  assert.match(html, /Từ vựng nên học/);
  assert.match(html, /Mẹo TOEIC:/);
  assert.equal(parseExplanation("Đáp án đúng: A\n\nGiải thích thường."), null);
  assert.match(renderToStaticMarkup(<ExplanationView text={"Đáp án đúng: A\nx"} />), /whitespace-pre-line/);
});
