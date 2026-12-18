# Design

Galleria follows the house style of its siblings (Hangar, Cairn, Cellar);
`src/hygiene.test.ts` enforces the rules that a copy breaks silently.

- **One loud element**: the iron band at the top of a page, dark blue-grey
  in both themes, with the page's verdict in one sentence and its main
  actions. Everything else sits on hairline panels, no shadows.
- **Words for states**: every state colour comes with its word (Healthy,
  Waits for approval, Only in Git). Sentence case, no capitals, no " · ",
  no arrows on links.
- **Store cards**: an arched window for the icon (a letter when there is
  none), the name, who publishes it, one line about it, its version and
  stars; "Installed" in place of the stars when it is.
- **Show before doing**: every write opens a preview: YAML for objects,
  files and a diff for a commit, the dry run for Helm. Secrets never shown.
- **Disabled with a reason**: a control that cannot be used says why, on
  hover and on keyboard focus: your role, the hub missing, the source.
- **The cluster decides**: nothing is required. Each part found adds to the
  screens, and Setup says what each would add.
- **Icons offline**: every mdi icon is bundled (`npm run icons`).
