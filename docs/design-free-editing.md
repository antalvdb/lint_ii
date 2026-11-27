# Design: free editing of the text

Status: phases 1 and 2 built (2026-10-21, branch `feat/free-editing`), not
deployed · Context: Jorien Rijntjes (LiNT trainer, gemeente Nieuwegein),
Merel Scholman's "editable" request · Parked 2026-09-25 as "option 2",
un-parked 2026-10-21

As built, deviating from the proposal below: a text without any suggestions
also opens in editor mode when free editing is on, so it can be edited too;
and a superseded suggestion is left out of the toolbar counts entirely
(it is no longer on screen) while the summary card counts it as handled.

## Motivation

Users want to change the text themselves, in the tool, not only accept or
ignore what the model offers. Jorien's colleagues ask for this in the current
LiNT tool too, and Jorien's own test shows why: the suggestions took the
"Wmo 1a" training text from 69.4 to 65.5 (still level 4), where trainees,
after some puzzling, reach level 1. A user who wants to go further than the
suggestions has nowhere to do it.

What exists today:

- **"Bewerk" on a suggestion** (live since 2026-09-25): edit a pending
  whole-sentence rewrite before accepting it. The edit becomes the variant
  "Eigen versie", scored through `/sentence-metrics` (spaCy only, no LLM).
  Only sentence-scoped prose rewrites have the button
  (`EditorController.isEditable`).
- **No way to edit** a sentence without such a suggestion, or a sentence that
  only has word swaps, or one that has already been accepted.
- **The only workaround** is to change the input box and press Analyseren
  again. That throws away every accept and ignore, and runs the LLM again.

## Goals

1. Any prose sentence can be edited freely, at any point, with or without
   suggestions on it.
2. An edit costs no LLM call: it is scored by `/sentence-metrics`, like an
   edited suggestion today, so it does not touch the Hetzner request cap.
3. Accepted and ignored suggestions on other sentences are kept.
4. The document score, the sentence markers, the summary card and "Kopieer
   resultaat" all follow the edit.
5. Every edit can be undone, which restores the sentence and its suggestions.

Non-goals for v1: new suggestions for an edited sentence (phase 4), editing
headings and list blocks, a full word-processor surface.

## Phases

### Phase 1: "Verder bewerken" (whole text, smallest step)

A button next to "Kopieer resultaat" puts `getEditedText()` into the input
box, scrolls up and focuses it. The user edits there and presses Analyseren,
which runs a fresh analysis with new suggestions on the improved text.

