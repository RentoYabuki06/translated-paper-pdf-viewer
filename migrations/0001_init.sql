-- 端末の間で共有するデータ。worker/index.ts が読み書きする。

-- 訳文。key は、アプリが作る鍵(モデルの名前、生成の設定、依頼の文字列のハッシュ値。src/translate/cache.ts)。
-- seq は、サーバーが書き込みのたびに進める通し番号(行ごとに違う)。端末は、前回より後の番号の行だけを取りに来る。
CREATE TABLE translations (
  key TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  without_glossary INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL
);
CREATE INDEX translations_seq ON translations (seq);

-- 開いた PDF の履歴。deleted_at が入っている行は、消した PDF の記録(ほかの端末にも、消したことを伝える)。
CREATE TABLE history (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT,
  pages INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  -- PDF のファイルを分けた数。0 の場合は、ファイルがまだ届いていない。
  chunks INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);

-- PDF のファイル。D1 は 1 つの値が 2 MB までなので、分けて置く。
CREATE TABLE file_chunks (
  id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (id, idx)
);

-- 丸ごと置き換える小さなデータ(用語集)。value は JSON。
CREATE TABLE documents (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO counters (name, value) VALUES ('translations', 0);
