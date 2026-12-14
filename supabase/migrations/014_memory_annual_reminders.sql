ALTER TABLE public.memories
  ADD COLUMN repeat_yearly boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT memories_yearly_requires_calendar CHECK (NOT repeat_yearly OR show_on_calendar);

GRANT INSERT (repeat_yearly), UPDATE (repeat_yearly) ON public.memories TO authenticated;

CREATE INDEX memories_yearly_idx ON public.memories (happened_on, id)
  WHERE show_on_calendar AND repeat_yearly;
