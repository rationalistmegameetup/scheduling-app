import { getTable } from "./db";

export type RSVP = {
  Session: string[];
  Guest: string[];
};

async function allRSVPs(): Promise<RSVP[]> {
  return (await getTable("RSVPs")).map((r) => ({
    Session: r.fields.Session || [],
    Guest: r.fields.Guest || [],
  }));
}

export async function getRSVPsByUser(guestId?: string) {
  if (!guestId) return [];
  return (await allRSVPs()).filter((r) => r.Guest.includes(guestId));
}

export async function getRSVPsBySession(sessionId: string) {
  return (await allRSVPs()).filter((r) => r.Session.includes(sessionId));
}
