"use client";
import { LocationCol } from "./location-col";
import clsx from "clsx";
import { useSearchParams } from "next/navigation";
import { getNumHalfHours, getPercentThroughDay } from "@/utils/utils";
import { useSafeLayoutEffect } from "@/utils/hooks";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Tooltip } from "./tooltip";
import { DateTime } from "luxon";
import { Day } from "@/db/days";
import { Guest } from "@/db/guests";
import { RSVP } from "@/db/rsvps";
import { Location } from "@/db/locations";
import { CONSTS } from "@/utils/constants";
import { locationsClash, sessionCovers } from "@/utils/locations";
import { Session } from "@/db/sessions";
import { RealSessionCard } from "./session-block";

export function DayGrid(props: {
  eventName: string;
  locations: Location[];
  day: Day;
  guests: Guest[];
  rsvps: RSVP[];
}) {
  const { eventName, day, locations, guests, rsvps } = props;
  const searchParams = useSearchParams();
  const locParams = searchParams?.getAll("loc");
  const locationsFromParams = locations.filter((loc) =>
    locParams?.includes(loc.Name)
  );
  const includedLocations =
    locationsFromParams.length === 0 ? locations : locationsFromParams;
  const numLocations = includedLocations.length;
  const start = new Date(day.Start);
  const end = new Date(day.End);
  const { spans, spannedIn } = spanningSessions(day.Sessions, includedLocations, start, end);
  const scrollableDivRef = useRef<HTMLDivElement>(null);
  const [scrolledToRightEnd, setScrolledToRightEnd] = useState(false);
  const [scrolledToLeftEnd, setScrolledToLeftEnd] = useState(true);
  // Days that are over start collapsed: over means past the end of the day's
  // time range or the midnight after it (in the event's time zone), whichever is later.
  const [expanded, setExpanded] = useState(() => {
    const midnightAfter = DateTime.fromISO(day.Start)
      .setZone(CONSTS.TIME_ZONE)
      .startOf("day")
      .plus({ days: 1 })
      .toMillis();
    return Date.now() < Math.max(end.getTime(), midnightAfter);
  });
  useSafeLayoutEffect(() => {
    const handleScroll = () => {
      if (scrollableDivRef.current) {
        const { scrollLeft, scrollWidth, clientWidth } =
          scrollableDivRef.current;
        if (scrollLeft + clientWidth >= scrollWidth) {
          setScrolledToRightEnd(true);
          // Add your logic here
        } else {
          setScrolledToRightEnd(false);
        }
        if (scrollLeft === 0) {
          setScrolledToLeftEnd(true);
        } else {
          setScrolledToLeftEnd(false);
        }
      }
    };

    handleScroll();

    const div = scrollableDivRef.current;
    div?.addEventListener("scroll", handleScroll);
    window.addEventListener("resize", handleScroll);

    // Cleanup the event listener on component unmount
    return () => {
      div?.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
    };
  }, []);

  return (
    <div className="w-full">
      <div className="flex flex-col">
        <div className="flex items-center gap-2">
          <h2 className="text-2xl font-bold">
            {DateTime.fromISO(day.Start)
              .setZone(CONSTS.TIME_ZONE)
              .toFormat("EEEE, MMMM d")}
          </h2>
          <button
            onClick={() => setExpanded(!expanded)}
            className="text-sm text-gray-500 underline"
          >
            ({expanded ? "hide" : "show"})
          </button>
        </div>
      </div>
      {expanded && (
        <div className="flex items-end relative w-full overflow-visible">
          <TimestampCol start={start} end={end} />
          <div
            className="overflow-x-auto overflow-y-clip flex-shrink"
            ref={scrollableDivRef}
          >
            <div
              className={clsx(
                "grid divide-x divide-gray-100 w-full overflow-visible",
                `grid-cols-[repeat(${numLocations},minmax(120px,2fr))]`
              )}
            >
              {includedLocations.map((loc) => (
                <Tooltip
                  key={loc.Name}
                  content={<p className="text-sm p-2">{loc.Description}</p>}
                  placement="bottom-start"
                >
                  <div
                    key={loc.Name}
                    className="p-1 border-b border-gray-100 flex flex-col justify-between h-full"
                  >
                    <div>
                      <h3 className="font-semibold text-xs sm:text-sm">
                        {loc.Name}
                      </h3>
                      <p className="text-[10px] text-gray-500">
                        {loc["Area description"] ?? <br />}
                      </p>
                      <p className="text-[10px] text-gray-500">
                        {loc.Capacity ? `max ${loc.Capacity}` : <br />}
                      </p>
                    </div>
                    <Image
                      key={loc.Name}
                      src={loc["Image url"]}
                      alt={loc.Name}
                      className="w-full mt-1 aspect-[4/3]"
                      style={{ maxHeight: 200 }}
                      width={500}
                      height={500}
                    />
                  </div>
                </Tooltip>
              ))}
            </div>
            <div
              className={clsx(
                "grid divide-x divide-gray-100 relative w-full",
                `grid-cols-[repeat(${numLocations},minmax(120px,2fr))]`
              )}
            >
              <NowBar start={start} end={end} />
              {includedLocations.map((location) => {
                if (!location) {
                  return null;
                }
                return (
                  <LocationCol
                    key={location.Name}
                    sessions={day.Sessions.filter(
                      (session) =>
                        sessionCovers(session["Location name"], location.Name) &&
                        !spannedIn.get(location.Name)?.has(session.ID)
                    )}
                    reserved={day.Sessions.filter((session) =>
                      spannedIn.get(location.Name)?.has(session.ID)
                    )}
                    blockers={day.Sessions.filter(
                      (session) =>
                        !sessionCovers(session["Location name"], location.Name) &&
                        session["Location name"].some((n) => locationsClash(n, location.Name))
                    )}
                    guests={guests}
                    rsvps={rsvps}
                    day={day}
                    location={location}
                    eventName={eventName}
                  />
                );
              })}
              {/* Sessions spanning neighbouring columns, drawn once across them. */}
              <div
                className="absolute inset-0 grid pointer-events-none"
                style={{
                  gridTemplateColumns: `repeat(${numLocations},minmax(120px,2fr))`,
                  gridTemplateRows: `repeat(${getNumHalfHours(start, end)},44px)`,
                }}
              >
                {spans.map(({ session, location, firstCol, lastCol, firstRow, numRows }) => (
                  <div
                    key={session.ID + "-" + firstCol}
                    className="px-0.5 grid pointer-events-auto"
                    style={{
                      gridColumn: `${firstCol + 1} / ${lastCol + 2}`,
                      gridRow: `${firstRow + 1} / span ${numRows}`,
                      gridTemplateRows: `repeat(${numRows},44px)`,
                    }}
                  >
                    <RealSessionCard
                      session={session}
                      location={location}
                      numHalfHours={numRows}
                      guests={guests}
                      rsvpsForEvent={rsvps.filter((rsvp) => rsvp.Session?.[0] === session.ID)}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
          {!scrolledToRightEnd && (
            <div className="bg-gradient-to-r from-transparent to-white h-full absolute right-0 w-12" />
          )}
          {!scrolledToLeftEnd && (
            <div className="bg-gradient-to-l from-transparent to-white h-full absolute left-14 w-12" />
          )}
        </div>
      )}
    </div>
  );
}

function TimestampCol(props: { start: Date; end: Date }) {
  const { start, end } = props;
  const numHalfHours = getNumHalfHours(start, end);
  return (
    <div
      className={clsx(
        "grid h-full min-w-14 border-r border-t border-gray-100",
        `grid-rows-[repeat(${numHalfHours},44px)]`
      )}
    >
      {Array.from({ length: numHalfHours }).map((_, i) => (
        <div
          key={i}
          className="border-b border-gray-100 text-[10px] p-1 text-right h-[44px]"
        >
          {DateTime.fromMillis(start.getTime() + i * 30 * 60 * 1000)
            .setZone(CONSTS.TIME_ZONE)
            .toFormat("h:mm a")}
        </div>
      ))}
    </div>
  );
}

// A line across the day at the current time, kept up to date. Drawn only in
// the browser, so the server's clock can't disagree with it.
function NowBar(props: { start: Date; end: Date }) {
  const { start, end } = props;
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30 * 1000);
    return () => clearInterval(timer);
  }, []);
  if (!now) return null;
  const percentThroughDay = getPercentThroughDay(now, start, end);
  if (percentThroughDay < 100 && percentThroughDay > 0) {
    return (
      <div
        className="bg-transparent w-full absolute flex flex-col justify-end border-none z-20 pointer-events-none"
        style={{ top: `${percentThroughDay}%` }}
      >
        <div className="w-full h-[1.5px] bg-rose-600" />
        <span className="text-[10px] relative bg-rose-600 rounded-b px-2 text-white bottom-[1px] w-fit">
          now
        </span>
      </div>
    );
  } else {
    return null;
  }
}

