---
name: Margin
description: Offline AI for learning — a study archive descended as one continuous depth axis.
colors:
  white: "#ffffff"
  ink: "#151515"
  muted: "#5b5b58"
  line: "#d9d7d2"
  vermilion: "#cb3f24"
  vermilion-on-dark: "#ff6a4d"
  showcase: "#000000"
  showcase-text: "#d9d7d3"
  window-shell: "#f3f1ee"
  window-bar-text: "#6f6b74"
  field-fill: "#f2f2f0"
  subscribe-fill: "#1c1c1c"
  placeholder: "#bdb8c4"
typography:
  display:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(3.4rem, 6.2vw, 6rem)"
    fontWeight: 600
    lineHeight: 0.95
    letterSpacing: "-0.045em"
  display-mid:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(3rem, 6vw, 4.8rem)"
    fontWeight: 600
  display-small:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(2.9rem, 10vw, 4.4rem)"
    fontWeight: 600
  headline:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(2.4rem, 4.4vw, 4.6rem)"
    fontWeight: 600
    lineHeight: 1.02
    letterSpacing: "-0.04em"
  title:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(2.6rem, 4.6vw, 4.8rem)"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.04em"
  legal-title:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(2.8rem, 6vw, 5rem)"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.04em"
  legal-headline:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(1.6rem, 3vw, 2.4rem)"
    fontWeight: 600
    letterSpacing: "-0.03em"
  wordmark:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(1.05rem, 1.7vw, 1.6rem)"
  wordmark-muted:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(0.95rem, 1.5vw, 1.35rem)"
  step-name:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "clamp(1.3rem, 2vw, 1.8rem)"
  brand:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "1.35rem"
    fontWeight: 600
    letterSpacing: "-0.02em"
  brand-compact:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "1.1rem"
    fontWeight: 600
  lede:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "clamp(1rem, 1.35vw, 1.2rem)"
  legal-lead:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "1.15rem"
  body:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  body-small:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.92rem"
  field:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "1rem"
  inline:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 600
  button:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.76rem"
    fontWeight: 600
    letterSpacing: "0.1em"
  nav:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.72rem"
    letterSpacing: "0.13em"
  label:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    letterSpacing: "0.16em"
  fine:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.7rem"
    letterSpacing: "0.12em"
  micro:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.62rem"
    letterSpacing: "0.18em"
  caption:
    fontFamily: "Bodoni Moda, Georgia, serif"
    fontSize: "0.72rem"
    letterSpacing: "0.08em"
  footer:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.85rem"
  faq-compact:
    fontFamily: "Archivo, Arial, sans-serif"
    fontSize: "0.98rem"
rounded:
  pill: "999px"
  window: "18px"
  window-bar: "12px"
  window-viewport: "10px"
  dot: "50%"
  field: "8px"
  subscribe-field: "999px"
spacing:
  rail: "84px"
  gutter: "48px"
  section: "clamp(80px, 10vw, 140px)"
  gap: "clamp(48px, 7vw, 110px)"
  measure: "68ch"
  legal-measure: "72ch"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
    rounded: "{rounded.pill}"
    padding: "0 26px"
    height: "52px"
  button-primary-hover:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.white}"
    rounded: "{rounded.pill}"
    padding: "0 26px"
    height: "52px"
  button-header:
    backgroundColor: transparent
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "40px"
  button-on-dark:
    backgroundColor: transparent
    textColor: "{colors.white}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-subscribe:
    backgroundColor: "{colors.vermilion-on-dark}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 26px"
    height: "52px"
  field-contact:
    backgroundColor: "{colors.field-fill}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "12px 14px"
  field-subscribe:
    backgroundColor: "{colors.subscribe-fill}"
    textColor: "{colors.white}"
    rounded: "{rounded.subscribe-field}"
    padding: "12px 16px"
---

# Design System: Margin

## Overview

**Creative North Star: "The Study Archive"**

The world is a white gallery of learning material: a single vertical descent from scattered documents to a usable study system. Oversized black Bodoni headlines sit on white, marble sculpture cutouts are treated as exhibit objects with soft offset shadows, and one vermilion marker is the only active accent. Depth is drawn with hairline rules and a fixed left rail whose dot names the current stage — Surface, Sort, Study, Recall, Ascent. Sections are full-bleed and generously padded; headlines are short and balanced; figures get wide air.

