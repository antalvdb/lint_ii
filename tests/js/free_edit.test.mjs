// Free editing of a whole sentence (EditorController.setSentenceText and the
// sentence popup). Run with: node --test tests/js/
// The fixture: r0 a two-variant rewrite of sentence 0, r1 a passive rewrite
// and w1 a word swap of sentence 1, c1 a connective merging the two.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EditorController } from '../../src/visualizer/core/editor.js'

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/two_sentences.json', import.meta.url)))
const fresh = () => new EditorController(structuredClone(FIXTURE))
const OWN = 'De fiets is stuk. De ketting is kapot.'
const METRICS = FIXTURE.suggestions.suggestions[0].variants[1].new_sentence_metrics

test('an edit replaces the sentence in the output and supersedes its pending suggestions', () => {
    const ed = fresh()
    assert.equal(ed.setSentenceText(0, OWN), true)
    assert.equal(ed.getUserText(0), OWN)
    assert.equal(ed.getCurrentSentenceText(0), OWN)
    assert.ok(ed.getEditedText().startsWith(OWN + ' '))
    // r0 is on sentence 0; c1 merges sentences 0 and 1.
    assert.equal(ed.getState('r0'), 'superseded')
    assert.equal(ed.getState('c1'), 'superseded')
    assert.equal(ed.getState('r1'), 'pending')
    assert.equal(ed.getState('w1'), 'pending')
})

test('text equal to the sentence as it reads changes nothing; whitespace is normalised', () => {
    const ed = fresh()
    const now = ed.getSentenceEditText(1)
    assert.equal(ed.setSentenceText(1, `  ${now}\n`), false)
    assert.equal(ed.getUserText(1), null)
    assert.equal(ed.getState('r1'), 'pending')
    ed.setSentenceText(1, '  Hij   kwam\nte laat. ')
    assert.equal(ed.getUserText(1), 'Hij kwam te laat.')
})

test('the edit is scored through /sentence-metrics, and announced per sentence', () => {
    const ed = fresh()
    const before = ed.computeUpdatedScore().score
    const events = []
    ed.addEventListener('editor-change', e => events.push(e.detail))
    ed.setSentenceText(0, OWN)
    assert.deepEqual(ed.textsNeedingMetrics(), [OWN])
    // Until the score arrives, the sentence keeps its metrics from before.
    assert.equal(ed.computeUpdatedScore().score, before)
    assert.equal(ed.getSentenceScoreChange(0).scoring, true)

    ed.setTextMetrics(OWN, METRICS)
    assert.deepEqual(ed.textsNeedingMetrics(), [])
    assert.notEqual(ed.computeUpdatedScore().score, before)
    assert.equal(ed.getSentenceScoreChange(0).scoring, false)
    assert.deepEqual(events.map(d => [d.suggestionId, d.sentenceIndex, d.status]),
        [[null, 0, 'edited'], [null, 0, 'edited']])
})

test('a failed score is reported for the sentence', () => {
    const ed = fresh()
    ed.setSentenceText(0, OWN)
    ed.markMetricsFailed(OWN, 'fout 429')
    const change = ed.getSentenceScoreChange(0)
    assert.equal(change.failed, true)
    assert.equal(change.reason, 'fout 429')
    assert.deepEqual(ed.textsNeedingMetrics(), [])
})

test('Zet terug restores the sentence and reopens what the edit superseded', () => {
    const ed = fresh()
    const original = ed.getEditedText()
    ed.setSentenceText(0, OWN)
    assert.equal(ed.revertSentence(0), true)
    assert.equal(ed.getUserText(0), null)
    assert.equal(ed.getState('r0'), 'pending')
    assert.equal(ed.getState('c1'), 'pending')
    assert.equal(ed.getEditedText(), original)
    assert.equal(ed.revertSentence(0), false)
})

test('accepted suggestions stay accepted; the edit starts from them', () => {
    const ed = fresh()
    ed.accept('w1')  // a word swap; it auto-ignores the scoped rewrite r1
    const withSwap = ed.getSentenceEditText(1)
    assert.ok(withSwap.includes('baan'), 'the edit starts with the accepted swap applied')
    ed.setSentenceText(1, 'Hij kwam te laat.')
    assert.equal(ed.getState('w1'), 'accepted')
    assert.equal(ed.getState('r1'), 'ignored')
    ed.revertSentence(1)
    assert.equal(ed.getState('w1'), 'accepted')
    assert.equal(ed.getState('r1'), 'ignored')
    assert.equal(ed._sentenceOutputText(1), withSwap)
})

