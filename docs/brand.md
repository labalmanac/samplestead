# samplestead brand and interface guide

This is the house style of samplestead: how it looks, how it sounds, and the rules a new screen, a new component or a view built by the assistant has to follow. It is short on purpose. If a decision is not covered here, pick the option that a scientist at the bench would find calmer and easier to check.

![The identity at a glance](brand/sheet.png)

## The idea: a printed sheet, black ink and a highlighter

A lab already has a visual language. A printed sheet. Black ink. The label on a tube. A freezer box seen from above. A table in a methods section. And the yellow highlighter that gets dragged across the one row that matters. samplestead borrows from those and from nothing else.

Three promises follow from that:

1. **Dense.** A person with gloves on wants the answer on one screen. Rows are tight and nothing is padded for effect.
2. **Calm.** The page is black on white. The only colour in the interface is the highlighter, and it marks what you selected or what an answer is about.
3. **Checkable.** Every number can be traced to a record or a query. The design never decorates a number it cannot explain.

### What samplestead never looks like

These are the habits that make software look machine-made. None of them belongs here.

- Gradient backgrounds, glows, glass, or a shadow under every card.
- A grid of rounded cards with one big number each.
- Pills with a coloured dot for status.
- Chat bubbles.
- A greeting ("Hello, Dana", "Welcome back").
- Emoji or symbol characters used as icons.
- Icons taken from a general icon library.
- Any of the colours in the banned list below.
- Words like "insights", "supercharge", "seamless", "magic", "powered by AI".

## Name and mark

The name is **samplestead**, always lower case, always one word, set in IBM Plex Mono at weight 600.

The mark is a freezer box seen from above: nine slots, one of them held. It says the one thing the product is for: every sample has a place. The held slot is the top right one and is the only part in highlighter yellow.

- App mark: `Mark` in `web/src/brand/icons.tsx`.
- Favicon and standalone file: `web/public/favicon.svg`, the same grid on an ink square.
- Do not round it into an app tile, tilt it, outline it or put it on a colour other than white or ink.

## Colour

All colours live in `web/src/brand/tokens.css` and nowhere else. A test fails if a colour value appears in any other file.

| Role | Token | Light | Dark | Used for |
|---|---|---|---|---|
| Bench | `--bg` | `#f3f3f2` | `#0f0f0f` | The page |
| Sheet | `--surface` | `#ffffff` | `#171717` | Anything that holds records |
| Well | `--surface-2` | `#e8e8e6` | `#232322` | Empty slots, hover, code blocks |
| Hairline | `--border` | `#d6d6d3` | `#303030` | Rules between rows and around sheets |
| Outline | `--border-strong` | `#a5a5a1` | `#4d4d4b` | Controls, tree connectors, chart axes, link underlines |
| Ink | `--text` | `#0d0d0d` | `#ededeb` | Text, links, sample codes, primary buttons, focus |
| Second ink | `--text-2` | `#4a4a48` | `#a3a3a0` | Labels, captions |
| Third ink | `--text-3` | `#696966` | `#82827f` | Hints, empty marks |
| Highlighter | `--hl` | `#ffe34d` | `#ffe34d` | What is selected, and what an answer is about |
| Light pass | `--hl-soft` | `#fff3a6` | `#3a3410` | Hover on a link or a target slot |

Second ink on the bench measures 8.0 to 1 and third ink 5.0 to 1. Ink on the highlighter measures 15.1 to 1.

**How the highlighter is used.** It is a fill behind ink, the way it is on paper. It is never a text colour, a border colour, an icon colour or a button colour at rest. Text on it is always `--hl-ink`, in both themes. It marks exactly three things:

1. Where you are: the current page in the navigation, the open conversation, the open storage location.
2. What an answer is about: the slots a view points at, the sample in question in a family tree.
3. What you are about to act on: a primary button under the pointer, a target slot under the pointer, selected text.

If more than a few things on a screen are yellow, something is wrong: a highlighter that marks everything marks nothing.

**Links are ink with a rule under them.** Colour is not used to say "you can click this". A sample code is ink in Plex Mono with the same rule.

### Banned colours