The product-showcase section is the one deliberate field break: a black ground holds a centered application window, a muted capability wordmark row, and a horizontal slideshow that advances to the right. The black field was a user-approved revision of an earlier violet one; it is scoped to the showcase, and the rest of the page stays white. Two further user-pinned breaks follow the same rule: contact splits an ink panel from a white form panel, and subscribe returns to ink with an orange action. The legal pages drop the depth rail for a single 860px reading column on white.

Motion is authored and sparse — a blur-and-rise reveal on scroll, a rail marker that travels over 0.75s, a two-pixel button lift, and a translating slideshow that pauses on hover, focus, and tab hide. Reduced motion is honored throughout. Confirmed visual rejections: gradients, icon tiles, glass, sticker badges, colored left-border cards, hard offset shadows, system display faces, and invented customer logos.

**Key Characteristics:**
- White gallery ground with ink-black Bodoni headlines and Archivo functional text.
- A single hairline depth rail with one vermilion stage marker.
- Marble sculpture cutouts as exhibit objects with soft offset shadows.
- A section-scoped black showcase field with a centered application window, capability wordmarks, and a slideshow.
- User-pinned ink field breaks for the contact split and subscribe section, with an orange subscribe action.
- Authored SVG social icons in the footer and contact panel; legal pages on a white 860px reading column.
- Hairline rules and soft offset shadows only; no hard block shadows.

## Colors

A near-monochrome gallery palette — warm white, near-black ink, and warm gray — punctuated by a single vermilion accent, with black reserved for the product-showcase field and ink for the contact and subscribe panels.

