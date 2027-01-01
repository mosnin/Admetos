// Static messages only. Do not echo query values, OAuth errors, client
// destinations or file request tokens. No scripts run on a callback URL.
const messages = {
  expired: {
    title: "This sign-in link expired",
    text: "Start again from Admetos. If you have several sign-in tabs open, use the most recent one.",
  },
  cancelled: {
    title: "Sign-in was cancelled",
    text: "We didn’t open a workspace. You can close this tab or start again to choose an account.",
  },
  unavailable: {
    title: "We couldn’t sign you in",
    text: "Try again in a moment. If this continues, contact your workspace administrator. Keep the address of this page private.",
  },
  logout: {
    title: "Sign-out is unconfirmed",
    text: "Return to Admetos and sign out again. On a shared device, stay until you can confirm that your session has ended.",
  },
  upload: {
    title: "We couldn’t open this request",
    text: "Reload the original link in a moment. If it still won’t open, ask the sender for a fresh link. Keep it private.",
  },
} as const;

export function recovery(reason: keyof typeof messages) {
  const { title, text } = messages[reason];
  const upload = reason === "upload";
  const action = reason === "logout"
    ? '<a class="orbit-button" href="/">Return to workspace</a>'
    : '<a class="orbit-button" href="/auth/login">Sign in again</a>';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer"><link rel="icon" href="/brand-mark-96.png">
<link rel="stylesheet" href="/recovery.css"><title>${title} · Admetos</title></head>
<body><main><header><img src="/brand-mark-96.png" width="34" height="34" alt="">Admetos${upload ? " Drive" : ""}</header>
<h1>${title}</h1><p>${text}</p><nav>${upload ? "" : action}
<a class="orbit-link" rel="noreferrer" href="https://admetos.org/docs/#${upload ? "files" : "workspace"}">Get help</a>
</nav></main></body></html>`, {
    status: reason === "expired" || reason === "cancelled" ? 400 : 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self'; font-src 'self'; img-src 'self'",
    },
  });
}
