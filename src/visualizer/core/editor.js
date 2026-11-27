import { computeWordDiff, stripToken, suggestionTokens, capitalizeToken, rightToLeft } from './word-diff.js?v=3'

// Suggestion types that reformulate a whole sentence. Any two of these on the
// same sentence — or one of these plus any other edit — cannot be safely merged
// by the diff-splice compose path, so accepting one makes the rest of the
// sentence's suggestions mutually exclusive. Only word-level edits
// (word_frequency, spelling) are localized enough to co-apply. See accept().
const SENTENCE_SCOPED_TYPES = new Set([
    'sentence_rewrite',
    'max_sdl',
    'content_words_per_clause',
    'abstract_nouns',
    'passive',
    'subordinate_clause',
    'sentence_length',
    'enumeration',
])

// Prose rewrites of a whole sentence that a connective merge can COMPOSE with
// (the rewritten first clause carries the connective). This is SENTENCE_SCOPED_TYPES
// minus 'enumeration' — a bulleted list is structural and can't be grafted into a
// merged prose sentence, so a connective and an enumeration on the same sentence
// stay mutually exclusive. See _composedMergeText / _applyConnectiveExclusivity.
const COMPOSABLE_REWRITE_TYPES = new Set([
    'sentence_rewrite',
    'max_sdl',
    'content_words_per_clause',
    'abstract_nouns',
    'passive',
    'subordinate_clause',
    'sentence_length',
])

// A connective merge is NOT in SENTENCE_SCOPED_TYPES: it does not rewrite a
// sentence's content, it joins two sentences at their boundary. A full rewrite
// of the FIRST (joining) sentence therefore composes with the merge — the
// rewritten clause simply carries the connective — so the two co-apply instead
// of being mutually exclusive. See _applyConnectiveExclusivity / _composedMergeText.

/**
 * EditorController manages suggestion state and text editing.
 *
 * Tracks accepted/ignored suggestions, clusters overlapping suggestions,
 * and computes edited text by applying accepted changes.
 */
export class EditorController {
    constructor(data) {
        this._data = data
        this._suggestionStates = new Map() // id -> 'pending' | 'accepted' | 'ignored'
        this._eventTarget = new EventTarget()
        this._clusters = new Map()            // clusterId -> { suggestionIds, sentenceIdx, wordIndices }
        this._suggestionToCluster = new Map() // suggestionId -> clusterId
        this._wordToCluster = new Map()       // "sentIdx:wordIdx" -> clusterId
        // accepterId -> Set(ids it auto-ignored) for connective conflicts, so
        // undoing a merge-vs-rewrite choice reopens the alternative.
        this._autoIgnored = new Map()
        // suggestionId -> chosen variant key for a multi-variant sentence_rewrite.
        this._chosenVariant = new Map()
        // suggestionId -> the text the backend delivered as suggested_text (the
        // full variant for a multi-variant rewrite). A connective's
        // composed_metrics were computed from this text, so they are only valid
        // while the rewrite still shows it.
        this._primaryText = new Map()
        // Metrics for text the backend did not score up front: an edited
        // suggestion, or a merge composed with a non-primary rewrite. Filled
        // by the page through /sentence-metrics (see textsNeedingMetrics).
        this._metricsByText = new Map()
        this._metricsFailed = new Map()  // text -> short reason ("HTTP 429", "time-out")
        // sentenceIndex -> the user's own text for that sentence (free
        // editing). It sits above every suggestion: output, metrics and the
        // popup's current text all follow it. An empty string deletes the
        // sentence. See setSentenceText.
        this._userText = new Map()
        // sentenceIndex -> ids of the pending suggestions an edit of that
        // sentence superseded, so "Zet terug" can reopen them.
        this._supersededBy = new Map()

        // Initialize all suggestions as pending
        if (data.suggestions?.suggestions) {
            for (const suggestion of this.suggestions) {
                this._suggestionStates.set(suggestion.id, 'pending')
                this._primaryText.set(suggestion.id, suggestion.suggested_text)
            }
            // Default a variant rewrite to its least-split option before
            // clustering so the pending highlight reflects that choice.
            this._initVariantDefaults()
            this._buildClusters()
        }

        // Precompute per-sentence metrics from token data for score recomputation
        this._originalSentenceMetrics = this._computeOriginalMetrics()
        this._originalDocumentScore = data.document_lint_score
        this._originalDocumentLevel = data.document_difficulty_level
    }

    /**
     * Build clusters of suggestions that overlap in affected words.
     *
     * Affected words are determined by diffing each suggestion's rewritten
     * text against the original sentence — only the words that actually
     * change are part of the span. This keeps clusters as small as possible.
     * Suggestions that share any affected word in the same sentence are
     * merged into a single cluster using union-find.
     */
    _buildClusters() {
        // Connectives (cross-sentence merges) and enumerations (block-level lists)
        // are not word-level edits, so they get dedicated paths and are excluded
        // from the per-word cluster/diff machinery here.
        const suggestions = this.suggestions.filter(
            s => s.type !== "connective" && s.type !== "enumeration")
        if (!suggestions.length) return

        // Step 1: compute affected word indices via diff for each suggestion
        const affectedWords = new Map() // suggestionId -> { sentenceIdx, wordIndices: Set }

        for (const s of suggestions) {
            const sentence = this._data.sentences[s.sentence_index]
            if (!sentence) continue

            const wordIndices = this._computeAffectedIndices(s, sentence)

            // Fallback: if diff found nothing but we have a word_index, use it
            if (wordIndices.size === 0 && s.word_index != null) {
                const filteredIdx = this._toFilteredIndex(sentence, s.word_index, s.word)
                if (filteredIdx !== null) wordIndices.add(filteredIdx)
            }

            affectedWords.set(s.id, { sentenceIdx: s.sentence_index, wordIndices })
        }

        // Step 2: union-find to cluster overlapping suggestions
        const parent = new Map()
        for (const s of suggestions) parent.set(s.id, s.id)

        const find = (x) => {
            while (parent.get(x) !== x) {
                parent.set(x, parent.get(parent.get(x))) // path compression
                x = parent.get(x)
            }
            return x
        }
        const union = (a, b) => {
            const ra = find(a), rb = find(b)
            if (ra !== rb) parent.set(ra, rb)
        }

        for (let i = 0; i < suggestions.length; i++) {
            for (let j = i + 1; j < suggestions.length; j++) {
                const a = affectedWords.get(suggestions[i].id)
                const b = affectedWords.get(suggestions[j].id)
                if (!a || !b || a.sentenceIdx !== b.sentenceIdx) continue
                for (const idx of a.wordIndices) {
                    if (b.wordIndices.has(idx)) {
                        union(suggestions[i].id, suggestions[j].id)
                        break
                    }
                }
            }
        }

        // Step 3: build cluster map
        for (const s of suggestions) {
            const clusterId = find(s.id)
            this._suggestionToCluster.set(s.id, clusterId)

            if (!this._clusters.has(clusterId)) {
                this._clusters.set(clusterId, {
                    suggestionIds: new Set(),
                    sentenceIdx: affectedWords.get(s.id).sentenceIdx,
                    wordIndices: new Set()
                })
            }
            const cluster = this._clusters.get(clusterId)
            cluster.suggestionIds.add(s.id)
            for (const idx of affectedWords.get(s.id).wordIndices) {
                cluster.wordIndices.add(idx)
            }
        }

        // Step 4: build word-to-cluster reverse map
        for (const [clusterId, cluster] of this._clusters) {
            for (const wordIdx of cluster.wordIndices) {
                this._wordToCluster.set(`${cluster.sentenceIdx}:${wordIdx}`, clusterId)
            }
        }
    }

    /**
     * Convert a backend word_index (over all word_features) to the
     * filtered index used in rendering (excludes bare PUNCT tokens).
     * Falls back to text matching if the index doesn't align.
     */
    _toFilteredIndex(sentence, backendIndex, wordText) {
        const tokens = sentence.word_features
        let filteredIdx = 0
        for (let i = 0; i < tokens.length; i++) {
            const keep = tokens[i].pos !== 'PUNCT' || 'punctuation' in tokens[i]
            if (keep) {
                if (i === backendIndex) return filteredIdx
                filteredIdx++
            }
        }
        // Fallback: match by text
        filteredIdx = 0
        for (let i = 0; i < tokens.length; i++) {
            const keep = tokens[i].pos !== 'PUNCT' || 'punctuation' in tokens[i]
            if (keep) {
                if (tokens[i].text === wordText) return filteredIdx
                filteredIdx++
            }
        }
        return null
    }

