"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import Link from "next/link";
import { motion, useDragControls } from "framer-motion";
import { ChevronLeft, ChevronRight, Clock, Loader2, Pencil, Plus, X } from "lucide-react";
import clsx from "clsx";
import { supabase } from "@/lib/supabase";
import { dateKey } from "@/lib/calendar";
import { getCalendarMemories } from "@/lib/memories";
import type { MemoryOccurrence } from "@/lib/memoryAnniversaries";

type CalendarEvent = {
  id: string;
  date_str: string;
  title: string;
  description: string | null;
  start_time: string | null;
};

type PlanDraft = Pick<CalendarEvent, "date_str" | "title" | "description" | "start_time"> & { id?: string };
type EventsByDate = Record<string, CalendarEvent[]>;

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const eventColors = ["#1EA1F2", "#FFB100", "#A855F7", "#FF3E6C"];
const dateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" });
const dateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";
const iconButton = clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white/75 hover:bg-white/10 hover:text-white", focusRing);
const fieldClass = "w-full rounded-2xl border border-white/10 bg-[#18181A] p-4 text-base text-white outline-none placeholder:text-white/30 focus:border-gold";

let eventsCache: { userId: string | null; data: EventsByDate } | null = null;

function sortPlans(plans: CalendarEvent[]) {
  return plans.sort((a, b) => (a.start_time || "").localeCompare(b.start_time || "") || a.title.localeCompare(b.title));
}

function CalendarDialog({ title, onClose, children, picker = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  picker?: boolean;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const drag = useDragControls();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="calendar-dialog-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className={clsx(
        "fixed inset-x-0 bottom-0 top-auto z-[100] m-0 w-full max-w-none overflow-visible border-0 bg-transparent p-0 text-cream backdrop:bg-black/60 backdrop:backdrop-blur-sm md:inset-0 md:m-auto md:h-fit md:max-w-lg",
        picker ? "h-[65dvh]" : "h-[85dvh]",
      )}
    >
      <motion.div
        drag="y"
        dragListener={false}
        dragControls={drag}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={0.25}
        onDragEnd={(_, info) => { if (info.offset.y > 100 || info.velocity.y > 500) onClose(); }}
        className="card-glow flex h-full max-h-[90dvh] flex-col overflow-hidden rounded-t-[36px] border border-white/10 bg-card shadow-2xl md:h-auto md:rounded-[28px]"
      >
        <div onPointerDown={(event) => drag.start(event)} className="flex h-8 shrink-0 touch-none items-center justify-center md:hidden" aria-hidden="true">
          <div className="h-1.5 w-12 rounded-full bg-white/20" />
        </div>
        <div className="flex shrink-0 items-center gap-4 px-6 pb-2 pt-2 md:justify-between md:pt-5">
          <button type="button" aria-label={"Close " + title.toLowerCase()} onClick={onClose} className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-wine text-cream md:order-last md:bg-white/10 md:hover:bg-white/20", focusRing)}>
            <ChevronLeft className="h-6 w-6 md:hidden" aria-hidden="true" />
            <X className="hidden h-5 w-5 md:block" aria-hidden="true" />
          </button>
          <h2 id="calendar-dialog-title" className="text-2xl font-bold">{title}</h2>
        </div>
        {children}
      </motion.div>
    </dialog>
  );
}

