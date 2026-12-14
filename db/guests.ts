import { CONSTS } from "@/utils/constants";
import { getTable } from "./db";

export type Guest = {
  Name: string;
  Email: string;
  ID: string;
};

async function allGuests(): Promise<(Guest & { Events?: string[] })[]> {
  return (await getTable("Guests")).map((r) => ({
    Name: r.fields.Name,
    Email: r.fields.Email,
    Events: r.fields.Events,
    ID: r.id,
  }));
}

const strip = ({ Name, Email, ID }: Guest) => ({ Name, Email, ID });

export async function getGuests(): Promise<Guest[]> {
  return (await allGuests()).map(strip);
}

export async function getGuestsByEvent(eventName: string): Promise<Guest[]> {
  const guests = await allGuests();
  return (
    CONSTS.MULTIPLE_EVENTS
      ? guests.filter((g) => String(g.Events || "").includes(eventName))
      : guests
  ).map(strip);
}