### Primary
- **Vermilion** (#cb3f24): The only active accent. Rail marker, primary-button hover, focus ring, text selection, inline-link underlines, the brand's second word, the factory heading rule, and the FAQ disclosure glyph.
- **Vermilion on Dark** (#ff6a4d): The legible vermilion surrogate on black and ink fields — the slideshow's active dot, contact social hover, the subscribe button fill, and the flow-list step labels — where #cb3f24 loses contrast.

### Secondary
- **Showcase Black** (#000000): Ground of the product-showcase section only, holding the centered application window and its capability row. It is a user-pinned revision of the earlier violet field.
- **Showcase Text** (#d9d7d3): Muted copy on the black showcase and on all ink fields — factory, contact, and subscribe paragraphs; never used on white.

### Neutral
- **White** (#ffffff): Page ground, sticky header, text on ink, the white half of the contact split, and the application-window interior.
- **Ink** (#151515): Primary text, primary-button fill, the factory section ground, the contact copy panel, and the subscribe ground.
- **Muted** (#5b5b58): Secondary copy, nav links, captions, fine print, form labels, and footer text.
- **Line** (#d9d7d2): Every hairline rule, divider, scrollbar thumb, contact-field border, and window dot.
- **Window Shell** (#f3f1ee): The application-window chrome around the screenshots.
- **Window Bar Text** (#6f6b74): Warm-gray text on the application-window bar; interface furniture, not body copy.
- **Field Fill** (#f2f2f0): Contact form control surface, paired with a 1px line border and an 8px radius.
- **Subscribe Fill** (#1c1c1c): Subscribe email control surface on the ink field, paired with a 1px 18%-white border and a pill radius.
- **Placeholder** (#bdb8c4): Cool lilac-gray subscribe placeholder, held at full opacity.

### Named Rules
**The One Accent Rule.** Vermilion is the only active accent and appears as a marker, hover, focus, selection, or emphasis — never as a large field. On dark fields it becomes vermilion-on-dark; legibility, not decoration, decides the swap.

**The Hairline Rule.** Boundaries are one pixel of line (#d9d7d2) or a white alpha on dark fields. Weight and shadow never substitute for a rule.

**The Field-Break Rule.** Field breaks are section-scoped: black for the product showcase, ink for the factory, contact panel, and subscribe section. White remains the page ground.

## Typography

**Display Font:** Bodoni Moda (with Georgia fallback), self-hosted woff2
**Body Font:** Archivo (with Arial fallback), self-hosted woff2
**Label/Mono Font:** Archivo for labels; no monospace face is used.

**Character:** Bodoni Moda is the editorial voice — high-contrast, tightly tracked, set large and balanced; Archivo is the functional voice — small, uppercase, and widely tracked for controls and metadata. The two never trade roles.

### Hierarchy
- **Display** (600, clamp(3.4rem, 6.2vw, 6rem), 0.95, -0.045em): Hero h1, capped at 12ch and balanced.
- **Display at medium** (600, clamp(3rem, 6vw, 4.8rem)): Hero h1 below 1100px.
- **Display at tablet** (600, clamp(2.9rem, 10vw, 4.4rem)): Hero h1 below 860px, capped at 14ch.
- **Headline** (600, clamp(2.4rem, 4.4vw, 4.6rem), 1.02, -0.04em): Section and showcase h2, capped at 18ch and balanced.
- **Title** (600, clamp(2.6rem, 4.6vw, 4.8rem), 1, -0.04em): Factory-panel h2, capped at 14ch, followed by a 72×3px vermilion rule.
- **Legal title** (600, clamp(2.8rem, 6vw, 5rem), 1, -0.04em) and **legal headline** (600, clamp(1.6rem, 3vw, 2.4rem)): Legal page h1 and numbered section h2.
- **Wordmark** (clamp(1.05rem, 1.7vw, 1.6rem)): Materials row; the muted showcase row uses clamp(0.95rem, 1.5vw, 1.35rem).
- **Step name** (clamp(1.3rem, 2vw, 1.8rem)): The four named moves in the how section.
- **Brand** (600, 1.35rem, -0.02em): Header and footer wordmark, reduced to 1.1rem below 540px.
- **Lede** (clamp(1rem, 1.35vw, 1.2rem)): Hero subcopy; the legal lead is 1.15rem.
- **Body** (400, 16px, 1.6): Archivo copy capped at 68ch (--measure); legal pages use a 1.7 line-height and a 72ch measure. Small body copy is 0.92rem and form fields are 1rem.
- **Inline** (600, 0.9rem): Inline text actions.
- **Button** (600, 0.76rem, 0.1em): Every pill control.
- **Nav** (0.72rem, 0.13em uppercase): Header links.
- **Label** (600, 0.75rem, 0.16em uppercase): Form labels, flow-list labels, legal links, and the legal effective date.
- **Fine** (0.7rem, 0.12em uppercase): Hero fine print and the mobile Menu toggle.
- **Micro** (0.62rem, 0.18em uppercase): Rail stage label.
- **Caption** (0.72rem, 0.08em): Vertical rail caption.
- **Footer** (0.85rem): Footer and legal footer text.
- **FAQ compact** (0.98rem): FAQ summaries below 540px.

### Named Rules
**The Two-Voice Rule.** Bodoni Moda carries every heading, wordmark, and step name; Archivo carries every control, label, and paragraph. A display face never appears in body copy and the sans never appears in a headline.

**The Balanced-Line Rule.** Headlines are capped by character count (12ch display, 14ch factory, 18ch sections) and use text-wrap: balance; the measure never exceeds 68ch.

**The Fixed-Step Rule.** Small type is a fixed rem step — 0.62rem, 0.7rem, 0.72rem, 0.75rem, 0.76rem, 0.85rem, 0.9rem, 0.92rem, 1rem — never fluid; only headings, ledes, and wordmarks clamp.

## Layout

The body is offset by a fixed left rail of 84px, reduced to 64px at 1100px and to 0px at 860px, where the rail becomes a 4px accent line and body padding is removed. Sections are full-bleed with 48px horizontal padding (32px at 1100px, 20px at 860px) and vertical padding of clamp(80px, 10vw, 140px). The hero is a 1.02fr / 0.98fr grid with a hairline divider at 58%; content grids run 1.1fr / 0.9fr, 1.15fr / 0.85fr, 0.85fr / 1.15fr, 0.8fr / 1.2fr, and 1fr / 1fr with gaps of clamp(48px, 7vw, 110px). The showcase holds a 1180px-maximum window. Materials and capability wordmarks sit in four equal columns divided by hairlines. The contact section is a 1fr / 1fr split with no gap or section padding: an ink copy panel and a white form panel divided by a 1px white 20% border; at 860px it stacks and the divider rotates to the bottom. The subscribe section uses a 1.1fr / 0.9fr grid aligned to the end; at 860px it stacks and the email-plus-button row becomes a column with a full-width button. The footer is an auto / 1fr / auto / auto grid whose legal row spans the full width behind a hairline. Legal pages use a centered 860px column with clamp(64px, 9vw, 120px) vertical padding and a 72ch measure, with a 720px breakpoint. At 860px every marketing grid collapses to a single column and the wordmark rows become two columns; at 540px buttons go full width and the steps list stacks.

**The Depth-Axis Rule.** One continuous vertical spine; the fixed left rail is the only persistent chrome, and its single vermilion dot names the current stage (Surface, Sort, Study, Recall, Ascent).

**The Split-and-Stack Rule.** Two-column field splits become single columns at 860px, with the divider rotating from right to bottom.

## Elevation & Depth

A hybrid: hairline rules carry structure and soft offset drop shadows carry the sculpture exhibits and the application window. There are no colored halos and no zero-blur block shadows; the contact and subscribe controls take one-pixel borders instead of shadows.

### Shadow Vocabulary
- **Hero exhibit** (`filter: drop-shadow(0 24px 30px rgba(21, 21, 21, 0.1))`): the primary reader cutout.
- **Secondary exhibit** (`filter: drop-shadow(0 18px 24px rgba(21, 21, 21, 0.08))`): the smaller reading figure.
- **Dark-field exhibit** (`filter: drop-shadow(0 20px 24px rgba(0, 0, 0, 0.35))`): the sculpture on the ink field.
- **Offline exhibit** (`filter: drop-shadow(0 20px 28px rgba(21, 21, 21, 0.1))`): the scholar figure.
- **Application window** (`box-shadow: 0 34px 64px rgba(0, 0, 0, 0.36)`): the showcase window floating on black.

### Named Rules
**The Soft-Offset Rule.** Every shadow has a downward offset and a soft blur. Depth comes from hairlines and offset shadows; a zero-blur block shadow is not part of this world.

## Shapes

Every control is a full pill (999px radius). Contact fields are the exception at an 8px radius with a 1px line border and a Field Fill (#f2f2f0) fill; the subscribe input returns to a pill with a Subscribe Fill (#1c1c1c) fill. The showcase window uses an 18px outer radius, a 12px top bar, and a 10px viewport. Dots and the rail marker are circles (50% radius); the scrollbar thumb is a 10px pill with a 3px white border. Footer social links are 36px circles with a 1px line border; contact social links are pills with a 1px 30%-white border; both carry 16–18px authored SVGs. Strokes stay at one pixel. The FAQ glyph is a 16px authored SVG plus/minus with a 1.5 stroke in vermilion whose vertical stroke collapses when the item opens.

## Components

### Buttons
- **Shape:** Full pill (999px), min-height 52px, padding 0 26px, 1px ink border, Archivo 0.76rem/600/uppercase/0.1em.
- **Primary:** Ink fill, white text; hover fills and borders vermilion and lifts 2px; disabled opacity 0.45 with no lift.
- **Header:** Transparent, ink text, line border, min-height 40px, padding 0 18px; hover shifts border and text to vermilion.
- **On dark:** Transparent, white text, 1px 42%-white border, min-height 44px; hover adds a 12%-white fill and solid white border.
- **Subscribe:** Vermilion-on-dark fill, ink text; hover turns white with ink text. It sits inside a dark pill input as one control row.
- **Motion:** transform, background-color, border-color, and color transition 0.25s ease-out.

### Inline Links
0.9rem/600, vermilion underline at a 5px offset; hover turns the text vermilion.

### Navigation
Sticky white header, min-height 76px, padding 18px 48px, 32px gap; links are 0.72rem uppercase at 0.13em in muted, shifting to ink on hover and focus. The links are Why, Product, AI, How it works, Support, and Updates. At 860px they collapse behind a pill Menu toggle.

### Depth Rail
Fixed 84px rail with a 1px line track and an 11px vermilion dot; stage positions of 3%, 22%, 43%, 64%, and 86% are driven by `body[data-stage]` and traveled over 0.75s ease-out. At 860px the rail shrinks to a 4px accent line with an 8px dot.

### Contact Split
An edge-to-edge 1fr / 1fr section with no gap: the ink copy panel carries white text, the support email, a 1px white 20% right divider, and a row of social pills; the white form panel carries the fields. On mobile it stacks and the divider moves to the bottom.

### Contact Fields
Filled with Field Fill (#f2f2f0), 1px line border, 8px radius, ink text, and a vermilion caret; focus shifts the border to vermilion. The textarea shares the treatment with a 120px minimum height.

### Contact Socials
Three pills — WhatsApp, X, and Facebook — each min-height 44px, padding 0 14px, 1px 30%-white border, white text, and an 18px authored SVG; hover shifts text and border to vermilion-on-dark.

### Subscribe Form
An ink ground section with a 1.1fr / 0.9fr inner grid. The email input is a dark pill (#1c1c1c) with a 1px 18%-white border, #bdb8c4 placeholder, and a vermilion-on-dark caret; focus shifts the border to vermilion-on-dark. The orange Subscribe button completes the row and goes full width below 860px.

### Footer Social & Legal
Five circular 36px links — X, LinkedIn, GitHub, Instagram, Facebook — with 1px line borders, 16px authored SVGs in muted, and a hover to vermilion with a 2px lift. A full-width legal row below a hairline carries Terms, Privacy, and Responsible AI at 0.75rem; the footer no longer prints the hosted-at line.

### FAQ Disclosure
`details`/`summary` rows separated by hairlines; a 16px SVG plus/minus in vermilion whose vertical stroke collapses to `scaleY(0)` over 0.25s ease-out on open, with the native marker removed.

### Product Carousel (surface-scoped)
A black field holding a 1180px-maximum window (18px radius, 8px shell, 0 34px 64px shadow) with a white bar and 10px viewport. Slides translate on the X axis over 0.85s ease-out, auto-advancing every 5.2s and pausing on hover, focus, and tab hide; 12px dots fill vermilion-on-dark when active; Previous/Next are dark pill buttons; an `sr-only` polite live region announces the slide.

### Wordmark Row
Four Bodoni wordmarks in equal columns divided by hairlines — Documents, Notes, Flashcards, Tests — becoming two columns at 860px.

### Legal Page Layout
`legal.css` keeps the white ground and vermilion selection/focus, drops the depth rail, and centers an 860px column with 48px gutters and 72ch reading measure. A hairline legal header and footer frame numbered Bodoni section headings; below 720px the gutters become 20px.

### Skip Link & Live Region
The skip link rests at -150% and slides in on focus; the `sr-only` polite live region carries carousel announcements.

## Do's and Don'ts

### Do:
- **Do** draw depth with 1px hairline rules and soft offset shadows; keep every shadow offset and blurred.
- **Do** keep Bodoni Moda for headings and wordmarks and Archivo for controls and copy, with self-hosted woff2 files preloaded.
- **Do** keep the vermilion accent rare — marker, hover, focus, selection, emphasis — and swap to vermilion-on-dark on black and ink fields.
- **Do** theme browser surfaces: vermilion selection and focus ring (2px, 4px offset), and a line-colored scrollbar with a 3px white border.
- **Do** cap headlines by character count with balanced wrapping, hold body copy at 68ch, and honor prefers-reduced-motion.
- **Do** keep contact fields at #f2f2f0 with an 8px radius and the subscribe input at #1c1c1c with a pill radius.
- **Do** ship the app-logo favicon as `assets/favicon.ico` and `assets/favicon.png`, and keep legal pages on `legal.css`.

### Don't:
- **Don't** promote the black showcase field to the page ground; it belongs to the product-showcase section only.
- **Don't** use gradients, glass, sticker badges, icon tiles, or colored left-border cards.
- **Don't** use hard zero-blur offset shadows or colored halos as depth.
- **Don't** use a system display face, invented customer logos, or glyph and emoji icons — the FAQ and social icons are authored SVG.
- **Don't** set the vermilion accent as a large field fill or let headings run ragged past their character cap.
