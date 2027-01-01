# Apollo Design in Admetos

Admetos uses the Orbit components and foundations from Apollo Design. This directory is a consumer adaptation of the Apache-2.0 licensed core, originally based on Polar. The [license](LICENSE) and [upstream notices](THIRD_PARTY_NOTICES.md) accompany the files. Bencho's free controls retain their [MIT license](bencho/LICENSE.txt) and copyright headers. Inter ships with its [OFL notice](../../../accounts/public/assets/fonts/Inter-LICENSE.txt).

## Changes

The shared stylesheet in [Accounts](../../../accounts/public/assets/apollo.css) maps Orbit's palette, semantic roles, motion, typography, buttons, input and focus states to native CSS. It supports a system theme without scripting. BenchoSurface consumes those values instead of a StyleX build. Avatar and initials, Pill, Spinner and SegmentedControl use strict ESM imports, Lucide glyphs and the shared Orbit CSS. The liquid toggle is a controlled, named setting with keyboard and reduced motion support. Bencho inputs are controlled and resize to their form. The budget donut renders recent charges in microdollars, with a responsive legend, narrow slices, button controls and reduced motion. The context meter groups proposed reads by service with one dot per tool, using the current contract limit. The emoji picker attaches to each visible comment and displays counts returned by Collab. The dock reflects actual routes and respects the system motion preference. The public consumer uses Lucide icons and Admetos product marks.

Only components used by the product ship here. Private gallery code, licensed Pro sources, showcase media and third-party proprietary drawings stay in the private design checkout.
