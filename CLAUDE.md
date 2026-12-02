# LiNT-II — notes for Claude Code sessions

Dutch readability analysis (LiNT score, spaCy `nl_core_news_lg`) + LLM-generated
readability suggestions with an interactive editor. Backend `api.py` (FastAPI),
suggestion engine `src/lint_ii/llm/`, frontend `src/visualizer/` +
`editor_demo.html`. Live demo: https://lint-ii.valkuil.net (Strato box, systemd).

## Two working sides — coordination

Sessions run on Antal's Mac (`~/Software/lint_ii`) and on the Strato box
(`antalb@85.215.105.128`, `~/servers/lint_ii`). **Both push to `fork` main
(antalvdb/lint_ii): always `git fetch fork && git rebase fork/main` before
pushing.** Don't assume the other side is idle.

- **Box side** has: the live service, `journalctl -u net.valkuil.lint-ii`,
  provider keys in `/etc/lint-ii/lint-ii.env` (`MISTRAL_API_KEY`,
  `HETZNER_API_KEY` — never commit), instant deploys. Prompt-iteration and
  deploy/verify work belongs here.
- **Mac side** has: the historical eval result files (gitignored), Claude's
  project memory, the py311 conda env for local pipeline checks
  (`/Users/antalb/opt/miniconda3/envs/py311/bin/python`, `sys.path` → `src`).

## Box operations

- Deploy: `git pull` + `sudo systemctl restart net.valkuil.lint-ii`
  (kickstart-style restarts do not re-read the env file; systemd restart does).
- **Current live provider (since 2026-12-02): `LINT_PROVIDER=mistral`**,
  `LINT_II_LLM_MODEL=mistral-large-2512`, `LINT_II_MISTRAL_TEMPERATURE=0.3`
  (the settings of the 2026-11-06 re-run), reasoning effort unset. The
  Hetzner env file is kept as `/etc/lint-ii/lint-ii.env.hetzner`. When
  appending to the env file, check that it ends in a newline first: a
  `tee -a` once glued a new line onto the LanguageTool URL.
- Live provider until 2026-12-02: `LINT_PROVIDER=hetzner` → Qwen (Qwen3.6-35B-A3B-FP8),
  temperature 0.3, thinking OFF (`chat_template_kwargs enable_thinking:false` —
  thinking ON burns max_tokens and yields 0 suggestions; see providers.py).
  Since 2026-10-14 Hetzner REPORTS the model as `Qwen/Qwen3.6-35B-A3B`
  (no `-FP8`; see `LLM_USAGE` lines) though we still request the FP8 name.
  A set-1 re-run on 2026-11-04 found no quality change (`scripts/eval/README.md`).
  **Hetzner is ending the experiment** (mail 2026-11-04): the old base URL
  `/api/v1` stops working on 2026-11-10 (the code now defaults to `/v1`,
  override with `LINT_II_HETZNER_BASE_URL`); the experiment ends on
  2026-12-08; the official product that replaces it will NOT offer Qwen.
  The live demo moved to Mistral on 2026-12-02 for that reason. Frozen study pages
  make no LLM calls and are unaffected.
- Mistral (the UU-licensed alternative, `LINT_PROVIDER=mistral`) was blocked
  2026-09-25 to 2026-10-12 (402 `billing_customer_monthly_spending_limit_reached`,
  a UU-wide credit issue, not our keys). **Working again as of 2026-10-12.**
  Always **pin a dated model via `LINT_II_LLM_MODEL`** rather than the code
  default `mistral-large-latest`: that alias moves (on 2026-10-12 it pointed
  at `mistral-large-2512`, while a newer `mistral-large-4` was already listed),
  and which Large answered in the July 2026 Mistral era cannot be recovered
  (every result file from then predates `c7fdb54`, which first serialized
  `Suggestion.model`). Check the alias with `GET /v1/models` (`aliases` field).
  Credits are UU's budget: ask before large runs.
  `mistral-large-4` is a reasoning model: set
  `LINT_II_MISTRAL_REASONING_EFFORT=none` for it (thinking otherwise eats
  max_tokens); `mistral-large-2512` rejects that parameter, so leave it unset
  there. Eval 2026-10-12 (`scripts/eval/README.md`): both match Qwen's recall
  but invent d/t spelling errors (`vindt u → vind u`); prefer 2512.
  The d/t guard is now in (`24a446a`, `_breaks_finite_agreement`), and URL /
  e-mail tokens no longer fire word swaps (Large 2512 turned them into
  "de website"). Re-run 2026-11-06: 2512 + guards matches Qwen's recall at
  ~2-3 points lower precision; it became the live provider on 2026-12-02.
