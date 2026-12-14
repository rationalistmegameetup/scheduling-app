"use client";

import { ORGANIZER_EMAIL } from "@/utils/errors";

export default function Error() {
  return (
    <div className="max-w-xl mx-auto mt-20 px-4 text-center">
      <h1 className="text-2xl font-bold mb-4">The schedule is temporarily unavailable</h1>
      <p className="text-gray-700">
        We couldn&apos;t load the schedule from its database. Please try again in a few
        minutes, or email{" "}
        <a className="underline" href={`mailto:${ORGANIZER_EMAIL}`}>
          {ORGANIZER_EMAIL}
        </a>{" "}
        if it keeps happening.
      </p>
    </div>
  );
}