The first version of this guide used cream paper with a petrol accent. That turned out to be one of the stock looks of machine-made interfaces, so it was dropped, and the survey behind that decision is recorded here. The interface must not use:

| Banned | Examples | Why |
|---|---|---|
| Indigo, violet and purple, flat or as a gradient | `#6366f1`, `#8b5cf6`, `#7c3aed`, `#667eea` to `#764ba2` | The most common default of code-writing models. One analysis found about 95% of generated interface colours in the blue to purple band |
| Plain blue and teal as the accent | `#2563eb`, `#3b82f6`, `#0d9488`, `#14b8a6` | The usual replacement for purple, now just as common. Also the colour of most lab software |
| Warm ivory or cream backgrounds with olive, clay, terracotta or petrol accents | | The "calm editorial" default |
| Blue-tinted grey neutrals | Tailwind slate and zinc | The default neutrals of the common interface kits |
| Dark mode with glows, neon colours, pastel mint on white | `#00ffff` | Stock dark-mode styling |

Sources for the survey: [the indigo default in Tailwind](https://dev.to/alanwest/why-every-ai-built-website-looks-the-same-blame-tailwinds-indigo-500-3h2p), [hue data on generated interfaces](https://dev.to/kenimo49/why-ai-generated-uis-are-all-the-same-color-and-the-data-to-prove-it-12oe), [a designer's list of tells](https://raw.githubusercontent.com/referodesign/refero_skill/f78b4eccf112d7a179b92afeafdd7e8684560ac2/references/anti-ai-slop.md), [seven signs of a generated interface](https://www.thefountaininstitute.com/blog/signs-vibe-coded-ui). The blue-grey neutrals row is our own observation of the common kits.

`test/brand.test.ts` enforces the checkable part: the page, sheet, rule and ink tokens must be neutral (no channel more than 6 apart, so no cream and no blue-grey), no interface token may have a hue between 150° and 300° (teal through violet), and the stock hex values and Tailwind colour names above may not appear anywhere in `web/`.

Data series are the one exemption. A chart needs hues from the whole colour circle to keep series apart, so blue and violet appear there and only there.

### State

| State | Token | Mark | Words that use it |
|---|---|---|---|
| Good | `--good` | filled square | available, applied, ordered, fitted |
| Attention | `--warning` | half-filled square | in use, pending, draft, requested, expiring |
| Problem | `--critical` | struck-through square | expired, low, failed, discarded |
| Closed | `--text` | ink square | locked |
| None | `--text-3` | empty square | depleted, rejected, anything else |

State is never colour alone. It is always a mark shape plus a word, so it survives a greyscale printout and colour-blind eyes. Use `<Status value="…">` or the `badge` class. Do not build a pill. Attention is orange, not amber, so it cannot be mistaken for the highlighter.

### Data

A chart with **one series is drawn in ink**. There is nothing to tell apart, so no colour is spent.

A chart with two or more series takes its colours from eight tokens, `--s1` to `--s8`, **in that order and never recycled**: vermilion, violet, petrol, moss, blue, magenta, ochre, green. The order was chosen by a checker so that neighbours stay apart for colour-blind readers in both themes, and the first three stay apart in any pairing, which covers most lab charts. A ninth series does not get a new colour: group the tail as "Other" or split the chart into panels.

Magnitude uses one ramp of ink, pale grey to black (`--seq-lo` to `--seq-hi`), as a plate would look in a printed figure. No rainbow scales. State colours and the highlighter are never used as series colours.

## Type

Two families, both bundled with the app so a lab with no internet gets the same result. Both are under the SIL Open Font License.

- **IBM Plex Sans** for everything you read.
- **IBM Plex Mono** for everything you might copy onto a tube or type into an instrument: sample codes, slot positions, quantities, axis numbers, the wordmark. In Plex Mono, 0 and O, and 1, l and I cannot be confused. That is the reason it is here.

| Use | Size | Weight |
|---|---|---|
| Page title | 19 px | 600 |
| Section and view title | 14 px | 600 |
| Body | 14 px | 400 |
| Table cell | 13 px | 400 |
| Small text, state words | 12.5 px | 400 |
| Table head | 12 px | 500 |
| Micro label (nav group, axis, version) | 11 px mono | 400 |
| Readout figure | 22 px mono | 500 |

Rules: three weights only (400, 500, 600). Sentence case everywhere, including buttons and titles. No all-caps, no letter-spaced labels, no italics for emphasis. Numbers in tables are right-aligned mono. Dates are written `2026-11-29`.

Views embedded in another program through MCP do not carry the fonts and fall back to the host's own. Everything else stays the same.

## Space and shape

- Spacing moves in steps of 4 px (`--sp-1` to `--sp-6`). Rows in a table or list are 6 px tall padding, sheets are 14 to 16 px.
- Corners are almost square: 2 px on controls and slots, 3 px on sheets and dialogs. Wells in a plate are round because wells are round. Nothing else is.
- Lines do the layout. A hairline separates rows. **An ink rule sits under a table head and on top of a view or a readout strip**, as in a printed table.
- A sheet is flat. Shadow is allowed only on things that float above the page: menus, tooltips, dialogs.
- The only gradient in the app is the legend of a value scale, because there it is the data. (State marks use a hard-edged split, not a blend.)
- Motion is limited to the waiting mark: three slots that fill in turn. Nothing slides, bounces or fades in.

## Icons

The icon set is drawn for samplestead and lives in `web/src/brand/icons.tsx`. Every icon is used through `<Icon name="…" />`.

How an icon is drawn:

- 16 by 16 grid, one 1.25 px line, square line ends, mitred corners.
- Straight lines and right angles first. A curve only where the object has one (the sigmoid in Results).
- No fill, except one small solid square where something is "held".
- It shows a lab object or the thing on the page, not a metaphor from office software. Samples is a cryovial, not a flask from a clip-art set. Storage is the box grid. Results is a fitted curve on two axes. Ask is a query prompt, not a speech bubble. Settings is a pair of sliders, not a cog.

Adding one: draw it on the same grid, add its path to `PATHS`, and check it next to its neighbours at 16 px. Never paste an icon from a library, never use an emoji or a text symbol (a test fails on those), never draw an `svg` inline in a page.

## Components

Use what exists before making something new. All of these are plain CSS classes in `web/src/styles.css` plus a few helpers in `web/src/ui.tsx`.

| Need | Use | Not |
|---|---|---|
| A group of records | `card` with a `section-head` (ink rule, title, count) | A card with a shadow or a coloured header |
| A few headline figures | `tiles` (a ruled readout strip) | Separate boxes per number |
| A state | `<Status>` | A pill, a coloured word |
| A sample code | `<a className="code">` | Bold sans text, coloured text |
| A list of short rows | `lines` and `line` | A table with one column |
| A message about the page | `notice` (bar on the left edge) | A banner with an icon and a title |
| A primary action | one `button.primary` per page, in ink | Two primary buttons, a button that is coloured at rest |
| Which item is selected | highlighter fill, ink bar on the left edge, weight 600 | A tinted pill, coloured text |

### Rules for a new component

1. Build it from tokens. No colour, font name, shadow or gradient of its own. `npm test` runs `test/brand.test.ts`, which checks this.
2. Give it both themes by using tokens that have both. Do not write a dark-mode override.
3. State needs a mark and a word. Selection needs the highlighter with ink on it. Focus needs the ink ring.
4. Check it at 420 px wide and in print if it shows records.
5. If it shows data, add a way to read the exact values: a table, a hover line, a CSV.
6. Put it in the table above when it is a new kind of thing.

## Data views

A view is the framed answer the assistant builds, a pinned dashboard item or a result page. They all share one frame: an ink rule on top, the title, the blocks, and a footer that shows the queries behind it. That footer is part of the brand. Do not hide it.

### Freezer box

- Drawn as the box looks from above: rows are letters, columns are numbers, both in micro mono.
- A slot is a square-cornered cell. Empty is the well colour. Held is a sheet with an outline and the short code in mono. Depleted or discarded is dashed with third ink.
- The slots a view is about are highlighted, with an ink outline so they still stand out in a greyscale print.
- A slot you can move into has a dashed outline and takes a light pass of highlighter on hover. The picked slot has an ink ring.
- The line under the grid reads out the slot under the pointer. Keep it: it is how a person checks a position without clicking.

### Plate map

- Wells are circles on the real plate layout (6 to 384).
- Value is the ink ramp, pale for low and black for high. A log scale is said in the legend.
- A well with no value is a dashed empty circle, never the lightest colour.
- The legend shows the lowest and highest value in mono and the name of the measure.

### Lineage

- A tree with right-angled connectors in the outline colour. No boxes around ordinary nodes.
- Each node is code, name, state. The sample in question is highlighted.
- Parent on top, children indented. Do not draw it as a free-form graph with curved edges.

### Charts

The theme is in `web/src/views/chart.ts`. Every chart is drawn through it.

- Axis numbers are micro mono in second ink. Category names are sans. Axis titles carry the unit in brackets.
- Horizontal gridlines only, in the faintest rule. The x axis has a baseline and ticks.
- Bars are thin with square ends. Lines are 1.75 px. Points have a 1.25 px sheet-coloured ring so overlaps stay readable.
- Series differ by **shape as well as colour** on point charts (circle, square, triangle, diamond), so replicates stay readable in greyscale.
- One series is ink and has no legend. Two or more have one legend at the top.
- A fitted curve is a solid line, the measured points sit on top, a derived value such as an IC50 is a dashed rule. The fit table sits directly under the plot and says how the fit was made.
- Every chart can be shown as its table.

### Tables, readouts, timelines

- Table: ink rule under the head, hairlines between rows, numbers right-aligned in mono, codes as links. A dash in second ink for an empty cell.
- Readout strip: label on top, figure in mono, unit after it in sans. One to six figures.
- Timeline: a rule with square ink marks, the date in mono first, then what happened.

## Views built by the assistant

The assistant cannot break this guide, because it never writes markup or style. It writes a small spec that names blocks from a fixed list (table, chart, stats, plate, box, lineage, timeline, record, history, dose response, callout) and binds them to query columns. The app draws each block with the components above. A spec has no field for a colour, a font, a size or an icon, and unknown fields are rejected.

So the rules for the assistant are about the only thing it controls: words and choice of block. They are part of its instructions in `src/server/agent/agent.ts`.

1. Pick the block that matches the question: where is it gives a box, how does it change gives a chart, what happened gives a timeline, one record gives a record.
2. Two or three blocks per view. A view answers one question.
3. Titles and labels in sentence case, naming what is shown. Units in brackets. No emoji or decoration.
4. Colours are assigned by the app in series order. The assistant cannot ask for "red for bad".
5. Never state a number that did not come from a query.

When a new block type is added, it is added to the spec schema, drawn with tokens and listed in the section above. The assistant then gets it for free, already in house style.

## Voice

samplestead talks like a careful colleague at the next bench: plain, specific and brief.

- Say what happened or what to do, in the fewest ordinary words. "4 aliquots created." "Nothing matched."
- Name the thing. "Lock an entry when it is finished", not "Finalize your content".
- No greeting, no praise, no exclamation marks, no apology unless the app lost something.
- An error says what went wrong and what to do next: "Box 1 has 3 free slots, 4 needed"
- Count properly: "1 sample", "2 samples". Never "sample(s)".
- An empty state says why it is empty and, if useful, the next step. One sentence.
- The assistant is "the assistant". It is never given a name, a face or a personality, and its work is described as queries and views, never as magic.
- Buttons are a verb and an object: "Record a thaw", "Order more", "Confirm and save".
- British or American spelling follows the surrounding file. Scientific terms follow the field: µM, IC50, R², −80 °C.

| Instead of | Write |
|---|---|
| Hello, Dana | Today |
| Oops! Something went wrong | The server cannot be reached |
| No data available | Nothing matched. |
| AI-powered insights | Answers are built from queries on your lab's data |
| 4 aliquot(s) created | 4 aliquots created |
| Just looking? | Try it with a demo lab |

## Checking a change

Before a change to the interface goes in:

1. `npm test` passes, including `test/brand.test.ts` (tokens only, neutral neutrals, no banned colours, no stray icons or symbols, shadows and gradients only where allowed, dark theme complete).
2. `npm run build && npm run test:e2e` passes. It also writes screenshots of every page.
3. Look at the screenshots in light and dark. If a screen could be mistaken for any other web app, or if more than a few things on it are yellow, it is not done.
