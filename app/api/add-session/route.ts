import { Day } from "@/db/days";
import { Location } from "@/db/locations";
import { Guest } from "@/db/guests";
import { Session, getSessions } from "@/db/sessions";
import { DateTime } from "luxon";
import { CONSTS } from "@/utils/constants";
import { AirtableUnavailableError, createRecords, invalidate } from "@/db/db";
import { unavailableResponse } from "@/utils/errors";
import { locationsClash } from "@/utils/locations";

type SessionParams = {
  title: string;
  description: string;
  hosts: Guest[];
  location: Location;
  day: Day;
  startTimeString: string;
  duration: number;
};
type SessionInsert = {
  Title: string;
  Description: string;
  "Start time": string;
  "End time": string;
  Hosts: string[];
  Location: string[];
  Event?: string[];
  "Attendee scheduled": boolean;
};

export const dynamic = "force-dynamic"; // defaults to auto

export async function POST(req: Request) {
  const {
    title,
    description,
    hosts,
    location,
    day,
    startTimeString,
    duration,
  } = (await req.json()) as SessionParams;
  const dayStartDT = DateTime.fromJSDate(new Date(day.Start));
  const dayISOFormatted = dayStartDT.toFormat("yyyy-MM-dd");
  const [rawHour, rawMinute, ampm] = startTimeString.split(/[: ]/);
  const hourNum = parseInt(rawHour);
  const hour24Num = ampm === "PM" && hourNum !== 12 ? hourNum + 12 : hourNum;
  const hourStr = hour24Num < 10 ? `0${hour24Num}` : hour24Num.toString();
  const minuteNum = parseInt(rawMinute);
  const minuteStr = minuteNum < 10 ? `0${minuteNum}` : rawMinute;
  const startTimeStamp = new Date(
    `${dayISOFormatted}T${hourStr}:${minuteStr}:00${CONSTS.TIME_OFFSET}`
  );
  const session: SessionInsert = {
    Title: title,
    Description: description,
    Hosts: hosts.map((host) => host.ID),
    Location: [location.ID],
    "Start time": startTimeStamp.toISOString(),
    "End time": new Date(
      startTimeStamp.getTime() + duration * 60 * 1000
    ).toISOString(),
    "Attendee scheduled": true,
  };
  if (CONSTS.MULTIPLE_EVENTS && day["Event"]) {
    session.Event = [day["Event"][0]];
  }
  console.log("Creating session:", session);

  try {
    const existingSessions = await getSessions({ fresh: true });
    const sessionValid = validateSession(session, location.Name, existingSessions);

    if (!sessionValid) {
      console.error("Session validation failed for:", session);
      console.error("Existing sessions at location:", existingSessions.filter((s) => occupies(s, session, location.Name)));
      return new Response(
        JSON.stringify({
          error: "Session validation failed",
          details: {
            hasTitle: !!session["Title"],
            hasLocation: !!session["Location"][0],
            hasHosts: !!session["Hosts"][0],
            startBeforeEnd: new Date(session["Start time"]) < new Date(session["End time"]),
            startAfterNow: new Date(session["Start time"]) > new Date()
          }
        }),
        { status: 400 }
      );
    }

    const records = await createRecords("Sessions", [{ fields: session }]);
    await invalidate("Sessions");

    console.log("Session created successfully:", records.map((r) => r.id));
    return Response.json({ success: true });
  } catch (err) {
    console.error("Error creating session:", err);
    if (err instanceof AirtableUnavailableError) return unavailableResponse();
    return new Response(
      JSON.stringify({
        error: "Failed to create session",
        message: err instanceof Error ? err.message : String(err)
      }),
      { status: 500 }
    );
  }
}

// Whether an existing session takes up the new session's location: the same
// place, or a whole room and a table in it.
const occupies = (s: Session, session: SessionInsert, locationName: string) =>
  s["Location"].includes(session["Location"][0]) ||
  (s["Location name"] || []).some((n) => locationsClash(n, locationName));

const validateSession = (
  session: SessionInsert,
  locationName: string,
  existingSessions: Session[]
) => {
  const sessionStart = new Date(session["Start time"]);
  const sessionEnd = new Date(session["End time"]);
  const sessionStartsBeforeEnds = sessionStart < sessionEnd;
  const sessionStartsAfterNow = sessionStart > new Date();
  // A session can occupy several locations (e.g. a whole-room closure), so
  // check all of them, not just the first.
  const sessionsHere = existingSessions.filter((s) => occupies(s, session, locationName));
  const concurrentSessions = sessionsHere.filter((s) => {
    const sStart = new Date(s["Start time"]);
    const sEnd = new Date(s["End time"]);
    return sStart < sessionEnd && sEnd > sessionStart; // any overlap
  });
  const sessionValid =
    sessionStartsBeforeEnds &&
    sessionStartsAfterNow &&
    concurrentSessions.length === 0 &&
    session["Title"] &&
    session["Location"][0] &&
    session["Hosts"][0];
  return sessionValid;
};