    /**
     * Compute which word indices actually change for a suggestion by
     * diffing its suggested_text against the original sentence tokens.
     */
    _computeAffectedIndices(suggestion, sentence) {
        const strip = t => t.replace(/[.,;:!?()"'\u201c\u201d]/g, '').toLowerCase()
        const filteredTokens = sentence.word_features.filter(
            t => t.pos !== 'PUNCT' || 'punctuation' in t
        )
        const origBare = filteredTokens.map(t => strip(t.text))

        const sugText = suggestion.suggested_text
            .replace(/^[""\u201c]+|[""\u201d]+$/g, '').trim()
        const sugTokens = sugText.split(/\s+/).filter(Boolean)
        const sugBare = sugTokens.map(strip)

        const regions = this._computeWordDiff(origBare, sugBare, sugTokens)

        // Bare forms the suggestion newly inserts (not aligned to any original
        // word). A deleted original word whose bare form reappears among these
        // was only MOVED, not changed, so it must not be marked as affected.
        // Without this, reordered-but-identical words were highlighted as if
        // changed even though they stay put in the revision (Henk Pander Maat,
        // feedback H7).
        const insertedAvail = new Map()
        for (const region of regions) {
            for (const t of region.newTexts) {
                const b = strip(t)
                insertedAvail.set(b, (insertedAvail.get(b) || 0) + 1)
            }
        }

        const raw = new Set()
        const indices = new Set()
        for (const region of regions) {
            for (const idx of region.origIndices) {
                raw.add(idx)
                const bare = origBare[idx]
                const avail = insertedAvail.get(bare) || 0
                if (avail > 0) {
                    insertedAvail.set(bare, avail - 1) // moved word — not a change
                } else {
                    indices.add(idx)
                }
            }
        }

        // Safety net: never suppress every word (e.g. a pure reorder), or the
        // suggestion would have no span to click. Fall back to the raw set.
        return indices.size > 0 ? indices : raw
    }

    /**
     * LCS-based word diff returning independent change regions.
     * Each region: { origIndices: [...], newTexts: [...], insertBeforeIdx }
     */
    _computeWordDiff(origBare, sugBare, sugTokens) {
        const m = origBare.length
        const n = sugBare.length

        const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))
        for (let i = 1; i <= m; i++) {
            for (let j = 1; j <= n; j++) {
                dp[i][j] = origBare[i - 1] === sugBare[j - 1]
                    ? dp[i - 1][j - 1] + 1
                    : Math.max(dp[i - 1][j], dp[i][j - 1])
            }
        }

        const ops = []
        let i = m, j = n
        while (i > 0 || j > 0) {
            if (i > 0 && j > 0 && origBare[i - 1] === sugBare[j - 1]) {
                ops.push({ type: 'keep', origIdx: i - 1 })
                i--; j--
            } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
                ops.push({ type: 'insert', sugIdx: j - 1 })
                j--
            } else {
                ops.push({ type: 'delete', origIdx: i - 1 })
                i--
            }
        }
        ops.reverse()