- Result cache: disk-persisted (`~/.cache/lint-ii/result_cache.json`), survives
  restarts BY DESIGN; the key includes the running git commit + model name, so
  deploys invalidate naturally and startup re-warms the example texts.
- Hetzner rate limits: **since Oct 2026 the cap is ~20 REQUESTS/min**, not
  the old output-token cap (60k tokens/60s). Measured 2026-10-15: a sequential
  eval run (~25 req/min, only ~1.7k output tokens/min) got 429s on 18% of
  calls (51/286) and 39 of 112 analyses came back incomplete. History from the
  live log: 0.2% (Aug), 1.2% (Sep, peaking on busy days), 18% (Oct, under eval
  load). One long text can exceed 20 calls/min on its own, so
  `HetznerProvider` now RETRIES 429/5xx (`LINT_II_HETZNER_RETRIES`, default 4;
  backoff 5/10/20/40s with jitter, honours Retry-After), logging one
  `PROVIDER_RETRY` warning per retry; `run_eval.py`'s validity gate subtracts
  those, so a recovered call is not counted as a failure. Expect slower
  analyses under load rather than missing suggestions, and SLOW eval runs:
  don't run evals against the live service while testers are active (they
  share the cap). Participants on frozen study pages do NOT share it: those
  pages make no LLM calls (accept/ignore/variant choice re-scores in the
  browser from the snapshot's precomputed metrics; an edit is scored by
  `/sentence-metrics`, spaCy only). Some non-prose inputs 422
  (expected, not retried). Probes EXCLUDE failed calls from their
  denominators, so 429 losses make two runs' observation counts differ —
  compare those before comparing rates. Hetzner also serves `Qwen3.8-27B`;
  measured, it is better on semantic swaps but worse on `koeling→koelkast` and
  ~3.7x slower, so we stayed on Qwen3.6 (see `scripts/eval/README.md`).
- Token accounting: every provider call logs one `LLM_USAGE` line at INFO
  (counts + model only, no text, so it is safe to leave on). Hetzner has no
  usage endpoint (`/api/v1/usage` is 404), so this log is the only record.
  Monthly totals:
  `grep -oP 'LLM_USAGE .*\btotal=\K\d+' /var/log/lint-ii/app.log | paste -sd+ | bc`
  Before 2026-09-11 nothing was logged; usage for Jul–Sep 2026 could only be
  ESTIMATED (~6,200 API calls ≈ 2–4M tokens/month, mostly eval runs and probe
  traffic rather than testers). A provider returning no usage block logs
  `total=?`, so gaps are visible instead of silently summing as zero.
- TLS (nginx + Let's Encrypt, `lint-ii.valkuil.net`): renewal is automatic via
  `certbot.timer`, with a deploy hook at
  `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh` that runs
  `nginx -t && systemctl reload nginx`. **Keep that hook**: without it certbot
  writes the renewed cert but nginx serves the old one from memory until
  something restarts it, so the site expires anyway. The cert died once
  (2026-08-23) because it had been issued with `authenticator = manual` +
  `pref_challs = dns-01`, which certbot cannot renew unattended — the timer ran
  daily and silently skipped it for three months. It is now `authenticator =
  nginx`; if you ever re-issue, do NOT go back to a manual challenge. The
  single-name cert has no wildcard, so http-01 is fine.
  Diagnose with: `echo | openssl s_client -connect lint-ii.valkuil.net:443
  -servername lint-ii.valkuil.net 2>/dev/null | openssl x509 -noout -dates`,
  then `sudo certbot renew --dry-run`. Real errors are in
  `/var/log/letsencrypt/` (root-only).

- Frozen analyses (study items for human judges, see
  `experiments/judges-2026/`): `scripts/freeze_analysis.py FILES` runs each
  text through the local `/analyze` and stores the result in
  `~/.local/share/lint-ii/frozen/<16-digit id>.json` (`LINT_II_FROZEN_DIR`),
  served read-only at `/frozen/<id>`. The directory is outside the repo on
  purpose, so deploys never touch it: **never delete it while a study runs**,
  and back it up with the study data. There is no HTTP route that creates a
  snapshot. The frontend is live code, not frozen: a UI change during a
  study changes what judges see, so hold frontend deploys (or note them)
  while one is running.
  Interactions on a frozen page are LOGGED (participants consent via the
  survey): the page posts popup opens, accept/ignore/undo, edits, copy and a
  full-state snapshot on page hide to `POST /frozen/<id>/log`, which appends
  JSON lines to `<frozen dir>/logs/<id>.jsonl`. The participant code is the
  page's `?p=` query parameter (the embedding LimeSurvey fills it, e.g.
  `?p={TOKEN}`) and is stored verbatim on every line; it links the log to
  the survey answers. These logs are study DATA: back them up, never delete.

