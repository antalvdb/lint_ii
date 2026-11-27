import { css } from './core/stylesheet.js?v=41'
import { PopupController } from './core/popup.js'
import { WheelHandlerMixin } from './core/wheel-handler.js'
import { StatsData, StatsSpecs } from './core/stats.js?v=2'
import { EditorController } from './core/editor.js?v=41'
import { SuggestionPopupController } from './core/suggestion-popup.js?v=25'
import { computeWordDiff, stripToken, suggestionTokens, capitalizeToken, rightToLeft } from './core/word-diff.js?v=3'

// Suggestion types whose suggested_text is a complete, self-punctuated rewrite
// of the whole sentence. For these the diff is a visualization only, so the
// original's boundary punctuation must not be grafted onto the new tokens.
// Mirrors editor.js COMPOSABLE_REWRITE_TYPES (enumeration accepts as a block,
// not via word diff, so it is not listed here).
const FULL_REWRITE_TYPES = new Set([
    'sentence_rewrite', 'max_sdl', 'content_words_per_clause',
    'abstract_nouns', 'passive', 'subordinate_clause', 'sentence_length',
])


export class LintIIVisualizer extends HTMLElement {
    static get observedAttributes() {
        return ['view', 'mode', 'free-edit']
    }

    constructor() {
        super()
        this.attachShadow({ mode: "open" })
        this._currentView = 'sentences'
        this._mode = 'analysis'  // 'analysis' or 'editor'
        this._editorController = null
        this._suggestionPopupController = null
    }

    connectedCallback() {
        if (this._data) {
            this.render()
            this.applyWheelHandling()
        }
    }

    disconnectedCallback() {
        this.removeWheelHandling()
        if (this._docClickHandler) {
            document.removeEventListener('click', this._docClickHandler)
            this._docClickHandler = null
        }
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (name === 'view' && newValue) {
            this._currentView = newValue
            if (this.isConnected) {
                this.updateViewVisibility()
                this.updateToggleButton()
            }
        }
        if (name === 'mode' && newValue) {
            this._mode = newValue
            if (this.isConnected && this._data) {
                this.render()
            }
        }
        if (name === 'free-edit' && this.isConnected && this._data) {
            this.render()
        }
    }

    /** Free editing of sentences and "Verder bewerken" (the free-edit
     *  attribute). The page leaves it off on frozen study analyses. */
    get freeEdit() {
        return this.hasAttribute('free-edit')
    }

    get mode() {
        return this._mode
    }

    get isEditorMode() {
        return this._mode === 'editor'
    }

    applyWheelHandling() {
        const contentArea = this.shadowRoot.querySelector('#content-area')
        if (contentArea) {
            Object.assign(contentArea, WheelHandlerMixin)
            contentArea.addWheelHandling()
        }
    }

    removeWheelHandling() {
        const contentArea = this.shadowRoot?.querySelector('#content-area')
        if (contentArea?.removeWheelHandling) {
            contentArea.removeWheelHandling()
        }
    }

    set data(value) {
        this._data = value
        this._editorController = null

        // With free editing, a text without suggestions can still be edited.
        if (value.suggestions?.suggestions?.length > 0 || (this.freeEdit && this.isEditorMode)) {
            this._editorController = new EditorController(value)
        }

        if (this.isConnected) {
            this.render()
        }
    }

    async loadFromUrl(url) {
        const response = await fetch(url)
        this.data = await response.json()
    }

    /**
     * Number of actionable suggestions the user can see and act on (highlighted
     * clusters), for the "N suggesties gevonden" headline. Falls back to 0 when
     * there is no editor (analysis-only result).
     */
    get actionableSuggestionCount() {
        return this._editorController ? this._editorController.clusterCounts.total : 0
    }

    /**
     * Add one suggestion progressively without a full re-render.
     * On the first call (switching from analysis→editor mode) a full render
     * is needed to add the toolbar and wire event listeners; subsequent calls
     * only re-render the affected sentence.
     */
    addSuggestion(suggestion) {
        if (!this._data.suggestions) {
            this._data.suggestions = { suggestions: [], triggers_found: 0, triggers_processed: 0, model: '' }
        }
        this._data.suggestions.suggestions.push(suggestion)

        const wasEditorMode = this.isEditorMode
        this._mode = 'editor'

        const scrollTop = this.shadowRoot.querySelector('#content-area')?.scrollTop ?? 0

        if (!wasEditorMode || !this._editorController) {
            this._editorController = new EditorController(this._data)
            this.render()
        } else {
            this._editorController.addSuggestion(suggestion)
            this._rerenderSentence(suggestion.sentence_index)
            this.updateEditorToolbar()
            this.updateTextSummary()
        }

        const contentArea = this.shadowRoot.querySelector('#content-area')
        if (contentArea) contentArea.scrollTop = scrollTop
    }

    _rerenderSentence(sentenceIdx) {
        const view = this.shadowRoot.querySelector('[data-view="sentences"]')
        if (!view) return
        const sentenceEls = view.querySelectorAll(':scope > .sentence')
        if (!sentenceEls[sentenceIdx]) return
        const tmp = document.createElement('span')
        tmp.innerHTML = this.renderSentence(this._data.sentences[sentenceIdx], sentenceIdx)
        view.replaceChild(tmp.firstElementChild, sentenceEls[sentenceIdx])
    }

    switchView(view) {
        this._currentView = view
        this.updateViewVisibility()
        this.shadowRoot.querySelector('.popup').classList.remove('visible')

        const toggle = this.shadowRoot.querySelector('.view-toggle')
        const targetView = view === 'sentences' ? 'stats' : 'sentences'
        toggle.dataset.targetView = targetView
        toggle.textContent = view === 'sentences' ? 'Σ' : '¶'
    }

    updateViewVisibility() {
        this.shadowRoot.querySelectorAll('[data-view]').forEach(view => {
            view.hidden = view.dataset.view !== this._currentView
        })
    }

    updateToggleButton() {
        const toggle = this.shadowRoot.querySelector('.view-toggle')
        if (toggle) {
            const targetView = this._currentView === 'sentences' ? 'stats' : 'sentences'
            toggle.dataset.targetView = targetView
            toggle.textContent = this._currentView === 'sentences' ? 'Σ' : '¶'
        }
    }

    setupEventListeners() {
        // View toggle buttons
        this.shadowRoot.querySelector('.view-toggle').addEventListener('click', (e) => {
            this._logInteraction('view', { view: e.target.dataset.targetView })
            this.switchView(e.target.dataset.targetView)
        })

        const contentArea = this.shadowRoot.querySelector('#content-area')
    }

    render() {
        this.shadowRoot.innerHTML = `
            <style>
                ${css}
            </style>
            <header>
                <h1>
                    <span style="--index: 0">i</span><span style="--index: 1">N</span><span style="--index: 2">T</span>-<span style="--index: 0">I</span><span style="--index: 2">I</span>
                </h1>
                ${this.renderDocumentScores()}
                ${this.renderLevelLegend()}
                <button class="view-toggle" data-target-view="${this._currentView === 'sentences' ? 'stats' : 'sentences'}">
                    ${this._currentView === 'sentences' ? 'Σ' : '¶'}
                </button>
            </header>
            ${this.isEditorMode ? this.renderEditorToolbar() : ''}
            ${this.renderTextSummary()}
            <div id="content-area">
                <div data-view="sentences">
                    ${this.renderBlocks()}
                </div>
                <div data-view="stats"></div>
            </div>
            <div class="popup"></div>
            ${this.isEditorMode ? '<div class="suggestion-popup"></div>' : ''}
        `
        this.updateViewVisibility()
        this.setupEventListeners()
        this.renderStats()

        // Setup suggestion popup controller in editor mode
        if (this.isEditorMode && this._editorController) {
            const suggestionPopup = this.shadowRoot.querySelector('.suggestion-popup')
            this._suggestionPopupController = new SuggestionPopupController(
                suggestionPopup,
                this._editorController,
                // The live score while typing comes with free editing, so a
                // frozen study page keeps the edit box its judges have seen.
                { freeEdit: this.freeEdit,
                  scoreText: this.freeEdit ? text => this._fetchSentenceMetrics(text, 8000) : null }
            )
            this.setupEditorEventListeners()
        }
    }

