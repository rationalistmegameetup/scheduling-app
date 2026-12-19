// A whole room ("BALLROOM ENTIRE", "SOHO ROOM ENTIRE") and the tables in it
// ("Ballroom Table A", "SoHo Table B") can't be booked at the same time.

function roomOf(name: string): { room: string; whole: boolean } | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  const whole = n.match(/^(.*?)(?: room)? entire$/);
  if (whole) return { room: whole[1], whole: true };
  const table = n.match(/^(.*?) table\b/);
  if (table) return { room: table[1], whole: false };
  return null;
}

/** Whether a session in location `a` rules out one at the same time in `b`. */
export function locationsClash(a: string, b: string): boolean {
  if (a === b) return true;
  const ra = roomOf(a);
  const rb = roomOf(b);
  return !!ra && !!rb && ra.room === rb.room && (ra.whole || rb.whole);
}

/**
 * Whether a session booked in `sessionLocations` takes up `location`: it's
 * booked there, or in the whole room `location` is a table in.
 */
export function sessionCovers(sessionLocations: string[], location: string): boolean {
  const here = roomOf(location);
  return sessionLocations.some((n) => {
    if (n === location) return true;
    const r = roomOf(n);
    return !!r && !!here && r.whole && !here.whole && r.room === here.room;
  });
}
