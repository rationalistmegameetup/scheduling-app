/**
 * Logs each bunk-holder's name on the registration form and, if different, their
 * name in Shoprocket. Run `logBunkNames`. Uses helpers from
 * ticket-discrepancy-report.gs.
 *
 * Bunk-holders are room buyers, people the Behalf tab says a room buyer bought
 * for, and people with a comped room.
 */
function logBunkNames() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  const comps = loadComps_(ss, canonical).byEmail;

  const shoprocketNames = new Map(); // email -> name on their orders
  const holders = new Set();
  fetchOrders_().forEach((o) => {
    if (!o.rawEmail) return;
    const email = canonical(o.rawEmail);
    if (o.name && !shoprocketNames.has(email)) shoprocketNames.set(email, o.name);
    const hasRoom = o.items.some((item) => kindOfProduct(item.name) === 'O');
    if (hasRoom && !VOID_STATUSES.includes(o.status)) holders.add(email);
  });
  behalf.forEach((b) => { if (holders.has(b.byEmail)) holders.add(b.forEmail); });
  comps.forEach((c, email) => { if (c.O) holders.add(email); });

  holders.forEach((email) => {
    const formName = (registrations.get(email) || {}).name || '';
    const shopName = shoprocketNames.get(email) || '';
    if (!formName) Logger.log(shopName || email);
    else if (shopName && normalize(shopName) !== normalize(formName)) Logger.log(formName + ' / ' + shopName);
    else Logger.log(formName);
  });
}
