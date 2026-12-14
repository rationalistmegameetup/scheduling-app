import { AirtableRecord, fetchTable, getTable } from "./db";
import { CONSTS } from "@/utils/constants";

export type Session = {
  ID: string;
  Title: string;
  Description: string;
  "Start time": string;
  "End time": string;
  Hosts?: string[];
  "Host name"?: string[];
  "Host email"?: string;
  Location: string[];
  "Location name": string[];
  Capacity: number;
  "Num RSVPs": number;
};
const FIELDS = [
  "Title",
  "Description",
  "Start time",
  "End time",
  "Hosts",
  "Host name",
  "Host email",
  "Location",
  "Location name",
  "Capacity",
  "Num RSVPs",
];

const toSession = (r: AirtableRecord) =>
  ({
    ...Object.fromEntries(FIELDS.filter((k) => k in r.fields).map((k) => [k, r.fields[k]])),
    ID: r.id,
  }) as Session;

const isScheduled = (r: AirtableRecord) =>
  !!(r.fields["Start time"] && r.fields["End time"] && (r.fields.Location || []).length);

/** Scheduled sessions. `fresh` skips the cache (for checking clashes before a write). */
export async function getSessions(options: { fresh?: boolean } = {}) {
  const records = options.fresh ? await fetchTable("Sessions") : await getTable("Sessions");
  return records.filter(isScheduled).map(toSession);
}

export async function getSessionsByEvent(eventName: string) {
  const records = await getTable("Sessions");
  return records
    .filter(isScheduled)
    .filter(
      (r) =>
        !CONSTS.MULTIPLE_EVENTS ||
        ([] as string[]).concat(r.fields["Event name"] || []).includes(eventName)
    )
    .map(toSession);
}
