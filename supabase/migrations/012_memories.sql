CREATE TABLE public.memories (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.conversation(id),
  author_id uuid NOT NULL REFERENCES public.users(id),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 100),
  caption text NOT NULL DEFAULT '' CHECK (length(caption) <= 1000),
  happened_on date NOT NULL,
  media_kind text NOT NULL CHECK (media_kind IN ('photo', 'video')),
  media_path text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (media_path = conversation_id::text || '/' || author_id::text || '/' || id::text)
);

CREATE INDEX memories_timeline_idx ON public.memories
  (conversation_id, happened_on DESC, created_at DESC, id DESC);

ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.memories FROM anon, authenticated;
GRANT SELECT, DELETE ON public.memories TO authenticated;
GRANT INSERT (id, conversation_id, author_id, title, caption, happened_on, media_kind, media_path)
  ON public.memories TO authenticated;
GRANT UPDATE (title, caption, happened_on) ON public.memories TO authenticated;

CREATE POLICY memories_read ON public.memories FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));
CREATE POLICY memories_insert ON public.memories FOR INSERT TO authenticated
  WITH CHECK (public.is_conversation_member(conversation_id) AND author_id = public.current_app_user());
CREATE POLICY memories_update ON public.memories FOR UPDATE TO authenticated
  USING (public.is_conversation_member(conversation_id) AND author_id = public.current_app_user())
  WITH CHECK (public.is_conversation_member(conversation_id) AND author_id = public.current_app_user());
CREATE POLICY memories_delete ON public.memories FOR DELETE TO authenticated
  USING (public.is_conversation_member(conversation_id) AND author_id = public.current_app_user());

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('memories', 'memories', false, 52428800, ARRAY[
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
  'video/mp4', 'video/quicktime', 'video/webm'
]);

-- Partners can read published files. Authors can also read their own uploads
-- so Storage can check access when they retry an upload or remove a file.
CREATE POLICY memories_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'memories' AND (
    EXISTS (SELECT 1 FROM public.memories WHERE media_path = objects.name)
    OR (owner_id = auth.uid()::text AND (storage.foldername(name))[2] = public.current_app_user()::text
      AND EXISTS (SELECT 1 FROM public.conversation c WHERE c.id::text = (storage.foldername(objects.name))[1]
        AND public.is_conversation_member(c.id)))
  ));

CREATE POLICY memories_files_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'memories' AND array_length(storage.foldername(name), 1) = 2
    AND (storage.foldername(name))[2] = public.current_app_user()::text
    AND EXISTS (SELECT 1 FROM public.conversation c WHERE c.id::text = (storage.foldername(objects.name))[1]
      AND public.is_conversation_member(c.id)));

CREATE POLICY memories_files_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'memories' AND owner_id = auth.uid()::text
    AND (storage.foldername(name))[2] = public.current_app_user()::text
    AND NOT EXISTS (SELECT 1 FROM public.memories WHERE media_path = objects.name))
  WITH CHECK (bucket_id = 'memories' AND owner_id = auth.uid()::text
    AND array_length(storage.foldername(name), 1) = 2
    AND (storage.foldername(name))[2] = public.current_app_user()::text
    AND EXISTS (SELECT 1 FROM public.conversation c WHERE c.id::text = (storage.foldername(objects.name))[1]
      AND public.is_conversation_member(c.id)));

CREATE POLICY memories_files_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'memories' AND owner_id = auth.uid()::text
    AND (storage.foldername(name))[2] = public.current_app_user()::text
    AND NOT EXISTS (SELECT 1 FROM public.memories WHERE media_path = objects.name));
