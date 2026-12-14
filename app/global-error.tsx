"use client";

import { ORGANIZER_EMAIL } from "@/utils/errors";

export default function GlobalError() {
  return (
    <html>
      <body style={{ fontFamily: "sans-serif", textAlign: "center", marginTop: "5rem", padding: "0 1rem" }}>
        <h1>The schedule is temporarily unavailable</h1>
        <p>
          Please try again in a few minutes, or email{" "}
          <a href={`mailto:${ORGANIZER_EMAIL}`}>{ORGANIZER_EMAIL}</a> if it keeps happening.
        </p>
      </body>
    </html>
  );
}
