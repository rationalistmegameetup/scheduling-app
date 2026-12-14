export const ORGANIZER_EMAIL = "east.coast.rationalist.megameetup@gmail.com";

export const UNAVAILABLE_MESSAGE =
  `The schedule can't reach its database right now. Please try again in a few minutes, ` +
  `or email ${ORGANIZER_EMAIL} if it keeps happening.`;

export function unavailableResponse() {
  return Response.json({ error: UNAVAILABLE_MESSAGE }, { status: 503 });
}