// Sessions that take up two or more neighbouring columns (a whole room and its
// tables, or several tables), as one box per run of neighbouring columns.
// spannedIn maps each column's location name to the IDs of sessions drawn
// across it, which that column leaves room for instead of drawing.
function spanningSessions(sessions: Session[], locations: Location[], start: Date, end: Date) {
  const halfHour = 30 * 60 * 1000;
  const spans: {
    session: Session;
    location: Location;
    firstCol: number;
    lastCol: number;
    firstRow: number;
    numRows: number;
  }[] = [];
  const spannedIn = new Map<string, Set<string>>();
  sessions.forEach((session) => {
    const covered = locations.map((l) => sessionCovers(session["Location name"], l.Name));
    const firstRow = Math.max(0, Math.round((new Date(session["Start time"]).getTime() - start.getTime()) / halfHour));
    const lastRow = Math.min(
      getNumHalfHours(start, end),
      Math.round((new Date(session["End time"]).getTime() - start.getTime()) / halfHour)
    );
    if (lastRow <= firstRow) return;
    for (let c = 0; c < locations.length; c++) {
      if (!covered[c]) continue;
      let last = c;
      while (last + 1 < locations.length && covered[last + 1]) last++;
      if (last > c) {
        spans.push({ session, location: locations[c], firstCol: c, lastCol: last, firstRow, numRows: lastRow - firstRow });
        for (let i = c; i <= last; i++) {
          const ids = spannedIn.get(locations[i].Name) ?? new Set<string>();
          ids.add(session.ID);
          spannedIn.set(locations[i].Name, ids);
        }
      }
      c = last;
    }
  });
  return { spans, spannedIn };
}
