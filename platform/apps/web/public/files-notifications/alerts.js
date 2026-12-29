// Narrowly scoped to /files-notifications/. No fetch handler, storage or
// navigation control. A device sees only an opaque, session-bound ticket.
self.addEventListener("push", (event) => {
  let ticket, test;
  try {
    const message = event.data?.json();
    ticket = message?.ticket;
    test = message?.test === true;
  } catch {
    /* ignore unrecognized payloads */
  }
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{24}$/.test(ticket)) return;
  event.waitUntil(
    self.registration.showNotification("Admetos", {
      body: test ? "This is a test alert from Files." : "You have new activity in Files.",
      tag: test ? "admetos-files-test" : "admetos-files",
      icon: "/brand-mark-96.png",
      data: { ticket },
      actions: [{ action: "open", title: "Open Files" }],
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const ticket = event.notification.data?.ticket;
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{24}$/.test(ticket)) return;
  event.waitUntil(self.clients.openWindow("/api/drive/file-alerts/open?ticket=" + ticket));
});
