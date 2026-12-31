-- 問題・選択肢の画像と映像の保管先。
-- 読み取りは公開バケットの公開URL。ファイル名は推測できない乱数で、公開する段階になるまで端末へパスを送らない。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quiz-media', 'quiz-media', true, 52428800,
        array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 自分のフォルダ（<ユーザーID>/）にだけ保存・削除できる。一覧の取得は許可しない
create policy "quiz_media_insert_own" on storage.objects for insert to authenticated
  with check (bucket_id = 'quiz-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "quiz_media_delete_own" on storage.objects for delete to authenticated
  using (bucket_id = 'quiz-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