        const regions = []
        let idx = 0
        while (idx < ops.length) {
            if (ops[idx].type === 'keep') { idx++; continue }
            const origIndices = []
            const newTexts = []
            while (idx < ops.length && ops[idx].type !== 'keep') {
                if (ops[idx].type === 'delete') {
                    origIndices.push(ops[idx].origIdx)
                } else {
                    newTexts.push(sugTokens[ops[idx].sugIdx])
                }
                idx++
            }
            const insertBeforeIdx = origIndices.length > 0
                ? origIndices[origIndices.length - 1] + 1
                : (idx < ops.length ? ops[idx].origIdx : origBare.length)
            regions.push({ origIndices, newTexts, insertBeforeIdx })
        }
        return regions
    }

    /**
     * Get cluster info for a suggestion.
     */
    getClusterForSuggestion(suggestionId) {
        const clusterId = this._suggestionToCluster.get(suggestionId)
        if (!clusterId) return null
        return { id: clusterId, ...this._clusters.get(clusterId) }
    }

    /**
     * Get cluster info for a word at a given position.
     */
    getClusterForWord(sentenceIdx, wordIdx) {
        const clusterId = this._wordToCluster.get(`${sentenceIdx}:${wordIdx}`)
        if (!clusterId) return null
        return { id: clusterId, ...this._clusters.get(clusterId) }
    }

    /**
     * Aggregate cluster state: 'accepted' if any suggestion accepted,
     * 'superseded' if the rest were all ignored or superseded by a free edit
     * of the sentence and at least one was superseded, 'ignored' if all
     * ignored, else 'pending'.
     */
    getClusterState(clusterId) {
        const cluster = this._clusters.get(clusterId)
        if (!cluster) return 'pending'

        let hasAccepted = false
        let allIgnored = true
        let hasSuperseded = false
        for (const sid of cluster.suggestionIds) {
            const state = this._suggestionStates.get(sid)
            if (state === 'accepted') hasAccepted = true
            if (state === 'superseded') hasSuperseded = true
            else if (state !== 'ignored') allIgnored = false
        }
        if (hasAccepted) return 'accepted'
        if (allIgnored) return hasSuperseded ? 'superseded' : 'ignored'
        return 'pending'
    }

    /**
     * Get all suggestion objects in a cluster.
     */
    getClusterSuggestions(clusterId) {
        const cluster = this._clusters.get(clusterId)
        if (!cluster) return []
        return [...cluster.suggestionIds].map(id => this.getSuggestion(id)).filter(Boolean)
    }

    // ── LiNT Score Recomputation ──────────────────────────────

    static COEFFICIENTS = {
        constant: -4.20782,
        freq_log: 17.283729,
        max_sdl: -1.624415,
        content_words_per_clause: -2.536780,
        proportion_concrete: 16.001231,
    }

    // Per-dimension display copy for the whole-text summary.
    // Copy is deliberately plain and high-frequency: the tool should itself
    // model the readable writing it recommends.
    static DIMENSIONS = [
        { key: 'freq_log',
          label: 'Moeilijke woorden',
          tip: 'Kies vaker een gewoon woord dat veel mensen kennen.' },
        { key: 'max_sdl',
          label: 'Ingewikkelde zinnen',
          tip: 'Maak van een lange zin twee korte zinnen.' },
        { key: 'content_words_per_clause',
          label: 'Veel informatie per zin',
          tip: 'Zet niet te veel in één zin. Verdeel het over meer zinnen.' },
        { key: 'proportion_concrete',
          label: 'Veel abstracte taal',
          tip: 'Gebruik woorden waar mensen zich iets bij kunnen voorstellen.' },
    ]

    // Which summary dimension each trigger/suggestion type addresses. Types
    // outside the four LiNT kernmaten (spelling, passive, connective,
    // enumeration) are deliberately unmapped: they are worth accepting but do
    // not belong under any of the four bars. A consolidated sentence_rewrite
    // maps via its component_types instead.
    static TRIGGER_DIMENSIONS = {
        word_frequency: 'freq_log',
        max_sdl: 'max_sdl',
        sentence_length: 'max_sdl',
        subordinate_clause: 'max_sdl',
        content_words_per_clause: 'content_words_per_clause',
        abstract_nouns: 'proportion_concrete',
    }

    /**
     * Extract per-sentence metrics from the original token data.
     */
    _computeOriginalMetrics() {
        return this._data.sentences.map(sentence => {
            let wordFreqSum = 0, wordFreqCount = 0
            let nConcrete = 0, nAbstract = 0, nUndefined = 0

            for (const wf of sentence.word_features) {
                if (wf.word_frequency != null) {
                    wordFreqSum += wf.word_frequency
                    wordFreqCount++
                }
                if (wf.super_sem_type === 'concrete') nConcrete++
                else if (wf.super_sem_type === 'abstract') nAbstract++
                else if (wf.super_sem_type === 'undefined') nUndefined++
            }

            return {
                word_freq_sum: wordFreqSum,
                word_freq_count: wordFreqCount,
                sdl_values: sentence.max_sdl != null ? [sentence.max_sdl] : [],
                cwpc_values: sentence.content_words_per_clause != null
                    ? [sentence.content_words_per_clause] : [],
                n_concrete: nConcrete,
                n_abstract: nAbstract,
                n_undefined: nUndefined,
            }
        })
    }

    /**
     * Aggregate document-level kernmaten from a per-sentence metrics getter.
     * getMetrics(i) supplies each sentence's metrics — effective (live) or
     * baseline — so the same aggregation serves the score and the diagnosis.
     */
    _aggregateMetrics(getMetrics) {
        let totalFreqSum = 0, totalFreqCount = 0
        const allSdls = []
        const allCwpcs = []
        let totalConcrete = 0, totalAbstract = 0, totalUndefined = 0

        for (let i = 0; i < this._originalSentenceMetrics.length; i++) {
            const metrics = getMetrics(i)
            totalFreqSum += metrics.word_freq_sum
            totalFreqCount += metrics.word_freq_count
            allSdls.push(...metrics.sdl_values)
            allCwpcs.push(...metrics.cwpc_values)
            totalConcrete += metrics.n_concrete
            totalAbstract += metrics.n_abstract
            totalUndefined += metrics.n_undefined
        }

        const totalNouns = totalConcrete + totalAbstract + totalUndefined
        return {
            meanFreq: totalFreqCount > 0 ? totalFreqSum / totalFreqCount : null,
            meanSdl: allSdls.length > 0
                ? allSdls.reduce((a, b) => a + b, 0) / allSdls.length : null,
            meanCwpc: allCwpcs.length > 0
                ? allCwpcs.reduce((a, b) => a + b, 0) / allCwpcs.length : null,
            propConcrete: totalNouns > 0 ? totalConcrete / totalNouns : null,
        }
    }

    /** Live (accepted-suggestion-aware) document metrics. */
    _computeDocMetrics() {
        return this._aggregateMetrics(i => this._getEffectiveMetrics(i))
    }

    computeUpdatedScore() {
        const m = this._computeDocMetrics()
        return this._lintScore(m.meanFreq, m.meanSdl, m.meanCwpc, m.propConcrete)
    }

    /**
     * Whole-text summary. The unit is CASES: each suggestion cluster (one
     * highlighted spot the user can act on) counts once toward every kernmaat
     * it addresses — a consolidated rewrite may count in more than one bar.
     * Per kernmaat returns the total number of cases found and how many are
     * still remaining (not accepted; ignoring a case keeps it remaining — the
     * bar tracks problems actually fixed, not decisions made). Sorted by total
     * descending (stable order, so bars grey in place rather than reshuffling).
     * Returns an array of { key, label, tip, total, remaining, resolved,
     * isProblem }, or null when there are no suggestions at all.
     */
    diagnoseText() {
        const byKey = new Map(EditorController.DIMENSIONS.map(
            d => [d.key, { total: 0, remaining: 0 }]
        ))
        for (const [clusterId, cluster] of this._clusters) {
            const dims = new Set()
            for (const sid of cluster.suggestionIds) {
                const s = this.getSuggestion(sid)
                if (!s) continue
                const types = s.type === 'sentence_rewrite'
                    ? (s.component_types ?? []) : [s.type]
                for (const t of types) {
                    const key = EditorController.TRIGGER_DIMENSIONS[t]
                    if (key) dims.add(key)
                }
            }
            // A sentence the user rewrote themselves counts as handled.
            const state = this.getClusterState(clusterId)
            const accepted = state === 'accepted' || state === 'superseded'
            for (const key of dims) {
                const c = byKey.get(key)
                c.total++
                if (!accepted) c.remaining++
            }
        }

        const dims = EditorController.DIMENSIONS.map(d => {
            const { total, remaining } = byKey.get(d.key)
            return {
                key: d.key, label: d.label, tip: d.tip,
                total, remaining, resolved: total - remaining,
                isProblem: total > 0,
            }
        })
        dims.sort((a, b) => b.total - a.total)
        return dims
    }

    /**
     * Compute the LiNT score and difficulty level for a single sentence using
     * its effective metrics (accepted suggestion metrics when available).
     */
    getEffectiveSentenceLevel(sentenceIndex) {
        return this._sentenceScore(this._getEffectiveMetrics(sentenceIndex), sentenceIndex)
    }

    /**
     * A sentence's score before any accepted change and now, for the popup.
     * Both sides use the same formula over metrics, so a difference is the
     * change itself, not a gap between the backend's and the editor's
     * arithmetic. `scoring` is true while an accepted edit of this sentence
     * waits for its metrics (until then "after" still reflects the original).
     */
    getSentenceScoreChange(sentenceIndex) {
        const before = this._sentenceScore(this._originalSentenceMetrics[sentenceIndex], sentenceIndex)
        const after = this.getEffectiveSentenceLevel(sentenceIndex)
        const own = this._userText.get(sentenceIndex)
        if (own) {
            if (this._metricsFailed.has(own)) {
                return { before, after, scoring: false, failed: true,
                         reason: this._metricsFailed.get(own) || null }
            }
            return { before, after, scoring: !this._metricsByText.has(own),
                     failed: false, reason: null }
        }
        const edits = this.getSuggestionsForSentence(sentenceIndex).filter(s =>
            this._suggestionStates.get(s.id) === 'accepted'
            && this.getChosenVariantKey(s.id) === 'edited'
            && !s.new_sentence_metrics)
        const failed = edits.find(s => this._metricsFailed.has(s.suggested_text))
        if (failed) {
            return { before, after, scoring: false, failed: true,
                     reason: this._metricsFailed.get(failed.suggested_text) || null }
        }
        const composed = this._multiEditText(sentenceIndex)
        if (composed && this._metricsFailed.has(composed)) {
            return { before, after, scoring: false, failed: true,
                     reason: this._metricsFailed.get(composed) || null }
        }
        const composedPending = !!composed && !this._metricsByText.has(composed)
        return { before, after, scoring: edits.length > 0 || composedPending,
                 failed: false, reason: null }
    }

    _sentenceScore(metrics, sentenceIndex) {
        const meanFreq = metrics.word_freq_count > 0
            ? metrics.word_freq_sum / metrics.word_freq_count : null
        const meanSdl = metrics.sdl_values.length > 0
            ? metrics.sdl_values.reduce((a, b) => a + b, 0) / metrics.sdl_values.length : null
        const meanCwpc = metrics.cwpc_values.length > 0
            ? metrics.cwpc_values.reduce((a, b) => a + b, 0) / metrics.cwpc_values.length : null
        const totalNouns = metrics.n_concrete + metrics.n_abstract + metrics.n_undefined
        const propConcrete = totalNouns > 0 ? metrics.n_concrete / totalNouns : null

        if (meanFreq == null || meanSdl == null || meanCwpc == null || propConcrete == null) {
            const sentence = this._data.sentences[sentenceIndex]
            return { score: sentence?.lint_score ?? null, level: sentence?.difficulty_level ?? null }
        }

        const C = EditorController.COEFFICIENTS
        const raw = C.constant
            + C.freq_log * meanFreq
            + C.max_sdl * meanSdl
            + C.content_words_per_clause * meanCwpc
            + C.proportion_concrete * propConcrete
        const score = Math.min(100, Math.max(0, 100 - raw))
        const level = score < 34 ? 1 : score < 46 ? 2 : score < 58 ? 3 : 4
        return { score, level }
    }

    /**
     * Like getEffectiveSentenceLevel but returns one {score, level} per
     * resulting sentence. Length > 1 means the accepted suggestion splits
     * the sentence (sdl_values/cwpc_values have multiple entries).
     */
    getEffectiveSentenceLevels(sentenceIndex) {
        const metrics = this._getEffectiveMetrics(sentenceIndex)
        const meanFreq = metrics.word_freq_count > 0
            ? metrics.word_freq_sum / metrics.word_freq_count : null
        const totalNouns = metrics.n_concrete + metrics.n_abstract + metrics.n_undefined
        const propConcrete = totalNouns > 0 ? metrics.n_concrete / totalNouns : null
        const count = Math.max(metrics.sdl_values.length, metrics.cwpc_values.length, 1)
        const sentence = this._data.sentences[sentenceIndex]

        return Array.from({ length: count }, (_, i) => {
            const sdl = metrics.sdl_values[i] ?? null
            const cwpc = metrics.cwpc_values[i] ?? null

            if (meanFreq == null || sdl == null || cwpc == null || propConcrete == null) {
                return { score: sentence?.lint_score ?? null, level: sentence?.difficulty_level ?? null }
            }

            const C = EditorController.COEFFICIENTS
            const raw = C.constant
                + C.freq_log * meanFreq
                + C.max_sdl * sdl
                + C.content_words_per_clause * cwpc
                + C.proportion_concrete * propConcrete
            const score = Math.min(100, Math.max(0, 100 - raw))
            const level = score < 34 ? 1 : score < 46 ? 2 : score < 58 ? 3 : 4
            return { score, level }
        })
    }

    /**
     * Get effective metrics for a sentence, using accepted suggestion metrics
     * when available, otherwise original.
     */
    _getEffectiveMetrics(sentenceIndex) {
        // Absorbed second half of an accepted merge: its metrics are already
        // folded into the first sentence's new_sentence_metrics, so it must
        // contribute nothing of its own (else it double-counts).
        if (this._absorbedSentences().has(sentenceIndex)) return this._emptyMetrics()
        // The user's own text: scored once /sentence-metrics has returned it;
        // until then the sentence keeps the metrics it had before the edit.
        const own = this._userText.get(sentenceIndex)
        if (own === '') return this._emptyMetrics()
        if (own != null) {
            const fetched = this._metricsByText.get(own)
            if (fetched) return fetched
        }
        return this._suggestionMetrics(sentenceIndex)
    }

    /** A sentence's metrics from its accepted suggestions, ignoring any free
     *  edit of it, else its original metrics. */
    _suggestionMetrics(sentenceIndex) {
        const accepted = this.getSuggestionsForSentence(sentenceIndex)
            .filter(s => this._suggestionStates.get(s.id) === 'accepted')

        if (accepted.length > 0) {
            // A merge dominates: its metrics describe the whole merged sentence.
            const conn = accepted.find(s => s.type === 'connective' && s.new_sentence_metrics)
            if (conn) {
                // If a first-sentence rewrite is also accepted and the backend
                // precomputed exact metrics for that composition, use them;
                // otherwise fall back to the (original-based) merge metrics.
                // composed_metrics were computed from the rewrite's primary
                // text; after the user picks another variant or edits it, only
                // metrics fetched for the actual composed text are exact.
                const r0 = accepted.find(s => COMPOSABLE_REWRITE_TYPES.has(s.type))
                if (r0) {
                    if (r0.suggested_text === this._primaryText.get(r0.id)
                        && conn.composed_metrics?.[r0.id]) {
                        return conn.composed_metrics[r0.id]
                    }
                    const fetched = this._metricsByText.get(this._composedMergeText(conn))
                    if (fetched) return fetched
                }
                return conn.new_sentence_metrics
            }
            // An accepted enumeration only reformats the sentence into a bulleted
            // list; the content (and thus its linguistic complexity) is unchanged,
            // and its flattened nominal text is an unscoreable fragment (empty
            // metrics). Keep the sentence's ORIGINAL metrics so it stays in the
            // document score instead of dropping out and warping it.
            if (accepted.some(s => s.type === 'enumeration')) {
                return this._originalSentenceMetrics[sentenceIndex]
            }
            // Several accepted word-level edits co-apply, but each suggestion's
            // metrics describe the sentence with only that one edit. Score the
            // composed sentence once /sentence-metrics has returned it; until
            // then (or if that failed) fall back to one edit's metrics.
            const composed = this._multiEditText(sentenceIndex)
            if (composed) {
                const fetched = this._metricsByText.get(composed)
                if (fetched) return fetched
            }
            // Otherwise use the first accepted suggestion that has metrics.
            const withMetrics = accepted.find(s => s.new_sentence_metrics)
            if (withMetrics) return withMetrics.new_sentence_metrics
        }

        return this._originalSentenceMetrics[sentenceIndex]
    }

    /**
     * Apply the LiNT-II formula. Returns { score, level }.
     */
    _lintScore(freqLog, maxSdl, cwpc, propConcrete) {
        if (freqLog == null || maxSdl == null || cwpc == null || propConcrete == null) {
            return { score: this._originalDocumentScore, level: this._originalDocumentLevel }
        }
        const C = EditorController.COEFFICIENTS
        const raw = C.constant
            + C.freq_log * freqLog
            + C.max_sdl * maxSdl
            + C.content_words_per_clause * cwpc
            + C.proportion_concrete * propConcrete
        const score = Math.min(100, Math.max(0, 100 - raw))
        const level = score < 34 ? 1 : score < 46 ? 2 : score < 58 ? 3 : 4
        return { score, level }
    }

    // ── End Score Recomputation ─────────────────────────────

    /**
     * Get all suggestions
     */
    get suggestions() {
        return this._data.suggestions?.suggestions || []
    }

    /** Enumeration→bullet-list suggestions. Like connectives they use a dedicated
     *  path (block-level, not per-word), kept out of clustering. */
    get enumerationSuggestions() {
        return this.suggestions.filter(s => s.type === "enumeration")
    }

    /** True if a suggestion is a sentence rewrite offered as a choice between
     *  variants (>= 2). */
    static hasVariants(suggestion) {
        return Array.isArray(suggestion?.variants) && suggestion.variants.length >= 2
    }

    /** Point a variant suggestion's suggested_text + metrics at one of its variants,
     *  so the existing diff/score/output machinery uses the chosen rewrite. */
    _applyVariant(suggestion, key) {
        const v = (suggestion.variants || []).find(x => x.key === key)
        if (!v) return
        suggestion.suggested_text = v.suggested_text
        suggestion.new_sentence_metrics = v.new_sentence_metrics
        this._chosenVariant.set(suggestion.id, key)
    }

    /** Default every multi-variant rewrite to its least-split option. The backend
     *  lists variants least to most split and drops any that break their
     *  sentence-count contract, so the first is not always 'conservative'. */
    _initVariantDefaults() {
        for (const s of this.suggestions) {
            if (EditorController.hasVariants(s)) this._applyVariant(s, s.variants[0].key)
        }
    }

    /** Choose which variant of a rewrite is applied. Re-clusters so the pending
     *  highlight tracks the newly chosen text. */
    chooseVariant(suggestionId, key) {
        const s = this.getSuggestion(suggestionId)
        if (!EditorController.hasVariants(s)) return
        if (this._chosenVariant.get(suggestionId) === key) return
        this._applyVariant(s, key)
        this._buildClusters()
    }

    /** The chosen variant key for a suggestion (null if not a variant rewrite). */
    getChosenVariantKey(suggestionId) {
        return this._chosenVariant.get(suggestionId) || null
    }

    /** Whether the user may edit a suggestion's text before accepting it. Only
     *  prose rewrites of a whole sentence: word-level edits co-apply by word
     *  diff, which a free rewrite would break, and a list or a merge has its
     *  own structure that a text box cannot express. */
    static isEditable(suggestion) {
        return !!suggestion && COMPOSABLE_REWRITE_TYPES.has(suggestion.type)
    }

    /**
     * Store the user's own version of a rewrite as an extra variant ("Eigen
     * versie") and select it, so every consumer of suggested_text (diff, score,
     * output, summary) follows it. A single-rewrite suggestion first gets its
     * model text as a variant, so the two can be chosen between. The edit is
     * kept across undo; editing again replaces it. Metrics arrive later
     * (setTextMetrics); until then the sentence scores as the original.
     * Returns false, changing nothing, for empty text or text identical to
     * the sentence as it currently stands.
     */
    setEditedText(suggestionId, text) {
        const s = this.getSuggestion(suggestionId)
        if (!EditorController.isEditable(s)) return false
        const clean = (text || '').replace(/\s+/g, ' ').trim()
        if (!clean) return false
        const norm = t => (t || '').replace(/\s+/g, ' ').trim()
        if (clean === norm(this.getCurrentOriginalForSuggestion(suggestionId))) return false

        if (!EditorController.hasVariants(s)) {
            s.variants = [{
                key: 'suggestion',
                label: 'Suggestie',
                suggested_text: this._primaryText.get(s.id) ?? s.suggested_text,
                new_sentence_metrics: s.new_sentence_metrics ?? null,
            }]
        }
        const edited = {
            key: 'edited',
            label: 'Eigen versie',
            suggested_text: clean,
            new_sentence_metrics: this._metricsByText.get(clean) ?? null,
        }
        const i = s.variants.findIndex(v => v.key === 'edited')
        if (i >= 0) s.variants[i] = edited
        else s.variants.push(edited)
        s.edited = true
        this._metricsFailed.delete(clean)
        this._applyVariant(s, 'edited')
        this._buildClusters()
        return true
    }

    /**
     * Texts whose metrics the page should fetch: edited variants not yet
     * scored, free edits of a sentence, and accepted merges composed with a rewrite that no longer
     * shows its primary text (an edit, or a variant other than the one the
     * backend composed with). Texts that already failed are left out, so a
     * dead endpoint does not cause a request loop.
     */
    textsNeedingMetrics() {
        const out = new Set()
        const want = t => {
            if (t && !this._metricsByText.has(t) && !this._metricsFailed.has(t)) out.add(t)
        }
        for (const s of this.suggestions) {
            for (const v of s.variants || []) {
                if (v.key === 'edited' && !v.new_sentence_metrics) want(v.suggested_text)
            }
        }
        for (const conn of this.connectiveSuggestions) {
            if (this._suggestionStates.get(conn.id) !== 'accepted') continue
            const r0 = this._acceptedFirstRewrite(conn)
            if (r0 && r0.suggested_text !== this._primaryText.get(r0.id)) {
                want(this._composedMergeText(conn))
            }
        }
        for (let i = 0; i < (this._data.sentences || []).length; i++) {
            want(this._multiEditText(i))
        }
        for (const text of this._userText.values()) want(text)
        return [...out]
    }

    /** Record fetched metrics for a text and re-announce every suggestion they
     *  affect, so the page re-scores it. */
    setTextMetrics(text, metrics) {
        if (!text || !metrics) return
        this._metricsByText.set(text, metrics)
        this._metricsFailed.delete(text)
        for (const s of this.suggestions) {
            for (const v of s.variants || []) {
                if (v.suggested_text === text && !v.new_sentence_metrics) {
                    v.new_sentence_metrics = metrics
                    if (s.suggested_text === text) s.new_sentence_metrics = metrics
                }
            }
        }
        this._announceText(text)
    }

    /** Record that a text could not be scored, and why (shown to the user). It
     *  is not requested again until the user edits. Announced like a success,
     *  or an open popup would keep saying the score is being computed. */
    markMetricsFailed(text, reason = null) {
        if (!text) return
        this._metricsFailed.set(text, reason)
        this._announceText(text)
    }

    /** Re-announce every suggestion currently showing `text`, every
     *  accepted merge composed into it and every sentence the user rewrote
     *  to it, so the page re-renders them. */
    _announceText(text) {
        const ids = new Set()
        for (const s of this.suggestions) {
            if (s.suggested_text === text) ids.add(s.id)
        }
        for (const conn of this.connectiveSuggestions) {
            if (this._suggestionStates.get(conn.id) === 'accepted'
                && this._composedMergeText(conn) === text) ids.add(conn.id)
        }
        for (let i = 0; i < (this._data.sentences || []).length; i++) {
            if (this._multiEditText(i) !== text) continue
            for (const s of this.getSuggestionsForSentence(i)) {
                if (this._suggestionStates.get(s.id) === 'accepted') ids.add(s.id)
            }
        }
        for (const id of ids) this._dispatchChange(id, this.getState(id))
        for (const [i, own] of this._userText) {
            if (own === text) this._dispatchSentenceChange(i, 'edited')
        }
    }

    /**
     * The composed text of a sentence with two or more accepted edits that
     * co-apply (word-level edits: a sentence-scoped rewrite excludes the rest),
     * else null. Merges, absorbed sentences and bulleted lists score by their
     * own rules in _getEffectiveMetrics. This is the same text the export
     * produces, so the score describes what the user takes away.
     */
    _multiEditText(sentenceIndex) {
        if (this._absorbedSentences().has(sentenceIndex)) return null
        if (this._userText.has(sentenceIndex)) return null
        const sentence = this._data.sentences?.[sentenceIndex]
        if (!sentence) return null
        const accepted = this.getSuggestionsForSentence(sentenceIndex)
            .filter(s => this._suggestionStates.get(s.id) === 'accepted')
        if (accepted.length < 2) return null
        if (accepted.some(s => s.type === 'connective' || s.type === 'enumeration')) return null
        return this._composeAcceptedText(sentence, accepted)
    }

    /** True when a suggestion shows an edited text whose scoring failed, so
     *  the popup can say the score does not reflect it. */
    editedMetricsFailed(suggestionId) {
        const s = this.getSuggestion(suggestionId)
        return !!s && this.getChosenVariantKey(suggestionId) === 'edited'
            && this._metricsFailed.has(s.suggested_text)
    }

    /** The accepted enumeration for a sentence, or null. */
    _acceptedEnumerationFor(sentenceIndex) {
        return this.enumerationSuggestions.find(s =>
            s.sentence_index === sentenceIndex
            && this._suggestionStates.get(s.id) === "accepted") || null
    }

    /** The enumeration attached to a sentence (any state), or null. */
    getEnumerationForSentence(sentenceIndex) {
        return this.enumerationSuggestions.find(s => s.sentence_index === sentenceIndex) || null
    }

    /**
     * Connective (coherence) suggestions merge two adjacent sentences with a
     * verbindingswoord. They span two sentences/blocks, so they are handled by
     * a dedicated path — kept OUT of the per-sentence cluster/diff machinery
     * (see _buildClusters) and reconstructed specially (see _sentenceOutputText
     * and _getEffectiveMetrics). merges_sentences = [firstIdx, secondIdx].
     */
    get connectiveSuggestions() {
        return this.suggestions.filter(s => s.type === "connective")
    }

    /**
     * Second-sentence indices absorbed by an ACCEPTED connective merge. Their
     * text and metrics are folded into the first sentence, so they must emit no
     * output and contribute no metrics of their own.
     */
    _absorbedSentences() {
        const set = new Set()
        for (const s of this.connectiveSuggestions) {
            if (this._suggestionStates.get(s.id) !== "accepted") continue
            const m = s.merges_sentences
            if (Array.isArray(m) && m.length >= 2) set.add(m[m.length - 1])
        }
        return set
    }

    _emptyMetrics() {
        return {
            word_freq_sum: 0, word_freq_count: 0,
            sdl_values: [], cwpc_values: [],
            n_concrete: 0, n_abstract: 0, n_undefined: 0,
        }
    }

    /**
     * Get suggestion counts by status
     */
    get counts() {
        const counts = { pending: 0, accepted: 0, ignored: 0, superseded: 0, total: 0 }
        for (const status of this._suggestionStates.values()) {
            counts[status]++
            counts.total++
        }
        return counts
    }

    /**
     * Counts by the unit the user actually sees and acts on: the cluster (one
     * highlighted span, one decision), not the raw suggestion. Clustered
     * alternatives collapse into one highlight, so the raw count over-reports
     * what is visible ("3 aangekondigd, ik zie er 1" — Henk zin 2). Clusters
     * with no highlightable word are excluded, since they cannot be clicked.
     */
    get clusterCounts() {
        const counts = { pending: 0, accepted: 0, ignored: 0, total: 0 }
        // A suggestion superseded by a free edit of its sentence is no longer
        // on screen, so it is not counted at all.
        const add = state => {
            if (state === 'superseded') return
            counts[state]++
            counts.total++
        }
        for (const [clusterId, cluster] of this._clusters) {
            if (cluster.wordIndices.size === 0) continue
            add(this.getClusterState(clusterId))
        }
        // Connectives and enumerations aren't clustered, but each is one
        // actionable unit the user sees and decides on, so count them here too.
        for (const s of this.connectiveSuggestions) add(this.getState(s.id))
        for (const s of this.enumerationSuggestions) add(this.getState(s.id))
        return counts
    }

    /**
     * Get state of a specific suggestion
     */
    getState(suggestionId) {
        return this._suggestionStates.get(suggestionId) || 'pending'
    }

    /**
     * The still-pending members of a suggestion's identical-swap group
     * (group_ids, set by the backend: same word, same replacement), itself
     * included when pending. Empty for an ungrouped suggestion.
     */
    groupPending(suggestionId) {
        const s = this.getSuggestion(suggestionId)
        return (s?.group_ids || []).filter(id => this._suggestionStates.get(id) === 'pending')
    }

    /** Accept every pending occurrence of a grouped swap, one by one, so each
     * goes through the normal accept path (cluster and connective exclusivity). */
    acceptGroup(suggestionId) {
        for (const id of this.groupPending(suggestionId)) {
            if (this._suggestionStates.get(id) === 'pending') this.accept(id)
        }
    }

    ignoreGroup(suggestionId) {
        for (const id of this.groupPending(suggestionId)) this.ignore(id)
    }

    /**
     * Accept a suggestion.
     *
     * Auto-ignores other pending suggestions in the SAME cluster: clustered
     * suggestions share affected word spans, so they are competing alternative
     * rewrites of the same text — once one is accepted the others no longer
     * apply. Suggestions elsewhere in the sentence (in other clusters) are
     * left untouched, so independent fixes remain available.
     */
    accept(suggestionId) {
        if (!this._suggestionStates.has(suggestionId)) return
        // Snapshot to detect which pending suggestions this accept auto-ignores,
        // so a later undo can reopen a merge-vs-rewrite alternative.
        const before = new Map(this._suggestionStates)
        this._suggestionStates.set(suggestionId, 'accepted')

        const cluster = this.getClusterForSuggestion(suggestionId)
        if (cluster) {
            for (const sid of cluster.suggestionIds) {
                if (sid !== suggestionId && this._suggestionStates.get(sid) === 'pending') {
                    this._suggestionStates.set(sid, 'ignored')
                }
            }
        }

        // Sentence-scoped exclusivity: a whole-sentence rewrite and any other
        // edit on the same sentence cannot be composed by the diff-splice merge
        // (it interleaves them into garbage — Henk Pander Maat, zin 15/16/22/24).
        // So accepting a sentence-scoped suggestion drops every other suggestion
        // in that sentence, and accepting a word-level edit drops any
        // sentence-scoped rewrite there. Two word-level edits (neither scoped)
        // skip this and still co-apply, as they compose cleanly.
        const accepted = this.getSuggestion(suggestionId)
        if (accepted && accepted.type !== 'connective') {
            const acceptedScoped = SENTENCE_SCOPED_TYPES.has(accepted.type)
            for (const other of this.getSuggestionsForSentence(accepted.sentence_index)) {
                if (other.id === suggestionId) continue
                if (other.type === 'connective') continue  // composes; handled below
                // A whole-sentence enumeration (bulleted list) is the more
                // valuable offer, so a word-level edit must NOT eliminate it:
                // keep a pending enumeration available so the user can still
                // switch to the list. Accepting the enumeration itself is
                // scoped and still drops the word-level edits below, so the two
                // never co-apply. Only skip while the enumeration is pending; an
                // already-accepted one is still dropped to avoid a broken
                // list-plus-inline-edit state.
                if (other.type === 'enumeration' && !acceptedScoped
                    && this._suggestionStates.get(other.id) !== 'accepted') {
                    continue
                }
                if (acceptedScoped || SENTENCE_SCOPED_TYPES.has(other.type)) {
                    if (this._suggestionStates.get(other.id) !== 'ignored') {
                        this._suggestionStates.set(other.id, 'ignored')
                    }
                }
            }
        }
        if (accepted) this._applyConnectiveExclusivity(accepted)

        // Record connective-related auto-ignores (a merge and a rewrite of one
        // of its sentences are alternatives). Scoped to connective conflicts so
        // ordinary cluster/scoped exclusivity behaviour is unchanged.
        const auto = new Set()
        for (const [id, st] of this._suggestionStates) {
            if (id === suggestionId) continue
            if (before.get(id) === 'pending' && st === 'ignored') {
                const other = this.getSuggestion(id)
                if (accepted?.type === 'connective' || other?.type === 'connective') auto.add(id)
            }
        }
        if (auto.size) this._autoIgnored.set(suggestionId, auto)

        this._dispatchChange(suggestionId, 'accepted')
    }

    /**
     * A connective merge fuses two sentences, so it conflicts with any other
     * edit on EITHER sentence (the per-sentence scoped exclusivity above only
     * covers one sentence_index). Accepting the connective drops pending edits
     * on both halves; accepting an edit on either half drops a pending
     * connective that spans it. Only pending suggestions are touched, so a
     * user's earlier explicit choice is never overridden.
     */
    _applyConnectiveExclusivity(accepted) {
        const dropPending = (id) => {
            if (this._suggestionStates.get(id) === 'pending') {
                this._suggestionStates.set(id, 'ignored')
            }
        }

        if (accepted.type === 'connective') {
            const m = accepted.merges_sentences || []
            const first = m[0], second = m[m.length - 1]
            // The absorbed second sentence: every edit on it conflicts.
            for (const other of this.getSuggestionsForSentence(second)) {
                if (other.id !== accepted.id) dropPending(other.id)
            }
            // The first sentence: a full rewrite composes (kept); anything that
            // can't be grafted (word-level edits) conflicts.
            for (const other of this.getSuggestionsForSentence(first)) {
                if (other.id === accepted.id) continue
                if (!COMPOSABLE_REWRITE_TYPES.has(other.type)) dropPending(other.id)
            }
            return
        }

        // A non-connective edit was accepted. It conflicts with a pending
        // connective when it touches the absorbed (second) sentence, or when it
        // is a non-composable (word-level) edit of the first sentence. A full
        // rewrite of the first sentence composes, so the merge is kept.
        for (const c of this.connectiveSuggestions) {
            if (this._suggestionStates.get(c.id) !== 'pending') continue
            const m = c.merges_sentences || []
            const first = m[0], second = m[m.length - 1]
            if (accepted.sentence_index === second) {
                this._suggestionStates.set(c.id, 'ignored')
            } else if (accepted.sentence_index === first && !COMPOSABLE_REWRITE_TYPES.has(accepted.type)) {
                this._suggestionStates.set(c.id, 'ignored')
            }
        }
    }

    /**
     * Ignore a suggestion
     */
    ignore(suggestionId) {
        if (this._suggestionStates.has(suggestionId)) {
            this._suggestionStates.set(suggestionId, 'ignored')
            this._dispatchChange(suggestionId, 'ignored')
        }
    }

    /**
     * Reset a suggestion to pending
     */
    reset(suggestionId) {
        if (!this._suggestionStates.has(suggestionId)) return
        // The user's text of a merged sentence holds both halves; once the
        // merge is undone the second half shows again, so the text would
        // repeat it.
        const undone = this.getSuggestion(suggestionId)
        if (undone?.type === 'connective' && this.getState(suggestionId) === 'accepted') {
            const first = (undone.merges_sentences || [])[0]
            if (this._userText.has(first)) this.revertSentence(first)
        }
        this._suggestionStates.set(suggestionId, 'pending')
        this._dispatchChange(suggestionId, 'pending')

        // Reopen alternatives this suggestion had auto-ignored (merge vs. rewrite),
        // so undoing the choice restores the other option. Only revive ones still
        // ignored — a user may have re-decided one in the meantime.
        const revived = this._autoIgnored.get(suggestionId)
        if (revived) {
            this._autoIgnored.delete(suggestionId)
            for (const otherId of revived) {
                if (this._suggestionStates.get(otherId) === 'ignored') {
                    this._suggestionStates.set(otherId, 'pending')
                    this._dispatchChange(otherId, 'pending')
                }
            }
        }
    }

    /**
     * Add a single suggestion incrementally (for progressive delivery).
     * The suggestion must already be present in this._data.suggestions.suggestions.
     */
    addSuggestion(suggestion) {
        this._suggestionStates.set(suggestion.id, 'pending')
        this._primaryText.set(suggestion.id, suggestion.suggested_text)
        this._clusters.clear()
        this._suggestionToCluster.clear()
        this._wordToCluster.clear()
        this._buildClusters()
    }

    /**
     * Get suggestion by ID
     */
    getSuggestion(suggestionId) {
        return this.suggestions.find(s => s.id === suggestionId)
    }

    /**
     * Get suggestions for a specific sentence
     */
    getSuggestionsForSentence(sentenceIndex) {
        return this.suggestions.filter(s => s.sentence_index === sentenceIndex)
    }

    /**
     * The connective whose merge would absorb this sentence as its SECOND half
     * (the join is rendered at the start of that sentence), or null. Used by the
     * renderer to place the merge marker.
     */
    getConnectiveForSecondSentence(sentenceIndex) {
        return this.connectiveSuggestions.find(s => {
            const m = s.merges_sentences
            return Array.isArray(m) && m.length >= 2 && m[m.length - 1] === sentenceIndex
        }) || null
    }

    /** The connective whose merge treats this sentence as its FIRST (joining)
     *  half — the one a full rewrite of the sentence composes with. */
    getConnectiveForFirstSentence(sentenceIndex) {
        return this.connectiveSuggestions.find(s => {
            const m = s.merges_sentences
            return Array.isArray(m) && m.length >= 2 && m[0] === sentenceIndex
        }) || null
    }

    /** The word a connective inserts: the first word of its rewrite not present
     *  in the original sentence pair (falls back to the relation). */
    _connectiveWord(suggestion) {
        const strip = t => t.replace(/[.,;:!?()"'“”‘’]/g, '').toLowerCase()
        const orig = new Set((suggestion.original_text || '').split(/\s+/).map(strip))
        for (const tok of (suggestion.suggested_text || '').split(/\s+/)) {
            const b = strip(tok)
            if (b && !orig.has(b)) return b
        }
        return (suggestion.relation || '').toLowerCase()
    }

    /**
     * The merged sentence text, grafting an accepted full rewrite of the first
     * sentence onto the connective when one exists: the rewritten first clause
     * carries the connective tail ("Alle treinen stonden stil" + ", want …").
     * Falls back to the connective's own suggested_text when there is no
     * first-sentence rewrite, or when the join can't be located.
     */
    /** The accepted full rewrite of a merge's first sentence, or null. */
    _acceptedFirstRewrite(connective) {
        const m = connective.merges_sentences || []
        if (m.length < 2) return null
        return this.getSuggestionsForSentence(m[0]).find(s =>
            s.id !== connective.id
            && COMPOSABLE_REWRITE_TYPES.has(s.type)
            && this._suggestionStates.get(s.id) === 'accepted') || null
    }

    _composedMergeText(connective) {
        const r0 = this._acceptedFirstRewrite(connective)
        if (!r0) return connective.suggested_text

        const cw = this._connectiveWord(connective)
        if (!cw) return connective.suggested_text
        const sug = connective.suggested_text
        const sep = sug.toLowerCase().indexOf(', ' + cw + ' ')
        if (sep < 0) return connective.suggested_text  // can't locate the join
        const tail = sug.slice(sep)                    // ", want er was een sein defect."
        const firstClause = r0.suggested_text.trim().replace(/[.!?]+$/, '')
        return firstClause + tail
    }

    /**
     * The "before" sentence pair for a connective's popup, reflecting an accepted
     * full rewrite of the first sentence (so the popup doesn't show a stale
     * original first sentence once its rewrite is applied). Falls back to the
     * stored original_text when there is no accepted first-sentence rewrite.
     */
    connectiveOriginalPair(connective) {
        const m = connective.merges_sentences || []
        if (m.length < 2) return connective.original_text
        const second = m[m.length - 1]
        const r0 = this._acceptedFirstRewrite(connective)
        if (!r0) return connective.original_text
        const secondText = this._data.sentences[second]
            ? this._reconstructSentenceText(this._data.sentences[second]) : ''
        return r0.suggested_text.trim() + (secondText ? ' ' + secondText : '')
    }

    /**
     * Return the current text of a sentence after applying all accepted
     * suggestion diffs. Used by the popup to show an up-to-date "Origineel".
     */
    getCurrentSentenceText(sentenceIndex) {
        const sentence = this._data.sentences[sentenceIndex]
        if (!sentence) return ''
        if (this._userText.has(sentenceIndex)) return this._userText.get(sentenceIndex)

        const accepted = this.getSuggestionsForSentence(sentenceIndex)
            .filter(s => this._suggestionStates.get(s.id) === 'accepted')

        const filtered = sentence.word_features.filter(
            t => t.pos !== 'PUNCT' || 'punctuation' in t
        )
        const words = filtered.map(
            t => (t.punctuation?.leading || '') + t.text + (t.punctuation?.trailing || '')
        )

        if (accepted.length === 0) return words.join(' ')

        const strip = t => t.replace(/[.,;:!?()"'“”]/g, '').toLowerCase()
        const origBare = filtered.map(t => strip(t.text))

        const allRegions = []
        for (const s of accepted) {
            const sugText = s.suggested_text.replace(/^[""“]+|[""”]+$/g, '').trim()
            const sugTokens = sugText.split(/\s+/).filter(Boolean)
            const sugBare = sugTokens.map(strip)
            for (const region of this._computeWordDiff(origBare, sugBare, sugTokens)) {
                allRegions.push(region)
            }
        }
        allRegions.sort((a, b) => b.insertBeforeIdx - a.insertBeforeIdx)

        for (const region of allRegions) {
            if (region.origIndices.length > 0) {
                words.splice(region.origIndices[0], region.origIndices.length, ...region.newTexts)
            } else {
                words.splice(region.insertBeforeIdx, 0, ...region.newTexts)
            }
        }

        return words.join(' ')
    }

    /**
     * Compute the current text of just the span a suggestion covers, after all
     * OTHER accepted suggestions for the same sentence are applied. Returns
     * suggestion.original_text unchanged when no other suggestion affects that span.
     */
    getCurrentOriginalForSuggestion(suggestionId) {
        const suggestion = this.getSuggestion(suggestionId)
        if (!suggestion) return ''

        const sentence = this._data.sentences[suggestion.sentence_index]
        if (!sentence) return suggestion.original_text

        const otherAccepted = this.getSuggestionsForSentence(suggestion.sentence_index)
            .filter(s => s.id !== suggestionId && this._suggestionStates.get(s.id) === 'accepted')

        if (otherAccepted.length === 0) return suggestion.original_text

        const strip = t => t.replace(/[.,;:!?()"'“”]/g, '').toLowerCase()
        const filtered = sentence.word_features.filter(
            t => t.pos !== 'PUNCT' || 'punctuation' in t
        )
        const origBare = filtered.map(t => strip(t.text))

        // Locate suggestion.original_text tokens in the original filtered list via LCS
        const thisTokens = suggestion.original_text.trim().split(/\s+/).filter(Boolean)
        const thisBare = thisTokens.map(strip)
        const m = thisTokens.length, n = origBare.length
        const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))
        for (let i = 1; i <= m; i++)
            for (let j = 1; j <= n; j++)
                dp[i][j] = thisBare[i - 1] === origBare[j - 1]
                    ? dp[i - 1][j - 1] + 1
                    : Math.max(dp[i - 1][j], dp[i][j - 1])

        const matchedOrig = []
        {
            let i = m, j = n
            while (i > 0 || j > 0) {
                if (i > 0 && j > 0 && thisBare[i - 1] === origBare[j - 1]) {
                    matchedOrig.push(j - 1); i--; j--
                } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
                    j--
                } else {
                    i--
                }
            }
            matchedOrig.reverse()
        }

        if (matchedOrig.length === 0) return suggestion.original_text
        const origStart = matchedOrig[0]
        const origEnd = matchedOrig[matchedOrig.length - 1]

        // Build trackedWords carrying original filtered indices so we can map
        // the span through splices made by other accepted suggestions.
        const trackedWords = filtered.map((t, idx) => ({
            text: (t.punctuation?.leading || '') + t.text + (t.punctuation?.trailing || ''),
            origIdx: idx
        }))

        const allRegions = []
        for (const s of otherAccepted) {
            const sugText = s.suggested_text.replace(/^["""]+|["""]+$/g, '').trim()
            const sugTokens = sugText.split(/\s+/).filter(Boolean)
            const sugBare = sugTokens.map(strip)
            for (const region of this._computeWordDiff(origBare, sugBare, sugTokens)) {
                allRegions.push(region)
            }
        }
        allRegions.sort((a, b) => b.insertBeforeIdx - a.insertBeforeIdx)

        for (const region of allRegions) {
            const insertPos = region.origIndices.length > 0
                ? region.origIndices[0]
                : region.insertBeforeIdx
            trackedWords.splice(insertPos, region.origIndices.length,
                ...region.newTexts.map(text => ({ text, origIdx: -1 })))
        }

        // Find the current range [currentStart..currentEnd] in trackedWords.
        // Range starts just after the last element with origIdx < origStart,
        // and ends just before the first element with origIdx > origEnd.
        let lastBefore = -1
        for (let k = trackedWords.length - 1; k >= 0; k--) {
            if (trackedWords[k].origIdx !== -1 && trackedWords[k].origIdx < origStart) {
                lastBefore = k; break
            }
        }
        const currentStart = lastBefore + 1

        const boundaryAfterIdx = trackedWords.findIndex(
            w => w.origIdx !== -1 && w.origIdx > origEnd
        )
        const currentEnd = boundaryAfterIdx === -1 ? trackedWords.length - 1 : boundaryAfterIdx - 1

        if (currentStart > currentEnd) return suggestion.original_text

        // Compare with the baseline (unmodified) span to detect actual changes
        const baselineSpan = filtered
            .slice(origStart, origEnd + 1)
            .map(t => (t.punctuation?.leading || '') + t.text + (t.punctuation?.trailing || ''))
            .join(' ')
        const currentSpan = trackedWords.slice(currentStart, currentEnd + 1).map(w => w.text).join(' ')

        return baselineSpan === currentSpan ? suggestion.original_text : currentSpan
    }

    /**
     * The block layout with accepted enumerations substituted: a sentence block
     * whose enumeration is accepted becomes an `enum_intro` block plus one
     * `enum_item` block per list item. The original blocks/sentences stay
     * immutable, so reset is just recomputing this. Blocks are otherwise passed
     * through unchanged.
     */
    _effectiveBlocks() {
        const blocks = this._data.blocks
        if (!Array.isArray(blocks)) return blocks
        const hasAccepted = this.enumerationSuggestions.some(
            s => this._suggestionStates.get(s.id) === 'accepted')
        if (!hasAccepted) return blocks

        const out = []
        for (const block of blocks) {
            if (block.type === 'sentence') {
                const en = this._acceptedEnumerationFor(block.sentence_index)
                if (en) {
                    out.push({ type: 'enum_intro', text: en.list_intro || '',
                        sentence_index: block.sentence_index, suggestion_id: en.id })
                    for (const item of (en.list_items || [])) {
                        out.push({ type: 'enum_item', text: item,
                            sentence_index: block.sentence_index, suggestion_id: en.id })
                    }
                    continue
                }
            }
            out.push(block)
        }
        return out
    }

    /**
     * Compute the edited text with accepted suggestions applied
     */
    getEditedText() {
        const blocks = this._effectiveBlocks()

        // Fallback (no block layout): original behaviour, sentences space-joined.
        if (!Array.isArray(blocks) || blocks.length === 0) {
            const out = []
            for (let i = 0; i < this._data.sentences.length; i++) {
                out.push(this._sentenceOutputText(i))
            }
            return out.filter(Boolean).join(" ")
        }

        // Reconstruct the document preserving structure (H3): headings and
        // blank lines each on their own line; consecutive sentences (one prose
        // paragraph) space-joined on a single line.
        const lines = []
        let paragraph = []
        const flush = () => {
            // Drop empties: an absorbed second sentence emits "" and must not
            // leave a double space in the joined paragraph.
            const kept = paragraph.filter(Boolean)
            if (kept.length) lines.push(kept.join(" "))
            paragraph = []
        }
        for (const block of blocks) {
            if (block.type === "sentence") {
                paragraph.push(this._sentenceOutputText(block.sentence_index))
            } else if (block.type === "list_item") {
                flush()
                const marker = block.ordered ? `${block.number}. ` : "- "
                const body = block.sentence_indices
                    .map(i => this._sentenceOutputText(i)).filter(Boolean).join(" ")
                lines.push(marker + body)
            } else if (block.type === "enum_intro") {
                flush()
                lines.push(block.text)
            } else if (block.type === "enum_item") {
                flush()
                lines.push("- " + block.text)
            } else if (block.type === "quote") {
                flush()
                lines.push("> " + block.text)
            } else if (block.type === "heading") {
                flush()
                lines.push(block.text)
            } else if (block.type === "blank") {
                flush()
                lines.push("")
            }
        }
        flush()
        return lines.join("\n")
    }

    /**
     * Output text for one prose sentence: the first accepted suggestion's
     * rewrite if any, otherwise the reconstructed original.
     */
    _sentenceOutputText(idx) {
        // Absorbed into the preceding sentence by an accepted merge: emit
        // nothing (the merged text is carried by the first sentence).
        if (this._absorbedSentences().has(idx)) return ""
        if (this._userText.has(idx)) return this._userText.get(idx)

        const sentence = this._data.sentences[idx]
        const accepted = this.getSuggestionsForSentence(idx).filter(
            s => this._suggestionStates.get(s.id) === "accepted"
        )
        // An accepted merge produces the whole sentence, composing an accepted
        // first-sentence rewrite when present.
        const conn = accepted.find(s => s.type === "connective")
        if (conn) {
            return this._composedMergeText(conn)
        }
        if (accepted.length === 0) {
            return this._reconstructSentenceText(sentence)
        }
        if (accepted.length === 1) {
            return accepted[0].suggested_text
        }
        // Multiple accepted suggestions must all reach the exported text,
        // composed the same way the display composes them.
        return this._composeAcceptedText(sentence, accepted)
    }

    /**
     * Compose the output text for a sentence with several accepted
     * suggestions: diff each suggestion against the original tokens
     * (word-diff.js, same algorithm as the display path) and apply all
     * change regions right-to-left, tolerating interleaved regions.
     */
    _composeAcceptedText(sentence, accepted) {
        const tokens = sentence.word_features
            .filter(wf => wf.pos !== 'PUNCT' || 'punctuation' in wf)
            .map(wf => (wf.punctuation?.leading || '') + wf.text + (wf.punctuation?.trailing || ''))
        const origBare = tokens.map(stripToken)

        const allRegions = []
        for (const suggestion of accepted) {
            const sugTokens = suggestionTokens(suggestion.suggested_text)
            const sugBare = sugTokens.map(stripToken)
            const regions = computeWordDiff(origBare, sugBare, sugTokens, tokens)
            for (const region of regions) region.suggestion = suggestion
            allRegions.push(...regions)
        }
        allRegions.sort(rightToLeft)

        const removed = new Array(tokens.length).fill(false)
        const inserts = Array.from({ length: tokens.length + 1 }, () => [])

        for (const region of allRegions) {
            const texts = [...region.newTexts]
            if (region.origIndices.length > 0 && texts.length > 0) {
                // Preserve punctuation from the replaced original words, as
                // the display path does — but not for a full-sentence rewrite,
                // whose suggested_text already carries its own punctuation
                // (grafting the original's internal enumeration commas onto a
                // word mid-rewrite is exactly the bug this avoids).
                const graftPunct = !COMPOSABLE_REWRITE_TYPES.has(region.suggestion.type)
                if (graftPunct) {
                    const lastOrig = tokens[region.origIndices.at(-1)]
                    const trailMatch = lastOrig.match(/([.,;:!?]+)$/)
                    if (trailMatch && !texts.at(-1).match(/[.,;:!?]$/)) {
                        texts[texts.length - 1] += trailMatch[1]
                    }
                    const leadOrig = tokens[region.origIndices[0]]
                    const leadMatch = leadOrig.match(/^([("'“]+)/)
                    if (leadMatch && !texts[0].match(/^[("'“]/)) {
                        texts[0] = leadMatch[1] + texts[0]
                    }
                }
                const firstOrig = tokens[region.origIndices[0]]
                // Only re-capitalize at the true sentence start; mid-sentence
                // this would undo a deliberate LLM lowercasing (Henk, zin 8).
                const firstOrigLetter = firstOrig.replace(/^[("'“]+/, '').charAt(0)
                if (region.origIndices[0] === 0 && firstOrigLetter && firstOrigLetter === firstOrigLetter.toUpperCase()
                    && firstOrigLetter !== firstOrigLetter.toLowerCase()) {
                    texts[0] = capitalizeToken(texts[0])
                }
            }

            // Mirror the display's anchor walk: an earlier-applied region may
            // have removed this region's anchor token. Regions arrive right to
            // left, so this text goes IN FRONT of anything already placed at
            // the anchor (pushing it behind reversed adjacent swaps).
            let anchor = region.insertBeforeIdx
            while (anchor < tokens.length && removed[anchor]) anchor++
            inserts[anchor].unshift(...texts)

            for (const i of region.origIndices) {
                removed[i] = true
            }
        }

        const out = []
        for (let i = 0; i <= tokens.length; i++) {
            out.push(...inserts[i])
            if (i < tokens.length && !removed[i]) out.push(tokens[i])
        }
        if (out.length > 0) {
            out[0] = capitalizeToken(out[0])
        }
        return out.join(' ')
    }

    /**
     * Reconstruct original sentence text from word features
     */
    _reconstructSentenceText(sentence) {
        let text = ''
        for (const wf of sentence.word_features) {
            if (wf.punctuation?.leading) {
                text += wf.punctuation.leading
            }
            if (wf.pos !== 'PUNCT' || wf.punctuation) {
                text += wf.text
            }
            if (wf.punctuation?.trailing) {
                text += wf.punctuation.trailing
            }
            // Add space after word (simplified)
            if (!wf.punctuation?.trailing?.match(/[.!?,;:]/)) {
                text += ' '
            }
        }
        return text.trim()
    }

    // ── Free editing ─────────────────────────────────────────

    /** Whether the user may rewrite a sentence freely. Not the absorbed half
     *  of an accepted merge (its words live in the first sentence, which is
     *  edited instead), nor a sentence shown as an accepted bulleted list,
     *  which a text box cannot express. */
    canEditSentence(sentenceIndex) {
        if (!this._data.sentences?.[sentenceIndex]) return false
        if (this._absorbedSentences().has(sentenceIndex)) return false
        return !this._acceptedEnumerationFor(sentenceIndex)
    }

    /** The user's own text for a sentence, or null when it has none. */
    getUserText(sentenceIndex) {
        return this._userText.has(sentenceIndex) ? this._userText.get(sentenceIndex) : null
    }

    /** sentenceIndex -> text for every freely edited sentence, for logging. */
    get userTexts() {
        return Object.fromEntries(this._userText)
    }

    /** The sentence as it now reads (accepted suggestions or the user's own
     *  text applied): where a free edit starts. */
    getSentenceEditText(sentenceIndex) {
        return this._sentenceOutputText(sentenceIndex)
    }

    /** Pending suggestions that an edit of this sentence makes stale: its own,
     *  and any merge it is half of. */
    _pendingOnSentence(sentenceIndex) {
        return this.suggestions.filter(s =>
            this._suggestionStates.get(s.id) === 'pending'
            && (s.sentence_index === sentenceIndex
                || (s.type === 'connective' && (s.merges_sentences || []).includes(sentenceIndex))))
    }

    /** How many pending suggestions an edit of this sentence would set aside. */
    pendingCountForSentence(sentenceIndex) {
        return this._pendingOnSentence(sentenceIndex).length
    }

    /**
     * Replace a sentence with the user's own text. Its pending suggestions
     * were made for text that no longer exists, so they become 'superseded'
     * (hidden, and counted as handled); accepted ones stay accepted, as their
     * changes are part of the text the edit started from. Several sentences
     * may be typed (a split); empty text deletes the sentence, which with an
     * edit of its neighbour is how two sentences are joined. Metrics arrive
     * later (setTextMetrics). Returns false, changing nothing, when the
     * sentence cannot be edited or the text equals what it now reads.
     */
    setSentenceText(sentenceIndex, text) {
        if (!this.canEditSentence(sentenceIndex)) return false
        const clean = (text || '').replace(/\s+/g, ' ').trim()
        const norm = t => (t || '').replace(/\s+/g, ' ').trim()
        if (clean === norm(this._sentenceOutputText(sentenceIndex))) return false

        this._userText.set(sentenceIndex, clean)
        const superseded = this._supersededBy.get(sentenceIndex) || new Set()
        for (const s of this._pendingOnSentence(sentenceIndex)) {
            this._suggestionStates.set(s.id, 'superseded')
            superseded.add(s.id)
        }
        this._supersededBy.set(sentenceIndex, superseded)
        this._metricsFailed.delete(clean)
        this._dispatchSentenceChange(sentenceIndex, 'edited')
        return true
    }

    /**
     * The score a draft text would give its sentence, for the live line in an
     * edit box: { text, before, after } with the same before/after as
     * getSentenceScoreChange, or { text, before, after: null } when the
     * draft's metrics are not known yet (the popup then fetches them and
     * hands them to setTextMetrics). Nothing is changed. Metrics are known
     * for a text scored earlier, the sentence as it now reads, and a
     * sentence-wide rewrite of this sentence that carries its own.
     */
    draftSentenceScore(sentenceIndex, text) {
        const norm = t => (t || '').replace(/\s+/g, ' ').trim()
        const clean = norm(text)
        const before = this._sentenceScore(this._originalSentenceMetrics[sentenceIndex], sentenceIndex)
        let metrics = this._metricsByText.get(clean) || null
        // Not for a free edit still waiting for its score: until that arrives
        // the sentence's effective metrics are those of the text before it.
        if (!metrics && !this._userText.has(sentenceIndex)
            && clean === norm(this._sentenceOutputText(sentenceIndex))) {
            metrics = this._getEffectiveMetrics(sentenceIndex)
        }
        if (!metrics) {
            for (const s of this.getSuggestionsForSentence(sentenceIndex)) {
                if (!EditorController.isEditable(s)) continue
                const v = (s.variants || []).find(x =>
                    norm(x.suggested_text) === clean && x.new_sentence_metrics)
                if (v) { metrics = v.new_sentence_metrics; break }
            }
        }
        return { text: clean, before,
                 after: metrics ? this._sentenceScore(metrics, sentenceIndex) : null }
    }

    /** Drop the user's own text for a sentence and reopen the suggestions it
     *  superseded. Returns false when the sentence had no own text. */
    revertSentence(sentenceIndex) {
        if (!this._userText.has(sentenceIndex)) return false
        this._userText.delete(sentenceIndex)
        for (const id of this._supersededBy.get(sentenceIndex) || []) {
            if (this._suggestionStates.get(id) === 'superseded') {
                this._suggestionStates.set(id, 'pending')
            }
        }
        this._supersededBy.delete(sentenceIndex)
        this._dispatchSentenceChange(sentenceIndex, 'reverted')
        return true
    }

    /**
     * Listen for editor changes
     */
    addEventListener(type, listener) {
        this._eventTarget.addEventListener(type, listener)
    }

    removeEventListener(type, listener) {
        this._eventTarget.removeEventListener(type, listener)
    }

    _dispatchChange(suggestionId, newStatus) {
        this._eventTarget.dispatchEvent(new CustomEvent('editor-change', {
            detail: { suggestionId, status: newStatus, counts: this.counts }
        }))
    }

    /** A change to a whole sentence (a free edit, its undo, or its arrived
     *  score) rather than to one suggestion: suggestionId is null. */
    _dispatchSentenceChange(sentenceIndex, newStatus) {
        this._eventTarget.dispatchEvent(new CustomEvent('editor-change', {
            detail: { suggestionId: null, sentenceIndex, status: newStatus, counts: this.counts }
        }))
    }
}