This is the iteration loop Jorien's level-4-against-level-1 gap asks for:
round two gets suggestions for what round one left. About 20 lines of
frontend code. Its cost is a fresh LLM analysis per round, and the per-sentence
state of round one is gone. That is acceptable, because a new round is what
the user asked for. A confirm line ("Uw geaccepteerde wijzigingen staan nu in
het invoerveld") makes clear that nothing is lost.

### Phase 2: free editing per sentence (the core)

**Entry.** Clicking or tapping a word that is not part of a suggestion does
nothing today (`contentArea` click → `showFor`, which only knows clusters,
merges and lists). It now opens a small sentence popup: the sentence as it
currently reads, its score, and a "Bewerk zin" button. Every suggestion popup
also gets a "Bewerk hele zin" link, so a sentence that is covered by
suggestions can be edited too. The popup reuses the pinned edit surface of the
existing "Bewerk" feature (textarea, Toepassen / Annuleren), with the same
WebKit rules (no `outerHTML` swaps inside the shadow root).

**Start text.** The textarea opens with the sentence as it currently reads,
with accepted suggestions applied (`_sentenceOutputText(i)`), so the user
continues from where they are, not from the original.

**Model: a per-sentence override above the suggestions.** A new
`EditorController._userText: Map<sentenceIndex, text>`. I prefer this to a
synthetic "user_edit" suggestion: the counts, the clusters, the summary card
and the interaction log all treat suggestions as model output, and a fake one
would have to be excluded from each of them separately. With the override:

| Path | With an override on sentence i |
|---|---|
| `_sentenceOutputText(i)` | the override text |
| `getCurrentSentenceText(i)` | the override text |
| `_getEffectiveMetrics(i)` | `_metricsByText.get(override)`; until that arrives, the metrics of the state the edit started from |
| `textsNeedingMetrics()` | includes every override not yet scored |
| `getSentenceScoreChange(i)` | `scoring` / `failed` as for an edited variant today |
| rendering | the override's words, with no suggestion highlights, plus a quiet "eigen tekst" marker and a "Zet terug" action |

**Suggestions on an edited sentence.** They were computed for text that no
longer exists.
- Pending ones get a new state, `superseded`. They are not shown, and the
  summary card counts them as handled (like `ignored`), because the user dealt
  with the sentence themselves.
- Accepted ones stay `accepted`: the user did accept them, and their text is
  part of the override's start text. They no longer drive output or metrics;
  the override does.
- "Zet terug" removes the override and returns `superseded` suggestions to
  `pending`. Accepted ones were never touched.

**Splitting and joining.** The user may type several sentences: the metrics
already carry one `sdl_values` / `cwpc_values` entry per sentence, and
`getEffectiveSentenceLevels` shows one marker per resulting sentence, as for
a split variant today. Joining two sentences works by moving the second
sentence's words into the first, and saving the second as empty. An empty
override deletes the sentence: empty metrics, as for the absorbed half of a
merge, and no output. This keeps every sentence a fixed slot (no reindexing),
which is what makes the rest of the editor safe.

**Interaction with merges and lists.**
- A sentence absorbed by an accepted connective merge has no own text: the
  "Bewerk zin" button edits the merged sentence, stored as the override of the
  first sentence. The absorbed slot stays absorbed. Undoing the merge first
  asks to remove the override ("Uw eigen tekst voor deze zin vervalt").
- A sentence with an accepted bulleted list: no free editing in v1 (the list
  is structural, see `design-enumeration-to-bullets.md`). The button explains:
  "Zet eerst de opsomming terug."
- Headings, quotes and list items stay read-only in v1.

**Backend.** Nothing new. `/sentence-metrics` already accepts up to 2,000
characters and returns per-sentence values. nginx gives it a burst of 30 at
60 requests per minute (`deploy/strato-nginx-lint-ii.conf`). Phase 2 scores
once per Toepassen, well within that.

### Phase 3: live score while typing

The textarea shows the sentence score as the user types, which was Merel's
"watch the score drop" wish. A debounce of 1 second after the last keystroke,
only for changed text, at most one request in flight. A fast typist pausing
every few seconds stays far below 60 per minute. On a 429 or a time-out the
line says "score volgt bij Toepassen" and stops trying until the next apply.

Built 2026-11-27 (`SuggestionPopupController._startLiveScore`,
`EditorController.draftSentenceScore`), in both edit boxes: a whole sentence
and "Bewerk" on a suggestion. The line sits above the text box, dims while
the draft is ahead of it, and compares with the original sentence, like the
line after Toepassen. A draft scored while typing is kept, so Toepassen then
needs no request of its own; a draft that failed is not marked as failed, so
Toepassen still tries once. The sentence as it reads and a rewrite's own
variants are shown without a request. It is tied to `free-edit`, so the
"Bewerk" box on a frozen study page is unchanged. Not yet on an iPhone.

### Phase 4 (optional): new suggestions for an edited sentence

"Nieuwe suggesties voor deze zin" sends one sentence through the suggestion
engine. This needs a backend route (a one-sentence `/analyze` job, using the
same job+poll pattern, never one long request). It does cost LLM calls, so
only on request, never automatically. Leave it until phases 2–3 have been
used.

## Frozen study pages

Free editing is OFF on `/frozen/<id>`: judges must all see the same task, and
an edit surface that participants did not have in the earlier items would
confound the study. The frozen page already knows its mode; the sentence popup
and "Verder bewerken" are not created there.

Even so, this is a frontend change while the study runs. The README in
`experiments/judges-2026/` asks to hold frontend deploys or record them.
Either deploy after the study, or deploy with the feature provably inert on
frozen pages, and record the date and `?v=` numbers there.

If free editing is later turned on for a study, the interaction log needs new
events: `free_edit_start`, `free_edit_applied` (with the text),
`free_edit_cancelled`, `free_edit_reverted`. The page-hide state snapshot then
also carries the overrides.

## Tests

- Node (existing editor test setup): override output and metrics; a
  `superseded` state and its undo; an empty override as a deletion; editing a
  merged sentence; the summary counts; `getEditedText()` with overrides.
- Chrome against a local server: edit, score, undo, copy.
- iPhone with `?debug=1`: textarea focus and the keyboard inside the pinned
  popup, and no errors after Toepassen (the WebKit trap from 2026-09-25).
- Bump `?v=N` on every changed JS/CSS file.

## Open questions

1. Phase 1 alone first, or phases 1 and 2 together? Phase 1 is tiny and
   answers Jorien's level-1 gap more directly. Phase 2 answers the request
   itself.
2. Should a free edit be possible on a sentence while its suggestions are
   still pending, or only after the user has accepted or ignored them? The
   proposal allows it (and supersedes them), which is the least friction.
3. Deploy timing against the judges study.
