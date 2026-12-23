# Admetos sign-in

Build inside this directory with Node 24.

```sh
npm ci
npm run build
npx tsc --noEmit
node --test ../launch.test.mjs login.test.mjs
```

Deploy `dist/worker.mjs` with the existing access Worker bindings and login routes. Leave `/dashboard` and its descendants on the original Admetos edge. The login Worker sets no animation cookie and returns any dashboard response untouched. The accounts service supplies and validates the forms, handles Turnstile, determines available providers and issues the session cookies.

## Brand and motion

The header, [SnapCN Logo Orb](https://snapcn.dev/docs/logos/logo-orb.md) composition and fallback share the website’s `/admetos-mark-96.png`. The mark settles at 24 CSS pixels at standard widths. The orb uses the supplied image with the decorative highlights disabled. The login uses the homepage Inter Display 400 and Inter Variable fonts, page black, header divider and mesh button styles. Keep the two Astro font paths in sync with the website.

The control-free Remotion player runs only on the outgoing login page. The build moves the player’s scoped styles into the same-origin stylesheet for the existing content policy. If the player misses its deadline, a static lockup uses the same mark, size, type and audio cue.

The WebGL2 sources under `shaders/` are the supplied [@therusln OpenShaders pixel field](https://openshaders.com/@therusln). The renderer sets the dark background to #0a0a0a and the OKLCH hue range to 191–311 degrees from the website mark. Both passes run with the original 70 layers, fold, phase, warp and flow. The first pass evaluates the four positions per six-pixel cell used by the second pass. The smaller texture changes the coordinate seed for the sub-1/255 noise. The canvas uses the display clock while visible. Active time follows wall time even when frames drop. Mask the upper edge of the lower field and preserve the native verification token. Managed Turnstile uses interaction-only presentation. For zero visible challenges configure the site key in Invisible mode with the required Cloudflare Turnstile privacy disclosure. The still images are the same field at time zero for portrait and landscape layouts.

## Audio and navigation

On direct sign-ins bound for `/dashboard`, the final submit gesture activates an AudioContext. The Cue Sounds Form saved patch plays upon confirmed success. The client uses a single same-origin POST with the original fields. Its connect-src directive allows the form action and two-factor endpoint. A wrong code or an intermediate MFA challenge stays silent. A network failure offers a manual native retry. The successful 204 carries the original session cookies and destination. The login blurs out, plays the mark and chime, and navigates to the original dashboard.

OAuth, native forms and custom destinations keep their original redirects. Reduced motion, forced colors and data saving skip the intro. Input dismisses it. Verify a direct login, an invalid code, MFA, a product callback, a delayed player, disabled WebGL, a narrow screen, and a dashboard refresh.
