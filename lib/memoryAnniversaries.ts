export type CalendarMemory = { id: string; title: string; happened_on: string; repeat_yearly: boolean };

export type MemoryOccurrence = CalendarMemory & { occurs_on: string; is_anniversary: boolean };

export function memoryOccurrences(memories: CalendarMemory[], first: string, last: string): MemoryOccurrence[] {
  const occurrences: MemoryOccurrence[] = [];
  const firstYear = Number(first.slice(0, 4));
  const lastYear = Number(last.slice(0, 4));

  for (const memory of memories) {
    const original = memory.happened_on;
    if (original >= first && original <= last) {
      occurrences.push({ ...memory, occurs_on: original, is_anniversary: false });
    }
    if (!memory.repeat_yearly) continue;

    const monthAndDay = original.slice(4);
    for (let year = Math.max(firstYear, Number(original.slice(0, 4)) + 1); year <= lastYear; year += 1) {
      const occursOn = `${String(year).padStart(4, "0")}${monthAndDay}`;
      if (occursOn < first || occursOn > last) continue;

      // An anniversary of February 29 only appears in years with that date.
      const parsed = new Date(`${occursOn}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== occursOn) continue;
      occurrences.push({ ...memory, occurs_on: occursOn, is_anniversary: true });
    }
  }

  return occurrences.sort((a, b) => a.occurs_on.localeCompare(b.occurs_on) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
