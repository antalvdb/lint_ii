// The live score in an edit box while typing (free editing, phase 3):
// EditorController.draftSentenceScore and the popup's request pacing.
// Run with: node --test tests/js/
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EditorController } from '../../src/visualizer/core/editor.js'
import { SuggestionPopupController } from '../../src/visualizer/core/suggestion-popup.js'

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/two_sentences.json', import.meta.url)))
const fresh = () => new EditorController(structuredClone(FIXTURE))
const OWN = 'De fiets is stuk. De ketting is kapot.'
const FULL = FIXTURE.suggestions.suggestions[0].variants[1]
const METRICS = FULL.new_sentence_metrics

// ── The editor: what a draft would score ─────────────────────

test('an unknown draft has no score yet, and asking changes nothing', () => {
    const ed = fresh()
    const draft = ed.draftSentenceScore(0, `  ${OWN}\n`)
    assert.equal(draft.text, OWN)
    assert.equal(draft.after, null)
    assert.equal(ed.getUserText(0), null)
    assert.deepEqual(ed.textsNeedingMetrics(), [])
})

test('a scored draft compares with the original sentence', () => {
    const ed = fresh()
    ed.setTextMetrics(OWN, METRICS)
    const draft = ed.draftSentenceScore(0, OWN)
    assert.deepEqual(draft.before, ed.getSentenceScoreChange(0).before)
    assert.notEqual(draft.after.score, draft.before.score)
    // Applying it gives the same numbers, with no further request.
    ed.setSentenceText(0, OWN)
    assert.deepEqual(ed.textsNeedingMetrics(), [])
    assert.deepEqual(ed.getSentenceScoreChange(0).after, draft.after)
})

test('the sentence as it reads and a variant of its rewrite need no request', () => {
    const ed = fresh()
    const now = ed.draftSentenceScore(1, ed.getSentenceEditText(1))
    assert.deepEqual(now.after, ed.getEffectiveSentenceLevel(1))
    assert.ok(ed.draftSentenceScore(0, FULL.suggested_text).after)
})

test('a free edit still waiting for its score is not shown with the old one', () => {
    const ed = fresh()
    ed.setSentenceText(0, OWN)
    assert.equal(ed.draftSentenceScore(0, OWN).after, null)
})

// ── The popup: when it asks for a score ──────────────────────

/** A popup element with just the edit box and the score line. */
function fakePopup(text) {
    const cls = () => {
        const set = new Set()
        return { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) }
    }
    const textarea = { value: text, classList: cls() }
    textarea.classList.add('edit-text')
    const line = { textContent: '', className: '', classList: cls() }
    const listeners = {}
    return {
        textarea, line, classList: cls(), dataset: {}, style: {},
        addEventListener: (type, fn) => { listeners[type] = fn },
        querySelector: sel => sel === '.edit-text' ? textarea : sel === '.live-score' ? line : null,
        dispatchEvent: () => true,
        type(value) {
            textarea.value = value
            listeners.input({ target: textarea })
        },
    }
}

/** An open sentence edit box on sentence 0, with a scorer under test control. */
function liveEdit() {
    const ed = fresh()
    const popup = fakePopup(ed.getSentenceEditText(0))
    const calls = []
    const scoreText = text => new Promise((resolve, reject) => calls.push({ text, resolve, reject }))
    const ctl = new SuggestionPopupController(popup, ed, { freeEdit: true, scoreText })
    ctl._editing = { sentenceIndex: 0 }
    ctl._startLiveScore(0, true)
    return { ed, popup, calls, ctl }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('opening the box shows the current score without a request', () => {
    const { popup, calls } = liveEdit()
    assert.equal(calls.length, 0)
    assert.match(popup.line.textContent, /^Deze zin: \d/)
})

test('a draft is scored one second after the last keystroke, once', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { popup, calls } = liveEdit()
        popup.type('De fiets')
        mock.timers.tick(900)
        popup.type(OWN)
        mock.timers.tick(900)
        assert.equal(calls.length, 0)
        assert.ok(popup.line.classList.contains('live-score-stale'))
        mock.timers.tick(100)
        assert.deepEqual(calls.map(c => c.text), [OWN])
        calls[0].resolve(METRICS)
        await settle()
        assert.match(popup.line.textContent, /→/)
        assert.match(popup.line.className, /sentence-score-(easier|harder)/)
    } finally {
        mock.timers.reset()
    }
})

test('one request at a time; typing on waits for the next pause', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { popup, calls } = liveEdit()
        popup.type('De fiets is stuk.')
        mock.timers.tick(1000)
        popup.type(OWN)
        mock.timers.tick(1000)
        assert.equal(calls.length, 1)          // the first is still in flight
        popup.type(OWN + ' Jammer.')           // and the user types on
        calls[0].resolve(METRICS)
        await settle()
        assert.equal(calls.length, 1)          // not scored mid-typing
        mock.timers.tick(1000)
        assert.deepEqual(calls.map(c => c.text), ['De fiets is stuk.', OWN + ' Jammer.'])
    } finally {
        mock.timers.reset()
    }
})

test('after a failure the score waits for Toepassen and no more requests go out', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { ed, popup, calls } = liveEdit()
        popup.type(OWN)
        mock.timers.tick(1000)
        calls[0].reject(new Error('fout 429'))
        await settle()
        assert.equal(popup.line.textContent, 'Deze zin: score volgt bij Toepassen.')
        popup.type(OWN + ' Jammer.')
        mock.timers.tick(5000)
        assert.equal(calls.length, 1)
        // Toepassen still gets its own attempt: the draft is not marked failed.
        ed.setSentenceText(0, OWN)
        assert.deepEqual(ed.textsNeedingMetrics(), [OWN])
    } finally {
        mock.timers.reset()
    }
})

test('an empty box announces the deletion; a reply after the edit ended is dropped', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { ed, popup, calls, ctl } = liveEdit()
        popup.type('   ')
        mock.timers.tick(1000)
        assert.equal(calls.length, 0)
        assert.equal(popup.line.textContent, 'Leeg: de zin wordt verwijderd.')
        popup.type(OWN)
        mock.timers.tick(1000)
        ctl._stopEditing()
        popup.line.textContent = 'untouched'
        calls[0].resolve(METRICS)
        await settle()
        assert.equal(popup.line.textContent, 'untouched')
        assert.ok(ed.draftSentenceScore(0, OWN).after)   // but the score is kept
    } finally {
        mock.timers.reset()
    }
})

test('without a scorer (frozen study pages) the edit box has no live line', () => {
    const ed = fresh()
    const ctl = new SuggestionPopupController(fakePopup(''), ed, { freeEdit: false })
    assert.equal(ctl._liveScoreSlot(), '')
    assert.match(ctl._scoreNote(), /zodra je de tekst toepast/)
    ctl._startLiveScore(0, true)
    assert.equal(ctl._live, null)
})
