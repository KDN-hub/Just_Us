ALTER TABLE public.memories
  ALTER COLUMN media_kind DROP NOT NULL,
  ALTER COLUMN media_path DROP NOT NULL,
  ADD COLUMN show_on_calendar boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT memories_media_pair CHECK ((media_kind IS NULL) = (media_path IS NULL));

GRANT INSERT (show_on_calendar), UPDATE (show_on_calendar) ON public.memories TO authenticated;

CREATE INDEX memories_calendar_date_idx ON public.memories (happened_on, id)
  WHERE show_on_calendar;