export default function CalendarPage() {
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [events, setEvents] = useState<EventsByDate>({});
  const [memoriesByDate, setMemoriesByDate] = useState<Record<string, MemoryOccurrence[]>>({});
  const [memoryError, setMemoryError] = useState(false);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [pickerYear, setPickerYear] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const fetchVersion = useRef(0);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const focusSelectedDay = useRef(false);

  const year = selectedDate.getFullYear();
  const month = selectedDate.getMonth();
  const selectedKey = dateKey(selectedDate);
  const todayKey = dateKey(new Date());
  const selectedPlans = events[selectedKey] ?? [];
  const selectedMemories = memoriesByDate[selectedKey] ?? [];
  const firstDay = (new Date(year, month, 1).getDay() + 6) % 7;

  useEffect(() => {
    let active = true;
    setMemoryError(false);
    const first = dateKey(new Date(year, month, 1));
    const last = dateKey(new Date(year, month + 1, 0));
    void getCalendarMemories(first, last).then((memories) => {
      if (!active) return;
      const byDate: Record<string, MemoryOccurrence[]> = {};
      for (const memory of memories) (byDate[memory.occurs_on] ??= []).push(memory);
      setMemoriesByDate(byDate);
    }).catch(() => {
      if (active) setMemoryError(true);
    });
    return () => { active = false; };
  }, [year, month]);

  useEffect(() => {
    const userId = localStorage.getItem("user_id");
    let cancelled = false;
    if (eventsCache?.userId === userId) setEvents(eventsCache.data);

    async function fetchEvents() {
      const version = ++fetchVersion.current;
      const { data, error: fetchError } = await supabase.from("calendar_events").select("*");
      if (cancelled || version !== fetchVersion.current || localStorage.getItem("user_id") !== userId) return;
      if (fetchError || !data) {
        setError("Could not load plans. Try opening Calendar again.");
        return;
      }

      const byDate: EventsByDate = {};
      for (const plan of data as CalendarEvent[]) (byDate[plan.date_str] ??= []).push(plan);
      for (const plans of Object.values(byDate)) sortPlans(plans);
      eventsCache = { userId, data: byDate };
      setEvents(byDate);
      setError("");
    }

    void fetchEvents();
    const channel = supabase.channel("calendar_changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "calendar_events" }, fetchEvents)
      .subscribe();

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (focusSelectedDay.current) {
      focusSelectedDay.current = false;
      selectedButton.current?.focus();
    }
  }, [selectedDate]);

  function showMonth(nextYear: number, nextMonth: number) {
    const lastDay = new Date(nextYear, nextMonth + 1, 0).getDate();
    setSelectedDate(new Date(nextYear, nextMonth, Math.min(selectedDate.getDate(), lastDay)));
  }

  function handleDayKey(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (offset !== undefined) {
      event.preventDefault();
      focusSelectedDay.current = true;
      setSelectedDate(new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset));
    }
  }

  function openPlan(plan?: CalendarEvent) {
    setSaveError("");
    setDraft(plan ?? { date_str: selectedKey, title: "", description: "", start_time: "" });
  }

  function updateDay(key: string, update: (plans: CalendarEvent[]) => CalendarEvent[], userId: string | null) {
    if (localStorage.getItem("user_id") !== userId) return;
    fetchVersion.current++;
    setEvents((previous) => {
      const next = { ...previous, [key]: update(previous[key] ?? []) };
      eventsCache = { userId, data: next };
      return next;
    });
  }

  async function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft?.title.trim() || saving) return;

    const userId = localStorage.getItem("user_id");
    const { id, date_str, title, description, start_time } = draft;
    const plan = { date_str, title: title.trim(), description, start_time };
    setSaveError("");
    setSaving(true);
    const query = supabase.from("calendar_events");
    const { data, error: saveFailure } = await (id ? query.update(plan).eq("id", id) : query.insert(plan)).select().single();
    setSaving(false);

    if (saveFailure || !data) {
      setSaveError("Could not save this plan. Please try again.");
      return;
    }

    const saved = data as CalendarEvent;
    updateDay(saved.date_str, (plans) => sortPlans([...plans.filter((item) => item.id !== saved.id), saved]), userId);
    setDraft(null);
  }

  async function deletePlan(plan: CalendarEvent) {
    if (deletingId) return;
    const userId = localStorage.getItem("user_id");
    setDeletingId(plan.id);
    setError("");
    const { data, error: deleteFailure } = await supabase.from("calendar_events").delete().eq("id", plan.id).select("id").maybeSingle();
    setDeletingId(null);

    if (deleteFailure || !data) {
      setError("Could not delete this plan. Please try again.");
      return;
    }

    updateDay(plan.date_str, (plans) => plans.filter((item) => item.id !== plan.id), userId);
    selectedButton.current?.focus();
  }

  return (
    <div className="relative mx-auto flex min-h-full w-full max-w-[76rem] flex-col px-4 pb-28 pt-[max(env(safe-area-inset-top,0px),4.5rem)] md:px-6 md:pb-10 md:pt-7 lg:px-8">
      <h1 className="mb-4 hidden font-notch text-3xl font-bold text-cream md:block">Calendar</h1>
      <div className="flex flex-1 flex-col gap-8 xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(16rem,19rem)] xl:items-start">
        <section aria-label="Month view" className="min-w-0 shrink-0">
          <div className="mb-6 flex items-center justify-between gap-2 px-2 md:mb-4 md:px-0">
            <button type="button" onClick={() => setPickerYear(year)} aria-haspopup="dialog" className={clsx("flex items-center gap-2 rounded-lg text-[28px] font-bold text-white hover:text-cream active:opacity-70 md:text-2xl", focusRing)}>
              {months[month]} {year} <Clock className="ml-1 mt-1 h-7 w-7 text-white/40 md:h-5 md:w-5" aria-hidden="true" />
            </button>
            <div className="flex gap-1">
              <button type="button" onClick={() => showMonth(year, month - 1)} aria-label="Previous month" className={iconButton}><ChevronLeft className="h-8 w-8 md:h-6 md:w-6" aria-hidden="true" /></button>
              <button type="button" onClick={() => showMonth(year, month + 1)} aria-label="Next month" className={iconButton}><ChevronRight className="h-8 w-8 md:h-6 md:w-6" aria-hidden="true" /></button>
            </div>
          </div>

          <div className="mb-3 grid grid-cols-7 text-center text-[14px] font-bold uppercase tracking-widest text-white/50 md:tracking-normal" aria-hidden="true">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => <span key={day}>{day}</span>)}
          </div>
          <div className="card-glow grid grid-cols-7 gap-px overflow-hidden rounded-[24px] border border-white/10 bg-[#18181A] shadow-2xl">
            {Array.from({ length: 42 }, (_, index) => {
              const date = new Date(year, month, index - firstDay + 1);
              const key = dateKey(date);
              const day = date.getDate();
              const plans = events[key] ?? [];
              const memories = memoriesByDate[key] ?? [];
              const isSelected = key === selectedKey;
              const isToday = key === todayKey;
              const base = "relative flex w-full min-w-0 flex-col items-center justify-start bg-white/[0.025] text-[17px] font-medium aspect-[0.75] md:aspect-auto md:min-h-[4.75rem] md:items-start";
              if (date.getMonth() !== month) return <div key={key} className={clsx(base, "pt-3 text-white/20 md:px-3")} aria-hidden="true">{day}</div>;

              return (
                <button
                  type="button"
                  key={key}
                  ref={isSelected ? selectedButton : undefined}
                  aria-label={dateLabel.format(date) + (plans.length ? ", " + plans.length + (plans.length === 1 ? " plan" : " plans") : "") + (memories.length ? `, ${memories.length} ${memories.length === 1 ? "memory" : "memories"}` : "")}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  onKeyDown={(event) => handleDayKey(event, date)}
                  onClick={() => { if (isSelected) openPlan(); else setSelectedDate(date); }}
                  className={clsx(base, "pt-2 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold md:px-2 md:py-1.5 lg:px-3",
                    isSelected ? "z-10 bg-white/10 ring-1 ring-inset ring-white md:bg-wine/25 md:ring-gold/70" : "hover:bg-white/5 active:bg-white/5")}
                >
                  <span className={clsx("flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full md:h-7 md:w-7 md:text-sm",
                    isToday ? "bg-wine font-bold text-white shadow-md" : isSelected ? "bg-white/20 text-white" : "text-white/90")}>{day}</span>
                  <span aria-hidden="true" className="absolute bottom-3 flex w-full flex-wrap justify-center gap-1 px-1 md:hidden">
                    {memories.length > 0 && <span className="h-[5px] w-[5px] rounded-sm bg-gold" />}
                    {plans.slice(0, 3).map((plan, i) => <span key={plan.id} style={{ backgroundColor: eventColors[i] }} className="h-[5px] w-[5px] rounded-full" />)}
                    {plans.length > 3 && <span className="h-[5px] w-[5px] rounded-full bg-white/50" />}
                  </span>
                  <span aria-hidden="true" className="mt-1 hidden w-full flex-col gap-0.5 text-left text-[11px] leading-4 text-white/80 md:flex">
                    {memories.length > 0 && <span className="truncate border-l-2 border-gold pl-1 text-gold">{memories.length === 1 ? memories[0].title : `${memories.length} memories`}</span>}
                    {plans.slice(0, 2).map((plan, i) => (
                      <span key={plan.id} className="truncate border-l-2 pl-1" style={{ borderColor: eventColors[i] }}>{plan.title}</span>
                    ))}
                    {plans.length > 2 && <span className="truncate pl-1 text-white/55">+{plans.length - 2} more</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section aria-label="Selected day" className="md:card-glow flex min-w-0 flex-1 flex-col px-2 md:rounded-[24px] md:border md:border-white/10 md:bg-[#18181A]/85 md:p-5 xl:mt-[4.5rem]">
          <h2 aria-live="polite" className="mb-4 text-lg font-medium text-white md:font-semibold">{dateFormat.format(selectedDate)}</h2>
          {error && <p className="mb-4 text-sm text-red-300" role="alert">{error}</p>}
          {memoryError && <p className="mb-4 text-sm text-red-300" role="alert">Couldn’t load this month’s memories.</p>}
          {selectedMemories.length > 0 && (
            <ul className="mb-4 flex flex-col gap-3" aria-label="Memories for this day">
              {selectedMemories.map((memory) => (
                <li key={memory.id}>
                  <Link href={`/memories/${memory.id}`} className={clsx("card-glow flex items-center gap-3 rounded-[20px] border border-white/10 border-l-[6px] border-l-gold bg-[#18181A]/90 p-3 shadow-lg hover:bg-white/10", focusRing)}>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-gold">{memory.is_anniversary ? "Anniversary" : "Memory"}</p>
                      <p className="break-words font-semibold text-white">{memory.title}</p>
                    </div>
                    <ChevronRight className="h-5 w-5 shrink-0" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {selectedPlans.length === 0 ? (
            <div className="flex flex-1 flex-col items-center pt-6 md:items-start md:pt-1">
              <p className="text-base font-semibold text-white/80">No plans for this day</p>
              <p className="mt-1 text-center text-[13px] text-white/50 md:hidden">Tap the date again to add a plan</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {selectedPlans.map((plan, i) => (
                <li key={plan.id} className="card-glow flex min-w-0 items-start gap-3 rounded-[20px] border border-white/5 border-l-[6px] bg-[#18181A]/90 p-3 shadow-lg md:flex-wrap md:bg-white/5" style={{ borderLeftColor: eventColors[i % eventColors.length] }}>
                  <div className="w-12 shrink-0 pt-1 text-[13px] font-bold tabular-nums text-white">{plan.start_time || "--:--"}</div>
                  <div className="min-w-0 flex-1 break-words pt-0.5">
                    <h3 className="font-semibold leading-tight text-white">{plan.title}</h3>
                    {plan.description && <p className="mt-1.5 whitespace-pre-wrap text-[13px] text-white/65">{plan.description}</p>}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button type="button" aria-label={"Edit " + plan.title} title="Edit plan" onClick={() => openPlan(plan)} className={clsx(iconButton, "h-8 w-8 bg-white/5")}><Pencil className="h-4 w-4" aria-hidden="true" /></button>
                    <button type="button" aria-label={"Delete " + plan.title} title="Delete plan" onClick={() => void deletePlan(plan)} disabled={deletingId !== null} className={clsx(iconButton, "h-8 w-8 bg-wine/25 text-red-200 disabled:opacity-40")}><X className="h-4 w-4" aria-hidden="true" /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <button type="button" onClick={() => openPlan()} className={clsx("mb-12 mt-6 flex w-full items-center justify-center gap-2 rounded-2xl border border-white/5 bg-white/10 py-4 font-semibold text-white shadow-md hover:bg-white/20 active:scale-[0.98] md:mb-0 md:bg-wine md:py-3 md:hover:bg-wine-light", focusRing)}>
            <Plus className="h-5 w-5" aria-hidden="true" /> Add a plan
          </button>
        </section>
      </div>

      {draft && (
        <CalendarDialog title={draft.id ? "Edit plan" : "New plan"} onClose={() => { if (!saving) setDraft(null); }}>
          <form onSubmit={savePlan} className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-10 pt-4 md:pb-6">
            <p className="text-sm font-medium text-white/65">{dateFormat.format(new Date(draft.date_str + "T00:00:00"))}</p>
            <label className="flex flex-col gap-2 text-sm font-medium text-white/75">
              Plan title
              <input data-dialog-focus type="text" required placeholder="e.g. Dinner Date" className={fieldClass} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <label className="flex flex-col gap-2 text-sm font-medium text-white/75">
              Time
              <input type="time" className={clsx(fieldClass, "[color-scheme:dark]")} value={draft.start_time ?? ""} onChange={(event) => setDraft({ ...draft, start_time: event.target.value })} />
            </label>
            <label className="flex flex-col gap-2 text-sm font-medium text-white/75">
              Details / link
              <textarea rows={3} placeholder="Zoom link, location, or notes..." className={clsx(fieldClass, "resize-y")} value={draft.description ?? ""} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
            </label>
            {saveError && <p className="text-sm text-red-300" role="alert">{saveError}</p>}
            <button type="submit" disabled={!draft.title.trim() || saving} className={clsx("flex w-full shrink-0 items-center justify-center gap-2 rounded-[20px] bg-wine p-4 font-bold text-white shadow-md hover:bg-wine-light disabled:opacity-50", focusRing)}>
              {saving && <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />}
              {saving ? "Saving..." : "Save plan"}
            </button>
          </form>
        </CalendarDialog>
      )}

      {pickerYear !== null && (
        <CalendarDialog title="Choose month" onClose={() => setPickerYear(null)} picker>
          <div className="min-h-0 overflow-y-auto px-6 pb-10 pt-3 md:pb-6">
            <div className="mb-4 flex items-center justify-between">
              <button type="button" onClick={() => setPickerYear(pickerYear - 1)} aria-label="Previous year" className={iconButton}><ChevronLeft aria-hidden="true" /></button>
              <strong aria-live="polite" className="text-xl font-bold">{pickerYear}</strong>
              <button type="button" onClick={() => setPickerYear(pickerYear + 1)} aria-label="Next year" className={iconButton}><ChevronRight aria-hidden="true" /></button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {months.map((name, index) => {
                const current = index === month && pickerYear === year;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-label={name}
                    aria-current={current ? "date" : undefined}
                    data-dialog-focus={index === month ? "" : undefined}
                    onClick={() => { showMonth(pickerYear, index); setPickerYear(null); }}
                    className={clsx("rounded-2xl py-4 font-semibold", focusRing, current ? "bg-wine text-white" : "border border-white/5 bg-[#18181A] text-white/80 hover:bg-white/10")}
                  >{name.slice(0, 3)}</button>
                );
              })}
            </div>
          </div>
        </CalendarDialog>
      )}
    </div>
  );
}
