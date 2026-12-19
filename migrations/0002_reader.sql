-- 「読みやすい表示」の記事のデータ(src/reader/types.ts)を、履歴の PDF ごとに置けるようにする。
-- データは、PDF のファイルと同じ表(file_chunks)に、id を「reader:<履歴の id>」として、分けて置く。

-- 記事のデータを分けた数。0 の場合は、共有先に無い。
ALTER TABLE history ADD COLUMN reader_chunks INTEGER NOT NULL DEFAULT 0;
-- 記事のデータを作った時刻(ミリ秒)。端末は、これより新しいものを持っていれば、送り直す。
ALTER TABLE history ADD COLUMN reader_at INTEGER NOT NULL DEFAULT 0;