## Hard-won rules — do not undo

- `/analyze` is job+poll (`POST` returns `job_id`, client polls
  `/analyze-result/{id}`). Never collapse it back into one long request:
  iOS WebKit aborts long requests and mobile breaks.
- Every iPhone browser (Chrome iOS included) runs WebKit, which differs from
  desktop Chrome in ways the desktop tests cannot show. Known case: WebKit
  throws NoModificationAllowedError on an `outerHTML` assignment to an element
  that sits directly in a shadow root (the summary card, 2026-09-25: it
  silently broke every update after it on iPhones). Swap via `<template>` +
  `replaceWith` instead. To see errors on a phone, open the tool with
  `?debug=1`: they appear in a panel at the bottom of the page.
- Keep the `Cache-Control: no-cache` middleware for HTML responses, and bump
  the `?v=N` query strings on EVERY frontend JS/CSS change (they're the only
  cache busting).
- Hunspell `suggest()` is skipped for words > 14 chars (`_SUGGEST_MAX_LEN`) —
  spylls explodes combinatorially on long unknown compounds (minutes of CPU,
  invisible to all watchdogs). Don't raise it casually.
- Hard constraints on LLM output need DETERMINISTIC post-filters, not prompt
  lines (conjunction-split guard, URL guard, invented-content guard, relation
  whitelist, `_correction_plausible`, the word-family guard, the
  form-of-address guard `_introduces_other_address`). Prompt-only rules
  were tried and failed. Related lesson: rhetorical questions in a
  structured-output prompt make Qwen answer in prose and break block parsing.
- When a prompt rule IS the right tool, Qwen moves on WORKED EXAMPLES, not on
  abstract guidance. `8397cae` fixed the connective gevolg gap with a delay and
  a measure example; the same session proved the converse by testing the
  rewritten guard clause on its own (the "simpele opeenvolging" narrowing that
  `0041a47` was built around) — scored identically to base. `0041a47`'s
  rhetorical question was correctly blamed for the collapse, but its underlying
  premise, that the clause suppressed temporal consequences, was simply wrong.
  Don't re-derive it: reach for an example before reaching for a sentence of
  explanation.
- Prompt examples LEAK LEXICALLY into nearby inputs. A connective example
  opening "De zaal was tot de laatste stoel gevuld" knocked corpus5 conn-4
  ("De zaal was ... toch uitverkocht") from 5/5 to 1/5; rewording restored 6/6.
  Keep new example vocabulary clear of corpus/tester text — a shared common
  noun is usually fine, a repeated phrase is not — and check with
  `python3 scripts/eval/connective_probe.py --audit`.
- "Not in SUBTLEX/Hunspell" does NOT mean "not a word" — Dutch productive
  compounds are routinely missing from both while being perfectly correct.
- Before trusting any eval delta or live probe: verify the fix is actually
  deployed (git HEAD on the box + fresh service start + a probe). Stale-deploy
  false conclusions have cost multiple debug cycles.
  **`/health` now answers this directly**: `commit` is the code the process is
  RUNNING (captured at import), `disk_commit` is what is checked out, and
  `restart_needed` is true when they differ. Check it after every merge —
  `curl -s https://lint-ii.valkuil.net/health`. The frontend is served from disk
  per request, so after an unrestarted merge the site LOOKS updated while the
  backend is not (2026-09-25: 39607ff sat undeployed for an hour and was caught
  only because Antal saw old behaviour in the UI).

## Feature gates & env (set in /etc/lint-ii/lint-ii.env on the box)

- `LINT_II_CONNECTIVES=1` — the connective pass is OFF by default; the live box
  has it on. Any local engine experiment that should include connectives needs
  this set, or the pass silently returns nothing.