test('empty text deletes the sentence: no output, no metrics', () => {
    const ed = fresh()
    ed.setSentenceText(1, '')
    assert.equal(ed.getUserText(1), '')
    assert.equal(ed.getEditedText(), ed.getSentenceEditText(0))
    assert.deepEqual(ed._getEffectiveMetrics(1), ed._emptyMetrics())
    assert.deepEqual(ed.textsNeedingMetrics(), [])
})

test('a merged sentence is edited through its first half; undoing the merge drops the edit', () => {
    const ed = fresh()
    ed.accept('c1')
    assert.equal(ed.canEditSentence(1), false, 'the absorbed half has no text of its own')
    assert.equal(ed.canEditSentence(0), true)
    const merged = ed.getSentenceEditText(0)
    assert.equal(merged, ed._composedMergeText(ed.getSuggestion('c1')))

    ed.setSentenceText(0, 'De fiets ging kapot, dus hij kwam te laat.')
    assert.equal(ed.getEditedText(), 'De fiets ging kapot, dus hij kwam te laat.')
    ed.reset('c1')
    assert.equal(ed.getUserText(0), null)
    assert.equal(ed.getState('c1'), 'pending')
})

test('superseded suggestions leave the toolbar counts and count as handled in the summary', () => {
    const ed = fresh()
    const before = ed.clusterCounts
    const remainingBefore = ed.diagnoseText().reduce((n, d) => n + d.remaining, 0)
    // Sentence 1: its word swap counts toward a kernmaat (r0 names none).
    ed.setSentenceText(1, 'Hij kwam te laat.')
    const after = ed.clusterCounts
    assert.ok(after.total < before.total)
    assert.equal(after.pending, after.total)
    assert.ok(ed.diagnoseText().reduce((n, d) => n + d.remaining, 0) < remainingBefore)
    assert.ok(!('superseded' in after))
})

test('pendingCountForSentence counts what an edit would set aside', () => {
    const ed = fresh()
    assert.equal(ed.pendingCountForSentence(0), 2)  // r0 and the merge c1
    ed.ignore('r0')
    assert.equal(ed.pendingCountForSentence(0), 1)
})

const fakePopup = (value) => ({
    innerHTML: '', dataset: {}, style: {}, scrollTop: 50, addEventListener() {},
    classList: { s: new Set(['visible']), add(c) { this.s.add(c) }, remove(c) { this.s.delete(c) }, contains(c) { return this.s.has(c) } },
    querySelector: () => ({ value, focus() {}, setSelectionRange() {}, hidden: true }),
    dispatchEvent: () => true,
})

async function popupModule() {
    globalThis.document ??= {
        createElement: () => ({
            set textContent(t) { this.t = t },
            get innerHTML() { return this.t.replace(/&/g, '&amp;').replace(/</g, '&lt;') },
        }),
    }
    return import('../../src/visualizer/core/suggestion-popup.js')
}

test('popup: Toepassen keeps the sentence open with its score line', async () => {
    const { SuggestionPopupController } = await popupModule()
    const ed = fresh()
    const el = fakePopup(OWN)
    const popup = new SuggestionPopupController(el, ed, { freeEdit: true })
    ed.addEventListener('editor-change', e => {
        if (e.detail.sentenceIndex != null) popup.refreshSentence(e.detail.sentenceIndex)
    })
    popup._startSentenceEdit(0)
    assert.ok(el.innerHTML.includes('de 2 open suggesties'), 'warns about what it replaces')
    popup._applySentenceEdit(0)
    assert.equal(popup._editing, null)
    assert.ok(el.innerHTML.includes('Eigen tekst'))
    assert.ok(el.innerHTML.includes('score wordt berekend'))
    assert.ok(el.innerHTML.includes('sentence-revert-btn'))
    ed.setTextMetrics(OWN, METRICS)
    assert.ok(!el.innerHTML.includes('score wordt berekend'), 'refreshed when the score arrives')
})

test('popup: without free editing there is no sentence row or popup', async () => {
    const { SuggestionPopupController } = await popupModule()
    const ed = fresh()
    const el = fakePopup('')
    const off = new SuggestionPopupController(el, ed)
    assert.equal(off._sentenceEditRow(0), '')
    off.showSentence(0, null)
    assert.equal(el.innerHTML, '')
    const on = new SuggestionPopupController(el, ed, { freeEdit: true })
    assert.ok(on._sentenceEditRow(0).includes('sentence-edit-btn'))
})
