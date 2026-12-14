import { getTable } from "./db";

export type Event = {
  Name: string;
  Description: string;
  Website: string;
  Guests?: string[];
  Start: string;
  End: string;
  "Location names"?: string[];
};

async function allEvents(): Promise<Event[]> {
  return (await getTable("Events")).map((r) => r.fields as Event);
}

export async function getEvents() {
  return (await allEvents()).filter((e) => e.Start && e.End);
}

export async function getEventByName(name: string) {
  return (await allEvents()).find((e) => e.Name === name) as Event;
}