- `LINT_II_LANGUAGETOOL_URL=http://127.0.0.1:8081` — spelling pass via a
  LOCAL LanguageTool server (`net.valkuil.languagetool`, Java, ~1.2 GB;
  install in `deploy/linux/README.md`). Off when unset; a down server only
  logs `LANGUAGETOOL_ERROR`. One-token fixes only (word joins like
  "politie agent" need a frontend change, held during the study);
  dictionary flags pass the Hunspell gates. Never use the public
  languagetool.org API: tester texts can hold PII.
- `LINT_II_SWAP_JUDGE=1` — verification pass that drops meaning-changing
  word_frequency swaps (backlog item 2). OFF by default in code, and the box
  env file sets it to 0, so it is inactive in production (turned off after the
  set-4 run: ~2 false alarms per ~40 swaps whatever the wording, and each
  prompt fix relocated the errors rather than removing them). It only ever removes
  suggestions: measured on set 5 it dropped 3 meaning-changing swaps and 1
  legitimate one, and a false alarm on a single-suggestion item costs the whole
  item. Turn it on deliberately, and re-read the calibration table in
  `scripts/eval/README.md` before changing its prompt.
- `LINT_II_LEVEL1_REWRITES=0` / `LINT_II_ABSTRACT_NOUNS=0` (both OFF by
  default, from the Kleijn judge passes, README item 8): a level-1 document
  gets only word swaps and spelling (every rewrite type was net harmful there,
  whatever the sentence's own level), and a sentence whose only trigger is
  abstract_nouns gets no rewrite (61-80% harmful at every level). Set to 1 to
  restore the old behaviour.
- Other knobs: `LINT_II_LLM_TIMEOUT` (watchdog, 300s), `LINT_II_MAX_PENDING_JOBS`
  (flood guard, 12), `LINT_II_HETZNER_TEMPERATURE` (0.3),
  `LINT_II_MISTRAL_TEMPERATURE` (0.7 — the value every Mistral-era baseline in
  `scripts/eval/README.md` was measured at, so it stays the default; set it to
  0.3 when comparing against Qwen, or temperature is confounded with model),
  `LINT_II_LOG_LEVEL` (INFO; DEBUG logs full prompts+responses — the fastest way
  to see raw Qwen output during prompt iteration, but don't leave it on: tester
  texts would pile up in the logs).
- `LINT_CONSOLIDATE_REWRITES` — consolidated per-sentence rewrites, default ON.
- Anthropic (`LINT_PROVIDER=anthropic`, key `ANTHROPIC_API_KEY` in the env
  file; $100 credit as of 2026-10, so budget-bound): default model
  `claude-haiku-5-5` (~$0.10/$0.50 per M tokens, ~$0.005 per analysis;
  Opus 5.5 is ~40x that). `LINT_II_LLM_MODEL` switches model,
  `LINT_II_ANTHROPIC_EFFORT` sets thinking depth (default `low`). Current
  Claude models ALWAYS think and REJECT temperature, so Anthropic runs are
  not temperature-matched with Qwen (0.3) or Mistral (0.7) baselines; say so
  in any comparison. Don't run a full-pipeline test instance on an expensive
  model casually: startup warm-up alone analyses the four example texts
  (18 Opus calls ≈ $0.21 before it was stopped, 2026-10-11).
  Measured against Qwen on all five eval sets (2026-10-12, `scripts/eval/README.md`
  "Claude Haiku 5.5 vs Qwen3.6"): slightly lower recall, fewer connectives,
  better swap semantics; `medium` effort bought nothing. Live stayed on Qwen at the time.

## Product context (why this exists)

Concept test of LiNT-driven LLM readability suggestions with academic testers
(Henk Pander Maat — LiNT's author, Merel Scholman, gemeente staff). Their open
feature asks, in Antal's order of interest: editable/intermediate splits (a
2-sentence middle option; suggestions editable in place), a tone/genre
selector, interaction logging (needs a consent checkbox). The tool's privacy
positioning matters: tester texts can contain PII, and the cloud providers see
whatever is analyzed — flag this before analyzing real letters.

## Eval harness

Self-diagnosis unit in `scripts/eval/` — see `scripts/eval/README.md` for the
workflow, corpus inventory, cross-set results and the current backlog.
From the box, run it against `--base http://127.0.0.1:8000` (bypasses the
nginx edge rate limits). Judging is LLM-as-judge: Claude reads the results
file and scores each suggestion wrong / debatable / right.

## Conventions

- Commit messages: conventional-commit style (`fix(llm): ...`), body explains
  the why; end with the Claude co-author trailer when Claude authors.
- On the Mac, `git commit --no-gpg-sign` (Antal's signing key expired).