    /**
     * Fetch metrics for text the backend did not score up front (an edited
     * suggestion, or a merge composed with one) and hand them to the editor,
     * which re-announces the affected suggestions so the score updates. A
     * failed text is marked and not retried. Responses for an editor that has
     * since been replaced (a new analysis) are dropped.
     */
    _requestMissingMetrics() {
        const editor = this._editorController
        if (!editor?.textsNeedingMetrics) return
        if (!this._metricsInFlight) this._metricsInFlight = new Set()
        for (const text of editor.textsNeedingMetrics()) {
            if (this._metricsInFlight.has(text)) continue
            this._metricsInFlight.add(text)
            this._fetchSentenceMetrics(text)
                .then(metrics => {
                    if (this._editorController === editor) editor.setTextMetrics(text, metrics)
                })
                .catch(err => {
                    if (this._editorController === editor) editor.markMetricsFailed(text, err.message)
                })
                .finally(() => this._metricsInFlight.delete(text))
        }
    }

    /**
     * Score a text through /sentence-metrics (spaCy only, no LLM). Resolves
     * with its metrics; rejects with an Error whose message is a short reason
     * fit to show ("fout 429", "time-out", "netwerkfout"). A stalled mobile
     * connection must end as a visible failure, not an endless "score wordt
     * berekend…", hence the time-out. The call itself takes milliseconds.
     */
    _fetchSentenceMetrics(text, timeoutMs = 15000) {
        const timeout = new AbortController()
        const timer = setTimeout(() => timeout.abort(), timeoutMs)
        return fetch('/sentence-metrics', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: timeout.signal,
        })
            .then(r => r.ok ? r.json() : Promise.reject(new Error(`fout ${r.status}`)))
            .catch(err => {
                const reason = err.name === 'AbortError' ? 'time-out'
                    : /^fout \d+$/.test(err.message) ? err.message : 'netwerkfout'
                console.warn('sentence-metrics failed:', reason, err)
                throw new Error(reason)
            })
            .finally(() => clearTimeout(timer))
    }

    renderEditorToolbar() {
        if (!this._editorController) return ''

        const counts = this._editorController.clusterCounts
        return `
            <div class="editor-toolbar">
                <div class="suggestion-counts">
                    <span class="count-item pending">
                        <span class="count-badge">${counts.pending}</span>
                        <span class="count-label">in behandeling</span>
                    </span>
                    <span class="count-item accepted">
                        <span class="count-badge">${counts.accepted}</span>
                        <span class="count-label">geaccepteerd</span>
                    </span>
                    <span class="count-item ignored">
                        <span class="count-badge">${counts.ignored}</span>
                        <span class="count-label">genegeerd</span>
                    </span>
                </div>
                <div class="toolbar-actions">
                    ${this.freeEdit ? `<button class="continue-edit-btn" title="Zet de tekst met je wijzigingen in het invoerveld, om verder te schrijven en opnieuw te analyseren">
                        Verder bewerken
                    </button>` : ''}
                    <button class="copy-result-btn" title="Kopieer bewerkte tekst">
                        Kopieer resultaat
                    </button>
                </div>
            </div>
        `
    }

    updateEditorToolbar() {
        if (!this._editorController) return

        const counts = this._editorController.clusterCounts
        const toolbar = this.shadowRoot.querySelector('.editor-toolbar')
        if (!toolbar) return

        const pendingBadge = toolbar.querySelector('.pending .count-badge')
        const acceptedBadge = toolbar.querySelector('.accepted .count-badge')
        const ignoredBadge = toolbar.querySelector('.ignored .count-badge')

        if (pendingBadge) pendingBadge.textContent = counts.pending
        if (acceptedBadge) acceptedBadge.textContent = counts.accepted
        if (ignoredBadge) ignoredBadge.textContent = counts.ignored
    }

    updateDocumentScore() {
        if (!this._editorController) return
        const { score, level } = this._editorController.computeUpdatedScore()
        const origScore = this._data.document_lint_score
        const origLevel = this._data.document_difficulty_level

        const scoreEl = this.shadowRoot.querySelector('.lint-score-value')
        const scoreOrig = this.shadowRoot.querySelector('.lint-score-orig')
        const levelBadge = this.shadowRoot.querySelector(
            '.document-scores [data-level] .level-badge'
        )
        const levelContainer = this.shadowRoot.querySelector(
            '.document-scores [data-level]'
        )
        const levelOrig = this.shadowRoot.querySelector('.level-orig')

        if (scoreEl && score != null) scoreEl.textContent = this._fmtScore(score)
        if (scoreOrig) {
            scoreOrig.textContent = `was ${this._fmtScore(origScore)}`
            scoreOrig.hidden = !(score != null && origScore != null && Math.abs(score - origScore) >= 0.05)
        }
        if (levelBadge && level != null) levelBadge.textContent = level
        if (levelContainer && level != null) levelContainer.dataset.level = level
        if (levelOrig) {
            levelOrig.textContent = `was ${origLevel}`
            levelOrig.hidden = !(level != null && origLevel != null && level !== origLevel)
        }
        this.updateTextSummary()
    }

    /**
     * Pop a transient score-delta badge next to the just-accepted change, so
     * the improvement registers even though the score bar in the header is
     * scrolled out of view while editing.
     */
    _flashScoreDelta(suggestionId, suggestion, delta, levelFrom, levelTo, anchorEl = null) {
        this.shadowRoot.querySelectorAll('.score-flash').forEach(el => el.remove())

        let anchor = anchorEl || this.shadowRoot.querySelector(
            `.suggestion-changed[data-suggestion-id="${suggestionId}"]`
        )
        if (!anchor && suggestion) {
            anchor = this.shadowRoot.querySelector(
                `[data-sentence-index="${suggestion.sentence_index}"]:not([data-split-part])`
            )
        }
        if (!anchor) return
        const rect = anchor.getBoundingClientRect()

        const sign = delta < 0 ? '−' : '+'
        const mag = Math.abs(delta).toFixed(1).replace('.', ',')
        const levelChanged = levelFrom != null && levelTo != null && levelFrom !== levelTo

        const flash = document.createElement('div')
        flash.className = 'score-flash ' + (delta < 0 ? 'improve' : 'worse')
        flash.innerHTML =
            `<span class="score-flash-delta">${sign}${mag}</span>` +
            (levelChanged ? `<span class="score-flash-level">niveau ${levelFrom}→${levelTo}</span>` : '')
        this.shadowRoot.appendChild(flash)

        flash.style.top = `${Math.max(8, rect.top - 6)}px`
        flash.style.left = `${Math.min(window.innerWidth - 130, rect.right + 8)}px`
        flash.addEventListener('animationend', () => flash.remove())
    }

    updateSentenceScore(sentenceIndex) {
        if (!this._editorController) return

        // Remove split-sentence elements from a previous accept of this sentence
        this.shadowRoot.querySelectorAll(
            `[data-sentence-index="${sentenceIndex}"][data-split-part]`
        ).forEach(el => el.remove())

        // A sentence the user deleted has no score of its own.
        if (this._editorController.getUserText?.(sentenceIndex) === '') return

        const levels = this._editorController.getEffectiveSentenceLevels(sentenceIndex)
        const sentenceEl = this.shadowRoot.querySelector(
            `[data-sentence-index="${sentenceIndex}"]:not([data-split-part])`
        )
        if (!sentenceEl) return

        const { level } = levels[0]
        sentenceEl.dataset.level = level != null ? String(level) : ""
        const badge = sentenceEl.querySelector(".level-badge")
        if (badge && level != null) badge.textContent = level

        if (levels.length > 1) {
            this._applySentenceSplit(sentenceEl, sentenceIndex, levels)
        }
    }

    _applySentenceSplit(primaryEl, sentenceIndex, levels) {
        const wordEls = Array.from(primaryEl.querySelectorAll(".word"))
        if (wordEls.length < 2) return

        // Find split boundaries: word ending .!? followed by uppercase-initial word
        const splitPoints = []
        for (let i = 0; i < wordEls.length - 1; i++) {
            const text = wordEls[i].textContent.trim()
            const nextText = wordEls[i + 1].textContent.trim()
            if (/[.!?]$/.test(text) && /^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/.test(nextText)) {
                splitPoints.push(i)
                if (splitPoints.length >= levels.length - 1) break
            }
        }
        if (splitPoints.length === 0) return

        let insertAfter = primaryEl
        for (let p = 0; p < splitPoints.length; p++) {
            const partLevel = levels[p + 1] != null ? levels[p + 1].level : null
            const nextSplit = splitPoints[p + 1] != null ? splitPoints[p + 1] : wordEls.length - 1
            const partWords = wordEls.slice(splitPoints[p] + 1, nextSplit + 1)

            const newSentence = document.createElement("span")
            newSentence.className = "sentence"
            newSentence.dataset.level = partLevel != null ? String(partLevel) : ""
            newSentence.dataset.sentenceIndex = sentenceIndex
            newSentence.dataset.splitPart = p + 2

            const startGroup = document.createElement("span")
            startGroup.className = "sent-start-group"
            startGroup.innerHTML = "<span class=\"sent-start\"></span>"
            newSentence.appendChild(startGroup)

            for (const wordEl of partWords) {
                newSentence.appendChild(wordEl)
            }

            const endGroup = document.createElement("span")
            endGroup.className = "sent-end-group"
            endGroup.innerHTML = "<span class=\"sent-end\"></span>"
            const lvBadge = document.createElement("span")
            lvBadge.className = "level-badge"
            lvBadge.textContent = partLevel != null ? String(partLevel) : "?"
            endGroup.appendChild(lvBadge)
            newSentence.appendChild(endGroup)

            insertAfter.after(newSentence)
            insertAfter = newSentence
        }
    }

    /**
     * Announce a user interaction as a 'lint-interaction' event (the popup
     * controller emits the same kind). The component only reports; a page
     * that records interactions listens on document and does the logging.
     */
    _logInteraction(action, detail = {}) {
        this.dispatchEvent(new CustomEvent('lint-interaction', {
            bubbles: true, composed: true, detail: { action, ...detail },
        }))
    }

    /** The editor's full state, for a log snapshot: every suggestion's status,
     *  the edited text and the document score as the user now sees it. */
    interactionSnapshot() {
        const editor = this._editorController
        if (!editor) return null
        const states = {}
        for (const s of this._data?.suggestions?.suggestions || []) states[s.id] = editor.getState(s.id)
        const score = editor.computeUpdatedScore()
        return { states, user_texts: editor.userTexts, edited_text: editor.getEditedText(),
                 doc_score: score.score, doc_level: score.level }
    }

    setupEditorEventListeners() {
        // Copy result button
        const copyBtn = this.shadowRoot.querySelector('.copy-result-btn')
        if (copyBtn) {
            copyBtn.addEventListener('click', async () => {
                const editedText = this._editorController.getEditedText()
                this._logInteraction('copy_result', { text: editedText })
                try {
                    // Requires HTTPS or localhost
                    await navigator.clipboard.writeText(editedText)
                } catch {
                    // Fallback for plain HTTP contexts
                    const ta = document.createElement('textarea')
                    ta.value = editedText
                    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
                    document.body.appendChild(ta)
                    ta.select()
                    document.execCommand('copy')
                    document.body.removeChild(ta)
                }
                copyBtn.classList.add('copied')
                copyBtn.textContent = 'Gekopieerd!'
                setTimeout(() => {
                    copyBtn.classList.remove('copied')
                    copyBtn.textContent = 'Kopieer resultaat'
                }, 2000)
            })
        }

        // "Verder bewerken": hand the edited text to the page, which puts it
        // in the input box for another round of writing and analysis.
        const continueBtn = this.shadowRoot.querySelector('.continue-edit-btn')
        if (continueBtn) {
            continueBtn.addEventListener('click', () => {
                const text = this._editorController.getEditedText()
                this._logInteraction('continue_editing', { text })
                this.dispatchEvent(new CustomEvent('lint-continue-editing', {
                    bubbles: true, composed: true, detail: { text },
                }))
            })
        }

        // Baseline for the state diff in the interaction log.
        this._loggedStates = this.interactionSnapshot()?.states || {}

        // Baseline for score-delta flashes; reflects the current accepted
        // state so a re-render doesn't produce a spurious flash.
        const base = this._editorController.computeUpdatedScore()
        this._lastDocScore = base.score
        this._lastDocLevel = base.level

        // Listen for editor changes to update UI
        this._editorController.addEventListener('editor-change', (e) => {
            // The score request and the popup refresh run whatever happens in
            // the UI updates: an exception there (seen on iPhone, WebKit) used
            // to skip both, leaving an edit's popup on "score wordt berekend".
            // Log every status that changed, found by diffing all states:
            // an accept auto-ignores its alternatives without an event of
            // their own, and an arriving score re-announces a suggestion
            // whose status did not change at all.
            try {
                const snap = this.interactionSnapshot()
                for (const [id, status] of Object.entries(snap.states)) {
                    if (this._loggedStates?.[id] === status) continue
                    this._logInteraction('state', { suggestion_id: id, status,
                        cause: e.detail.suggestionId, doc_score: snap.doc_score, doc_level: snap.doc_level })
                }
                this._loggedStates = snap.states
            } catch (err) {
                console.error('interaction log failed:', err)
            }
            try {
                this._onEditorChange(e)
            } catch (err) {
                console.error('editor-change update failed:', err)
            } finally {
                this._requestMissingMetrics()
                this._suggestionPopupController?.refreshFor?.(e.detail.suggestionId)
                if (e.detail.sentenceIndex != null) {
                    this._suggestionPopupController?.refreshSentence?.(e.detail.sentenceIndex)
                }
            }
        })

        // Suggestion hover handling (cluster-aware, plus connective markers)
        const contentArea = this.shadowRoot.querySelector('#content-area')
        const showFor = (target) => {
            const connEl = target.closest('[data-connective-id]')
            if (connEl) {
                this._suggestionPopupController.showConnective(connEl.dataset.connectiveId, connEl)
                return true
            }
            const enumEl = target.closest('[data-enum-id]')
            if (enumEl) {
                this._suggestionPopupController.showEnumeration(enumEl.dataset.enumId, enumEl)
                return true
            }
            const wordEl = target.closest('[data-cluster-id]')
            if (wordEl) {
                this._suggestionPopupController.showCluster(wordEl.dataset.clusterId, wordEl)
                return true
            }
            return false
        }
        // Free editing: a word outside any suggestion opens its sentence. On
        // click only, so hovering over plain text stays quiet.
        const sentenceWordOf = (target) => {
            if (!this.freeEdit) return null
            const word = target.closest('.word')
            return word?.closest('[data-sentence-index]') ? word : null
        }

        contentArea.addEventListener('mouseover', (e) => {
            if (this._suggestionPopupController) showFor(e.target)
        })

        contentArea.addEventListener('mouseout', (e) => {
            const el = e.target.closest('[data-cluster-id],[data-connective-id],[data-enum-id]')
            if (el && this._suggestionPopupController) {
                this._suggestionPopupController.hide()
            }
        })

        // Show popup on tap (touch devices) — click also fires on desktop so this
        // complements hover without breaking it.
        contentArea.addEventListener('click', (e) => {
            if (!this._suggestionPopupController) return
            if (showFor(e.target)) return
            const word = sentenceWordOf(e.target)
            if (word) {
                const idx = Number(word.closest('[data-sentence-index]').dataset.sentenceIndex)
                this._suggestionPopupController.showSentence(idx, word)
            }
        })

        // Dismiss popup when tapping anywhere that is not a suggestion word/marker or the popup itself.
        this.shadowRoot.addEventListener('click', (e) => {
            if (!this._suggestionPopupController) return
            if (!e.target.closest('[data-cluster-id]') && !e.target.closest('[data-connective-id]')
                && !e.target.closest('[data-enum-id]') && !e.target.closest('.suggestion-popup')
                && !sentenceWordOf(e.target)) {
                this._suggestionPopupController._hideNow()
            }
        })

        // The shadowRoot listener never sees clicks outside the component
        // (e.g. on the page background), so those left the popup stuck open.
        if (this._docClickHandler) {
            document.removeEventListener('click', this._docClickHandler)
        }
        this._docClickHandler = (e) => {
            if (!this._suggestionPopupController) return
            if (e.composedPath().includes(this)) return
            this._suggestionPopupController._hideNow()
        }
        document.addEventListener('click', this._docClickHandler)
    }

    /** Bring the view in line with one editor change (accept, ignore, undo,
     *  or arrived metrics): status, toolbar, scores, merges, score flash. */
    _onEditorChange(e) {
        const { suggestionId, status } = e.detail
        const beforeScore = this._lastDocScore
        const beforeLevel = this._lastDocLevel
        if (e.detail.sentenceIndex != null) {
            this._onSentenceChange(e.detail.sentenceIndex, beforeScore, beforeLevel)
            return
        }
        try {
            this.updateSuggestionStatus(suggestionId, status)
        } catch (err) {
            // A diff-application failure on one sentence must not abort
            // the toolbar/score/split updates below, or the view is left
            // inconsistent (stale split parts render as duplicated text).
            console.error('updateSuggestionStatus failed:', err)
        }
        this.updateEditorToolbar()
        this.updateDocumentScore()
        const suggestion = this._editorController.getSuggestion(suggestionId)
        if (suggestion) this.updateSentenceScore(suggestion.sentence_index)
        // A rewrite of a merge's first sentence composes into the merged
        // text; if that merge is accepted, re-render it to reflect the graft.
        if (suggestion && suggestion.type !== 'connective') {
            const c = this._editorController.getConnectiveForFirstSentence(suggestion.sentence_index)
            if (c && this._editorController.getState(c.id) === 'accepted') {
                try {
                    this._renderMergedSentence(c.merges_sentences[0], c)
                    this.updateSentenceScore(c.merges_sentences[0])
                } catch (err) { console.error('merge recompose failed:', err) }
            }
        }
        // Reconcile connective chips/merged views with current state: an
        // accept elsewhere may have auto-ignored (or an undo revived) a
        // connective whose own change wasn't dispatched to this sentence.
        try { this._refreshConnectiveMarkers() } catch (err) {
            console.error('connective refresh failed:', err)
        }

        const after = this._editorController.computeUpdatedScore()
        // Suppress the WORSENING flash for edits that raise the score by
        // design — a connective merge or a compound split both lengthen the
        // sentence, which the red flash would misread as "you made it worse".
        // The popup explains the trade-off. An improving (green) flash still
        // shows, and ordinary rewrites are unaffected.
        const raisesByDesign = suggestion
            && (suggestion.type === 'connective' || suggestion.type === 'enumeration'
                || this._isCompoundSplit(suggestion))
        const suppressFlash = raisesByDesign && after.score != null
            && beforeScore != null && (after.score - beforeScore) > 0
        if (status === 'accepted' && !suppressFlash
            && beforeScore != null && after.score != null
            && Math.abs(after.score - beforeScore) >= 0.05) {
            try {
                this._flashScoreDelta(suggestionId, suggestion, after.score - beforeScore, beforeLevel, after.level)
            } catch (err) {
                console.error('score flash failed:', err)
            }
        }
        this._lastDocScore = after.score
        this._lastDocLevel = after.level
    }

    /** A free edit of a sentence, its undo, or its arrived score: re-render
     *  the sentence, the chips of merges it is part of, the toolbar and the
     *  scores, and flash the change in the document score. */
    _onSentenceChange(idx, beforeScore, beforeLevel) {
        this._replaceSentenceEl(idx)
        this.updateSentenceScore(idx)
        // A merge with this sentence as its second half shows its chip at the
        // start of this sentence; one with it as first half, at the next.
        try { this._refreshConnectiveMarkers() } catch (err) {
            console.error('connective refresh failed:', err)
        }
        this.updateEditorToolbar()
        this.updateDocumentScore()

        const after = this._editorController.computeUpdatedScore()
        if (beforeScore != null && after.score != null && Math.abs(after.score - beforeScore) >= 0.05) {
            // The sentence span has no box of its own; its words do.
            const anchor = this.shadowRoot.querySelector(
                `[data-sentence-index="${idx}"]:not([data-split-part]) .word`)
            try {
                this._flashScoreDelta(null, { sentence_index: idx }, after.score - beforeScore,
                    beforeLevel, after.level, anchor)
            } catch (err) {
                console.error('score flash failed:', err)
            }
        }
        this._lastDocScore = after.score
        this._lastDocLevel = after.level
    }

    updateSuggestionStatus(suggestionId, status) {
        const suggestion = this._editorController.getSuggestion(suggestionId)
        if (!suggestion) return

        if (suggestion.type === 'connective') {
            this._updateConnectiveStatus(suggestion, status)
            return
        }

        if (suggestion.type === 'enumeration') {
            this._updateEnumerationStatus(suggestion, status)
            return
        }

        const cluster = this._editorController.getClusterForSuggestion(suggestionId)
        if (!cluster) return

        const sentenceEl = this.shadowRoot.querySelector(
            `[data-sentence-index="${cluster.sentenceIdx}"]:not([data-split-part])`
        )
        if (!sentenceEl) return

        // If an enumeration is accepted on this sentence it owns the whole
        // sentence as a bulleted block. Render that and stop, so a co-accepted
        // word-level edit can never word-diff the enumeration's flat
        // suggested_text into an inline dash list.
        const acceptedEnum = this._editorController
            .getSuggestionsForSentence(cluster.sentenceIdx)
            .find(s => s.type === 'enumeration'
                && this._editorController.getState(s.id) === 'accepted')
        if (acceptedEnum) {
            this._renderEnumerationBlock(cluster.sentenceIdx, acceptedEnum)
            return
        }

        // Store original HTML on first modification
        if (!sentenceEl.dataset.originalHtml) {
            sentenceEl.dataset.originalHtml = sentenceEl.innerHTML
        }

        // Always restore to original first
        sentenceEl.innerHTML = sentenceEl.dataset.originalHtml

        // Tag every word with its cluster info (before applying diffs)
        const wordEls = Array.from(sentenceEl.querySelectorAll('.word'))
        for (let idx = 0; idx < wordEls.length; idx++) {
            const wCluster = this._editorController.getClusterForWord(cluster.sentenceIdx, idx)
            if (wCluster) {
                const cState = this._editorController.getClusterState(wCluster.id)
                const primaryId = [...wCluster.suggestionIds][0]
                wordEls[idx].dataset.clusterId = wCluster.id
                wordEls[idx].dataset.suggestionId = primaryId
                wordEls[idx].dataset.suggestionStatus = cState
            }
        }

        // Apply text diffs for all accepted suggestions in this sentence
        const allSuggestions = this._editorController
            .getSuggestionsForSentence(cluster.sentenceIdx)
        const accepted = allSuggestions.filter(s =>
            this._editorController.getState(s.id) === 'accepted'
            && s.type !== 'enumeration' && s.type !== 'connective'
        )

        if (accepted.length === 0) {
            delete sentenceEl.dataset.originalHtml
        } else {
            this._applyAcceptedDiffs(sentenceEl, accepted)
        }
    }

    /**
     * Compute word-level diffs for each accepted suggestion against the
     * original sentence using LCS, then apply all change regions.
     * Regions are applied right-to-left so index shifts don't interfere.
     * New spans and surviving cluster words are tagged with cluster state.
     */
    _applyAcceptedDiffs(sentenceEl, acceptedSuggestions) {
        const wordEls = Array.from(sentenceEl.querySelectorAll('.word'))
        const origTokens = wordEls.map(el => el.textContent)
        const origBare = origTokens.map(stripToken)

        // Collect all change regions from all accepted suggestions
        const allRegions = []
        for (const suggestion of acceptedSuggestions) {
            // Enumeration/connective are rendered by their own dedicated paths
            // (a bulleted block / a merged sentence), never as an inline word
            // diff of their flat suggested_text.
            if (suggestion.type === 'enumeration' || suggestion.type === 'connective') continue
            const sugTokens = suggestionTokens(suggestion.suggested_text)
            const sugBare = sugTokens.map(stripToken)

            const regions = computeWordDiff(origBare, sugBare, sugTokens, origTokens)
            for (const region of regions) {
                region.suggestion = suggestion
            }
            allRegions.push(...regions)
        }

        // Right to left, in the same order as editor._composeAcceptedText.
        allRegions.sort(rightToLeft)
        // anchor index -> first span placed there, so a later (further left)
        // region lands in front of it, as the export composes it.
        const firstPlacedAt = new Map()

        for (const region of allRegions) {
            // Regions from different accepted suggestions can interleave: an
            // earlier-applied region may have removed this region's anchor
            // word (insertBefore on a detached node throws). Walk forward past
            // removed words, then go in front of anything already placed there.
            let anchor = region.insertBeforeIdx
            while (anchor < wordEls.length && !wordEls[anchor].isConnected) anchor++
            const insertBefore = firstPlacedAt.get(anchor)
                ?? wordEls[anchor]
                ?? sentenceEl.querySelector('.sent-end-group')

            // Preserve punctuation and capitalization from deleted original words.
            const texts = [...region.newTexts]
            if (region.origIndices.length > 0 && texts.length > 0) {
                // Grafting the removed span's boundary punctuation onto the new
                // text is right for a localized word swap, but a full-sentence
                // rewrite already carries its own complete punctuation: the
                // original's internal commas (e.g. an in-line enumeration) must
                // NOT be stapled onto a word mid-rewrite. Skip the graft there.
                const graftPunct = !FULL_REWRITE_TYPES.has(region.suggestion.type)
                if (graftPunct) {
                    const lastOrig = wordEls[region.origIndices.at(-1)].textContent
                    const trailMatch = lastOrig.match(/([.,;:!?]+)$/)
                    if (trailMatch && !texts.at(-1).match(/[.,;:!?]$/)) {
                        texts[texts.length - 1] += trailMatch[1]
                    }
                    const firstOrig = wordEls[region.origIndices[0]].textContent
                    const leadMatch = firstOrig.match(/^([("'\u201c]+)/)
                    if (leadMatch && !texts[0].match(/^[("'\u201c]/)) {
                        texts[0] = leadMatch[1] + texts[0]
                    }
                }
                const firstOrig = wordEls[region.origIndices[0]].textContent

                // Preserve capitalization only at the sentence start: if the
                // FIRST word of the sentence is being replaced and it was
                // uppercase, capitalize the first new word to match. Applying
                // this mid-sentence would re-uppercase a word the LLM
                // deliberately lowercased (Henk: stray "Onze" in zin 8); the
                // real sentence start is fixed up again at the end of this method.
                const firstOrigLetter = firstOrig.replace(/^[("'\u201c]+/, '').charAt(0)
                if (region.origIndices[0] === 0 && firstOrigLetter && firstOrigLetter === firstOrigLetter.toUpperCase() && firstOrigLetter !== firstOrigLetter.toLowerCase()) {
                    const firstNew = texts[0]
                    const leadPunct = firstNew.match(/^[("'\u201c]*/)
                    const offset = leadPunct ? leadPunct[0].length : 0
                    if (offset < firstNew.length) {
                        texts[0] = firstNew.slice(0, offset) + firstNew.charAt(offset).toUpperCase() + firstNew.slice(offset + 1)
                    }
                }
            }

            // Get cluster for this suggestion to tag new spans
            const cluster = this._editorController.getClusterForSuggestion(region.suggestion.id)
            let placedHere = null

            for (const text of texts) {
                const span = document.createElement('span')
                span.className = 'word suggestion-changed'
                span.textContent = text
                span.dataset.suggestionId = region.suggestion.id
                span.dataset.suggestionStatus = 'accepted'
                if (cluster) span.dataset.clusterId = cluster.id
                sentenceEl.insertBefore(span, insertBefore)
                if (!placedHere) placedHere = span
            }
            if (placedHere) firstPlacedAt.set(anchor, placedHere)

            for (const idx of region.origIndices) {
                wordEls[idx].remove()
            }
        }

        // A region may have deleted the original sentence-initial words,
        // promoting a mid-sentence word to the front (e.g. "het Openbaar
        // Ministerie ..."). Make sure the sentence starts with a capital.
        const firstWord = sentenceEl.querySelector('.word')
        if (firstWord) {
            firstWord.textContent = capitalizeToken(firstWord.textContent)
        }
    }

    /**
     * Apply/undo a connective merge in the DOM. On accept, the first sentence
     * is rebuilt to show the merged text and the second (absorbed) sentence is
     * hidden. On ignore/reset, both sentences are re-rendered from current
     * editor state (which drops the marker if ignored, restores it if pending).
     * Kept separate from the per-sentence diff path, which can't span sentences.
     */
    _updateConnectiveStatus(suggestion, status) {
        const m = suggestion.merges_sentences || []
        if (m.length < 2) return
        const first = m[0], second = m[m.length - 1]

        if (status === 'accepted') {
            this.shadowRoot
                .querySelectorAll(`[data-sentence-index="${second}"]`)
                .forEach(el => el.classList.add('connective-absorbed'))
            this._renderMergedSentence(first, suggestion)
        } else {
            this._replaceSentenceEl(first)
            this.shadowRoot
                .querySelectorAll(`[data-sentence-index="${second}"][data-split-part]`)
                .forEach(el => el.remove())
            this.shadowRoot
                .querySelectorAll(`[data-sentence-index="${second}"]`)
                .forEach(el => el.classList.remove('connective-absorbed'))
            this._replaceSentenceEl(second)
        }
    }

    /** Reconcile every connective's on-screen state with the editor state.
     *  Handles cross-sentence side effects that the single dispatched change
     *  can't reach: a connective auto-ignored by accepting a competing rewrite
     *  (drop its chip / undo its merged view) or revived by an undo (restore its
     *  chip). A connective the user is directly acting on is already handled by
     *  _updateConnectiveStatus, so those cases are no-ops here. */
    _refreshConnectiveMarkers() {
        if (!this._editorController) return
        const ec = this._editorController
        for (const c of ec.connectiveSuggestions) {
            const state = ec.getState(c.id)
            const m = c.merges_sentences || []
            const second = m.length >= 2 ? m[m.length - 1] : null
            if (second == null) continue

            const secondAbsorbed = this.shadowRoot.querySelector(
                `[data-sentence-index="${second}"].connective-absorbed`)

            if (state === 'accepted') {
                // Ensure the merged view exists (normally applied on its own
                // accept; restore if a revive/relayout dropped it).
                if (!secondAbsorbed) this._updateConnectiveStatus(c, 'accepted')
                continue
            }

            // pending / ignored must NOT be in the merged view.
            if (secondAbsorbed) {
                this._updateConnectiveStatus(c, state)  // restores both sentences
                continue
            }
            const chip = this.shadowRoot.querySelector(
                `.connective-marker[data-connective-id="${c.id}"]`)
            if (state === 'pending' && !chip) {
                this._replaceSentenceEl(second)          // bring the chip back
            } else if ((state === 'ignored' || state === 'superseded') && chip) {
                chip.remove()
            }
        }
    }

    /** Apply/undo an enumeration in the DOM. On accept, the sentence element is
     *  replaced by a lead-in line + a bulleted list (all clickable to undo). On
     *  ignore/reset, the original sentence is restored (dropping the chip if
     *  ignored, keeping it if pending). getEditedText/export use _effectiveBlocks
     *  independently, so this only handles the on-screen view. */
    _updateEnumerationStatus(suggestion, status) {
        if (status === 'accepted') {
            this._renderEnumerationBlock(suggestion.sentence_index, suggestion)
        } else {
            this._replaceSentenceEl(suggestion.sentence_index)
        }
    }

    /** Replace the sentence element with the accepted enumeration: a lead-in line
     *  and a <ul> of items. Every part carries data-enum-id so any click reopens
     *  the popup (and its "Ongedaan maken"). */
    _renderEnumerationBlock(idx, suggestion) {
        const el = this.shadowRoot.querySelector(
            `[data-sentence-index="${idx}"]:not([data-split-part])`)
        if (!el) return
        const eid = suggestion.id
        const intro = this._escapeHtml(suggestion.list_intro || '')
        const items = (suggestion.list_items || []).map(it =>
            `<li class="enum-item" data-enum-id="${eid}">${this._escapeHtml(it)}</li>`).join('')
        // The list keeps the sentence's LiNT level (it reformats, not simplifies);
        // show its badge so the block stays visibly part of the analysis.
        const lvl = this._editorController.getEffectiveSentenceLevels(idx)[0]
        const level = lvl && lvl.level != null ? lvl.level : null
        const tmp = document.createElement('div')
        tmp.innerHTML =
            `<div class="enum-accepted" data-sentence-index="${idx}" data-suggestion-id="${eid}"` +
            ` data-level="${level ?? ''}">` +
            `<div class="enum-head">` +
            `<span class="sent-idx">${idx + 1}</span>` +
            `<span class="sent-start"></span>` +
            `<div class="enum-intro suggestion-changed" data-enum-id="${eid}"` +
            ` data-suggestion-id="${eid}" data-suggestion-status="accepted">${intro}</div>` +
            `</div>` +
            `<ul class="enum-list">${items}</ul>` +
            `<div class="enum-foot">` +
            `<span class="sent-end"></span>` +
            `<span class="level-badge">${level ?? '?'}</span>` +
            `</div>` +
            `</div>`
        const fresh = tmp.firstElementChild
        if (fresh) el.replaceWith(fresh)
    }

    /** Replace a sentence element in place with a fresh render reflecting the
     *  current editor state (used to restore after an undone merge). */
    _replaceSentenceEl(idx) {
        const el = this.shadowRoot.querySelector(
            `[data-sentence-index="${idx}"]:not([data-split-part])`)
        if (!el) return
        const tmp = document.createElement('span')
        tmp.innerHTML = this.renderSentence(this._data.sentences[idx], idx)
        const fresh = tmp.firstElementChild
        if (fresh) el.replaceWith(fresh)
    }

    /** Rebuild the first sentence's element to display the merged sentence text.
     *  Every word carries data-connective-id so the whole merged sentence stays
     *  clickable (to reach the popup and undo); only the inserted connective is
     *  highlighted as the change, and it anchors the score flash. The level
     *  badge is refined by updateSentenceScore. */
    _renderMergedSentence(idx, suggestion) {
        const el = this.shadowRoot.querySelector(
            `[data-sentence-index="${idx}"]:not([data-split-part])`)
        if (!el) return
        const text = this._editorController._composedMergeText
            ? this._editorController._composedMergeText(suggestion)
            : suggestion.suggested_text
        const tokens = text.trim().split(/\s+/).filter(Boolean)
        const strip = t => t.replace(/[.,;:!?()"'“”‘’]/g, '').toLowerCase()
        const connWord = this._connectiveWord(suggestion)
        let marked = false
        const wordsHtml = tokens.map(t => {
            const isConn = !marked && strip(t) === connWord
            if (isConn) marked = true
            const cls = isConn ? 'word suggestion-changed' : 'word'
            const statusAttr = isConn ? ' data-suggestion-status="accepted"' : ''
            return `<span class="${cls}" data-connective-id="${suggestion.id}"` +
                ` data-suggestion-id="${suggestion.id}"${statusAttr}>${this._escapeHtml(t)}</span>`
        }).join(' ')
        const level = this._data.sentences[idx]?.difficulty_level ?? '?'
        el.innerHTML =
            `<span class="sent-start-group"><span class="sent-idx">${idx + 1}</span>` +
            `<span class="sent-start"></span></span>${wordsHtml}` +
            `<span class="sent-end-group"><span class="sent-end"></span>` +
            `<span class="level-badge">${level}</span></span>`
    }

    renderContent() {
        const contentArea = this.shadowRoot.querySelector('#content-area')

        if (this._currentView === 'sentences') {
            contentArea.innerHTML = `
                <div data-view="sentences">
                    ${this.renderBlocks()}
                </div>
            `
            this.applyWheelHandling()
        } else {
            contentArea.innerHTML = '<div id="stats-container"></div>'
            this.renderStats()
        }
    }

    _fmtScore(v) {
        return v != null ? v.toFixed(1).replace('.', ',') : '—'
    }

    /**
     * Rank the four LiNT kernmaten by number of cases found. Needs the live
     * editor controller: cases exist only once suggestions have arrived, so
     * in analysis mode (no suggestions yet) there is nothing to diagnose.
     */
    _getTextDiagnosis() {
        return this._editorController ? this._editorController.diagnoseText() : null
    }

    /**
     * Whole-text summary card: a "biggest opportunity" headline plus the four
     * kernmaten as ranked bars. The unit is cases: each bar shows how many
     * spots the tool found for that kernmaat, and greys out as they are
     * accepted. Renders a hidden shell before suggestions arrive, so
     * updateTextSummary always has an element to replace in place.
     */
    renderTextSummary() {
        const dims = this._getTextDiagnosis()
        if (!dims || !dims.some(d => d.total > 0)) {
            return '<section class="text-summary" hidden></section>'
        }

        // Bars are anchored to the total number of cases found, so they do not
        // rescale as suggestions are accepted. Each bar shows a grey baseline
        // segment with the coloured "still remaining" part on top; the grey
        // tail that shows through is the cases already fixed.
        const maxTotal = Math.max(...dims.map(d => d.total), 1)
        const bars = dims.map(d => {
            const baseW = Math.round((d.total / maxTotal) * 100)
            const curW = Math.round((d.remaining / maxTotal) * 100)
            const count = d.isProblem
                ? (d.resolved > 0 ? `${d.remaining} van ${d.total}` : `${d.total}`)
                : '0'
            return `
                <div class="ts-row${d.isProblem ? '' : ' ts-ok'}" title="${d.tip}">
                    <span class="ts-label">${d.label}</span>
                    <span class="ts-bar">
                        <span class="ts-bar-base" style="width:${baseW}%"></span>
                        <span class="ts-bar-fill" style="width:${curW}%"></span>
                    </span>
                    <span class="ts-points">${count}</span>
                </div>`
        }).join('')

        // Headline tracks the biggest *remaining* opportunity, so it stays useful
        // as edits land; once everything is handled it acknowledges the progress.
        const top = [...dims].sort((a, b) => b.remaining - a.remaining)[0]
        let headline
        if (top.remaining > 0) {
            headline = `<div class="ts-headline">
                   <span class="ts-headline-label">Grootste kans op verbetering</span>
                   <span class="ts-headline-dim">${top.label}</span>
                   <span class="ts-headline-tip">${top.tip}</span>
               </div>`
        } else {
            headline = `<div class="ts-headline ts-balanced">
                   Goed bezig — de gevonden punten zijn nu aangepakt.
               </div>`
        }

        return `<section class="text-summary">
                    ${headline}
                    <div class="ts-bars">${bars}</div>
                </section>`
    }

    /** Refresh the summary card in place after a suggestion change. The card
     *  sits directly in the shadow root, and WebKit (every iPhone browser)
     *  refuses an outerHTML assignment there (NoModificationAllowedError),
     *  so build the new card and swap it in instead. */
    updateTextSummary() {
        const el = this.shadowRoot.querySelector('.text-summary')
        if (!el) return
        const tpl = document.createElement('template')
        tpl.innerHTML = this.renderTextSummary().trim()
        el.replaceWith(tpl.content)
    }

    renderDocumentScores() {
        const origScore = this._data.document_lint_score
        const origLevel = this._data.document_difficulty_level
        let curScore = origScore, curLevel = origLevel
        if (this._editorController) {
            const u = this._editorController.computeUpdatedScore()
            if (u.score != null) curScore = u.score
            if (u.level != null) curLevel = u.level
        }
        const scoreChanged = curScore != null && origScore != null && Math.abs(curScore - origScore) >= 0.05

        return `<dl class="document-scores">
            <div class="doc-stat">
                <dt>zinnen</dt>
                <dd>${this._data.sentences.length}</dd>
            </div>
            <div class="doc-stat">
                <dt>lint score</dt>
                <dd>
                    <span class="lint-score-value">${this._fmtScore(curScore)}</span>
                    <span class="lint-score-orig"${scoreChanged ? '' : ' hidden'}>was ${this._fmtScore(origScore)}</span>
                </dd>
            </div>
            ${this.renderDocumentLevel(curLevel, origLevel)}
        </dl>`
    }

    renderDocumentLevel(curLevel = this._data.document_difficulty_level, origLevel = this._data.document_difficulty_level) {
        const changed = curLevel != null && origLevel != null && curLevel !== origLevel
        return `<div data-level="${curLevel}">
            <span class="level-badge">${curLevel}</span>
            <span class="level-orig"${changed ? '' : ' hidden'}>was ${origLevel}</span>
        </div>`
    }

    /** 2x2 legend of the four LiNT levels with their colours and a short label. */
    renderLevelLegend() {
        const levels = [[1, "Makkelijk"], [2, "Gemiddeld"], [3, "Moeilijk"], [4, "Zeer moeilijk"]]
        return `<div class="level-legend" aria-label="LiNT-niveaus">
            ${levels.map(([n, label]) => `<div class="legend-item">
                <span class="legend-badge" style="background-color: var(--color-level-${n})">${n}</span>
                <span class="legend-label">${label}</span>
            </div>`).join("")}
        </div>`
    }

    renderSentence(sentence, idx) {
        const own = this._editorController?.getUserText?.(idx)
        if (own != null) return this._renderUserSentence(idx, own)

        const tokens = sentence.word_features.filter(token => {
            if (token.pos !== 'PUNCT') return true
            return 'punctuation' in token
        })

        return `<span class="sentence" data-level="${sentence.difficulty_level}" data-sentence-index="${idx}">
            <span class="sent-start-group">
                <span class="sent-idx">${idx + 1}</span>
                <span class="sent-start"></span>
            </span>
            ${this._connectiveMarker(idx)}
            ${this._enumerationMarker(idx)}
            ${tokens.map((item, wordIdx) => this.renderWord(item, idx, wordIdx)).join('')}
            <span class="sent-end-group">
                <span class="sent-end"></span>
                <span class="level-badge"
                    data-length="${tokens.length}"
                    data-score="${sentence.lint_score}"
                    data-max-sdl="${sentence.max_sdl}"
                    data-mean-freq="${sentence.mean_log_word_frequency}"
                    data-concrete-prop="${sentence.proportion_of_concrete_nouns}">
                    ${sentence.difficulty_level ?? '?'}
                </span>
            </span>
        </span>`
    }

    /** A sentence the user rewrote: their words, unmarked by suggestions (the
     *  ones made for the old text are superseded), each opening the sentence
     *  popup. A deleted sentence leaves a small placeholder, so it can be
     *  restored. The level badge is refined by updateSentenceScore. */
    _renderUserSentence(idx, text) {
        if (text === '') {
            return `<span class="sentence sentence-deleted" data-level="" data-sentence-index="${idx}">
                <span class="sent-start-group"><span class="sent-idx">${idx + 1}</span></span>
                <span class="word user-edited" title="Deze zin is verwijderd; klik om hem terug te zetten">zin verwijderd</span>
            </span>`
        }
        const level = this._editorController.getEffectiveSentenceLevels(idx)[0]?.level
        const words = text.split(/\s+/).filter(Boolean)
            .map(t => `<span class="word user-edited">${this._escapeHtml(t)}</span>`).join(' ')
        return `<span class="sentence" data-level="${level ?? ''}" data-sentence-index="${idx}">
            <span class="sent-start-group">
                <span class="sent-idx">${idx + 1}</span>
                <span class="sent-start"></span>
            </span>
            ${words}
            <span class="sent-end-group">
                <span class="sent-end"></span>
                <span class="level-badge">${level ?? '?'}</span>
            </span>
        </span>`
    }

    /**
     * Render the document in block order (H3): prose sentences interleaved
     * with non-prose headings and blank-line separators. Falls back to the
     * old sentences-only rendering if the payload carries no block layout.
     */
    renderBlocks() {
        const blocks = this._data.blocks
        if (!Array.isArray(blocks) || blocks.length === 0) {
            return this._data.sentences.map((s, idx) => this.renderSentence(s, idx)).join("")
        }
        const excludedTip = "Dit tekstblok wordt niet geanalyseerd of aangepast."
        return blocks.map(block => {
            if (block.type === "sentence") {
                const idx = block.sentence_index
                return this.renderSentence(this._data.sentences[idx], idx)
            }
            if (block.type === "list_item") {
                const marker = block.ordered ? `${block.number}.` : "•"
                const inner = block.sentence_indices
                    .map(i => this.renderSentence(this._data.sentences[i], i)).join("")
                return `<div class="doc-list-item"><span class="list-marker">${this._escapeHtml(marker)}</span>${inner}</div>`
            }
            if (block.type === "quote") {
                return `<div class="doc-quote" data-tip="${excludedTip}" aria-label="${excludedTip}">${this._escapeHtml(block.text)}</div>`
            }
            if (block.type === "heading") {
                return `<div class="doc-heading" data-tip="${excludedTip}" aria-label="${excludedTip}">${this._escapeHtml(block.text)}</div>`
            }
            if (block.type === "blank") {
                return `<div class="doc-blank"></div>`
            }
            return ""
        }).join("")
    }

    _escapeHtml(s) {
        return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]))
    }

    /**
     * A pending connective merge is rendered as a small clickable chip at the
     * start of the SECOND sentence ("↰ want"), where the join would appear.
     * Only shown while pending; on accept the two sentences are visually merged
     * (see _updateConnectiveStatus), on ignore the chip is dropped.
     */
    _connectiveMarker(sentenceIdx) {
        if (!this.isEditorMode || !this._editorController) return ''
        const c = this._editorController.getConnectiveForSecondSentence(sentenceIdx)
        if (!c || this._editorController.getState(c.id) !== 'pending') return ''
        const word = this._connectiveWord(c)
        return `<span class="connective-marker" data-connective-id="${c.id}"` +
            ` data-suggestion-status="pending"` +
            ` title="Verbind met de vorige zin met &quot;${this._escapeHtml(word)}&quot;">` +
            `↰&nbsp;${this._escapeHtml(word)}</span>`
    }

    /** A pending enumeration renders a clickable chip ("☰ lijst") at the start of
     *  the sentence; on accept the sentence becomes a lead-in + bullet list. */
    _enumerationMarker(sentenceIdx) {
        if (!this.isEditorMode || !this._editorController) return ''
        const e = this._editorController.getEnumerationForSentence(sentenceIdx)
        if (!e || this._editorController.getState(e.id) !== 'pending') return ''
        return `<span class="enum-marker" data-enum-id="${e.id}"` +
            ` data-suggestion-status="pending" title="Toon als puntsgewijze lijst">` +
            `☰&nbsp;lijst</span>`
    }

    /** A word-frequency suggestion that splits a long compound into a word group
     *  (multi-word replacement) rather than a single-word swap. Like a merge, it
     *  lengthens the sentence, so it can raise the LiNT score. */
    _isCompoundSplit(suggestion) {
        return !!(suggestion && suggestion.type === 'word_frequency'
            && typeof suggestion.replacement_word === 'string'
            && suggestion.replacement_word.trim().includes(' '))
    }

    /** The connective the merge inserts: the first suggested word that is not in
     *  the original sentence pair. Falls back to the relation label. */
    _connectiveWord(suggestion) {
        const strip = t => t.replace(/[.,;:!?()"'“”‘’]/g, '').toLowerCase()
        const orig = new Set((suggestion.original_text || '').split(/\s+/).map(strip))
        for (const tok of (suggestion.suggested_text || '').split(/\s+/)) {
            const b = strip(tok)
            if (b && !orig.has(b)) return b
        }
        return suggestion.relation || 'verbind'
    }

    renderWord(wf, sentenceIdx = null, wordIdx = null) {
        const leading = wf.punctuation?.leading || ''
        const trailing = wf.punctuation?.trailing || ''
        const displayText = leading + wf.text + trailing

        if (!this.isEditorMode) {
            return `<span class="word">${displayText}</span>`
        }

        const attrs = [
            `data-pos="${wf.pos}"`,
            `data-tag="${wf.tag}"`,
            wf.super_sem_type && `data-sem-type="${wf.super_sem_type}"`,
            wf.word_frequency && `data-freq="${wf.word_frequency}"`,
            wf.dep_length > 0 && `data-dep-length="${wf.dep_length}"`
        ].filter(Boolean)

        if (this._editorController && sentenceIdx !== null) {
            const cluster = this._editorController.getClusterForWord(sentenceIdx, wordIdx)
            if (cluster) {
                const clusterState = this._editorController.getClusterState(cluster.id)
                const primaryId = [...cluster.suggestionIds][0]
                attrs.push(`data-cluster-id="${cluster.id}"`)
                attrs.push(`data-suggestion-id="${primaryId}"`)
                attrs.push(`data-suggestion-status="${clusterState}"`)
            }
        }

        return `<span class="word" ${attrs.join(' ')}>${displayText}</span>`
    }

    async renderStats() {
        // Vega is loaded by the host page; if it failed to load, degrade to a
        // message instead of throwing on every render.
        if (typeof vegaEmbed === "undefined") {
            const container = this.shadowRoot.querySelector('[data-view="stats"]')
            if (container) {
                container.innerHTML = '<p style="opacity:.7">Statistieken zijn niet beschikbaar (grafiekbibliotheek niet geladen).</p>'
            }
            return
        }
        const styles = getComputedStyle(this)
        const colors = {
            concrete: styles.getPropertyValue('--color-concrete').trim(),
            abstract: styles.getPropertyValue('--color-abstract').trim(),
            undefined: styles.getPropertyValue('--color-undefined').trim(),
            unknown: styles.getPropertyValue('--color-unknown').trim(),
            currentColor: getComputedStyle(this).color,
        }
        const statsData = new StatsData(this._data)

        const spec = StatsSpecs.createStatsVisualization({
                wordFreqs: statsData.getWordFrequencies(),
                sentScores: statsData.getSentenceScores(),
                nounCounts: statsData.getNounCountsByType(),
                depLengths: statsData.getDependencyLengths(),
                contentWordsPerClause: statsData.getContentWordsPerClause(),
            }, colors
        )

        const container = this.shadowRoot.querySelector('[data-view="stats"]')
        await vegaEmbed(container, spec, { actions: false })
    }
}

window.customElements.define('lint-ii-visualizer', LintIIVisualizer)
