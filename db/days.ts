import { CONSTS } from "@/utils/constants";
import { getTable } from "./db";
import { Session } from "./sessions";

export type Day = {
  Start: string;
  End: string;
  "Start bookings": string;
  "End bookings": string;
  "Event name"?: string;
  Event?: string[];
  ID: string;
  Sessions: Session[];
};

const pick = (f: Record<string, any>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k in f).map((k) => [k, f[k]]));

async function allDays(): Promise<Day[]> {
  const keys = ["Start", "End", "Start bookings", "End bookings"];
  if (CONSTS.MULTIPLE_EVENTS) keys.push("Event name", "Event");
  return (await getTable("Days"))
    .map((r) => ({ ...pick(r.fields, keys), Sessions: [], ID: r.id }) as unknown as Day)
    .sort((a, b) => new Date(a.Start).getTime() - new Date(b.Start).getTime());
}

export async function getDays() {
  return allDays();
}

export async function getDaysByEvent(eventName: string) {
  const days = await allDays();
  return CONSTS.MULTIPLE_EVENTS
    ? days.filter((d) => ([] as string[]).concat(d["Event name"] || []).includes(eventName))
    : days;
}
