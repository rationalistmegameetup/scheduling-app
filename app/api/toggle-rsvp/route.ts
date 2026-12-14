import { AirtableUnavailableError, createRecords, deleteRecords, fetchTable, invalidate } from "@/db/db";
import { unavailableResponse } from "@/utils/errors";

type RSVPParams = {
  sessionId: string;
  guestId: string;
  remove?: boolean;
};

export const dynamic = "force-dynamic"; // defaults to auto

const isRecordId = (s: unknown) => typeof s === "string" && /^rec[A-Za-z0-9]{14}$/.test(s);

export async function POST(req: Request) {
  const { sessionId, guestId, remove } = (await req.json()) as RSVPParams;
  if (!isRecordId(sessionId) || !isRecordId(guestId)) {
    return Response.json({ error: "Bad session or guest" }, { status: 400 });
  }
  try {
    if (!remove) {
      await createRecords("RSVPs", [{ fields: { Session: [sessionId], Guest: [guestId] } }]);
    } else {
      const matches = await fetchTable(
        "RSVPs",
        `AND({Session ID} = "${sessionId}", {Guest ID} = "${guestId}")`
      );
      await deleteRecords("RSVPs", matches.map((r) => r.id));
    }
    // Sessions show an RSVP count, so they change too.
    await invalidate("RSVPs", "Sessions");
    return Response.json({ success: true });
  } catch (err) {
    console.error("RSVP failed:", err);
    if (err instanceof AirtableUnavailableError) return unavailableResponse();
    throw err;
  }
}
