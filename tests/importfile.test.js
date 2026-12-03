// Выбор файла резервной копии и файла правил в новом окне (аудит 1.4.0, № 22): файл больше 5 МБ
// не читается, сообщение понятное.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES, readJsonFile } from '../extension/lib/format.js';
import { t } from '../extension/lib/i18n.js';

// Как File из <input type="file">: размер и text(); считаем, сколько раз файл читали.
const file = (size, text = '{}') => {
  const f = { size, reads: 0, text: async () => { f.reads++; return text; } };
  return f;
};

test('файл больше 5 МБ — ошибка без чтения; JSON — данные; не JSON — «Файл не читается»', async () => {
  assert.equal(MAX_FILE_BYTES, 5 * 1024 * 1024);
  const big = file(MAX_FILE_BYTES + 1);
  assert.deepEqual(await readJsonFile(big), { error: t('file.tooBig') });
  assert.equal(big.reads, 0, 'большой файл не читается');
  assert.match(t('file.tooBig'), /5 МБ/);

  const ok = file(MAX_FILE_BYTES, '{"type":"backup","servers":[]}');
  assert.deepEqual(await readJsonFile(ok), { data: { type: 'backup', servers: [] } });
  assert.deepEqual(await readJsonFile(file(10, 'не json')), { error: t('file.notJson') });
});

test('новое окно читает файлы копии и правил через readJsonFile', () => {
  for (const name of ['settings.js', 'rules.js']) {
    const src = readFileSync(new URL(`../extension/popup/${name}`, import.meta.url), 'utf8');
    assert.match(src, /readJsonFile\(file\)/, name);
    assert.doesNotMatch(src, /file\.text\(\)/, `${name}: файл не читается в обход проверки размера`);
  }
});
