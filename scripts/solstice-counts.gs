/**
 * Logs how many people are in each Solstice category. Run `logSolsticeCounts`.
 * Uses helpers from ticket-discrepancy-report.gs, and counts people the same
 * way the report does: one person per ticket, with the Behalf, Matching emails,
 * Comped tickets and Canceled registrations tabs applied.
 */
function logSolsticeCounts() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  applyCancellations_(registrations, purchases, removeCanceledKinds_(registrations, canceled.byEmail));

  let hasSolstice = 0, otherRegisteredSolstice = 0, otherNotRegistered = 0, registeredNoTicket = 0;
  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const counts = { S: 0, D: 0, O: 0 };
    emails.forEach((e) => {
      const p = purchases.get(e);
      if (p) {
        const c = countsWithoutDuplicates_(p);
        ['S', 'D', 'O'].forEach((k) => (counts[k] += c[k]));
      }
    });
    const people = Math.max(counts.S, counts.D, counts.O);
    const regsWithSolstice = regs.filter((r) => r.kinds.has('S')).length;

    if (!people) {
      registeredNoTicket += regsWithSolstice;
      return;
    }
    hasSolstice += counts.S;
    let withoutSolstice = people - counts.S;
    // Registrants who ticked Solstice but whose party is short of Solstice tickets.
    const registeredShort = Math.min(withoutSolstice, Math.max(0, regsWithSolstice - counts.S));
    otherRegisteredSolstice += registeredShort;
    withoutSolstice -= registeredShort;
    // Ticket-holders with no registration at all.
    otherNotRegistered += Math.min(withoutSolstice, Math.max(0, people - regs.length));
  });

  Logger.log('Has a Solstice ticket: ' + hasSolstice);
  Logger.log('Has a non-Solstice ticket but not a Solstice ticket, and registered for Solstice: ' + otherRegisteredSolstice);
  Logger.log('Has a non-Solstice ticket but not a Solstice ticket, and didn\'t register: ' + otherNotRegistered);
  Logger.log('Registered for Solstice but has no ticket of any kind: ' + registeredNoTicket);
}
