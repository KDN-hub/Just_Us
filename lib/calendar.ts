import { supabase } from "@/lib/supabase";

export function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export type UpcomingPlan = { id: string; date_str: string; title: string; start_time: string | null };

export async function getUpcomingPlan(now = new Date()): Promise<UpcomingPlan | null> {
  const day = dateKey(now);
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const { data, error } = await supabase.from("calendar_events").select("id, date_str, title, start_time")
    .or(`date_str.gt.${day},and(date_str.eq.${day},or(start_time.is.null,start_time.eq."",start_time.gte.${time}))`)
    .order("date_str").order("start_time", { nullsFirst: true }).order("id").limit(1).maybeSingle();
  if (error?.code === "42703") {
    // Projects without the calendar-time migration can still show upcoming dates.
    const legacy = await supabase.from("calendar_events").select("id, date_str, title")
      .gte("date_str", day).order("date_str").order("id").limit(1).maybeSingle();
    if (legacy.error) throw legacy.error;
    return legacy.data ? { ...legacy.data, start_time: null } : null;
  }
  if (error) throw error;
  return data;
}
