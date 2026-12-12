import assert from "node:assert/strict";
import test from "node:test";
import { commentForPanel, comparisonForPanel } from "../scripts/owner-reviews.mjs";

test("review text and quote are independent of metadata and allow fences inside the quote", () => {
  const item = commentForPanel({
    number: 16,
    title: "Замечание к фрагменту vault/Тест.md",
    body: [
      "Автор: reviewer",
      "Страница: https://example.invalid/test",
      "Версия: `" + "a".repeat(64) + "`",
      "**Цитата**\n\n~~~~text\nпример ~~~\n~~~~",
      "**Соседний текст**\n\n~~~text\nсоседний абзац\n~~~",
      "**Замечание**\n\n~~~text\nПроверить формулировку.\n~~~",
    ].join("\n\n").replaceAll("\n", "\r\n"),
  });
  assert.equal(item.text, "Проверить формулировку.");
  assert.equal(item.quote, "пример ~~~");
  assert.equal(item.context, "соседний абзац");
  assert.equal(item.file, "vault/Тест.md");
  assert.equal(item.author, "reviewer");
});

test("comparison keeps line content, blank lines and end-of-file changes without Git headers", () => {
  const patch = [
    'diff --git "a/\\320.md" "b/\\320.md"',
    "index 123..456 100644",
    '--- "a/\\320.md"',
    '+++ "b/\\320.md"',
    "@@ -2,2 +2,4 @@",
    " Контекст",
    "-Старый текст",
    "\\ No newline at end of file",
    "+Новый текст",
    "+",
    "+Следующий абзац",
  ].join("\n");
  assert.deepEqual(comparisonForPanel(patch), [
    { type: "context", oldLine: 2, newLine: 2, before: ["Контекст"], after: [] },
    { type: "change", oldLine: 3, newLine: 3, before: ["Старый текст"],
      after: ["Новый текст", "", "Следующий абзац"], beforeNoNewline: true },
  ]);
});
