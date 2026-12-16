# Routes (AppGen)

Use this guide when creating or editing route pages in `src/routes/`.

## Route conventions

- Create routes with `createFileRoute` and keep files focused on page composition.
- Do not edit `src/routeTree.gen.ts` manually (auto-generated).
- **The home route `_protected/index.tsx` is the app's main page.** It ships as a "Welcome…" placeholder and is what the preview opens to (`/`). Build the primary/first page by replacing this file directly — never leave the placeholder, and never put the main page on a separate route while `/` still shows "Welcome…". Rename the matching `Dashboard` entry in `src/components/layout/index.ts` instead of adding a duplicate `/` entry.
- For sidebar pages, add/update the route entry in `src/components/layout/index.ts` so nav and breadcrumbs stay in sync.
- Keep user-facing copy plain and short. AppGen users are non-technical.

## Maintainability rules

- Do not hardcode tenant-specific values (repo names, IDs, account names, URLs) directly in UI text or API calls. If the user provides a URL or repo name as part of their request, put it in a typed constant at the top of the server router file (or better, a `z.url()` procedure input) — never paste it directly into JSX text or hardcode it in two places. UI display labels should derive from the same source, not be re-typed.
- For tRPC procedure calls in routes: follow the `useTRPC` + `queryOptions`/`mutationOptions` pattern. See [`/base/src/integrations/trpc/AGENTS.md`](/base/src/integrations/trpc/AGENTS.md) for the required usage (base-owned; read on demand).
- Prefer existing hooks/services first (the platform hooks in `src/hooks/` and shared services under `@/services/*` already cover auth, connectors, workflows, chat); avoid adding duplicate fetch logic in route files.
- If a page repeats card/row/section markup, use a typed config array or small reusable component.
- Every data page must explicitly handle loading, empty, success, and error states.
- Keep route files readable; split large pages into local view components/hooks when needed.

## Feature handoff notes (required)

When you add a new feature route, append a short subsection here with:

1. Goal and user-visible behavior.
2. Data flow (UI -> hook/service -> API/DB).
3. Inputs/configuration (route params, constants, env, IDs).
4. Constraints or known limitations.
5. Validation commands run (`bun run check`, `bun run build`, `bun run test`).

**Definition of done:** The feature is not complete until the Feature notes subsection below is updated with actual content (not the placeholder line). Writing "Let me update the AGENTS" without then editing this file does not count.

## Feature notes

### Projects list — `_protected/index.tsx`

1. **Goal**: Shows all LED retrofit/lighting projects in a table with status badges and summary metric cards. Clicking a row opens a quick overview modal with "Open quote" and "Close" buttons.
2. **Data flow**: `useCapabilities()` gates DB queries → `getDashboardStats()` server fn → `useQuery(["dashboard"])` → renders KPI cards + table + recent files card.
3. **Inputs**: No route params. Reads from `projects`, `quotes`, `line_items`, `pricing_settings`, `approvals`, `files` tables. Enriches each project with `computeQuote()` net/deposit.
4. **Constraints**: Requires `databaseEnabled` capability. Shows empty state when no rows. Filter pills: All, Mine, Turnkey, Labor-only, Needs action.
5. **Validation**: `bun run build` ✓, `bun run check` ✓.
6. **Fix — long project name/scope text overflowed the row and forced horizontal scroll on the whole table** (reported: "wrap too long text"). Root cause: `TableCell` (shadcn base component) defaults to `whitespace-nowrap` on every cell, so a project with a long `scope` string (e.g. a multi-fixture-type retrofit description) rendered as one unbroken line, pushing the "Project" cell — and therefore the whole table — wider than the viewport, requiring horizontal scrolling just to read one row's text. **Fix**: the Project cell now overrides with `whitespace-normal align-top max-w-[420px]`, and the location/scope line wraps its text in a `<span>` (map-pin icon kept as a fixed-size, non-shrinking icon via `shrink-0`) so long descriptions wrap onto multiple lines within a capped-width cell instead of stretching the table. No other columns changed (they're short, fixed-format values that are fine staying on one line).
7. **Validation**: `bun run build` ✓.
8. **Added the Drafts card** (unfinished New Project forms — full detail in entry #50 of the `new-quote.tsx` section below). `DraftsCard` renders between the KPI grid and the filter pills, backed by `listDrafts()`/`deleteDraft()` from `@/services/db/draftService` on query key `["project-drafts"]`. It is **owner-scoped and returns null when the user has no drafts**, so this page is unchanged for anyone not using the feature. Drafts are intentionally NOT rows in the projects table, the KPI counts or the CSV export — they live in their own `project_drafts` table (see entry #50 for why `projects.status = "draft"` was rejected). Also added a local `fmtAgo()` relative-time helper; there was no shared one in `src/lib/`.
9. **Validation**: see entry #51 in the `new-quote.tsx` section (build, migration, lint, tests and a full browser run of the create → resume → finish → discard cycle).

10. **"Ask Lumen AI" on the dashboard** (`@/components/lumen/dashboard-chat`). A floating button (same look as the quote page's) opens a right-side panel (a full-width drawer under the header on phones) with a searchable project picker. It is `LumenChatPanel` with an adapter that calls `askLumen` (the `/lumen/$projectId` Q&A) and uses the existing `{surface:"proposal", quoteId}` history, so the conversation is the same one the quote and Lumen pages show. Questions only: `canEdit: false`, and the composer note sends people to the quote page to review or apply changes. **The panel is keyed by quote id**, so switching projects unmounts the old conversation; a reply still in flight is saved to its own project's history and never appears in the new one. `getDashboardStats` now returns `quoteId`/`quoteNumber` per project; a project with no quote is listed but can't be picked. `getLumenStatus` reports whether the AI key is set, so the panel says "Lumen AI isn't available" instead of saving the canned no-key reply into history. **Both the button and the panel go through `BodyPortal`**: the page root's `page-enter` animation leaves a transform behind, which turns it into the containing block for `position: fixed` children, so without the portal the "fixed" button scrolled with the page. Chat state is local, so the URL, search, filters and pagination don't change. Validation: `bun run check` ✓, `bun run test` 1822/1822 ✓, `bun run build` ✓. Browser check, 23 steps, all passing: desktop panel at 440px with the dashboard still visible; the picker filters by name, customer and quote number; an existing 4-message conversation loads; a live AI reply is saved; switching projects mid-reply shows only the new project's 2 messages, and the late reply went to the original project; URL, search and table rows are unchanged after closing; history survives a reload; Esc closes the panel; on a 390px screen the drawer spans the full width below the header with no sideways scrolling; no page errors. The QA messages were deleted afterwards.

11. **The dashboard Lumen chat is general research now. This supersedes #10's project-picker design.** It opens straight into a working chat ("What would you like to explore?") with no project required. Server side is `@/services/ai/lumenResearch`, which has its own prompt (`buildResearchSystemPrompt`). That prompt is general: lighting, incentives, estimating, brainstorming. It says when no project is attached and is read-only. It is NOT `lumen_chat`, which assumes "this specific quote". History lives in new tables `research_conversations` / `research_messages` (migration `0040`), never `lumen_messages`, so quote and costing chats can't be read or changed from here; a test checks the file never mentions that table. Each conversation is scoped by `owner_key` (`@/server/researchOwner`): the workspace email, or a hash of the session token when the platform can't name the person. It is never a shared "unknown" bucket. `requireResearchOwner` is registered as a gate in `actionGates.test.ts` and checked to call `requireViewer`. Both `project_id` columns are `on delete set null`, so deleting a project never fails on a research chat.
    - **Project context is explicit only.** Either "Add project context" (`setResearchProject`), or a mention resolved by `@/lib/projectMention`: a quote number on its own, or a full name together with a word like project/quote/job (or the name in quotes). A topic that happens to share a project's name ("power and light design") never attaches. Equal matches, and any partial-word match, come back as a "which one?" message with clickable choices (`research_messages.candidates`). Picking one attaches it and answers the original question. Dashboard filters and recently viewed projects are never read.
    - **Removing context = a new conversation** (`startResearchConversation`). Continuing the old one would leave the project's figures in earlier answers the model still reads.
    - **Web search** is Anthropic's server-side `web_search_20250305`. If the call fails, Lumen retries without it and the prompt makes it say live information can't be verified. Shown sources are only what the search returned (`extractSources`). `sanitizeReply` removes a hand-written "Sources" section and any link in the answer that no search returned, because in testing the model wrote its own list of links.
    - **Validation**: `bun run check` ✓, `bun run test` 1846/1846 ✓ (+25: `projectMention.test.ts`, `lumenResearch.test.ts`), `bun run build` ✓. The build failed once with `[import-protection] Import denied … Importer: src/services/db/sheetWriteService.ts`, a file this change doesn't touch; three rebuilds right after all passed. Browser check, all 24 steps passing: the input is ready on open; a `?q=` filter attaches nothing; the LED-retrofit question got a ~2,000-character answer; a follow-up referred back to the earlier list; "Greenfield LED Upgrade project" offered 3 choices and attached nothing until one was picked; picking Q-00021 showed the context tag and answered about it; "New conversation" and the remove-context ✕ both cleared it; "Q-00018" attached on its own; web search returned real source links; the conversation survived a refresh; a second user saw an empty chat; the phone drawer works; no page errors. `lumen_messages` was unchanged (22 rows) and the QA conversations were deleted. **Not tested in the browser**: a workspace with zero projects, because this workspace has projects. The general path never reads projects except to resolve a mention.

12. **Numerical consistency in Lumen's commentary** (`@/lib/lumenNumericRules`). Reported: an answer calculated $4,320 correctly, then called it "within $5,000–$15,000", and compared a 9 kW / 4,000 h scenario against an earlier 20 kW / 5,000 h one as if the inputs were the same. `NUMERIC_CONSISTENCY_RULES` tells Lumen to: check range claims against the actual boundaries; compare scenarios only like-for-like, either saying which inputs changed or converting to a common unit first (per kW, per hour, per fixture); say plainly when a result differs from an earlier estimate instead of calling it consistent; and correct the commentary rather than the calculation. It is one constant used by both prompts: the dashboard research prompt, and the project Q&A prompt via `buildSystemPrompt`. `projectFactsBlock` strips it so the research prompt doesn't include it twice. It lives in `src/lib` because `lumenResearch.ts` is imported by the browser. Validation: 3 new tests in `lumenResearch.test.ts`. The reported conversation was replayed 3 times against the live model: every run kept 9 × 4,000 × $0.12 = $4,320, called it **below** the range, and named both changed inputs. One run also compared on a per-kW basis ($480 vs $600 per kW per year).

13. **Correct arithmetic is preserved; wrong arithmetic is corrected** (`@/lib/arithmeticCheck`). The rules from #12 now say to recompute each figure from its own inputs, keep correct calculations exactly as written, and correct wrong ones explicitly (earlier ones included), updating every statement that relied on them. **Prompt wording alone failed**: given an earlier wrong answer (20 × 5,000 × 0.12 = $1,200), the model answered the follow-up with 9 × 4,000 × 0.12 = $432, matching its own mistake. A system-prompt note listing the error didn't fix it either. So the server now checks written `a × b × … = d` and `a ÷ b = d` calculations itself (allowing 1% for rounding), in both `askLumen` and the research chat:
    - `annotateHistory` appends a "[Verification: … = 12,000, not 1,200]" note to each wrong earlier message **in what is sent to the model only**. Saved history is never changed.
    - `arithmeticCorrectionNote` states the verified errors in the system prompt.
    - A new reply with a wrong calculation is regenerated once, with the errors listed. The retry is used only if it has fewer errors.
    - Reply text is never patched by code. Lumen makes the correction in words, so the explanation changes along with the number.

    Validation: 12 tests in `arithmeticCheck.test.ts`, plus updated `lumenResearch.test.ts`. Suite 1860/1860, `bun run check` ✓, `bun run build` ✓. Live, 3 runs per case: with a **correct** earlier answer, every run kept $12,000, gave $4,320, and called it below the range. With a **wrong** earlier answer, every run gave $4,320 and used the corrected $12,000 (the old flow repeated $432 every time); 2 of 3 runs said outright that the earlier figure was wrong. **Known limit**: the check covers written calculations, not wording. One run still mis-described the comparison (it said "higher", and that $480/kW was better than $600/kW).

14. **Acceptance-test fixes: missing inputs, current research, ambiguous project switch.**
    - **Missing inputs** (`@/lib/groundingCheck`). Checked in the research chat's reply loop, which now allows up to 2 regenerations (one was not always enough):
      - an unlabelled payback figure when there is no cost (the user gave none and no project is attached);
      - hours per day turned into annual hours when the user never gave operating days and the reply didn't label its assumed day count;
      - a stated range collapsed to a midpoint;
      - verdicts like "worthwhile" or "won't justify" without a cost.

      `preflightNote` names these gaps **before** generating, because catching them afterwards alone wasn't reliable (the retry repeated "≈2,920 h/yr"). A clearly labelled what-if ("for example, if the cost were $5,000…") is allowed, per "label any illustrative assumptions".
    - **Current research**:
      - The prompt carries today's date and says older program years are historical.
      - `needsLiveSearch` forces `tool_choice: web_search` for current incentive/rate questions.
      - A "verified/current/searched" claim with no search behind the reply is flagged.
      - A deadline that is already past (relative to today) and not called passed is flagged.
      - Sources are ordered official first (the utility's own site, then .gov).
    - **Project switch**. The resolver already asked; the defect was that clicking a choice left no record, so the transcript looked like Lumen had picked Q-00021 itself. `setResearchProject({answerLastQuestion})` now only accepts a project the last "which one?" message offered, and records the choice as the user's own message ("Use … (Q-00020) for …"). "switch to / change to / attach / open X" now counts as a project request, so it is asked about rather than ignored.
    - **Validation**: +34 tests (`groundingCheck.test.ts`, `projectMention.test.ts`, `lumenResearch.test.ts`), suite 1894/1894, `bun run check` ✓, `bun run build` ✓. Live, through the real UI:
      - case 1 passed 3 of 3 runs plus the final full run; replies gave $21.60–$27 per fixture and $2,160–$2,700 for 100 fixtures, said a cost is needed, and labelled any day count;
      - case 2: official comed.com source first, 2026 program details, no offer to search later, no passed deadline presented as current;
      - case 3: three choices shown, context unchanged and no summary until a pick, the pick recorded and Q-00020 summarised.

### Quote document — `_protected/quote.$projectId.tsx`

1. **Goal**: Full printable quote document for a project. Includes action bar (Edit, Download PDF, Send, Flag, Save for Later), fixture schedule table, totals, energy savings chart, terms, and internal notes with margin readout.
2. **Data flow**: `getQuotePageData({ data: projectId })` → server fn fetches project + quote + line items + settings + computes summary → renders document. Edit mode persists via `updateLineItem`, `updateQuote`, `updateProject`.
3. **Inputs**: `$projectId` route param (number). Must have an associated quote row.
4. **Constraints**: Live recalculation in edit mode uses `computeQuote()` on client. The in-app "Scope of Work" narrative (`buildScopeText()`) + Fixture count/Load reduction/Project model stats is now also rendered in the generated PDF (both "full" and "summary" kinds), placed right after the Project Information block, so the on-screen view and the downloaded PDF always show the same scope narrative. The short editable "Scope" field (`project.scope`) still appears separately in Project Information on both.
5. **Bug fix — Energy Savings section missing on labor-only quotes**: the "Energy Savings & Incentives" section (bar chart + kW/kWh/bill-savings/payback stat cards) was gated on `isTurnkey && summary.wattsReduced > 0` in both the on-screen render (was line ~3462) and the PDF generator (`buildQuotePdf`, was line ~3079). `wattsReduced` is computed in `computeQuote()` (`src/lib/pricing.ts`) purely from each line item's `wattsBefore`/`wattsAfter` × qty and does **not** depend on `project.model` — only `materials`, `incentive`, and `bonus` are legitimately zeroed for labor-only jobs. So any labor-only retrofit with real wattage-reduction data on its fixtures was incorrectly hidden from the energy-savings story entirely, even though the physical kW/kWh/bill-savings numbers were valid. Fixed by changing both gates to just `summary.wattsReduced > 0` — the incentive-specific dollar footnote inside the section (both on-screen and PDF) was already independently gated on `summary.incentive > 0`, so labor-only quotes now show the chart/stat cards (with Simple Payback effectively "gross of incentives" since incentive is $0) but never show a fabricated incentive/bonus figure.
6. **Validation**: `bun run build` ✓.
7. **Fix — silently-missing Energy Savings section replaced with an explicit placeholder** (reported on `Q-00002`, built from `UW.xlsx`, a lamp-relamping-style job whose single "Flood Lamp" fixture row has no before/after wattage). The section was still gated on `summary.wattsReduced > 0` with no `else` — for a quote with real fixture rows but no usable wattage data, it just silently disappeared, which reads as a bug to anyone viewing/receiving the quote rather than an intentional "not applicable" state. **Fix**: added `EnergySavingsPlaceholder` (on-screen, right after `EnergySavingsSection` in the component file) and a matching `else if` branch in `buildQuotePdf()` (both "full" PDF and on-screen doc) — shown whenever `wattsReduced === 0` **and** the quote has at least one `kind === "fixture"` line item (an all-equipment/service quote with zero fixture rows, e.g. a holiday-lighting job, still omits the section entirely since energy savings isn't a relevant concept there at all). The placeholder is a plain, dashed-border info box reading "Not applicable for this scope" plus one sentence explaining that before/after wattage data wasn't available for these fixtures — deliberately worded so the client reading the quote understands this is expected, not missing/broken content.
8. **Validation**: `bun run build` ✓, `bun run test` (152/157 pass; same 5 pre-existing unrelated router-mock failures as baseline) ✓. Manually re-verified against the real `Q-00002` quote data (`UW.xlsx`'s "Flood Lamp" fixture, `wattsBefore`/`wattsAfter` both null → `wattsReduced === 0`): placeholder now renders on-screen and in the downloaded PDF instead of the section disappearing.
9. **Bug fix — AI-generated `**bold**` markdown showing as literal asterisks** (reported on `Q-00002`'s Internal Notes, e.g. `**High Volume Exterior Pole Work:**`). Root cause: `quote_content`'s `internalNotes`/`termsText` prompts ask for labeled bullet points, and Claude naturally bolds the leading label (`**Label:** description`) — but both were rendered as raw, un-parsed strings (`InternalNotesSection` used a plain `<p>`, `TermsSection` used a plain `<span>` per numbered clause), so the markdown syntax printed literally instead of rendering bold. **Fix**: both now render through the existing `ChatMarkdown` component (already used correctly elsewhere in this file for the Lumen chat panel and the Insights headline — same reusable pattern, just not applied here yet). Extracted the notes JSON/Postgres-array-literal unwrapping logic (previously duplicated in two places — the read-mode display IIFE and the edit-mode textarea seed IIFE) into one shared `resolveNotesText()` helper. The downloaded PDF's Terms & Conditions section (`buildQuotePdf`) can't render bold with jsPDF's plain `pdf.text()`, so instead it strips any stray `**` markers before printing — degrades to plain unbolded text rather than showing literal asterisks (Internal Notes are intentionally never printed to the client-facing PDF at all, so no PDF-side notes fix was needed). Checked the rest of the page for the same class of bug: the Insights panel's `headline` already used `ChatMarkdown` correctly; its `detail` field and the Scope of Work section are both hardcoded plain-text templates (`quoteAnalyzer.ts`, `buildScopeText()`) that never contain `**`, so they were left as-is.
10. **Validation**: `bun run build` ✓, `bun run test` (152/157 pass; same pre-existing unrelated failures) ✓. Confirmed no other on-screen or PDF spot in this file renders raw AI-authored markdown text without going through `ChatMarkdown` (notes/terms) or a stray-marker strip (PDF terms).
11. **Fix — Equipment & Special Items table misaligned in edit mode when a row has an itemized cost breakdown** (reported on `Q-00002`'s "Equipment Lift Rental" / "Pole Replacement"-style rows). In edit mode, every equipment row's Unit Price cell shows a boxed `<Input>` (via `EditableNumber` — a `flex items-center gap-0.5` row with a `$` prefix span + a fixed `h-7 w-24` input) EXCEPT a row with a breakdown, whose Unit Price is derived (read-only, computed as the sum of its sub-costs) and was rendered as a plain right-aligned `<span>` — a different DOM structure that visually sat flush against the cell's right edge instead of lining up with every other row's boxed input, making the column look broken/misaligned specifically while editing. **Fix**: the derived-value case now only diverges from `EditableNumber` in **view mode** (still a plain `fmtCurrency` span, unchanged); in **edit mode** it renders the exact same `flex items-center gap-0.5` + `$` prefix + `h-7 w-24 px-2 text-xs` box structure as a real input, just styled as a non-interactive muted "chip" (`bg-muted/50`, transparent border, no `<input>` element) with the same tooltip explaining it's computed from the breakdown below — so the column lines up correctly for every row regardless of whether that row's price is manually editable or derived.
12. **Validation**: `bun run build` ✓, `bun run test` (152/157 pass; same pre-existing unrelated failures) ✓. Note: could not verify visually via the browser in this sandbox (the dev server's auth session redirected to `/sign-in` on interaction, no test credentials available) — verified by direct code/structure comparison against `EditableNumber`'s own edit-mode markup (same wrapper classes, same box dimensions) to guarantee pixel-identical layout.
13. **Bug fix — whole Unit Price column left-shifted relative to its header/Qty/Line Total in edit mode** (reported: "Unit Price column is not aligned"). `EditableNumber` (the reusable price editor) wraps its `$` prefix + `<Input>` in a `<div className="flex items-center gap-0.5">` — a block-level flex container that stretches to fill the table cell, but with no `justify-content` set its children (the `$`/input) sat at the container's **left** edge; the parent `<td>`'s `text-right` has no effect on a block child, only on inline content. Qty/Line Total cells render plain text (inline), so they aligned fine — only the boxed price input(s) drifted left. **Fix**: added `justify-end` to that flex wrapper in both `EditableNumber` (line ~512) and its "computed from breakdown" chip twin (the read-only muted box used for rows like Lift Rental, ~line 2031) so every row's price box now right-aligns under the "Unit Price" header like every other column.
14. **Validation**: `bun run build` ✓.
15. **Bug fix — Terms & Conditions numbered clauses shredded into bogus extra items in read mode** (reported with a screenshot: clause 4's "...$2,000,000. Certificate of Insurance..." rendered as "4. ...$2,000," / "5. 0" / "6. 0" / "0. Certificate...", renumbering every clause after it). Root cause in `TermsSection`'s read-mode list builder: `editedTerms.split(/(?=\d+\.\s)/)` split the raw string before **any** occurrence of "digits + period + space", with no requirement that it be an actual clause boundary — a dollar figure like `$2,000,000. ` matches that same pattern mid-sentence, so it got treated as a fake new numbered item. (Edit mode is unaffected — it's a plain `<Textarea>` bound directly to the raw string, no parsing.) Clauses are stored separated by a blank line (see `DEFAULT_TERMS`), so **Fix**: changed the split regex to `/\n+(?=\d+\.\s)/` — only splits at a line break immediately followed by a numbered clause, leaving digit-dot-space sequences embedded mid-sentence (dollar amounts, etc.) untouched. Verified with a standalone script reproducing the exact reported clause text: all 5 sample clauses (including the `$2,000,000.` one) now split into exactly 5 correctly-numbered items.
16. **Validation**: `bun run build` ✓. Reproduced the exact failing input from the bug report in a Node script and confirmed the new regex no longer fragments it.
17. **Bug fix — "Equipment & Special Items" rows (e.g. utility rebate, bonus incentive, material cost deduction, Lift Rental) missing entirely from the downloaded "Full quote PDF"** (reported: "this is not coming in full pdf", screenshot of the on-screen table). Root cause: `buildQuotePdf()` never had an itemized equipment loop at all — it only lists `kind === "fixture"` rows in the "Fixture Schedule & Cost Breakdown" table, then folds every equipment-kind line item's total into a single netted "Equipment & Recycling" number in the Totals section (the dollar math there was always correct; only the per-row detail was invisible). **Fix**: added a new "Equipment & Special Items" section to `buildQuotePdf` (full PDF only, right after the fixture table, before Totals) that mirrors the on-screen table — Description/Qty/Unit Price/Line Total per row, using the same `summary.lineCalcs` entries the screen uses, plus a rendered itemized cost breakdown line (label: amount pairs, e.g. Week/Delivery/Pickup/Fuel/Floor Protection/Misc) for rows with a non-null `equipmentBreakdown`, matching the on-screen sub-row. Uses a thin bottom divider between rows (no zebra striping) to match the on-screen `border-b` style rather than the fixture table's alternating fill.
18. **Validation**: `bun run build` ✓, `bunx biome check` on this file shows only pre-existing unrelated warnings (no new issues introduced by this change).
19. **Bug fix — Terms & Conditions text visibly changes the instant "Edit" is clicked** (reported on `/quote/15`: the on-screen clause text differed before vs. immediately after pressing Edit). Root cause: `TermsSection` was the only document section in this file whose **read (non-editing) mode** rendered the mutable edit buffer (`editedTerms`, from `useEdit()`) instead of the actual saved value — every sibling section (`ProjectInfoSection`, `QuoteHeaderSection`, `InternalNotesSection`) correctly reads `project`/`quote` in view mode and only switches to its `edited*` buffer while `editing` is true. `editedTerms` itself starts as the hardcoded `DEFAULT_TERMS` boilerplate (`useState(DEFAULT_TERMS)`) and is only ever overwritten inside `startEdit()` (`setEditedTerms(data.quote.termsText ?? DEFAULT_TERMS)`), i.e. exactly when the Edit button is clicked — so any quote with real, customized `termsText` showed the generic boilerplate in view mode, then "popped" to the real saved clauses the moment Edit ran `startEdit()`, reading as the text changing on click. **Fix**: `TermsSection` now takes an explicit `termsText` prop (`quote.termsText`, passed from the call site where `quote` is already in scope) and renders that (falling back to `DEFAULT_TERMS` only if null) in view mode; edit mode is unchanged and still uses the `editedTerms` buffer/textarea. Audited every other `edited*` field in this file (`editedQuote.notes/validUntil/estimatorName`, `editedProject.*`, `editedItems`) for the same "read mode bound to the buffer instead of saved data" pattern — confirmed `TermsSection` was the only offender; all others already read from `project`/`quote`/`data.lineItems` in view mode.
20. **Validation**: `bun run build` ✓, `bunx biome check` on this file shows only pre-existing unrelated warnings (no new issues introduced).
21. **Bug fix — "Scope of Work" stat row showed a Fixture count of 0 in view mode, correct only after clicking Edit** (reported: "some data in quote show 0 or default value, but when i edit it, it shows correct value"). Root cause: `ScopeSection`'s "Fixture count" stat computed `fixtureQty` directly from `useEdit().editedItems` with no fallback — `editedItems` is the page's edit-buffer state, initialized to `[]` and populated with real line items only inside `startEdit()` (the Edit button handler). So on page load / in view mode `editedItems` was still empty, always rendering "0", and the instant Edit was clicked `startEdit()` populated it and the true count appeared — exactly matching the reported symptom. Every sibling section (`FixtureSection`, etc.) already avoided this by reading a page-level `activeItems = editing ? editedItems : data.lineItems` value instead of the raw buffer; `ScopeSection` was the one section that skipped that guard and wasn't even passed the real fetched items. **Fix**: added an `activeItems: LineItem[]` prop to `ScopeSection`, wired from the same `activeItems` value already computed at the call site (`quote.$projectId.tsx`), and computed `fixtureQty` from that prop instead of the unguarded edit buffer.
22. **Validation**: `bun run build` ✓.
23. **Bug fix — editing any line item's Qty (or any numeric field) broke the on-screen "Fixture count"/"Load reduction" stats into huge overlapping garbled numbers** (reported with a screenshot showing values like "1,314,126,312,235,561,278,014,146..."). Root cause: `updateItemNumeric` (the shared setter every numeric `<Input>`/`EditableNumber` field in the fixture/equipment table calls) unconditionally wrote `String(val)` into `editedItems` instead of the real `number` — so the instant a user edited Qty (or labor/material/recycling/unit price), that field silently flipped from a number to a string in the edit buffer. Several `.reduce((s, li) => s + li.qty, 0)` call sites in this file (the "Fixture count" stat, the PDF fixture-count reducer, the full-document render, and the save handler's recomputed fixture count) then summed with plain `+`, which is JS string concatenation the moment any operand is a string — producing the garbled multi-hundred-digit "number" that overflowed its stat card and visually overlapped the neighboring card. `computeQuote()` (`src/lib/pricing.ts`) was not numerically corrupted since its `qty` uses are all multiplications (which coerce to numbers), but its `qty` handling wasn't defensively coerced like every other numeric field there either. **Fix**: (a) `updateItemNumeric` now stores `val` as-is (no `String()` cast) — the actual root cause; (b) hardened all four `+`-reduce call sites to `s + Number(li.qty ?? 0)` as defense in depth against any other path (e.g. future Lumen AI proposal ops) that might store a stringified numeric field; (c) the save handler's `updateLineItem` payload now sends `qty: Number(item.qty)` instead of the raw (possibly-string) buffer value to the `integer` DB column; (d) `pricing.ts`'s `CalcLineItem.qty` type widened to `string | number` (matching how every other numeric field there is already typed) and its read now goes through the existing `n()` coercion helper instead of a bare `?? 0`, for consistency and future-proofing.
24. **Validation**: `bun run build` ✓, `bun run test` (152/157 pass; same 5 pre-existing unrelated router-mock failures as baseline) ✓.
25. **Follow-up verification — "Load reduction"/"Energy Savings & Incentives" also looked wrong in the same bug report** (a second screenshot from the same session showed "Connected Load Reduced: 2422.2 kW" / "Bill Savings/Yr: $1,239,398.46" — both far larger than plausible for this project). Investigated by pulling the real `line_items`/`pricing_settings` rows directly from the DB for project 1 and hand-computing `computeQuote()`'s formulas offline: the correct reduction for this project's real data is **27.5 kW** (not 2422 kW), confirming the on-screen figure was wrong at the time of the screenshot too. However, this stat is driven entirely by `summary.wattsReduced` from `computeQuote()`, which only ever multiplies (never `+`-reduces) `qty` against `wattsBefore`/`wattsAfter` — so it could not have been corrupted by the same string-concatenation mechanism as item #23's Fixture count bug (multiplication safely coerces a stringified `qty`). Reproduced live in the browser instead: loaded `/quote/1` (confirmed correct baseline, 27.5 kW), entered Edit mode, and edited five different numeric fields (qty and cost-per fields) one at a time, checking the stat cards after every single edit — every result stayed perfectly proportional and correct (e.g. +5 qty on a 33W-reduction fixture → 27.5 → 27.7 kW, matching hand math exactly; Fixture count incremented by exactly the qty delta each time). No compounding, doubling, or runaway growth occurred with the current code. **Conclusion**: this was very likely the same live bug as item #23, just a second visible symptom of the identical root cause captured in the same pre-fix browser session (before `updateItemNumeric`'s `String(val)` cast was removed) rather than a second, still-open bug — the fix in item #23 (plus the defensive `Number()` coercions) resolves it, and interactive re-testing after that fix could not reproduce any inflated Energy Savings figures under any single- or multi-field edit sequence tried.
26. **Validation**: Live interactive re-test via the running dev server (`/quote/1`): baseline view-mode figures cross-checked against a direct DB read (27.5 kW / 58% / 1,141 fixtures, matching hand-computed totals exactly); edited 5 different numeric fields across 5 different rows in one edit session, confirming linear/correct recalculation after every single edit with no explosion. No data was saved during testing (cancelled out of edit mode; DB re-verified unchanged afterward, `qty=13` still on line item 1).
27. **Bug fix — "Existing Fixture" text visually overlapping/merging into the "LED Retrofit" column in the downloaded Full quote PDF** (reported with a screenshot showing garbled, stacked-looking text on several fixture rows, e.g. long descriptions ending in a parenthetical spec like "(2×F28T5)"). Root cause: the fixture table (and the equipment table) fit each cell's text with `pdf.splitTextToSize(text, maxWidth)[0]` — jsPDF's word-wrap only breaks lines at spaces, so any single unbroken "word" (a long hyphenated spec fragment, part number/SKU, or a multi-clause phrase with no space near the wrap boundary) that is itself wider than the column's nominal `maxWidth` gets placed on its own oversized line rather than being cut — the returned first line's *actual rendered width* could therefore exceed the intended column width with no ellipsis or other signal, bleeding into the very next column's fixed x-position and reading as overlapping/interleaved text. **Fix**: replaced all 3 `splitTextToSize(...)[0]` call sites (fixture Existing Fixture + LED Retrofit columns, equipment Description column) with a new `fitText(text, maxWidth)` helper that measures the string with `pdf.getTextWidth()` at the current font/size and, if it doesn't fit, trims character-by-character (not just at word boundaries) until `text + "…"` fits within `maxWidth` — this guarantees the rendered width can never exceed its column's allotted space regardless of how the text is structured, and now shows a visible "…" truncation indicator instead of a silent/overflowing cut. Column budgets were also tightened slightly (50→48mm, 40→38mm, `col-82`→`col-84`) to keep a small buffer between the ellipsis and the next column.
28. **Validation**: `bun run build` ✓. Verified the new `fitText` helper directly with a standalone jsPDF script using both normal descriptions and deliberately pathological long-unbroken-token strings (e.g. a 90-character single "word" with no spaces): confirmed the measured rendered width of the returned text never exceeds the requested column budget in any case, while short/normal descriptions render unchanged (byte-identical to before). Could not visually re-render the exact originally-reported PDF in this sandbox (the project/line-item data referenced in the bug report was not present in this session's database), so verification was done at the text-measurement level against the exact same jsPDF APIs and column widths the real code uses, rather than a pixel-diff of the reported screenshot.

### Lumen chat edit proposals — `LumenChatPanel` in `_protected/quote.$projectId.tsx` + `src/services/ai/lumenProposer.ts`

1. **Goal**: The embedded Lumen chat panel lets users type edit instructions (e.g. "Remove the row with Fluor Cove light") that get staged as reviewable ops instead of applying instantly. Previously, whenever Claude returned a bare op object (e.g. `{"type":"remove_line",...}`) instead of the required `{"type":"proposal","summary":...,"ops":[...]}` envelope, the code misclassified it as a plain answer — the raw JSON was shown verbatim in the chat bubble and the edit was silently never staged/applied.
2. **Data flow**: `LumenChatPanel.send()` → `askLumenProposer()` server fn → Anthropic call → response classified into `{type:"answer"}` or `{type:"proposal", ops}` → proposal saved via `savePendingBatch()` → shown in `PendingChangesBanner` → user clicks "Accept all" → `applyAllProposals()` writes to `line_items`/`quotes` and clears staging.
3. **Fix** (`src/services/ai/lumenProposer.ts`): replaced the old "direct parse → greedy regex → raw-text fallback" chain with `extractJsonObjects()`, a brace-depth scanner that recovers every balanced top-level JSON object in the response — this correctly handles a clean proposal envelope, a bare single op, several bare ops emitted back-to-back (one per row), and duplicated/repeated JSON in one completion (previously the greedy `/\{[\s\S]*\}/` regex would span across a duplicate and fail to parse at all). Bare op(s) with no envelope are now auto-wrapped into a proposal via `autoSummary()`. All ops are then run through `validateAndRepairOps()`, which: coerces stringified numbers, rejects unknown `field` values, blocks `materialCostPer` edits on labor-only quotes, dedupes identical ops, and — critically — resolves each op's `lineItemId` against the quote's real line items, falling back to fuzzy description matching (`findBestMatchingItem()`, Jaccard token overlap ≥ 0.34) when the model's id is missing or hallucinated, so "Fluor Cove light" still resolves to the real "FLUORESCENT COVE LIGHT" row. If no ops survive validation, the response becomes a helpful "answer" listing the current fixture schedule instead of silently doing nothing. The system prompt (`promptConfigService.ts` `lumen_proposer` default) was also reworded to make the envelope-vs-op distinction explicit with an example, as defense in depth. The client-side bubble renderer (`describeAssistantContent()` in `quote.$projectId.tsx`) is a last-resort safety net that turns any raw op JSON that still slips through (e.g. pre-fix history rows) into a one-line plain-English description instead of ever showing `{"type":"remove_line",...}` to the user.
4. **Constraints**: Fuzzy match only kicks in when the model-supplied id doesn't exist on the quote; a valid id is always trusted as-is. Multiple ops per instruction (e.g. "raise labor 10% on all fixtures") are fully supported — `ops` is always an array end-to-end.
5. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/lumenProposer.test.ts` (27 tests covering bare-op recovery, duplicate-JSON recovery, fuzzy id repair, dedup, labor-only guardrails, malformed ops) ✓.

### New Project form — `_protected/new-quote.tsx` (formerly "New Quote wizard")

1. **Goal**: Multi-step guided intake (template → model → file → Lumen AI chat → build). Creates project + quote + line items in one transaction via `buildQuoteFromWizard()`, then redirects to the new quote.
2. **Data flow**: Step 1 collects template/model/file. Step 2 calls `parseAuditFile()` (AI or canned fallback) and presents a Lumen chat-style confirmation. "Build it" calls `buildQuoteFromWizard()` and navigates to the new quote.
3. **Inputs**: No route params. File upload base64-encoded client-side.
4. **Constraints**: Falls back to canned sample data if `AIS_ANTHROPIC_API_KEY` not configured. Mock OneDrive list always uses fallback parser (it sends fake `btoa("mock")` bytes regardless of key status, so selecting an OneDrive item always produces demo data by design — this is a hardcoded demo-only picker, not a real integration). The wizard's dropzone is a **separate, self-contained upload** — it does not read from or write to the `/audits` file table until the very end of a successful build (`buildQuoteFromWizard()` inserts a brand-new `files` row from whatever was dropped in-session). There is no "pick an existing file already uploaded on `/audits`" step; a file must be (re-)dropped into the wizard itself to be parsed.
5. **Bug fix — quotes silently missing the ROI/Energy Savings section**: root-caused as two separate bugs. (a) In `quote.$projectId.tsx`, the on-screen `EnergySavingsSection` and the PDF's "Energy Savings & Incentives" block were gated on `isTurnkey && summary.wattsReduced > 0` — but `wattsReduced` (`src/lib/pricing.ts computeQuote()`) is derived purely from each fixture line item's `wattsBefore`/`wattsAfter` × qty and has nothing to do with `project.model`; only the incentive/bonus dollar figures are legitimately turnkey-only. Fixed both gates to just `summary.wattsReduced > 0` (the incentive-specific footnote inside the section was already independently gated on `summary.incentive > 0`), so labor-only quotes with real wattage-reduction data now show the chart/stat cards. (b) The deeper cause for *newly uploaded* quotes: Step 3 "Review fixture line items" never showed or let users edit `wattsBefore`/`wattsAfter` at all — those fields existed only in the `EditableFixture` type, invisible in the table, so a bad/flat AI extraction (e.g. an audit file with no wattage columns) silently produced `wattsReduced = 0` with zero indication to the user before they built the quote. Added a "Watts (before → after)" editable column to the review table (values flow straight into `buildQuoteFromWizard()`'s insert, same as every other column) plus a live "X kW load reduction" readout in the table footer and an amber warning banner ("No load reduction detected...") when every row nets to zero, so users can catch and fix missing wattage data before building instead of discovering an absent ROI section after the fact. Note: the "Summary (1 page)" download (`SummaryDoc`/`kind === "summary"`) intentionally never includes this section by design (compact cover sheet) — only the "Full quote PDF" and the on-screen document show it.
6. **Bug fix — intermittent, mislabeled "Demo mode — no AI key configured" during Step 2 audit parsing** (`src/services/ai/auditParser.ts`): a real `AIS_ANTHROPIC_API_KEY` was configured, so parsing sometimes succeeded and sometimes silently fell back to canned sample data with a message that (falsely) blamed a missing key. Root causes, all inside one overly broad `catch` that mapped every failure to the same `isDemo: true` canned result: (a) a fragile single-regex markdown-fence strip (`rawText.replace(/^```(?:json)?\n?/m, ...)`) that threw on `JSON.parse` whenever Claude added any preamble/trailing commentary or double-fenced its reply — the exact class of bug already fixed in the sibling `lumenProposer.ts` via `extractJsonObjects()`, but never ported here; (b) `audit_parser`'s `maxTokens` was only 4096, so larger/multi-sheet workbooks with many fixture rows could produce a truncated, invalid-JSON response; (c) on an XLSX read failure (corrupt file, legacy `.xls` variant, password-protected), the code silently re-decoded the raw binary as "UTF-8 text" and shipped that garbage to Claude instead of surfacing a clear error, guaranteeing a non-JSON reply. **Fixes**: added `AuditResult.demoReason: "no_key" | "parse_error" | null` so the UI can tell the two situations apart; `new-quote.tsx`'s amber banner now reads `demoReason` instead of a hardcoded "no AI key configured" string (shows "Couldn't read this file with AI…" for real parse failures, plus a "Retry with AI" button that re-runs `handleProceedToAudit()`); JSON extraction now tries a fast strip-and-parse first, then falls back to `extractJsonObjects()` (imported from `lumenProposer.ts`) scanning for the first balanced `{...}` block containing a `fixtures` array; raised `audit_parser` `maxTokens` to 8192 in `PROMPT_DEFAULTS` (`promptConfigService.ts` — confirmed no DB override row exists, so this default is what's actually used); capped spreadsheet text sent to the model at 120,000 characters with a truncation note (defends against pathological multi-sheet inputs); XLSX read failures now throw a descriptive `Error` ("Could not read the spreadsheet...") instead of silently falling through to mojibake input. Also fixed a copy-paste content-type bug in `wizardService.ts`'s S3 attach step (`uploadFile(key, buffer, data.auditFile.mimeType)` → `uploadFile(key, buffer, { contentType: data.auditFile.mimeType })`; 3rd arg is an options object, not a bare string) — the same bug already fixed in `fileService.ts`'s `uploadAuditFile()`, previously unfixed here, meaning every audit file attached via this wizard was stored in S3 with no `Content-Type`.
7. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests, updated for the new `demoReason` field) ✓.
8. **Bug fix — recurring "Demo mode — no AI key configured" despite a working key** (`src/services/ai/auditParser.ts`): even after fix #6 above, a user still saw the exact `demoReason: "no_key"` banner for a real file with a real key configured. Root-caused by downloading the user's actual uploaded file (`UW (1).xlsx`, pulled from the app's own `files` table + S3 — 5 sheets, 700+ fixture rows) and replaying the exact XLSX→CSV→Claude pipeline directly: (a) the real AI call took ~30 seconds for this file (large multi-sheet workbook), a latency long enough to be vulnerable to any transient network/timeout hiccup; (b) the dev server log showed a full Vite restart at the relevant time (`.env.local changed, restarting server...`, triggered by a routine platform credential refresh unrelated to the AI key) — a narrow window during which a request could transiently fail to observe `process.env.AIS_ANTHROPIC_API_KEY` even though it's otherwise reliably present. Neither could be reproduced deterministically, so the fix hardens against both instead of chasing an exact repro: `resolveApiKey()` is now `resolveApiKeyWithRetry()`, which re-checks `process.env` once after a 300ms delay before concluding "no key" (near-zero cost on the happy path, eliminates the restart-window false negative); the Anthropic call itself now retries once automatically on any failure (network blip, momentary rate limit, timeout) before falling back to demo data, since a single retry is far cheaper than losing a real result to a transient error; every invocation now unconditionally logs `[auditParser] file="…" ext="…" keyPresent=…` (plus explicit `no_key fallback` / `first AI call attempt failed` warnings) so any future recurrence has a precise server-side cause instead of speculation. Also bumped the in-wizard "reading your file" message to set expectations for large multi-sheet files taking up to a minute.
9. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests, unaffected) ✓. Verified end-to-end against the user's real uploaded file (downloaded via the `files` table + S3, not a synthetic fixture): XLSX parsing, the full system prompt, and the live Anthropic call all succeed and produce real (non-demo) extracted data.
10. **Bug fix — parse-error reason hidden from the user** (`new-quote.tsx`): after fix #8, the API key issue was resolved (republishing the app picked up the fix), but the user then hit `demoReason: "parse_error"` on the same large file (`UW (1).xlsx`, 5 sheets, 700+ rows) — and had no way to see *why*, because the audit-summary card only rendered `result.notes` when `!result.isDemo`, so the one field containing the actual error text (e.g. "Could not read the spreadsheet (...)" or "The AI response could not be parsed as valid JSON (...)") was suppressed exactly when it was most needed. Fixed the condition to `result.notes && (!result.isDemo || result.demoReason === "parse_error")` so the specific failure reason now shows under the fixture summary whenever a real parse attempt failed (still hidden for the generic `no_key` case, where the amber banner already says everything relevant). No backend change — `auditParser.ts`'s error handling/logging (`[auditParser] ...` server logs) was already in place from fix #8.
11. **Validation**: `bun run build` ✓. Not yet re-verified against the live `UW (1).xlsx` failure (no repro available in this sandbox — the file was never uploaded to this app's `files`/S3 table, so it can't be re-downloaded and replayed here); next occurrence will now surface the real reason in the UI and in server logs (`[auditParser] file="..." ext="..." keyPresent=...` / `AI parse failed: ...`) instead of only a generic message.
12. **Bug fix — real root cause of the parse failure found: `audit_parser` response truncated by its own token limit** (`src/services/ai/auditParser.ts`, `src/services/db/promptConfigService.ts`). Fix #10 surfaced the actual error text, which for a real file (`UW - 123.xlsx`, uploaded via `/audits` — 12 sheets, ~1,300+ raw rows) read: "The AI response could not be parsed as valid JSON (it may have included extra commentary or been cut off)." Root-caused by downloading this exact file from S3 (`downloadFile()` + the file's `s3Key` from the `files` table) and replaying the real XLSX→CSV→Claude pipeline directly, 5 times, with `max_tokens: 8192` (the `audit_parser` default): **3 of 5 runs returned `stop_reason: "max_tokens"`**, i.e. Claude's response was hard-cut mid-JSON-object because this file's fixture variety (private offices, public spaces, cove lights, wall packs, MR16s, etc. repeated across 5 floors and 2 phases) genuinely needs more than 8192 output tokens to describe, even after the prompt's own "max 30 fixture lines" instruction (the model doesn't reliably self-limit under this instruction — successful runs returned anywhere from 34 to 91 fixture lines). This has nothing to do with the API key, XLSX parsing, or JSON-extraction robustness (all already fixed/working) — it's purely an output-length ceiling for large/complex workbooks. **Fixes**: (a) raised `audit_parser`'s `maxTokens` from `8192` to `16000` in `PROMPT_DEFAULTS` (confirmed no DB override row exists, so this default is what's live) — re-ran the exact same file/pipeline 5 more times at `16000` and got 5/5 clean `stop_reason: "end_turn"` responses (max output actually used across those runs: ~13.8k tokens, comfortably inside the new budget; the model, `claude-haiku-4-5`, supports up to 64k output tokens, so there's ample headroom); (b) added an explicit `response.stop_reason === "max_tokens"` check right after the API call in `auditParser.ts` that throws a clear, specific error ("The AI's response was cut off because this file is unusually large or complex...") and logs `output_tokens` used — so if an even larger/more complex file exhausts the new 16k budget in the future, the cause is immediately obvious from the on-screen notes and server logs instead of a generic "couldn't parse" message.
13. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests) ✓. Verified against the user's real uploaded file (`UW - 123.xlsx`, downloaded via the `files` table + S3, replaying the exact extraction/prompt-loading/Claude-call/JSON-parse logic used by the real handler): 3/5 failures at the old 8192-token limit, 5/5 successes at the new 16000-token limit, both confirmed via `response.stop_reason` and successful `fixtures` array parsing.
14. **Bug fix — same `demoReason: "parse_error"` / "cut off" message recurred again on `UW (1).xlsx` even after fix #12 (`src/services/ai/promptLoader.ts`, `src/services/db/promptConfigService.ts`, `src/services/ai/auditParser.ts`). Real root cause: `loadPrompt()` reads the *DB* row for `audit_parser` when one exists (`promptConfigs` table), and `listPromptConfigs()` only seeds that table the very first time anyone opens `/prompt-configs` — every row after that is a permanent DB record that is never touched again just because `PROMPT_DEFAULTS.audit_parser.maxTokens` gets bumped in code. So each previous "fix" (4096→8192→16000) only ever helped installs whose `prompt_configs` table was still empty; any install where that row had already been seeded at an older, lower `maxTokens` kept using the stale DB value forever, reproducing the exact same truncation failure on a large workbook. This is a generic config-drift bug, not specific to one file. **Fixes**: (a) `loadPrompt()` now self-heals — if the stored row's `content` is byte-identical to the current hardcoded default (i.e. nobody customized it via `/prompt-configs`), it uses (and persists back) the current default's `model`/`maxTokens` instead of the stale stored numbers; a row whose `content` was actually edited in the prompt editor is left completely untouched, so real staff customizations are never silently overridden. Verified with a scripted test: inserted a row with the real default `content` but a stale `maxTokens: 8192` → `loadPrompt()` returned `20000` and rewrote the DB row to `20000`; then changed the row's `content` to simulate a staff edit → `loadPrompt()` correctly returned that row's own (untouched) `maxTokens` instead of healing it. (b) Raised `audit_parser.maxTokens` from `16000` → attempted `24000` first, but that broke immediately: the Anthropic SDK refuses a non-streaming `messages.create()` call (which is what `auditParser.ts` uses) once `(maxTokens / 128000) * 60min` exceeds its hardcoded 10-minute cap, throwing `"Streaming is required for operations that may take longer than 10 minutes"` before ever hitting the API — caught confirming this live against the reference file. Settled on `20000` (comfortably under the ~21,300 ceiling, verified via the same formula) for real extra headroom over the ~13–14K output tokens seen on the largest real workbooks. (c) Raised the spreadsheet-text input cap (`MAX_CHARS` in `auditParser.ts`) from `120_000` → `300_000`: the reference file (`UW (1)` / `UW - 123.xlsx`, 12 sheets, ~1,700 rows) is 148,577 CSV characters — over the old cap, so its last 1–2 sheets (and part of a third) were being silently sliced off *before ever reaching the model*, regardless of the token-limit fix; `claude-haiku-4-5`'s 200K-token context window has ample room for the new cap plus system prompt and output budget.
15. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests) ✓. End-to-end verified against the actual reference file (downloaded from S3 the same way as fix #12, replaying the real `parseAuditFile()` code path — XLSX→CSV via SheetJS, `loadPrompt("audit_parser")`, live Anthropic call, JSON parse): with the fresh empty `prompt_configs` table, 3/3 runs returned `stop_reason: "end_turn"` (not `max_tokens`) and parsed cleanly into 30–34 fixture rows each, with the full 148,577-char input now sent uncapped (previously truncated at 120K). Also confirmed the self-heal logic directly against a simulated stale DB row (see above) since the sandbox's own DB had never been seeded and so could not reproduce the staleness itself.
16. **Bug fix — the SAME `demoReason: "parse_error"` / "cut off" message recurred on the user's real `files` table entry `UW (1).xlsx`, but for a completely different reason than fix #12–15** (`src/services/db/promptConfigService.ts`, `src/services/ai/auditParser.ts`). This file (downloaded from S3 via the app's own `files` row, `s3Key = uploads/unassigned/1785386718502-UW (1).xlsx`) is TINY — only 5 sheets, ~200 rows, 7,750 CSV characters — nowhere near the previous file-size/token ceilings, so this proved to be a distinct bug rather than a recurrence of the earlier one. Root-caused by replaying the exact real pipeline (XLSX→CSV→`loadPrompt`→live Anthropic call→JSON parse) against this exact file 7 times in a row: 6/7 succeeded, but 1/7 came back with `stop_reason: "max_tokens"` and an unparseable, unterminated-JSON response — a **stochastic model failure on a small input**, not a data-size problem. Traced to the file's shape: the same ~28 distinct fixture codes (e.g. "E2T8", "A2T8", "BR Can") repeat across every floor of 3 buildings + a basement (153 total rows for 28 codes — roughly 5x repetition per code), and the system prompt's existing "preserve EVERY distinct row, even if descriptions sound similar" instruction (correct for the *different*, unrelated "cost-breakdown" spreadsheet format) was ambiguous enough that the model sometimes applied it here too — enumerating a separate output line per floor/building instead of aggregating by fixture code, ballooning well past the "max 30 lines" guidance and the token budget before finishing the JSON. **Fixes**: (a) added an explicit new prompt section for this exact "Flr | Notes | ILM Code | Existing | Please NOTE | Qty" roster format, spelling out that identical fixture codes MUST be summed across all floors/sheets/buildings into one line (not one line per floor), with guidance for the one legitimate exception (a genuinely different retrofit approach, e.g. "Lamp Solution Only") and for skipping per-sheet subtotal rows; also scoped the original "preserve every row" instruction explicitly to the cost-breakdown format only, so the two rules can no longer bleed into each other; (b) reworded "Max 30 fixture lines" from a soft suggestion into a hard technical ceiling with explicit fallback instructions (keep the 30 highest-Qty groups, fold the rest in) instead of letting the model try to be "complete" by exceeding it; (c) added a second-tier retry in `auditParser.ts`: if the first Claude response comes back with `stop_reason === "max_tokens"`, it now retries ONCE more with an explicit "you were cut off — aggregate into ≤30 lines" reminder appended to the same request before falling back to demo data (previously any `max_tokens` response threw immediately with zero retry, unlike the existing generic network-error retry a few lines above it). (d) Removed a stale, byte-for-byte-unused duplicate copy of the old system prompt that had been sitting dead in `auditParser.ts` (confirmed via `grep` — zero references) since it was never actually wired to the real handler (which always loaded the prompt from `promptConfigService.ts` via `loadPrompt()`); kept as a comment pointing to the one real source of truth, to stop a future edit from being made to the copy that has no effect (exactly the kind of trap fix #14 already fixed for the DB-seeded copy).
17. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests) ✓. Re-ran the exact same real file (downloaded fresh from the `files` table + S3, same `parseAuditFile()` code path) 16 times after the prompt/retry fix: **16/16 returned `stop_reason: "end_turn"`** and parsed cleanly (25–35 fixture lines, ~2,600–3,300 total fixture qty each run, consistent with the file's real ~2,700–3,400-unit scope) — zero truncations observed post-fix, and none of the 16 even needed the new retry safety net (the strengthened prompt instructions alone resolved the aggregation ambiguity); the retry remains in place as a safety net for any future edge case that still triggers it.
18. **Bug fix — closed the actual architectural gap that let fixes #12–17 keep "reverting" on their own** (`src/server/db/schema.ts`, `src/services/db/promptConfigService.ts`, `src/services/ai/promptLoader.ts`). Re-investigated a fresh report of the exact same "Couldn't read this file with AI" / "cut off" error on the published app for the same `UW (1).xlsx`. Re-downloaded the exact file from S3 (`files` row id 1, `s3Key = uploads/unassigned/1785386718502-UW (1).xlsx`) and replayed the real `parseAuditFile()` pipeline (XLSX→CSV→`loadPrompt("audit_parser")`→live Anthropic call→JSON parse) against it **13 times**: **13/13 returned `stop_reason: "end_turn"`** with output comfortably under the 20,000-token budget (4,070–4,907 tokens used) — so the current code/prompt/`maxTokens` combination in this sandbox's DB is solid and not the live bug. The real root cause was in `loadPrompt()`'s self-heal logic itself (added in fix #14): it only re-synced `model`/`maxTokens` from `PROMPT_DEFAULTS` when the DB row's `content` was **byte-identical** to the current default — but fix #16 *changed* `audit_parser`'s content (added the multi-floor-roster aggregation rule). That means any environment where `/prompt-configs` had already seeded a row **before** fix #16 shipped would see `row.content !== def.content` forever afterward, get permanently treated as "someone customized this prompt" even though no human ever touched it, and silently keep serving the stale pre-fix-#16 content/maxTokens combination — reproducing exactly this "cut off" failure indefinitely regardless of how many times the code default was fixed. **Fix**: replaced the fragile content-diff heuristic with an explicit `promptConfigs.isCustomized` boolean column (migration `0010_majestic_captain_universe.sql`). It is `false` for every seeded row (`listPromptConfigs`) and every reset-to-default row (`resetPromptToDefault`), and set to `true` only when a human actually saves an edit via the `/prompt-configs` editor (`updatePromptConfig`). `loadPrompt()` now fully re-syncs content **and** model **and** maxTokens from `PROMPT_DEFAULTS` on every load for any row with `isCustomized: false`, no matter how its stored content differs from the current default — so future prompt/token tuning in code always takes effect immediately for every non-customized install. A row a human genuinely edited (`isCustomized: true`) is still always respected as-is and never overwritten.
19. **Validation**: `bun run build` ✓, `bun run test src/services/ai/__tests__/auditParser.test.ts` (11 tests) ✓, `bun run db:generate` + `bun run db:migrate` + `bun run db:status` ✓ (new `is_customized` column present). Scripted end-to-end verification against the live DB: inserted a simulated stale unedited row (old content, `maxTokens: 8192`, `isCustomized: false`) → `loadPrompt()` healed it to the current default's content/model/`maxTokens: 20000` and persisted the fix back to the row; then simulated a human customization (`isCustomized: true`, different content/maxTokens) → `loadPrompt()` correctly left it completely untouched. Bumped `APP_VERSION` to `v1.6.2`. Note: this fixes the *drift* mechanism that made the earlier fixes non-durable; if the published app was still serving stale content at report time, republishing after this change is what actually applies it live (the dev sandbox always ran the current code, but a published deployment only picks up source changes on its next publish).
20. **Generalized document parsing beyond LED retrofit — "any document, AI decides how to build the quote"** (`src/services/ai/auditParser.ts`, `src/services/db/promptConfigService.ts`, `src/services/db/wizardService.ts`, `src/server/db/schema.ts`, `src/services/db/fileService.ts`, `new-quote.tsx`, `quote.$projectId.tsx`). Driven by reviewing 9 real files the user uploaded to `/audits` (`Underwriting.xlsx`, `UW.xlsx`, `UW (1).xlsx`, `UW - 123.xlsx`, `Underwriting - Subaru.xlsx`, `Ritz Audit Sheet.xlsx`, `Ritz.xlsx`, `Ritz Carlton 160 E Pearson.xls`, `Ritz Carlton 180 E Pearson - Job Tracking.xlsx`) — a genuinely wide variety: LED retrofit rosters, a "Cost × Markup × Tax" material buildup, exterior pole-lighting math with utility-incentive columns, chandelier/lamp relamping quotes, a holiday/event-lighting install-takedown-storage quote, and two internal crew day-tracking logs that aren't quote sources at all. **Changes**: (a) `AuditResult` gained `documentType` (free-text AI label, not a fixed enum, so new job types never need a schema change), `isQuoteSource: boolean` (false + an explanatory `notes` sentence when a file is a blank/operational log with no real cost data — the AI no longer guesses/fabricates numbers for these), and `equipmentLines: AuditEquipmentLine[]` — a generic non-fixture cost-line list (equipment rentals, scaffolding, samples, fuel, storage, transport, subcontracted labor, credits/returns, etc.) that applies to ANY job type, not just LED retrofits (a relamping or event-lighting file can have `fixtures: []` and its entire scope captured in `equipmentLines` instead). Each `equipmentLines` entry can carry an optional itemized `breakdown: {label, amount}[]` (e.g. a lift rental's Week/Delivery/Pickup/Fuel/Floor Protection/Misc) that sums to `unitPrice`. (b) The `audit_parser` system prompt (`PROMPT_DEFAULTS`) gained: a document-classification rule (RULE 0), an explicit "Cost × Markup × Tax = Unit" section (handles the recurring `1.3`/`1.1025`-style markup+tax buildup seen in 3 of the files — the model reads/uses the file's own computed Unit value directly instead of guessing), and a section teaching generic non-fixture cost-line extraction with the breakdown convention. **Important prompt fix found via re-testing**: the model initially misapplied `breakdown` to Cost/Markup/Tax *factor* rows (treating a `1.3` multiplier as if it were an additive dollar amount, producing a breakdown that didn't sum to `unitPrice`) — the prompt now explicitly says factors are never a `breakdown`, only genuinely additive named sub-costs are; re-tested clean after the fix (breakdowns now sum correctly, e.g. `UW - 123.xlsx`'s lens-replacement/ballast lines). (c) `lineItems` gained a nullable `equipment_breakdown` text column (JSON-stringified `{label, amount}[]`, migration `0011_fair_leo.sql`) — `wizardService.ts` persists it for AI-extracted equipment lines with a breakdown; `quote.$projectId.tsx`'s equipment-rows table now renders/edits the breakdown inline (editing an amount recomputes `unitPrice` as the new sum; `unitPrice` is read-only/derived while a breakdown exists). (d) `wizardService.ts`'s equipment-line ingestion previously used `if (unitPrice <= 0) return acc` to skip "invalid" rows — this silently dropped legitimate negative-cost lines (credits/returns, e.g. a lamp-return adjustment of `-$2,796.96` in `Underwriting.xlsx` or `-$4,812.50` in `UW - 123.xlsx`); fixed to only skip `NaN`/exactly-`0`, preserving negative amounts. (e) **New wizard capability**: Step 1 now has a third file source, "Already uploaded (Audits & Files)" (`ExistingFilesPanel` in `new-quote.tsx`, backed by a new `getFileBytesForParsing()` server fn in `fileService.ts`) — directly answers the user's own workaround ("I can't upload docs/excel there, so I added them in Audits & Files") by letting the wizard build a quote from a file already sitting in `/audits` instead of requiring a fresh drop; the file is not re-attached/duplicated in that case. (f) Step 3 of the wizard gained an "Equipment & Other Costs" review table (mirrors the existing fixture table) showing/editing the AI's `equipmentLines`, including inline breakdown editing; Step 2's summary card now shows the detected `documentType` and an amber warning when `isQuoteSource` is false. **Real bug found and fixed while validating against the 9 real files**: `@/server/s3/client`'s `downloadFile()` returns a `Uint8Array`, not a Node `Buffer` — calling `.toString("base64")` / `.toString("utf-8")` directly on a plain `Uint8Array` silently ignores the encoding argument and produces garbage (a comma-joined list of byte values) instead of decoding the bytes. This affected the new `getFileBytesForParsing()` AND two pre-existing call sites in `getFilePreview()` (the CSV and plain-text preview branches — xlsx preview was unaffected since `XLSX.read()` accepts a raw `Uint8Array` fine). All three now wrap with `Buffer.from(raw)` first (and handle the `null` "no body" case explicitly instead of assuming non-null).
21. **Validation**: `bun run build` ✓, `bun run check` (pre-existing unrelated warnings only) ✓, `bun run test` (152/157 pass; the 5 failures are pre-existing router-mock issues in `app-header.test.tsx`/`index.test.tsx`, unrelated to this change and present before it) ✓, `bun run db:generate` + `bun run db:migrate` + `bun run db:status` ✓ (new `equipment_breakdown` column present). End-to-end verified against all 9 real uploaded files (downloaded via the `files` table + S3, replaying the real `parseAuditFileCore()` — the handler body was extracted out of the `createServerFn` wrapper into a plain exported function specifically so it can be invoked directly from a debug/test script without a request context): all 9 produced sensible, non-garbage results after the `Uint8Array`/Buffer fix — 2 job-tracking logs correctly flagged `isQuoteSource: false` with an accurate plain-English reason, the holiday-lighting and chandelier-relamping files correctly extracted entirely via `equipmentLines` with `fixtures: []`, the Cost×Markup×Tax files correctly used the file's own computed unit costs, and the lift-rental breakdown matched the original screenshot example exactly. Re-verified the two specific fixes (bad multiplicative breakdown, dropped credit lines) against `Underwriting.xlsx` and `UW - 123.xlsx` directly after the prompt/wizard changes — both resolved.
22. **Full redesign — replaced the AI upload/parse wizard with a manual two-section job-cost intake form** (requested: "instead of collecting document only", modeled on a real underwriting-model spreadsheet/email from the business). `new-quote.tsx` is now a single-page form, not a multi-step wizard: a **Project Details** card (customer, project name, estimator, jobsite address/city/state, Internal Labor Rate $/hr, a Material Supply/Labor Only/Mix selector, an Incentives Yes/No toggle that reveals a top-level Incentive $ + Program Name, Equipment/Dumpster/Sample/Misc Costs budgets each with an amount + notes field, a repeatable "Additional overall items" list, an optional file dropzone, and an internal note) plus a **Job Costing** card — an Excel-style `Table` grid (one row per fixture: Existing Fixture Type, Proposed Retrofit Solution, Qty, Labor Minutes/fixture, Material Cost, Markup %, live-computed Material Sell, Misc/fixture, an Incentive/fixture column shown only when Incentives is on, plus any number of user-added custom columns) with Add Row / Duplicate Row / Add Column / Remove Column controls and a live-computed Unit Price + Subtotal per row and a totals footer. The old AI-driven step files (`buildQuoteFromWizard` in `wizardService.ts`, `parseAuditFile` in `auditParser.ts`, `generateQuoteContent`) were left in place (still used by `/prompt-configs`' `audit_parser`/`quote_content` prompt entries and their own tests) but are no longer reachable from the UI — `new-quote.tsx` now calls a new `createProjectFromIntake()` server fn (`src/services/db/projectIntakeService.ts`) instead.
23. **Data flow**: `createProjectFromIntake()` inserts a `projects` row (including the new job-cost columns below), a `quotes` row (`customColumns` JSON), one `kind: "fixture"` line item per grid row, and one `kind: "equipment"` line item per non-zero budget/additional item (so they flow into the existing Equipment & Special Items table and totals on the quote page unchanged) — then computes and persists `quotes.materialTotal/laborTotal/recyclingTotal/equipmentTotal/grandTotal` via `computeQuote()` before redirecting to `/quote/$projectId` (the existing, unmodified quote document page).
24. **Schema additions** (migration `0012_lumpy_roulette.sql`): `projects` gained `internal_labor_rate`, `material_supply_mode` (`"material_supply"|"labor_only"|"mix"`), `incentives_enabled`, `incentive_amount`, `incentive_program_name`, `equipment_budget(+_notes)`, `dumpster_budget(+_notes)`, `sample_budget(+_notes)`, `misc_costs_budget(+_notes)`, `additional_items` (JSON text, default `"[]"`). `quotes` gained `custom_columns` (JSON text, default `"[]"`). `line_items` gained `labor_minutes_per_fixture`, `misc_cost_per`, `material_markup_pct` (decimal override, e.g. `0.25` = 25%), `incentive_per_fixture`, `custom_fields` (JSON text, default `"{}"`). All nullable/defaulted — no impact on existing rows or the old wizard's insert shape.
25. **Pricing engine change** (`src/lib/pricing.ts`, additive/backward-compatible): `CalcLineItem` gained optional `materialMarkupPct`, `miscCostPer`, `incentivePerFixture`. `computeQuote()` now: (a) uses a line's own `materialMarkupPct` for its material-sell calculation when present, falling back to the global `settings.materialMarkupPct` otherwise (so the quote page's existing markup-driven rendering automatically reflects a per-row override with zero changes to `quote.$projectId.tsx`); (b) adds `miscCostPer` into `pricePerFixture` alongside labor/material/recycling; (c) sums `incentivePerFixture × qty` into a new `manualIncentive` that's added on top of the existing watt-based incentive (unlike the watt-based incentive, this manual incentive is **not** zeroed for labor-only jobs, since a utility rebate can still apply to a labor-only retrofit). All three fields are optional and default to a no-op (`0`/global fallback) when omitted, so every existing caller (the old wizard, the quote page's live edit-mode recalculation, `dashboardService.ts`) is unaffected — confirmed by the full existing 29-test `pricing.test.ts` suite passing unchanged.
26. **Constraints**: The "Add Column" feature stores custom columns as a JSON array (`quotes.customColumns`) and per-row values as JSON (`lineItems.customFields`) — these are captured at project-creation time only; the quote document page (`quote.$projectId.tsx`) does not render custom columns (out of scope for this change; it still shows the standard fixture/equipment tables, which already include every priced dollar amount). Jobsite address is split into Address/City/State inputs (State defaults to "IL") to satisfy the existing non-nullable `city`/`state` columns, even though the source spreadsheet had one combined "Jobsite Address" field. `internalLaborRate`/`materialCostPer`/etc. inputs are unauthenticated plain numbers (no `@tanstack/react-form` — dynamic add-row/add-column grids follow the same plain-`useState` convention already used by the previous wizard's line-item tables in this same file).
27. **Validation**: `bun run build` ✓, `bunx biome check` on all changed files ✓ (only the same pre-existing `noStaticElementInteractions` dropzone warning already present in `audits.tsx`'s upload dialog — not a regression), `bun run test` (152/157 pass; same 5 pre-existing unrelated router-mock failures as baseline, confirmed present before this change too) ✓, `bun run db:generate` + `bun run db:migrate` + `bun run db:status` ✓ (all 13 new columns present). End-to-end verified by directly inserting a project/quote/line-items row set through the same code path as `createProjectFromIntake` (budgets, additional items, a fixture row with labor minutes/material cost/markup/misc/incentive, and a custom column) via a throwaway script, then running the real `computeQuote()` against the inserted rows and hand-checking every number (material sell, price/fixture, line total, materials/labor/margin, equipment total, manual incentive, net) — all matched expected values exactly; verification rows were deleted afterward, leaving the database empty as before. Could not verify interactively via the browser in this sandbox (dev server redirects to `/sign-in`, no test credentials available — same limitation noted in earlier entries in this file).
28. **Feature — formula-driven custom columns + keyboard-friendly grid** (requested via a client meeting transcript: "add dynamic column add/remove w/ math", "excel should be easy to use... keyboard friendly"). `CustomColumnState` (this file) gained `type: "text"|"number"|"formula"`, `formula: string`, and `format: "number"|"currency"`. Each column's header now has a gear-icon `Popover` (shadcn/base-ui, `@/components/ui/popover`) to set its type/formula/format, alongside the existing rename input and remove button. A new hand-written, `eval()`-free arithmetic expression engine (`src/lib/formula.ts` — tokenizer + recursive-descent parser supporting `+ - * / % ^ ()` and named variables; `evaluateFormula()` never throws, returns `null` on any malformed/unknown-variable input) computes formula-column values live per row (`computeCustomColumns()` in this file) from a scope of built-ins (`qty, labor_minutes, material_cost, markup_pct, misc_cost, incentive_per_fixture, labor_rate, labor_cost, material_sell, unit_price, subtotal`) plus every other column referenced by an auto-slugified identifier from its label (`toIdentifier`/`uniqueIdentifiers` in `formula.ts`, e.g. "Incentive $/ft" → `incentive_ft`) — this directly supports the meeting's "100ft linear run → 4ft standard section" and incentive-calculation examples. Formula-column cells render read-only (muted, right-aligned, formatted per their `format`); text/number columns stay editable. On submit, formula/number values are computed once more and persisted into each line item's `customFields` as their resolved numbers (not the formula text) — matching the meeting's stated goal of the form producing clean, structured training data. `CustomColumn` (`src/services/db/projectIntakeService.ts`) widened (all-optional, backward compatible) to carry `type/formula/format/identifier` — no DB migration needed, both `quotes.customColumns` and `lineItems.customFields` are already free-form JSON text columns. **Keyboard navigation**: every grid `<Input>` (fixed columns + non-formula custom columns) now has a stable `ref` (keyed `${rowId}:${field}` in a `Map`, via `setCellRef`/`focusCell`) and an `onKeyDown` handler (`handleCellKeyDown`) — `ArrowUp`/`ArrowDown`/`Enter` always move to the same field on the row above/below (Excel-style); `ArrowLeft`/`ArrowRight` move to the previous/next field in a computed `fieldOrder` list only when the cursor is already at that edge of the text (so users can still move the text cursor normally); `Tab` was already handled for free by native DOM focus order. This is intake-grid-only — the quote page's edit-mode fixture/equipment tables were not touched.
29. **Quote page + PDF now surface custom columns (corrects note #26 above, which is now outdated)**: `quote.$projectId.tsx` gained `parseCustomColumns()`/`parseCustomFields()`/`fmtCustomColumnValue()` helpers and a new `CustomColumnsFootnote` component, rendered as one extra `<tr>` under the on-screen Fixture Schedule table (`FixtureSection`, passed `customColumns={parseCustomColumns(quote.customColumns)}` from the call site) — read-only, view-mode only (never shown while editing, since custom columns aren't editable post-intake), one line per fixture row that has at least one non-empty value, formatted per the column's `format`. The same data is appended to the **full/detailed PDF only** (`buildQuotePdf("full")`, right after the Fixture Schedule table, before Equipment & Special Items) as a small "ADDITIONAL COLUMNS (INTERNAL)" block — intentionally **never** added to the 1-page client-facing Summary PDF (`kind === "summary"`) or `SummaryDoc`, matching the meeting's "two PDFs: client summary vs. internal detailed breakdown" output strategy and this file's existing internal/external content split (e.g. Internal Notes is already client-PDF-exempt for the same reason).
30. **Validation**: `bun run build` ✓, `bun run test` (165/170 pass; same 5 pre-existing unrelated router-mock failures as baseline — `app-header.test.tsx`/`index.test.tsx`, confirmed pre-existing in earlier entries in this file) ✓, `bunx biome check --write` on all changed files (only pre-existing warnings remain: unused vars/array-index-keys/exhaustive-deps already present before this change, plus the same baseline dropzone `noStaticElementInteractions` warning) ✓. Added `src/lib/__tests__/formula.test.ts` (13 tests) covering arithmetic precedence/parentheses, variable resolution, divide/mod-by-zero-as-0, empty/malformed-formula → `null` (never throws), unknown-variable → `null`, explicit non-`eval()` safety checks (`process.exit()`/`require(...)` never execute), and label→identifier slugification/de-duplication. Could not verify interactively via the browser in this sandbox (dev server redirects to `/sign-in`, no test credentials available — same limitation as prior entries).
31. **UI redesign pass (requested: "Improve the ui of this new form") + a real layout bug fix.** (a) **Bug — whole app shell scrolled horizontally instead of just the wide Job Costing table.** Reported via a screenshot showing the State field, Add Column button, and price columns all cut off at the page edge. Root-caused with Playwright by binary-searching `min-width: 0` up the live DOM tree: `SidebarInset` (`@/components/ui/sidebar.tsx`, base-owned/read-only, rendered as a `flex flex-1 ...` `<main>`) has no `min-w-0`, so per CSS flexbox's "automatic minimum size" rule, ANY sufficiently wide descendant (here, the Job Costing table's many `min-w-[Npx]` columns) forces that flex item — and therefore the entire sidebar layout — wider than the viewport, instead of scrolling within its own `overflow-x-auto` wrapper. Confirmed experimentally: injecting `min-width:0` purely within `new-quote.tsx`'s own subtree did nothing (not a flex item); injecting it on `SidebarInset` itself fixed it instantly (`document.documentElement.scrollWidth` 1048→1000 at a 1000px viewport). **Fix**: `src/components/layout/app-layout.tsx` (app-owned, not base) now passes `<SidebarInset className="min-w-0">` — one line, no base file touched. This fixes horizontal overflow for every current and future page with a wide table, not just this one.
32. **Fixed a real (pre-existing, app-wide) `Select` bug while redesigning**: `@/components/ui/select.tsx`'s `SelectValue` is Base UI, not Radix — unlike Radix, Base UI's `Select.Value` does **not** auto-derive the selected `SelectItem`'s rendered label; with no `children` render function it just prints the raw `value`. Every `<SelectValue />` in this codebase (here and in `team.tsx`) was silently showing the raw stored value — invisible for word-like values (`admin`, `estimator`) but visibly broken for the Material Supply/Labor Only/Mix selector, which showed literal `material_supply` instead of "Material Supply + Labor". Fixed by giving that `SelectValue` a children render function (`{(value: MaterialMode) => MATERIAL_MODE_LABEL[value]}`) per Base UI's documented pattern (`Select.Value`'s `children` accepts `(value) => ReactNode`). The two other `Select`s on this page (column type, column format) were left as `<SelectValue />` — their raw values (`text`/`number`/`formula`/`currency`) already read fine as-is, so no visible bug there, but worth knowing the pattern doesn't auto-map anywhere in this app if a future value ever needs a human label.
33. **Fixed a nested-`<button>` bug in the new column-settings `Popover`**: `<PopoverTrigger asChild><button>...</button></PopoverTrigger>` looked right but `asChild` isn't a real prop on this app's Base UI-backed `Popover` (see `/root/app/src/components/AGENTS.md`'s gotcha: "Not every shadcn/Base UI component supports `asChild`... If absent, wrap with your own element instead" — `popover.tsx` has no Slot/asChild handling), so `PopoverTrigger` rendered its own real `<button>` and my inner `<button>` nested inside it (invalid HTML, and Playwright's `getByRole('button', {name: 'Column settings'})` resolved two elements instead of one). Fixed by dropping the inner `<button>` entirely and passing `aria-label`/`className` straight to `PopoverTrigger` (which already renders a `<button>` by default) — confirmed working via Playwright (`getByLabel('Column settings').click()` now opens the popover cleanly).
34. **Visual changes** (`new-quote.tsx`, `Project Details`/`Job Costing` cards): grouped the Project Details fields into three labeled subsections (Basic information / Jobsite location / Pricing setup) separated by `Separator`, each with a small uppercase micro-label + icon; gave the Incentives toggle box and Overall Budgets box distinct icon-badged headers and tinted borders/backgrounds when active; added a per-budget-type icon (`IconTool`/`IconTrashX`/`IconPackage`/`IconReceipt2`) to `BudgetField` (new `icon` prop); wrapped Additional Items inside the Overall Budgets box (previously a separate, inconsistently-styled section) with an explicit "No additional items yet." empty state instead of rendering nothing; added a `COLUMN_TYPE_ICON` map (`IconAbc`/`IconNumber123`/`IconMathFunction`) shown as a small badge on every custom column header so its type (text/number/formula) is legible without opening the settings popover; tinted custom-column header/body cells and the Unit Price/Subtotal columns with a subtle background so the grid visually separates "input" vs. "custom" vs. "computed" columns; added a new `GRID_CELL_CLASS` ("ghost" input — transparent border/background until focused) applied to every grid cell `Input` so the Job Costing table reads more like an actual spreadsheet instead of a dense wall of bordered boxes, without changing any behavior (focus ring/border still appear on focus, arrow-key/Enter navigation unchanged); the totals footer now uses `Separator`s between stats and highlights "Estimated Project Total" in a primary-tinted chip.
35. **Validation**: `bun run build` ✓, `bunx biome check --write` on all changed files (`new-quote.tsx`, `app-layout.tsx`) — only the same pre-existing baseline `noStaticElementInteractions` dropzone warning remains ✓, `bun run test` (165/170 pass, same 5 pre-existing unrelated failures) ✓. Verified interactively via Playwright against the running dev server (auth worked this session, unlike some earlier entries in this file): confirmed `document.documentElement.scrollWidth === clientWidth` at 1000px/1440px viewports (no more horizontal overflow), confirmed the Material Mode select now shows "Material Supply + Labor" instead of "material_supply", confirmed Add Column → gear icon → Formula type → typed `qty * 5` → column badge switched to the ƒx icon and the row's computed cell showed `5` (qty defaults to 1... verified with qty=1 read `5`), confirmed `ArrowDown` from row 1's Qty cell moves focus to row 2's Qty cell (same column) after clicking Add Row. Removed an initial `sticky bottom-4` treatment on the totals footer after visually confirming it overlapped earlier content while scrolling — reverted to a normal (non-sticky) card with a `border-primary/30` accent instead.
36. **Meeting follow-ups — general notes moved to the top, radio material-mode selector, and per-line internal notes** (driven by a client meeting transcript + a screenshot of the source underwriting spreadsheet; action items: "Add general internal notes field at top of form", "internal notes at both the project and line-item levels", and the sheet's "Material supply/Labor only or mix — Radio"). Audited the transcript against what already shipped in entries #22–#35: the two-section intake form, dynamic add/remove columns with formulas, budgets-with-notes, copy-line-down, and the client-summary-vs-internal-detail PDF split were all already built; only these three items were outstanding. **(a) General Notes moved to the top** of the Project Details card (was the last field, below the file dropzone) into its own amber-tinted callout above "Basic information", relabelled "General Notes (internal — never shown to the customer)". Same `note` state and same `projects.notes` destination — position/labelling change only. **(b) Material Supply / Labor Only / Mix is now a `RadioGroup`** (`@/components/ui/radio-group`) of three always-visible option cards with a one-line hint each, replacing the `Select`. Note this deletes the need for entry #32's `SelectValue` children-render workaround *on this field specifically* — the Base UI `SelectValue` gotcha documented there still applies everywhere else (`team.tsx`, and the column type/format selects on this page). **Verified, contra an initial misdiagnosis:** Base UI's `Radio.Root` puts the caller's `id` on a visually-hidden `aria-hidden` native `<input>` and points the visible `role="radio"` span at `aria-labelledby="{id}-label"` — it then assigns that `-label` id to the associated `<label for={id}>` **automatically**. Adding an explicit `id={...-label}` to the inner title span therefore creates a **duplicate id** (confirmed live: two elements matched the same id) and is wrong; the plain `<Label htmlFor>` wrapper is already correct. Confirmed in the browser post-revert: exactly one element per `aria-labelledby` target, correct `aria-checked` on all three, and the group carries `role="radiogroup"`. **(c) Per-fixture internal notes**: `GridRow` gained `notes: string`, surfaced as a note icon in each row's action cell (a `Popover` + `Textarea`) rather than a always-visible grid column — deliberately, since the Job Costing table is already wide (see #31). The icon renders muted with `IconNote` when empty and switches to primary with a small dot badge when the row has a note, so annotated lines are scannable without opening anything. `PopoverTrigger` is given `aria-label`/`className` directly (no inner `<button>`, no `asChild`) per entry #33's gotcha. **Persistence**: new nullable `line_items.notes` text column (migration `0013_volatile_maelstrom.sql`); `IntakeLineItem.notes` (optional, backward compatible) added to `projectIntakeService.ts` and written on insert. **Display**: a new `LineNotesFootnote` component in `quote.$projectId.tsx` renders one line per annotated fixture as an extra `<tr>` beneath the Fixture Schedule table — view-mode only (hidden while editing, mirroring `CustomColumnsFootnote`), and a matching "LINE NOTES (INTERNAL)" block was added to `buildQuotePdf` **inside the existing `kind === "full"` guard**, so it reaches the internal detailed PDF and never the client-facing 1-page Summary. Unlike the custom-columns block (which uses `fitText` to hard-truncate), notes use `pdf.splitTextToSize()` to wrap across lines, since a note is free-form prose that shouldn't be silently cut.
37. **Pre-existing bug fixed while verifying (not a regression from #36): the Qty value was invisible in the Job Costing grid.** Measured live: row 1's Qty `<Input>` rendered **25px wide** versus 57–97px for every other numeric cell — after the `TableCell` and `Input` horizontal padding that left roughly 1px of usable space, so a typed quantity simply didn't appear (the value was correctly held in state; Unit Price/Subtotal computed from it were right, which is what made it easy to miss). Confirmed pre-existing and unrelated to this change by re-measuring with the actions column reverted to its old `w-16` and at a 1920px viewport — 25px in all three cases, and the table wasn't even overflowing its wrapper. Root cause: the grid `Input`s are `w-full`, so they contribute **no intrinsic width**, and under auto table layout a column whose header text is as short as "Qty" collapses toward zero regardless of the `w-20` hint (`w-*` is not binding here; `w-28` only moved it 25px→28px). **Fix**: `min-w-[88px]` instead of `w-20` on that `TableHead` — a real minimum auto layout must honour. Verified: Qty input now 72px and readable, and `document.documentElement.scrollWidth === clientWidth` still holds at 1440px (the table absorbs the extra 22px in its own `overflow-x-auto` wrapper, preserving entry #31's fix).
38. **Validation**: `bun run build` ✓, `bunx biome check --write` on all changed files ✓ (only the same pre-existing baseline `noStaticElementInteractions` dropzone warning remains — no new findings), `bun run test` (165/170 pass; the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every prior entry) ✓, `bun run db:generate` + `bun run db:migrate` + `bun run db:status` ✓ (`line_items.notes` confirmed present via a direct `information_schema` query). **Full end-to-end run in the browser** against the dev server: filled the form (general note, customer/address/city, two fixture rows), toggled the radio to Labor Only and back — confirmed `aria-checked` flipped correctly and the Material Cost column hid/reappeared accordingly; confirmed via `compareDocumentPosition` that the notes textarea now precedes the Customer Name input in the DOM; added a note to row 1 only and confirmed the icon count moved from 2×"Add line note"/0×"Edit line note" to 1/1, and that reopening the popover round-tripped the exact text; submitted and landed on `/quote/2`. Verified in Postgres that `projects.notes` and `line_items.notes` both persisted verbatim (row 2's note correctly `null`). On the quote page, confirmed the "Line Notes (internal)" block renders under the fixture table listing only the annotated row, and disappears in edit mode then returns on cancel (1 → 0 → 1). Downloaded **both** PDFs from the real Download menu and searched their bytes (jsPDF is uncompressed here): the full quote PDF contains "LINE NOTES" plus the note text, and the summary PDF contains **none** of it — confirming the internal/client split holds. Separately exercised `splitTextToSize` at the real font/size/column width against 4 note shapes including a 200-character unbroken token: no wrapped line exceeds the 182mm column, so long notes wrap instead of overflowing. Test data was deleted afterwards (projects/quotes/line_items back to 0 rows, as before). **Sandbox note**: the platform `/users/me` API is unreachable here, so `t.auth.me` returns UNAUTHORIZED and `router.tsx`'s `handleTrpcAuthError` hard-redirects to `/sign-in` a few seconds after every page load — earlier entries in this file recorded this as "can't verify in the browser". It's workable: set the `ais-auth-cookie` cookie (any value satisfies `getAuthState`, and `checkAppAccess` is in open mode while `app_users` is empty) and stub **only** that one `**/api/trpc/auth.me*` response with Playwright's `page.route()`. No application code is modified by this, and it makes the whole app interactively testable in this sandbox. Bumped `APP_VERSION` to `v1.6.5`.
39. **Budget/additional-item "Notes (optional)" fields changed from `Input` to `Textarea`** (reported with a screenshot of the Overall budgets panel: "notes should be text area?"). A single-line input was too small for the kind of remark these actually hold (e.g. "Scissor lift for the warehouse bays. Boom lift needed for the two-story atrium — coordinate with facilities."). Changed all five in that panel — the four `BudgetField` notes (Equipment/Dumpster/Sample/Misc) plus the notes field on each "Additional overall items" row — so the panel stays internally consistent; leaving one of the five as an input would have read as an oversight. Two details that matter: (a) the base `Textarea` uses `field-sizing-content`, so with `rows={1}` + `min-h-[36px]` it renders the same height as the adjacent amount input when empty (measured 38px vs 28px content box) and **auto-grows** as the user types (measured 77px at two lines) — no manual resizing needed and no wasted vertical space on the common empty case; (b) `BudgetField`'s amount/notes wrapper needed `items-start`, otherwise the default flex/grid `stretch` alignment makes the number input grow to match the (now taller) textarea. Verified in the browser: all five fields are `<textarea>`, the amount input stays 28px while its sibling grows, and the multi-line note renders across three lines. No data-shape change — these still map to the same `projects.*_notes` columns and `additionalItems` JSON.
40. **Validation**: `bun run build` ✓, `bunx biome check --write src/routes/_protected/new-quote.tsx` ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning), `bun run test` (165/170, same 5 pre-existing router-mock failures) ✓, plus the live browser measurements described above.
41. **Six-part UI/UX pass on the intake form** (reported as a numbered list + a screenshot of the Overall budgets panel). **(a) Required-field markers**: added a shared `RequiredMark` component (red `*`, `aria-hidden` since the marker is decorative and requiredness is conveyed by the label text/validation) and applied it to all six mandatory fields (Customer Name, Street Address, City, State, Internal Labor Rate, Material Supply mode) — previously three of them had a hand-typed `*` inside the label string and the rest had nothing. Added "Fields marked * are required." to the card description. **(b) Overall budgets alignment**: the amount `<Input>` and notes `<Textarea>` were side by side in a 2-col grid; an input centres its text vertically while a textarea starts it at the top, so the two could never share a baseline (visible in the report's screenshot as the "Notes (optional)" placeholder sitting ~5px below the "$0.00" next to it), and once a note grew to 2–3 lines the row of cards went ragged. Fixed by **stacking** amount over notes inside each card (amount capped at `sm:max-w-[180px]`), which removes the baseline problem entirely and gives the note the full card width. **(f) Jobsite Location expanded** to Street Address / Building-Unit / City / State / ZIP / Country per the request; new nullable `projects.building_unit`, `projects.postal_code`, and `projects.country` (default `'United States'`) columns (migration `0014_burly_union_jack.sql`), threaded through `ProjectIntakePayload`/`createProjectFromIntake`. Street/City/State remain the required trio (submit validation now also checks State, which it previously didn't despite the column being `NOT NULL`). A new `formatSiteAddress()` helper in `quote.$projectId.tsx` composes the one-line address for both the on-screen Project Information block and the PDF, skipping blank parts and **omitting the country when it's the default** so domestic quotes don't read "…, IL 60611, United States"; it replaced two separate hardcoded `${address}, ${city}, ${state}` template strings.
42. **Job Costing grid rebuilt to actually behave like a spreadsheet** (items c/d/e of the same report: "Alignment issue… doesn't look like excel sheet", "there should be expand icon… full screen mode", "due to number fields in excel it doesn't support keyboard friendliness"). **(c) Alignment — real, measured bug.** Header labels did not sit above their values: an editable cell's `<Input>` started **12px** right of its `<th>` text (8px `TableCell` padding + the Input's own `px-3`), while read-only computed cells (Material Sell / Unit Price / Subtotal) had **no** inset at all — so typed and calculated columns were also offset from each other. Fixed by moving the padding to one place: cells are now `p-0` (`SHEET_CELL_CLASS`) with the input filling them edge-to-edge at `px-2`, and header/computed cells use the same `px-2`. Re-measured every column afterwards: all 12 now align within **1px** (that 1px is the cell's own gridline border). **Excel look**: gridlines on every cell via `border-r`/`border-b`, an Excel-style row-number gutter (`bg-muted/40`, centred), compact uppercase `h-8` header cells, computed columns shaded to distinguish them from inputs, `rounded-none` inset focus ring so the focused cell reads as a selected cell, and the header row is now `sticky top-0` inside a vertically scrollable body (`max-h-[65vh]` inline, full height when expanded) so it stays frozen while scrolling fixtures. Column sizing switched from `w-*` to `min-w-*` throughout, for the reason established in entry #37. **(d) Full-screen mode**: an expand/collapse icon button in the card header toggles `sheetExpanded`, which makes the card `fixed inset-0 z-50`; Esc exits, `document.body.overflow` is locked while open and restored on cleanup. Because the totals card sits behind the overlay, the header swaps its long description for a live "Fixture Qty / Grid Subtotal / Estimated Total" strip plus an "Press Esc to exit full screen" hint while expanded. **(e) Keyboard — two real bugs, both root-caused to `type="number"`.** (1) `selectionStart` is **always null** on a number input per spec, so `handleCellKeyDown`'s `input.selectionStart === 0` / `=== value.length` edge checks could never be true — Left/Right column navigation was **completely dead in every numeric cell** (confirmed live: focus did not move). (2) ArrowUp/ArrowDown drive the native spinner, and `moveRow()` only called `preventDefault()` when a target row existed — so on the first row, ArrowUp **silently incremented the value** (verified: 10 → 11) instead of doing nothing. Number inputs also mutate on mouse wheel while focused. Fixed by introducing `GridNumberCell`: `type="text"` + `inputMode="decimal"` (keeps the numeric keypad on mobile, kills the spinner and wheel behaviour, restores selection APIs), with local draft state so partial entries survive typing (`""`, `"-"`, `"12."` — verified "12." then "12.5") and normalise via `parseNumericCell()` on blur; `moveRow()` now always `preventDefault()`s. Custom number columns got the same `type="text"` + `inputMode` treatment.
43. **Validation**: `bun run build` ✓, `bunx biome check --write` on all changed files ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning plus the long-standing `quote.$projectId.tsx` unused-var/array-index-key/exhaustive-deps warnings — no new findings), `bun run test` (165/170; same 5 pre-existing router-mock failures) ✓, `bun run db:generate` + `db:migrate` + `db:status` ✓ (all three new `projects` columns verified via `information_schema`). **Browser-verified end to end** (auth-cookie + `auth.me` stub technique from entry #38): all 6 required labels carry the marker; header↔value alignment measured at ≤1px for every column (was 8–12px and inconsistent); ArrowUp on row 1 leaves the value at "10" instead of incrementing, ArrowDown/Enter move down a row in the same column, ArrowLeft/ArrowRight move a column once the caret is at the text edge; full screen covers the viewport exactly, locks body scroll, keeps cells editable (edited Qty to 25 → Subtotal recomputed to $312.50 live) and Esc restores both the layout and page scroll; the page still has **no horizontal overflow** (`scrollWidth === clientWidth` at 1440px) with the wide grid scrolling inside its own wrapper. Submitted a full project and confirmed in Postgres that `building_unit`/`postal_code`/`country` persisted, and that the quote page renders "160 E Pearson St, Tower B, Floor 12, Chicago, IL 60611" (default country correctly omitted). Test rows deleted afterwards. Bumped `APP_VERSION` to `v1.6.6`.
44. **Bug fix — the column-settings "Column type" dropdown rendered clipped and overlapping its own trigger** (reported with a screenshot: the option list sat on top of the popover with "Text (manual entry)" cut off mid-word and a chevron glyph bleeding through the first row). Two compounding causes, both in how `@/components/ui/select.tsx` (Base UI, not Radix) behaves by default: (a) `SelectTrigger`'s base class is `w-fit`, and neither select in this popover passed a width — so each trigger was only as wide as its own selected text, and `SelectContent`'s popup is `w-(--anchor-width)` (i.e. exactly the trigger's width) with `overflow-x-hidden`, while `SelectItem`'s text is `whitespace-nowrap`. The popup was therefore always ~20px narrower than its longest option (the trigger's width doesn't account for the items' check-indicator gutter), silently clipping the option labels with no scrollbar or ellipsis. (b) `SelectContent` defaults to `alignItemWithTrigger={true}`, which deliberately positions the popup *over* the trigger so the selected option lands on top of it — an Excel/macOS-style behaviour that reads as a broken overlay inside an already-small popover, and which was what made the trigger's `IconSelector` chevron appear to bleed through the first option row. **Fix** (scoped to this page, no base file touched): both `SelectTrigger`s now take `w-full` so they fill the `w-72` popover, and both `SelectContent`s take `alignItemWithTrigger={false}` (popup drops below the trigger like a conventional dropdown) plus `w-(--anchor-width) min-w-fit p-1` — the `min-w-fit` is the actual clipping guard, letting the popup grow past the anchor width if an option is ever longer than the trigger, so this can't silently regress when option text changes. Also gave both `SelectValue`s the children render function required by Base UI (`COLUMN_TYPE_LABEL` / `COLUMN_FORMAT_LABEL` maps) — entry #32 above noted these two selects were "fine as-is" because their raw values (`text`/`number`/`formula`, `currency`) happened to read acceptably, but now that the trigger is full-width they show proper labels ("Text (manual entry)", "Currency ($)") consistent with the option list instead of raw stored values.
45. **Validation**: `bun run build` ✓, `bunx biome check src/routes/_protected/new-quote.tsx` ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning — no new findings). **Browser-measured** (auth-cookie + `auth.me` stub technique from entry #38, 1440px viewport): opened Add Column → gear → both dropdowns and measured every option's `scrollWidth === clientWidth` (260/260 — previously the text overflowed its 260px box) with every option's right edge inside the popup's right edge; the popup now renders below the trigger (`data-align-trigger="false"`, popup top 737 vs trigger row 719) instead of over it; both triggers read "Formula (computed)"/"Number" rather than `formula`/`number`; switched the type to Formula and confirmed the conditional Formula input + "Display as" select appear and behave the same; page still has **no horizontal overflow** (`scrollWidth === clientWidth`), preserving entry #31's fix.
46. **Feature — the intake form's File Upload now accepts multiple files** (requested: "allow multiple file upload"). Previously the dropzone was hard-limited to exactly one attachment in three separate places, so a second pick silently *replaced* the first with no indication: the input had no `multiple` attribute, `handleFilePick` took a single `File | null` and the drop handler only read `e.dataTransfer.files[0]`, and state was a single `file: File | null`. **Changes** (`new-quote.tsx`): state is now `selectedFiles: File[]`; `handleFilesPick(FileList | File[])` **appends** to the existing selection rather than replacing it (so picking twice, or dropping a second batch, accumulates) and de-dupes on `name|size|lastModified` so re-adding the same file is a no-op instead of uploading it twice; it also resets `fileInputRef.current.value = ""` after each pick, without which the native input's `onChange` never fires again for an identical filename (i.e. removing a file from the list and re-picking it would appear to do nothing). The dropzone re-laid out from a single-row summary into a click/drop header plus a per-file list (icon, name, size, per-file "Remove {name}" button), with a "N files · <total size>" counter and a "Clear all" action in the section header. `handleSubmit` now `Promise.all`s the base64 encoding of every selected file into an `auditFiles` array. **Service** (`projectIntakeService.ts`): `ProjectIntakePayload.auditFile` (single object) became `auditFiles` (array); the upload block is now a loop, kept **per-file fault-isolated** — its `try/catch` is inside the loop, so one unreadable file can't abort the remaining attachments, and the outer "never fail project creation" guarantee is unchanged. The S3 key gained the loop index (`uploads/<projectId>/<Date.now()>-<i>-<filename>`) because `Date.now()` alone is not unique across files uploaded in the same millisecond — without it, two same-named files in one submit could overwrite each other in S3. No DB migration: each file is still one ordinary `files` row (`type: "audit"`), so `/audits`, the dashboard's "Recent audits & files" card, preview and download all pick the new rows up unchanged.
47. **Validation**: `bun run build` ✓, `bunx biome check --write` on both changed files ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning), `bun run test` (165/170; the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every prior entry) ✓, `bunx tsc --noEmit` shows no new errors in either changed file (the one `projectIntakeService.ts` `CalcLineItem` error is pre-existing and untouched by this change). **Browser-verified end to end** (auth-cookie + `auth.me` stub technique from entry #38): confirmed the input reports `multiple === true`; picked 2 files → both listed; picked 2 more where one was a duplicate of an earlier file → list went to exactly 3 (duplicate correctly dropped) and the counter read "3 files"; removed the middle file → list correctly went to the other 2; re-picked the removed file → it came back (proving the input-value reset works); then submitted the form and landed on `/quote/1`. Verified in Postgres that **all three** `files` rows were created against the new project with correct filenames/sizes and three distinct `s3Key`s, and downloaded each object back from S3 confirming the bytes match each source file exactly (`"a,b\n1,2\n"` / `"q,r\n5,6\n"` / `"x,y\n3,4\n"` — i.e. files were not mixed up or overwritten). All test rows, S3 objects and scratch scripts were deleted afterwards (projects/quotes/line_items/files back to 0 rows, as before).
48. **Layout — General Notes moved from the top of the Project Details card to the bottom, directly below File Upload** (requested: "move General Notes field below File Upload"). This **deliberately reverses entry #36(a)** above, which had moved it to the very top per an earlier client meeting action item ("Add general internal notes field at top of form") — anyone reading #36 should treat this entry as the current intent, not a regression. The amber callout block is unchanged (same `note` state, same `id="note"`, same `projects.notes` destination, same styling); only its position in the `CardContent` changed, and the `<Separator />` that used to sit between it and "Basic information" was removed since the card now opens straight into that subsection. Purely a reorder — no state, validation, payload or schema change.
49. **Validation**: `bun run build` ✓, `bunx biome check src/routes/_protected/new-quote.tsx` ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning; also confirmed `Separator` is still imported *and* used 6× elsewhere in the file, so removing one usage left no unused import). **Browser-verified** (auth-cookie + `auth.me` stub technique from entry #38): via `compareDocumentPosition`, the notes textarea now *follows* both the file-upload label and the Customer Name input (it previously preceded them — see entry #38's opposite assertion), and it is the last child of the Project Details `CardContent`; measured page offsets confirm it renders below the dropzone (note top 1586 vs upload 1469). Then typed a note, filled the required fields, submitted, and confirmed in Postgres that `projects.notes` persisted verbatim ("Gate code 4821. Night work only.") — i.e. the move didn't detach the field from its state binding. Test rows deleted afterwards (back to 0 rows).
50. **Feature — "Save as draft" for the intake form** (reported: "i started a project, filling the form, i should be able to save it as draft"). Confirmed with the user first: explicit button **plus** background auto-save, drafts listed on the Projects home page, and each draft private to its creator.
    - **Storage — a separate `project_drafts` table, deliberately NOT `projects.status = "draft"`** (migration `0015_motionless_senator_kelly.sql`; `projects` already has a `"draft"` status value and the `STATUS` badge map in `index.tsx` already renders it, which makes that the obvious-looking option — it doesn't work): `projects.customer/address/city` are `NOT NULL` while a draft must be savable at any instant including blank; the costing grid is per-row state that shouldn't become half-finished `line_items` rows; and a real `projects` row would silently enter the KPI counts, the projects table, the CSV export and the quote pipeline. The table stores the form as JSON (`payload` + `payloadVersion`) plus denormalised `title`/`customer`/`lineItemCount` so the drafts list never has to parse the payload, and `ownerKey`/`ownerName`.
    - **Ownership** (`src/server/currentUser.ts`, new): `getCurrentUser()` resolves email+name from the platform `/users/me` API using the auth cookie — the same server-only pattern as `@/server/appAccess` / `@/server/promptAccess`, so a client can't claim to be someone else by passing an email in the request body. Every draft read/write/delete is filtered by `ownerKey`, including by id (a guessed id can't touch another person's draft). When the platform can't identify the caller it falls back to the shared `UNKNOWN_OWNER_KEY = "unknown"` bucket — chosen over failing closed because losing the user's typed form is worse, and it never exposes an *identified* user's drafts (they match on their real email instead).
    - **Service** (`src/services/db/draftService.ts`, new): `saveDraft` (creates or updates — if the target id has vanished, e.g. deleted in another tab, it falls through to an insert instead of throwing away the user's typing), `listDrafts`, `getDraft`, `deleteDraft`. `DraftPayload` lives here and is imported by the route, so **a new form field that isn't persisted is a compile error, not a silently-lost value**.
    - **Attachments survive a draft**: newly picked files are uploaded once on the next save to `uploads/drafts/<ts>-<i>-<name>` and recorded in the payload; the form tracks `selectedFiles` (picked locally, pending) separately from `savedAttachments` (already stored, shown with a "Saved" badge), so nothing is ever uploaded twice. `ProjectIntakePayload` gained `existingFiles` — on Create Project those objects are **linked, not re-uploaded** (a `files` row is inserted pointing at the existing key; the `uploads/drafts/...` prefix is cosmetic, the row's `projectId` is what assigns ownership). `deleteDraft({ keepFiles })` encodes the two cases: after a project is created the draft row goes but its S3 objects stay (the project owns them now), whereas discarding a draft also deletes its uploads so nothing is orphaned.
    - **Auto-save** (`new-quote.tsx`): 2s debounce (`AUTOSAVE_DELAY_MS`) on a `payloadSignature()` of the form. The signature **strips generated row/column/item ids** (`nextId()` values differ every session) — without that, merely reloading a draft would look like a change and auto-save would write pointless revisions forever. Saves are skipped while hydrating, while submitting, when the signature equals the last saved one, and when the form still matches a blank one (`blankSignature`, which also excludes the app-prefilled estimator name and the `IL`/`United States`/`$100`/`material_supply` defaults) — so simply opening `/new-quote` never creates an empty draft. The estimator prefill effect is now gated on `!hydrating` so it can't clobber a draft's saved value.
    - **Resuming**: `/new-quote?draft=<id>` (`validateSearch` with `z.coerce.number().int().positive().optional().catch(undefined)` — a junk value opens a blank form rather than erroring). Restores every field, the whole grid, custom columns and attachments; shows a "Draft" badge and a live "Draft saved 2 min ago" status; a draft that no longer exists shows an amber explanation instead of a silent blank form.
    - **Drafts list** (`index.tsx`): new `DraftsCard` between the KPI cards and the filter pills, plus a local `fmtAgo()`. It **returns null when there are no drafts**, so the page is byte-identical for anyone not using the feature. Each row shows title (project name → customer → "Untitled draft"), customer, fixture-row count, file count, last-saved time, and Continue / Delete. Query key `["project-drafts"]`, invalidated after delete.
51. **Validation**: `bun run build` ✓, `bun run db:generate` + `db:migrate` + `db:status` ✓ (`project_drafts` present), `bunx biome check --write` on all 6 changed files ✓ (only pre-existing findings remain: the baseline dropzone `noStaticElementInteractions` here, and `IconFlag`/`prevFilterRef`/`noArrayIndexKey` in `index.tsx` — all confirmed present before this change; one *new* `noArrayIndexKey` I introduced on the saved-attachment list key was fixed properly by keying on `s3Key`), `bun run test` (165/170 — the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` failures, cause re-confirmed as `useSearch` outside a `RouterProvider`, which predates this change since `index.tsx` already used `Route.useSearch()`). **Full browser run end to end** (auth-cookie + `auth.me` stub from entry #38): Save Draft correctly disabled on an untouched form and enabled after typing; **auto-save fired with no click at all** ("Draft saved just now") and the DB held exactly **one** row (no revision spam) after many further edits; added 2 grid rows, a custom column, incentives + amount + program, a general note and a CSV attachment, and verified in Postgres that all of it round-tripped inside the payload (including `attachedFiles[0].s3Key`); navigated to `/`, confirmed the Drafts card listed it as "2 fixture rows · 1 file · saved 1 min ago", clicked **Continue** and verified every restored value in the DOM (customer/address/city/note/incentive amount/program, both grid rows with qty 120, and the attachment showing its "Saved" badge); edited the project name, confirmed it updated the same draft rather than creating a second; clicked **Create Project** → landed on `/quote/3`, and confirmed in Postgres that the project/quote/2 fixture line items were created, the `files` row was linked to the project **reusing the draft's existing S3 key**, its bytes were still intact (`"fixture,qty\nE2T8,120\n"`), the draft row was gone and the Drafts card disappeared. Separately verified the discard path: created a throwaway draft with an attachment, captured its S3 key from the payload, deleted it from the card, and confirmed the row disappeared **and** the S3 object was removed while the project-owned object from the earlier test was untouched. All test rows, S3 objects and scratch scripts were deleted afterwards (projects/quotes/line_items/files/project_drafts all back to 0). **Sandbox caveat**: the platform `/users/me` API is unreachable here, so `getCurrentUser()` returned the designed `"unknown"` fallback and `ownerKey` was `"unknown"` for every test draft — the per-user scoping logic itself (`WHERE owner_key = ?` on list/get/update/delete) was therefore exercised but not proven against two *distinct* real accounts; that needs a check on a deployed environment where the platform API responds.

52. **Bug fix + new sidebar page — "I am not able to see draft projects on UI"** (reported right after entry #50 shipped; the user also asked for a sidebar entry).
    - **Root cause of the invisible drafts — a stale react-query cache, not a save failure.** Reproduced exactly: a draft row existed in Postgres (`title: "Wacker Dr Retrofit"`) while the UI insisted "No drafts yet". `src/router.tsx` sets a **global `staleTime: 5 * 60 * 1000`** for every query, and nothing invalidated `["project-drafts"]` after `saveDraft`. So the realistic sequence — open the app (drafts query runs, returns `[]`, cached fresh for 5 minutes) → fill the form (draft saved) → navigate back client-side — served the cached **empty** list and did not re-fetch. The draft only appeared after a hard reload or once 5 minutes elapsed. **Fix (two parts, both needed)**: the drafts query now overrides the global default with `staleTime: 0` + `refetchOnMount: "always"` (it tracks something the user is actively changing, so the 5-minute default is simply wrong for it), and `persistDraft()` in `new-quote.tsx` invalidates `DRAFTS_QUERY_KEY` after every successful save — including auto-saves. Also added a `["dashboard"]` invalidation after Create Project, which had the same class of staleness (a brand-new project could be missing from the projects list for up to 2 minutes).
    - **New page `/drafts` + sidebar entry** (`src/routes/_protected/drafts.tsx`, `src/components/layout/index.ts`): "Drafts" now sits directly under "Projects" in the sidebar (`IconFileDescription`), with breadcrumb support coming free from the `routes` lookup in `app-header.tsx`. The page handles all four states explicitly per this file's rules — loading skeletons, an empty state that explains how drafts happen and links to `/new-quote`, a query-error state, and a "database not configured" state gated on `caps?.databaseEnabled === false`.
    - **Shared component to stop the two lists drifting** (`src/components/drafts/draft-list.tsx`, new): `useDrafts()` (query + delete mutation + pending id) and `DraftRows` (the row layout, meta line and Continue/Delete buttons) are now used by BOTH the new page and the home-page `DraftsCard`, which was rewritten to consume them — the duplicated row markup and the local `fmtAgo()` copy in `index.tsx` are gone, and `DRAFTS_QUERY_KEY` is exported so invalidation can't drift out of sync either. The home card additionally gained a "View all" button linking to `/drafts`, and still renders nothing when there are no drafts.
    - **Note for whoever reads entry #50's validation**: that entry's browser run passed because it navigated with full page loads (`page.goto`), which bypasses the cache — the bug only shows on client-side navigation after a save in the same session. Worth remembering when validating anything list-shaped in this app: **a `page.goto` per step can hide exactly this class of staleness bug.**
53. **Validation**: `bun run build` ✓, `bunx biome check` on all 4 changed/new files ✓ (only `index.tsx`'s 4 pre-existing findings — `IconFlag`, `prevFilterRef`, 2× `noArrayIndexKey` — all present at baseline; the one new `noArrayIndexKey` I introduced in `drafts.tsx`'s skeleton loop was fixed by keying on literals), `bun run test` (165/170 — the same 5 pre-existing router-mock failures). **Browser-verified** (auth-cookie + `auth.me` stub from entry #38): sidebar now reads Projects / **Drafts** / Audits & Files / Approvals / Team / Settings / Profile / Lumen AI, and the breadcrumb reads "Drafts"; the empty state renders with a working "Start a project" button. **The exact reported failure was reproduced and then re-tested against the fix**: visited `/drafts` (list cached as empty) → created a draft in the same session **without any reload** → clicked the sidebar link → the new draft appeared immediately ("Cache Bug Repro · saved just now") where it previously did not. Also confirmed: the home card lists the same drafts with a working "View all" → `/drafts`, Continue from the page restores the form (`?draft=1`, customer/project name/grid row all correct), and Delete removes the row from the list right away. Test drafts were deleted afterwards (0 rows).

54. **Drafts are now visible to every admin, not just their creator** (requested: "Draft project will shown to all admin users, not the creator"). Entry #50 made drafts strictly private (`WHERE owner_key = <caller email>` on every read/write); this widens that to an explicit admin exception while keeping ownership recorded.
    - **Role resolution** (`src/server/currentUser.ts`, new `isCurrentUserAdmin()`): reads `app_users` (the Team page), mirroring `@/server/appAccess`'s open-vs-restricted split. `app_users` **empty** → nobody has configured a team, so no roles exist and every workspace member has full access (open mode) → treated as admin, otherwise the feature would look broken on a fresh install with a deliberately empty team list. `app_users` **non-empty** → the caller's platform email must match a row with `role = "admin"` and `status <> "inactive"`. Never throws; any failure (no DB, platform API down, unidentifiable caller) resolves to `false`, i.e. the caller keeps their own private scope. **This is a fail-closed default on top of a fail-open one:** `getCurrentUser()` already degrades to the shared `"unknown"` bucket when the platform API is unreachable, and such a caller is never treated as an admin.
    - **Service** (`draftService.ts`): `listDrafts` drops the owner filter for admins (via drizzle's documented `where(undefined)` so the query shape is unchanged), and `getDraft`/`deleteDraft`/`saveDraft` match on id alone for admins instead of id + owner. `saveDraft`'s admin branch deliberately writes only the *content* columns — **`ownerKey`/`ownerName` are never overwritten**, so an admin continuing someone else's draft edits it in place instead of silently forking a copy owned by themselves (which is what the pre-existing "zero rows matched → insert" fallthrough would otherwise have done, see entry #50). `listDrafts` now returns `{ drafts, isAdmin }` rather than a bare array, and each row carries `ownerName` + `isOwn`.
    - **UI**: `draftMeta()` adds "by Alice Smith" to any row the viewer didn't start (never shown to non-admins, for whom `isOwn` is always true); `/drafts` and the home `DraftsCard` swap their wording on `isAdmin` ("As an admin you can see and continue everyone's" vs "Only you and admins can see these"); `/new-quote?draft=<id>` shows a "Started by <name>" badge when an admin opens someone else's.
55. **Fixed the dead end after Create Project — the intake form can now be reopened and the quote rebuilt** (reported: "Create Project → it shows quote, there is no way to redirect from quote to this form, and rebuild the quote"). Previously `createProjectFromIntake` was create-only, the backing draft was deleted on submit, and `/new-quote` accepted no project id — so every value that doesn't survive the projection to line items (labor **minutes**, markup %, misc/incentive per fixture, the four budgets + notes, material-supply mode, custom-column formulas) was unreachable the moment the project existed.
    - **Storage** (migration `0016_productive_nehzno.sql`): `projects.intake_snapshot` (JSON text) + `projects.intake_snapshot_version`. The snapshot is the form's own state — typed as `IntakeSnapshot = DraftPayload`, i.e. **the same type the draft table stores**, so one form can't drift from the two things that persist it. `attachedFiles` is blanked on write and always refilled from the live `files` rows on read, since files can be added/removed on `/audits` after a save.
    - **Service** (`projectIntakeService.ts`, restructured): `projectColumnsFromIntake` / `equipmentSeedsFromIntake` / `lineItemRowsFromIntake` / `attachIntakeFiles` / `recomputeQuoteTotals` are now shared builders used by **both** `createProjectFromIntake` and the new `updateProjectFromIntake`, so create and rebuild can never produce different rows from the same form. New `getProjectIntake(projectId)` returns the stored snapshot, or — for projects created before this shipped — `reconstructSnapshot()`, which rebuilds the form from the project's columns, the quote's `customColumns` and its line items (labor minutes derived back from `laborCostPer ÷ rate × 60`, `materialMarkupPct` 0.25 → 25, equipment descriptions matched back to the four budget labels by their `"<label> — <notes>"` shape, everything else treated as an additional item). The UI says so explicitly rather than pretending it's exact.
    - **Rebuild semantics**: `updateProjectFromIntake` takes a version snapshot first (new plain `saveQuoteSnapshotFor()` extracted from `snapshotService`'s server fn so it's callable server-side without a round trip), updates the project columns and quote header, **replaces** all line items for the quote, deletes only the attachments explicitly removed in the form (`removedFileIds` — an explicit list, not a diff, so a file added elsewhere between load and save can't be caught in a race), recomputes totals and writes an audit-log entry. Identity fields (`referenceCode`, `status`, `createdAt`) are never touched — they belong to the project, not the form.
    - **Route** (`new-quote.tsx`): `validateSearch` gained `project`, which switches the page into edit mode — title "Edit Project", the quote number as a badge, a banner explaining that saving replaces the quote's lines (plus warnings for a reconstructed form and for an already-sent quote), Cancel + back arrow returning to the quote, "Save & Rebuild Quote" instead of "Create Project", and **draft auto-save disabled entirely** (the work belongs to the project; verified no `project_drafts` row is written while editing). Both hydration paths now share one `applyPayload()` so a restored field can't be handled in one and forgotten in the other.
    - **Quote page**: a visible "Edit intake" button in the action bar (next to Edit, hidden once the quote is sent) → `/new-quote?project=<id>`. Uses a plain `title` rather than a Tooltip because this app's Base UI `TooltipTrigger` renders its own `<button>` (entry #33). **Real pre-existing bug fixed while wiring it:** `QuotePage` had no `useNavigate()` at all — only the `ActionBar` did — so the page's own "Duplicate quote" handler referenced an undefined `navigate`, threw a `ReferenceError` inside its `try`, and showed a generic "Failed to duplicate quote." toast *after* successfully duplicating. Added the missing hook.
56. **Download CSV for the Job Costing spreadsheet** (requested; confirmed to appear in both places). New `src/lib/csv.ts` — `toCsv()` (RFC 4180 quoting; also prefixes a leading `=`/`+`/`-`/`@` with `'` so a description can't be executed as a spreadsheet formula), `downloadCsv()` (UTF-8 BOM, without which Excel mangles the "—" used in budget labels) and `slugify()`. **On the form**: a CSV button in the Job Costing card header exports the grid straight from state — every fixed column, every custom column (formula columns as their computed value), Labor $/fixture, Material Sell, Unit Price, Subtotal, line notes, then the same four totals shown in the footer. Works before the project has ever been saved. **On the quote**: "Job costing CSV" in the Download menu, built from the saved line items in the same column order (plus a Kind column, since equipment rows live in the same table) and the quote's real totals; unit price/line total come from `summary.lineCalcs`, which is a **parallel array indexed by position, not by line-item id**.
57. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (both new columns confirmed via `information_schema`), `bun run build` ✓, `bunx biome check` on all 10 changed/new files ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning in `new-quote.tsx`; the new files are clean), `bun run test` (165/170 — the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every prior entry), `bunx tsc --noEmit` introduces no new errors in any changed file. **Full browser run** (auth-cookie + `auth.me` stub from entry #38): filled the form (customer/project/address/city/note, $1,500 equipment budget, one 120-qty fixture row) and checked the live total against hand math ($10,365 = 120 × ($25 labor + $48.875 material sell) + $1,500); downloaded the form CSV and verified every cell; created the project and confirmed in Postgres that the project, quote, both line items, the totals **and** `intake_snapshot` were written and the draft row was gone. Clicked **Edit intake** → the form reopened at `?project=2` with all 7 grid cells, the note, the budget and every project field byte-identical; changed qty 120→200, budget →$2,000 and added a second fixture row; waited past the auto-save window and confirmed `project_drafts` stayed empty; saved and confirmed in Postgres that the old line items were replaced (3 new rows), totals recomputed to $18,540 (hand-checked), a `quote_snapshots` v1 row preserved the previous $10,365 state, and an audit-log entry was written. Downloaded the quote's Job costing CSV and verified all three lines plus totals. Then nulled the project's snapshot to simulate a pre-existing project and reopened the form: the "rebuilt from the quote itself" banner appeared and every value — including the derived labor minutes and markup — came back identical, same $18,540 total. **Drafts**: seeded two drafts under different owners; with `app_users` empty the list showed both with "by Alice Smith" on the other person's and the admin wording; after adding a Team admin row (making the sandbox's unidentifiable caller a non-admin) the same page showed only the caller's own draft with the private wording; continuing the other person's draft as an admin and editing it updated **that** row in place with `owner_key`/`owner_name` still Alice's — no forked copy. Role matching was verified directly against the DB for an active admin (true), an estimator (false), an inactive admin (false) and an unknown email (false). All test rows were deleted afterwards (projects/quotes/line items/drafts/app_users/files/snapshots/audit log all back to 0).

58. **"Move back to form, from Quote is missing" — re-reported after entry #55 shipped.** Measured the existing button first: it rendered at 500/768/900/1024/1280/1440px with no clipping (`document.documentElement.scrollWidth === clientWidth` throughout), so it was not a layout bug. Three real gaps were found instead, and all three are fixed. (a) **It was hidden once a quote's status was `sent`** (`quote.status !== "sent" &&` around the button) — the one case where a person most needs to go back and re-cost is a quote they've already sent, and for those it genuinely did not exist. Now shown for every status; the form already warns that rebuilding changes what the customer was quoted. (b) **"Edit intake" didn't read as "go back to my form"** — relabelled **"Edit Form"** (and "Edit project form" in the ⋯ menu, "Edit form"/"Form" on the projects list). (c) **The quote page was the only route back.** There are now four: the toolbar button, the ⋯ More-actions menu, a **Form** button on every projects-table row, and **Edit form** in the project preview modal — so the form is reachable without opening the quote at all. Note for whoever reads a future report of the same thing: a **published** app only picks these up on its next publish; the preview always runs current source.
59. **Every column of the Job Costing sheet is now configurable, and a new project is seeded with them** (requested: "Make all columns configurable… while creating a new project we need to seed the columns… column name can be updated… show the editable formula on these default columns too… columns can be rearranged… check formula is working fine, do QA"). Previously the sheet had two unequal classes of column: eleven hardcoded in JSX (not renameable, not movable, their arithmetic invisible) and the user's own added ones (fully configurable). That distinction is gone.
    - **One model, `src/lib/sheetColumns.ts` (new, unit-tested).** A column is `{ key, label, type, formula, format, role? }`. **`role` is the whole trick**: it binds a column to what it feeds on the quote (`qty`, `materialCost`, `unitPrice`, …) so the label is free text and purely cosmetic. Rename "Qty" to "How many?" and every formula, the submit mapping, the labor-only/incentives visibility rules and the quote itself carry on unaffected. `defaultSheetColumns()` seeds twelve — including **Labor $/fixture, which the sheet always calculated but never showed** — each calculated one carrying its real formula (`labor_minutes / 60 * labor_rate`, `material_cost * (1 + markup_pct / 100)`, `labor_cost + material_sell + misc_cost`, `unit_price * qty`) visible and editable in its settings, with "Restore standard" to put it back.
    - **Backwards compatibility, `ensureSeededColumns()`**: a sheet saved before this only stored the user's extra columns, so it has no roles at all — the seeds are prepended and the extras keep their place after them. Verified against a simulated pre-existing project (snapshot nulled, `customColumns` holding one legacy column): reopened as the twelve standard columns plus "Zone", with the legacy per-row value ("North Wing") intact.
    - **Formulas resolve by dependency, not by column order** (`evaluateSheetRow`). Repeated passes resolve whatever now has its inputs, so a formula may reference a column to its right or one added later — moving a column is a display change and must never alter a number (test: Subtotal dragged to position 1 still computes). A pass that resolves nothing ends it: those cells report **"Check formula"** with a plain-English reason (unknown name vs. two columns referencing each other) instead of silently rendering 0. Deleting a calculated column doesn't break formulas that reference it — `labor_cost`/`material_sell`/`unit_price`/`subtotal` keep answering with the standard arithmetic unless a formula column has claimed that name.
    - **Reordering is pointer-based, not HTML5 drag-and-drop.** Native DnD from a small control inside a sticky table header did not fire at all (verified: `dragTo` produced no reorder, no `dragstart`), and can't be driven by touch. The grip now uses `pointerdown` + window `pointermove`/`pointerup` with `document.elementFromPoint` hit-testing against `th[data-col-key]`, showing a drop-target ring. **Move left / Move right** buttons in each column's settings do the same thing without a pointer.
    - **Removal is allowed on every column**, with a warning naming the consequence for the seven that feed the quote's money; a **Reset columns** control restores the standard twelve. Removing a pricing column keeps each row's last value (so the quote maths still holds) but takes away the ability to edit it — which is what the warning says.
    - **Persistence**: the whole layout (roles, order, labels, formulas) goes into `quotes.customColumns` and the project's intake snapshot, so Edit Form and the draft round-trip restore the exact sheet. `lineItems.customFields` still stores **only role-less columns**, and `parseCustomColumns` on the quote page now filters out anything with a role — without that, the quote's "additional columns" footnote would have repeated every standard price a second time. Per the product decision, renamed labels are a **form-only** concern: the quote document keeps its standard column names.
60. **Two pricing corrections, so the sheet and the quote can't disagree.** (a) **Misc/fixture was being charged per line but left out of the quote's subtotal** — `computeQuote` put `miscCostPer` inside `pricePerFixture` (entry #25) but never added it to any accumulator, and `subtotal = materials + labor + equipmentAndRecycling`. So a quote's line totals did not add up to its own subtotal, and every dollar of Misc/fixture typed on the intake form silently vanished from the amount charged. Subtotal is now `materials + labor + misc + unitPriceAdjustment + equipmentAndRecycling`, i.e. exactly Σ(line totals) + equipment, with a test asserting that identity. (b) **A rewritten pricing formula now reaches the quote**: `line_items.unit_price_override` (migration `0017_lowly_vindicator.sql`) holds the sheet's own price per fixture, written **only** when it differs from the standard labor + material sell + misc by more than half a cent — an ordinary quote stores nothing and is priced exactly as before. It is derived from the line's *subtotal ÷ qty*, so a rewritten **Subtotal** formula is honoured as well as a rewritten Unit Price. Editing any cost field of such a line on the quote page clears the override (`saveEdit` diffs against the loaded row), handing control back to the standard calculation — otherwise a manual edit would appear to do nothing.
61. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓, `bun run build` ✓, `bunx biome check` on all changed files ✓ (only the pre-existing baseline findings — the dropzone `noStaticElementInteractions` here and the long-standing `index.tsx`/`quote.$projectId.tsx` unused-var/array-index-key/exhaustive-deps ones; the new files are clean), `bun run test` **200/205** (was 165/170 — **+35 new tests**, same 5 pre-existing router-mock failures). New `src/lib/__tests__/sheetColumns.test.ts` (26) covers seeding, legacy re-seeding, role-based read/write, formulas resolving out of order, rename-then-reference, deleted-column fallback, a user's replacement formula propagating to dependants, circular/unknown/empty-formula reporting, labor-only zeroing, and reordering; `pricing.test.ts` gained 9 covering misc-in-subtotal, the line-total identity, and the override (applied, reported, ignored when blank, netting incentives, leaving margin reporting untouched). **Browser QA** (auth-cookie + `auth.me` stub from entry #38, 1600×950): seeded sheet renders 11 columns (incentive correctly absent until incentives are on) with editable headers; hand-checked arithmetic (30 min @ $100 = $50 labor, 40 × 1.15 = $46 material sell, +$5 misc = $101 × 10 = $1,010); renamed Qty → "How many?" and confirmed every formula still computed **and** that a new column `how_many / 4` resolved to 2.5; edited the Unit Price formula to `… + 10` and watched Unit Price, Subtotal and the project total move to $111/$1,110/$1,110 together; moved a column two places with **Move left** and the row's cells followed; **pointer-dragged** "Misc/fixture" onto "Qty" (drop ring shown, order and cells both updated); broke a formula and got "Check formula" plus the explanatory tooltip, then **Restore standard** brought back `labor_cost + material_sell + misc_cost`; deleted "Markup %" through its warning and then **Reset columns** restored the standard twelve in order; renamed "Material Cost" → "Parts cost" and switched to **Labor Only** — it and Markup %/Material Sell disappeared (role-based, survives renaming) and the total fell to $550; toggled incentives on and the Incentive/fixture column appeared. End-to-end: created a project from a customised sheet and confirmed in Postgres `unit_price_override = 111.00`, `grand_total = 1110.00` (matching the form exactly, and proving the misc fix — the old code would have said $960), and that all twelve columns with their roles, renamed label and edited formula were saved in both the intake snapshot and `quotes.customColumns`; **Edit Form** restored the renamed column and the edited formula and re-showed $1,110; the CSV exported the user's names in the user's order; a manual labor edit on the quote page cleared the override to null. Also re-verified arrow-key cell navigation against the new column order, and a draft save/continue round trip preserving a renamed column and a formula column. All four routes back to the form were confirmed present and working (toolbar, ⋯ menu, projects row, project modal). All test data deleted afterwards (every table back to 0 rows). Bumped `APP_VERSION` to `v1.8.0`.
62. **Job Costing header pass — resizable columns, and a much quieter header row** (requested as four items: "expandable width, similar to spreadsheet", remove the reorder grip, remove the column-type badge, "gear icon to show on hover only on headers").
    - **(a) Columns are dragged to width, like a spreadsheet.** Each header carries a grip straddling its right-hand gridline: press and drag to resize, double-click to put the column back to its standard width. The gesture is pointer-based for the same reason the rest of this sheet is (see #59) — it works with a mouse, a finger and Playwright alike. Widths are clamped to 64–640px (`clampColumnWidth`) so a column can neither vanish nor run away, and the whole page takes a `col-resize` cursor plus `user-select: none` while dragging so the cursor doesn't flicker and text isn't selected as the pointer sweeps across the grid. **The width is painted straight onto the `<col>` element during the drag** (via `colRefs`) and only committed to `columns` state on pointer-up — on a sheet with many rows, a `setState` per `pointermove` re-renders every cell and the drag visibly lags.
    - **The sheet is now `table-fixed` with a real `<colgroup>`, which is what makes (a) work at all.** Under the previous auto layout, `w-*`/`min-w-*` are only hints — the browser redistributes space by content, so a dragged width would not have been honoured (this is the same class of problem as entries #37 and #42). Fixed layout means the specified width IS the rendered width; per CSS 2.1 the table grows past its container when the columns sum wider, so the sheet keeps scrolling inside its own wrapper and the page still has no horizontal overflow (entry #31's fix preserved — re-measured). Two consequences had to be handled explicitly: the header's rename `<Input>` needed `min-w-0` (a flex item's `min-width: auto` is its content's min-content, which for an input is derived from its `size` attribute and would have blown a narrow column open), and computed cells got `overflow-hidden text-ellipsis` so a long calculated value is clipped instead of ignoring the width. A trailing auto-width `<col>` plus one empty spacer cell per row soaks up leftover space, so a narrow sheet does not stretch its columns out of the widths they were given.
    - **Widths persist**: `SheetColumn.width` is optional and only written once a column has actually been dragged — an untouched column has no stored width and follows `columnWidth()`, so the standard sizing can change in a later release without overriding anyone's deliberate choice. Threaded through `DraftCustomColumn`, `CustomColumn`, `quotes.customColumns`, the project's intake snapshot and `reconstructSnapshot()`, so drafts, Edit Form and pre-snapshot projects all reopen at the same widths. No migration — both columns are already free-form JSON.
    - **(b) The drag-to-reorder grip is gone.** Reordering is unchanged otherwise and still available from each column's gear → **Move left / Move right**; the pointer-drag effect, `draggingColumnKey`/`dropTargetKey` state and the drop-target ring were removed with it. `moveColumn()` in `@/lib/sheetColumns` is untouched and still tested. **This deliberately reverses part of entry #59** — read this entry as the current intent, not a regression.
    - **(c) The text/number/formula type badge is gone** from the header, along with `COLUMN_TYPE_ICON` and the three icon imports that fed it. A formula column is still legible at a glance from its existing tinted header/cells, and the column's name now carries a `title` naming its formula.
    - **(d) The gear only appears on hover.** `opacity-0 group-hover:opacity-100` (not `hidden`), so it holds its place in the header row and nothing shifts when it fades in; it also stays visible while its own panel is open (`data-[popup-open]`, Base UI's attribute on the trigger) and when reached by keyboard (`focus-visible`). The card description was reworded to say so, since the gear is no longer self-evident.
63. **Validation**: `bun run build` ✓, `bunx biome check --write` on all changed files ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning), `bunx tsc --noEmit` introduces no new errors in any changed file, `bun run test` **205/210** (+5 new width tests in `sheetColumns.test.ts`; the same 5 pre-existing router-mock failures as every prior entry). **Browser-measured** (auth-cookie + `auth.me` stub from entry #38, 1600×950): every column renders at exactly its specified width (190 text / 124 value) and `table-layout` is `fixed`; **0** reorder grips and **0** type badges remain in the DOM; the gear measures `opacity: 0` at rest, `1` on hover, `0` again when the pointer leaves, and `1` while its popover is open. Resize: dragged Qty +100px and watched it go 124 → 224 live during the drag, commit on release, and the body cell below track it to the pixel (same left edge, same width); dragged 500px left and it stopped at the 64px floor; double-clicked the grip and it returned to 124. Header↔value alignment re-measured across **all** columns after resizing — zero columns off by more than 1px, in both Material Supply and Labor Only mode. Widened Existing Fixture Type to 586px and confirmed the table scrolled inside its own wrapper (2037 vs 1120) while `document.documentElement.scrollWidth === clientWidth` still held. Arithmetic re-checked live (30 min @ $100 = $50 labor, 40 × 1.15 = $46, unit $96, subtotal $960); Move left/right still reorders and widths follow their column; a newly added column gets the standard width; ArrowDown still moves to the same column on the next row; full-screen mode still honours the widths and locks page scroll. **Persistence proved end to end in Postgres**: the 586px width auto-saved into the draft payload (untouched columns storing nothing), came back on `?draft=1`, survived Create Project into `quotes.custom_columns` **and** the intake snapshot (`grand_total = 960.00`, matching hand math), came back on `?project=1`, and — after deliberately nulling `intake_snapshot` to force the reconstruct path — came back there too. All test data deleted afterwards (projects/quotes/line items/drafts/files back to 0 rows). Bumped `APP_VERSION` to `v1.8.1`.

64. **Plain-English explanations on the jargon — an ⓘ beside a title, tooltip on hover** (reported: "there are some fields where user dont understand the meaning of term, or the logic behind that… hovering on information icon, a tooltip should show content", citing "Grid Subtotal" and "Estimated Total"). Two new files carry the whole feature; the routes only place the icons.
    - **`src/components/info-hint.tsx` (new)**: `InfoHint` (the ⓘ + tooltip) and `LabelWithHint` (a field label with one attached). Notes for whoever touches it: this app's `TooltipTrigger` is Base UI and **renders its own `<button>` with no `asChild`** (same gotcha as entries #33/#44), so the icon goes *inside* the trigger and never in a nested button; `LabelWithHint` puts the icon **beside** the `<label>`, not inside it, because a button nested in a label also activates the field it labels; the popup is `whitespace-pre-line` so an explanation can put its formula on its own line; and the trigger is `print:hidden` — verified the icons are absent from a printed/PDF'd quote, which must keep reading as a document.
    - **`src/lib/fieldHelp.ts` (new)**: every explanation, in one place, because the same term appears on the form, on the costing sheet and on the quote and must read identically in all three. `FIELD_HELP` (intake form), `QUOTE_HELP` (quote document) and `ROLE_HELP` + `columnHelpText()` for the sheet. **`ROLE_HELP` is keyed by the column's `role`, not its label** — per entry #59 a column can be renamed to anything, so a label-keyed map would have silently lost its explanation on rename (verified: renaming Qty → "How many?" still explains quantity). `columnHelpText()` appends "Calculated as: <formula>" for a formula column, reading the column's **current** formula, so a rewritten one is described accurately rather than by the standard arithmetic it replaced.
    - **Where they are**: intake form — Internal Labor Rate, Material Supply/Labor Only/Mix, Incentives + amount + programme, Overall budgets (and each of the four), Additional overall items, File Upload, every Job Costing column heading, and all four totals (Fixture Qty, Grid Subtotal, Budgets + Items, Estimated Project Total, plus the same strip in full-screen). Quote page — Materials, Labor, Equipment & Recycling, Subtotal, ComEd Incentive, Made-in-IL Bonus, Net Project Investment, Deposit, the Scope stats (Fixture count, Load reduction, Project model), the internal Material margin / Margin % / Target readout, and the four energy stat cards (which gained a `help` field on the existing `statCards` config array rather than a second parallel list).
    - **The sheet header was restructured to make room, and ended up wider than before.** Dropping the ⓘ into the header's flex row cost the rename input ~20px, measured — and those headings were **already** clipped at the standard 124px column width (e.g. "Labor Min/fixture" needed 115px in an 85px box). So the ⓘ and the gear now sit in an **absolutely-positioned cluster floating over the right-hand end of the heading** (`opacity-0`, revealed on `group-hover` / `focus-within` / `has-[[data-popup-open]]`), taking the input out of flow competition entirely: measured 65px → **107px** of usable heading width, i.e. 10 of the 11 seeded headings now render un-clipped where only 1 did before this change. The cluster is a `bg-muted` chip with a ring so it reads as a floating control over the text it covers, and sits at `right-1.5` to stay clear of the resize grip's `-right-1` hit area.
65. **Validation**: `bun run build` ✓, `bunx biome check --write` on all changed files ✓ (only the pre-existing baseline dropzone `noStaticElementInteractions` warning; the two new files are clean), `bunx tsc --noEmit` introduces no new errors in any changed file, `bun run test` **205/210** (the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every prior entry). **Browser-verified** (auth-cookie + `auth.me` stub from entry #38, 1600×950): 25 hints render on the intake form and 13 on `/quote/1` (the 4 energy cards correctly absent — that quote has no wattage data); hovered Internal Labor Rate, Grid Subtotal, Estimated Project Total, Material Sell, Unit Price and Net Project Investment and read back the exact expected text, and confirmed a tooltip closes when the pointer leaves. Sheet header: cluster measures `opacity: 0` at rest, `1` on header hover and `1` while the gear popover is open; the gear still opens; Material Sell's tooltip includes its formula line; a renamed column keeps the right explanation and its ⓘ is announced as `What does "How many?" mean?`; a user-added column gets the generic explanation. Layout re-checked: heading input widths 65 → 107px, `document.documentElement.scrollWidth === clientWidth` (entry #31's fix preserved), column widths unchanged at 124px, and the quote's totals amounts still share one right edge (935px on all 8 rows). Full-screen mode: the tooltip renders **above** the `z-50` overlay (verified with `elementFromPoint`). Test draft created by the browser run was deleted afterwards (`project_drafts` back to 0; the pre-existing project 1 was left untouched). Bumped `APP_VERSION` to `v1.8.2`.

66. **Documents attached during intake are now visible from the quote** (reported: "we are uploading documents while creating a quote or project, there is no way i can see them after creating a quote"). The files were never lost — `attachIntakeFiles()` has always inserted a real `files` row per attachment (entry #46) and they showed on `/audits` — but **nothing on the quote page ever rendered them**: `getQuotePageData()` returns `{project, quote, lineItems, settings, summary}` and has no files at all, and `listFilesByProject()` (`fileService.ts`) had been sitting written-but-uncalled since it was added. So the only route to a quote's own paperwork was to open a different page and match it up by project name. Confirmed with the user first: quote page only (not the project modal), and view + download + add-more (no delete — deletion stays on `/audits`, which already has a confirmation flow).
    - **`src/components/documents/project-documents-card.tsx` (new)** — `ProjectDocumentsCard({ projectId })`. Keyed by **project** id, not quote id, because `files` has no `quote_id`: the link is `files.project_id → projects.id` and `quotes.project_id → projects.id`, so the quote's documents are by definition its project's documents (one quote per project in practice, `quotePageService.ts`). This also means a file attached from any surface — intake form, resumed draft, `/audits`, this card — shows up here with no extra plumbing.
    - **Placed OUTSIDE `#quote-full-doc`, and `print:hidden`.** These are internal reference files and must never read as part of the customer-facing document. Two independent reasons it's safe: `buildQuotePdf()` is a programmatic jsPDF text builder driven by `data`, not by the DOM (the `elementId` argument to `generatePdf` is vestigial — see entry #12's comment block), so a new DOM node cannot leak into a PDF; and `print:hidden` covers browser print/Ctrl-P. **Verified both**, don't assume — downloaded the real "Full quote PDF" and grepped its bytes for the document filenames and the word "Documents": zero matches, while "Fixture Schedule"/the project name were present.
    - **`staleTime: 0` + `refetchOnMount: "always"` on the query.** `router.tsx` sets a **global 5-minute `staleTime`**, which is wrong for a list the user mutates from two different pages — this is exactly the bug class of entry #52 (drafts invisible for 5 minutes). Belt and braces: the card overrides the global default, **and** every writer invalidates. `/audits`' upload and delete now also invalidate the **prefix** `["project-files"]` (react-query prefix matching, so one call covers whichever quote page is mounted); `updateProjectFromIntake` invalidates `["project-files", projectId]` + `["files"]` (a rebuild can add or remove attachments via `removedFileIds`); `createProjectFromIntake` invalidates `["files"]` (its attachments are brand-new rows). **This was verified by client-side navigation, not `page.goto`** — per entry #52 a `goto` per step bypasses the cache and would hide the bug entirely.
    - **Uploader**: multi-file, appends rather than replaces, de-dupes on `name|size|lastModified`, and resets `input.value` after each pick (without which the native input never re-fires `onChange` for an identical filename, so removing a file and re-picking it silently does nothing — same three traps as entry #46). The upload loop is **per-file fault-isolated**: one unreadable file can't lose the rest, and the toast reports the successes and the failures separately. Files are linked to this project on the way in, so no "which project?" selector is needed (unlike `/audits`' dialog). Shows an explicit warning when `caps.s3Enabled` is false, since in that case only the name/size persist.
    - **`src/components/documents/file-type-icon.tsx` (new)** — the file-type icon switch existed in **three** near-identical private copies (`audits.tsx`, `FilePreviewModal.tsx`, `new-quote.tsx`), and this card would have been a fourth, so it's now one shared `FileTypeIcon` plus `fmtFileSize`/`fmtFileDate`. `audits.tsx` and `FilePreviewModal.tsx` were switched over (`new-quote.tsx`'s returns a different shape and was left alone); the shared version also covers `svg`/`doc`/`docx`/`txt`/`md`, which the `audits.tsx` copy didn't. **Note** `fmtFileSize` rounds up to a **1 KB floor** — `/audits` renders a 43-byte file as "0 KB", which reads as an empty/broken file.
    - **Rows are gated on `s3Key`**: a metadata-only row (uploaded before storage was configured) shows "Name only — file content wasn't stored" and both actions are disabled with an explanatory `title`, rather than offering a Preview that can only fail. Preview reuses `FilePreviewModal` and Download reuses `getFileDownloadUrl`, so behaviour is identical to `/audits` by construction. **Known, pre-existing and shared with every other download surface in this app**: the saved filename is the S3 key's basename (`1787…-0-Site Audit - Wacker.csv`), because the `download` attribute is ignored on a cross-origin presigned URL — the extension and bytes are correct, only the timestamp prefix is cosmetic. Not changed here; fixing it properly means a `response-content-disposition` on the presigned URL and belongs with `getFileDownloadUrl`, not this card.
67. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` introduces **no** new errors (the two new files are clean; the 3 findings in touched files — `FilePreviewModal`'s unused `Skeleton`, `audits.tsx`'s unused `Empty` import and unused `id` param — were all confirmed pre-existing and left alone), `bunx biome check` clean on the new files and unchanged (baseline-only findings) on `quote.$projectId.tsx`, `bun run test` **205/210** (the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every entry above). **Full browser run reproducing the exact reported flow** (auth-cookie + `auth.me` stub from entry #38): filled the intake form, attached **two** files via the form's dropzone, created the project, landed on `/quote/1` — the Documents card renders both with a count badge of 2, correct sizes/dates/type badges (this is the reported bug, now fixed). Previewed the CSV and read back its exact cell values (`E2T8/120/32`, `BR Can/40/18`) in the parsed-spreadsheet view; downloaded it and **diffed the bytes against the source file — identical**. Opened "Add documents", picked 2 files, re-picked one of them and confirmed the list stayed at 2 (de-dupe), removed one, switched the type to ESCO, uploaded — the card refreshed **in place** to 3 rows with the new row correctly badged "ESCO list", no reload. Cross-surface sync proved in **both** directions by client-side navigation only: `/audits` listed all 3 rows against "Wacker Dr Retrofit"; deleting one there and navigating back to the quote showed 2 (was 3). Also re-checked `document.documentElement.scrollWidth === clientWidth` (entry #31's fix preserved) and that the card carries `print:hidden`. All test data deleted afterwards — every table back to 0 rows and both leftover S3 objects removed. Bumped `APP_VERSION` to `v1.8.3`.

68. **Job Costing sheet made to behave like an actual spreadsheet** (reported only as "make spreadsheet easy, its painful"; the user then confirmed **all six** of the pain points offered — getting data in from Excel, typing in cells, adding/moving between rows, repeating a value down a column, fixing mistakes, seeing totals — and that their data is "a mix" of pasted and typed). Everything below was genuinely absent, verified by reading the code rather than assumed: no `onPaste`/clipboard handling anywhere, no fill, no history stack, no `Tab` case in `handleCellKeyDown`, no `TableFooter`, and no select-on-focus.
    - **(a) Paste a block straight from Excel** (`src/lib/sheetPaste.ts`, new + unit-tested; `pasteIntoSheet`/`handleCellPaste` in the route). Copy a range, click a cell, Ctrl+V: the block spreads right and down from that cell, **creating rows as it runs past the end**. It is a real RFC 4180-style tokenizer, not a `split("\t")` — a description containing a comma, a quoted field holding a newline, `""` as an escaped quote and a mid-field `"` (a 24" pendant) all survive; CRLF/CR are normalised and the trailing empty row a copied range always leaves is dropped. **Tab wins as the delimiter whenever one is present** (comma only when there is no tab at all), which is what stops "BR30 Can, recessed" being torn into two columns — verified in the browser. A **copied heading row is detected and skipped** (`looksLikeHeaderRow`, matched against the labels of the columns actually being pasted into, needing two matches so one coincidence can't eat a real data row) — without it "Qty" lands in a numeric cell and `parseNumericCell` turns it into a silent 0. Paste spreads across `fieldOrder`, which excludes formula columns, so a calculated column is never overwritten. A single-value clipboard is deliberately left to the browser, so pasting one number over part of a cell still behaves normally. Capped at `MAX_PASTE_ROWS = 1000` with an explanatory error rather than mounting an input per cell of a whole workbook.
    - **(b) Cells replace instead of append.** Every numeric cell holds a real number (`0` when empty), so clicking one showing `0` and typing `120` produced **"0120"** — the single most-cited complaint. `GridNumberCell` now selects its contents on focus; because `select()` in `onFocus` is undone by the mouse-up that follows a click, the first mouse-up after focusing is suppressed (`selectedOnFocus` ref) while later clicks in an already-focused cell still place the caret, so a value can be corrected by hand and not only replaced. **Deliberately numeric-only** — applying it to the description columns would mean one stray keystroke wipes a long fixture description. `Delete` now empties a cell outright (Excel's behaviour); `Backspace` is untouched and still edits a character at a time.
    - **(c) Tab and Enter flow like a spreadsheet.** `Tab`/`Shift+Tab` walk the cells and **wrap onto the next/previous row**, instead of stopping at each row's note/duplicate/delete buttons — three dead Tab stops per row previously, which is what made keyboard entry unusable. `Enter` on the **last** row appends a row and moves into it in the same column, and `Tab` past the very last cell does the same, so a long entry session never has to reach for the Add Row button. New rows can't be focused until they exist in the DOM, so the target is parked in a `pendingFocus` ref and applied by an effect that first checks the row has actually rendered. **Accessibility trade-off, recorded honestly:** the row action buttons keep their default `tabIndex` but are no longer reachable by Tab *from a cell*. They remain clickable and are announced in the row; taking the Excel-style Tab flow away again would undo the requested fix.
    - **(d) Fill down.** `Ctrl+D` copies the cell directly above (with an explanatory toast on the first row, where there is nothing to copy), and each input column's gear gains **"Fill down from first row"** for the "same 30 minutes on all forty lines" case that was actually complained about. Offered only when the column accepts values and there is more than one row.
    - **(e) Undo/redo** (`useSheetHistory`). `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` plus visible buttons — visible on purpose, because a paste is the one action here big enough that people want to see it can be taken back *before* trying it. Rows and columns are versioned **together**: removing a column or resetting the sheet changes both, and undoing half would leave values that no longer match their columns. Steps are recorded only after a 400ms pause, so typing "120" is one step and not three. Two traps handled: a step still waiting out its debounce is cancelled when you undo (otherwise it would immediately re-record the state you just left), and loading a draft/project **replaces the baseline** instead of adding a step, so undo can't rewind into someone else's form state. **The shortcut is scoped to focus being inside the sheet** (`sheetRef.contains(document.activeElement)`) — hijacking Ctrl+Z page-wide would break native text undo in the customer name and the notes fields, which is worse than not having it. Browser-verified in both directions.
    - **(f) A total under every column** (`columnTotal` in `sheetColumns.ts`, `<TableFooter className="sticky bottom-0">`). **This needed a rule, not a sum.** A Material Cost column showing $40 on a line of 120 fixtures contributes $4,800 to the job, not $40, so a naive column sum would look like a total while matching nothing on the quote. Columns with a per-fixture role (`PER_FIXTURE_ROLES`: labor minutes, labor $, material cost, material sell, misc, incentive, unit price) are weighted by that line's Qty; `subtotal` is already a line total so it sums as-is; `qty` sums as-is; **`markupPct` is not totalled at all** (`NO_TOTAL_ROLES` — "15% + 15% + 15% = 45%" is actively misleading), and neither are text columns. A user-added column has no role, so nothing can be assumed and it sums as typed. The ⓘ on the footer says which rule applies and each cell's `title` spells it out. A unit test asserts the invariant that the Unit Price total and the Subtotal total agree, since they describe the same money.
    - **(g) Kept fast, because (a) makes big sheets normal.** Two changes. `rowResults` is now cached **per row object** in a `WeakMap` (thrown away when the columns or pricing context change) — rows are updated immutably, so an untouched row keeps both its identity and its result object, and editing one cell re-evaluates one row instead of all of them. That in turn makes the new `SheetBodyRow` (`memo`) effective: every prop is either the row's own data or a stable callback, so untouched lines don't re-render at all. To get there, the row/cell callbacks became `useCallback` with **no** dependencies — `handleCellKeyDown` reads rows/columns/field order out of refs synced by effects rather than closing over them (keyboard events always arrive after the render that produced them has committed, so they are never stale), `setCellRef` hands back a cached setter per cell so an unchanged row isn't re-rendered just to receive an identical function, `cellKey` moved to module scope, and `updateRow` was replaced by a narrow `setRowNotes` (it was only ever used for notes, and a generic function can't be a stable `useCallback` in a `.tsx` file without the trailing-comma hack).
    - **One pre-existing bug found and fixed in passing**: `blankSignature`/`currentSignature` are fine, but the `pendingFocus` effect originally depended on `rows` without reading it, which Biome correctly flagged; it now verifies the target row has rendered before focusing, which is both lint-clean and more robust.
69. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` introduces **no** new errors in any changed file, `bunx biome check` clean on the four new/changed library files and on `new-quote.tsx` apart from the one long-standing baseline dropzone `noStaticElementInteractions` warning, `bun run test` **244/249** (was 205/210 — **+39 new tests**, the same 5 pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures as every prior entry). New `src/lib/__tests__/sheetPaste.test.ts` (26) covers delimiter choice, quoted fields containing delimiters/newlines/escaped quotes, a mid-field inch mark, CRLF/CR, the trailing-row drop, ragged-row padding, single-value pass-through and header detection including the "one coincidence is not enough" case; `sheetColumns.test.ts` gained 13 covering Qty-weighting vs plain sums, the Unit-Price/Subtotal identity, percentage and text columns being skipped, user-added columns summing as typed, blank cells, a broken formula not poisoning a total, an empty sheet, and material reading as nothing on a labor-only job. **Browser-verified end to end** (auth-cookie + `auth.me` stub from entry #38, 1600×950): typing `120` over a cell showing `1` gives `120` (was `1120`); pasted a 3-row × 5-column Excel block **with its heading row** into a one-row sheet → 3 rows created, heading skipped with a toast saying so, and "BR30 Can, recessed" kept its comma in one cell; hand-checked every footer total against the arithmetic (Qty 172, Labor Min 4,740, Labor $ 7,900, Material Cost 8,040, Material Sell 9,246, Unit Price 17,146, Subtotal 17,146, Markup blank) and confirmed the footer agrees with the Grid Subtotal card; undo took the paste back to 1 row and $6,000, redo restored 3 rows and $17,146; **Ctrl+Z inside a cell undid the sheet while Ctrl+Z in the Customer Name field left the sheet untouched and did a native text undo** (the scoping requirement); Ctrl+D copied 18 up from the row above and reported "nothing above" on row 1; Delete emptied a cell; Tab moved cell→cell, Shift+Tab back, and from the last cell of row 1 landed on **row 2's first cell** rather than the action buttons; Enter on the last row created row 4 and moved into it in the same column, and Tab past the very last cell created row 5. Fill-down set all three labor-minute cells to 30 and was a **single** undo step. Performance: pasted **200 rows** (1.4s) and measured main-thread long tasks per keystroke — 134–195ms at 200 rows vs 108–132ms at 3 rows, i.e. ~0.25ms marginal cost per row, so sheet size is no longer the dominant factor (the ~120ms floor is dev-mode React overhead present at any size and will not be there in a published build); `document.documentElement.scrollWidth === clientWidth` throughout, preserving entry #31's fix. Finally submitted the pasted sheet and confirmed in Postgres that all three lines persisted with their exact pasted values (comma intact), `material_total = 9246.00`, `labor_total = 7900.00` and `grand_total = 17146.00` — **matching the footer totals exactly**, which is the point of the Qty weighting in (f). All test data and S3 objects deleted afterwards (every table back to 0 rows). Bumped `APP_VERSION` to `v1.9.0`.

70. **Meeting follow-ups: the audit Notes column, heading-matched paste, and prompt editing for the customer.** Driven by a review-meeting summary. Audited every item in it against the code first — the text parser for copy-pasted line items (entry #68), supporting-document upload (#66), the full quote + one-page summary, the AI chat and labor-only handling were all already shipped, so only two things were genuinely missing.
    - **(a) Notes is now a real column, because it had to be to receive a paste.** There *was* a per-line note (entry #36) but only behind the note icon in each row's actions — it was **not a column**, so it wasn't in `fieldOrder`, so a pasted Notes column had nowhere to land and the "LED kit vs LED lamp" detail the meeting called critical was silently dropped. Added a `notes` role to `SheetColumnRole` (+ `ROLE_FIELD`, `ROLE_IDENTIFIER`, `ROLE_DESCRIPTION`, `TEXT_ROLES`, `ROLE_HELP`) and a `col_notes` seed, **last and 240px wide** — it is the one column that wants to be wide and must not push the priced columns off the sheet. `writeCell` stores it raw alongside `description`/`ledRetrofit`; sending it through `parseNumericCell` would have turned every note into `0`. The note icon stays and edits the same value, so the column is for pasting and quick edits and the popover for longer prose — verified in the browser that a pasted note shows in both. Text columns are excluded from formula scope and from totals, so nothing else needed changing; `parseCustomColumns` on the quote page already filters role-bearing columns, so the quote's "additional columns" footnote doesn't duplicate the existing internal Line Notes block.
    - **(b) Paste matches columns by heading name** (`mapColumnsByHeader`). Positional pasting only works when the source is laid out in this sheet's column order, and a real underwriting tab is not — its Notes column sits in the **middle** (`Flr | Notes | ILM Code | …`), so a positional paste would drop audit notes into a price column. When the block's heading row identifies **two or more** columns by name, each pasted column is routed to the column with that name; unmatched source columns (a `Flr` column this sheet has no home for) are dropped rather than displacing a real one, and the toast says how many. Below two matches it falls back to positional, because a single match could be a coincidence in a row of real data. Duplicate headings are handled by first-unclaimed-wins, since nothing stops a user naming two columns the same thing.
    - **(c) Version-gated column top-up** (`ensureSeededColumns(columns, savedVersion)`). The old behaviour only prepended seeds to a sheet with **no roles at all**, so every draft and project saved since entry #59 would have reopened without the new Notes column. Simply appending any missing seed instead would have been worse: a column the user *deliberately removed* would come back on every reload. Solved with the payload version — `DRAFT_PAYLOAD_VERSION` and `INTAKE_SNAPSHOT_VERSION` are now `2`, `getDraft` returns `payloadVersion` and `getProjectIntake` returns `snapshotVersion`, and `ROLES_ADDED_BY_VERSION` tops a sheet up only with roles newer than the version it was saved at. `applyPayload` threads it through. A **reconstructed** snapshot deliberately reports version 1, because the columns it is rebuilt from came out of `quotes.customColumns` as written by whatever version created the project. This is now the mechanism for adding any future column.
    - **(d) CSV double-export fixed.** `handleDownloadCsv` appended a trailing "Line Notes" column; with Notes now a real column every note would have exported twice. The trailing column is only added when no `notes`-role column is present, i.e. when the user has removed it.
    - **(e) The prompt editor is open to workspace admins**, not just AiSquared staff — the point being that the people whose estimating logic these prompts encode can maintain them without a developer copying text back and forth. `canEditPrompts()` = `isInternalPromptAdmin()` OR `isWorkspacePromptAdmin()`. **`isWorkspacePromptAdmin` is deliberately NOT `isCurrentUserAdmin()` from `@/server/currentUser`**, which treats an empty `app_users` table as "no team configured, so everyone has full access" (entry #54). That open-mode rule is right for ordinary features and wrong here: these prompts carry pricing rules, wattage tables and the company's own logic, so on a workspace with no team set up the answer must be **nobody**, not everybody. It requires an explicit `role = "admin"`, `status <> "inactive"` row matched against the server-resolved email, and fails closed on any error. `requireInternalPromptAdmin()` (still the name, called at the top of every prompt server fn) now delegates to it, so the route guard and all four server functions moved together.
    - **(f) The sidebar asks the server instead of guessing.** `app-sidebar.tsx` derived `isInternalStaff` from the user's email, which could only ever be wrong now that admins are allowed too; it queries `checkPromptAdminAccess()` — the same check the route guard uses. Still cosmetic (a wrong answer hides or shows a link, nothing more); the real gate stays server-side.
    - **(g) The one genuinely surprising thing about editing a prompt is now visible.** Per entry #18, saving an edit sets `isCustomized: true` and `loadPrompt()` then never re-syncs that row from `PROMPT_DEFAULTS` again — so an edited prompt silently stops receiving product improvements. `isCustomized` was stored but **never shown anywhere**. The page now carries an amber notice when any prompt is customised, marks each edited prompt "edited" in the list, and points at Reset to default as the way back. Exactly the trap a customer editing prompts for the first time would fall into.
    - **One real bug found and fixed while testing (introduced by entry #68).** `pasteIntoSheet` read its row count back out of a variable assigned **inside** a `setRows` functional updater. React does not guarantee an updater runs synchronously, so the toast reported "Pasted **0** rows" at random — it happened to work when #68 was tested and did not on the first run here. The count now comes from the block itself (`grid.length`), which is deterministic. Worth remembering: never read a value back out of a `setState` updater.
71. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` introduces **no** new errors in any changed file (the `app-sidebar.tsx` unused `Separator`/`cn` imports and the `prompt-configs.tsx:353` `asChild` error were all confirmed pre-existing), `bunx biome check` clean on the changed library/server files apart from pre-existing findings, `bun run test` **256/261** (was 244/249 — **+12 new tests**, same 5 pre-existing router-mock failures). New tests cover `mapColumnsByHeader` (8: out-of-order source sheet, case/punctuation, unmatched source column dropped, single-match and no-match falling back to positional, no two source columns to the same target, duplicate target names, blank headings) and the version-gated seeding (5: current version left alone, older version topped up, unversioned treated as oldest, no double-add, Notes seeded last). **Browser-verified end to end** (auth-cookie + `auth.me` stub from entry #38, 1600×950): the sheet renders 12 visible columns ending in Notes; pasted a realistic underwriting block whose headings are **`Flr | Notes | Existing Fixture Type | Qty | Material Cost | Labor Min/fixture`** — deliberately not in sheet order, with a column this sheet has no home for — and every value landed in the correct column, the notes (em dash intact) in the Notes column, `Flr` dropped, toast reading "Pasted 3 rows × 5 columns. Columns matched by heading name. 1 column had no matching column here."; the note icon showed the same note the column held; the footer totals were byte-identical to the hand-checked figures from entry #69 (172 / 4,740 / $7,900 / $8,040 / $9,246 / $17,146) with Notes correctly contributing none. Switched to **Labor Only** (the meeting's demo case) and the material columns stepped aside with Notes still last. Created the project and confirmed in Postgres that all three notes persisted verbatim on `line_items`, that `quotes.custom_columns` stored the Notes column with its role and width, and that `intake_snapshot_version = 2`; the quote page rendered its Line Notes block, and **Edit Form** restored the column and all three notes. Then **simulated a pre-Notes project** (stripped the Notes column from both `quotes.custom_columns` and the snapshot, set `intake_snapshot_version = 1`) and reopened the form: the column was appended and immediately showed the notes already stored on the line items — the migration path working. Prompt access: with `app_users` empty, `/prompt-configs` redirected to `/` and the sidebar entry was absent (**fail closed**), and the role rule was exercised directly against real rows — empty table → false, active admin → true, estimator → false, inactive admin → false, unknown email → false. **Sandbox caveat**: the platform `/users/me` API is unreachable here, so the email-resolution half of `isWorkspacePromptAdmin` could not be driven and the *allow* path was proven at the query level rather than by signing in as an Candela admin; that needs a check on a deployed environment. All test data, `app_users` rows and S3 objects deleted afterwards (every table back to 0 rows). Bumped `APP_VERSION` to `v1.9.1`.

### Settings — `_protected/settings.tsx`

1. **Goal**: Global pricing defaults form. One record in `pricing_settings`. Changes propagate to future quote calculations.
2. **Data flow**: `getPricingSettings()` → form → `savePricingSettings()` → invalidate `["pricing-settings"]` and `["dashboard"]`.
3. **Inputs**: No route params. Global singleton row (upsert pattern).
4. **Constraints**: Percentages stored as decimals (0.15 = 15%), shown as whole numbers in the form.
5. **Validation**: `bun run build` ✓.

6. **Settings → Advanced (`@/components/settings/advanced-repairs-card`)** — two
   checks for damage the app can do on its own, both **read-only until somebody
   clicks**. Repairing automatically would be an unasked-for rewrite of a quote
   that may already be in front of a customer, which is the original mistake one
   level up.
   - **"Projects reconciled from the quote"**: every project with
     `sheet_reconciled_at` set, compared against the most recent
     `quote_snapshots` row taken **before** that stamp, flagging any line that
     was removed or whose amount moved. A project with no earlier version reads
     **"Can't be checked"**, deliberately not "nothing changed" — there is no
     evidence either way. A flagged project offers "Restore missing equipment
     lines from &lt;date&gt;", which re-adds them as additional items through
     `applySheetOpsToProject` (source `"system"`, audited). The list is
     re-derived **on the server** inside the restore rather than taken from the
     request, or a caller could name any label and amount and have it written
     to a quote as a "restore". The comparison also matches a current line by
     `additional:item-restored-<oldId>`, so a repaired project stops being
     flagged instead of reporting the same line forever.
   - **"Projects with no quote"**: rows left behind by the half-finished delete
     described in the `projectService` note below. Delete reuses
     `deleteProject` (idempotent, so it finishes the job) behind `IfAllowed
     permission="projects.delete"`.
   - `quotes.audit source` gained `"system"`, and the quote's history now
     labels it **"Automatic"** with the description inline rather than "Manual
     edit" — the point of the row is attribution, and "Manual" tells the reader
     a colleague did something nobody did.
   - Service: `@/services/db/reconcileAuditService`, all three server functions
     behind `requirePermission("settings.manage", …)`.
7. **Validation**: `bun run build` ✓, `bun run check` ✓ clean, `bun run test`
   **1304/1304** (+41: `sheetReconcile`, `reconcileAudit`, `projectDeletion`),
   `bunx tsc --noEmit` — the pre-existing baseline only. **Verified against
   real Neon** with two throwaway probes rather than by inspection: a legacy
   project whose quote had been edited (budget raised to $2,000, an equipment
   line added with a breakdown, a qty-0 fixture, equipment interleaved between
   fixtures) reconciled with **every line keeping its id**, the budget taken
   from the quote on both the sheet and the project column, the breakdown
   intact under `additional:item-restored-<id>`, the qty-0 row still on the
   sheet, the user-added column kept, one version saved, one `"system"` audit
   row, and a second pass a no-op; and the delete order plus the new cascade
   were exercised end to end. The workspace's own project was counted before
   and after and is unchanged. **Not browser-verified**: Chromium cannot launch
   as root in this session, so the card was checked by build, typecheck, lint
   and the services behind it rather than clicked through.

### Audits & Files — `_protected/audits.tsx`

1. **Goal**: Added a "Download" action so any uploaded file (audit/ESCO doc — xlsx, csv, pdf, image, docx, zip, etc.) can be downloaded in its original uploaded format/extension, both from the file table's row actions and from inside `FilePreviewModal`.
2. **Data flow**: New server fn `getFileDownloadUrl(id)` in `src/services/db/fileService.ts` loads the file row and returns a short-lived (5 min) presigned S3 GET URL for the raw stored object — unlike `getFilePreview()`, it never parses/transforms the bytes (no spreadsheet-to-table, no text decode), so every file kind downloads as its exact original bytes. The client builds a temporary `<a href={url} download={filename}>` and clicks it programmatically (`handleDownload()` in `audits.tsx`; `DownloadButton` in `FilePreviewModal.tsx`).
3. **Inputs**: File `id` (number). Row's `s3Key` must be non-null (files uploaded before S3 was configured have metadata only — download button is disabled with a "File content not stored" tooltip in that case; the preview modal's version surfaces the same reason via a toast).
4. **Fixed while adding this**: `uploadAuditFile()` was calling `uploadFile(key, buffer, data.mimeType)` — the 3rd arg is actually an `{ contentType? }` options object, not a bare string, so content type was silently never applied to uploaded S3 objects. `getFilePreview()`'s three `getPresignedUrl(s3Key, 3600)` calls had the same bug (bare number instead of `{ expiresIn: 3600 }`). Both fixed to match the real `@/server/s3/client` signatures.
5. **Optional project link**: The "Link to project" field in the upload dialog is no longer required. `files.project_id` was changed from `NOT NULL` to nullable (migration `0009_silent_skrulls.sql`, `ALTER TABLE "files" ALTER COLUMN "project_id" DROP NOT NULL`) so a file can be uploaded standalone. `uploadAuditFile()`'s input type is `projectId: number | null`; when omitted, the S3 key is stored under `uploads/unassigned/...` instead of `uploads/<projectId>/...`. `FileRow.projectId` is now `number | null`; the files table already renders "—" for files with no linked project (uses the existing `leftJoin` + falsy `projectName` check, no change needed there), and the dashboard's "Recent audits & files" card shows "No project" instead of "Unknown project" for these rows.

### One-page Proposal Summary customization — `_protected/quote.$projectId.tsx` + `src/lib/summaryOptions.ts` + `src/components/quote/summary-customizer.tsx`

1. **Goal** (client meeting, 27 Aug — the stated blocker: Candela Systems could not use the tool for live quotes): choose per quote which rows the client-facing one-page summary prints. "Load Reduction", "Equipment & Recycling" and "Deposit" were the named examples, plus "show only the final Total".
2. **Why it needed a shared flag model.** The summary is rendered TWICE by two unrelated renderers — `SummaryDoc` (React, in the route file) and `buildQuotePdf("summary")` (a programmatic jsPDF text builder). Every row in both was hardcoded and unconditional. The only way they can be guaranteed to agree is for both to read the same flags, so `src/lib/summaryOptions.ts` owns the flags, the labels, the groups, the presets **and** the "Net Project Investment" vs plain "Total" wording (`summaryNetLabel`). Never put a visibility rule in either renderer.
3. **Storage**: `quotes.summary_options`, nullable JSON text (migration `0018_thankful_flatman.sql`). Null = show everything, so **every existing quote is byte-identical until someone deliberately hides a row**. `parseSummaryOptions` is deliberately forgiving: unknown/malformed/missing values fall back to *visible*, which is the safe direction for a document a customer reads — a flag added in a later release must not silently blank a row on old quotes. Persisted through the existing `updateQuote` (no new server fn); `["quote-page", projectId]` is invalidated after save.
4. **UI**: Download ▾ → "Customize summary…" opens a dialog with the toggles beside a **live preview**. The preview is the real `SummaryDoc`, injected via a `renderPreview(options)` render prop rather than imported by the component (that would be a circular import, and passing it in also guarantees the preview is literally what gets printed). Note `SummaryDoc` was previously **invisible on screen** — `.summary-doc-only { display: none }` in `styles.css`, revealed only in summary-print mode — so this dialog is the first time anyone can see the summary before downloading it. Presets: Full breakdown / Price only / Total only. The Download ▾ item shows an "N hidden" hint so a customised quote is obvious without opening the dialog.
5. **Scope boundary (deliberate, confirmed with the user)**: the toggles affect the 1-page summary ONLY. The full internal quote PDF, the on-screen quote document, the job-costing CSV and the emailed PDF all still show everything — `buildQuotePdf` forces `DEFAULT_SUMMARY_OPTIONS` whenever `kind !== "summary"`. There is no flag for the total itself: a proposal without a price is not a proposal.
6. **Base UI gotcha worth knowing**: `Switch` puts the caller's `id` on a visually-hidden `aria-hidden` checkbox, and Base UI gives the associated `<label for>` the id `{id}-label`. So a Playwright `click('#summary-opt-showDeposit')` hits the hidden input and is intercepted; click `#summary-opt-showDeposit-label` instead (verified: it toggles correctly, so the label association is real).
7. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (column confirmed via `information_schema`), `bun run build` ✓, `bun run test` ✓ (**+14 new tests** in `src/lib/__tests__/summaryOptions.test.ts` covering the forgiving parse, round-trip, preset matching, hidden counts and the Total/Net wording; suite 344 pass / same 5 pre-existing router-mock failures). **Browser-verified end to end** against the real quote `Q-00004` (auth-cookie + `auth.me` stub technique from the `new-quote.tsx` notes, 1440×900): 18 switches render; "Total only" collapsed the preview to a single `Total $1,600.00`; hid exactly the three rows from the meeting (Equipment & Recycling, Deposit, Load reduction) and **downloaded both PDFs and searched their bytes** — the summary PDF contained none of those three labels while keeping Materials/Labor/Subtotal/Net/Fixture count/Project model, and the full quote PDF still contained **all** of them. Saved, reloaded, and confirmed the menu download honoured the stored flags and the DB held the expected JSON. The test quote's `summary_options` was reset to null afterwards, leaving the user's data untouched.

### Document preview — `src/components/FilePreviewModal.tsx` + `src/services/db/fileService.ts` + `src/routes/api.files.$id.tsx`

1. **Reported as** "preview documents is not working". Measured every type against the real S3 bucket before changing anything, rather than guessing: **xlsx worked**; **CSV rendered but wrong** (the parser split on every comma, so quote marks printed literally and any quoted field containing a comma sheared into extra columns — a 47-column Shopify export became 53 ragged ones, 6s to render); **PDF was blank** ("Couldn't load plugin"); **Word/PowerPoint/Zip** hit a dead end reading "Inline preview not available for this file type"; and **any server error rendered a completely blank modal** — `useQuery` had no `isError` branch at all.
2. **CSV/TSV** now parse through `parseDelimitedGrid` from `@/lib/sheetPaste` — the same RFC 4180 tokenizer the costing sheet's paste handler uses (quotes stripped, embedded commas/newlines/escaped quotes preserved). The delimiter is detected (`detectDelimiterFromText` in the new `@/lib/fileTypes`) with quoted sections ignored, because a `.csv` out of Excel or a European locale is often really tab- or semicolon-separated and splitting on the wrong character collapses the file into one column.
3. **Row/column caps**: `MAX_PREVIEW_ROWS = 400`, `MAX_PREVIEW_COLS = 40`, reported in the UI ("Showing the first 400 of 800 rows… Download the file to see everything"). A real audit workbook is 12 sheets × ~1,700 rows; mounting a DOM cell for each made the modal look frozen, and the point of a preview is to confirm you picked the right file. **Caps apply to the preview only** — downloads and AI parsing always get the whole file.
4. **PDFs and images are now served from this app's own origin** by a new auth-gated byte-streaming route, `GET /api/files/:id` (`?download=1` for an attachment). Three separate reasons a presigned S3 URL could not work: (a) a cross-origin PDF cannot be rendered by the browser's PDF viewer inside the platform's restricted embedded frame — that was the blank panel; (b) objects uploaded before the content-type bug was fixed are stored as `application/octet-stream`, so a PDF would download instead of display no matter what the UI did — the route sets the type from the filename, so it is always right; (c) the `download` attribute is **ignored on a cross-origin URL**, so every download in the app was saved as the S3 key's basename (`1787…-0-Site Audit.csv`) — `Content-Disposition` (with an RFC 5987 `filename*`) fixes that properly. `getFileDownloadUrl` now returns this route too, so `/audits` and the quote's Documents card get the correct filename with no changes at their call sites. The route requires the app auth cookie (verified: 401 without it, 400 on a non-numeric id, 404 for a missing row or a metadata-only row).
5. **Word (.docx) previews as text.** `src/server/docxText.ts` walks the ZIP central directory and inflates `word/document.xml` (plus footnotes/endnotes, where terms often live) with Node's `zlib` — **no new dependency**. Paragraphs become lines, `<w:br/>`/`<w:tab/>` and table cells are honoured, entities decoded. It returns `null` rather than throwing on anything it doesn't understand (a legacy `.doc` renamed, an encrypted file, a plain archive), and the caller falls back to a download. Anything genuinely undisplayable (`.doc`, `.pptx`, `.zip`, `.msg`, media) now gets a specific explanation from `unpreviewableReason()` plus a working download, instead of one generic sentence.
6. **The modal has every state**: loading, **error with a Try again button and a "Download instead" link** (this was the blank modal), spreadsheet with sheet tabs and truncation notice, PDF in an iframe with an always-visible "Open in new tab" (a top-level tab has no frame restrictions) plus an `onError` fallback panel, image with a broken-image fallback, text with a truncation notice, and download-only. `retry: false` on the query so a failure surfaces immediately with a visible retry rather than silently re-attempting behind a spinner.
7. **`src/lib/fileTypes.ts` is now the single source** of extension→kind/MIME decisions, shared by the preview service, the streaming route and the modal. The three had partial private copies, which is how `.docx` ended up with no handling at all.
8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` introduces no new errors, `bunx biome check` clean on all new/changed files (the three `noArrayIndexKey` suppressions in the spreadsheet table are explicit and justified — a read-only grid's identity *is* its position), `bun run test` ✓ (**+25 new tests**: 15 in `src/lib/__tests__/fileTypes.test.ts`, 10 in `src/server/__tests__/docxText.test.ts` built against real ZIP archives, not mocks). **Browser-verified** by uploading one file of every branch to the real bucket and previewing each: PDF (iframe + fallback links), 12-sheet/800-row xlsx (capped, 2.6s), a CSV with `"Acme, Inc."`, a `6"" downlight` and an embedded newline (all intact in single cells), a real `.docx` (text extracted, tabs preserved), a `.zip` (explanation + download). Verified response headers for inline/download/404, that a download's bytes matched the source exactly and its filename was the real one, and that the same modal behaves identically from the quote page's Documents card. All diagnostic files and S3 objects were deleted afterwards.

### Reading a job's documents into the costing sheet — `SheetScanDialog` + `sheetScanService` + `ai_suggestions`

1. **Goal** (meeting: "upload all project documents → AI generates a BOM and applies prices → AI prompts the user with clarifying questions"). **Deliberately built by extending the existing Scan feature rather than adding a second one** — `SheetScanDialog`/`scanIntoSheet` already read a photo/PDF/spreadsheet into reviewable sheet rows. A parallel "draft from documents" dialog was written first and then deleted; two competing buttons doing nearly the same thing would have been worse than either.
2. **Several documents at once.** `scanIntoSheet` now takes `documents: {base64, filename, mimeType}[]` (cap `MAX_DOCUMENTS = 6`) and reads them **sequentially, not in parallel** — a large workbook takes 20-30s and the API rate limit is shared, so a burst of six is likelier to fail than to be fast. Each document is independent: one unreadable file never loses the others, and each gets its own row in the review step with its detected type and counts.
3. **A second entry point**: the intake form's File Upload section now has "Draft costing sheet from these documents", which opens the same dialog pre-loaded with whatever is attached. **Non-obvious trap found live**: the form's draft auto-save uploads picked files and clears its `File` list ~2s later, so seeding from `selectedFiles` alone showed an empty dialog moments after attaching. Fixed with `initialStoredFiles` (the saved attachments' S3 keys) plus a new `getStoredFileBytes` server fn, and by keying the seeding effect on `open` **alone** — re-running it on prop changes emptied the selection out from under the user mid-review.
4. **`getStoredFileBytes` validates rather than trusts** the key it is given (client-supplied): it must be an `uploads/` key with no traversal AND be referenced by a `files` row or a saved draft payload. Otherwise it would be a way to read arbitrary objects out of the bucket.
5. **Questions instead of guesses.** `AuditResult` gained `questions: string[]` and `ParseAuditInput` gained `answers`. The `audit_parser` prompt (RULE 0.5) asks for at most 4 short, price-affecting questions and treats supplied answers as authoritative. The dialog renders them with inputs and a "Re-read with my answers" action. Answers are appended as their own text block, so they reach the model whether the document went as text, an image or a PDF attachment. **Verified against the meeting's own example**: an unstructured email ("need a price for 10 6-inch downlights, plus 4 wall packs") produced 0 lines and 4 questions including "Is this a turnkey quote or labor only?"; answering them re-read the same email into 2 correct labor-only lines (20 and 35 min/fixture, $0 material).
6. **Non-fixture costs and project details.** `equipmentLines` become reviewable "other costs" that land in the form's *additional overall items* (where a manually-typed lift or dumpster goes), and stated project details fill **blank form fields only** — a document never overwrites something the estimator typed. A **negative** cost (a lamp-return credit) is preserved; only exactly-zero lines are dropped.
7. **Demo data is never presented as an extraction.** `parseAuditFileCore` returns canned sample fixtures when there is no AI key or the parse fails. Those are dropped here and reported per document ("The AI assistant isn't configured on this app, so this document wasn't read") — putting a sample 48-qty troffer into a real customer's price would be far worse than showing nothing.
8. **Real mapping bug found and fixed** (`fixtureColumnsFor`, now exported and unit-tested). The parser puts the existing fixture in `existingLamp` and often writes the NEW product into `description` ("2x4 LED Troffer 40W (replacing 3-lamp T8)"). The old mapping used `description` for the sheet's *Existing Fixture* column, so **both** columns said "LED Troffer" and the existing fixture was thrown away — reproduced live, then fixed by preferring `existingLamp` whenever `description` merely restates the retrofit, carrying the lamp detail into the line note. The prompt now also states explicitly which text belongs in which field.
9. **Training data** (meeting: "all user activity is critical training data"). New `ai_suggestions` table (migration `0019_pretty_doctor_doom.sql`) records each read: the documents, the AI's proposal, the clarifying Q&A, whether it was applied or discarded, and — via `aiSuggestionId` threaded through `createProjectFromIntake` → `attachSuggestionOutcome` — the values actually submitted, plus the project id. The **pair** is the signal: "proposed 25 min/fixture, submitted 40". Append-only free-form JSON, because the shape will keep changing and losing history to a migration would defeat the purpose.
10. **Server/client split that the build enforces.** `logAiSuggestion`/`attachSuggestionOutcome` are plain functions and live in `src/server/aiSuggestionLog.ts`; only the client-callable server fns (`recordSuggestionDecision`, `listAiSuggestions`) live in `src/services/db/aiSuggestionService.ts`. Keeping them together failed the build outright — a plain exported function's `@/lib/db` import cannot be stripped from the client bundle the way a server function's can. Worth remembering for any future "helper beside a server fn".
11. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓, `bun run build` ✓, `bunx tsc --noEmit` no new errors, `bunx biome check` clean apart from the long-standing baseline dropzone `noStaticElementInteractions` warning in `new-quote.tsx`, `bun run test` ✓ (**+7 new tests** for `fixtureColumnsFor` covering the swapped-field bug, case-insensitive restatement, description-mentions-retrofit-later, and null/blank input; suite 344 pass / same 5 pre-existing failures). **Two full browser runs with the live AI key**: (a) an audit CSV + an extras CSV read in 8s → 3 fixture lines with correct existing/proposed columns and wattage notes, 3 other costs including the **-$420 credit**, applied to the sheet as 3 rows + 3 additional items; (b) the email flow in item 5, carried through Create Project → landed on `/quote/5`, and confirmed in Postgres that the line items, the `ai_suggestions` row (project linked, `decision = applied`, all 4 Q&A pairs, proposed vs submitted values) were all written. **All test data was deleted afterwards** — the workspace's real project (`Brother Hood`, $1,600, 4 line items) was re-verified untouched.

### Prompt Config — `_protected/prompt-configs.tsx` (restricted to @aisquared.ai)

1. **Goal**: This page exposes/edits the raw AI system prompts (`audit_parser`, `lumen_chat`, `lumen_proposer`, `quote_content` — see `PROMPT_DEFAULTS` in `src/services/db/promptConfigService.ts`), which contain internal business logic (wattage reference tables, pricing/labor fallbacks, model-selection rules). It must never be visible or reachable by regular app users — only AiSquared staff (`@aisquared.ai` email).
2. **Data flow / access control** (all server-side, nothing trusts the client): `src/server/promptAccess.ts` exports `isInternalPromptAdmin()` / `requireInternalPromptAdmin()`, which resolve the caller's email straight from the platform `/users/me` API using the auth cookie (same pattern as `@/server/appAccess`'s `checkAppAccess`) and check it ends with `@aisquared.ai`. Three layers enforce this:
   - **Route guard**: `prompt-configs.tsx`'s `beforeLoad` calls `checkPromptAdminAccess()` (a `createServerFn` in `promptConfigService.ts`) and `redirect({ to: "/" })`s away before the page or any query even mounts.
   - **Server fn guard**: `listPromptConfigs`, `updatePromptConfig`, `resetPromptToDefault`, and `getPromptByKey` in `promptConfigService.ts` each call `requireInternalPromptAdmin()` first — so even a direct RPC call bypassing the UI throws before touching the DB or returning prompt content.
   - **Nav visibility (cosmetic only)**: `NavItem.internalOnly` (set on the "Prompt Config" entry in `src/components/layout/index.ts`) is filtered out in `AppSidebar` (`src/components/layout/app-sidebar.tsx`) based on the signed-in user's email from `useGetUser()`. This is UI polish, not the real gate — non-staff users are blocked server-side regardless of whether the link is visible.
3. **Important distinction**: `loadPrompt()` (`src/services/ai/promptLoader.ts`), used internally by the actual AI calls (audit parsing, Lumen chat/proposer, quote content generation) for every normal user, reads the DB directly and is intentionally **not** gated — restricting it would break AI features for all non-staff users. Only the management/editor surface (`promptConfigService.ts`'s exported server fns) and the `/prompt-configs` route are restricted.
4. **Constraints**: If `VITE_API_BASE_URL`/`AIS_API_BASE_URL`/`WORKSPACE_ID` or the platform API are unreachable, `getVerifiedUserEmail()` fails closed (returns `null` → access denied) — the opposite of `checkAppAccess`'s fail-open behavior, since this gate protects sensitive prompt content rather than general app usage.
5. **Validation**: `bun run build` ✓. Verified client bundle (`.output/public/`) contains no prompt text (`grep` for a known prompt phrase found zero matches) and a dedicated `promptAccess` chunk exists only in the server output, confirming the gate and prompt content never ship to the browser. Verified via Playwright against the running dev server that navigating to `/prompt-configs` redirects away instead of rendering the page.
5. **Validation**: `bun run build` ✓. Verified the exact upload→presigned-URL→fetch round trip directly against S3 (bypassing browser auth) — uploaded bytes match downloaded bytes exactly, correct `Content-Type` returned.

### Proposal presentation — rename/add rows, chat control, and Outlook emails

Driven by the Candela Systems call of 27 Aug. The show/hide customizer already
existed (see the section above); these are the four things from that call that
were still missing, plus one data-loss bug found while auditing it.

1. **Goal**:
   (a) the on-screen one-pager and the summary PDF must agree;
   (b) a row can be **renamed**, and a proposal can carry **one-off rows**
       ("remove or change, frankly — something unique in this one we just want
       to hard key");
   (c) Lumen can do all of that from chat ("that's a gap we will fix");
   (d) an Outlook `.msg` can be read in the app and by the AI.

2. **`src/lib/summaryRows.ts` (new) is the load-bearing change.** `SummaryDoc`
   and `buildQuotePdf("summary")` are two unrelated renderers that each
   hand-wrote their own row list, and they had drifted apart in **eight** places
   — the PDF was titled "QUOTE", printed the project model twice, invented a
   `"ComEd"` utility the screen never showed, and carried an estimator line the
   screen didn't; the screen's Turnkey/Labor-only badge ignored the "Project
   model" switch entirely. Both now build from `buildSummaryInfo` /
   `buildSummaryScope` / `buildSummaryFinance` and only decide how to *paint*
   the result. **Never put a row, a label or a visibility rule in either
   renderer again** — that is what caused all eight.

3. **Storage — no migration.** `SummaryOptions` (18 booleans) is now nested
   inside `ProposalPresentation = {options, labels, customRows}`, serialized
   into the **existing** `quotes.summary_options` column with a `version: 2`
   marker. `parseProposalPresentation` reads both shapes, and
   `parseSummaryOptions` was taught to look inside `options` too, so an
   untouched quote is byte-identical and nothing else had to change.
   **Custom rows are display-only and print exactly as typed** — deliberately:
   the price comes from the costing sheet, and a summary whose figures
   disagreed with the detailed quote and the stored `grandTotal` would be worse
   than not having the feature. The dialog says so.

4. **Lumen** gained four ops (`set_summary_option`, `set_summary_label`,
   `add_summary_row`, `remove_summary_row`) in `PendingOp`. They stage in the
   existing review banner, apply via `applyProposalService` (folded together
   and written **once** to the JSON column, after the line-item loop) and are
   written to `quote_audit_log`. `applyOpsToItems` ignores them by shape;
   `applyPresentationOps` handles them. `resolveSummaryOptionKey` maps the words
   people actually use ("load reduction", "the deposit", "energy savings") onto
   the internal key — without it the model has to guess and a near miss used to
   be **discarded in silence**, which is exactly what "I tried that, it couldn't
   do it" meant. Unrecognised op types now produce a warning instead of being
   dropped, and the review banner lists each staged change in plain English
   (`describePendingOp`) rather than a bare op count.

5. **Real data-loss bug fixed**: the Scope of Work textarea in edit mode was a
   `defaultValue` with **no `onChange` and no state binding**, so anything typed
   there was discarded on save. It now binds to `editedQuote.scopeText` and
   persists to `quotes.scopeText`. `resolveScopeText()` prefers the saved
   narrative and falls back to the generated one, and saving text that still
   matches the generated wording stores `null` so the quote keeps tracking the
   standard text instead of freezing a copy. Note `saveEdit` previously wrote
   `project.scope` (the short one-line field) into `quotes.scopeText` — that
   mis-mapping is gone.

6. **Outlook `.msg` — `src/server/msgText.ts` (new)**. A `.msg` is an OLE2 /
   Compound File container, and `xlsx` (already a dependency) ships a CFB
   reader, so **no new package** — same reasoning as `docxText.ts` walking a ZIP
   with `zlib`. Pulls subject / sender / recipients / body / attachment names
   out of the `__substg1.0_<tag><type>` property streams (001F UTF-16, 001E
   single-byte, HTML body as a fallback), and returns `null` rather than
   throwing on anything it doesn't understand.
   **Trap worth remembering:** under Vite's SSR transform `await import("xlsx")`
   resolves to the **`.default` wrapper**, so `XLSX.CFB` is `undefined` and the
   read throws — which this file's own catch reported as "not an email". It
   reproduced only in the running app, never under `bun run` or Vitest. The
   import now checks both shapes.
   Wired into `getFilePreview` (previews as text), and into
   `parseAuditFileCore`, which previously fell through to the catch-all
   "decode as UTF-8" branch — turning the binary into mojibake, getting an
   unparseable reply, and presenting **canned demo fixtures as if they were
   extracted from the customer's email**. That branch now also refuses anything
   that looks binary (NUL bytes / a run of replacement characters) instead of
   sending garbage, and `.docx` got its own branch too.
   `sheet-scan-dialog` accepts `.msg`/`.docx`/`.tsv`/`.md` and — importantly —
   **validates drag-and-drop**, which bypasses the picker's `accept` list
   entirely and was the route by which an unreadable file reached the parser.

7. **Constraints**: renames and extra rows affect the **one-page summary only**;
   `buildQuotePdf` still forces `DEFAULT_PRESENTATION` for `kind === "full"`, so
   the internal quote, the CSV and the emailed PDF keep every figure and the
   standard wording. There is still no flag for the final total — a proposal
   without a price is not a proposal. The PDF filename is now derived from
   `pricing_settings.companyName` instead of being hardcoded.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 errors — exactly
   the pre-existing baseline, none in any new or changed file**, `bunx biome
   check` clean on all new files and back to baseline on the changed ones,
   `bun run test` **398 pass / 403** (was 344/349 — **+54 new tests**; the same
   5 pre-existing `app-header.test.tsx` / `index.test.tsx` router-mock failures
   as every entry above). New suites: `summaryRows.test.ts` (15),
   `pendingOps.test.ts` (8), `msgText.test.ts` (7, built against **real** CFB
   containers written with `XLSX.CFB.write`, not mocks), plus 11 in
   `summaryOptions.test.ts` and 13 in `lumenProposer.test.ts`.
   **Browser-verified end to end** against the real quote `Q-00004`
   (auth-cookie + `auth.me` stub technique from entry #38, 1500×950): hid the
   three rows from the call (load reduction, equipment & recycling, deposit),
   renamed "Labor" → "Installation labor", added a "Permit fee $450.00" row, and
   confirmed the live preview matched at every step; the Turnkey badge now
   disappears with the Project model switch; saved, reloaded and confirmed every
   choice came back and the Download menu read "3 hidden · 1 renamed · 1 added".
   **Downloaded both PDFs and searched their bytes**: the summary is titled
   "PROPOSAL SUMMARY", omits all three hidden rows, carries the rename and the
   extra row, and has **no** estimator line and **no** invented "ComEd"; the full
   quote is still titled "QUOTE", still contains LOAD REDUCTION / Equipment &
   Recycling / Deposit / Estimator, and contains **none** of the customisations.
   Also confirmed a Scope of Work edit survives save + reload, that an uploaded
   `.msg` previews with its subject, sender, body and attachment name, and that
   dropping an unreadable file on the scan dialog is refused by name instead of
   becoming demo data. Every test artefact was removed afterwards (the quote's
   `summary_options` reset to the default and the test email deleted from both
   the `files` table and S3; the workspace's two original CSVs untouched).
   **Not verified**: the live AI leg of the `.msg` → line-items flow —
   this sandbox has no `AIS_ANTHROPIC_API_KEY`, so `parseAuditFileCore` returns
   its `no_key` result before reaching the new branch. The extraction it feeds
   is proven end to end through preview; the Claude call needs a keyed
   environment.

### Document analysis queue — `analysis_jobs` + `AnalysisQueuePanel`

1. **Goal**: reading a document is a 20-60 second AI call, and until now it
   happened inside a modal with a spinner. Requested: a real job queue, live
   progress, skeletons/spinners, and "complete transparency — what is
   happening, and why, and how", plus a setting to do it automatically.

2. **Why a table and not component state.** Held in a component, the work is
   lost by a refresh, a navigation or a closed laptop, with nothing to show
   for it; and two open tabs read the same file twice and pay for it twice.
   `analysis_jobs` (migration `0020_strong_domino.sql`) makes it survivable,
   inspectable and de-duplicated. **The unit of work is an S3 key, not a
   `files.id`** — a document on an unfinished intake form lives in a draft's
   JSON payload and has no `files` row yet, and those are precisely the
   documents someone most wants read.

3. **There is no background worker, and the code says so.** Nothing stays
   resident on this stack and a fire-and-forget promise after a response isn't
   guaranteed to survive, so the queue is drained by whichever browser has the
   app open (`useAnalysisQueueRunner`, mounted once in `AppLayout`). The
   consequences are handled rather than ignored:
   - **Two tabs can't collide.** A job is claimed with a single
     `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`. Verified
     against real Neon: sequential claims take distinct jobs, two concurrent
     claims never return the same row.
   - **A vanished runner doesn't strand its job.** The claim goes stale after
     `STALE_JOB_MS` (3 min — longer than the slowest real read, so a working
     job is never stolen) and another runner may take it, up to `maxAttempts`.
     Verified, including that an attempts-exhausted job is *not* reclaimed
     forever.
   - **Automatic retries back off.** `RETRY_BACKOFF_MS` (15s), because the
     likeliest transient failure is a shared AI rate limit and retrying that
     instantly makes it worse. Implemented by stamping `heartbeat_at` on a
     non-exhausting failure and requiring `heartbeat_at < now - backoff` in the
     queued branch of the claim; a **hand-pressed** retry clears it and runs at
     once, because that's a deliberate decision rather than an automatic one.
   - **Nobody open means nothing runs.** The panel says that instead of
     spinning forever.

4. **Polling, not sockets** (confirmed with the user). The state is already in
   the database, so a poll is stateless, survives a refresh, reconnects for
   free after a laptop wakes, and adds no moving part. `useAnalysisJobs` polls
   at 1.5s **only while something is queued or running** and stops otherwise —
   and overrides `router.tsx`'s app-wide 5-minute `staleTime`, which is exactly
   wrong for a list that changes under the user (same trap as entry #52). The
   runner ticks every 4s, skips hidden tabs (don't burn someone's AI budget in
   a background tab) and asks a cheap `count` before pulling any job rows.

5. **`src/lib/analysisSteps.ts` is the shared model.** The worker writes a step
   key; the panel turns it into wording. Every phase carries a **`why`** — the
   point of the feature is that a 40-second pause is only alarming when nothing
   says what it's for, so the reason is part of the model, not a tooltip
   afterthought. A test asserts every phase has one and that progress never
   goes backwards. Progress numbers are deliberately uneven: the AI call owns
   the widest span and shows elapsed time beside it, because pretending it
   advances smoothly would be a lie.

6. **"Nothing to price" is its own outcome.** A read that succeeds but finds
   nothing (a job log, a signed contract, the wrong page) is common and is
   **not** "ready to review" — labelling it that, with "0 fixture lines"
   underneath, invites someone to open an empty dialog and wonder what they did
   wrong. `isEmptyAnalysisResult` drives a neutral pill, a "See why" button and
   a separate badge, and it counts a **cost-only** document as a real result
   (a relamp or holiday-lighting job legitimately has no fixture lines at all).
   Found during browser testing, not by reading the code.

7. **Nothing reaches a quote on its own.** A finished job is a badge and a
   Review button. `AnalysisResultDialog` lists every extracted line and cost
   with a checkbox. `onApply` is optional on purpose: the intake form has a
   costing sheet to add rows to, the quote page doesn't (the sheet lives in the
   form), so there it reads out the findings and points at Edit Form rather
   than offering a button that would quietly do nothing.

8. **One reader, two callers.** `readDocumentsIntoSheet` was extracted from
   `scanIntoSheet` unchanged so a queued read and a manual Scan run *exactly*
   the same code — two readers would mean the same file producing different
   rows depending on which button was pressed. **It had to move to
   `src/server/documentReader.ts`**: a `createServerFn` has its handler
   stripped from the client bundle but a plain exported function does not, and
   this one reaches `auditParser` → `docxText` → `node:zlib`. Leaving it in
   `sheetScanService` (which the scan dialog imports) broke the build outright
   with `"inflateRawSync" is not exported by "__vite-browser-external"`. Same
   rule as `@/server/aiSuggestionLog`; `@/server/analysisQueue` exists for the
   same reason. **The build catches this — `tsc` does not.**

9. **Auto-analysis is server-side, so it can't be half-wired.**
   `pricing_settings.auto_analyze_documents` (off by default — every read is a
   paid AI call, so it must be a deliberate choice, not something a workspace
   discovers on its bill). `autoQueueAnalysis` is called from **every** path
   that stores a document — `uploadAuditFile`, `attachIntakeFiles`,
   `saveDraft` — so the setting means what it says regardless of which screen
   the file came in through. It re-checks for an existing job (someone may have
   pressed Analyse a second earlier) and never throws: an upload must succeed
   even if queueing doesn't, because a document that failed to queue can always
   be analysed by hand whereas a failed upload loses the file.

10. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (table
    and column confirmed), `bun run build` ✓, `bunx tsc --noEmit` **59 errors —
    exactly the pre-existing baseline**, `bunx biome check` clean on every new
    file (the two `noArrayIndexKey` suppressions in the review dialog are
    explicit and justified — extracted lines have no id, can read identically,
    and position is what `excludedLines` keys on), `bun run test` **411 pass /
    416** (was 398/403 — **+13 tests** in `analysisSteps.test.ts**; same 5
    pre-existing router-mock failures). `app-layout.test.tsx` now stubs the
    runner hook, consistent with that file's stated "isolate the shell" intent.
    **Queue mechanics were verified directly against real Neon** with a
    throwaway script rather than a mock: distinct sequential claims, no
    double-claim under concurrency, empty-queue returns nothing, stale reclaim
    with attempt increment, exhausted jobs not reclaimed, and the retry cooldown
    holding back a just-failed job then releasing it.
    **Browser-verified end to end with the live AI key** (auth-cookie +
    `auth.me` stub, 1500×1000): uploaded a realistic 4-fixture audit CSV through
    the quote's Documents card, pressed Analyse, and watched it move
    queued → "Pulling out the fixture schedule" → "Ready to review — Found 4
    fixture lines · 1 question" in 7s with the progress bar and elapsed timer
    live; opened the timeline and confirmed every phase shows its timestamp and
    its reason; opened Review and confirmed all four fixtures came back with
    correct quantities, minutes, material costs and before/after wattage notes,
    plus the clarifying question about the scissor lift the document didn't
    price. Repeated the whole flow on the **intake form**, where "Add to the
    sheet" put all four rows into the costing grid — verified in Postgres that
    the draft payload held the four real descriptions. Forced the **failure**
    path with a job pointing at a missing storage key: it showed the real
    reason ("That file is no longer attached to a project or draft."), the
    attempt count, and a working Try again. Also confirmed a genuinely empty
    document reads as "Nothing found / Nothing to price in this document"
    rather than a green tick. All test data removed afterwards (jobs, drafts,
    the uploaded file row and both S3 objects; the workspace's two original
    CSVs and its one project left untouched, and the setting left off).

### Preview for the intake form's attachments — `getFilePreviewByKey` + `/api/file-bytes`

1. **Reported as** "file preview is missing here", pointing at the File Upload
   list on the intake form. Correct: `/audits` and the quote's Documents card
   both had Preview/Download; the one place you could **not** preview a
   document was the form you had just attached it to.

2. **Why it wasn't a two-line fix.** Everything in the preview chain was keyed
   on `files.id`, and an intake form's attachments have **no `files` row** —
   they live inside a draft's JSON payload until the project is created. So
   there was no id to address them by, in the modal, in the preview service, or
   in the byte-streaming route.

3. **Shared, not duplicated.** `getFilePreview`'s ~175-line body moved to
   `src/server/filePreview.ts` as `buildFilePreview({ filename, streamUrl,
   downloadUrl, loadBytes })`; the id-based and new key-based server functions
   each just resolve their argument and call it. A second copy for keys was the
   obvious shortcut and the wrong one — the header of `@/lib/fileTypes` already
   records that these decisions were once duplicated across three call sites,
   which is how `.docx` ended up with no handling at all. It is server-only and
   a plain function because it reaches `xlsx`/`docxText`/`msgText` (same rule as
   `@/server/documentReader`); the types and caps moved to the dependency-free
   `@/lib/filePreviewTypes` so the modal, the builder and `fileService` can
   share them without importing each other, and `fileService` re-exports them so
   every existing import is unchanged.

4. **`src/server/uploadKeys.ts` — one validation, four callers.** A key from the
   browser is untrusted input: without a check, a key parameter is an
   unauthenticated read of any object in the bucket. `checkUploadKey` enforces
   the `uploads/` prefix, rejects traversal, and requires the key to still be
   referenced by a `files` row **or** a draft payload. `getStoredFileBytes` had
   this logic inline and now shares it, alongside `getFilePreviewByKey`,
   `getFileDownloadUrlByKey` and the new route.

5. **`/api/file-bytes?key=…`** mirrors `api.files.$id.tsx` for keyless
   documents — needed because a PDF or an image is handed to the browser as a
   URL rather than decoded server-side, and all three reasons that route exists
   (embedded-frame PDF rendering, wrong Content-Type on older objects,
   `download` being ignored cross-origin) apply identically. Returns **404, not
   403**, on a key the caller may not read: whether a given key exists isn't
   something to confirm. A document that *does* have a `files` row still streams
   through the id route, so behaviour is identical wherever it's opened from.

6. **Filename recovery.** Keys are `uploads/<folder>/<timestamp>-<index>-<name>`
   and the first preview title read `1788433362475-0-audit.csv`.
   `filenameFromKey` strips only this app's own prefix shape (≥10 digits, then
   an optional 1-3 digit index), so dashes inside a real name survive and a file
   merely *starting* with digits is untouched. Note `||` not `??` for the
   basename: a key ending in "/" splits to an empty string, not undefined —
   caught by a test, not by review.

7. **UI**: Preview and Download per saved attachment, plus a "Saving…" hint on a
   file still in the browser (the draft auto-save stores it a second or two
   later, and a Preview button that failed until then would read as broken).

8. **Validation**: `bun run build` ✓ (the client bundle is the thing that
   catches a server-only import leaking — `tsc` does not), `bunx tsc --noEmit`
   **59 errors, exactly the pre-existing baseline**, `bunx biome check` clean on
   all new files and unchanged on the touched ones, `bun run test` **415 pass /
   420** (+4 in the new `uploadKeys.test.ts`; same 5 pre-existing router-mock
   failures). **Browser-verified all three preview surfaces after the refactor,
   not just the new one**: `/audits` (by id) still renders its CSV as a table,
   the quote's Documents card still previews, and the intake form now previews
   its attachment by key with the correct `audit.csv` title and the real
   spreadsheet contents. Downloaded from the form and confirmed the saved
   filename is `audit.csv` and the bytes are **identical to the source file**.
   Test data removed afterwards.

### Document analysis switches — `@/lib/documentSettings` + `DocumentAnalysisCard`

1. **Reported as** "toggle button is there, but save is not there", plus: hide
   the Analyse buttons when it's off, add a switch for manual analysis, and
   "fix things configurably and scalably".

2. **The save bug was real and was mine.** The switch called `setForm` directly
   instead of the page's `set()` helper, so `dirty` was never set and the
   shared "Save all settings" button stayed **permanently disabled** — the
   setting could not be saved at all. Rather than fix that one wiring, the
   switches were moved out of the shared form and now **write immediately**
   with a toast: a switch reads as an action, not as a form field you go on to
   commit, so there is nothing left to forget. The pricing fields keep the
   shared Save button, because those genuinely want reviewing first.

3. **"Preview not working" was not reproducible and was not a bug.** Checked all
   four surfaces (`/audits`, the quote's Documents card, New Project, Edit
   Form) with the setting both on and off — every one previewed correctly. The
   user confirmed they were on the **published** app, which doesn't carry the
   intake-form Preview button until the next publish. Worth remembering: a
   report about behaviour that works in preview is very often a publish lag,
   and it's cheaper to ask which environment than to hunt for it.

4. **A registry, not three booleans** (`src/lib/documentSettings.ts`). Each
   switch has to appear in four places — the settings card, the defaults, the
   UI that hides itself, and the server check that enforces it — and the one
   that gets forgotten is always the server check, which is the only one that
   matters. So switches are declared once (`key`, `label`, `description`,
   `note`, `default`, `dependsOn`) and everything derives from that. **Adding a
   fourth switch is one entry there, one boolean column, and nothing else.**

5. **Master + two children.** `documentAiEnabled` (default **on**) with
   `manualAnalysisEnabled` (on) and `autoAnalyzeDocuments` (off) beneath it.
   `isDocumentFeatureOn` walks the dependency chain, so a child reads as off
   while its parent is off **without its stored value being rewritten** —
   turning the master back on restores exactly what the workspace had chosen.
   The card renders parents and children from `rootToggles()`/`childToggles()`,
   indenting and disabling a child whose parent is off. It also has a cycle
   guard: a mis-declared `dependsOn` would otherwise hang the render.
   `resolveDocumentSettings` takes the default for any column a row predates,
   so adding a switch can never silently disable a feature for an existing
   workspace.

6. **Enforced server-side, because a hidden button is not a setting.**
   `requireDocumentAi(mode)` throws with the same wording the UI shows, and is
   called by `enqueueAnalysisJobs` and `scanIntoSheet`; `autoQueueAnalysis`
   checks the auto switch through `isDocumentFeatureOn` rather than
   re-implementing the dependency; `runNextAnalysisJob` starts nothing new
   while the master is off but **leaves queued work alone** so it resumes if
   the switch goes back on. The runner hook also stops polling when the feature
   is off — that's efficiency, not enforcement.

7. **Validation**: `bun run db:generate` + `db:migrate` ✓
   (`0021_wet_talisman.sql`), `bun run build` ✓, `bunx tsc --noEmit` **59 —
   the pre-existing baseline**, `bunx biome check` clean on all new files,
   `bun run test` **429 pass / 434** (+14 in `documentSettings.test.ts`; same 5
   pre-existing router-mock failures). **Browser-verified**: flipping a switch
   saves on its own (toast shown, value confirmed in Postgres — this is the
   reported bug, now fixed); with the master **off** the Analyse buttons on the
   quote (2 → 0), the Scan button on the form (1 → 0) and the queue panel all
   disappear, and the two child switches render dimmed, disabled and captioned
   "Unavailable while AI document reading is off."; turning it back on restores
   them. **Server enforcement tested directly**, not just the UI: with the
   master off `requireDocumentAi("manual")` refuses and `autoQueueAnalysis`
   inserts 0 rows; with only on-demand off, manual is refused while auto is
   still allowed. Workspace left as found (master on, on-demand on, automatic
   off) and all test rows/S3 objects removed.

### Background jobs — `_protected/jobs.tsx`

1. **Goal**: one page showing every document the AI has been asked to read,
   across the workspace. The inline panels answer "what is happening to *these*
   documents"; this answers "what is happening at all" — the question you have
   when something queued an hour ago never came back, or when deciding whether
   automatic reading is worth leaving on.

2. **Data flow**: `listAllAnalysisJobs({ filter })` → `useQuery` on
   `["analysis-jobs","all",filter]`. Deliberately a **separate server function**
   from `listAnalysisJobs`, which refuses to run without a scope so an inline
   panel can never accidentally show another project's documents — listing
   everything is the whole point here, so it says so in its name rather than
   being a special case of the scoped one. It left-joins `projects` for the row
   label (a job queued from an unfinished form has no project yet) and caps at
   500.

3. **One row component, three places.** `AnalysisJobRow` is exported from
   `analysis-queue-panel.tsx` and used by both inline panels and this page, so
   a job can't look different depending on where it's seen. It gained an
   optional `context` slot, which the page fills with a link to the project (or
   a "Not yet a project" badge) — the panels don't need it, because you're
   already on the project.

4. **Clear finished.** Without it the list only ever grows.
   `clearFinishedAnalysisJobs` deletes **only** terminal rows (`succeeded`,
   `failed`, `cancelled`), so it can't cancel work by accident; the confirm
   states the count and that no document or quote is touched. Verified: with 3
   finished and 2 active, it removed exactly 3.

5. **Polling** matches the panels — 2s while anything is active, off otherwise.
   The counts come from a separate unfiltered query so the stat cards keep
   their meaning when a filter pill is selected (otherwise "Waiting: 0" would
   just mean "you're looking at the Finished tab").

6. **Constraints**: no Apply here, only Review — the costing sheet lives in the
   intake form, so the dialog reads out the findings and points at the form
   rather than offering a button that couldn't do anything from this page.
   When AI reading is switched off the page still shows the history, with a
   banner saying nothing new will run.

7. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 — the
   pre-existing baseline**, `bunx biome check` clean on the new file,
   `bun run test` **429/434** (unchanged; same 5 pre-existing router-mock
   failures). **Browser-verified** against five seeded jobs covering every
   state (queued, running, succeeded-with-lines, succeeded-with-nothing,
   failed-and-exhausted): all 5 listed; filters returned 2 / 2 / 1 / 5 for
   In progress / Finished / Couldn't read / All; search by project name
   narrowed to 1; the timeline expanded with its per-phase reasons; 3 project
   links rendered and the two draft jobs showed "Not yet a project"; Clear
   finished removed the 3 terminal rows and left the 2 active ones. Sidebar
   entry and breadcrumb both read "Background jobs". Seed data removed and the
   workspace settings restored afterwards.
   **Testing note**: count job rows by their "What's happening" toggle — the
   card's class list is not a stable selector, and `getByText` collides with
   the identically-worded filter pill and stat-card labels.

### Silent upload failures — `@/server/storageHealth`

1. **Reported as** "preview, analyse, download button are disabled on
   production", with a screenshot of three documents on `/quote/3` all captioned
   "Name only — file content wasn't stored".

2. **The buttons were right; the data was wrong.** `files.s3Key` was null on all
   three, so disabling them was correct. The bug was upstream: **four upload
   paths wrapped the S3 write in a bare `catch {}`** — commented "S3 not
   configured — store metadata only" — and inserted the row anyway. A 124 KB
   Outlook email uploaded with no error and became permanently un-openable.
   Nothing was logged, so there was **no way to diagnose it from outside**.
   The `size` column being populated is what proves the bytes reached the
   server and the S3 write itself failed.

3. **Rule now: a failed upload is a failed upload.** `storeUploadedFile` throws
   with a readable reason and no row is written — losing the file with an
   explanation is strictly better than "keeping" it in a form that can never be
   opened. Every path logs the underlying error. Two deliberate exceptions:
   `saveDraft` (auto-saves in the background; losing someone's typed form over
   an attachment would be worse, so it logs and drops the attachment) and
   `attachIntakeFiles` (project creation must not fail over a document — it
   now returns `failedAttachments`, which the form surfaces as a 10-second
   toast naming them).

4. **The same swallow existed one level up.** The Documents card's per-file
   `catch` discarded the reason and said "Please try those again" — actively
   wrong advice during a storage outage. It now keeps the first real error and
   shows it.

5. **`checkStorageHealth()` — a real write-read-delete round trip**, surfaced in
   Settings → Document analysis. Checking that the `S3_*` variables exist is
   **not** the same as checking that uploads work: expired credentials look
   perfectly configured. Telling those two apart from outside the server is
   exactly what was impossible when this was reported, and is why the check
   does a round trip rather than reading env vars.

6. **Recovery for rows that already exist.** `reattachFileContent` fills in a
   name-only row in place, keeping its project, type and position — delete and
   re-upload would work but loses all three, which matters on a quote already
   reviewed. It refuses a row that already has content, so it can't quietly
   swap one document for another.

7. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 — the
   pre-existing baseline**, `bunx biome check` clean on new files, `bun run
   test` **434/439** (+5 in `storageHealth.test.ts`; same 5 pre-existing
   router-mock failures). **Browser-verified by actually breaking storage**
   (invalidated `S3_SECRET_KEY` in `.env.local`, restored byte-identically
   afterwards — `diff` confirmed): Settings correctly flipped to "File storage
   problem" quoting the real AWS error ("The request signature we calculated
   does not match…"); an upload then **failed with that reason shown to the
   user and created no row** (the `files` table was unchanged — this is the
   whole fix), and the server logged
   `[storage] uploadAuditFile: failed to store "…" (463 bytes): …`. With
   storage restored, seeded a name-only row mimicking production's
   `SJCOGIC Estimate.msg`, confirmed Preview was disabled, used **Attach the
   file**, and confirmed Preview/Analyse/Download all became enabled and the
   preview rendered the real content. Test rows and S3 objects removed.

8. **Still unresolved, and outside this sandbox**: whether production's storage
   is unconfigured or its credentials are failing. The MCP token expired this
   session so `agentic_coding_create_storage` couldn't be called to check.
   Once published, Settings → Document analysis answers it directly, and the
   three existing rows can be recovered with **Attach the file** — no need to
   delete and re-add them.

### Storage reconciliation, and three more silent-loss bugs

Asked after the "Name only" report: *can the production files be restored, and
are there other issues like this?*

1. **Can they be restored — the honest answer.** If the bytes never reached
   storage, no: the content only ever existed in the uploader's browser. But
   nobody had *looked*, and there is a real path where the objects DO exist —
   a draft uploads attachments to `uploads/drafts/…` and the project links them
   in a second step, so a failure between the two leaves a real object with no
   row pointing at it. Guessing either way would have been worse than useless,
   so the deliverable is a check the user can run on production, not an answer
   from me.

2. **`StorageCheckCard` on `/audits`** (`auditStorage`) lists the bucket and
   cross-references every `files` row and draft payload, producing three lists:
   **recoverable** (contentless row + matching unreferenced object → one-click
   Restore), **unrecoverable** (nothing matches; says plainly the bytes were
   never written and to use "Attach the file"), and **orphans** (objects
   nothing references). It renders as a single quiet line when everything is
   accounted for.

3. **Details that matter in the matching.** Filenames are compared, not keys —
   a dead row never had a key, because the upload that would have generated one
   failed. Where several unreferenced objects share a filename, an **exact size
   match wins**: attaching the wrong revision to a quote is worse than
   reporting it unrecoverable. Draft payloads are matched by substring, not
   `JSON.parse`, so a payload whose shape has since changed still counts as a
   reference — otherwise a live draft's attachment would be listed as an orphan
   and invite deleting it. `restoreFileFromStorage` and `deleteOrphanObjects`
   both **re-verify at write time**, because the audit that produced the
   suggestion may be minutes old.

4. **Listing isn't in the shared S3 client** (upload/download/delete/presign
   only), so `@/server/storageReconcile` builds its own client from the same
   environment and reuses `refreshS3Credentials` for the expired-token retry,
   so it behaves like everything else.

5. **Three more bugs of the same class — a write fails and the user is told
   nothing:**
   - **Silent draft auto-save failure.** The status line simply stopped
     updating, so the form went on looking saved while the work wasn't, and the
     tab gets closed. Now a persistent "This form hasn't been saved" banner
     with the real error and a Retry, plus a red "Not saved" in the header —
     checked **before** `lastSavedAt`, because after a failure "Draft saved
     2 min ago" is a lie.
   - **Attachments vanishing.** `saveDraft` dropped a file it couldn't store
     and the client then cleared its whole pending list, so the file
     disappeared from the form with no message. `SaveDraftResult` now carries
     `failedAttachments`; the client keeps exactly those picked (so they stay
     visible and are retried) and toasts.
   - **`createProjectFromIntake` / `updateProjectFromIntake`** likewise return
     `failedAttachments`, surfaced as a 10-second toast naming them.

6. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 — the
   pre-existing baseline**, `bunx biome check` clean on new files, `bun run
   test` **434/439** (same 5 pre-existing router-mock failures).
   **Browser-verified against a faithful reproduction of production**: seeded
   (a) a contentless row whose bytes WERE in the bucket, (b) a contentless row
   with nothing in storage, (c) an unreferenced object. The card classified all
   three correctly — "1 can be restored / 1 missing / 73 unused" (those 73 were
   genuine leftovers from this session's testing, which is itself evidence the
   orphan detection works). **Restore** re-linked the file and Preview then
   rendered its real content; **Remove unused files** deleted all 73 and — the
   thing that had to be checked — **left both real workspace CSVs intact, bytes
   verified present afterwards**. The draft failures were each reproduced by
   intercepting the `saveDraft` server function (its URL is base64-encoded
   JSON, so match by decoding, not by substring) and by invalidating
   `S3_SECRET_KEY`: the banner appeared and cleared on retry, and the
   attachment stayed listed with a toast rather than vanishing. `.env.local`
   restored byte-identically (`diff`), all test rows and objects removed.

7. **For production**: publish, then open **Audits & Files**. The storage check
   will say which of the three files are recoverable. Any it can restore, it
   restores in place; any it can't were never stored and need re-uploading via
   **Attach the file**, which keeps the row's project, type and date.

### Full PDF failure + removing rows from the whole quote

**1) "Full PDF generation is failing" (production only).**

- **Could not be reproduced.** A 1,141-fixture quote with no wattage (matching
  the reported screenshot), custom columns, per-line notes and an itemised
  equipment breakdown generated cleanly in dev **and** against the production
  build served locally via `bun run preview`. Worth doing that second check
  before concluding anything — it is the only way to catch build-shaped
  failures without deploying.
- **The real bug was the error handling.** `generatePdf`'s catch showed
  "PDF generation failed / Please try again", discarding the cause. An
  unreproducible failure behind a generic message is undiagnosable for
  everyone. It now shows the actual error (20s toast) with the trace still in
  the console. Same blind spot as the silent uploads — worth grepping for
  `"Please try again"` before adding another.
- **Hardened the likeliest cause.** jsPDF's `text`/`splitTextToSize` call
  String methods on their argument and **throw on a non-string** — a number out
  of a custom column does it. All seven `splitTextToSize` call sites now go
  through `wrapText`, and `fitText`/`row2col`/`totalRow` through `asText`, so no
  single odd value can abort the document. This matters most for the full PDF
  because the custom-columns block, line notes and equipment breakdowns are
  full-only sections — which fits "the summary works, the full one doesn't".
- **`import("jspdf")` is a lazy chunk**, and a chunk that fails to fetch (stale
  index after a redeploy, proxy hiccup) throws exactly this way and is
  invisible in dev. One retry, then a message naming that specific problem.
  **Verified** by aborting the jspdf request in Playwright: the toast reads
  "The PDF library couldn't be loaded. This usually clears after a page
  refresh…" instead of "Please try again".

**2) Removing components from the quote, not just the summary.**

- The switches previously affected the one-page summary **only** —
  `buildQuotePdf` forced `DEFAULT_PRESENTATION` for `kind === "full"` and the
  on-screen document ignored them entirely. That boundary was deliberate when
  the feature shipped (see the earlier "Scope boundary" note) and is now
  **superseded**: "remove load reduction from this quote" has to mean the whole
  quote. One set of switches now drives the on-screen document, the full PDF
  and the summary.
- **Nothing changes for existing quotes**: no stored options means every flag
  is on. The **job costing CSV still carries every figure** — that is the
  internal record and is deliberately exempt.
- New `showEnergySavings` key for the Energy Savings & Incentives block
  (chart + payback). It only ever existed on the full document, and hiding the
  "Load reduction" figure shouldn't silently take a whole section with it. Its
  "not applicable" placeholder is gated too — a placeholder for a section
  you've switched off is noise.
- `ScopeSection` now builds its stat cards from `buildSummaryScope`, the same
  shared model the PDFs use, so the three renderers cannot drift. Help text is
  keyed by row key (`STAT_HELP`), not label, so a renamed row keeps its
  explanation. `TotalsSection` gates each row individually — its pending-diff
  rendering is untouched.

**Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 — the pre-existing
baseline**, `bun run test` **434/439** (same 5 pre-existing router-mock
failures). **Browser-verified**: on a 1,141-fixture quote, hid Load reduction
and Deposit, then confirmed both vanished from the on-screen document **and**
from the downloaded full PDF (searched its bytes), while Fixture count and the
fixture schedule remained. Normal PDF generation re-confirmed working
afterwards. Test project and all seeded data removed; the workspace's one real
quote left with `summary_options` null.

### Delete for documents and analysis, and the duplicate-row bug

Reported as "delete for file upload and analysis", with a screenshot showing
**two rows for one document** — a stale "Couldn't read: File content is empty or
missing in storage" beside a successful read of the same file.

1. **The duplicate was a real defect, not just clutter.** Jobs are keyed by
   storage key, and the same document can acquire a **new** key: re-saving a
   draft re-uploads it as `uploads/drafts/<new timestamp>-…`. The de-dupe in
   `enqueueAnalysisJobs` matched on key alone, so the old job survived — and
   its key genuinely no longer existed, which is why it reported the file as
   missing. Two contradictory rows for one file, one of them alarming and
   wrong. Enqueue now supersedes by **filename within the same project/draft**
   and **deletes** the previous job rather than cancelling it: a superseded
   attempt is noise, and "Stopped" would imply a person stopped it.

2. **Delete on every analysis row** (`deleteAnalysisJob`), in the inline panels
   and on the Background jobs page — they share `AnalysisJobRow`, so it is one
   control. Deleting a running job is safe by construction: the runner claims
   atomically and writes back by id, so a deleted row's update matches nothing.
   The toast says the **document itself is untouched**, because a bin icon next
   to a filename otherwise reads as "delete the file".

3. **Deleting a document now deletes its analysis** (`deleteAuditFile`), before
   the row goes so `fileId` still resolves. Left behind, those rows keep
   reporting on a file nobody can find — the exact confusion above.

4. **Removing a draft attachment cleans up properly** (`discardDraftAttachment`).
   It previously only dropped the item from the form's list, orphaning the
   stored object (the storage check now reports those) and leaving its jobs
   pointing at a document that had gone. The new server function refuses a key
   that belongs to a real `files` row, so a draft can't delete a project's
   document. A project attachment still goes through `removedFileIds` and is
   deleted on save, unchanged.

5. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 — the
   pre-existing baseline**, `bunx biome check` clean, `bun run test` **434/439**
   (same 5 pre-existing router-mock failures). **Browser-verified** by seeding
   the exact reported state — two jobs, one failed and one succeeded, for one
   filename: the delete control removed the stale row and left the good one;
   re-analysing a document that had a stale job under an **old key** replaced
   it rather than adding a second row (1 row before, 1 after, old error gone);
   deleting a document from `/audits` removed its job too (1 → 0).
   **Testing note**: `/audits` delete is behind a confirm whose button reads
   "Remove file", and the first attempt correctly did nothing — worth using a
   throwaway row rather than one of the workspace's real files. Both real files
   verified still present with their bytes afterwards; all seeded rows removed.

6. **Delete is now on the quote's Documents card too** (reported: "option to
   delete documents", pointing at `/quote/4`). **This supersedes the last
   sentence of entry #66 above**, which deliberately left delete off that card
   and kept it on `/audits`. Requiring someone to leave the quote, find the
   file among every other project's, and match it by name was the wrong call —
   the card is where a document is looked at, so it is where it gets removed.
   UI only: `deleteAuditFile` already removed the stored object, the document's
   analysis jobs and the row (see item 3 above), and was already wired to a
   confirm dialog on `/audits`. The card reuses it behind the same
   confirmation, whose wording names the analysis that goes with it, and
   invalidates `["project-files", projectId]`, `["files"]`, `["dashboard"]` and
   `ANALYSIS_JOBS_KEY` so `/audits`, the dashboard and the queue panels can't
   be left showing a document that no longer exists. **Validation**:
   `bun run build` ✓, `bunx biome check` clean on the changed file,
   `bun run test` **434/439** (unchanged — the same 5 pre-existing router-mock
   failures as every entry above). **Not browser-verified**: Chromium can't be
   launched in this session (sandboxing unavailable as root), so this was
   checked against the `/audits` delete flow it mirrors rather than clicked
   through; the destructive path is the same already-proven server function.

### Deleting a project, and the attachment stuck on "Saving…"

Reported together: *"delete from project option"* and *"sometime file upload
stucks at saving"*, with two screenshots of the intake form's File Upload list —
one file badged "Saved", another reading "Saving…".

1. **Deleting a project was broken, not missing.** `deleteProject`
   (`projectService.ts`) has existed since early on and is wired to the row
   pop-up on `/` and ⋯ → Delete project on the quote. But every foreign key
   involved is `ON DELETE NO ACTION`, and it cleaned up only the quote chain
   and `files` — **`analysis_jobs` (by `project_id` AND by `file_id`) and
   `ai_suggestions.project_id` were never touched.** So the moment a project's
   documents had been read by the AI, the delete aborted on a constraint
   violation. **Reproduced against the real database** with a seeded project
   before changing anything: the old order fails on
   `delete from "files" where "files"."project_id" = $1` — the `file_id`
   reference, exactly the one `deleteAuditFile` already handles and this did
   not. Two deliberate choices in the fix: **analysis jobs are deleted** (they
   are operational, and would otherwise report on a document nobody can find),
   while **AI suggestions are unlinked, not deleted** (`project_id` set to
   null) — the documents, the AI's proposal and what the estimator actually
   submitted are all stored inline, so the row stands alone, and deleting a
   project should not erase the training record of what the AI got wrong. The
   project's stored objects are now removed from the bucket too, best-effort
   and after everything else: a leftover object is recoverable from the storage
   check on Audits & Files, an undeletable project is not.

2. **The generic toast is what made this invisible.** Both call sites said
   "Failed to delete project. Please try again." and threw the cause away, so a
   deterministic constraint failure looked like a transient glitch. Both now
   show the real message. Same blind spot as the silent uploads and the PDF
   failure above — **grep for `"Please try again"` before adding another.**

3. **Delete is now a row action on the Projects list.** It was reachable only
   by opening the row's pop-up or the quote's ⋯ menu. The mutation itself is
   shared by the row and the pop-up (`useDeleteProjectMutation` in
   `index.tsx`), so the wording, the invalidations (`dashboard`, `files`,
   `project-files`, `analysis-jobs`) and the error handling can't drift between
   the two. `stopPropagation` on the button, or the click opens the row modal
   underneath the confirmation.

4. **"Saving…" was hard-coded, not a status.** Every `File` in `selectedFiles`
   rendered that text unconditionally — it was a two-list render (picked vs
   stored), not a per-file state machine. Three ways it stuck:
   - **Edit mode (`?project=<id>`) never saves.** Auto-save is switched off
     there by design (the work belongs to the project, not a draft), so a newly
     attached file waited for "Save & Rebuild Quote" — reading "Saving…" the
     whole time, with Preview absent and "Analyse in the background"
     permanently disabled, since both need a stored key. **Fixed properly
     rather than by relabelling**: the project already exists, so attachments
     are now stored on attach via `uploadAuditFile`, exactly as they are from
     the quote's Documents card. They arrive with a `fileId`, which
     `attachIntakeFiles` already skips when linking `existingFiles`, so saving
     the form cannot create a second copy. Consequence worth knowing: a file
     attached this way is on the project immediately, even if the form is then
     cancelled — the same as uploading from the Documents card, and the "Saved"
     badge says so. Removing it still goes through `removedFileIds` and takes
     effect on save.
   - **Attaching a file wasn't a "change".** The auto-save signature is built
     from `draftPayload`, whose file field is the *saved* list, so a picked
     file didn't alter it — attach a document to an otherwise untouched form
     and no save was ever scheduled. Hence `pendingFileCount` in the effect's
     bail-out and its dependencies. It deliberately **excludes files storage
     has already rejected**, or auto-save would retry the same doomed upload
     every two seconds.
   - **A failed save kept claiming success.** The `failedAttachments` path
     calls `setSaveError(null)`, so the persistent banner does not appear —
     the only signal was an 8-second toast, after which the row still read
     "Saving…" while the header said "Draft saved just now". Failures are now
     recorded per file (`attachmentErrors`, keyed by `fileKeyOf`) and the row
     shows "Couldn't save" with a Retry that re-uploads just that file.

5. **Two more things found while in there.** "Clear all" called
   `setSavedAttachments([])` directly, bypassing `removeSavedAttachmentAt`
   entirely — a project's documents were never queued for deletion and a
   draft's stored copies were orphaned in the bucket; it now routes every file
   through the same removal (back to front, so each index stays valid). And
   removing a saved document happened on one click of a small ✕ with no
   warning, which for a draft deletes the stored file there and then; it now
   asks, with wording that differs for a draft (immediate) and a project
   (on save).

6. **Trap re-encountered:** `handleFilesPick` computed its de-duplicated
   additions *inside* the `setSelectedFiles` updater and read the variable back
   out afterwards — the same mistake that once made the paste handler report
   "Pasted 0 rows". Updaters are not guaranteed to run synchronously and run
   twice in development. Computed outside now.

7. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **60 errors — the
   pre-existing baseline, none in any changed file** (the three in `index.tsx`
   are the long-standing unused `IconFlag`/`IconLoader2`/`prevFilterRef`),
   `bunx biome check` clean on `projectService.ts` and back to the single
   baseline dropzone `noStaticElementInteractions` warning on `new-quote.tsx`,
   `bun run test` **434/439** (unchanged — the same 5 pre-existing router-mock
   failures as every entry above). **The delete fix was verified against the
   real database**, not by inspection: a throwaway project was seeded with a
   quote, line items, a document, an analysis job referencing both the project
   and that file, and an AI suggestion row; the old delete order failed on the
   `files` delete, the new order removed the project and its jobs cleanly and
   left the AI suggestion in place with a null `project_id`. The workspace's
   own project was untouched (project count 4 before and after) and the probe
   rows were removed. **Not browser-verified**: Chromium cannot be launched in
   this session (sandboxing is unavailable as root), so the form changes were
   checked by build/typecheck/lint and against the already-proven
   `uploadAuditFile` path they reuse, rather than clicked through.

### Quote letterhead, and free text that keeps its line breaks

Both from Candela Systems, in the same thread: change the top-left of the
quote to their real address plus the estimate author's email ("maybe we should
make that editable"), and stop a bulleted Scope of Work collapsing into one
paragraph when it is downloaded.

> **Superseded by "The header as an editable list of lines" below.**
> `@/lib/quoteLetterhead` and `letterheadLines()` are gone; the header is now
> an ordered list of rows in `@/lib/documentHeader`. The reasoning in this
> entry still holds — one builder, renderers that only paint — but the six
> fixed fields it describes no longer exist.

1. **The letterhead is built in one place, `@/lib/quoteLetterhead`.** That
   block is painted by THREE renderers — the on-screen document (`DocHeader`),
   the on-screen Proposal Summary (`SummaryDoc`, which is also the live preview
   in "Customize proposal summary") and `buildQuotePdf` for both downloads —
   and each had hand-written its own copy, which is exactly how the earlier
   eight-way drift recorded above happened. `letterheadLines()` returns the
   lines; `@/components/quote/letterhead-block` paints them on screen and the
   PDF walks the same list. It now reads name / street / city-state-ZIP /
   phone / creator email / website, one per line — the `·` joins, the tagline
   and the IL licence line are gone from all three.
2. **A fallback only covers a value that isn't there**, not one that is blank.
   `company_*` are `NOT NULL`, so an empty string means somebody deliberately
   cleared the field in Settings and its line is dropped; substituting the
   default there would make a cleared field silently reappear on the quote.
   `companyTagline`/`companyArea`/`companyLicense` columns were **kept** (no
   destructive migration) and only their inputs removed, so Settings shows
   exactly what prints.
3. **`quotes.estimator_email` travels with the quote.** Captured once on the
   intake form (prefilled from the signed-in user, correctable before saving),
   plumbed through `DraftPayload` → `ProjectIntakePayload` → the quote row →
   `reconstructSnapshot` → `duplicateQuote`, and editable in the quote's own
   edit mode. It must **not** be read from the current user at render time: a
   quote opened next month by someone else has to keep showing its author.
   Nullable, and the letterhead falls back to `pricing_settings.companyEmail`,
   so every pre-existing quote still prints an email.
4. **The phone needed a data fix, not just a default.** `ADD COLUMN … DEFAULT`
   fills existing rows, so the new address/website landed everywhere — but
   `ALTER COLUMN … SET DEFAULT` does nothing to the row that already exists,
   which would have printed the new address beside the old placeholder number.
   Hand-written migration `0023_letterhead_phone.sql` updates the phone **only
   where it is still the seeded `(312) 555-0100`**. The runner
   (`src/server/db/migrate.ts`) tracks migrations by filename and applies any
   `.sql` in the folder, so a hand-written one is safe here — it is not a
   drizzle journal.
5. **Bullets survive the download because one helper decides what a line is**
   (`@/lib/scopeText`). `parseTextBlocks` turns the raw text into
   `bullet | paragraph | blank` blocks (markers `-`, `–`, `*`, `•` — Word and
   Outlook substitute the last two — and a marker needs a following space, so
   `-40W` stays text); `groupTextBlocks` gathers runs of bullets for the
   screen; `layoutTextBlocks` flattens them into one draw op per printed line
   for the PDF. **The wrapping is injected** because only jsPDF knows how wide
   a string renders, while the indent/gap rules stay shared — that is what
   keeps the screen and the two PDFs identical.
6. **Hanging indent, both media.** On screen `@/components/quote/doc-text`
   uses flex with a separate dot rather than `list-disc`, so a wrapped second
   line aligns under the text. In the PDF a bullet is wrapped to `col - 4mm`
   and drawn at `M + 4mm` with the dot at the margin, and **every** line goes
   through `newPageIfNeeded`, so a long list breaks across pages instead of
   running off the bottom. A typed blank line is a ~2mm gap, not an empty row.
7. **Terms and Internal Notes use the same renderer** (`markdown` flag on, so
   the `**bold**` handling from entry #9 above is preserved) — same kind of
   free-text box, same collapsing bug, and the PDF's Terms section no longer
   pushes the whole string through a single wrap-and-draw call. **Nothing about
   storage changed**: the text stays plain with newlines exactly as typed, so
   saved quotes pick this up with no data migration.
8. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (all
   four columns confirmed), `bun run build` ✓, `bunx tsc --noEmit` **60
   errors — the pre-existing baseline, none in any changed file**, `bunx biome
   check` clean on the new files and back to baseline on the touched ones,
   `bun run test` **472 pass / 477** (was 434/439 — **+38 tests**; the same 5
   pre-existing `app-header.test.tsx`/`index.test.tsx` router-mock failures).
   New suites: `scopeText.test.ts` (18, including the customer's actual scope
   text and the dot-on-first-line-only/narrower-wrap rules),
   `quoteLetterhead.test.ts` (7), and rendered-DOM tests for both new
   components (13) asserting three `<li>`s instead of one paragraph, the
   hanging-indent structure, one `<p>` per letterhead value with no `·`, and no
   tagline/licence text. **The PDF was rendered for real** with jspdf using the
   same helpers, column width and font, then the bytes inspected: the six
   letterhead lines are present (the tagline and licence are not), the divider
   sits below **both** header columns (the taller left block no longer
   collides), a 60-bullet scope produced 60 dots and 124 lines across 2 pages,
   every continuation line carries the 4mm indent, and no drawn line exceeds
   the right margin.
9. **Browser-verified in a later session, end to end** — and the suite is now
   fully green. **`bun run test` 477/477.** The 5 long-standing
   `app-header.test.tsx`/`index.test.tsx` failures quoted in every entry above
   were stale mocks, not product bugs, and are fixed: the header gained a
   search box (`useNavigate`) that its mock never provided, and the projects
   page gained `Route.useSearch()`, which needs a live router — that file now
   stubs `createFileRoute` so the page component still renders in isolation,
   and its "New Project" assertion uses `getAllByRole` because with no
   projects the page legitimately renders two (header + empty state).
   **Chromium does run here** despite what the earlier note says — the MCP
   browser can't launch as root, but `playwright-core` driven from a script
   with `chromiumSandbox: false` and `executablePath: "/opt/google/chrome/chrome"`
   works. Auth via the `ais-auth-cookie` + an `**/api/trpc/auth.me*` stub, and
   **that stub must be superjson-shaped** (`[{result:{data:{json:{data:{…}}}}}]`)
   — a plain tRPC body silently yields no user, which looks exactly like a
   broken prefill. Verified on the real quote: the letterhead reads the six
   lines one per row with no tagline or licence; a bulleted scope renders as
   three `<li>`s on the document **and** in the "Customize proposal summary"
   preview; the wrapped second line of a bullet starts at x=122 with the dot
   at x=105, i.e. under the text. Edit mode's Estimator email updated the
   letterhead live, survived save + reload and was confirmed in Postgres.
   Both PDFs were downloaded and their draw operations inspected: bullet
   glyphs at the margin (x=39.69) with text at x=51.02, continuation lines at
   51.02, a typed blank line rendering as a ~2mm gap, and the numbered Terms
   clauses keeping their own nested bullets. A 40-bullet scope produced 43
   dots across 3 pages, broke cleanly mid-list (continuation still indented at
   the top of page 2), never crossed the bottom margin and never started past
   the right one. Settings → Company Identity shows exactly the six printed
   fields, saved all three new ones, and they appeared on the next quote
   opened. All test edits were reverted (scope/terms regenerated from
   `buildScopeText`/`DEFAULT_TERMS`, `estimator_email` back to null, company
   address/website restored).

### The header as an editable list of lines — `@/lib/documentHeader`

The six fixed values in the top-left of the quote included
`estimating@candelasystems.com`, a mailbox that does not exist at Candela
Lighting. Two emails and a phone call went into getting one line changed,
because "delete a line" was a code change. It isn't one any more.

1. **The model is a list, not a set of fields.** `HeaderField[]` —
   `{ id, label, value, visible, kind: "text" | "token" }`, ordered, capped at
   12 (`MAX_HEADER_FIELDS`). `id` is generated and stable and is **never** the
   label: renaming a row must not break a per-quote override, and no renderer
   may style a row by id (see 5). `label` names the row in the editor only and
   is never printed.
2. **`kind: "token"` means the value is a template resolved against the
   quote** — `{{estimator.email}}`, `{{estimator.name}}`, `{{quote.number}}`,
   `{{project.customer}}` — through one `TOKEN_RESOLVERS` registry, so adding
   a token later is one entry plus its copy in `HEADER_TOKENS`. An unknown
   token resolves to **empty**, never printed raw, and an empty line is
   dropped: "removable", "hidden" and "empty" are therefore the same thing to
   every renderer, and none of them leaves a gap.
3. **Two storage slots, same shape.** `pricing_settings.header_fields` is the
   workspace default; `quotes.header_fields` is one quote's own copy, null
   meaning "follow the workspace" (Todd's "whoever's sending the quote should
   probably put their email down"). `effectiveHeaderFields(workspace, quote)`
   picks: quote → workspace → built-in default, each through a **strict**
   parse (`tryParseHeaderFields`), so an unreadable override falls back to the
   workspace rather than jumping to the standard block. `parseHeaderFields` is
   the forgiving wrapper (absent/unknown/malformed ⇒ default) and repairs
   partial rows instead of discarding the header; an explicitly empty list is
   respected, because deleting every row is a real choice.
4. **The seed is the data, not a string literal.** Migration
   `0024_header_fields_seed.sql` builds the first list with `json_build_object`
   **from the `company_*` columns each workspace actually holds**, in Estimate
   8703's order, and deliberately seeds **no row for `company_email`** — that
   column is the From address for `sendQuoteEmail.ts` / `inviteEmailService.ts`
   and is not part of the document, which is how the dead mailbox leaves the
   header without anyone deleting it. It is still editable in Settings,
   relabelled "Sending email address". The same migration backfills
   `quotes.estimator_email` from `projects.created_by` where it is null and
   contains `@`, so older quotes resolve the email token instead of dropping
   the line. (On this workspace `created_by` is a name, so the line stays
   absent — correct, not a failure.)
5. **No renderer knows a field name.** `letterhead-block.tsx`, `DocHeader`,
   the `SummaryDoc` header and `buildQuotePdf` all walk
   `resolveHeaderFields(...)` and paint what comes back. The large line with
   the bolt icon is **the first line by position** — keying it off an id would
   mean a renamed or reordered row silently lost its treatment.
6. **The legacy columns are the seed and the fallback, not the source.**
   Saving Settings still writes `company_name`/`address_line1`/`address_line2`
   /`phone`/`website` from the rows that map to them (`HEADER_FIELD_COLUMN`,
   text rows only), because the PDF filename, the PDF metadata title and both
   email services read them. A row that was **added or deleted maps to
   nothing and leaves its column alone** — blanking a column because a line
   left the letterhead would break readers that have nothing to do with it.
7. **One editor, two homes.** `header-fields-editor.tsx` is controlled (holds
   no state, writes nothing) so Settings can save it with the rest of its form
   and the quote with the rest of edit mode; `quote-header-dialog.tsx` only
   adds the "Using workspace default / Customized for this quote" state and
   the way back. Touching a line is what creates the override; `null` is
   written on save while it is untouched, so a quote keeps tracking Settings.
   `editedHeaderFields` + `headerCustomized` are in `saveEdit`'s dependency
   list — without them Save would write the list as it was when the callback
   was created.
8. **A browser caught a bug no unit test would have.** "Add line" and the row
   token picker put a Base UI `GroupLabel` ("Value from the quote") outside
   any `Group`, which **throws and unmounts the whole editor** the moment the
   menu opens — invisible to a render-only test. Both are wrapped in
   `DropdownMenuGroup` now, and the three menu tests in
   `header-fields-editor.test.tsx` open the menus; reverting the wrapper makes
   them fail. Also note `DropdownMenuTrigger` takes Base UI's `render={<Button/>}`
   — the `asChild` used elsewhere in this file is a no-op that happens to work
   by nesting buttons.
9. **Validation**: `db:generate` + `db:migrate` + `db:status` ✓ (both columns,
   seed and backfill confirmed in Postgres), `bun run build` ✓, `bunx tsc
   --noEmit` **60 errors — exactly the pre-existing baseline, none in a
   changed file**, `bunx biome check` clean on every new/touched file (the
   quote route back to its 14 pre-existing findings), `bun run test`
   **513/513** (was 510 with the old letterhead suites deleted; 48 new tests
   across `documentHeader.test.ts` (29), the rewritten
   `letterhead-block.test.tsx` (7) and `header-fields-editor.test.tsx` (12)).
   **Browser-verified end to end** (playwright-core, `chromiumSandbox: false`,
   Chrome's own binary, `ais-auth-cookie` + the superjson-shaped `auth.me`
   stub) against a throwaway second project: deleting the phone row in
   Settings removed it from the document, the summary and **both downloaded
   PDFs** (bytes inspected) with no gap; a "Cell · 847-452-4563" row added and
   dragged to second place appeared second in all four; a per-quote override
   of the email line changed that quote only while the probe quote kept the
   workspace header; and `estimating@` appeared nowhere on the Settings page.
   The probe project, the override, the workspace header and
   `estimator_email` were all put back.

### A configurable logo in a configurable slot — `branding_assets` + header slots

"Their real estimates carry a logo in the middle of the header. Add it as a
configurable asset in a configurable slot, not as a hardcoded image — the next
ask will be a footer logo, a signature image or a certification badge, and none
of those should need a schema change."

1. **The image and its position are separate things.** `branding_assets` says
   what an image IS (`role`, plain `text` — never a `pgEnum`, so a new role is
   a VALUE), where its bytes are, and its intrinsic pixel size. It says nothing
   about where it goes; position lives in the header layout. A footer logo is
   therefore a new role plus a slot binding: no migration, no column, no card.
2. **Slots hold a LIST of blocks, not one block.** `left | center | right`,
   each an ordered `HeaderBlock[]` of `{kind:"fields"}` / `{kind:"asset"}` /
   `{kind:"meta"}`. A list because Estimate 8703 puts the ILM mark in the
   centre with "This is not an invoice" italic directly beneath it — their
   letterhead is `center = [asset("header_logo"), fields(["caption"])]`, pure
   configuration, and the caption is an ordinary header field so it is
   editable and removable like every other line.
3. **`fields: null` is the catch-all**, and it is what keeps prompt 1's line
   editor working untouched: every line not claimed by an explicit block lands
   there, so adding a line in Settings needs no slot binding. An explicit
   block renders its ids in the order IT lists them, so a caption block owns
   its own reading order.
4. **Default binding = today, byte for byte**: `left=[fields]`, `center=[]`,
   `right=[meta]`. A version-1 header (no `layout` key at all) reads as
   exactly that, so every existing workspace is unchanged until somebody binds
   an asset. An empty slot renders no element, which is why nothing leaves a
   gap. Layout is stored in the SAME JSON as the fields (`{version:2, fields,
   layout}`), parsed by the same forgiving reader (unknown block kinds
   dropped, duplicate `meta` ignored, blocks per slot capped), and a quote's
   override carries **both** — otherwise editing one line on one quote would
   silently un-centre the logo.
5. **One switch per medium.** `@/components/quote/document-header` walks
   `resolveHeaderLayout` and chooses a component by block kind; the jsPDF
   builder has the same switch over the same resolved blocks. `meta` is
   supplied by the caller because its contents legitimately differ (QUOTE with
   editable inputs vs PROPOSAL SUMMARY with the model badge) — the layout only
   decides WHERE. **Only the first lines-block's first line** gets the
   company-name treatment (`lead`), or a centred caption would print as a bolt
   icon and an 18px heading.
6. **The PDF box is sized off the real artwork.** The mark is 268 × 200 px at
   ~177 ppi ≈ 38 × 29 mm and nearly square, so the box is 40 × 30 mm and
   `fitWithin` fits inside it (40 × 29.85 for that mark). A wide letterbox
   constraint would have shrunk it to a strip. `y` advances past the **tallest
   of the three slots**, so a centred logo can't collide with the divider.
7. **Three failure modes are designed for, not discovered.** jsPDF cannot
   rasterise SVG → an SVG renders on screen, is skipped in the PDF with a
   console warning, and the Settings hint says so up front. A fetch that fails
   → `available:false` and the PDF generates without the asset, because a
   missing logo must never be a failed download. `pdf.addImage` throwing → the
   block is skipped, not the document.
8. **Bytes: stored by role, fetched by role.** Upload goes through
   `storeUploadedFile` (the same helper as `fileService`) to
   `branding/<role>-<timestamp>-<filename>`; the read server function takes a
   ROLE and looks the key up, so unlike `@/server/uploadKeys`' case there is
   no caller-supplied key to validate and no way to address an arbitrary
   object. PNG/JPEG/SVG only, >2 MB refused with the file's real size in the
   message, checked in the browser *and* on the server. Dimensions are read
   from the bytes (`@/server/imageSize`: PNG IHDR, JPEG SOF-walk, SVG
   width/height then viewBox) — measured by content, not by the declared MIME
   type, and zeros are a valid "unknown" rather than an error. **Note**:
   `listStoredUploads()` scans `uploads/` only, so `branding/` objects are
   outside the storage audit's listing today; branding keys are added to its
   `referenced` set anyway, so widening that prefix can never offer a live
   logo up as an orphan.
9. **Two save models in one card, deliberately.** The image saves on choose
   (and deletes on remove) — a half-uploaded logo behind a Save button is a
   state nobody can reason about. The slot is layout, lives in this page's
   form and saves with it — writing it immediately would mean re-reading the
   header from the server and quietly discarding the line editor's unsaved
   edits. `useQueries({combine})` gives the page one stable assets object, so
   taking it as a `useCallback` dependency doesn't rebuild the PDF builder on
   every keystroke.
10. **Validation**: `db:generate` + `db:migrate` + `db:status` ✓
    (`branding_assets` present), `bun run build` ✓, `bunx tsc --noEmit` **60
    errors — the pre-existing baseline**, `bunx biome check` clean on every
    new/touched file, `bun run test` **559/559** (+46: slot binding and
    forgiving layout parse in `documentHeader.test.ts`, `brandingAssets.test.ts`,
    `imageSize.test.ts`, `document-header.test.tsx`).
    **Browser-verified end to end**, 19 checks, all passing first run: a real
    268 × 200 PNG uploaded through the card stored with its size read from the
    bytes; bound to the centre it appeared centred in the quote, the Proposal
    Summary and **both PDFs** (`/Subtype /Image`, `/Width 268`, `/Height 200`
    in the bytes) at 1.34 : 1; moved to the right slot the logo sat above the
    meta column with **measured** non-overlapping rectangles; a 5.6 MB PNG was
    refused with nothing written to the table; an SVG replaced it (one row per
    role), rendered on screen, was absent from the PDF with the warning logged
    and no page error; removing it restored today's header with no gap. The
    branding table, the workspace header and the S3 `branding/` prefix were
    all left empty/as-found.

### Copying a project — inverted clone + the guard test that keeps it honest

"The customer wants to copy a whole project to start the next one. The real
reason is that building the line-by-line columns and their formulas is slow, so
they want to inherit that structure."

1. **The old code was an allow-list, and allow-lists rot.** `duplicateQuote`
   named the fields to copy one at a time, so every column added after it was
   written silently stopped being copied: `customColumns` (the sheet's columns
   AND their formulas — the entire point of the feature), `summaryOptions`, the
   whole job-cost intake block (`internalLaborRate`, `materialSupplyMode`, the
   incentives, every `*Budget`/`*Notes`, `additionalItems`),
   `intakeSnapshot`/`intakeSnapshotVersion`, `marginTargetPct`, `postalCode`,
   `buildingUnit`, `country`. Nothing failed — the data just wasn't there.
2. **So it is inverted**: spread the source row, override an explicit
   exclusion list, one comment per exclusion saying WHY
   (`@/services/db/cloneProjectRules`). Copying everything is the correct
   default; the interesting information is what must not come across —
   identity, timestamps, `referenceCode`/`quoteNumber` (regenerated), `name`
   (suffixed), `status` → draft, `sentAt` → null. Line items keep everything
   including `customFields` (the values behind the custom columns) and
   `unitPriceOverride` (a price a rewritten sheet formula produced — without it
   a copy would silently re-price itself).
3. **The guard test needed two declared lists, not one.** A spread-based clone
   can never *drop* a column, so "assert every column is cloned or excluded"
   passes trivially — I checked, by adding a throwaway column to `quotes`: it
   stayed green. With `CLONE_COPIED_*` **and** `CLONE_EXCLUDED_*` both
   declared, `cloneProject.test.ts` reads `getTableColumns()` and fails with
   "New column(s) on quotes: … add each to CLONE_COPIED_* or to
   CLONE_EXCLUDED_* with a one-line reason" until a person classifies it —
   verified by adding and removing that probe column. It also asserts the
   reverse direction (every column promised as copied really is copied, and no
   excluded column inherits the source's value), so a future return to an
   allow-list fails too. 21 tests.
4. **Not cloned at all, stated in the module header**: approvals, audit log,
   files, chat history, pending changes, snapshots. A copy is a fresh draft,
   not a history.
5. **One entry point**: `cloneProject({ sourceProjectId, mode })`,
   `mode: "copy"` today and an explicit error for anything else, so a future
   `"template"` cannot become a second divergent implementation. Reachable
   from the project row (where they asked) and from the quote's ⋯ menu, now
   reading "Copy project" in both. `duplicateQuoteService.ts` is deleted.
6. **Naming is checked against the table, not counted.** `@/lib/copyNaming`
   strips any `-COPY`/`-COPY-N`/`(Copy)`/`(Copy N)` suffix first — repeatedly,
   so the old code's `X-COPY-COPY` comes back to `X` — then takes the lowest
   free suffix against what is actually stored, case-insensitively, for the
   name, the reference code and the quote number. A deleted copy frees its
   name again; two copies of the same project cannot collide. 15 tests,
   including 20 successive copies of a copy.
7. **Renaming had to work for any of this to be useful.** A copy arrives named
   after its original, and `project.name` was editable only by reopening the
   whole intake form. `name` is now in `editedProject`, an input in the quote's
   sticky header in edit mode, and in the `updateProject` payload — trimmed,
   and an empty box keeps the old name rather than leaving a nameless project.
8. **In-flight guard**: the row's Copy button uses the copied project's id as
   its flag, so the clicked button disables (and shows a spinner) while other
   rows stay usable, and a double click cannot produce two copies. The toast
   names what came across — `IL-…-COPY — 4 line items and 13 custom columns` —
   because the structure is the reason for copying, so confirming it is the
   useful thing to say.
9. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 errors — one
   fewer than the 60-error baseline (the deleted service took one with it),
   none in a changed file**, `bunx biome check` clean on every new file and
   unchanged on the touched ones, `bun run test` **595/595** (+36).
   **Browser-verified end to end against the workspace's real project** (13
   custom columns, 4 of them formulas, 4 line items), 17 checks passing: Copy
   from the row opened the copy with byte-identical `custom_columns`, every
   line item and its `custom_fields`, matching totals, the intake snapshot, all
   the previously-dropped intake fields, `status: draft`, `sent_at: null` and a
   unique `-COPY` code; the copy's New Project form reopened on the same sheet
   with all 13 headings and the formulas behind `Labor $/fixture`,
   `Material Sell` and `Subtotal`; renaming on the quote page survived a
   reload while the original's name did not change; copying the copy produced
   `-COPY-2` with no `-COPY-COPY` and all codes unique. Both copies were
   deleted afterwards and the source project, its quote and its line items
   compared **byte-identical** to a snapshot taken before the run.

### Writing a formula without knowing the names — one registry, one editor

Todd, on the call: adding a column that does maths against another column is
"clunky… if you look at the formula, it's like grabbing row names. We don't
really know how to do it. We figured it out." Copying a project works around
that; this removes the cause.

1. **What was actually clunky.** The names were listed — as a
   comma-separated run of identifiers under a bare text box, with nothing
   saying which column each one belonged to, and no feedback until the sheet
   was saved and a cell came back blank. So: every referenceable column is now
   a CHIP showing its label *and* the name to insert, clicking inserts at the
   caret, `+ − × ÷ ( )` are buttons, and the result (or the precise parse
   error) is shown while typing.
2. **The engine is untouched, deliberately.** `evaluateFormula`, the
   tokenizer, the parser, the identifier scheme and the stored `type`/`format`
   pair are byte-identical, and `formula.test.ts` passes unmodified. The new
   `explainFormula`/`formulaSyntaxError`/`formulaIdentifiers` are additive: the
   SAME parser, no longer discarding the error. `evaluateFormula` must keep
   returning bare `null`, because `evaluateSheetRow` resolves formulas in
   repeated passes and reads `null` as "not yet" — a thrown error there would
   break column-order independence.
3. **One registry.** `@/lib/sheetColumns` already owned roles, identifiers and
   resolution; it now also owns the UI-facing vocabulary —
   `SheetColumnKind` (`text | number | currency | formula`) with
   `columnKind`/`applyColumnKind`, `formulaReferences`, `parseSheetColumns`,
   `additionalColumns`, `formatCellValue`, `formulaExample`,
   `previewRowScope`. `new-quote.tsx` had its own `ColumnType`/`ColumnFormat`
   unions and label maps; `quote.$projectId.tsx` had a whole second model
   (`IntakeCustomColumn`, its own parser, its own formatter). Both are gone.
   **"Currency" is a KIND, not a stored type**: on disk it stays
   `type:"number" + format:"currency"`, so nothing about the saved shape
   moved — it is one decision in the UI where there were two dropdowns.
4. **One editor**, `@/components/sheet/column-editor`, used by the column gear
   popover, by **Add Column** (a new column is now drafted in the same editor
   instead of appearing blank and needing a second trip), and — `readOnly` —
   by the quote page's additional-columns footnote, so the formula behind a
   column can be checked from the quote. The quote page deliberately does not
   *edit* columns: the sheet layout belongs to the intake form, and editing it
   from the quote would desync `quotes.customColumns` from `intakeSnapshot`.
5. **The preview uses the first row that HAS values**, not row 1
   (`previewRowScope`). A preview of `0` against an empty opening row tells
   you nothing about whether the formula is right, which is the entire point of
   showing it. With no such row the editor still validates the shape and says
   so rather than inventing a number.
6. **A column never offers itself as a chip** — self-reference can only be
   circular — and text columns are never offered, because they hold no number
   and referencing one is a visible error rather than a silent zero.
7. **The bug the browser caught, and the unit test that now pins it.** The
   name check knew only each column's label-derived identifier, so
   `labor_minutes / 60 * labor_rate` — the app's OWN seeded Labor $/fixture
   formula, written with role names — was reported as "there is no column
   called labor_minutes" on every existing project. A column answers to both
   names (label slug and role name); the check now knows both, and
   `column-editor.test.tsx` renders every seeded formula on a sheet with a
   renamed column and asserts no error. No unit test I had written would have
   found it: it took opening a real project.
8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 errors — the
   current baseline**, `bunx biome check` clean on every new file (`new-quote`
   back to its one pre-existing a11y finding), `bun run test` **646/646**
   (+51: registry kinds/chips/preview in `sheetColumns.test.ts`,
   `formulaDiagnostics.test.ts`, `column-editor.test.tsx`), and
   `formula.test.ts` **unmodified**.
   **Browser-verified end to end**, 13 checks: on a fresh project a formula
   was built **entirely by clicking** — `(` `material_cost` `+` `markup` `)`
   `*` `qty` — the preview said 650 on row 1, the sheet cell then computed
   $650.00, the saved column stored `type: "formula"`, that exact expression
   and `identifier: "waste_allowance"` like any other column, and the quote's
   detail sheet showed the column and its value; typing a name that doesn't
   exist named it instead of saving silently; the quote page showed the formula
   read-only with no chips; and the pre-existing project still evaluated all
   four of its seeded formulas and still displayed them in the editor. The
   throwaway project and draft were deleted afterwards.

### Where a suggested price came from — evidence on every suggestion

Todd asked twice on the same call where the suggested material price comes
from: "I'm not quite sure where it's coming from… eventually I'm hoping a note
comes up and says, hey, I pulled this from the ASA project." A suggested price
with no traceable origin is a price nobody trusts enough to send.

1. **The shape carries the justification, not just the value.**
   `SuggestedValue<T> = { value, source, confidence?, evidence: EvidenceItem[] }`
   in `@/lib/fixtureLibrary`, with `FixtureSuggestion = SuggestedValue<FixtureValues>
   & { timesUsed }`. `timesUsed` stays OUTSIDE the evidence because it is a
   ranking signal ("more-used before less-used"), not an explanation. The
   fixture fields moved under `value`, which touched five call sites
   (`rankFixtureSuggestions`, `mergeSuggestions`, `librarySuggestions`, the
   suggest cell, the accept handler) — worth it, because "every suggested
   value carries its origin" has to be true in the type or it will drift.
2. **`EvidenceItem` carries ids, not just prose** (`projectId`, `quoteId`,
   `occurredAt`), which is what turns "we've quoted this before" into
   something checkable: the renderer makes the project name a link to that
   quote. Naming a project without letting the estimator open it would be half
   the ask.
3. **Sources are a registry** (`SUGGESTION_SOURCES`): display label, icon,
   `tone` (`own` vs `generic`) and a `fallbackNote` for when there is no
   evidence. The renderer asks the registry how to introduce whatever it was
   handed, so a supplier price list or a model's answer is one entry plus a
   producer with no component change. `suggestionSource()` falls back to the
   generic entry for an id this build doesn't know, so data from a newer
   version can't crash the sheet.
4. **Evidence is gathered in the SAME query and the SAME pass as the
   medians.** This list is read once per page and then matched client-side on
   every keystroke, so the producer gained two LEFT joins (line item → quote →
   project) and nothing else: no per-suggestion lookup exists and none should
   be added. LEFT, deliberately — a line whose project was deleted still
   teaches its price, it just can't name a job, and `buildHistoryEvidence`
   omits what it cannot resolve rather than failing the lookup.
5. **Three facts, in the order they answer "can I trust this?"** — reading
   exactly as the customer asked for it: `from <project>, <short date> · used
   in N projects · $X–$Y across N projects`. The project is openable; the
   count is of distinct PROJECTS (one job is an anecdote, so lines are not
   counted); the spread appears **only when the extremes differ**, because a
   median of $48 means something different across $44–$52 than across
   $20–$300, and "$48–$48" would read like a bug. The spread counts projects
   when the prices come from several jobs and falls back to counting lines
   when they all came from one — "across 1 project" says nothing. The range
   carries an EMPTY label (the renderer omits a lead-in for a fact that reads
   as itself). The median is still the number inserted — only the explanation
   is new.
6. **A link inside a button is neither valid nor clickable**, so the
   suggestion row was restructured: the value and its numbers are the accept
   button, and `<SuggestionEvidence>` is its sibling, with
   `stopPropagation` on the link so following it doesn't also accept the
   suggestion. It opens in a new tab — the half-built sheet behind it must
   survive.
7. **The distinction is a marker, not wording**: icon + tone from the registry
   (`data-suggestion-source`, `data-suggestion-evidence`), so "our own past
   pricing" vs "generic default" is readable at a glance. A library suggestion
   carries **no** evidence items on purpose and says "Typical figures — not
   your pricing"; inventing evidence for a default would be exactly the false
   confidence this change removes.
8. **Typing responsiveness, measured before and after** with the same script
   (21 keystrokes into the retrofit column, two passes, second timed,
   keydown → two frames later):
   | | mean | median | p95 |
   |---|---|---|---|
   | before | 46.97 / 46.27 ms | 32.2 / 31.7 ms | 142.1 / 141.8 ms |
   | after | 47.84 / 47.44 ms | 31.9 / 32.3 ms | 143.2 / 144.0 ms |
   | after, with 36 lines of seeded history | 46.83 ms | 32.0 ms | 144.0 ms |
   Median unchanged; mean +1 ms (~2%), inside run-to-run noise. The evidence
   line renders for every row in the list, including library rows, so those
   numbers already include the added render work.
9. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 errors — the
   current baseline**, `bunx biome check` clean on every new/touched file,
   `bun run test` **667/667** (+21: evidence assembly in
   `fixtureSuggestionEvidence.test.ts`, the renderer's two source paths in
   `suggestion-evidence.test.tsx`, and `fixtureLibrary.test.ts` moved to the
   nested shape).
   **Browser-verified in both states**, 13 checks: this workspace genuinely
   has **zero** fixture history, so the library path was exercised as it
   actually is (suggestions shown, "Typical figures — not your pricing", no
   errors); then a seeded `ASA Rogers Park Warehouse` with three lines at
   $44/$48/$52 produced a history suggestion offered first, reading "Last
   ASA Rogers Park Warehouse, <date> · used in 1 project · $44–$52
   across 3 lines" with $48 as the inserted value, whose project name is a
   real link — followed, it lands on that project's quote. The seeded project,
   its quote, its lines and the autosaved draft the measurement runs created
   were all removed; the workspace is back to 1 project, 0 fixture lines, 0
   drafts.

### Lumen's capabilities as a registry — and Todd's incentive arithmetic

Two things from one call. His example: "there is a $0.80 per watt reduced
incentive — can you run that starting wattage as this, ending wattage as this,
and show that on there?" Lumen couldn't. And we told him it couldn't remove a
line from chat, when it had done that since `remove_line` shipped — the
capability list in our heads had drifted from the code.

1. **The drift was real, and it was in the database.** The op types lived in a
   `Set` on one line, a hand-written block of JSON schemas in the system
   prompt, a branch in the validator, another in the applier and a third
   description in the review banner. Worse: this workspace's SAVED
   `lumen_proposer` override predates the proposal-summary ops entirely, so the
   model was being told about three capabilities while the code supported
   seven. Whatever we fixed in code, the override would have kept pinning it.
2. **One declaration per capability** (`src/services/ai/capabilities/`, one
   module each): `{ id, target, stages, schema (zod), fieldWhitelist, repair,
   summarize, apply, promptDoc }`. The validator dispatches on `id` and holds
   every repaired op to the schema; the applier dispatches on the staged op's
   type; `describePendingOp` delegates to `summarize`; and the prompt's
   capability list is **generated from `promptDoc`**. Five lists became one.
   `stripLegacyCapabilitySections` removes any hand-written op list from the
   loaded base prompt first — tone and house rules in an override are kept,
   the stale schemas are not.
3. **All eleven capabilities moved in, not just the three named.** The four
   proposal-summary ops share that validation pass; a generated list that
   omitted them would have silently removed working features. The migration is
   behaviour-preserving: `lumenProposer.test.ts` (40 tests) passes
   **untouched**, which is the contract that made the refactor safe.
4. **`bulk_update_lines` expands rather than staging itself.** It is a REQUEST
   that produces one ordinary per-line op per matched row, so the estimator
   previews every row, the audit log gets an entry per line, and undo works per
   line. Each field has exactly ONE owning capability (`materialCostPer`
   belongs to `update_line_field`, the wattages and minutes to
   `set_line_field`), and bulk delegates to the owner's `repair` so a bulk edit
   is validated by identical rules to a single one. Matching requires EVERY
   word of the request to appear in the row: a literal substring would miss
   "all 2x4 troffers" against "2x4 3-Lamp Fluorescent Troffer", and a bulk edit
   that silently matched nothing is the worst outcome available.
5. **`set_incentive_rate` says what it is.** The rate lives in
   `pricing_settings`, so its `summarize` states "workspace-wide, so this
   affects every quote, not just this one" — the estimator is approving more
   than the job in front of them. It also refuses a rate above $25/W: $0.80 is
   typical, $9,500 is a misread total, and applying that would erase the price
   of the job.
6. **The safety model is untouched**: every op is staged for approval, nothing
   writes to a quote directly, and the whitelists are the boundary —
   `set_project_field` can reach five of `projects`' 39 columns and nothing
   else.
7. **Four defects found by asking the real model, not by unit tests**, each
   fixed and pinned:
   - it staged four **no-op** edits (setting wattages to the values they
     already had), producing audit rows reading "96 → 96". `set_line_field`
     now drops a change to an unchanged value and says so.
   - the arithmetic never surfaced, because a proposal shows only its
     `summary`. The prompt now requires the numbers in the summary as well as
     in an answer.
   - it used one line's 96W for a different line that was actually 64W: the
     fixture schedule in the prompt had no per-line wattages. It does now —
     "it cannot reason about savings it cannot see" applies per line, not just
     per job.
   - it asked "shall I make the change?" instead of proposing. Proposing IS
     the confirmation — staging exists precisely so the estimator approves —
     so the prompt says never to ask when the request is clear.
8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **59 errors — the
   baseline**, `bunx biome check` clean on every new file, `bun run test`
   **699/699** (+32: `capabilities.test.ts` covers the registry's completeness,
   the generated prompt matching it, and a rejection case per new capability —
   malformed value, out-of-whitelist field, no match, implausible rate,
   labor-only material change, no-op).
   **Live-verified against the real model and database**, 13 checks: asked what
   it can do, it names capabilities the registry actually has, removing a line
   included; asked Todd's question on a seeded 212-fixture job at 100W→45W, it
   staged `wattsBefore 100→96` and `wattsAfter 45→40` with the summary
   "Recalculated incentive: (96W − 40W) × 212 qty × $0.80/watt = $9,497.60
   (was $10,416.00)" — which matches the hand calculation exactly; nothing on
   the quote changed until approval; "set watts after to 35 on all the
   troffers" staged one change per row, each naming its row; approving wrote
   the values and one audit row per op. The probe project was deleted and the
   incentive rate confirmed back at $0.80.

### Asking what we charged before — a read-only `lookup` kind

Shashi's first stated use case: "give me like this light, two by four, T8
non-dimming — what was the last price?" Lumen could reason about the open quote
and nothing else, while every historical line the company had ever quoted sat
in the database, already aggregated for the sheet's autocomplete.

1. **A lookup is not a capability, structurally.** Separate type, separate
   registry, separate accessor — and the point is what a `Lookup` does NOT
   have: no `apply`, no `stages`, no `fieldWhitelist`, no `repair`. There is
   nothing to hang a write on, so a future lookup cannot be turned into an
   edit by someone adding a field; they would have to write a whole capability,
   which goes through the approval flow like everything else. `validateRawOp`
   resolves ids from `CAPABILITIES` alone, so a lookup id sent where an op
   belongs produces zero ops and the message "that's something I look up, not
   something I change". Tests assert all of it, including that the two
   registries are disjoint.
2. **The lookup registry is SERVER-ONLY, and that was forced by the bundler.**
   `pendingOps` imports the write registry for `summarize` (the review banner
   runs in the browser), so anything reachable from it is client code. A
   lookup reads the database, and `@/lib/db` is marked server-only — the build
   failed with `[import-protection] Import denied in client environment` the
   moment the lookup landed in the shared index, **even though the db import is
   dynamic**: a lazy chunk is still a client chunk. So lookups live in
   `capabilities/lookups.ts`, imported only by the proposer. The asymmetry is
   the design made physical: the client can describe a change and cannot reach
   a read.
   The one thing that crosses the line is the ID LIST (`LOOKUP_IDS` in the
   import-free `lookupTypes.ts`), because the client-reachable validator needs
   to recognise a lookup id. `lookups.ts` throws at load if its registry and
   that list disagree, and a test checks it too — the list cannot drift.
3. **`price_history` is read-only by construction.**
   `src/services/db/priceHistoryService.ts` performs exactly one kind of
   operation, and a test READS THE FILE and fails on `.insert(`, `.update(`,
   `.delete(`, `db.execute` or a raw `sql\`` template. For a path an AI can
   reach, the only safe amount of write access is none, and that is now
   enforced mechanically rather than by reviewer attention.
4. **"The last price" means the most recent DATED line** — not the average, not
   the highest. Median/min/max come alongside it, and the citations reuse
   prompt 5's `EvidenceItem` shape, so a chat answer and an autocomplete row
   describe the same history in the same words. The open quote is excluded from
   its own history: quoting it back as precedent would be circular.
5. **Matching requires every word of the query**, across description AND
   retrofit. Shashi's phrasing splits across both fields ("2x4 … T8
   non-dimming" — the fixture is a T8 troffer, the retrofit is the non-dimming
   kit), so a literal substring would have found nothing, and a price lookup
   that silently finds nothing is worse than one that says so.
6. **The model asks for the read; the server runs it.** A reply of
   `{"type":"lookup","lookup":"price_history","args":{…}}` is executed and the
   result handed straight back, bounded at TWO lookups per message — a third
   almost always means casting about, and every round is a model call the
   estimator waits on. Out of rounds, it is told to answer with what it has.
   The client is untouched: it still sees only `answer` or `proposal`.
7. **The rules are in `promptDoc`**, generated into the prompt under its own
   heading: every figure comes from a returned row; never estimate from
   general knowledge; cite project names and dates, because a figure the
   estimator cannot trace is one they will not use; `found:false` means say so
   plainly and stop.
8. **Validation**: `bun run build` ✓ (after the client/server split above),
   `bunx tsc --noEmit` **59 errors — the baseline**, `bunx biome check` clean
   on the new files, `bun run test` **721/721** (+22: the matching rule, the
   "last price" definition, median/min/max, evidence wording shared with the
   sheet, args-schema rejection, the no-write file check, and the
   cannot-become-an-op guarantee).
   **Live-verified against the real model**, 10 checks passing first run: with
   two seeded past jobs, "What did we last charge for a 2x4 T8 non-dimming
   retrofit?" answered "**$52.50 on Elston Depot Retrofit, 30 Aug 2026;
   $48.00 on ASA Rogers Park Warehouse, 12 Mar 2026. Most recent charge was
   $52.50 per unit.**" — real rows, named projects, dates, most-recent
   identified — and created NO pending change. Asked about a 400W metal halide
   floodlight the workspace has never quoted, it answered "**No history found
   … I can't estimate a price**" instead of inventing one. All three seeded
   projects were deleted afterwards.

### Two width bugs that crushed the "Edit header lines" dialog

Reported with a screenshot: the row controls squeezed into ~70px, the reorder
arrows stacked, the label and value boxes at zero width, the hint text one word
per line. Two independent bugs, each of which alone reproduces it.

1. **`max-w-3xl` never applied — the dialog was 384px on every desktop.**
   `DialogContent`'s base class (base-owned, read-only) already carries
   **`sm:max-w-sm`**. An unprefixed `max-w-*` does **not** override a
   `sm:`-prefixed one: tailwind-merge keeps both because they are different
   variants, and at any viewport ≥640px the `sm:` rule wins on source order. So
   the only way to widen a dialog in this app is **`sm:max-w-*`** — the pattern
   `analysis-result-dialog.tsx` already uses. The header dialog is now
   `sm:max-w-4xl` (measured: 896px, was 384px), plus
   `max-h-[85vh] overflow-y-auto` so a header at the 12-line cap scrolls inside
   the dialog instead of scrolling the page behind it. Three other dialogs had
   the identical bug and were asking for 512px while rendering at 384:
   `project-documents-card.tsx`, `_protected/index.tsx`'s project preview modal
   and `new-quote.tsx`'s Add-a-column dialog — all now `sm:max-w-lg` (measured
   512px). **`max-w-sm` dialogs are correct as-is** and were left alone.
   **Still latent, deliberately out of scope**: the `max-w-md` dialogs in
   `audits.tsx` (2) and `team.tsx` (3) have the same bug and also render at
   384px; they were not in the report and were not touched.

2. **`lg:` measured the screen, not the box.** `header-fields-editor.tsx` split
   into list + 260px preview with `lg:grid-cols-[minmax(0,1fr)_260px]`. `lg:` is
   a **viewport** breakpoint, so on a 1440px screen it fired even while the
   component sat in a 384px dialog — 260px subtracted from 384px is the crushed
   column in the screenshot. This editor is deliberately shared between two
   hosts of very different widths (the wide Settings card and the quote
   dialog), so **it must respond to its own container, never the window**.
   Tailwind v4 has container queries built in, no plugin: the root carries
   `@container/header-editor` and the split is
   `grid-cols-1 @2xl/header-editor:grid-cols-[minmax(0,1fr)_260px]`. The row's
   `flex-col sm:flex-row` / `sm:w-40` became `@md/header-editor:` variants of
   the same container — a row laid out by screen width is the same bug one
   level down. **Rule for anything rendered inside a dialog AND a page: use a
   container variant, not `sm:`/`lg:`.**

**In the row**: the reorder arrows moved from a `flex-col` (which doubled every
row's height) into a compact side-by-side `flex items-center gap-0.5 shrink-0`;
the label/value boxes are `w-full min-w-0` and only take their 160px width at
`@md`, stacking below it; the "From quote" badge is `whitespace-nowrap` inside
the already-`shrink-0` trailing group so the badge, hide and delete stay on the
row's one line and cannot be pushed outside the box.

**Layout only — no behaviour changed.** The field model, tokens, slot layout,
parse/serialize and the preview's use of the real `LetterheadBlock` are
untouched, and `documentHeader.test.ts`, `document-header.test.tsx` and
`header-fields-editor.test.tsx` all pass **unmodified** (68 tests).

**Validation**: `bun run build` ✓, `bunx biome check` clean on all changed
files, `bun run test` **721/721** (unchanged — nothing edited).
**Browser-measured** (playwright-core, `chromiumSandbox: false`, Chrome's own
binary, `ais-auth-cookie` + the superjson-shaped `auth.me` stub), 35 checks all
passing: at 1440px the dialog is 896px, the grid is `580px 260px`, each row is
50px tall with a 160px name box, a 262px value box, the arrows side by side at
the same y, and the badge/hide/delete on one line inside the row. **Swept
360 → 2560px** across 17 widths: zero rows or child controls escaping their box,
zero row-on-row overlap, and the preview correctly side-by-side at ≥768px and
stacked below at ≤700px. At the 12-line cap the dialog is 765px tall with
`overflow-y: auto` and `scrollHeight > clientHeight` while the page behind it
did not grow. Settings → Company Identity is unchanged (864px container, two
columns, same 50px rows and 160px name boxes). Reorder, rename, edit, hide,
delete, add a token line and Reset to default were all exercised and the live
preview tracked each one. The three other dialogs were opened and measured at
512px. Nothing was saved — `quotes.header_fields` is still null and no draft was
created.

### Team, roles and permissions — `_protected/team.tsx`

Reported as "Team/supervisor admin CRUD doesn't show all the admins who can
log into the system… as admin I should see all the team members, CRUD them,
and define roles. QA this end to end."

1. **The reported bug, and why it wasn't a CRUD bug.** The page ran
   `select * from app_users` and rendered that. On this workspace that table
   held **zero rows** (verified directly), so it said "No team members yet"
   while real people were signing in and using the app. They were never in
   that table: `@/server/appAccess` runs in **open mode** while `app_users` is
   empty and lets *every* workspace member in. Fixing the CRUD would not have
   put a single person on the page. The roster is now the **platform's
   workspace directory merged with the roles assigned here**, so the list is
   "everyone who can sign in" by construction.
2. **`@/lib/teamRoster` owns the merge and the sign-in rule**, pure and
   unit-tested (20 tests), because that rule has to stay in step with
   `appAccess` or the page states something untrue with total confidence. Join
   key is **email**, lower-cased on both sides. Each row carries `source`
   (`both` / `platform` / `app`), `canSignIn`, and — importantly — a
   `signInNote` saying *why* when they can't. A name typed here beats the
   directory's; the directory only fills a blank.
   **An unreachable directory reports access as "unknown", never "denied"** —
   an outage must not read as "this person was removed", and the page shows a
   "Showing a partial list" banner rather than a silently short list, which is
   the exact failure mode being fixed.
3. **The directory endpoint is not documented in `/base`, and that is handled
   rather than guessed.** Probing found `/api/v1/workspaces/users` → 401
   (route exists, needs a real user token) while `/api/v1/users` → 404 (no
   such route). `@/server/workspaceMembers` therefore tries candidates in
   order, remembers the winner for the process lifetime, and `readMember`
   accepts flat, JSON:API (`attributes`) and membership-wrapper (`{user:…}`)
   shapes. A 200 it cannot read counts as "not understood" so the next
   candidate gets a turn — presenting an empty roster as truth is the one
   outcome that is never acceptable here. **A row with no email is dropped,
   not invented**: email is the only join key, so a fabricated one would put
   the wrong role on the wrong person. 15 tests pin the tolerant cases *and*
   the refusals.
4. **Roles are data now, not a union type** (`team_roles`, migration
   `0025_goofy_black_panther.sql` + seed `0026_team_roles_seed.sql`). A role is
   `{slug, name, description, permissions[], isSystem}`. **`slug` is generated
   once at creation and never rewritten** — it is the key every member row
   points at, so renaming a role can never orphan its members (verified: renamed
   a role and its holders were untouched). `permissions` is free-form JSON so
   adding a permission needs no migration, and an id from a newer build is
   dropped on read instead of breaking the row. `appUsers.role` widened from
   `$type<"admin"|"estimator"|"viewer">()` to plain text for the same reason.
   `isSystem` blocks **deletion only** — the three seeded roles can still be
   renamed and re-permissioned.
5. **Every permission in `@/lib/teamPermissions` has a real server-side gate,
   and a test proves it.** A permission that only greys out a button is worse
   than none: it reads as security while the server function stays open to
   anyone who can call it. `teamAccess.test.ts` reads the source tree and fails
   when a catalogue entry is never passed to `requirePermission`/`hasPermission`
   — **verified by temporarily adding a `fake.ungated` permission and watching
   the suite go red**. The seven are wired to: the roster read and all team/role
   mutations (`team.view`/`team.manage`), `approveApproval` +
   `requestChangesApproval` (`quotes.approve`), `deleteProject`
   (`projects.delete`), `savePricingSettings` + branding upload/clear
   (`settings.manage`), and the two pre-existing admin gates below.
6. **The two existing admin checks were permission-based, which is what makes
   custom roles actually work.** `isCurrentUserAdmin` (who sees other people's
   drafts) and `isWorkspacePromptAdmin` (who edits the AI prompts) both matched
   `appUsers.role = "admin"`, so a workspace whose administrators hold a custom
   role called "Supervisor" would have **silently** lost both abilities. They
   now resolve `drafts.view_all` and `prompts.manage`. Verified against real
   rows: a custom "Ops Lead" role gets both, a viewer gets neither, a
   deactivated holder gets neither.
   **`promptAccess` deliberately still does NOT use `getViewerAccess`'s open
   mode** — prompts carry pricing rules and the company's estimating logic, so
   on a workspace with no team configured the answer must be "nobody", not
   "everybody". That asymmetry is intentional and documented in the file.
7. **Nothing trusts the client.** `deleteTeamMember` used to take
   `currentUserEmail` **from the browser** and use it for its "you can't remove
   yourself" check — defeated by sending a different address. Identity now
   always comes from `@/server/teamAccess`, which reads the session cookie. A
   test asserts the string `currentUserEmail` never reappears in the service.
8. **Lock-out bug found during QA, reproduced, then fixed.** With "everyone is
   admin until roles are set", creating the **first** role row ends open mode —
   so adding one Estimator as the first member left the workspace with **zero
   administrators and no way back through the UI**. Reproduced against the real
   database before fixing. `assertNotLastAdministrator` didn't cover it (it
   guards changing/removing an *existing* member). `planOpenModeTransition`
   (pure, 6 tests) now decides: the new member can manage the team → fine;
   otherwise keep the caller as an admin; and if the caller can't be identified,
   or is adding themselves without the ability, **refuse with a specific
   message** rather than lock everyone out. Exercised through the real UI.
9. **Guards count administrators by permission, not by the name "admin"**
   (`countAdministrators`, `findAdministrativeRole`). With custom roles those
   are different sets. Verified: a solo admin cannot be demoted or removed;
   the same change is allowed once a *custom-role* administrator exists; a
   deactivated administrator does not count. Removing `team.manage` from a role
   people hold gets the same guard as deleting it, and deleting a role in use
   requires choosing where its members go, so nobody is ever left pointing at a
   slug that doesn't exist (which would silently strip their permissions).
10. **Nine pre-existing defects fixed alongside**: management was completely
    unauthorized (any viewer could add/re-role/delete anyone, server-side too);
    the bypassable self-delete guard (7); summary counts and a `StatCard` were
    written but **never rendered**; a "Change password" dialog was rendered with
    **no way to open it** (removed — `/profile` already does this properly);
    role dropdowns printed raw slugs because Base UI's `SelectValue` needs a
    children render function (the gotcha recorded earlier in this file, never
    applied here); the member list was **queried twice** per load; `MemberActions`
    took a `currentUserEmail` it never used; the empty state said click
    *"Invite member"* while the button read *"Add member"*; and all three
    dialogs rendered at **384px** because `DialogContent`'s base class is
    `sm:max-w-sm` and an unprefixed `max-w-*` does not override it — now
    `sm:max-w-lg`/`2xl`, **measured at 672px** in the browser. Add-member also
    used to create the platform account and then fire the app-side insert
    **without awaiting it, swallowing the error** (`.catch(() => {})`), making a
    half-created member a routine silent outcome; it is one awaited call now,
    and accounts are created in the workspace rather than here.
11. **Read-only is a real state.** `team.manage` is required to change anything;
    everyone else gets the full list with controls disabled and a reason on
    hover, plus a "View only" banner. When a role lacks `team.view` the page
    shows an explicit **"You don't have access to the team list"** panel —
    deliberately not an empty list, since "you can't see this" looking like
    "there is nobody here" is what made the original bug so hard to diagnose.
12. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓
    (`team_roles` present, three roles seeded with the expected permission
    arrays, confirmed by direct query), `bun run build` ✓, `bunx tsc --noEmit`
    **45 errors — below the previous 59-error baseline, none in any new or
    changed file**, `bunx biome check` clean on every new and touched file,
    `bun run test` **829 pass / 829** (was 781; **+48 tests** across
    `teamPermissions.test.ts`, `teamRoster.test.ts`, `workspaceMembers.test.ts`,
    `teamAccess.test.ts` and `_protected/__tests__/team.test.tsx`). Note the
    suite is fully green — the 5 long-standing router-mock failures quoted in
    older entries above are gone.
    **Browser-verified** (playwright-core, `chromiumSandbox: false`, the
    ms-playwright chromium binary, `ais-auth-cookie` + the superjson-shaped
    `auth.me` stub, 1500×1000): the page renders with the open-access and
    partial-list banners, all four summary cards (the old page rendered none),
    both tabs, and an empty roster that explains itself; the Roles tab lists the
    three seeded roles with Built-in badges, an Administrator badge on Admin and
    **all three delete buttons disabled**; created a custom "Supervisor" role
    entirely through the UI and confirmed in Postgres it stored
    `["team.view","team.manage","quotes.approve"]` — `team.view` correctly
    forced on and locked by the implication rule; renamed it, had a duplicate
    name rejected, and deleted it with the built-ins intact. **The lock-out
    guard was exercised through the real UI**: adding a first Estimator was
    refused with the specific reason, and the same add as Admin succeeded;
    reloading then correctly fail-closed ("You don't have access to the team
    list") because this sandbox cannot identify the caller in restricted mode.
    Also re-checked `/settings`, `/`, `/approvals`, `/profile` and `/drafts`
    after adding permission gates to them — all render with zero errors.
    All test rows and roles were removed afterwards (`app_users` back to 0,
    `team_roles` back to the 3 seeds). Bumped `APP_VERSION` to `v1.20.0`.
13. **Sandbox caveat, stated plainly.** The platform `/users/me` API is
    unreachable here, so the server can never identify the caller and **every
    restricted-mode request correctly fails closed** — the *allow* path for a
    signed-in admin in restricted mode could not be driven in the browser. It
    is covered three other ways: the permission matrix was verified against real
    database rows for every role/status combination, the populated roster and
    the read-only state are covered by `_protected/__tests__/team.test.tsx`, and
    the merge itself is unit-tested. The live end-to-end admin path still wants
    a check on a deployed environment where the platform API responds — that is
    also where the workspace-directory endpoint's real response shape gets
    confirmed (see item 3).
14. **The nav entry is intentionally NOT hidden** for people who can't manage
    the team. The page explains the situation clearly, and hiding it would cost
    an extra round-trip to say less. Only `prompt-configs` uses the
    `internalOnly` nav flag.

15. **Sign-in is the team list now — the workspace directory is gone. This
    supersedes items 1–3 above**, which describe the merged roster; read this
    entry as the current design. Reported as: disable login for workspace
    members, drop the "Showing a partial list / Couldn't reach the workspace
    directory" banner, and handle login through this CRUD.
    - **`@/server/workspaceMembers` is deleted**, along with its test and the
      `directory` block on `TeamOverview`. Its whole reason for existing was to
      show people who could authenticate but had no role here — a concept that
      no longer exists — and it could only ever answer "I couldn't read the
      directory", which is what produced the banner. **The banner is not
      hidden, it is impossible**: there is no second source that could be
      incomplete, so `SIGN_IN_NOTES` is down to `deactivated` and the roster's
      `source`/`platformRole`/`directoryReachable` fields are gone with it.
      A test asserts the page renders no "partial list" wording and never
      mentions a workspace directory.
    - **`buildRoster` reads `app_users` only.** `RosterMember.id` is therefore
      non-null and `status` non-null, which removed a whole class of dead
      UI: the "Give role" row action, the prefilled "give this workspace
      member a role" mode of the add dialog, the "Awaiting a role" summary card
      and filter pill, and the `status === null` branch of `StatusBadge`.
      `canSignIn` is now simply `status !== "inactive"`, mirroring
      `@/server/appAccess` — the two must stay in step or the page states
      something untrue with total confidence.
    - **`appAccess` keeps ONE exception, deliberately: an empty `app_users`
      table stays open.** Removing it would brick the app rather than secure
      it — with nobody on the list and no way to add anybody, there is no first
      administrator and no route back in through the UI. It is a bootstrap, not
      an inherited permission, and the page says so in plain words while it
      applies ("Nobody has been added yet… from then on, only this list can
      sign in"). `planOpenModeTransition` already guarantees an administrator
      survives the first add, so the window closes safely.
    - **Everything else about access is unchanged**: roles, permissions, the
      server-side gates, the last-administrator guards and
      `drafts.view_all`/`prompts.manage` all behave exactly as items 4–10
      describe.
16. **"Add member" can create the person's AiSquared account and set their
    first password** (asked twice as "how to set password for team members" —
    the answer was "you can't, from anywhere in the app", which is why this was
    built). Off by default behind a switch, because most people already have an
    account and their existing password must keep working.
    - **Orchestrated server-side, in `inviteTeamMemberWithAccount`.** The
      original version of this dialog did the same job from the browser and did
      it badly: it created the platform user, then fired the app-side insert
      **without awaiting it** and swallowed the error with `.catch(() => {})`,
      so "real credentials, no access" was a silent, routine outcome. Order is
      now fixed and deliberate: (1) `prepareAppAccess` runs every check that
      can refuse — permission, duplicate email, unknown role, the open-mode
      lock-out guard, and the password rules; (2) create the account, the one
      irreversible step; (3) `commitAppAccess` inserts the row. Refusing before
      step 2 is the point — creating an account and *then* rejecting the role
      would leave a real person with credentials nobody would think to clean
      up. If step 3 somehow fails, the error names the situation and the
      recovery ("add them again with the switch off") instead of vanishing.
    - **`@/server/teamMembers` holds those two halves, shared with the plain
      add path**, so the two flows cannot drift — which is how the original
      duplication went wrong.
    - **The password is never stored, logged or echoed.** It exists as dialog
      state and a fetch body, nothing else: not in `app_users` (which has no
      password column and never will — accounts belong to the platform), not in
      a log line, not in the success toast, and not in any error message we
      build. `@/lib/passwordRules` owns the length floor and the strength
      meter, which **profile.tsx used to keep as a private copy** — two screens
      that set a password must not disagree, so the meter moved to `lib` and
      both import it. The tRPC router's `min(6)` was raised to the same shared
      constant, so the server and the two forms now agree.
    - **Workspace role ≠ app role**, and the dialog says so. `@/lib/platformRoles`
      defaults new accounts to **Member**, never Admin: making somebody an
      admin *of this app* must not hand them the whole AiSquared workspace as a
      side effect. The list is in `lib` rather than `@/server/platformUsers`
      because the dialog needs it in the browser and that module reads the auth
      cookie.
    - **The platform endpoint is genuinely uncertain, and the code says so
      rather than guessing.** Probed live from the sandbox:
      `GET /api/v1/users/me` → **401** (route present, token rejected), while
      `POST /api/v1/users` (the endpoint the pre-existing, never-wired
      `team.createMember` targets), `PUT /api/v1/users/me` (the endpoint
      Profile's **Change password** targets) and the `enterprise/` equivalents
      all → **404**. `POST /api/v1/signup` → **400 "name is missing"**, which
      proves POST routing works in general and takes
      `name/email/password/password_confirmation` with a 60-second rate limit.
      So either writes aren't exposed to app tokens, or the API answers 404 for
      methods it won't serve one — indistinguishable without a valid admin
      token, which the sandbox cannot obtain. `createPlatformUser` therefore
      maps 404 to a specific, actionable sentence ("this workspace's API
      doesn't let apps create accounts… nothing was changed… ask a workspace
      administrator") and **deliberately does not fall back to
      `POST /api/v1/signup`**: that is public self-service sign-up, and if it
      registers the person outside this workspace we would have created real
      credentials that still can't open this app — the precise failure the
      step order above exists to prevent. It also maps 401/403 and 429, and
      treats "already been taken"/409 as **success** (carry on and grant
      access) rather than an error.
    - **Consequence worth carrying forward: Profile's Change password is very
      likely broken on this platform** for the same reason (`PUT
      /api/v1/users/me` → 404). Pre-existing, not introduced here, and not
      fixed here — but anyone told "change it from your Profile page" should
      verify that first.
    - **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **43 errors — two
      fewer than the 45 baseline (a now-unnecessary `@ts-expect-error` in
      `profile.tsx` went away once the router's zod schema was shared), none in
      a changed file**, `bunx biome check` clean on every changed file,
      `bun run test` **836/836** (+27: `passwordRules.test.ts` covers the
      length floor and ceiling, whitespace, the email-as-password refusal and a
      monotonic strength meter; `platformUsers.test.ts` covers message parsing
      across JSON:API, Rails-field and plain-string bodies, the
      already-exists wordings and the ones that must NOT be mistaken for it,
      the 404 case, and that every platform role has wording so the dropdown
      can't show a raw value). **Not browser-verified, and the live account
      creation is unproven**: Chromium can't launch in this session and the
      endpoint 404s without an admin token, so the happy path has never
      actually created an account. What *is* proven is that it cannot fail
      silently or half-way.

17. **Validation (entry 15)**: `bun run build` ✓, `bunx tsc --noEmit` **45
      errors — exactly the pre-existing baseline, none in a changed file**,
      `bunx biome check` clean on every changed file, `bun run test`
      **809/809** (was 829 — the 15-test `workspaceMembers.test.ts` went with
      the module it covered, and `teamRoster.test.ts` was rewritten from 17
      directory-merge tests to 17 covering the single-list roster, the sign-in
      rule and explicitly that the roster does **not** depend on the
      directory). Also confirmed no build output anywhere still contains the
      banner string. **Not browser-verified**: Chromium cannot launch in this
      session (sandboxing unavailable as root) and `playwright-core` is not
      installed, so the page was checked through its component test, the type
      system (the removed fields are compile errors, not silent nulls) and a
      grep of the built server/client bundles rather than clicked through.

### Team is roles only — accounts and passwords belong to the workspace

Reported as: "don't let workspace member add from the app, only team member
can be added with roles, complete CRUD, and password forget and other
scenarios too."

1. **Account creation is gone, and that is the point.** `inviteTeamMemberWithAccount`,
   `@/server/platformUsers`, `@/lib/platformRoles`, the tRPC `team.createMember`
   procedure and the add dialog's "Create their workspace account" switch are
   all deleted. It let an admin type a real credential into this app and then
   read it out to somebody over the phone, and it made this a second, worse
   place to administer AiSquared identities. The boundary now: **an account is
   who you are in AiSquared; a row in `app_users` is what you may do in this
   app.** Everything on the Team page is the second kind. Probed at the time:
   `POST /api/v1/users` answers **404** to an app token, so that button could
   not have worked on this deployment anyway.
   Three tests in `team.test.tsx` assert there is no password input, no
   workspace-role dropdown and no "create account" copy — because the removed
   thing is exactly what somebody reinstates when they don't know why it went.

2. **"Invited" now means something.** A new member is inserted as `invited`,
   which does **not** hold them back — they can sign in the moment the row
   exists. `checkAppAccess` flips it to `active` and stamps `lastActiveAt` on
   their first visit (throttled to one write per 5 minutes, wrapped so
   bookkeeping can never refuse entry). That is the only place that knows
   somebody actually turned up, so it is the only place that can answer "did
   the person I added last week ever sign in?" The label says
   **"Never signed in"**, not "Invited", which read as "waiting to accept"
   and was wrong. Removing one is worded "Revoke invite".

3. **Complete CRUD.** Add / edit / activate / deactivate / remove for members,
   unchanged create/update/delete for roles, plus **email is now editable** —
   previously a typo could only be fixed by deleting and re-adding, which threw
   away `invitedBy`/`createdAt` and was blocked outright by the last-admin
   guard when that person was the only administrator. It is normalised and
   collision-checked like a new one, and the dialog warns that it moves who can
   sign in. Every mutation still goes through `requireTeamManage`.

4. **Forgotten passwords, two doors** (`@/services/db/passwordResetService`).
   `/forgot-password` is public — exempted in `__root.tsx` alongside
   `/sign-in`, because somebody who cannot sign in is precisely who needs it.
   It **always answers the same sentence** whether or not the address exists
   (`NEUTRAL_RESET_MESSAGE`, supplied by the server so the two can't drift):
   a form that says "sent" for real addresses and "no such user" for the rest
   is a way to discover who works at a company. The Team page's row action is
   allowed the detail — it names a member by id, so the admin already knows the
   address and "they have no AiSquared account yet" is the single most useful
   thing we can say.
   **The endpoint was found by probing, not assumed**: `POST /api/v1/forgot_password`
   answers 200 (and is itself careful not to confirm the address); the four
   other shapes tried all 404. The verified route is first in `CANDIDATES` and
   the rest are kept behind it — one deployment answering one way is not proof
   that every deployment does, and a wrong guess would be a feature that
   silently does nothing. Rate-limited per address (3) and overall (30) per 15
   minutes via `@/lib/rateLimit`; the limiters live in `@/server/resetLimiters`
   because constructing one inside the handler gives every request a fresh
   empty limiter that allows everything, which is worse than none.

5. **Being turned away says which of three things happened.** `AppAccessResult`
   gained `reasonCode` (`not-on-team` / `deactivated` / `unverified` /
   `not-authenticated`) so the sign-in screen can give tailored advice —
   matched on the code, never the wording, so improving a sentence can't break
   the advice attached to it. The panel also shows which account they are
   signed in as.

6. **`sendInviteEmail` was dead code and had rotted.** Written, never called,
   and typed `role: "admin" | "estimator" | "viewer"` — untrue since roles
   became rows anybody can rename, so a custom role would have emailed an empty
   description. Rewritten as `@/server/inviteEmail` (a plain function: a server
   function calling another over HTTP to reach code in the same process is a
   round trip for nothing), taking the role's name and description as text. It
   returns a result and never throws — the member is already added by then, and
   losing that because an email provider hiccuped would be absurd, so the toast
   reports the two outcomes separately. The sign-in link comes from
   `getRequestUrl({ xForwardedHost: true, xForwardedProto: true })`; without the
   forwarded options it would point at the internal container address and every
   invite would be a dead end.

7. **Two real bugs the browser caught that no unit test would have.**
   - **The denial panel never rendered on the one path that produces it.**
     `sign-in.tsx` read the raw query string and compared `denied === "1"`, but
     TanStack Router's default serializer JSON-encodes a value that would
     otherwise parse as JSON — so it arrived as `denied=%221%22`, quotes
     included, while the free-text `reason` beside it did not. Fixed by giving
     the route a `validateSearch` (all fields optional and `.catch(undefined)`,
     so a mangled parameter costs the explanation and never the form) and
     sending a real boolean.
   - **A denial was sticky in the wrong direction.** `__root.tsx` wrapped the
     access check in `if (!__authCache.appDenied)` and set that flag on refusal
     — so the first attempt redirected and every navigation after it **skipped
     the check entirely and let the person in**. Reproduced with a bogus
     cookie: attempt 1 → `/sign-in`, attempt 2 → `/`. The cache was also module
     scope, which on the SSR server is shared by every visitor, so one person's
     cached pass would wave the next person through. Now: the cache is only
     consulted in the browser (`canUseAuthCache`), and **only a success is ever
     remembered** — a refusal, and a check that errored, cache nothing.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **43 errors — exactly
   the pre-existing baseline, none in any new or changed file**, `bunx biome
   check` clean on every new and changed file, `bun run test` **854/854** (was
   836; **+18**: `rateLimit.test.ts` (9), `platformPassword.test.ts` (16, the
   candidate search, a 404 walk-past, the remembered route, a real error
   stopping the search, unsupported/no-API-base/rate-limit/network cases, and
   address normalisation), plus 7 in `team.test.tsx`; the old
   `platformUsers.test.ts` went with the module it covered).
   **Browser-verified** (playwright-core from the MCP package, `chromiumSandbox:
   false`, Chrome's own binary — the MCP browser itself cannot launch as root):
   all three denial screens render through the **real** router guard with a
   bogus cookie; the same bogus cookie is refused on attempt 2 as well as
   attempt 1 (the sticky-denial fix); `/forgot-password` is reachable while
   signed out, refuses a malformed address with the app's own styling
   (`noValidate` — with native validation on, Chrome blocked submit and showed
   its own bubble, so the form's message was unreachable), and a real request
   reached the live platform and came back 200; the rate limiter engaged
   exactly on the 4th attempt for one address with "try again in about 15
   minutes"; both "Back to sign in" links navigate. No page errors anywhere.
   **Not browser-verified**: the Team page itself. It needs restricted-mode
   identity and the platform `/users/me` is unreachable from the sandbox, so
   every restricted-mode request correctly fails closed — covered instead by
   the 23 tests in `team.test.tsx` and by the server-side unit tests. The
   workspace's single real `app_users` row and its 3 roles were read only and
   verified unchanged afterwards.

### Members and roles are two pages, and neither mentions workspace accounts

Follow-up to the entry above: *"team members and roles is separate crud, we
don't need workspace account for that."* Confirmed with the user: the team
list **still gates sign-in** — it just stops talking about accounts — and
members and roles become two sidebar pages.

1. **`/roles` is a page now, not a tab** (`_protected/roles.tsx`, sidebar entry
   between Team and Settings). They are two jobs on two rhythms: adding people
   happens constantly and affects one person; changing what a role may do
   happens rarely, applies to everybody holding it, and is the more dangerous
   of the two — removing one permission can change what a dozen people can do,
   and removing the wrong one can leave nobody able to manage the team.
   Behind a tab that was easy to wander into; it is now a destination.
   The page leads with the number a careless change drives to zero
   (**Administrators**) and warns outright when it is 1. `RoleManager` itself
   is unchanged and simply moved.

2. **Both pages still share one query.** `useTeamOverview` / `TEAM_QUERY_KEY`
   are deliberately NOT split alongside the routes: a role's people-count comes
   from the member rows and a member's permissions come from the roles, so two
   queries would mean renaming a role on one page and the other showing the old
   name until something else refreshed it. Team links across to `/roles`; it has
   no second role editor, which is asserted — two editors for one thing is how
   the two pages would start disagreeing about what a role is.

3. **The account wording is gone from member CRUD.** Removing the
   account-creation *feature* (previous entry) had left the dialog still
   explaining at length where accounts come from and whose job they were —
   the same mistake in a different form: making somebody adding a colleague
   think about a second system. Out went the "No AiSquared account yet?" alert,
   the "must be the email they sign in to AiSquared with" hint, and the
   AiSquared references in the edit/remove dialogs, the add toast, the invite
   email, the reset copy and the sign-in denial text. A test asserts the add
   dialog's DOM contains neither "AiSquared" nor "workspace account" — wording
   drifts back otherwise.
   **What did not change is the plumbing**: the email on the record is still
   what `@/server/appAccess` matches at sign-in, so this list genuinely is what
   controls access. That is stated once — "Only people on this list can use the
   app" — and then left alone. Password reset stays on the row (it was asked
   for, and it is a support action rather than part of CRUD) but its failure
   wording no longer names another product: "There's no sign-in set up for X
   yet."

4. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **43 — the baseline,
   none in a changed file**, `bunx biome check` clean on all 9 changed files,
   `bun run test` **866/866** (+12: a new `roles.test.tsx` (10) covering the
   heading, the people-count ignoring deactivated members, the one-administrator
   warning appearing and then disappearing, read-only, no-access, no-database,
   error and loading states; plus the Team page's link-to-roles, no-roles-tab
   and no-account-wording assertions). Browser-checked that `/team` and
   `/roles` both resolve and redirect cleanly for a signed-out visitor with no
   page errors; the pages' own rendering is covered by the 35 component tests,
   since restricted-mode identity is unavailable in the sandbox.
   **Testing note**: `team.test.tsx` mocks `@tanstack/react-router` wholesale,
   so adding a `<Link>` to a page breaks all of its tests with "No 'Link'
   export is defined on the mock" until the mock gains one.

### Self-service access requests — ask on the sign-in page, an admin approves

Reported as: *"we don't have SMTP credentials for sending emails. Anyone on
the login page can request for access using email and password, once approved
by admin, and assign role, requested person who is approved can login."*

1. **The password half cannot be built, and this was established by probing,
   not assumed.** Against this platform: `POST /api/v1/users` and its
   `enterprise/` twin → **404**; `POST /api/v1/invitations`,
   `/workspace_users`, `/members`, `/users/invite`, `POST /workspaces/users` →
   **404**; `GET /api/v1/workspaces/users` → 401 (reading members exists);
   `POST /api/v1/signup` → 400 **"company_name is missing"**, i.e. that route
   creates a whole new *company*, so using it would hand somebody credentials
   in a different workspace that still couldn't open this app. There is no
   route by which this app can mint a credential or add a person to the
   workspace. The only thing it could do with a password typed into a request
   form is store one it can never use — a liability with no upside — so the
   form collects a name, an email and a **reason**, which is what an admin
   actually decides on. Approval grants access to *this app*, which is the
   part we own. Three tests read the source and fail if a password field,
   column or payload ever reappears.

2. **`access_requests` is deliberately a separate table, not an `app_users`
   row with a status.** `app_users` *is* the access list — being in it is what
   lets somebody sign in. A request is the exact opposite: a person who must
   not get in yet. Sharing the table would mean one forgotten `where` clause
   silently admits everybody who asked, and the roster, the administrator
   count and the last-admin guard would all have to learn to exclude them.
   Separate tables make the unsafe state unrepresentable rather than merely
   avoided. Migration `0026_glossy_darwin.sql`.

3. **Nothing in the loop needs a mail server**, which is the point. The
   requester finds out where they stand by **coming back to the sign-in
   page**: `checkAppAccess` now looks up their own request (safe — it has
   already established who they are from their session; a public
   "status of x@y.com?" lookup would be a way to discover who has applied to a
   company) and `sign-in.tsx` renders four distinct states — no request yet,
   pending, declined *with the admin's reason*, and approved-then-removed.
   That last one matters: repeating a generic "contact your administrator" to
   somebody who asked three days ago is exactly what makes them ask again.
   The admin finds out from the Team page.

4. **Public endpoints stay incurious.** `submitAccessRequest` returns the same
   sentence (`REQUEST_RECEIVED_MESSAGE`) whether the request was new, updated,
   already pending, or ignored because that person is **already on the team** —
   otherwise it becomes a way to test emails against a staff list. Rate
   limited at 5 per address per 15 minutes (looser than the reset limiter's 3,
   because re-asking updates the existing request rather than creating a
   second, so correcting your reason is not abuse). Re-asking after a
   rejection **reopens** the request and clears the stale reviewer note: a
   permanent refusal with no way to re-ask just moves the conversation to a
   corridor.

5. **Approval reuses the one insert path.** `approveAccessRequest` goes
   through `prepareAppAccess`/`commitAppAccess` in `@/server/teamMembers` —
   the same code as adding somebody by hand — so the duplicate check, the
   unknown-role check and the open-mode lock-out guard cannot be forgotten
   here. It validates before writing anything, so a refusal leaves the request
   exactly as it was rather than half-decided. The role picker sits **in the
   approve row** and the button names the role it will grant, because "let
   them in" and "decide what they can do" are one decision; split into a
   follow-up dialog it becomes "approve now, fix the role later", which means
   whatever the default was. `dismissAccessRequest` refuses a *pending* row —
   making an undecided request disappear looks like a decision while actually
   leaving the person waiting forever.

6. **The email-only controls are hidden, not left to fail.** `TeamOverview`
   gained `emailEnabled` (presence of a Resend key — deliberately not a live
   check, since this runs on every Team page load). Without it, the "email
   them" switch and the "Resend invite" action are **absent** rather than
   present-and-doomed: a button whose only outcome is "no email service is
   configured" is worse than a missing one, because it makes the admin believe
   the person was told something. The invite email code stays and still works
   the moment a key is set.

7. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓
   (`access_requests` present), `bun run build` ✓, `bunx tsc --noEmit` **43 —
   the baseline, none in a changed file**, `bunx biome check` clean on all 13
   changed files, `bun run test` **886/886** (+20: `accessRequestCopy.test.ts`
   (10) guarding the no-password/no-mailer/one-neutral-message properties by
   reading the source — note it strips comments first, or the guards match the
   prose that documents them — and `access-requests-card.test.tsx` (8) for
   renders-nothing-when-empty, read-only for a viewer, and the role being part
   of the approve decision; plus 2 in `team.test.tsx` for the email gating).
   **Browser-verified the public half end to end**: the link is on the
   sign-in page, the form has **zero** password inputs, empty-name is refused
   locally, a real submission was recorded in Postgres with its reason, asking
   again **updated** the same row rather than creating a second, an address
   already on the team got the identical reply and created **nothing**, and
   the 6th attempt hit the rate limit. All four sign-in states were rendered
   and read back. **The approve path was driven directly against the real
   database** (`prepareAppAccess`/`commitAppAccess` take the caller's access
   as an argument, so they run without the permission gate): an unknown role
   was refused before any write, approval created the member as
   `estimator`/`invited` and made `canSignIn` true, and a second approval was
   refused as a duplicate. **Not browser-verified**: the Team page's requests
   card itself, for the usual restricted-mode identity reason — covered by the
   8 component tests. All test rows were removed afterwards; the workspace's
   two real `app_users` rows (one of them added by the user through the
   preview *during* this session) were left untouched.

### Sign-in moved into the app — passwords, sessions and permission-aware UI

Reported as three things in one message: "we don't have SMTP credentials for
Candela Systems, so we need to develop the authentication layer accordingly —
while requesting they will give their password also; admin can change password
of any user as a god; as a user I can change my password after login. Also if I
don't have access to any button, menu, etc. that feature should be disabled or
hidden from me — today I got logged out due to this issue."

1. **Why the whole auth layer had to move, not just get a new button.** Sign-in
   was the AiSquared platform's: email+password → `POST /api/v1/login`, token in
   `ais-auth-cookie`. That meant this app could not create a credential or change
   anybody's password, which was established by probing, not assumed —
   `POST /api/v1/users` (and the `enterprise/` twin), `/invitations`,
   `/workspace_users`, `/members`, `/users/invite` all **404**, and
   `POST /api/v1/signup` → 400 "company_name is missing", i.e. it creates a whole
   new company. With no mail service either, there was literally no mechanism by
   which a person could be given a way in. So the app owns sign-in now:
   `app_users.password_hash` + a `user_sessions` row per browser.

2. **`@/server/password` is the only module that hashes**, and a test asserts it
   (`appAuth.test.ts` fails if `scrypt`/`createHash` appears in the session,
   service or platform-login modules). scrypt from `node:crypto` — no new
   dependency, and a password layer that depends on a native module is one that
   can fail to install. **Cost parameters live inside the hash**
   (`scrypt$N$r$p$keylen$salt$hash`), so they can be raised later without
   invalidating existing passwords; `needsRehash` flags an old one and sign-in
   upgrades it silently at the one moment the plaintext is available. `maxmem`
   has to be raised above Node's 32 MB default or N=2^15 fails outright with
   "Invalid scrypt params". Passwords are `NFKC`-normalised, so the same typed
   password matches whether the OS composed its accents or not (tested with
   `café` vs `cafe` + combining acute).

3. **`verifyPasswordConstantTime` exists because of the sign-in form.** Without
   it "that email isn't on the team" returns in microseconds while "wrong
   password" takes ~100ms, and the difference is measurable from outside — i.e.
   the form becomes a way to test which addresses work at a company. A decoy
   hash (random, generated once per process) is verified when there is nothing
   to verify against. Measured in the test as a ratio, generously: the bug it
   guards against is a 1000× difference, not 20%.

4. **Sessions are rows, not a signed cookie, and that is the load-bearing
   choice.** A self-contained token cannot be taken away — and "an admin changed
   your password" that leaves the old browser signed in has not changed
   anything, which is the entire ability that was asked for. So revoking is a
   `DELETE`, there is no signing secret to provision or rotate, and
   `user_sessions.token_hash` is a SHA-256 of the cookie value so a dump of the
   table is not a set of usable cookies. Plain SHA-256 rather than scrypt on
   purpose: the input is 256 bits of our own randomness, so there is no
   dictionary to slow down, and this is read on every request. The cookie is
   `httpOnly` (verified in a browser: `document.cookie` is empty) and takes
   `SameSite=None` when embedded, or a framed sign-in appears to succeed and
   then isn't signed in.
   **`user_sessions.user_id` is a FK with no cascade**, so `deleteTeamMember`
   deletes sessions first — otherwise removing anybody who had ever signed in
   would fail outright. Same class of bug as the analysis-job rows that once
   made deleting a project impossible.

5. **The platform login is kept as a fallback, deliberately.** Every member who
   existed before this shipped has `password_hash = null`; dropping the platform
   path in the same release would have locked the workspace out of itself with
   nobody able to set the first password — including the administrator who would
   have to do it. It is also how the embedded entry works
   (`/iframe-auth?authToken=…` hands the app a token, no password involved). The
   rule is one line and is asserted: **if this app holds a password for that
   email, that is the only thing checked**; only when it doesn't are the
   credentials offered to the platform. So an admin setting a password genuinely
   governs sign-in, and once everybody has one the fallback is never reached.

6. **Requesting access now carries a password** (`access_requests.password_hash`,
   hashed on the way in), and approval copies the hash onto the new member row
   via the existing `prepareAppAccess`/`commitAppAccess` path. **This is what
   closes the loop with no mail server**: nothing has to be sent, because the
   password is the one they chose. Re-asking replaces it (somebody who waited a
   week has forgotten the first one); an address already on the team records
   nothing at all, so "requesting access" can't overwrite a real member's
   password. Somebody pending is told they're waiting rather than "wrong
   password" — with no email, the sign-in screen is the only place they ever
   find out. **This reverses the earlier "no password field here" decision and
   the guards that enforced it**; `accessRequestCopy.test.ts` now asserts the
   opposite properties (a hash is written, a plaintext never is, and
   `listAccessRequests` names its columns so the hash can't be shipped).

7. **Admins set passwords; the email reset is gone.** `setMemberPassword`
   (`team.manage`) + a dialog on every Team row. "Send password reset" asked the
   platform to email a link: with no mail service an admin pressed it, was told
   it worked, and the person's inbox stayed empty. A control whose only
   realistic outcome is silent failure is worse than no control. Setting the
   password ends that member's sessions, refuses a deactivated member (a
   password that can't let them in reads as granting access), and never returns
   or logs what was typed. `/forgot-password` says the same thing instead of
   offering a form that can't complete. The Team page gained a **Password**
   column and a **"Need a password"** count — the workspace's onboarding queue,
   previously invisible.

8. **Changing your own password** (`changeMyPassword`) keeps this browser and
   signs out the others. It asks for the current password **only when there is
   one to check**: somebody who came in on their workspace session has no
   current password here, and demanding one would leave them permanently unable
   to set a first.

9. **The logout bug, root-caused.** `src/router.tsx` did
   `window.location.assign("/sign-in")` on **any** `UNAUTHORIZED` from **any**
   query or mutation. Two things made it fire constantly: `request.ts` maps
   *every* platform HTTP 401 to `UNAUTHORIZED` whatever the call was about, and
   a `protectedProcedure` answers `UNAUTHORIZED` whenever there is no platform
   token — the normal state for somebody signed in with an app password. It
   didn't even clear a cookie, so the session was usually still fine and signing
   in again appeared to "fix" it, which is why it read as random. Worst case:
   Profile's change-password went to `PUT /api/v1/users/me`, so **mistyping your
   own password signed you out** before the form could say why. Now the session
   is checked (`getViewer`) before anybody is moved, so a redirect means "you
   really are signed out"; `getViewer` itself can never throw or redirect, which
   a test asserts. The sidebar's `useGetUser()` — a platform call mounted on
   every page, and the single biggest trigger — is gone, along with the other
   three `useGetUser()` call sites.

10. **One source of truth for permissions**, `@/hooks/useViewer` +
    `NavItem.permission`. Approvals, Team, Roles and Settings are no longer
    offered to people without the matching permission; Approve / Request changes,
    project deletion and the workspace reset disappear rather than failing.
    Presentation only — every permission is still enforced by
    `requirePermission` server-side, and `teamAccess.test.ts` still proves none
    ships without a gate. Four call sites that masked permission errors as
    "Please try again" now show the real reason, because trying again never
    helps and a boundary dressed as a glitch is what makes people retry.
    **`resetWorkspace` had no permission check at all** — a TRUNCATE of eleven
    tables behind a typed confirmation word — and now requires
    `settings.manage`; a test also asserts it never truncates `app_users`,
    `team_roles` or `user_sessions`, which would destroy every password and lock
    the workspace out of itself.

11. **`@/lib/authGateCache`** is a new four-line module holding the route
    guard's "this tab has been let in" flag. It moved out of `__root.tsx`
    because the sidebar clears it on sign-out, and a component importing a
    **route** module drags `createRootRouteWithContext` into every test that
    mounts that component. `__root.tsx` also lost its separate "is there a
    token?" step: `checkAppAccess` resolves the identity itself, and two gates
    meant two places that had to agree about what counts as signed in — only one
    of which knew about app sessions.

12. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓
    (`0027_spicy_tiger_shark.sql`; `user_sessions` and both `password_hash`
    columns confirmed), `bun run build` ✓, `bunx tsc --noEmit` **41 errors —
    below the previous baseline, none in any new or changed file**, `bunx biome
    check` clean on every new file, `bun run test` **934 pass / 934** (was 899;
    **+35**: `password.test.ts` (15, running real scrypt — a mocked KDF would
    let every assertion pass while the hashing was wrong) and `appAuth.test.ts`
    (19, source-reading guards), plus rewrites of `sign-in-form.test.tsx`,
    `teamRoster.test.ts`, `team.test.tsx`, `approvals.test.tsx` and
    `accessRequestCopy.test.ts`). **Both source-reading guards were verified
    non-vacuous** by temporarily adding a `console.log` of the password and a
    bare `select()` on `appUsers`, confirming each turns the suite red.
    **Full browser run** (`playwright-core` from the npx cache with
    `chromiumSandbox: false` and Chrome's own binary — the MCP browser cannot
    launch as root), 33 checks, every one passing: wrong password refused
    **inline and without navigating**; correct password signs in; the session
    cookie is `httpOnly` and invisible to `document.cookie`; the sidebar shows
    the name, role and email from this app's own session. Team page: the
    Password column, the "Need a password" count, "Set a password" present and
    "Send password reset" absent, a too-short password and a mismatched
    confirmation both refused, then set — and the row flipped from "Not set" to
    "Set". Signed in **as that person with the password the admin had just
    set**, and confirmed an estimator's nav shows Team but not Roles, Settings
    or Approvals, `/settings` typed directly explains itself instead of
    bouncing, `/approvals` is read-only, and Profile has no danger zone. **The
    reported bug was reproduced against the fix**: a wrong current password is
    now a field error on `/profile` with no navigation at all. Two browsers
    signed in at once, changing the password in one signed the other out (and
    the toast said so) while the first kept working; the superseded password was
    refused. The request-access loop ran end to end with **no email anywhere** —
    weak password and mismatch refused client-side, a pending requester told
    they're waiting, the admin's row reading "Password chosen", approval saying
    they can sign in with their own password, and then signing in with it. Also
    checked every server-function response across seven pages for a leaked hash
    (clean), that a **viewer** is offered no project deletion in either the row
    or the preview modal, and that the built client bundle contains no hashing
    code. **The real account touched during testing was put back**: a password
    set on `shubhamc_x@aisquared.ai` was reverted to null and its sessions
    cleared, restoring that account's workspace sign-in; all three QA members,
    their sessions and the access request were deleted (`app_users` back to the
    two real admins, 0 sessions, 0 requests). Bumped `APP_VERSION` to `v1.21.0`.
13. **Known limitation, stated plainly**: the platform's own reset endpoint is
    still wired up in `@/services/db/passwordResetService` and unused by any
    screen. It works if a mail service is ever configured; it is not offered,
    because offering a path that can't complete is what `/forgot-password` used
    to get wrong.

### The permission model finished — "if I can't use it, I shouldn't see it"

Re-reported after the sign-in work: *"if I don't have access to some button,
option then I should not see it, or should be disabled."* The previous pass had
gated the handful of controls the existing permissions covered. Auditing the
rest is what showed why that wasn't enough.

1. **The audit, because the gap was not where it looked.** A script walked
   every `createServerFn` under `src/services`: **112 server functions, 74 with
   no access check of any kind.** So a **Viewer** — a role whose own
   description reads "read-only access to projects and quotes" — could edit
   costing lines, create projects, send a quote to a customer and delete
   uploaded documents. There was nothing to hide from them, because they
   genuinely had access to all of it. The buttons were never the problem; the
   permission catalogue was too small to describe the app.

2. **Three permissions, not thirty.** `quotes.edit` (create and edit projects,
   quotes, costing lines, the intake form, attachments, applying Lumen's staged
   changes), `quotes.send` (email it to the customer) and `files.delete`
   (destroy an uploaded document and its analysis). Ten in total.
   The splits are deliberate: **building a quote and being allowed to put a
   price in front of a customer are different decisions**, and the second is
   the one a business cares about — a junior estimator can hold the first
   without the second. Likewise **attaching a file and destroying one are not
   the same risk**, and deletion takes the document's AI analysis with it.
   Everything else editing-shaped is one permission rather than a checkbox per
   screen, because that is how a role editor becomes unreadable.

3. **Nobody loses an ability on upgrade** (`0028_editing_permissions.sql`).
   `team_roles.permissions` is *stored* JSON, not computed, so adding ids to
   the catalogue does nothing to a role already in the database — and because
   the new ids gate actions that were previously open, deploying without this
   would have taken editing away from **every role, Admin included** (the Admin
   row was seeded with the seven ids that existed at the time, not with
   "everything"). The migration merges the three into every role, with exactly
   one exception: the built-in `viewer`, **and only while nobody has customised
   it** (`permissions::jsonb = '["team.view"]'`). Its whole purpose is
   read-only and `quotes.edit` exists because that was untrue; granting it here
   would preserve the bug. A workspace that has re-permissioned its viewer has
   expressed an intent, so it gets the grant like anything else — the same
   never-overwrite-a-deliberate-choice rule as `prompt_configs.is_customized`.
   Verified against the real database: admin and estimator gained all three,
   viewer was untouched.

4. **Server first: ~25 actions gained a check**, through a `requireQuoteEdit`
   wrapper (twenty call sites is twenty chances to word it differently).
   Projects, quotes, line items, the intake form, cloning, snapshots, staged
   changes, the audit log, flagging for approval, Lumen's proposer, document
   reads, uploads and re-attachment; `sendQuoteEmail` on `quotes.send`;
   `deleteAuditFile` and `deleteOrphanObjects` on `files.delete`.
   **Trap worth knowing**: the insertion script put a gate inside
   `createServerFn({ … })` rather than the handler body for the one function
   whose handler was a single-expression arrow (`saveQuoteSnapshot`), producing
   a file that parsed as nonsense. `tsc` caught it; a `grep` for the call would
   not have.

5. **`src/services/__tests__/actionGates.test.ts` is the part that stops this
   happening again.** Every mutating server function must either carry a check
   or be named in `OPEN_BY_DESIGN` **with a written reason** — and the list is
   asserted in both directions, so a stale entry (excusing nothing, while some
   real function goes unguarded) and an entry for a function that is in fact
   gated are both errors. Reads are explicitly out of scope, and the file says
   why: row-level visibility is a different feature, and gating `listProjects`
   would break the app while securing nothing.
   **Verified non-vacuous three ways** — removing one gate, adding a brand-new
   ungated function, and breaking the parser all turn the suite red.
   `teamAccess.test.ts` also gained a check that each named wrapper really does
   call `requirePermission` with the id it claims, which is the loophole the
   wrapper allowance would otherwise open.

6. **`@/components/permission-gate` holds the rule, so it is the same
   everywhere.** **Hide** navigation and anything destructive or irreversible —
   a control you can never use is noise, and an irreversible one that always
   refuses reads as a broken app. **Disable, with the reason on hover**,
   anything inside a page you are already working in, so the page doesn't
   change shape depending on who opened it and a reader can tell the difference
   between "missing", "moved" and "not mine". The reason is built from the
   permission's **own label** rather than written at the call site, because the
   person reading it has to repeat it to an administrator and "ask for Send
   quotes to customers" only helps if that is what the checkbox is called.
   A native `title` rather than a `Tooltip`: this app's Base UI
   `TooltipTrigger` renders its own `<button>` (so wrapping one nests two — the
   long-standing gotcha above) **and** a tooltip on a disabled trigger doesn't
   fire, while a native title still shows. Every blocked control carries
   `data-denied-permission`, which is how the browser run below could
   enumerate them.

7. **Applied across**: the quote page (Edit, Send, Edit Form, Copy project,
   Customize summary, Save for later, Flag for approval, Accept/Discard staged
   changes, Add documents, delete document), the projects list (New Project,
   Form, Copy, delete), the intake form (a whole-page panel — every control on
   it writes, so a form you can fill in and never submit is worse than being
   told up front), Audits & Files (upload, delete, and the storage-recovery
   card). **"Unlock for editing" moved to `quotes.approve`, not
   `quotes.edit`** — it cancels an approval request, which is the approver's
   decision to reverse. Four more "Please try again" messages now show the real
   reason.

8. **Validation**: `bun run db:migrate` ✓ (role permissions confirmed by direct
   query before and after), `bun run build` ✓, `bunx tsc --noEmit` **41 errors,
   unchanged from before this work and none in a changed file**, `bunx biome
   check` clean on every new file, `bun run test` **963 pass / 963** (was 950;
   **+13** in `permission-gate.test.tsx`, plus the 12 in `actionGates.test.ts`
   and the wrapper check).
   **Browser run across all three roles** (one seeded member each, same
   password, `playwright-core` + Chrome as before): **Admin** sees every nav
   entry and every control enabled. **Estimator** loses Approvals, Roles and
   Settings from the nav (no `quotes.approve` / `team.manage` /
   `settings.manage`) and keeps every editing control. **Viewer** sees New
   Project, Copy, Form, Edit, Send and Add documents **disabled and labelled
   with the permission they're missing**, no delete controls anywhere (0, vs 1
   and 2 for the others), and an access panel instead of the intake form — with
   zero page errors for any of the three.
   **And the UI gate was proved not to be load-bearing**: the admin's real
   "copy project" request was captured off the wire, then replayed **three
   times from inside the viewer's own signed-in page**, with the disabled
   button gone from the equation entirely. All three were refused by the server
   and the project count was **8 before and 8 after** — while the identical
   request as an admin worked. Test copies and the three QA members were
   deleted afterwards (back to the workspace's single real project and its two
   real admins, 0 sessions); the 10 `ai_suggestions` rows were unlinked rather
   than deleted, as that table's own rule requires. Bumped `APP_VERSION` to
   `v1.22.0`.

### Fixture wattage and recycling on the intake form — and "unknown is not zero"

Reported as: the New Project form cannot hold fixture wattage, so every project
built through it has null wattage on every line — load reduction 0.0 kW, energy
savings $0, watt incentive $0, Made-in-IL bonus $0 — and the customer is about
to test projects built on exactly those numbers. Recycling was broken the same
way: the quote's line editor has a Recycling/ea column, but the projection
hardcoded `recyclingCostPer: "0"`, so a recycling cost typed on the quote was
wiped by the next form save.

1. **Three seeded columns** in `@/lib/sheetColumns`: `wattsBefore`,
   `wattsAfter` (number, right after Qty — an audit reads quantity and wattage
   off the same row) and `recyclingCost` (currency, after Misc). All three are
   referenceable in formulas through the existing role→identifier mapping
   (`watts_before` / `watts_after` / `recycling_cost`), so
   `(watts_before - watts_after) * qty / 1000` can be built by clicking chips
   in the column editor. Registered in `ROLES_ADDED_BY_VERSION` with
   `addedIn: 3`; `INTAKE_SNAPSHOT_VERSION` and `DRAFT_PAYLOAD_VERSION` are 3,
   so stored sheets are topped up by the mechanism that already exists and no
   snapshot is hand-migrated.

2. **Blank means unknown, and unknown is not zero.** A `wattsAfter` of 0 is a
   real value — a fixture being removed or delamped — and earns the full
   reduction; a null is a line the quote has nothing to go on for. The two stay
   distinguishable through the form, the snapshot, the projection and
   `line_items`. Mechanically: `NULLABLE_NUMERIC_ROLES` +
   `parseNullableNumericCell` in the column model; `?? null` rather than
   `|| null` at every hand-off; `safeWatts()` in `projectIntakeService`.
   **`GridNumberCell` had to stop normalising**: it took `value: number` and
   rendered `String(value)`, which put a 0 in every unmeasured cell. It takes
   the already-formatted string now, and the *caller* decides — wattage columns
   pass the cell as stored, everything else still passes
   `String(parseNumericCell(...))`, because a blank cost genuinely is $0.

3. **`computeQuote` counts the gaps** (`fixtureLineCount`,
   `linesMissingWattage`, `allWattageMissing`) and `wattageCoverage()` /
   `withWattageCoverage()` turn that into one sentence. **No total moved**: a
   null contributed 0 before and contributes 0 now. The only visible change on
   an existing quote is "wattage missing on 12 of 40 lines" where a confident
   `0.0 kW` used to be, and `—` instead of `0.0 kW` when no line has any.
   Applied to the Scope stats, the ComEd Incentive basis line, all four Energy
   Savings cards, the Proposal Summary and **both** PDFs; the note rides on
   `SummaryStat.note` in `@/lib/summaryRows` for the same reason the rows do —
   a figure qualified on screen and unqualified in the downloaded copy is worse
   than one qualified nowhere. The summary's visibility toggles still decide
   whether the figure appears at all, so the caveat disappears with its row.
   `EnergySavingsPlaceholder` now tells apart "the wattage genuinely doesn't
   change" (a finished relamp) from "nobody has entered it" (an unfinished
   estimate) — the difference decides what anyone should do about it.

4. **Recycling had to enter the unit price, or the two screens would disagree.**
   `computeQuote` has always charged `recyclingCostPer` inside the price per
   fixture, so the seeded Unit Price formula is now
   `labor_cost + material_sell + recycling_cost + misc_cost` and
   `standardRoleValues` matches. **A topped-up column alone would have been
   inert on an existing sheet**: its stored formula predates the column, so
   typing $2/fixture would have changed nothing and said nothing about why.
   `FORMULAS_UPDATED_BY_VERSION` refreshes that formula too — but only when it
   is still byte-identical to the text it shipped as, so a formula anybody
   rewrote is untouched. Same rule as `prompt_configs.is_customized`: repair an
   untouched default, never overwrite a deliberate choice.

5. **The document reader stopped throwing wattage away.** It used to flatten
   "96W → 40W" into the line's *note*, with a comment saying the sheet had no
   column for it. It does now, so the figures land in the columns and a
   wattage the document didn't state stays null rather than becoming a
   measured 0 (`readWatts`). The fixture-library suggestion fills a blank
   wattage but never overwrites a typed 0.

6. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — the pre-existing
   baseline, none in a changed file, `bun run check` — no new findings
   (`sheetColumns`/`pricing`/`summaryRows`/`fieldHelp`/`draftService`/
   `projectIntakeService`/`sheetScanService`/`documentReader` and every test
   file clean; `new-quote.tsx` back to its one baseline dropzone warning and
   `quote.$projectId.tsx` to its 14), `bun run test` **997/997** (was 963;
   **+34**). **Browser-verified end to end** (playwright-core with
   `chromiumSandbox: false` and Chrome's own binary — the MCP browser still
   cannot launch as root; auth by inserting a `user_sessions` row and setting
   the `il-app-session` cookie, which is simpler than the old platform stub now
   that sign-in is ours): a new sheet renders all 16 columns in the right
   order with both wattage cells **empty, not 0**; 64 → 29 W on a 40-fixture
   row gave footer totals of 2,560 / 1,160 W and a $98 unit price **including**
   the $2 recycling; a "kW reduced" column built **entirely by clicking** the
   `watts_before` / `watts_after` / `qty` chips previewed and computed **1.4**;
   the created quote showed "LOAD REDUCTION 1.4 kW / wattage missing on 1 of 2
   lines", a ComEd credit of **$1,120.00 = 35 W × 40 × $0.80** with the same
   note on its basis line, and Recycling/ea $2.00 on the schedule (previously
   always $0.00). Postgres confirmed `watts_before=64, watts_after=29,
   recycling_cost_per=2.00` on the measured line and **nulls** on the
   unmeasured one, with `intake_snapshot_version = 3`.
   **The existing-project path was tested against a real downgrade**, not a
   fixture: the same project was rewritten to look pre-wattage (version 2,
   three columns stripped from `quotes.custom_columns` and the snapshot,
   wattage nulled) and reopened — the three columns came back **appended and
   empty**, the total was **unchanged at $4,320**, and the quote read
   "LOAD REDUCTION —" with "wattage missing on 2 of 2 lines" instead of
   0.0 kW. Typing the wattage and a recycling cost then moved the form total
   to $4,400 and the rebuilt quote matched it exactly. Both PDFs were
   downloaded and their bytes searched: the caveat is present in the full
   quote **and** the one-page summary. The workspace's real project
   (`Brother Hood`) was re-checked before and after — $1,600 unchanged, the new
   columns present and empty, and no missing-wattage note, correctly, because
   an all-equipment job has no fixture line to be missing one. All QA data
   (project, quote, line items, drafts and the QA session) was deleted
   afterwards; the workspace is back to its one real project and two admins.

### The sheet owns pricing — `line_items` became a projection

Reported from the Sept 17 call: the customer asked whether a change made on
the quote "goes back to the form". It didn't, and it was worse than it looked
on screen.

1. **The bug, and why it was structural.** The form reopened from
   `projects.intake_snapshot` with no staleness check; **eight** paths wrote
   `line_items` directly (five in `lineItemService`, plus the Lumen
   capabilities `lineAdd`/`lineRemove`/`lineUpdate`/`lineSetField`, which
   `bulk_update_lines` expands into) and **none** of them updated that
   snapshot; and `updateProjectFromIntake` step 4 deleted every line and
   reinserted from the payload. So: change material $8 → $9 on the quote →
   open the form, which shows $8 → save → the $9 is silently reverted. The
   "undoable from Version history" comment was wrong — `snapshotService` can
   save and list versions but has no restore. And because the rebuild was
   delete-and-insert, **every line item got a new id on every save**,
   orphaning any pending Lumen op, audit row or approval pointing at one.
   Fixing the symptom would have meant teaching eight writers about the
   snapshot. The direction of travel is stated once instead: **the sheet owns
   pricing, and `line_items` are its projection.**

2. **`@/lib/sheetModel` is pure and isomorphic** — no DB, no server imports.
   `projectLineItems(sheet)` returns the rows the quote should have, each
   carrying a `sheetRowId`; `applySheetOps(sheet, ops)` returns a NEW sheet.
   The server projects to decide what to write and the form projects to show
   the estimator what the quote will say, so the two cannot disagree. Purity
   is also the recovery story: re-running a projection is always safe, which
   is what makes step 4 below work. The logic moved out of
   `lineItemRowsFromIntake`, `equipmentSeedsFromIntake` **and** the intake
   form's own row-to-payload mapping — one projection that had been split
   across two files and a component, which is how the form's Estimated Total
   and the quote's total could disagree.

3. **Identity is the load-bearing column.** `line_items.sheet_row_id`: a
   fixture uses its `DraftGridRow.id`, an additional item
   `additional:<id>`, a budget `budget:equipment|dumpster|sample|misc`. A
   budget needs a DERIVED id precisely because it is a field rather than a
   row — without a stable one it would be deleted and reinserted whenever
   another budget was added before it. `projects.sheet_revision` /
   `projected_revision` / `sheet_reconciled_at` complete the model.

4. **One write path, in one order** (`@/services/db/sheetWriteService`):
   `ensureSheetIdentity` → apply ops (pure) → **write the snapshot with
   `sheet_revision + 1` FIRST** → project by UPSERT on `sheet_row_id` →
   recompute totals → `projected_revision = sheet_revision` → **one** audit
   change-set. Neon's HTTP driver has `db.batch` but **no interactive
   transactions**, so a crash mid-write cannot be rolled back. Saving the
   sheet first means the worst case is `projected_revision < sheet_revision` —
   line items lagging a sheet that is correct — which `ensureSheetIdentity`
   repairs on next access. The other order would lose the edit. **Existing
   line-item ids never change**, and a projection that would write the values
   a row already has is skipped, so re-projecting an unchanged sheet costs
   reads and nothing else (verified: `updated_at` untouched).

5. **`ensureSheetIdentity` handles four states**, idempotently and cheaply
   once done: already consistent; torn write (re-project); legacy with no
   snapshot (rebuild with `reconstructIntakeSnapshot`); legacy with a
   snapshot, which is compared against the stored rows on the mapped fields.
   If they match, **the ids are stamped POSITIONALLY** — my first attempt
   re-projected instead, which would have renumbered every line item on the
   very first access after this shipped, the exact bug the change exists to
   stop. If they have diverged (the quote was edited after the last form
   save), **the quote wins** — it is what the customer may have been sent —
   and the rows are rebuilt from it while the old snapshot's columns,
   formulas and project-level fields are kept, with `sheet_reconciled_at`
   stamped so the form says "Updated to match changes made on the quote."
   once.

6. **All six live writers rerouted.** `createLineItem`, `deleteLineItem`,
   `reorderLineItems` and `listLineItems` turned out to have **zero callers**
   — there is no Add-line and no drag-reorder on the quote — so
   `lineItemService` is deleted outright rather than adapted. The quote's
   `saveEdit` builds ops through `@/lib/quoteSheetEdits`; the four Lumen line
   capabilities call a new `ctx.emitSheetOp` and `applyAllProposals` collects
   the batch into **one** `applySheetOpsToProject` call, so one approval is
   one revision and one audit entry. `set_project_field` routes its four
   sheet-backed fields the same way; `marginTargetPct` stays a direct write
   because it has no sheet representation and no effect on the projection.

7. **Totals now have exactly one writer.** `saveEdit` and `applyAllProposals`
   both used to recompute and persist them from their own view of the items;
   they no longer do. The client's `computeQuote` over an edit buffer can
   differ from the server's over the projected rows by a rounding step —
   labour goes to the sheet as minutes and comes back as dollars — and two
   writers for one number is how they drift.

8. **`labor_minutes_per_fixture` is `numeric(12,4)`, not the `(10,2)` the
   brief specified, and the brief's own verification is why.** The quote
   shows labour as $/fixture and the edit is divided by the rate, so $104 at
   $100/hr must survive as 62.4 minutes. Two places is enough at $100/hr and
   demonstrably **is not** at others: $50/ea at $85/hr is 35.294… minutes,
   rounds to 35.29, and comes back as **$49.99**. A penny — but it is the
   estimator's typed figure changing by itself on save. At four places all 48
   rate/amount combinations tried round-trip exactly. Widening is safe for
   every existing row. The ripple (the column now arrives as a string) was
   fixed at three boundaries: `pendingOps`, `fixtureSuggestionService` and
   `priceHistoryService`.

9. **Qty 0 is allowed and says so.** The row stays on the form and leaves the
   quote, because the projection already skips it — but silently vanishing
   from the quote reads as data loss, so a toast names the lines that parked.

10. **The stale form save is refused, and nothing is lost.**
    `getProjectIntake` returns `sheetRevision`; the form sends it back as
    `baseRevision`. On a mismatch the save is refused with the name and time
    from the latest audit row, the form is parked as a **draft first**
    (`persistDraft({ force: true })` — the ordinary guard skips while
    `submitting` is true, which is exactly when this runs), and only then is
    the banner shown with Reload. The check also runs before the version
    snapshot is taken, so a refused save leaves no spurious entry in Version
    history. `@/lib/sheetConflict` carries the marker, because a server
    function's error reaches the browser as a plain message — the class and
    any property on it do not survive serialisation.

11. **Guard tests.** `sheetModel.test.ts` (39) covers the regression as a
    round trip, the op vocabulary and its refusals, null-vs-zero wattage,
    budget/additional/fixture removal each mapping to a different op, and the
    labour round-trip at $85/$92/$100 — **which is what caught the 2dp
    precision bug**. `lineItemWriters.test.ts` (7) scans `src/` and fails on
    any `insert/update/delete(lineItems)` outside `sheetWriteService`,
    `cloneProjectService`, `projectService`, `projectIntakeService` and the
    dead `wizardService`; it also asserts the pattern is non-vacuous, that no
    allow-list entry is stale, that the four capabilities emit ops instead,
    and — since `buildQuoteFromWizard` is allowed only because nothing calls
    it — that it **stays** unreachable. `cloneProjectRules` gained
    `sheetRowId` (copied, or the copy's first projection would renumber
    everything) and the three project columns reset; its guard test insisted,
    and then insisted again that the implementation really reset them rather
    than just declaring it.

12. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (no
    drift), `bun run build` ✓, `bunx tsc --noEmit` **41 errors — exactly the
    pre-existing baseline, none in any new or changed file**, `bunx biome
    check` clean on all 32 new/changed modules (`new-quote.tsx` back to its
    one baseline dropzone warning, `quote.$projectId.tsx` to its baseline),
    `bun run test` **1043/1043** (was 997; **+46**).
    **Verified against real Neon** with a throwaway script, 29 checks, all
    passing: the reported regression end to end (edit 8→9 on the quote → the
    form reads 9 → save the form untouched → the quote **still** says 9, with
    no line item taking a new id); a no-op form save changing neither ids nor
    `updated_at`; a stale save refused, naming the person who moved it, with
    their change intact; a legacy project whose sheet matched getting its ids
    stamped with its total unmoved; a legacy **diverged** project reconciling
    to the quote's value, keeping its columns, and setting the banner **once**
    (a second pass does not re-announce); a torn write (`sheet_revision`
    bumped, projection skipped) repaired on next access. The workspace's real
    project was re-checked before and after: **$1,600.00 unchanged, the same
    line-item ids, every line now linked to the sheet, no banner** — correct,
    since its sheet matched. All QA projects were deleted afterwards.
    **Not browser-verified**: Chromium cannot launch as root in this session,
    so the two new banners and the qty-0 toast were checked by build,
    typecheck, lint and their underlying units rather than clicked through.

### Energy and incentive rates belong to the site, not the workspace

Reported from the customer's next projects: "we're going to go with the energy
cost of this and this — please include it here." `energyRatePerKwh`,
`annualOperatingHours` and `incentivePerWatt` lived only on
`pricing_settings`, so they were one value for the whole workspace. Rates
differ by site and utility, and the only way to change one for a project was
to change it for every quote — which is exactly what Lumen's
`set_incentive_rate` does.

1. **Three nullable columns on `projects`, null meaning "use the workspace
   default"** — the same convention `internalLaborRate` and `marginTargetPct`
   already use. Every existing project has three nulls, so no total moves.
   They are also `DraftPayload` fields, because the sheet owns pricing: they
   are inputs to the quote's arithmetic like the labour rate, so they travel
   through `applySheetOpsToProject` and the projection writes them to the
   columns.

2. **`effectivePricingSettings(settings, project)` in `@/lib/pricing` is the
   only place the two are combined**, and it is **generic** so a caller
   passing the whole `pricing_settings` row keeps its company fields — and
   `analyzeQuote`, whose settings type is a different shape entirely, keeps
   its labour rates.

3. **The brief said ten callers. There are twelve, and a thirteenth place.**
   Worth stating because the two it missed are the ones that would have hurt:
   `projectIntakeService.recomputeQuoteTotals` and
   `sheetWriteService.recomputeTotals` write the **stored**
   `quotes.grand_total`, so leaving them unresolved would have made the
   dashboard disagree with the quote page — the brief's own verification
   step. Both take only a `quoteId`, so each now **looks the project up
   itself** rather than making three call sites remember to pass it: one
   extra read for the guarantee that stored totals and every screen are
   priced identically. The quote page has **three** call sites, not one, and
   `quoteAnalyzer` does **not** call `computeQuote` at all — it takes its own
   `AnalyzerSettings` and reads `incentivePerWatt` from it, so a scan for
   `computeQuote` callers would have missed it entirely.

4. **`pricingResolver.test.ts` scans the source and fails on any module that
   calls `computeQuote` — or `analyzeQuote` — without importing the
   resolver.** Verified non-vacuous by removing the resolver from
   `dashboardService` and watching it go red. A resolver applied to some
   screens and not others is worse than none: two totals for one job with
   nothing on screen to explain the difference.

5. **A real pre-existing bug fell out of this.** `lumenChat` called
   `computeQuote(items, { …settings, model: project.model })` — two
   arguments, with `model` as a KEY inside the settings object, which
   `computeQuote` never reads. So the third parameter defaulted to
   `"turnkey"` and **every labor-only quote was described to Lumen with
   materials and a watt incentive the real quote zeroes**. It now passes
   `project.model` as the third argument, where it belongs.

6. **Null and zero are different answers, and the distinction had to be built
   three times.** A site with no rebate programme earns $0.00/W; a site
   nobody has set a rate for uses the default. So: `SHEET_FIELDS` gained a
   `NULLABLE_NUMERIC_SHEET_FIELDS` bucket (the existing numeric path coerces
   blank to 0), `projectColumnsFromSheet` gained a `rate()` helper distinct
   from its `money()` one, and the form holds the three as **strings** rather
   than numbers, because the empty string is the meaningful state. Same
   reasoning as the wattage cells.

7. **Only an override is marked.** Seven places print a rate — three on
   screen, three in the PDF, one in the incentive footnote — and each now
   appends "(this project)" when the figure is the project's own and says
   nothing when it is the workspace default. Printing "(workspace default)"
   everywhere would change how every existing quote and PDF reads to say
   something the reader already assumed. Both the quote page and
   `buildQuotePdf` resolve **once**, immediately after destructuring `data`,
   so pricing and display cannot diverge inside one render.

8. **Lumen can set a project rate and clear it.** The three fields joined
   `set_project_field`'s whitelist with plausibility ceilings ($5/kWh, 8,760
   h/yr, $25/W) so a misread annual bill can't be applied as a rate, and an
   explicit `null` clears the override — the counterpart of the form's "Use
   workspace default" button. `CLEARABLE` is a separate list because null is
   only meaningful on those three; there is no way to "unset" the incentives
   switch. `set_incentive_rate` still works but its `promptDoc` now leads
   with the fact that it changes the default for EVERY project and points the
   model at the project field first.

9. **Do not break**: every existing project has null overrides, so every
   total is byte-identical. The clone carries the three (classified in
   `cloneProjectRules`, whose guard test insisted) because a copy is "the
   next one like this" and the second warehouse is on the same tariff.

10. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (no
    drift), `bun run build` ✓, `bunx tsc --noEmit` **31 src errors — exactly
    the pre-existing baseline, none in any new or changed file**, `bunx biome
    check` clean on all 17 changed modules (`new-quote.tsx` back to its one
    baseline dropzone warning), `bun run test` **1064/1064** (was 1043;
    **+21**).
    **Verified against real Neon** with a throwaway script, 17 checks, all
    passing first run: two identical projects, then $0.110/kWh and 4,380 h
    set on one — its kWh/yr, bill saving and payback all moved to the
    hand-computed figures while **the second project did not change at all**;
    a $1.00/W incentive credited at the project's rate with the Made-in-IL
    bonus following it; **the stored `grand_total` matching the quote page to
    the cent**, and the dashboard's own calculation matching both; clearing
    all three handing the project back to the defaults exactly; and an
    explicit $0.00/W earning nothing rather than silently inheriting $0.80.
    The workspace's real project was re-checked: three nulls, still
    $1,600.00. All QA projects deleted afterwards.
    **Not browser-verified**: Chromium cannot launch as root in this session,
    so the new form section, the "Use workspace default" resets and the
    "(this project)" markers were checked by build, typecheck, lint and their
    units rather than clicked through.

### One engine, two surfaces — Lumen on the form as well as the quote

The customer asked for a chat on the New Project form as well as the quote:
the form's for "the underwriting side — you might have forgotten the line
item, this is all the pricing and the internal stuff", the quote's for "the
proposal presentation side". P2 (the sheet owning pricing) is what makes that
possible; this is the surface split on top of it.

1. **Most of the engine already existed and was unreachable.** `LumenChatPanel`
   and `InsightsPanel` were already extracted to `src/components/lumen/` behind
   a `ChatAdapter`; `Capability.surfaces`, `capabilityPromptDoc(surface)`,
   `validateRawOp`'s surface refusal, the `LumenProposerInput` union, the
   `lumen_messages` columns (migration `0031`) and `sheetInsights` were all in
   place. What was missing was the last mile: `new-quote.tsx` built
   `sheetAdapter`, `stagedDiff` and `acceptStaged` and **rendered none of
   them** — five symbols flagged unused by Biome — so every form-side scenario
   was dead code. Worth remembering when a feature "exists but doesn't work":
   check the render site before the engine.

2. **The preview shows the OUTCOME, and the grid goes read-only while it
   does.** A changed cell has to show the new value for "the old one on hover"
   to mean anything, and an added row has nowhere else to appear — so while a
   proposal is staged the sheet renders `applySheetOps(payload, ops)` as text
   rather than inputs. Rows being removed are put back at their original
   position so they can be struck through (leaving them out would make a
   removal look like it had already happened), and are **excluded from the
   footer totals**, which would otherwise contradict the strike-through
   directly above them. Read-only is not decoration: typing into a row Accept
   is about to rewrite would silently lose one of the two changes, so the row
   action buttons and the right-click menu are withheld too.

3. **`cellField(col)` in `@/lib/sheetColumns` is what makes the outlines land
   on the right cell.** A diff addresses a cell by row field
   (`materialCost`, `custom:col-3`), the grid by column — and the translation
   has to be the same one `writeCell` uses or the outline is simply wrong.
   It was already private in that module; it is now exported rather than
   reimplemented, for the reason `@/lib/fileTypes`' header records.

4. **Undo after Accept is NOT the sheet's Ctrl+Z.** The sheet history versions
   rows and columns; a proposal that sets this project's energy rate changes
   neither, so Ctrl+Z would appear to undo the change while quietly leaving
   the rate where Lumen put it. Accept snapshots the whole `DraftPayload` in a
   ref and the toast offers Undo against that.

5. **Nothing bypasses P2.** The form's `stage` only sets component state;
   Accept runs the same pure `applySheetOps` the server uses, through the same
   `applyPayload` a draft load goes through, and the existing autosave and
   revision-guarded save persist it. Nothing is written server-side for the
   sheet surface at all.

6. **`adoptDraftChat` was written, correct, and uncalled** — indistinguishable
   from not existing. `createProjectFromIntake` now takes `draftId` and
   re-keys that draft's sheet conversation onto the new project, so the chat
   that got the exit signs onto the sheet is still there after Create Project.
   `draftChatHandover.test.ts` is a source-reading guard because the failure
   mode is a **missing call**, which no mocked unit test can see; verified
   non-vacuous by removing the call and watching it go red.

7. **Two defects found that no unit test would have.**
   (a) `projectField`'s promptDoc said "Do NOT use set_incentive_rate…" — a
   capability the sheet surface does not have, so the form's chat was being
   told about something it could not do. Caught by the new surface test
   asserting each prompt lists exactly its own capabilities; reworded to state
   the rule without naming the other op.
   (b) **"20 minutes labour" landed in the grid as 19.998.** `add_line` could
   only express labour as `laborCostPer`, so minutes went to dollars at the
   project rate and back — 20 → $33.33 → 19.998, which is what the estimator
   then reads. `laborMinutesPerFixture` is now on the op (whitelist, schema,
   repair, apply and promptDoc), used directly when given, with `laborCostPer`
   still converted for the quote surface, which genuinely does talk in
   dollars. **Do not "fix" this by rounding `laborMinutesForCost`** — the
   sheetModel round-trip tests at $85/$92/$100 depend on its 4dp precision,
   and rounding there turns $50/ea at $85/hr back into $49.99.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **43 errors —
   exactly the pre-existing baseline, none in any new or changed file**,
   `bunx biome check` clean on every new and changed file (`new-quote.tsx`
   back to its one long-standing dropzone `noStaticElementInteractions`
   warning), `bun run test` **1117/1117** (was 1064; **+53**: surface
   filtering and `add_line` minutes in `capabilities.test.ts`, the sheet
   surface in `lumenProposer.test.ts`, and new `sheetDiff.test.ts` (15),
   `sheetInsights.test.ts` (14) and `draftChatHandover.test.ts` (5)).
   **Browser-verified against the live AI key** (playwright-core from the
   `@playwright/mcp` package, `chromiumSandbox: false`, Chrome's own binary;
   auth by inserting a `user_sessions` row and setting the `il-app-session`
   cookie — simpler than the old platform stub now that sign-in is ours), all
   six of the customer's scenarios:
   **(1)** on an unsaved project, "I forgot the exit signs — add 12 LED exit
   sign retrofits, 20 minutes labour, $35 material each" staged a row marked
   `+` in the grid, Accept put it in as `12 | 20 | 35` with a clean $820.00
   subtotal (it was $819.96 before the minutes fix), and Create Project put it
   on the quote. **(2)** "set watts before to 64 and after to 29 on all the
   2x4 troffers" outlined both cells with titles reading *"Watts before: was
   —, becomes 64"*, and Accept applied them. **(3)** "use $0.11 per kWh and
   4,380 hours for this project, with a $0.80 per watt ComEd incentive" banner
   read "3 project settings changed" with each before → after listed and the
   arithmetic in the summary — *(64W − 29W) × 40 fixtures × $0.80/W =
   $1,120.00* — and all three landed as **project** fields, not workspace
   ones. **(4)** the exact question from the call: material 8 → 9 from the
   quote's chat, approved, then the form showed **9**. **(5)** "hide the
   deposit row" on the form was declined — *"that's part of the proposal
   layout… you'll need to make that change in the quote's chat"* — and staged
   nothing. **(6)** a viewer got a truthful "No pricing history … I cannot
   estimate a price" rather than an invented one, staged nothing, and saw
   *"you don't have permission to change this quote"* in the composer. Also
   confirmed Undo from the toast puts the sheet back, that a draft's
   conversation survives Create Project, and zero page errors throughout.
   All QA projects, drafts, conversations and members were deleted afterwards;
   the workspace's own project was re-checked at **$1,600.00, 4 line items,
   three null rates — unchanged**.

9. **Three follow-up defects, found by re-auditing the finished feature against
   its own acceptance list.** All three sat on the Accept path, which is the
   one place the form's chat touches the estimator's work directly.
   - **Accepting a proposal silently grew a column back.** `applyPayload`
     passes its second argument to `ensureSeededColumns`, which reads a missing
     version as "saved at version 1" and tops the sheet up with every optional
     column added since (Notes, Watts before/after, Recycling). Correct when
     loading a stored draft or project; wrong immediately afterwards, because
     the sheet on screen already IS the current model. Accept and its Undo both
     passed `null`, so an estimator who had deliberately removed a column got
     it reinstated by an unrelated pricing change — and again if they undid it.
     Both now pass `DRAFT_PAYLOAD_VERSION`. **Hydration still passes the STORED
     version**, and the guard test asserts that too: pinning it the other way
     would stop an old sheet ever picking up a column added since it was saved.
   - **Two Accepts inside ten seconds left two Undo buttons.** There is one
     snapshot, so the older toast restored the state *between* the two accepts
     while still saying "Put back the way it was". The toast now carries a
     fixed id, so a second Accept replaces it rather than stacking.
   - **An internal message was read out to the estimator.** On the sheet
     surface `sheetOpsForProposal` runs each capability's real `apply` against
     a context whose `db` is a throwing Proxy — which is the right design, and
     its message ended up in `warnings` and therefore in the chat, reading
     *"the project form's chat never writes to the database"*. Reaching for the
     database there means the field has no sheet representation (today only
     `marginTargetPct`), so the throw now says so in the estimator's terms and
     points at the quote's chat; the developer signal moved to a `console.warn`.
   **`sheetAcceptSeeding.test.ts` is a source-reading guard**, because all
   three are wrong-argument-at-one-call-site defects inside a route component:
   a test that mounted the page would have to rebuild the whole form to reach
   the line, and would still pass if the argument were wrong in a way the
   fixture happened not to exercise. **Verified non-vacuous** by reintroducing
   each defect in turn and watching the suite go red.
10. **Validation**: `bun run test` **1122/1122** (was 1117; +5), `bun run build`
    ✓, `bunx biome check` clean on both changed files and the new test — the
    only findings left are the documented baseline (`new-quote.tsx`'s dropzone
    `noStaticElementInteractions`, and the unused `t` in `lumenProposer.ts`,
    both pre-existing and untouched). **Not browser-verified**: Chromium cannot
    launch as root in this session, so the three fixes were checked by the
    guard test, the build and the type system rather than clicked through —
    the behaviour they restore (a removed column staying removed) is asserted
    at the call site instead.

### A suggestion fills by matching, not by position

The customer's question about the fixture autocomplete: *"would it fill
everything out to the right of it? … how that works if the columns aren't all
there."* Both halves are answered by the same decision, and the honest answer
before this was "less than you think, and by accident".

1. **What was actually wrong.** `acceptSuggestion` filled four fields by name
   — description, retrofit, labour, material — and reached into them directly.
   Two consequences. The wattages were **computed and thrown away**:
   `fixtureSuggestionService` has taken the median `wattsBefore`/`wattsAfter`
   since they were added, and the form simply never read them, so a fixture the
   company had quoted forty times still landed with a blank wattage — the one
   pair of numbers the load reduction, the energy saving and the per-watt
   incentive are all derived from. And it knew nothing about **custom
   columns**: every column the company had added itself was invisible to a
   suggestion, whatever history had to say about it.
2. **`FixtureSuggestion.value` is now open-ended** — `Partial<Record<SheetFieldKey,
   number | string>>`, where a `SheetFieldKey` is a sheet **role** or
   `custom:<normalised label>`. A role rather than a column key because keys
   are per-sheet and a suggestion has to apply to every sheet; a normalised
   **label** rather than a key for a user-added column for the same reason —
   two projects that both added a "Zone" column gave it two unrelated keys, and
   the label is the only thing they share. `normalizeColumnLabel` deliberately
   keeps punctuation, unlike `normalizeFixtureName`: "Zone / Area" and "Zone
   Area" are two different columns to whoever named them, and merging them
   would pour one column's values into the other.
3. **Partial is the load-bearing word.** An absent key means "history has
   nothing to say about this column" and the cell is left exactly as it was.
   **Never write 0 for unknown** — that is a measurement nobody took, and on a
   wattage column it is the difference between a quote that says "wattage
   missing on 12 of 40 lines" and one that claims a load reduction it has no
   evidence for.
4. **The service learns every role it can, plus INPUT custom columns.** The
   medians it already computed, plus `recyclingCost`, `miscCost` and
   `markupPct` (converted from the line's stored decimal into the percentage
   the sheet types), and custom columns grouped by normalised label — median
   for a number column, mode for a text one. Three rules worth keeping:
   - **A calculated column is never learned.** Its stored value is the answer
     to a formula belonging to the sheet it was written on, so filling another
     sheet's cell with it would be a number that sheet's formula never
     produced — and `writeCell` refuses a calculated column anyway, so it could
     only ever be a value nothing accepts.
   - **Costs are learned only where one was charged.** The projection writes
     `"0.00"` into recycling and misc for every line that has neither, so those
     zeros are overwhelmingly "nobody typed anything"; learning them would make
     the median 0 on any fixture quoted more often without the charge than
     with, i.e. a suggestion that fills a cell with a confident nothing.
   - **A wattage of 0 IS learned** (`!= null`, not truthiness). A delamped
     fixture draws nothing afterwards, and dropping those zeros would turn a
     median of "0, 0, 40" into 40.
   Still **one query and one pass** — the extra data rides on the existing left
   join to `quotes`, and each quote's column list is parsed once however many
   lines it has. This is read once per page and then matched client-side on
   every keystroke, so there is no per-suggestion lookup and none should be
   added. The aggregation moved into an exported, pure `buildHistorySuggestions`
   so those rules can be tested without a database, the same way
   `buildHistoryEvidence` already was.
5. **`@/lib/sheetSuggestionFill` is the fill rule, and it is pure.** Accept
   walks the **target sheet's** columns and fills a cell only when that
   column's role (or normalised label) has a value AND the cell is empty. So a
   renamed column still fills, a reordered sheet is unaffected, a deleted
   column simply has nowhere to put its value and **nothing shifts into the
   gap**, and a column history has never seen stays blank. The cell the
   suggestion was picked FROM is the one exception — choosing an entry from
   that list is exactly a request to replace what is in it.
6. **"Empty" needed a rule per column, not one rule.** The wattage pair is the
   only place the row model can hold "unknown" (`null`), so there **0 is a real
   answer** and only a blank cell is empty. Everywhere else numeric there is no
   such distinction — an untouched cell reads as 0 — so 0 is what "not filled
   in" looks like, which is what today's labour/material rule already said and
   what recycling, misc and markup need too, or they could never be filled at
   all and learning them would be pointless.
7. **Say what happened.** The filled cells are outlined for three seconds
   (sky, deliberately not the amber a *staged* Lumen change uses — one is a
   value that IS now in the cell, the other is only proposed) and the toast
   reads `Filled 10 cells from QA ASA Tower (Mar 2026)`, lists the columns by
   their names **on this sheet**, and carries an Undo. Undo restores **exactly
   those cells** from a snapshot rather than the whole row, because the
   estimator may have typed elsewhere in the meantime. One fixed toast id, so a
   second accept replaces the first — two Undo buttons would be two offers that
   look interchangeable and are not. The evidence line on the suggestion itself
   is untouched.
8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — exactly the
   pre-existing baseline, none in any new or changed file, `bunx biome check`
   clean on every new file and back to the single baseline dropzone
   `noStaticElementInteractions` warning on `new-quote.tsx`, `bun run test`
   **1164/1164** (was 1122; **+42**: `sheetSuggestionFill.test.ts` (21) for the
   matching and empty rules, `fixtureSuggestionAggregation.test.ts` (16) for
   what history teaches, and 5 more in `fixtureLibrary.test.ts` — which was
   also moved onto the new value shape).
   **Browser-verified end to end** (playwright-core from the npx cache,
   `chromiumSandbox: false`, Chrome's own binary; auth by inserting a
   `user_sessions` row and setting the `il-app-session` cookie), 22 checks, all
   passing: with two seeded past lines teaching a "Zone" (text) and a "Fixtures
   per run" (number) column, picking the suggestion on a row that had **only a
   description typed** filled labour 30, material 48, **96 → 40 W**, recycling
   $2, markup 20%, the retrofit, Zone "North Wing" and Fixtures per run 5 —
   while **Circuit**, a column that sheet has and history has never seen,
   stayed blank, and Qty was untouched. The toast read `Filled 10 cells from QA
   ASA Tower (Mar 2026)` and exactly 10 cells were outlined. Undo returned the
   row **byte-identical to a snapshot taken before the accept**. On a row where
   labour was already 45 it stayed 45, everything else still filled, and the
   toast said 9. Zero page errors. All QA rows (project, quote, line items,
   draft, member, session) were deleted afterwards — the workspace is back to
   its 1 real project, 4 line items and 2 real members.
   **Testing note**: an empty custom **number** cell renders as `0`, not `""`
   (a role-less column is not nullable, so `parseNumericCell("")` is what gets
   displayed) — asserting `""` there fails against correct behaviour. Compare a
   restored row against a snapshot of the real thing, not against what you
   assume a blank looks like.

### Five defects in the write path — QA of the single-source-of-truth work

All five are the same shape: something writing project state outside the one
sheet write path, or that path not defending itself.

1. **Project details edited on the quote were reverted by the next sheet
   write.** `saveEdit` wrote name, customer, address, city and state straight
   to `projects` under a comment saying the sheet did not own them. It does —
   all five are `SHEET_FIELDS`, and `projectColumnsFromSheet` rewrites those
   columns from the snapshot on **every** sheet write, so a rename on the
   quote came undone the moment any line changed or any Lumen change was
   approved, and the form went on showing and re-saving the old values. They
   now go out as `set_sheet_field` ops in the **same**
   `applySheetOpsFromClient` call as the line ops — one save, one revision,
   one audit entry — and only when they differ, so a save that changed
   nothing still writes nothing. `updateProject` keeps only the six fields
   with no sheet representation: `contactPerson`, `contactEmail`,
   `buildingType`, `utilityCompany`, `scope`, `marginTargetPct`. It is the
   app's only `updateProject` caller, audited.

2. **`updateProject` was an open side door.** It spread a client-supplied
   `Partial<NewProject>` into `.set()` — the same pattern removed from line
   items — so any editor could overwrite `intake_snapshot`, `sheet_revision`,
   `projected_revision`, `reference_code` or any sheet-derived column. The
   input type is now an explicit six-field record and everything else is
   refused **by name** ("`<field>` is owned by the costing sheet — change it
   on the form or through a sheet op"). The whole call is refused rather than
   its allowed half written, or a rejected rename would look like it worked.

3. **Concurrent writes lost one of them.** The snapshot write was
   `WHERE id = $id` with no revision check, so two overlapping writers both
   read N and both wrote N+1 — quote save vs. Lumen approval, two users, two
   tabs, and the window between the form's `baseRevision` check and its own
   write. It is a compare-and-swap now
   (`… AND sheet_revision = $N RETURNING id`). A losing **op-based** call
   reloads the sheet and re-applies the same ops, up to three attempts, then
   fails with "Too many simultaneous changes"; ops are field-level, so
   re-applying them to newer state is correct — that is what describing edits
   as operations buys. A losing **whole-sheet replace** (the form) raises
   `SheetChangedError`, which is also what closes the pre-check/write gap.
   `ensureSheetIdentity`'s two revision writes use the same swap and simply
   re-read when they lose — another request has already reconciled. Only the
   winner projects, recomputes and writes the audit row.

4. **Audit identity came from the browser.** `applySheetOpsFromClient`,
   `applyAllProposals`, `writeManualAuditLog` and the form's rebuild all took
   `userName` from the request body. That name is also what the next person
   reads in "Changed on the quote by <name>" when their save is refused, so a
   client choosing it can pin its own edit on a colleague. It comes from the
   session now — the `requireQuoteEdit` access lookup that granted permission
   to be there. The parameter is still **accepted and ignored**, marked
   deprecated, so a tab left open across the release does not error.

5. **Additional-item ids were not persisted.** `projects.additional_items`
   was written as `{label, amount, notes}`, so anything rebuilding the sheet
   from those columns invented `item-stored-<index>` ids that no line's
   `sheet_row_id` (`additional:<id>`) matched. The id is written now, and
   `reconstructIntakeSnapshot` uses a stored one when present — the
   positional fallback survives only for rows written before this.

**Testing note — how the concurrency defect is covered.** It is about
ordering, so a mocked `db.update` cannot see it: the row has to really be
matched on `sheet_revision` and the loser really has to come back empty.
`src/services/db/__tests__/fakeDb.ts` is a small in-memory store that answers
the slice of the query builder this path uses, with the operators replaced via
`vi.mock("drizzle-orm", …)` (`fakeSql.ts`) so `where` clauses can be evaluated
against real rows. It uses the **real** schema, so a column rename breaks the
tests rather than being papered over. Two things worth knowing: the overlap is
made exact with a `beforeUpdate` hook rather than left to whichever `await`
interleaves first (that is a coin toss, not a test); and the mocked
`@/lib/db` must be imported once at the top of the file, because two
concurrent first-time dynamic imports race past vitest's mock and load the
real module, which throws on a server-only env var.

**Not browser-verified**: Chromium cannot launch as root in this session.
Covered instead by `bun run build` ✓, `bunx tsc --noEmit` (only the
pre-existing `src/server/db/status.ts` error, which is a file this work does
not touch), `bun run check` ✓ clean, and `bun run test` **1263/1263**
(+99: `sheetWriteConcurrency`, `projectWriteGuard`, `auditIdentity`,
`sheetProjectFields`). The concurrency suite was confirmed **non-vacuous** by
reverting the compare-and-swap to `WHERE id = $id` and watching three of its
six tests fail.

### One authentication layer: the AiSquared workspace — Team and Roles removed

Asked for directly: *"get rid of the authentication layer we built. The basic
one of app.squared.ai, where workspace members can log into the app, is the
only authentication layer required. Get rid of Teams CRUD and Roles CRUD."*

1. **What was there, and why removing it is a simplification rather than a
   loss.** The app had grown its own parallel auth: scrypt password hashes on
   `app_users`, a `user_sessions` row per browser behind an `il-app-session`
   cookie, self-service `access_requests`, admin-set passwords, a
   `/forgot-password` page, and a `team_roles` table whose ten permissions
   gated ~40 server functions and ~15 controls. All of it existed to answer a
   question the workspace already answers — **may this person use this app?**
   Two systems answering one question is how the UI and the server end up
   disagreeing, which is exactly what the "I got logged out at random" and
   "the button is there but it refuses" reports were.
   Now: the platform issues a token, it lives in `ais-auth-cookie`, and
   holding a valid one *is* access. Membership is managed where accounts are
   managed.

2. **`@/server/viewer` is the whole model.** `getViewerIdentity()` (never
   throws) and `requireViewer(action?)`. Every `requirePermission(…)`,
   `requireQuoteEdit(…)` and `requireTeamManage(…)` call became
   `requireViewer(…)` — around forty of them. The gate is kept, narrowed to
   one question, for two reasons that survive the simplification: **a server
   function is reachable without the button**, and the audit log, drafts and
   staged changes are attributed to a person whose name must come from the
   request's own cookie rather than from anything the client sent.
   **A cookie we hold whose owner the platform won't name is still
   authenticated, with an unknown identity** — treating a brief platform
   outage as "signed out" is the bug that used to eject people mid-session.

3. **The route guard is `getAuthState()` from `/base`, and it fails open.**
   `__root.tsx` no longer resolves a roster; it asks whether the request
   carries the workspace token. A failed *call* lets the navigation through on
   purpose: the page's own server functions re-check, and throwing somebody
   out on an inconclusive answer is worse than a page that then refuses a
   write. `@/lib/authGateCache` is gone with the two-gate model that needed
   it. `/iframe-auth` is unchanged and now sets the only cookie there is.

4. **Deleted, not deprecated** (29 modules): `@/server/{appAccess,appSession,
   password,platformLogin,platformPassword,resetLimiters,teamAccess,
   teamMembers,inviteEmail}`, `@/lib/{teamPermissions,teamRoster,
   passwordRules,rateLimit,authGateCache}`, `@/services/db/{appAuthService,
   teamService,accessRequestService,passwordResetService}`,
   `@/components/{permission-gate,password-strength-meter,request-access-form,
   forgot-password-form,team/*}`, the `/team`, `/roles`, `/request-access` and
   `/forgot-password` routes, and the `team` tRPC router. Migration
   `0033_opposite_turbo.sql` drops `app_users`, `team_roles`, `user_sessions`
   and `access_requests`. **No data worth keeping was in them**: passwords are
   hashes of credentials that are now the workspace's, and role rows described
   a model that no longer exists. Every ownership column that attributes work
   to a person (`created_by`, `owner_key`, `user_name`, `estimator_email`, …)
   is untouched — those are plain text and were never foreign keys.

5. **Drafts are shared now, and that is a product change, not a side effect.**
   Visibility used to be private-with-an-admin-exception, which needed a roles
   table to express. Every workspace member sees every draft, so a job started
   by one estimator can be picked up by whoever is running the desk;
   `ownerKey`/`ownerName` are still recorded and shown on each row, as
   attribution rather than a boundary. `deleteDraft` lost its "it's mine"
   check and gained `requireViewer` — **caught by `actionGates.test.ts`, not
   by review**, which is the point of that test.

6. **The one narrower gate that stays: `/prompt-configs`.** Those prompts
   carry pricing rules, wattage tables and the company's estimating logic, are
   maintained by AiSquared rather than by the workspace, and fail closed on
   any error. Its workspace-admin branch went with the roles it resolved
   against, so it is `@aisquared.ai` only again.

7. **`actionGates.test.ts` was rewritten rather than deleted.** It still
   enforces "every mutating server function carries an access check or is
   listed with a written reason", with `requireViewer` as the check, and it
   gained a guard that fails if `requirePermission` / `requireQuoteEdit` /
   `getViewerAccess` ever reappear — a second, invisible access model
   resolving against tables that no longer exist is the regression worth
   catching. The permission-matrix half is gone with the matrix. Deleted with
   their subjects: `teamAccess`, `appAuth`, `password`, `platformPassword`,
   `teamPermissions`, `teamRoster`, `passwordRules`, `rateLimit`,
   `accessRequestCopy`, `permission-gate`, `sign-in-form`, `team`, `roles`.

8. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (the
   four tables confirmed gone, the remaining 15 intact), `bun run build` ✓,
   `bunx tsc --noEmit` ✓ (no `src/` errors outside the pre-existing
   `server/db/status.ts` one), `bun run check` ✓ clean, `bun run test`
   **1070/1070**. Against the running dev server: `/` with no cookie redirects
   to `/sign-in?redirect=%2F`; `/sign-in` renders the workspace form with no
   request-access or forgot-password links; with a cookie `/`, `/drafts`,
   `/audits`, `/approvals`, `/settings`, `/new-quote` and `/profile` all
   render 200 with the sidebar showing every entry and no Team or Roles; and
   `/team`, `/roles`, `/request-access`, `/forgot-password` are 404.
   **Not browser-verified**: Chromium cannot launch as root in this session,
   so the sign-in round trip against the live platform needs a check on a
   deployed environment — the request it makes is the base `auth.signIn`
   procedure, unchanged.

### Captions are built from the figures they sit under — the incentive split

Reported as two rows describing themselves incorrectly: the incentive row
printed "5.6 kW reduced × $0.86/W" over **$9,296.00** while describing only
$4,816.00 of it, and "Made-in-IL Bonus — 10% of incentive — $481.60" sat under
that same $9,296.00 while being 10% of the $4,816.00. Both figures were right;
the words beside them were not, and a reviewer had already concluded the quote
was broken.

1. **The figure and the sentence were built in two different modules, so they
   could not agree by construction.** `buildSummaryFinance` pushed
   `{key, label, value}` rows with no field for a caption, while the renderer
   at `quote.$projectId.tsx` assembled
   `` `${fmtKw(summary.wattsReduced)} reduced × $${rate}/W` `` itself. The row
   showed `wattIncentive + manualIncentive`; the sentence described the watt
   half. The same split-brain was in four more captions — the load-reduction
   %, the two energy rates and `Deposit (30%)`.

2. **It started in the type documentation**, which is why the comments were
   fixed as part of this: `QuoteSummary.incentive` was commented
   "wattsReduced × incentivePerWatt" when it is `wattIncentive +
   manualIncentive`; `QuoteSummary.bonus` "incentive × madeInIllinoisBonusPct"
   when it is `wattIncentive × pct`; and `FixtureCalc.pricePerFixture`
   "laborCostPer + materialSellPer + recyclingCostPer", missing `miscCostPer`
   and not mentioning that `unitPriceOverride` replaces the whole sum.

3. **The row carries its own caption.** `SummaryFinanceRow.note` is built in
   `buildSummaryFinance`, in the same function and from the same numbers as
   the `value` above it; the three renderers print it. `buildEnergyStats` does
   the same for the four energy cards, which the screen and the PDF had each
   hand-written twice over (and had already diverged on — the PDF replaced the
   load-reduction caption with the wattage caveat, the screen printed both).
   **Never assemble a caption in a renderer.**

4. **`computeQuote` stopped collapsing the components.** `wattIncentive` and
   `manualIncentive` were locals; both are on `QuoteSummary` now, plus
   `manualIncentiveRates` (rate → fixtures) so the caption can state the
   products it is actually made of rather than an average that only looks
   right. `incentive`, `bonus`, `net` and `deposit` are unchanged and
   **`pricing.test.ts` passes untouched**.

5. **Captions are in watts, not kW.** "5.6 kW × $0.86/W" reads as $4.82 to
   anyone who checks it — which is how this was caught. Rates print with up to
   4 decimals (padded to 2, so "$0.80/W" is unchanged) because `toFixed(2)` on
   a $0.865/W rate states a multiplication that doesn't produce the figure.

6. **Two rows, each suppressed at its own zero** — the Materials rule.
   `showManualIncentive` in `@/lib/summaryOptions` (default **shown**, in the
   customizer, both presets, renameable, reachable by Lumen via
   `summaryKeys`). **It is deliberately not gated on `isTurnkey`**:
   `computeQuote` does not zero a per-fixture rebate for a labor-only job, so
   `net` deducts it and a hidden row would leave the summary not adding up.
   The bonus caption names the utility row **as that quote prints it**
   ("10% of the ComEd Incentive"), so a rename can't strand it — and it can
   never claim to be a percentage of the total. The deposit's "(30%)" moved
   out of the label into a caption that also says what it is 30% *of*.

7. **Testing note — the caption is checked as printed.** `summaryRows.test.ts`
   parses the numbers out of each row's `note` and evaluates them against that
   row's own `amount` (percentage captions name a figure they don't print, so
   the test supplies the referent). Comparing against a parallel structure
   would not catch the failure this fixes, which is a *sentence* describing
   something other than the number beside it. Rounding is real and is not
   asserted away: the load-reduction caption shows a rounded percentage while
   nothing is calculated from it.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean,
   `bun run test` **1084/1084** (+21 in `summaryRows.test.ts`, covering the
   two rows summing to `summary.incentive`, each note's arithmetic evaluating
   to its own row's value, a labor-only job with a per-fixture rebate and no
   wattage, multi-rate captions, and a stored presentation with
   `showManualIncentive` absent reading as shown).
   **Verified in Chrome against a seeded Q-00012** (`playwright-core`,
   `chromiumSandbox: false`, Chrome's own binary — the MCP browser can't
   launch as root): the quote document and the Proposal Summary both print
   `5,600 W reduced × $0.86/W ($4,816.00)` / `$44.80 × 100 fixtures
   ($4,480.00)` / `10% of the ComEd Incentive ($481.60)`, summing to
   $9,296.00 + $481.60 with **net $42,322.40 unchanged**, and no page errors.
   **Both PDFs were downloaded and their bytes searched** — all three rows,
   all three captions and the net present in each. The seeded project was
   deleted afterwards (back to the workspace's two real projects).

### Rows that add up — components, subtotal, and the calc a row belongs to

Three shapes of one defect, all live at once: a fixture row printing a subset
of the terms beside the total of all of them, the cost lines not summing to
the subtotal, and (found while fixing those) a row picking up another row's
calculation entirely.

1. **`FixtureCalc` now carries every term.** It exposed `materialSellPer`,
   `pricePerFixture`, `lineTotal`; it adds `materialCostPer`,
   `lineMarkupFactor`, `laborCostPer`, `recyclingCostPer`, `miscCostPer`,
   `standardPricePerFixture` and `hasOverride`. All were already locals in the
   per-line pass — this is exposure, not calculation. The table was printing
   labor + material **cost** + recycling next to a total that also contained
   the markup, the misc charge, or a sheet-supplied price:
   `$60.00 + $80.00 + $2.00 = $159.00`.

2. **The fixture table follows the formula.** Qty · Labor/ea · Material
   cost/ea · Material sell/ea · Recycling/ea · Misc/ea · Line Total, with the
   two material columns still behind `isTurnkey`. Material sell is read-only
   (it is cost × the sheet's markup; editing it here would have to back-solve
   one of the two) and its header hint names the markup(s) this quote uses.
   **Misc/ea is editable and goes through `sheetOpsForEdits`** like every
   other cell — `miscCostPer` was already in `QUOTE_FIELD_TO_ROW_FIELD`, so it
   is one entry in `FIXTURE_FIELDS`, not a new write path.

3. **`@/lib/lineBreakdown` is pure and unit-tested**, not a helper in the
   route: it is the text that tells an estimator the row adds up, so it has to
   be checkable without a browser. `lineTotalBreakdown` lists the terms, the
   price per fixture and `× qty`; for an overridden line it instead says
   "Priced by a formula on the costing sheet: $127.50 per fixture (standard
   calculation: $116.92)" and the row is starred in the table and the PDF.

4. **Rounding is admitted, not hidden.** A per-unit figure prints to the cent
   while the total is computed from the unrounded one — 15% on $138.52 is
   $159.298, shown $159.30, three cents over 13 fixtures. An estimator with a
   calculator gets a different answer, which is the same complaint in
   miniature, so `roundingShows()` decides and both the tooltip and the PDF
   footnote say so. **One function decides it for both surfaces**; the first
   version of this inlined the rule in the PDF, which is precisely the
   duplication being removed.

5. **Two more finance rows**, `showMisc` and `showSheetAdjustment` (registered
   in `summaryOptions.ts` like any other row, shown only when non-zero —
   **`!== 0`, not `> 0`**: a rewritten formula can price a line *below* the
   standard calculation). `subtotal` is
   `materials + labor + misc + unitPriceAdjustment + equipmentAndRecycling`
   and only three of those had rows, so Q-00012 printed
   $9,200 + $6,000 + $36,400 above a subtotal of $52,100. Every cost row also
   carries `amount`, so a test reads the figure the row renders.

6. **`withLineCalcs()` — a real bug found while reading.** `lineCalcs` is
   parallel to the *items* array, and both tables filtered the items first and
   then indexed it by the filtered position (`lineCalcs[i]` for fixtures,
   `lineCalcs[fixtureCount + i]` for equipment). That is correct only while
   every fixture precedes every equipment line. **With one equipment row
   between two fixtures the second fixture printed $0.00** — reproduced before
   fixing. Pair first, filter second, and the question cannot be got wrong.
   The PDF had the same bug plus a worse one: it re-added labor + material
   **cost** + recycling and called that the line total, so it could print a
   different figure from the screen for the same line. It uses the calc now.

7. **The PDF prints the components that sum.** All eight columns measure
   142mm of the 182mm printable width, so they do not fit; the six that make
   the row self-checking do (99mm, leaving the descriptions the space they
   have today). Material is shown at **sell** price — the cost column is the
   one that is not part of the sum, so it is the one dropped — with a footnote
   stating that, the formula `labor + material + recycling + misc =
   price per fixture, × qty = line total`, and the starred-row and rounding
   caveats when they apply.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean,
   `bun run test` **1125/1125** (+41 in the new `rowsAddUp.test.ts`), and
   `pricing.test.ts` passes **untouched** — no arithmetic moved.
   The guard test is driven from `computeQuote` output, never hand-written
   figures, across plain / global markup + misc / line-level markup /
   sheet override / labor-only / zero markup / equipment-between-fixtures /
   everything-at-once, in both models: for every fixture row the printed
   components produce that row's price and `× qty` its total, and the finance
   rows produce the subtotal and then the net.
   **Browser-verified** against all three reported shapes (`playwright-core`,
   `chromiumSandbox: false`, Chrome's own binary): each row's printed
   components reproduce its own total, each quote's cost lines reproduce its
   subtotal ($17,400 / $3,197.58 / $14,900), the override row is starred, and
   the PDF's header lays out with zero text ops past the right margin. Test
   projects deleted afterwards.

### "Margin %" was a markup, and a credit that was charging the customer

Two reports, both of a figure whose words and maths disagree.

**1. The margin/markup figure — decided as MARKUP, and here is why.**
`marginPct = (materials − materialCost) / materialCost` printed as "MARGIN %",
so Q-00012 showed 15.0% where the material margin is 13.0% ($1,200 on $9,200).
The instruction was to decide with the customer; the customer was not
reachable, so the decision was made from what the system already does, and it
is stated here so it can be overturned cheaply.

- **Saying "margin"**: the label, `QUOTE_HELP.marginPct` ("as a percentage of
  the material price"), `QUOTE_HELP.marginTarget`, the column name, and the
  analyser's headline.
- **Saying "markup"**: the formula; `quoteAnalyzer`'s
  `summary.marginPct ?? markupPct`, which uses the configured markup as a
  drop-in for it; its gap, priced as `materialCost × Δ`, which is only
  dimensionally right for a markup; and its remedy — *"Increase
  materialMarkupPct to targetPct in Settings"* — which is only true if the
  target IS a markup.

The maths is coherent across two modules and the words are the outlier, so
**the words moved**: `QuoteSummary.marginPct` → `markupPct`, the panel reads
"Material markup %" / "Markup target", and both help texts were rewritten
(including the relationship, since that is the thing people confuse: *a 15%
markup keeps 13.0% of the material price*). The dollar figure stays "Material
margin" — margin and markup are the same number of dollars.

**Nothing moved numerically**, which is the other half of the argument:
changing the maths would have re-flagged every quote with a stored target
(15% markup vs a 13% margin against the same 20% number), made the analyser's
remedy wrong, and needed a data migration. The rename cannot.

**`margin_target_pct` keeps its name**, documented at the schema. It is a DB
column, a `set_project_field` op field, and may be sitting inside a staged op
in `quote_pending_changes` — renaming reaches all three and buys nothing a
customer sees.

**If the customer does mean margin on the sale price**: it is
`margin / materials` (equivalently `markupPct / (1 + markupPct)`), the
analyser's gap and remedy both need re-deriving, and every stored target
becomes stricter and must be migrated by `t → t / (1 + t)`. The worked-example
test in `pricing.test.ts` is written to be the first thing that fails.

**2. A credit that is charging the customer** (`sheetInsights`). Q-00004
carries "Utility incentive/bonus eligible (by 9/30/25)" at **+$24,349.65**
while its incentive row reads "—" — the rebate is being billed to the
customer. Any budget or additional item whose label matches
`/incentive|rebate|discount|credit|deduction/i` with an amount **> 0** now
raises a `warning`: *"… is a charge, not a credit / … adds $24,349.65 to the
customer's total. Did you mean −$24,349.65?"*. Budget labels are fixed, so
the words are looked for in the label **and** the note — which is exactly the
text the quote prints beside the amount. **The sign is never flipped**: a
positive rebate line is occasionally right, and silently negating somebody's
figure is a worse failure than printing it, so it asks. A test asserts the
payload is byte-identical after the call.

**Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the pre-existing
`src/server/db/status.ts` error, `bun run check` ✓ clean, `bun run test`
**1135/1135** (+10: 3 worked-example markup tests in `pricing.test.ts`,
7 in `sheetInsights.test.ts` covering the real Q-00004 row, every trigger
word, an already-negative credit, an ordinary charge, a budget note, several
offenders at once, and the no-mutation guarantee). **Browser-verified** on a
seeded quote with the reported material shape: the panel reads MATERIAL
MARGIN $1,200.00 · MATERIAL MARKUP % 15.0% · MARKUP TARGET 20.0% ⚠ Below
target, with no page errors. Test project deleted afterwards.

### Five printed fields with no input, and two inputs with no effect

**1. Contact, Email, Building type, Utility and Scope** printed in every
quote's Project Information block and were typed nowhere — the only way to
fill one in was to finish the project and edit the finished quote. They are
now on the New Project form, in their own "Customer details" block beside the
jobsite one, and carried through `DraftPayload` → `ProjectIntakePayload` →
both handlers. **`contactEmail` is the CUSTOMER's** and stays separate from
`quotes.estimatorEmail`, which is the letterhead contact; a test asserts they
are two fields.

- **They are project-level, and that is load-bearing.** None is in
  `SHEET_FIELDS`, so `projectColumnsFromSheet` never writes them and a sheet
  write cannot clobber them — but it also means the sheet write cannot CARRY
  them, so `updateProjectFromIntake` writes them itself.
- **Which needed a three-way merge, not a write.** The quote page edits the
  same five, and a quote-side edit does not bump `sheet_revision`, so the
  form's revision guard does not see it. Writing the form's copy would
  revert it. `changedProjectDetails` (pure, in `@/lib/projectDetails`, 6
  tests) uses the stored snapshot as the common ancestor and writes only
  what the FORM changed; unchanged in the form means the quote wins.
- **Two follow-ons found by testing it live, not by reading it.** The
  snapshot kept the form's stale copy while the column held the quote-side
  edit, so the form reopened disagreeing with the quote — the merge now runs
  BEFORE the sheet write and the snapshot stores the resolved value. And
  `getProjectIntake` now reads these five from the project row rather than
  the snapshot, the same rule attachments already follow: they are editable
  from two places, so the columns are the truth and the snapshot is only
  this form's memory.
- **The document reader's values are offered, never imposed**: `fillIfBlank`
  only fills a field nobody has typed in. `buildingType`, `utilityCompany`
  and `scope` were already being extracted and thrown away for want of an
  input — the comment at the old `new-quote.tsx:2386` said so.

**2. `incentiveAmount` and `incentiveProgramName` are disabled, deliberately.**
They are stored on `projects`, cloned, and offered to the chat — and read by
no calculation and printed nowhere (`incentiveAmount` appears zero times in
`@/lib/pricing`). A whole-job incentive could be a fallback when no per-watt
rate applies, an override of the calculated figure, or a cap on it, and those
are three different quotes, so **the rule needs the customer's answer before
anything is implemented**. Until then both inputs stay visible and inert with
an amber note pointing at the two rebates that do reach the quote (the $/watt
rate and the Incentive/fixture column): a field that silently discards input
is worse than no field, and deleting them would throw away values already
stored on real projects.

Both help texts were actively false — *"It is credited against the project
total on the quote"* and *"Shown on the quote so the customer can see"* — and
now say what is true, including what is still undecided. Same doc-drift class
as the incentive/bonus comments fixed earlier in this file.

**When the rule is decided**: implement it in `computeQuote`, never in a
renderer; report which rule fired (e.g. `incentiveSource: "watt" | "flat" |
"capped"`) so the incentive row's caption can state it; and let the programme
name reach the row through `summaryLabel` rather than replacing the hardcoded
label.

**Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the pre-existing
`src/server/db/status.ts` error, `bun run check` ✓ clean, `bun run test`
**1145/1145** (+10: `projectDetails.test.ts` — the fields exist on both
payloads, are NOT sheet fields, the two emails stay separate, and the six
merge cases including "quote-side edit survives an untouched form save" and a
snapshot saved before the fields existed). **Browser-verified end to end**:
all five inputs present, both incentive inputs present and `disabled` with
the note; filled the form, created the project, and the five printed in
Project Information; reopened the form and all five came back. Then the
merge, on a fresh project: opened the form, edited Utility to "Ameren
Illinois" on the QUOTE in another tab, saved the form without touching it —
Postgres shows `utility_company = "Ameren Illinois"` **and** the stored
snapshot agreeing, and the form reopens showing it. Test projects and drafts
deleted afterwards.

### A prefilled field the user could not delete

Reported as "I can't make some fields empty like estimator, estimator email —
if I make it empty from backspace, it reappears", with the whole form asked to
be checked.

1. **The cause, and it was only ever these two fields.** Estimator and
   Estimator email were prefilled from the signed-in user by two effects that
   **depended on the very fields they filled**:

   ```ts
   useEffect(() => {
     if (name && !estimatorName) setEstimatorName(name);
   }, [viewer, estimatorName, hydrating]);
   ```

   Backspace set the value to `""`, which changed a dependency, which re-ran
   the effect, which saw the field empty and typed the value straight back in.
   There was no keystroke sequence that could leave either field blank, and the
   input looked like it was ignoring input. Reproduced in the browser: with the
   fix reverted, thirty Backspaces on the email left
   `qa.person@exampl` — the refill racing the keystrokes.

2. **Fixed with a ref, not a longer condition.** Prefill now happens once per
   form, and the values are read through the functional form of `setState`
   (`setEstimatorName((current) => current || name)`) so the effect **never
   depends on the fields it writes**. It waits for auth to resolve rather than
   burning its one chance on an unresolved viewer.

3. **A form opened from a draft or a project is never prefilled at all** — the
   ref starts `true` for `?draft=` / `?project=`. Gating on `hydrating` alone
   looked sufficient and is not: clearing the field, letting auto-save store
   `""`, and reopening the form would type it back in, i.e. the same bug one
   step later. A saved form is the answer about these two fields, including
   when that answer is blank.

4. **The rest of the form was audited and is clean.** All 19 effects in
   `new-quote.tsx` were read: only these two had the pattern. `fillIfBlank` (the
   document reader) runs from an explicit user action, not an effect, and is
   correct. The save path already preserved blanks — `estimatorName.trim() ||
   null` — so nothing server-side was reinstating them. Note `blankSignature`
   deliberately takes these two from the current payload rather than overriding
   them, so clearing them on an otherwise-untouched form still counts as blank
   and does not create a draft.

5. **The guard is a source-reading test**
   (`_protected/__tests__/estimatorPrefill.test.ts`, 6 tests): no `useEffect`
   in the form may list `estimatorName` or `estimatorEmail` in its dependency
   array, the ref and its draft/project seeding must be present, and the save
   path must keep sending `|| null`. Source-reading because the defect is a
   dependency array inside a 6,000-line route component — and because the
   likeliest way to reintroduce it is "fixing" a lint warning about a
   dependency that looks unused. **Verified non-vacuous**: reinstating the
   dependency turns 4 of the 6 red.

**Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the pre-existing
`src/server/db/status.ts` error, `bunx biome check` clean on both changed files,
`bun run test` **1425/1425** (was 1419; +6). **Browser-verified** with the
viewer stubbed so the prefill actually fires (the sandbox's platform
`/users/me` is unreachable, so the real viewer has a null name and email and
would not exercise this at all — intercept `**/_serverFn/**`, match the
base64-decoded id on `viewerService`, and rewrite the two null nodes in the
real seroval payload into strings): the fields prefill, both clear with
Backspace and **stay** clear through unrelated edits and re-renders, a typed
name still sticks, seven other text fields clear too, and the blank values
survive an auto-save and a Continue from the Drafts page. Zero page errors.
The five QA drafts were deleted afterwards; the workspace's seven real drafts
were left untouched.

### Manager View — `_protected/manager.tsx`

One page answering "what is my team working on, what is stuck, and what is it
worth" without opening a quote. Audience is Todd and Scott, who do not open
the costing sheet.

1. **One server function**, `getManagerReport({from,to,estimator?,status?})`
   in `@/services/db/managerReportService`, returning one typed payload for
   the whole page. Not six endpoints: six would be six round trips, six
   loading states and six chances for the tiles and the table beneath them to
   be describing different moments — which on a page whose entire job is
   "these numbers agree" is a correctness problem, not a performance one.

2. **Money is the STORED `quotes.grandTotal`.** `recomputeTotals` refreshes it
   on every sheet write, so it is current, and it is the only way to add up a
   hundred quotes without re-pricing a hundred quotes. **Do not copy
   `getDashboardStats`' `computeQuote`-per-project pattern here.** The one
   place this file prices anything is the quality pass, which asks per-LINE
   questions no stored total can answer, and it goes through
   `computeQuote(items, effectivePricingSettings(settings, project), model)`
   like every other caller — never a third pricing path.

3. **All derivation is in the pure `@/lib/managerReport`** with 69 unit tests:
   the estimator key, medians, ageing buckets, expiring-vs-expired, the
   status rollup, the categorical colour rule, the first-run threshold, the
   formatters and `canSeeManagerView`. The route renders; it does not decide.
   If you are about to write a comparison in the route, it belongs in the lib.

4. **Identity is free text and the page says so.** There is no user table, so
   `estimatorKey(quote, project)` collapses `quotes.estimatorEmail` →
   `quotes.estimatorName` → `projects.createdBy` → the literal `"unassigned"`,
   lower-cased and trimmed. Email first because it is the only one of the
   three that is unique by construction — two Mikes share a name, not a
   mailbox. **Unassigned is a row, never a dropped one.** Where several
   spellings collapse onto one key the row shows "N spellings merged"; where
   two KEYS share a display name (one person whose quotes sometimes carry
   their email and sometimes only their name, or two real people called Mike)
   the row shows the key as a disambiguator. Both were added because a
   normalisation the reader cannot see is one they cannot check.
   **The grouping is a pure fold, not SQL** — writing that coalesce twice,
   once as a function and once as an expression, is how the table and the
   tile above it would start disagreeing about who owns what. The input is
   one compact row per project (no line items, no pricing), so it is a pass
   over tens of rows. Everything else — the activity histogram, approvals,
   drafts, per-quote last activity — is `count()`/`sum()`/`groupBy` in SQL.

5. **Colour means exactly one thing per page.** Project statuses are WORKFLOW
   STAGES and take the new categorical ramp (`--cat-1..6`) in a fixed order
   bound to the entity, so filtering an estimator out never repaints the
   others. The status palette (`--status-good/warning/serious/critical`,
   added to `styles.css` with deliberate dark-mode values from the same
   ramps) is reserved for the attention flags in the tiles, the ageing column
   and Quality and risk. Every use is paired with an icon AND a word — the
   two coloured tiles read "Waiting" and "2 expired" in text.

6. **Every chart has a table view behind a toggle** (`ChartFrame`), one
   y-axis, a hover tooltip, thin marks, a recessive grid and axis text in an
   ink token. A legend only where there are 2+ series; the single-series
   cycle-time line is direct-labelled at the last point only. The estimator
   chart is horizontal bars because the categories are long names — never a
   pie, since comparing angles is exactly the comparison the question makes
   hardest.

7. **Drill-through extends the EXISTING projects list** rather than building a
   second one: `/` now takes `estimator`, `status`, `flag` and `ids` search
   params and shows a "Filtered from Manager View" banner with the count.
   Quality findings pass `ids` (the project ids the server actually counted)
   so the list cannot show a different number from the card that was clicked;
   `flag` only labels the banner. `getDashboardStats` gained `estimatorKey`
   per project, imported from the same lib for the same anti-drift reason.

8. **Below `MIN_PROJECTS_FOR_TRENDS` (5) the time series are suppressed** with
   a line saying why, and the tables still render. A median line drawn from
   two quotes looks like a trend and is not one.

9. **Read-only.** No status changes, no reassigning, no approving — a second
   place to approve a quote is a second place for the approval rules to be
   slightly different. The drill-through is how you get to where those live.

10. **Indexes** (migration `0035_melted_northstar.sql`): `quotes(sent_at)` and
    `quotes(valid_until)` are PARTIAL (`where … is not null`) because both
    columns are mostly null and a full index would be mostly dead entries;
    plus `approvals(status, created_at)` and two on `quote_audit_log`, which
    is the largest table in the workspace.

11. **A real off-by-one, caught by a unit test**: `classifyExpiry` compared a
    `date` column against the current instant, so a quote "valid until the
    10th" read as expired from 00:01 on the 10th — a day of pipeline written
    off every afternoon. Both sides are whole UTC days now (`startOfUtcDay`).
    A second defect was caught only in the browser: two estimator rows both
    rendering "Shubham" (see 4).

12. **The gap, stated rather than faked**: `quotes.status` ends at `sent` and
    nothing records whether the customer accepted, declined or went quiet, so
    this page **cannot** show a hit rate, won value or why work is lost. It
    does not guess. `docs/proposal-quote-outcome.md` is the proposal to Todd
    for `quotes.outcome` / `outcome_reason` / `decided_at` and what the page
    gains with them.

13. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
    pre-existing `src/server/db/status.ts` / base / `ve.vite.config.ts`
    errors, none in a new or changed file; `bun run check` clean on all 17
    new and changed files; `bun run test` **1274/1274** (+69 in
    `managerReport.test.ts`). `db:generate` + `db:migrate` + `db:status` ✓.
    **Browser-verified against the live workspace** (playwright-core with
    `chromiumSandbox: false` and Chrome's own binary — the MCP browser cannot
    launch as root; auth via the `ais-auth-cookie`): on the real two-project
    data the four tiles matched a hand-written SQL count exactly
    ($221,616 open / 0 sent / 0 pending / 0 expiring) and the trend sections
    correctly suppressed themselves at 2 projects. Then **eight throwaway
    projects** were seeded to exercise the rest, and every figure was checked
    against hand-written SQL: open pipeline $281,317 over 6 projects, sent 2 /
    $93,600, 1 approval pending 9 days, 2 expiring ($12,601) and 2 already
    expired ($29,500) counted separately, pipeline total $374,917 over 8.
    **Every estimator's open value summed to the open-pipeline tile**
    (220,016 + 34,600 + 21,700 + 5,000 = 281,316). "2 spellings merged"
    appeared on the merged row and the two same-named rows were disambiguated
    by key. Clicking an estimator bar landed on `/?estimator=…` with **the
    same count** the row showed; clicking the "Awaiting approval" bar landed
    on `?status=flagged` with 1 project; a quality card landed on
    `?flag=credit-as-charge&ids=74,86` with 2 projects, matching its count.
    A 2019 date range rendered the empty state — **0 chart surfaces, no NaN
    or Infinity, no zero-to-zero axis** (the pipeline chart needed a fix to
    treat all-empty stages as empty). Measured: no horizontal overflow at
    1024/1280/1440/1920, axis text in `--muted-foreground` rather than a
    series colour, the activity stack carrying a 2px `--card` stroke between
    segments, and the dark-mode tokens resolving to their own values.
    **All eight seeded projects, their quotes, line items, approvals, audit
    rows and the draft were deleted afterwards** — the workspace is back to
    its two real projects, 39 line items, 0 approvals, 0 drafts and 1 audit
    row, verified against a snapshot taken before the run.

14. **A reading path that needs neither colour nor a mouse** (follow-up:
    "the four charts can only be read by hovering"). Three of the five
    requested pieces already shipped with the page — the Chart/Table toggle,
    the table view using `formatUsd`/`formatUsdCompact`/`formatDays`, and the
    activity stack's 2px surface gap. What was genuinely missing:
    - **Totals rows** (`ChartFrameColumn.total`, given all the rows rather
      than a list of formatted cells, so a total is computed from the same
      numbers the chart plots and never by re-parsing strings). Added to
      estimator value, both pipeline charts, and — because a stacked bar's
      height IS a total — activity. **Deliberately NOT the cycle-time
      chart**: summing twelve monthly medians produces a figure about
      nothing and invites somebody to divide it by twelve and believe the
      answer. A column with no `total` renders blank rather than 0, because
      an empty cell says "this does not add up" and a 0 says "it adds up to
      nothing".
    - **`role="img"` with a data-built `aria-label`** on every plot
      (`buildPlotLabel`, 8 unit tests). Without it a screen reader walks
      several hundred unlabelled `<path>`/`<text>` nodes — recharts emits one
      per axis tick — which is an obstacle, not a reading path. Capped at
      five rows in plot order plus "and N others"; `describeRow` may return
      `null` for a row not worth naming, which is still counted in the tail.
      That last part is not a nicety: the activity label first read "Jun 29
      none, Jul 6 none, Jul 13 none…" and the weeks that had activity fell
      off the end. The label is rebuilt from the rows on every render, so
      filtering an estimator out takes them out of the label with their bar.
    - **A visually-hidden copy of the table right after each plot**, so
      reaching the numbers never depends on finding and operating the
      toggle. It must sit OUTSIDE the `role="img"` element — anything inside
      one is hidden from the accessibility tree. `DataTable` is one
      component rendered in both places so the two cannot diverge; the
      hidden copy gets a `<caption>`, and the first cell of every row is
      `scope="row"` so a reader hears "Scott Bell, open value, $21,700"
      rather than a bare number.
    - **Legend shapes** on the activity chart (square/circle/triangle/
      diamond via a local `SourceLegend`, replacing `ChartLegendContent`'s
      four identical swatches). **Stated honestly in the file**: a shape in
      the legend helps identify the ENTRIES and does not let anybody read a
      stack of rectangles without colour. What does that is the 2px gap, the
      fixed source order, and the table.
    - **A real defect found by reading the extracted text**, not by looking:
      the estimator name and its disambiguating key were separated only by a
      margin, so read aloud or copied out they ran together as
      `Shubhamshubhamc_x@aisquared.ai`. Both the table and the chart's
      column now emit a literal `{" "}`. Worth remembering — a margin is not
      a space, and `innerText` is a better a11y smoke test than a screenshot.
    - No query, figure or palette was touched. `getManagerReport` is byte-
      identical.
15. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` **0 errors outside
    the pre-existing base/`status.ts`/`ve.vite.config.ts` baseline**,
    `bun run check` clean across all 291 files, `bun run test`
    **1282/1282** (+8 in the new `components/manager/__tests__/
    chart-frame.test.ts`). **Browser-verified** (playwright-core,
    `chromiumSandbox: false`, Chrome's own binary): all five plots carry a
    sensible label — e.g. *"Open value by estimator: Shubham
    (shubhamc_x@aisquared.ai) $220,016, Shubham (shubham) $34,600, Scott Bell
    $21,700, Todd Marks $5,000, Unassigned $0."* and, with one estimator
    selected, *"Open value by estimator: Scott Bell $21,700."* Five `.sr-only`
    tables render after their plots inside a **measured 1×1, absolutely
    positioned, overflow-hidden** wrapper, each with a caption. Totals
    checked against the page: estimator **$281,317** (equals the Open
    pipeline tile), pipeline **8 / $374,917**, activity **6+7+6+6 = 25**
    (equals the header's "25 change-sets"), cycle time correctly has no
    `<tfoot>`. Four distinct legend `<path>` shapes with `fill` from the
    series colour and a `--card` edge; stack segments still `stroke:
    oklch(1 0 0)` at `2px`. **Keyboard only**: Tab reaches the first Table
    toggle (37 hops, after the sidebar and filters), Enter flips
    `aria-pressed` false→true and renders the visible table, focus stays on
    the toggle, Space toggles too, `aria-controls` resolves to a real
    element, and the hidden duplicate correctly disappears for the chart now
    showing its table. Zero page errors throughout. Seeded QA data was
    removed afterwards — the workspace is back to its two real projects, 39
    line items, 0 approvals, 0 drafts and 1 audit row.

16. **Quote outcomes — what the customer did** (Todd approved
    `docs/proposal-quote-outcome.md`; that file now carries a "built" note
    and records the two things that changed between proposing and building).
    - **Three columns on `quotes`** (migration `0036_many_sinister_six.sql`):
      `outcome` (`won` | `lost` | `no_decision`, nullable), `outcome_reason`
      (free text), `decided_at`, plus a partial index on `decided_at`.
      **`status` was deliberately NOT extended.** `status` is where a quote
      is in OUR process; `outcome` is what happened after it left. They move
      at different times — a sent quote stays sent forever while its outcome
      arrives weeks later — so one column cannot express "sent and still
      undecided", which is the most common state a quote is in.
      **Null ≠ `"no_decision"`**: null means nobody has said, `no_decision`
      means somebody checked and the customer went quiet. Conflating them
      would force "went quiet" to be recorded as a loss and make every loss
      reason useless.
    - **`cloneProjectRules` resets all three**, and the guard test insisted.
      Inheriting an outcome would count the same win twice in the win rate
      every time somebody started the next job from the last one — which,
      for a job you won, is exactly when they would.
    - **`recordQuoteOutcome` (`@/services/db/quoteOutcomeService`) writes
      three columns and an audit row, and nothing else.** Not routed through
      `applySheetOpsToProject` on purpose: that would take a version
      snapshot, re-project every line item and bump `sheet_revision`, so
      marking a quote won would make the estimator's next form save fail as
      "changed by somebody else" — and would put "recorded outcome" in a
      history that is about money. `source: "manual"`, user resolved from
      the session (never the body). **Refuses an outcome on an unsent quote**
      rather than accepting and ignoring it.
      **`decided_at` moves only when the ANSWER changes** — correcting a typo
      in the reason is not a new decision, and re-stamping would silently
      move a win into a different reporting period.
    - **Reason vocabulary**: `LOSS_REASONS` (price / timing / competitor /
      cancelled / no response) in `@/lib/managerReport`, stored in the one
      free-text column as `"<Label>"` or `"<Label> — <note>"`. That
      convention is owned by `composeLossReason` / `normaliseLossReason`
      and round-trip tested, because a convention nobody can find rots.
      Free text with no reason picked files under "Other" **with its words
      kept** — that pile is how the list gets better.
    - **Manager View**: Win rate and Won value tiles (first row, plain);
      "No outcome recorded" as a third attention tile, linking to the
      filtered list; won/lost/undecided columns in the estimator table; a
      "Sent to decision" median card beside the created-to-sent chart; and
      `LossReasonsChart`, a horizontal bar ordered by count with Other
      always last however big it is.
      **`winRate` returns `null`, never 0, when nothing has been decided** —
      a workspace that has decided nothing has not lost everything, and the
      tile reads "—". Pinned by three tests, including one asserting it is
      not `NaN`.
      **Two populations, both stated on screen**: the Win rate tile counts
      decisions made in the range (`decidedAt`); the estimator table's
      outcome columns count that person's projects *created* in the range,
      like every other column in that table. A row whose columns describe
      two different populations is a row nobody can add up.
    - **The sent-to-decision median is a card, not a second line** on the
      cycle-time chart: that chart buckets by the month a quote was SENT and
      a decision belongs to the month it arrived, so two lines on one axis
      would be two bucketings drawn as if comparable.
17. **Validation**: `db:generate` + `db:migrate` + `db:status` ✓,
    `bun run build` ✓, `bunx tsc --noEmit` **0 errors outside the
    pre-existing base/`status.ts`/`ve.vite.config.ts` baseline**,
    `bun run check` clean across 295 files, `bun run test` **1310/1310**
    (+28 in `managerReport.test.ts`: win rate at zero-decided / only-wins /
    only-losses and explicitly not NaN, `no_decision` excluded from the rate
    but counted, an unsent quote not counted as awaiting, sent-to-decision
    median with an even count and with a negative span dropped rather than
    clamped, a decision outside the range excluded, the 30-day boundary, and
    the loss-reason grouping/ordering/round-trip).
    **Browser-verified end to end on three seeded sent quotes** (the two
    real quotes are unsent, so the control correctly does not appear on
    them): "Record outcome" shows only once `sentAt` is set and Send is
    gone; the dialog opens on what is already recorded; loss reasons appear
    only after Lost is picked and all five are offered; marking Won then
    Lost-with-a-reason updated the button in place. **In Postgres**: two
    audit rows with `source: "manual"`, `op_type: "record_outcome"` and the
    composed reason `"Lost to a competitor — 20% over ABC on materials"`.
    **The "touches nothing else" claim was tested against a quote with real
    line items**, not an empty one: after a reason-only edit the line items
    were byte-identical (same ids, same `updated_at`), `grand_total` and
    `material_total` unmoved, `sheet_revision` still 0, `projects.updatedAt`
    unchanged, **0 version snapshots**, and `decided_at` still the original
    timestamp. On `/manager`: Won value $40,000, Win rate **50% — 1 won of 2
    decided · 1 still awaiting**, No outcome recorded **1 · $9,000 · oldest
    45 days**, Sent to decision **10 days from 2 quotes**, Why we lost **1 ·
    $25,000 · Lost to a competitor**, and the estimator row reading
    `3 sent / 1 won / 1 lost / 1 undecided` — while **Open pipeline stayed
    at $221,616 over 2 projects**, which is the point. The no-outcome tile
    drilled through to `/?flag=no-outcome&ids=…` with a banner reading
    "Sent with no outcome recorded · 1 project", matching the tile.
    All seeded projects, quotes, line items and audit rows were removed
    afterwards — the workspace is back to its two real projects with null
    outcomes, 39 line items and 1 audit row.
    **Sandbox caveat**: the platform `/users/me` is unreachable here, so
    `requireViewer` resolves an authenticated viewer with no name and the
    audit rows' `user_name` is null. The name comes from the session
    server-side, which is the requirement; that it is *populated* needs a
    check on a deployed environment.
    **Pre-existing and untouched**: the quote page logs a nested-`<p>`
    hydration warning from `TermsSection` → `DocText` → `ChatMarkdown`.
    Nothing in this change goes near it.

18. **The workspace can switch the Manager View off** (`pricing_settings.
    manager_view_enabled`, migration `0037_panoramic_rocket_raccoon.sql`,
    default **true** so upgrading an existing workspace changes nothing).
    - **It is one switch, not a permission, and the copy says so.** There are
      no roles in this build, so "admin only" is not a decision anyone here
      can express — off means off for every member including whoever flipped
      it. The card in Settings states that in full rather than implying a
      narrower answer, and notes that today any member can change it. It
      saves the moment it is flipped, like the document-analysis switches
      beside it and for the same reason.
    - **`canSeeManagerView(settings)` is the one gate**, now taking the
      settings row instead of the viewer, still pure, and **strict about
      `true`**: absent settings — a first load, a failed fetch, no database —
      read as hidden. Defaulting the other way would flash the link on and
      then take it away, and would invite a click the route is about to
      refuse. The column's own `default true` is what keeps an existing
      workspace's page, not a permissive gate.
    - **Three enforcement points, all asking that one function.** The sidebar
      (`app-sidebar.tsx`, via the new `NavItem.requiresManagerView` flag)
      reads the settings through `PRICING_SETTINGS_KEY` — the same cached row
      `useDocumentSettings` uses, so it costs no extra request and flipping
      the switch invalidates it, which is what makes the link appear or
      vanish without a reload. `/manager` gets a `beforeLoad` that redirects
      to `/`, following the precedent at `prompt-configs.tsx` and failing
      closed. And `getManagerReport` reads the setting **first** and throws
      `MANAGER_VIEW_OFF_MESSAGE` before a single aggregate.
    - **The server function is the boundary; the other two are convenience.**
      Hiding a nav item is not "not visible to anyone" — anybody who has ever
      been on the page has the URL, a bookmark and a back button. The gate
      query reuses the settings row the quality pass already needed, so it
      adds no query, and it runs before the seven that build the report:
      computing the whole thing and then withholding it would still read
      every project, quote, approval, draft and line item to produce an
      answer nobody may have.
    - **Deliberately NOT touched.** Recording outcomes stays on — the
      Won/Lost/No decision control lives on the quote page, not here, and the
      data is worth collecting whether or not anyone is looking at the
      dashboard this month; `quoteOutcomeService` and the quote page have no
      idea this switch exists. The projects list keeps its `estimator` and
      `status` search params. Nothing is deleted and nothing stops being
      written — the audit log, the insights and the outcomes all carry on.
    - **When roles come back** they belong in the same function, beside the
      workspace switch, as `canSeeManagerView(settings, viewer)`, so there is
      still one function to change and all three enforcement points inherit
      it at once. The comment on it says so.
19. **Validation**: `bun run db:generate` + `db:migrate` + `db:status` ✓ (the
    column confirmed present and `true` on the existing row, so no total or
    page moved for the real workspace), `bun run build` ✓, `bunx tsc
    --noEmit` — exactly the pre-existing baseline (`base/`, `status.ts`,
    `ve.vite.config.ts`), none in a new or changed file, `bun run check` ✓
    clean across 300 files, `bun run test` **1322/1322** (was 1310; **+12**:
    `canSeeManagerView` rewritten to 5 covering `false` / `null` /
    `undefined` / a row missing the key / a truthy non-`true`, the new
    `services/db/__tests__/managerReportGate.test.ts` (4) whose fake database
    **records every table reached through `.from(...)`** so "refuses before
    any query runs" is a real assertion about order rather than about the
    error, and 4 more in `app-sidebar.test.tsx` for on / off / **still
    loading** / settings unreadable).
    **Browser-verified end to end** (playwright-core from the
    `@playwright/mcp` package, `chromiumSandbox: false`, Chrome's own binary
    — the MCP browser cannot launch as root; auth via the `ais-auth-cookie`):
    with it on, the sidebar shows the entry, `/manager` renders and the
    report returns a payload. Turning it off in Settings toasted, **removed
    the sidebar entry with no reload**, and `/manager` typed straight into
    the address bar landed on the projects list. **The server refusal was
    proved with the UI out of the way**: the live report request was captured
    off the wire while on, then replayed verbatim with the switch off — it
    came back with "The Manager View is switched off for this workspace" and
    no payload. While off, the Won/Lost control was still on the quote and an
    outcome was recorded through it; turning the view back on brought the
    entry and the page back, the report returned, and that outcome was
    there — **Won value $12,345, win rate 100%**. Zero page errors
    throughout. The throwaway project, quote and audit row were deleted
    afterwards and the switch left on; the workspace is back to its two real
    projects and two quotes.

### The Audit Log panel re-reads itself when it is opened

Reported as: "whenever I am changing something the logs doesn't get added
automatically, I have to do the refresh then my logs get shown."

1. **The cause was the app-wide `staleTime`.** `src/router.tsx` sets
   `staleTime: 5 * 60 * 1000` for every query. `AuditLogPanel`'s
   `["audit-log", quoteId]` query inherited it, so a list the user is
   actively adding to was treated as fresh for five minutes — closing and
   reopening the panel replayed the cached array rather than asking the
   server. A full page reload is a new cache, which is why that "fixed" it
   and made it look intermittent. Exactly the bug class recorded against the
   drafts list and the quote's Documents card above: **a 5-minute default is
   wrong for anything the user mutates, and the query has to override it.**
2. **Fixed at the query, not with a manual refetch on the button.** The panel
   is conditionally rendered (`{auditLogOpen && <AuditLogPanel …/>}`), so it
   mounts on every open — `staleTime: 0` + `refetchOnMount: "always"` makes
   pressing "Audit log" re-read the history by construction. Wiring a
   `refetch()` into `onAuditLog` would only cover the one toolbar button and
   would silently miss any future way of opening the panel.
3. **A Refresh control in the panel header** (`IconRefresh`, spinning while
   `isFetching`) for the case the panel is already open when something else
   writes a row — a change made from another tab, or a write path that
   forgets to invalidate. The existing invalidations at the four write sites
   (`applyAllProposals`, `saveEdit`, `handleRecordOutcome`, the pending-batch
   discard) are unchanged and still the primary path; this is the fallback.
4. **Validation**: `bun run build` ✓, `bunx biome check` clean on the changed
   file. **Not browser-verified**: Chromium cannot launch as root in this
   session. The behaviour is a react-query option on a component that already
   unmounts on close, so it was checked by reading the render site rather
   than clicked through.

### A history worth reading — creation, and every field with both values

Reported as: "edit logs are not coming properly — when I create a project
there should be a log of creation with the creation details, and whenever
anyone updates any field there should be a log mentioning who changed when
and what, past and present. And there should not be the need of the refresh
button." **This supersedes the entry above**, which fixed only the staleness;
the refresh button it added is gone.

1. **Three separate gaps, not one.**
   - **Creating a project wrote nothing at all.** The history opened at the
     first edit, so a quote whose figures were questioned months later could
     show who changed a number and never what it was created as, by whom, or
     on what basis — and a project nobody had edited yet showed "No changes
     recorded yet", which reads as "this feature is not recording" rather
     than "nothing has changed".
   - **Every save through the costing sheet wrote ONE row** reading
     "3 changes to the costing sheet", with `field`, `old_value` and
     `new_value` left null. The columns had existed since the table was
     created. The information existed too — the sheet before and the sheet
     after — and was thrown away at the last step.
   - **Quote-level and customer-detail edits were invisible.** Notes,
     validity date, estimator, terms, scope, status, contact person,
     building type, utility and the markup target are written with a plain
     UPDATE and logged nowhere.

2. **The rule now: the history is derived from the before-and-after, never
   from the instruction.** An op says what was asked for; a diff says what
   happened. Only the second is worth keeping, and it is the only version
   that is identical whether the change arrived as a Lumen proposal, a cell
   edited on the quote, or a whole form save that carries no ops at all.
   `sheetDiff` already computed exactly this for the staged-changes preview
   and was display-only; it gained a `diffSheets(before, after)` entry point
   (no ops — a form save replaces the sheet outright) and `@/lib/auditEntries`
   turns the result into rows. `applySheetOpsToProject` is the single caller,
   which is what makes one save produce one change-set of complete entries
   wherever it came from.

3. **Deliberate detail decisions, each of which was wrong the obvious way
   first.**
   - **A caller-supplied `description` is a HEADLINE, not the entry.** It
     leads the group ("Restored 1 equipment line from 3 Sep") and is printed
     in the heading rather than as a bullet, so it never appears twice. A
     save that passes none gets no headline, because "2 changes to the
     costing sheet" above two entries that each name their change is noise.
   - **Capped at `MAX_AUDIT_ENTRIES` (200).** Pasting a 300-row block is one
     legitimate action touching thousands of cells; a row per cell would bury
     every other entry and make the panel unusable for the person it exists
     for. Past the cap it says how many it folded away.
   - **"—" is preserved and never becomes "$0.00".** An unmeasured wattage
     and a measured zero are different answers, and a `$0.00/W` incentive is
     a real rate while null means "use the workspace default". The entry's
     whole value is that the reader can tell what the figure used to be.
   - **A column is named by its label on THIS sheet**, since any column can
     be renamed; `fieldLabel` is the fallback so a since-deleted column still
     reads as words rather than `custom:col-3`.
   - **Additional items are diffed by id, not position** — deleting the first
     of three would otherwise read as the other two changing. `SheetDiff`
     gained `items` for this; the old one-line `additionalItems` count stays
     in `sheetFields` for the banner, and the audit builder skips it, or
     every item change would be logged twice.
   - **The Lumen path does NOT get derived entries** (`detailedAudit: false`)
     — each approved op already records its own before-and-after as the
     capability applies it. It passes its `changeSetId` instead, so the
     capability rows and the sheet write read as the one approval they are.

4. **`writeManualAuditLog` is deleted, and there is a test that keeps it
   deleted.** The quote's Edit mode used to diff its line items in the
   BROWSER and post the result: five numeric fields covered, everything else
   recorded nowhere, and the client choosing the before-and-after that got
   written. One writer now. `auditCoverage.test.ts` fails if any module
   outside a five-entry allow-list inserts into `quote_audit_log`, if an
   allow-list entry goes stale, or if `writeManualAuditLog` reappears.

5. **`@/server/auditLog` is `src/server/`, not a service**, for the reason
   recorded against `@/server/aiSuggestionLog` and `@/server/documentReader`:
   a plain exported function keeps its `@/lib/db` import in the client
   bundle — even a dynamic one, because a lazy chunk is still a client chunk
   — and the build fails. **The build catches this; `tsc` does not.** It
   never throws (a history that cannot be written must not undo the change
   it describes) and resolves the user from the SESSION, never the body.

6. **`updateQuote` and `updateProject` read the row before writing it**, so
   "what it said before" is what the database actually said rather than what
   the browser believed when the page was opened — and every caller is
   logged without having to remember to. The label maps are explicit lists:
   the derived totals are deliberately absent, since the recompute that
   follows every write would otherwise record the cause and its arithmetic as
   two separate changes and bury the cause.

7. **Two real bugs found by looking at the rendered panel, not by testing.**
   - **Entries within a change-set came back shuffled.** Every row of a
     change-set is one INSERT and shares a timestamp to the microsecond, so
     ordering by `createdAt` alone left their order to the database and put
     the headline in the middle. `getAuditLog` now orders
     `createdAt DESC, id ASC`.
   - **Every save logged a Terms & conditions change nobody made.** The edit
     buffer is SEEDED with `resolveTermsText(...)`, i.e. with the standard
     clauses, and saved verbatim — so a quote that tracked the boilerplate
     silently got a frozen copy of it, and the history said so. `termsText`
     now stores null while it still matches `DEFAULT_TERMS`, exactly as
     `scopeText` already did.

8. **No button.** The refresh control added in the previous entry is gone.
   `staleTime: 0` + `refetchOnMount: "always"` re-reads whenever the panel
   opens (it unmounts on close), every write path invalidates the
   `AUDIT_LOG_KEY` **prefix** so an open panel updates the moment a save
   lands, and `refetchOnWindowFocus` covers a change made in another tab.
   The prefix matters: a caller cannot invalidate the wrong quote's key or
   forget which id it is holding.

9. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean
   across 314 files, `bun run test` **1526/1526** (was 1485; **+41**: 24 in
   the new `auditEntries.test.ts`, 5 in `sheetDiff.test.ts` for `diffSheets`,
   11 in the new `auditCoverage.test.ts`, plus an updated
   `describeQuoteEdit`). Three existing tests were updated from "one audit
   row per save" to "one change-set per save, with the detail inside it" —
   that was the point of the change, and each now asserts the before-and-
   after values rather than a row count. **The guards were verified
   non-vacuous** by breaking three things in turn — removing the creation
   call, removing the diff, and moving the read after the write — and
   confirming each turns `auditCoverage.test.ts` red.
   **Browser-verified end to end** (playwright-core from the npx cache,
   `chromiumSandbox: false`, Chrome's own binary — the MCP browser cannot
   launch as root; auth via the `ais-auth-cookie`), 18 checks all passing:
   a project created through the REAL intake form opened with a "Created"
   group naming the customer, the site, the estimator, the pricing model,
   the labour rate, the line count and `Opening total: $592.00`; changing
   material cost on the quote and pressing Save made
   `"2x4 3-Lamp Troffer" — Material cost  $8.00 → $9.50` appear in the
   already-open panel **with nothing pressed and no reload**; a note typed
   into the quote header logged `Internal notes  — → Night work only.`; no
   "changes to the costing sheet" row remained; no spurious terms entry; both
   headlines led their groups; and there were zero page errors. All QA
   projects, quotes, line items and audit rows were deleted afterwards and
   the workspace re-counted (22 projects, 22 quotes, 130 line items, 9
   drafts, 57 audit rows — its own data, untouched).
   **Sandbox caveat**: the platform `/users/me` is unreachable here, so
   `getViewerIdentity` returns no name and the QA entries recorded
   `user_name = null`. The name comes from the session server-side, which is
   the requirement; that it is *populated* needs a check on a deployed
   environment.

### 14 reported pricing items — 2 defects, 2 non-reproducible, the rest arithmetic

Triaged against the live database before anything was edited, which is what
decided the work: three of the five priorities needed no code at all.

1. **The markup was never applied twice. Two different projects were being
   compared.** Reported as a quote's Materials being exactly 1.15× the grid's
   ($8,311.91 vs $7,227.75). Running every project through the real
   `projectLineItems` + `computeQuote` and comparing against the real
   `evaluateSheetRow` + `columnTotal` showed **Materials agreeing to the cent
   on all nine**, Q-00020 included. Its stored costs — 115 / 82.80 / 132.25 /
   201.25 / 69 — are literally Q-00018's costs (100 / 72 / 115 / 175 / 60)
   × 1.15: somebody had pasted Q-00018's **Material Sell** column into
   Q-00020's **Material Cost** column, and both screens then faithfully
   marked the same money up a second time. The defences for this already
   existed (the column is headed "Material cost/ea (before markup)", Material
   Sell sits beside it read-only, and `sheetInsights` raises
   `sheet-cost-looks-like-sell`). **Fixed as data, not code** — see item 6.
   `computeQuote` was not touched, which the brief was right to insist on:
   deleting the markup there would have made every correct quote in the
   system under-charge.

2. **Rounding per unit before multiplying — the one real engine defect.**
   `projectLineItems` stored each per-unit money value with `.toFixed(2)` and
   `computeQuote` then multiplied the rounded cent by qty, while the grid
   multiplied at full precision. Reproduced on four projects at $0.03 and —
   in the other direction, which is worth knowing — on a 230-fixture job at
   **$0.77**.
   **A fixed number of decimal places does not fix this, it moves it.** The
   brief proposed 4dp; 137 fixtures at 23 min and $92/hr is still a cent
   adrift at 4dp (verified by reinstating it and watching the new test fail).
   The two screens can only agree *by construction* if the quote multiplies
   the identical double the grid did, so `unitMoney` now stores the exact
   value — `String(v)` is the shortest decimal that round-trips, and the
   columns are unconstrained `numeric`, so **no migration was needed** (only
   `labor_minutes_per_fixture` has a declared scale). Rounding moved to the
   edges, where it belongs: `recomputeTotals` for stored totals, `roundToCent`
   in the editor, `fmtCurrency` for display.
   **The knock-on that mattered**: the quote's `EditableNumber` would have
   shown `41.6667` in a dollar box. It renders `roundToCent(value)` while the
   underlying state stays exact, so opening edit mode and closing it writes
   nothing — pinned by "writes nothing when a fractional line is saved
   untouched". `filterChangedUpdates` already compared numerically (its
   comment even anticipates `"8.00"` vs `"8.0000"`), and the CSV already
   rounds with its own helper, so neither needed changing.

3. **Load reduction printed a figure it did not use.** `(w / 1000).toFixed(1)`
   rounds the BINARY value, and 4.85 is 4.8499…, so 4,850 W printed as
   "4.8 kW" above a kWh figure computed from 4.85. New `@/lib/round` holds
   `roundHalfUp` / `roundToCent` / `formatKw`, which scale to an integer
   first; `fmtKw` was duplicated verbatim in two routes and is now one
   function. Load reduction shows **two** decimals, because a tenth of a kW
   is about $124/yr at $0.239 over 5,160 h.
   `buildEnergyStats` now computes the whole chain from the figures it
   **prints** rather than the engine's unrounded ones, so kW → kWh → dollars
   is followable with a calculator. The cost is a few cents on an estimated
   saving; the benefit is that every sentence on the card is true.

4. **Per-project energy rates: not reproducible.** Project 18 stores
   `0.239 / 5,160 / 0.80` and `effectivePricingSettings` resolves to exactly
   those — the workspace defaults the report says were used (`0.123 / 4,160`)
   are never reached. Both the write path and the resolver are correct on this
   build; the "(this project)" marker renders from the resolved value and was
   verified on screen. The `sheetFromIntake` branch that writes all three as
   null is the legacy fallback for a caller with no snapshot, and the form
   always sends one.

5. **The missing $2,000 budget: not reproducible.** Every project's snapshot
   budgets match its stored columns, with no mismatch anywhere. Project 18
   holds the $2,000, it became one equipment line, and `equipment_total` is
   $2,000.00.

6. **The data fix.** Projects 20 and 21 were corrected through
   `applySheetOpsToProject` (so the snapshot stays the source of truth and
   each change is audited under a `"system"` entry naming the reason), and
   every quote was re-projected so stored totals pick up the exact labour.
   Q-00016 went $153,334.10 → $153,333.33, Q-00018/19 $3,591.64 → $3,591.67,
   and Q-00020/21's Materials $8,311.91 → $7,227.75 — which is what they
   should always have been.

7. **The structural test, which is the part worth keeping.**
   `materialSellAgrees.test.ts` already asserted the Materials invariant over
   19 sheet shapes; it now asserts **every** figure the two screens both show
   — Material Sell, Labour, Misc, Recycling and the fixture Subtotal — over
   all of them, plus a case with quantities and rates chosen not to divide
   evenly. Items reported as "labour is three cents out", "the subtotal does
   not match" and "material is doubled" are that one assertion.
   **Verified non-vacuous three ways**: restoring `.toFixed(2)` fails it,
   `.toFixed(4)` fails it, and reinstating the two `fmtKw`/caption faults
   fails three of the new energy tests.

8. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean
   across 315 files, `bun run test` **1555/1555** (was 1530; **+25**: 5 all-
   totals cases and the awkward-quantities case in `materialSellAgrees`, 5
   energy-card tests in `summaryRows`, and 3 precision/no-spurious-edit tests
   in `sheetModel`). `demoSeed.test.ts`'s `toBeCloseTo(…, 2)` on stored totals
   became an exact "equals the computed figure rounded to the cent" — the
   tolerance was hiding the question rather than answering it, and started
   failing the moment the rounding moved.
   **Browser-verified on the reported project** (playwright-core,
   `chromiumSandbox: false`, Chrome's own binary): `/quote/18` prints
   **LOAD REDUCTION 4.85 kW** (was 4.8), **CONNECTED LOAD REDUCED 4.85 kW**,
   **ENERGY SAVED 25,026 kWh** under *"4.85 kW × 5,160 hrs/yr (this project)"*
   — which multiplies out exactly — **BILL SAVINGS $5,981.21** under
   *"25,026 kWh × $0.239/kWh (this project)"*, **Materials $7,227.75** and
   **Labor $3,591.67**, both now equal to the grid. Zero page errors.

### Three display defects — a row that could not be added up, and two Σ cells

All three real, none of them a calculation. Every stored value, line total,
Grid Subtotal, Estimated Project Total and quote total is identical to before;
only which cells are drawn, and where the labour figure lives, moved.

1. **The read-only quote printed material at COST beside a total charging
   SELL.** `showMaterialSell = isTurnkey && editing`, so the sell column
   existed only while editing — i.e. the document somebody checks before
   sending was the one view where the row was short by the markup. The
   comment above that line already stated the consequence and leaned on the
   Line Total's hover to explain it; a hover is not available on paper and
   is not a reconciliation. The PDF had already solved it (one Material/ea
   column at sell, plus a footnote), so the screen now matches the PDF
   exactly.
   **Which columns a view draws is now a shared rule, not a boolean decided
   in the component**: `fixtureMoneyColumns(view, isTurnkey)` in
   `@/lib/lineBreakdown`, with the invariant stated on it — *a rendered row
   must add up to its own Line Total.*
   **A fourth view, `"reviewing"`, exists because of a regression the obvious
   fix would have caused.** Read-only with a Lumen proposal staged against it
   shows BOTH material columns, because the cost cell is the one that strikes
   the old value through and shows the proposed one — dropping it would have
   hidden the very change the reviewer is approving. It still reconciles,
   against sell.

2. **`fixtureTableFootnote` is one builder for the screen and the PDF.** The
   footnote was assembled inline in the PDF and existed nowhere on screen,
   which is precisely how the two came to describe different tables. The
   editing/reviewing views get different wording ("material sell is cost ×
   markup and is the one inside the line total"), because they are the views
   where both columns are on the page.

3. **The Σ row stopped totalling Unit Price and Labor Min/fixture**, and
   `NO_TOTAL_ROLES` now carries the rule the code was already half-following:
   **a Σ cell may only appear where the summed value answers the same
   question as its column header, in the same unit.** Three ways that fails,
   one per entry: a rate summed is meaningless (Markup %); a per-unit figure
   extended by quantity answers a different question in a different unit
   (Σ labour minutes is *minutes on the job* under a *per fixture* heading);
   or it duplicates the column beside it (Σ unit price IS the fixture
   subtotal, which Subtotal already shows one cell over — and the two
   disagreed by a few cents because they round by different routes).
   **What stays**: a money-per-fixture column extended by quantity is a real
   money total — Material Sell, Labor $, Misc and Recycling are exactly
   that, and they are what the quote's own totals are built from.

4. **The labour figure moved to where its label is true.** `Total labour` in
   the summary strip (and the full-screen strip), from
   `totalLabourMinutes` + `formatLabourMinutes` in `@/lib/sheetColumns`, as
   "35 h 55 min" with the raw minutes in its `title`. Hours and minutes
   rather than a decimal: 2,155 minutes means nothing at a glance and "35.9
   hours" invites the .9 to be read as minutes. Individual rows keep showing
   their own Labor Min/fixture unchanged. `FIELD_HELP.columnTotals` was also
   wrong after this — it claimed unit price was Qty-weighted and named only
   Markup % as untotalled — and now lists all three with the reason.

5. **The guards, because the existing one passed while the bug was on
   screen.** `rowsAddUp.test.ts` asserted the MODEL reconciles, and it always
   did; the failure was that a view rendered a subset. It now asserts the sum
   **over the columns each view actually draws**, taken from
   `fixtureReconcilingColumns` rather than restated — read-only, reviewing,
   editing and pdf × every case × both models — so hiding a column that
   participates in the total fails a test. Plus a case per view asserting no
   view prints cost without sell, and that read-only and the PDF produce the
   identical footnote. `sheetColumns.test.ts` asserts every roled column
   either totals or is in `NO_TOTAL_ROLES`, pins that list exactly, and keeps
   the five per-fixture money columns weighted.
   **Verified non-vacuous**: restoring `isTurnkey && editing` fails 11
   assertions naming the short rows ("prints laborCostPer + recyclingCostPer
   + miscCostPer = 62, but its price per fixture is 154"); restoring
   `NO_TOTAL_ROLES = ["markupPct"]` fails four.

6. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean
   across 315 files, `bun run test` **1629/1629** (was 1555; **+74**, almost
   all of them the per-view matrix). Two existing tests asserted the old
   behaviour and were rewritten — one of them, "weights per-fixture minutes
   by Qty", documented the defect in its own comment ("348 minutes of labor
   on the job") while asserting it was fine.
   **Browser-verified** (playwright-core, `chromiumSandbox: false`, Chrome's
   own binary): on `/quote/18` read-only the headers are Labor/ea ·
   **Material/ea** · Recycling/ea · Misc/ea and row 1 reads
   **$50.00 + $115.00 + $0.00 + $0.00 = $165.00 × 10 = $1,650.00**, its own
   Line Total — it previously printed $100.00 there and was $150 short. The
   PDF's footnote is on screen. Edit mode shows **Material cost/ea** and
   **Material sell/ea** side by side with its own wording. In the costing
   grid the Σ row reads `… 65 · 8,150 · 3,300 · (blank) · $3,591.67 ·
   $6,285.00 · (blank) · $7,227.75 · … · (blank) · $10,819.42` — blank under
   Labor Min/fixture, Markup % and Unit Price, totals intact everywhere else
   — **Total labour 35 h 55 min** is in the strip (the report's 2,155
   minutes), and Grid Subtotal **$10,819.42** / Estimated Project Total
   **$12,819.42** are unchanged. The downloaded full PDF still contains
   "Material/ea" and the sell-price footnote and contains neither
   "Material cost/ea" nor "Labor Min". Zero page errors throughout.

### The surfaces contract, and typo checks from the workspace's own history

Two pieces. The first closes the gap every pricing defect so far has lived
in; the second is a feature built on top of it.

#### P1 — four more cross-surface divergences, and the contract

1. **Four confirmed, all the same class as the material column.**
   - **The CSV could not be reconciled either**, and for two reasons rather
     than the one reported: it pushed Material Cost and Markup % and then
     neither the sell price nor the **recycling charge**, so a row added up
     in Excel was short by both. Both columns added.
   - **The two energy charts disagreed on precision three ways** — the
     screen's tooltip `toFixed(1)`, its axis a bare `${v} kW`, the PDF's
     axis `toFixed(0)` — on documents that go out in the same email. All of
     them now go through `@/lib/round`: `formatKwValue` for a figure (two
     decimals, trailing zeroes kept, because "5.60 kW" beside "4.85 kW"
     reads as two figures of one kind) and `formatKwAxis` for a gridline
     (precision chosen once from the span, trailing zeroes dropped, because
     a scale is not a precision claim).
   - **The additional-columns block vanished while editing** (`!editing`) —
     the mirror image of the material defect, with a value present in one
     view and absent in the other and nothing saying so. It shows in both
     now, and the editing view says in words that these belong to the
     project form rather than disappearing.
   - **Stored vs live totals**: the cause (per-unit money rounded before
     being multiplied by qty) was already fixed, so this became an
     assertion rather than a repair.

2. **`surfacesAgree.test.ts` is the deliverable.** `rowsAddUp.test.ts`
   checks the MODEL and passed through every one of these, because the
   model was never wrong — **five renderers** decide what to draw and
   nothing compared them. The new file asserts, over a table of nine quotes
   driven through the real `projectLineItems` + `computeQuote`:
   each surface's rendered columns reconcile to its own line total; no
   surface omits a figure its total depends on; a figure appearing twice is
   formatted by one formatter; and the stored totals equal the live ones to
   the cent. Column choice is read from `fixtureMoneyColumns`, never
   restated — a test that lists the columns it expects can only prove it
   agrees with itself.
   **`"csv"` joined the view union**, so the export is held to the same
   contract as the document. It carries cost AND markup AND sell, which is
   right for a working file; it still has to add up.
   **Source-reading guards close the last gap**: the quote table asks the
   shared model which columns to draw, but the CSV builds its own header
   and the charts format their own labels, so those are checked against the
   file. Comments are stripped first — `isTurnkey && editing` appears in the
   comment explaining why it no longer appears in the code.
   **Verified non-vacuous**: reinstating the CSV omission fails it naming
   the short row; reinstating `toFixed(1)` fails the precision check.

#### P2 — outlier insights, computed rather than asked

3. **Detection is deterministic; Lumen only presents it.** A warning about
   somebody's pricing has to be right every time, identical every run, and
   able to show its working — none of which a model can promise. So
   `@/lib/outlierChecks` is pure and `sheetInsights` gained an optional
   `history` argument; the chat's part is to put the findings into words and
   route the fix through the ordinary staged-change path.

4. **Median and MAD, not mean and standard deviation.** With three to eight
   samples one bad historical row widens a standard deviation enough to
   swallow the next typo, which is exactly the case this is for. The band is
   six MADs with a floor of 35% of the median — the floor matters, because a
   fixture always quoted identically has a MAD of zero and without it ANY
   difference would be out of band, including a 5% supplier increase.

5. **`buildHistorySuggestions` now keeps the spread it was already computing
   over** (`FieldStats`: median, MAD, count, projectCount, low, high), and
   tracks **which project each observation came from per FIELD** — a fixture
   quoted on seven jobs may carry a labour time on only two, and "7 projects"
   on the strength of two is the false confidence that gets a feature
   switched off. Two exclusions in the query: the current project (a job must
   not be an outlier against itself) and quotes **lost on price**, which are
   precisely the jobs whose prices were wrong.

6. **Five checks, ordered by money at stake, capped at three.** Out-of-band;
   decimal slip ("looks like $150.00 entered 10× low"); line-total-in-a-
   per-fixture-cell (the most expensive and the easiest to miss, because the
   number is plausible on its own); one sheet disagreeing with itself (needs
   no history, so it works on a brand-new workspace, and skips a line
   carrying a note — that is where the reason would be written); and
   `wattsAfter >= wattsBefore`, which also needs no history. A delamp
   (`wattsAfter: 0`) is explicitly not flagged.

7. **A dismissal is keyed by the VALUE, not the cell** —
   `dismissedChecks: ["materialCost:7.2"]` on the row. "I know, that really
   is $10" has to stick or the warning nags, but it must stick to that
   answer: change the figure and it is a new question. The field is optional
   on `DraftGridRow`, so **no payload version bump was needed** — nothing
   has to be topped up, unlike a column.

8. **Accepting stages, it does not edit.** The fix goes through `setStaged`
   — the same path a Lumen proposal takes — so it is previewed in the grid
   and accepted deliberately. A warning that rewrites a price on one click
   is a warning nobody can trust.

9. **Validation**: `bun run build` ✓, `bunx tsc --noEmit` — only the
   pre-existing `src/server/db/status.ts` error, `bun run check` ✓ clean
   across 318 files, `bun run test` **1729/1729** (was 1629; **+100**: 70 in
   the new `surfacesAgree.test.ts`, 30 in the new `outlierChecks.test.ts`).
   **Browser-verified against the real workspace.** P1: the CSV header now
   carries Material Sell and Recycling/fixture and row 1 reconciles
   ($50.00 + $115.00 + $0.00 + $0.00 = $165.00 × 10 = $1,650.00); the page
   reads 4.85 kW with axis gridlines at 0/3/6/9/12 kW; the
   additional-columns block appears while editing with its explanation
   (verified by temporarily seeding a user column onto Q-00018 and removing
   it again, because no project in this workspace has one).
   P2: changing a $72 material cost to $7.20 produced, within a keystroke —
   *"This looks like a decimal point in the wrong place — Material cost
   $7.20 looks like $72.00 entered 10× low. Every comparable line in the
   business is $47–$97 (median $72.00, **3 projects**)"* with **Seen on
   Greenfield LED Upgrade**, **That's right** and **Use $72.00**. Three
   projects, not four: the project being edited is correctly excluded from
   its own comparison set. Accepting arrived as a staged change for review.
   Dismissing wrote `["materialCost:7.2"]` into the draft payload, survived
   a reopen at `?draft=94`, and the warning returned the moment the figure
   was changed to 7.5. Swapping a row's wattages produced *"the LED cannot
   draw more than what it replaces. The two look swapped."* Pushing five
   rows out of band showed exactly three. Zero page errors throughout.
   All QA drafts were deleted afterwards and Q-00018 re-checked byte for
   byte ($7,227.75 / $3,591.67 / $8,551.42, every line item at its original
   value) — the form never saved, which is why project-edit mode has no
   autosave.

### HTTP Logs — `_protected/http-logs.tsx`

1. **Goal**: one place to see every outgoing call the app makes to an external
   API, with its sanitized request and response. Sidebar entry directly below
   Prompt Config; same audience.
2. **Access — the Prompt Config rule, reused, not re-implemented.**
   `canViewHttpLogs()` / `requireHttpLogAccess()` in `@/server/promptAccess`
   call `isInternalPromptAdmin()`: auth cookie → platform `/users/me` →
   `@aisquared.ai` email, server-side, fail closed. Nothing client-supplied is
   read. Enforced three times: the route's `beforeLoad`, every server function
   in `@/services/db/httpLogService` (first line, before the DB), and — cosmetic
   only — `internalOnly` in the sidebar. The gate's own `/users/me` lookup is
   made with plain `fetch` (`{ log: false }`), so the feature never logs itself.
3. **Capture — opt-in per client, never a global `fetch` patch.**
   `@/server/httpLog`: `loggedFetch(meta)` / `createAnthropicClient(apiKey,
   meta)` (the SDK's own `fetch` option, so its retries/timeouts are untouched
   and each retry logs as its own row). Instrumented: all 7 Anthropic SDK call
   sites, the raw Claude call in `quoteContentGenerator`, and the platform
   calls in `viewer.ts` (`/users/me`), `viewerService.ts` (logout) and
   `promptAccess.ts`. Because nothing else is wrapped, Neon traffic (which
   also uses `fetch`), internal app requests and static assets are excluded by
   construction. **Adding an integration = pass `loggedFetch({module})` to it.**
4. **Behaviour preserved**: the caller gets the original `Response` object and
   the original error (rethrown as-is). Bodies are read from a `clone()` up to
   the cap, then the clone is cancelled. `text/event-stream` and binary
   responses are never cloned — logged as metadata. Every logging step is
   wrapped; the DB write is fire-and-forget; a logging failure only warns.
5. **Redaction** (`@/lib/httpLogSanitize`, pure): sensitive header names,
   URL query params and embedded `user:pass@`, JSON keys at any depth, JSON
   embedded *as a string* inside JSON (found live: echo APIs return the request
   body that way), `Bearer …`/`sk-…`/`AKIA…` values in free text. Token
   COUNTS (`max_tokens`, `input_tokens`…) are deliberately NOT masked. Bodies
   capped at 32 KB with `*_truncated` flags.
6. **Storage**: `http_logs` (migration `0044`), uuid id, `started_at`
   (timestamptz, UTC) + `log_date` (UTC date derived from it), scoped by
   `workspace_id`. Indexes: `started_at desc, id desc`; `ref_id, started_at`;
   `module, started_at`. 30-day retention, pruned by the logger every 200
   writes. Ordering `started_at desc, id desc` (stable across pages); offset
   pagination on the server.
7. **Filters** (`@/lib/httpLogQuery` normalizes, `@/server/httpLogWhere`
   builds): every filter is ANDed onto the workspace scope — unlike the Java
   reference, where the include filter REPLACED the query. URL include/exclude
   are case-insensitive literal substring matches (`ILIKE` with `%`/`_`/`\`
   escaped). Also date range, method, status (exact, class `4xx`, or `error` =
   no response), reference ID, module.
8. **Validation**: `bun run check` ✓, `bun run build` ✓ (logger/sanitizer not
   in the client bundle), `bunx tsc` — only the pre-existing `status.ts` and
   `quickQuoteAdditionalCosts.test.ts` errors, `bun run test` 2086/2086 (+62:
   sanitizer, logger, SQL filters rendered with `PgDialect`, access gate
   through the real `promptAccess` chain, page component). Live against Neon
   and real endpoints: Claude 400 (credit balance) and 401 (bad key) logged
   with the SDK's own errors preserved; a network failure logged as
   `network_error` with the original error rethrown; an echo service returned
   our secrets in its body and none were stored. Browser: signed-out →
   `/sign-in`; non-staff → no sidebar entry, `/http-logs` redirects to `/`,
   direct `listHttpLogs`/`getHttpLog` calls refused. **Not driven in a browser:
   the authorized page**, because the sandbox can't verify a staff account;
   covered by the component test instead.
9. **Not instrumented**: S3 (the shared client lives in read-only `/base`; the
   separate `storageReconcile` client also uses the AWS SDK's own transport),
   Resend email (not configured), and the web pages Claude fetches during web
   search (that happens on Anthropic's side).

### Drawing Takeoff — `_protected/takeoff.$projectId.tsx`

**Goal.** Read engineering drawing PDFs (Electrical, Fire Alarm, Communications)
into a reviewable, evidence-linked estimate, optionally using an estimate
workbook (XLSX/ODS) as template and rate source, and export a real `.xlsx`.
The lighting audit parser is NOT used for this; it has its own contract.

**Entry points.** Documents card → "Drawing Takeoff"; Lumen panel on the quote
→ "Create a drawing-based estimate" chip (navigation only — Lumen does not run
the takeoff as a chat tool). `/takeoff/:projectId?run=&setup=&base=`.

**Data flow.**
1. `createTakeoffRun` validates every file belongs to the project, parses the
   template structurally (`@/lib/takeoff/templateImport` — header detection,
   formulas, markup bases, quote placeholders, labour rate, DWG refs), stores
   rates in `takeoff_rates` (comparison qty kept as `reference_qty`).
2. `advanceTakeoffRun` → `@/server/takeoff/pipeline.advanceRun`: ONE
   checkpointed unit per call, guarded by a heartbeat lock. A0 registers every
   page (independent page count from `@/lib/takeoff/pdfInfo`, incl. compressed
   object streams; >100 pages or >30 MB is refused, never truncated). A index
   (8-page chunks), B legends/schedules/risers/notes per sheet, C plan counts per
   sheet, then D–F `buildRows` (association, `decideDetections` dedupe,
   `aggregateDetections`, feeder maths, rate matching) and G `checkRun` (failed /
   partial sheets, missing referenced drawings, unmapped symbols).
3. Model calls: `@/server/takeoff/ai.callStage` — PDF document block with
   prompt caching, prompts `takeoff_index|takeoff_legend|takeoff_plan` (editable
   on Prompt Configs, default `claude-sonnet-4-5`), strict zod contracts in
   `@/lib/takeoff/aiSchemas`, ≤3 attempts (backoff on 429/5xx, error feedback on
   schema failure, larger budget on truncation). **No demo fallback.**
4. Cache: `takeoff_cache` keyed by parser version + file sha256 + page + stage
   + prompt/model hash (+ symbol-mapping hash for plans), scoped by owner and
   project. A revised set reuses unchanged pages.
5. Review: rows (`takeoff_rows`) keep `original` (never overwritten), every
   edit is a `takeoff_corrections` record. Accept / edit / reject / merge /
   split / add / choose-rate / feeder edit. Rebuilds never overwrite reviewed
   rows — they flag `correction_conflict`. A revision run (`base_run_id`)
   carries forward reviewed values only when the extracted qty is unchanged.
6. Apply: `applyTakeoffToSheet` → `applySheetOpsToProject` (the sheet still
   owns pricing). Requires every row reviewed; rows with unknown qty/rate are
   skipped and listed (never written as $0). Hours → minutes via
   `hoursToSheetMinutes`; markup 0 on the row; takeoff markups are NOT carried
   (the quote's own markup applies). Re-apply updates via `sheet_row_id`.
7. Export: `exportTakeoffWorkbook` → `@/lib/takeoff/workbook` + own OOXML
   writer (`xlsxWriter`, fflate). Sheets: Summary, Electrical, FA,
   Communications, Takeoff Evidence, Assumptions and Review Items, Sheet
   Inventory. Formulas use COUNT guards so unknown → blank, never 0; text is
   inline strings (never formulas). Stored under `exports/` when storage is
   configured; downloaded via `/api/takeoff-exports/:id` (auth cookie).

**Constraints.** Null = unknown everywhere (DB, UI, export). Basis, review
reasons, review status, pricing completeness and processing completeness are
separate fields. `@/lib/takeoff/estimate.computeTakeoffEstimate` is the only
arithmetic; the workbook formulas are tested to agree with it.

**Decimal quantities (shared model change).** `line_items.qty` is
`numeric(14,4)` (mode number) and `line_items.unit` was added (migration
0050). `sheetQty` replaced `Math.round` in the projection; `countsAsFixture`
excludes LF/SF/CY/LS rows from fixture counts. Whole-item rows are unchanged.

**Limitations.** Processing is browser-driven: it pauses when the page closes
and resumes on reopen (no server worker in this deployment). The viewer opens
the PDF page natively; locations are shown on a sheet outline only when the
model returned a box. No interactive on-sheet measuring — calibration maths
(`measurePolylineFeet`) exists and is tested, but lengths are entered as
stated / assumed / measured with the basis recorded. Access control is the
app's single level (signed-in member) plus same-project checks.

**Validation.** `bun run test` (takeoff: quantities, rates, sheet ids, template
import incl. ODS, pdfInfo incl. object streams, workbook formula agreement via
an independent evaluator, pipeline idempotency/corrections/revisions/access on
FakeDb, decimal sheet quantities), `bun run build`, live Neon run of
build→check→export with seeded checkpoints. Not run here: real model calls and
S3 uploads (no AI key / storage in the sandbox shell).

### Drawing Takeoff recovery — retired Sonnet 4.5 (2026-12-01)

- Root cause: a retired model returned 404, which was retried at SDK, stage
  and pipeline levels. Failed downstream steps counted as finished, and an
  entirely failed extraction became `partial`.
- The three takeoff defaults share `TAKEOFF_STAGE_MODEL` (Sonnet 5.5).
  Official Models overview and PDF support documentation, Models API access,
  and the application's logged SDK PDF smoke check verified this model.
  Migration 0053 changes only the retired model on the three takeoff prompt
  keys; custom text, token limits, customization flags and other choices stay
  intact. This workspace had no saved prompt rows to change. A model-only
  correction action handles later imported retired overrides.
- Preflight checks every effective stage model and a synthetic one-page PDF
  per distinct model, caches by credential hash plus prompt fingerprints,
  and never reports readiness from key presence. Settings and Test AI
  connection appear in the takeoff progress panel. Safe classified errors
  distinguish credentials, access, model retirement, billing, transport and
  malformed output; a fatal configuration error stops the whole run.
- SDK retries are disabled only for takeoff. Stage calls allow at most four
  provider calls, including at most two corrective retries; the pipeline
  shares a six-call unit ceiling. Backoff has jitter and Retry-After support;
  a long Retry-After stops for an explicit resume rather than retrying early.
  The processing lock exceeds the bounded request budget.
- Failed/blocked steps do not count as successful work. Migration 0054 fixes
  old empty false-completions without deleting anything. Resume validates
  configuration first, retains checkpoints and reviewed corrections, archives
  errors, and clears current errors. Per-stage provenance stores the actual
  model, prompt hash, time and cache reuse, including in Sheet Inventory.
- Empty extractions cannot Apply. Intentional reviewed manual rows are
  distinguished by their manual row keys. Failed exports are labelled failure
  reports, with no empty-failure monetary summary. Partial exports retain
  missing-scope warnings. Quote pricing itself is unchanged.
- Validation: full suite 2402 passing; targeted changed-file lint clean.
  Final production build passed; the final provider regression suite also
  passed (26 tests). Full-repo lint/typecheck retain
  unrelated baseline findings (migration snapshot formatting, email formatting,
  quickQuote, status.ts, shared base and visual-edit config).
- Live recovery through the real UI/SDK: original run #2, project #3, all 16
  stored PDF pages indexed; four legend/schedule/riser reads and twelve plan
  reads completed. 32 successful stages, 16 not applicable, zero failed stages.
  Generated 101 unique proposed rows (78 electrical, 23 fire alarm), 35 with
  quantities and 66 unknown, with 89 row-linked detections. All twelve plans
  report dense/small-symbol or scope limitations, so the result correctly
  remains a partial, unpriced estimate requiring review. No rows were applied.
  Export v1 was downloaded and opened with SheetJS: all seven tabs, source
  evidence, fingerprints and incomplete-scope warnings verified. Desktop Excel
  was not available. The real extraction used uploaded drawings, not a mock
  or reference workbook. Original files, templates and quotes were not changed.

### Drawing reading inside Documents and Scan (2026-12-01)

- `DrawingReadPanel` is shared by `FilePreviewModal` and `SheetScanDialog`.
  Project PDF uploads open preview; Scan stores a selected local PDF once using
  `uploadAuditFile`, or resolves an existing attachment without uploading again.
  Ordinary document Scan remains available. Historical takeoffs remain accessible
  through Drawing history; the Lumen drawing shortcut points to project Documents.
- `drawingReadService` locates saved jobs by project/file, applies selected rows,
  and applies explicitly reviewed revision changes. `takeoffService`,
  `useTakeoffDriver`, `TakeoffProgress`, and the existing full-PDF pipeline are
  reused. Processing is browser-driven and checkpointed; closing the modal
  pauses after the in-flight step. Skipped stages record reasons in provenance.
- `document_read_key` is unique, preventing concurrent starts for the same
  document/base analysis. Re-reads retain sheet links and reviewer corrections;
  extracted description/specification changes as well as quantity changes are
  flagged. Changed linked rows require an explicit update, guarded by the sheet
  revision and limited to descriptive/quantity/mapping fields, never rates.
- `sheetAdapter` maps reviewed rows to `add_row` operations. `ifAbsent` makes
  inserts idempotent even across concurrent CAS retries and interrupted linking.
  The canonical writer returns actual added ids. Project forms merge just those
  rows and advance their revision, retaining unsaved edits to existing rows.
- Generic equipment is represented on the normal sheet, projected as equipment,
  and excluded from fixture counts and energy calculations. LF fractions survive.
  New products have no invented retrofit pair. Manufacturer/model, fixture choice,
  source file/sheet, specifications and rate source remain attached as evidence.
  Existing fixture/history choices are explicit and do not import their prices.
- Unresolved rates are persisted separately from the sheet's numeric placeholders,
  projected as null, and registered in the existing Needs details pricing flow.
  Editing rates, including explicitly typing zero, resolves the corresponding gap.
  No shared catalogue is created by this workflow.
- Validation: production build passed; 2,419 tests across 134 files passed,
  including modal review, adapter, service access/selection, quantity validation,
  concurrent imports, preservation, null pricing and existing pipeline/model tests.
  Changed-file lint passed. Full-repository lint/typecheck retain unrelated
  pre-existing findings; no new TypeScript errors were introduced.
- Live verification used a temporary project copy and the supplied 16-page PDF:
  Documents upload automatically opened preview; Scan upload/select reached the
  same reader; edits and source-page inspection worked in the modal; 28.5 LF
  persisted with null rates and existing rows unchanged; refresh restored it;
  concurrent retries added zero duplicates and preserved a manual price edit;
  two concurrent starts returned one job. The full-PDF reread reused 32 cached
  stages, accounted for all 16 pages, showed 12 pages needing review and no failed
  pages, retained the saved correction and the existing sheet link. This was a
  cached pipeline check, not a new uncached extraction benchmark. Ordinary Scan
  separately read a synthetic fixture schedule through the live AI and added it
  to the form. Temporary test data was removed without deleting the source PDF.
- Limits: the existing PDF viewer may require Open in new tab in restricted
  frames; it does not draw evidence overlays. Uncertain quantities still require
  a human correction or exclusion. Unchanged stages may be served from cache.

### Lighting/bid takeoff — Part 1 identity, duplicates, settings, classification (2026-12-16)

1. **Definitions are per building.** `lighting/build.ts` keys fixture definitions by building + schedule sheet + tag + issue (`FixtureType.definitionKey`); `makeDefinitionResolver` only lets a building-less schedule serve plans when no schedule names a building, otherwise an unknown-building tag stays unresolved (blocker flag, not priced as any product). Count groups, counts and lines carry `building` + `definitionKey`; new-fixture lines carry `DefinitionRef` (manufacturer, model, emergency, issue) into `BidLine.definition` → `EstimateLine.definitionKey/manufacturer/model`. Removal/reinstall lines are per building (key `remove` stays plain when no building is known, so single-building results are unchanged). Numbered trade devices are keyed by building in `bid/build.ts`; a trade symbol defined differently in two buildings raises an open item.
2. **Relocations link by correspondence** (`linkRelocations`): same building, same area, compatible tag and position within `LINK_RADIUS`. One match merges with a `RelocationOperation` (source/destination + evidence); several or a same-building marker elsewhere keeps both and flags "Possible duplicate relocation". Never global.
3. **Duplicate issues**: `SheetIssue.status` = current/superseded/unresolved (`issueStatus()` reads old saved results). Tied copies are unresolved: their quantities become null groups with a note, never a confirmed sum. Identical text content reconciles with logged evidence. `lighting_takeoffs.decisions` (migration 0060) stores `TakeoffDecision` (reason, actor, time, candidate fingerprint); `decideSheetIssue` saves it and calls `buildAndStoreResult` (stored pages only, no re-read). A changed candidate set marks the decision stale (blocker). The Sheets tab has "Use this copy".
4. **Settings contract** `est/settingsContract.ts` (v2): fractions stored once, null ≠ 0, per-value provenance (`proposed_default`, `imported_historical`, `document`, `estimator_confirmed`, `legacy_unknown`), profit policy kept explicit, conflicts listed. `adaptSettings` reads legacy flat + `estimate.*` shapes (conflict → null + visible note; whole percents converted with a note). Unconfirmed defaults are not used by the electrical estimate. `summarizeEstimate` reads totals from the same workbook build the export writes, shown in "Estimate totals".
5. **Classification** `classifyLine`: system field → trade → work action → spec CSI → discriminating description rules → `UNRESOLVED – REVIEW CLASSIFICATION`.
6. **Validation**: `bun run test` 2523/2523 (new `part1Regression.test.ts`, `lightingTakeoffPart1.test.ts`), `bun run build` ✓, biome clean on changed takeoff files. Not browser-verified; no original project files were used.
