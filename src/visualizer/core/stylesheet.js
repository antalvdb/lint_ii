export const css = `
    :host {
        color-scheme: light dark;
        --background: light-dark(hsl(60, 100%, 98%), hsl(60, 3%, 7%));

        --color-concrete: hsl(60, 80%, 50%);
        --color-abstract: hsl(195, 53%, 79%);
        --color-undefined: hsl(350, 90%, 83%);
        --color-unknown: hsl(0, 20%, 90%);

        /* Difficulty is ordinal, so the four levels form one cool-to-hot ramp
           (green, amber, orange, red) that reads as increasing severity.
           Mid-lightness hues keep the four clearly distinct (amber must not
           drift towards the red); badge digits are dark for contrast. */
        --color-level-1: hsl(145, 50%, 45%);
        --color-level-2: hsl(40, 92%, 52%);
        --color-level-3: hsl(22, 88%, 54%);
        --color-level-4: hsl(354, 72%, 54%);
        --color-level-text: hsl(75, 8%, 12%);

        display: grid;
        grid-template-rows: auto auto;
        border-top: 1px solid currentColor;
        border-bottom: 1px solid currentColor;
    }
    header {
        --gap: 3em;
        position: relative;
        display: flex;
        justify-content: space-between;
        align-items: center;
        border-bottom: 1px solid currentColor;
        gap: var(--gap);

        h1 {
            display: none;
            user-select: none;
            line-height: 1.5em;
            padding-left: .35em;
            letter-spacing: 0.2em;
            white-space: nowrap;
            font-family: arial;
            :nth-child(4) {
                letter-spacing: 0.125em;
            }
            border-left: .225em solid currentColor;
            border-bottom: .2225em solid currentColor;

            span {
                font-size: calc(1em + var(--index) * 0.1em);
            }
            margin-block: .25em;
            margin-left: 1rem;
        }

        .document-scores {
            display: flex;
            align-items: center;
            gap: var(--gap);

            .doc-stat {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 1.5em;

                dt {
                    display: inline;
                    font-size: .9em;
                    opacity: .7;
                }
                dd {
                    display: inline;
                    margin: 0;
                    font-family: monospace;
                    font-size: 1.25em;
                }
            }
        }
    }
    .view-toggle {
        position: absolute;
        font-family: monospace;
        top: 0;
        right: 0;
        width: 1.5em;
        height: 1.5em;
        color: currentColor;
        background: transparent;
        border: 1px solid currentColor;
        border-top: none;
        border-bottom-left-radius: .25em;
        cursor: pointer;
        transition: filter 0.2s ease;
        z-index: 100;

        &:hover {
            background-color: color-mix(in oklch, currentColor 10%, transparent);
        }
    }
    /* 2x2 legend of the LiNT levels, placed in the header whitespace next to
       the document scores. Hidden on narrow screens (see media query). */
    .level-legend {
        display: grid;
        /* Fill by column so the order is 1/2 in the left column and 3/4 in the
           right column (2 under 1, 3 to the right of 1). */
        grid-template-rows: auto auto;
        grid-auto-flow: column;
        gap: 0.25em 1.2em;
        align-items: center;
        margin-right: 2.4em;
        font-size: 0.8em;
    }
    .legend-item {
        display: flex;
        align-items: center;
        gap: 0.4em;
        white-space: nowrap;
    }
    .legend-badge {
        display: grid;
        place-items: center;
        width: 1.4em;
        height: 1.4em;
        border-radius: 50%;
        color: var(--color-level-text);
        font-family: monospace;
        font-size: 0.95em;
        font-weight: bold;
        line-height: 1;
        user-select: none;
    }
    .legend-label {
        opacity: 0.8;
    }

    #content-area {
        overflow-y: visible;
        }

    [data-view][hidden] {
        display: none;
    }
    [data-view="sentences"] {
        display: flex;
        flex-wrap: wrap;
        row-gap: 0.4em;
        align-items: center;
        padding-inline: .5em;
        /* Top padding clears the header separator: the brackets use
           line-height:0 and extend above the first line, so without this the
           opening bracket of line 1 touches the separator. */
        padding-top: 0.8em;
        padding-bottom: 1em;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }
    /* Non-prose document structure (H3): headings/labels and blank-line
       separators. flex-basis:100% forces them onto their own row in the
       wrapping sentence flow. They are static text, no brackets or badges. */
    .doc-heading {
        position: relative;
        flex-basis: 100%;
        width: 100%;
        font-weight: 600;
        margin-top: 0.6em;
        line-height: 1.35;
        user-select: text;
        cursor: help;
    }
    .doc-heading:first-child {
        margin-top: 0;
    }
    /* Custom hover tooltip for excluded blocks: the native title attribute does
       not render inside this shadow DOM, so we draw it from data-tip. */
    .doc-heading::after,
    .doc-quote::after {
        content: attr(data-tip);
        position: absolute;
        left: 0;
        top: calc(100% + 2px);
        z-index: 20;
        width: max-content;
        max-width: 280px;
        padding: 0.4em 0.6em;
        border-radius: 4px;
        background: #333;
        color: #fff;
        font-weight: 400;
        font-style: normal;
        font-size: 0.78em;
        line-height: 1.3;
        white-space: normal;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        transition: opacity 0.12s ease 0.1s, visibility 0s linear 0.22s;
    }
    .doc-heading:hover::after,
    .doc-quote:hover::after {
        opacity: 1;
        visibility: visible;
        transition: opacity 0.12s ease 0.1s;
    }
    .doc-blank {
        flex-basis: 100%;
        width: 100%;
        height: 0.5em;
    }
    /* Analysed list items (H3): keep the bullet/number marker and indent the
       item; the sentence(s) inside render with their own brackets + level badge. */
    .doc-list-item {
        flex-basis: 100%;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 0.3em;
        padding-left: 1.6em;
        margin-block: 0.1em;
    }
    .list-marker {
        font-weight: 600;
        opacity: 0.8;
        user-select: none;
    }
    /* Block quotes: preserved verbatim (excluded, not analysed), quote-styled. */
    .doc-quote {
        position: relative;
        flex-basis: 100%;
        width: 100%;
        padding-left: 0.8em;
        margin-left: 0.2em;
        border-left: 3px solid color-mix(in oklch, currentColor 30%, transparent);
        font-style: italic;
        line-height: 1.35;
        user-select: text;
        cursor: help;
    }
    [data-view="stats"] {
        margin-block: .5em;
    }

    .level-badge {
        display: grid;
        place-items: center;
        width: 1.5em;
        height: 1.5em;
        border-radius: 50%;
        margin-right: .5em;
        font-family: monospace;
        line-height: 1em;
        color: var(--color-level-text);
        font-weight: bold;
        user-select: none;
    }
    header .level-badge {
        font-size: 2em;
    }
    [data-level="null"], [data-level=""] {
        .level-badge {
            background-color: hsl(0, 0%, 65%);
        }
        .sent-idx,
        .sent-start::before,
        .sent-end::after {
            color: hsl(0, 0%, 65%);
        }
    }
    [data-level="1"] {
        .level-badge {
            background-color: var(--color-level-1);
        }
        .sent-idx,
        .sent-start::before,
        .sent-end::after {
            /* Slightly darker than the badge fill: thin bracket glyphs need
               more depth than a filled disc to hold up against white. */
            color: color-mix(in oklch, var(--color-level-1) 76%, black);
        }
    }
    [data-level="2"] {
        .level-badge {
            background-color: var(--color-level-2);
        }
        .sent-idx,
        .sent-start::before,
        .sent-end::after {
            /* Slightly darker than the badge fill: thin bracket glyphs need
               more depth than a filled disc to hold up against white. */
            color: color-mix(in oklch, var(--color-level-2) 76%, black);
        }
    }
    [data-level="3"] {
        .level-badge {
            background-color: var(--color-level-3);
        }
        .sent-idx,
        .sent-start::before,
        .sent-end::after {
            /* Slightly darker than the badge fill: thin bracket glyphs need
               more depth than a filled disc to hold up against white. */
            color: color-mix(in oklch, var(--color-level-3) 76%, black);
        }
    }
    [data-level="4"] {
        .level-badge {
            background-color: var(--color-level-4);
        }
        .sent-idx,
        .sent-start::before,
        .sent-end::after {
            /* Slightly darker than the badge fill: thin bracket glyphs need
               more depth than a filled disc to hold up against white. */
            color: color-mix(in oklch, var(--color-level-4) 76%, black);
        }
    }

    .sentence {
        --scale: 1.25;
        display: contents;

        .sent-start-group,
        .sent-end-group {
            position: relative;
            display: inline-flex;
            align-items: center;
            white-space: nowrap;
            transition: transform 0.2s ease;
        }

        &:has(.sent-start-group:hover, .sent-end-group:hover) .sent-start-group,
        &:has(.sent-start-group:hover, .sent-end-group:hover) .sent-end-group {
            transform: scale(var(--scale));
        }

        .sent-idx {
            font-size: .7em;
            position: absolute;
            top: 1em;
            right: 100%;
            margin-right: -.5em;
            text-align: right;
            font-family: monospace;
        }
        .sent-start::before,
        .sent-end::after {
            font-family: monospace;
            font-size: 2.4em;
            vertical-align: middle;
            /* Keep the tall bracket glyph from inflating the line box, so line
               spacing follows the text rather than the brackets. */
            line-height: 0;
        }
        .sent-start::before {
            content: '[';
            padding-right: 0.2em;
        }
        .sent-end::after {
            content: ']';
            padding-left: 0.2em;
        }
    }
    .word {
        padding-inline: .55em;
        padding-block: .3em;
        margin-inline: .1em;
        border-radius: .25em;
        cursor: default;

        transition: filter 0.2s ease;

        &:hover {
            filter: brightness(0.85);
        }

        &:not([data-sem-type]):hover {
            background-color: color-mix(in oklch, currentColor 15%, transparent);
        }

        &[data-sem-type] {
            color: black;
        }
        &[data-sem-type="concrete"] {
            background-color: var(--color-concrete);
        }
        &[data-sem-type="abstract"] {
            background-color: var(--color-abstract);
        }
        &[data-sem-type="undefined"] {
            background-color: var(--color-undefined);
        }
        &[data-sem-type="unknown"] {
            background-color: var(--color-unknown);
        }

    }
    .popup {
        display: none;
        pointer-events: none;
        position: fixed;
        padding: 0.5em 1em;
        border: 1px solid currentColor;
        border-radius: .25em;
        background: var(--vscode-notebook-editorBackground, var(--background));
        z-index: 1000;

        .label {
            font-size: .8125em;
        }
        .value {
            font-family: monospace;
            font-size: 1.25em;
        }
        &.visible {
            display: grid;
            column-gap: 1rem;
            grid-template-columns: auto 1fr;
            align-items: center;
        }
    }

    /* Editor mode styles */
    :host([mode="editor"]) {
        --color-suggestion-pending: rgba(255, 176, 176, 0.75);
        --color-suggestion-accepted: rgba(157, 239, 182, 0.75);
        --color-suggestion-ignored: hsla(0, 0%, 50%, 0.1);
    }

    /* Editor mode never shows the semantic-type colors (those belong to the
       analysis view); suggestion highlights use the word background instead. */
    :host([mode="editor"]) .word[data-sem-type] {
        background-color: transparent;
        color: inherit;
    }

    .editor-toolbar {
        display: flex;
        align-items: center;
        gap: 1rem;
        padding: 0.5rem 1rem;
        border-bottom: 1px solid currentColor;
        background: color-mix(in oklch, currentColor 5%, transparent);

        .suggestion-counts {
            display: flex;
            gap: 1rem;
            font-size: 0.875em;

            .count-item {
                display: flex;
                align-items: center;
                gap: 0.25rem;

                &.pending .count-badge { background: var(--color-suggestion-pending); }
                &.accepted .count-badge { background: var(--color-suggestion-accepted); }
                &.ignored .count-badge { opacity: 0.5; }
            }

            .count-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 1.5em;
                height: 1.5em;
                padding: 0 0.25em;
                border-radius: 0.75em;
                font-family: monospace;
                font-size: 0.875em;
            }
        }

        .toolbar-actions {
            margin-left: auto;
            display: flex;
            flex-wrap: wrap;
            gap: 0.5rem;
        }

        .copy-result-btn, .continue-edit-btn {
            padding: 0.375rem 0.75rem;
            font-size: 0.875em;
            color: currentColor;
            background: transparent;
            border: 1px solid currentColor;
            border-radius: 0.25rem;
            cursor: pointer;
            transition: background-color 0.2s;

            &:hover {
                background: color-mix(in oklch, currentColor 10%, transparent);
            }

            &.copied {
                background: var(--color-suggestion-accepted);
            }
        }
    }

    /* Suggestion highlights */
    .word[data-suggestion-id] {
        position: relative;
        cursor: pointer;
    }

    .word[data-suggestion-status="pending"] {
        background: var(--color-suggestion-pending) !important;
        outline: 2px solid hsla(50, 100%, 50%, 0.5);
        outline-offset: 1px;
    }

    .word[data-suggestion-status="accepted"] {
        background: var(--color-suggestion-accepted) !important;
    }

    .word.suggestion-changed {
        background: var(--color-suggestion-accepted) !important;
        border-bottom: 2px solid hsl(120, 60%, 40%);
        color: inherit;
    }

    .word[data-suggestion-status="ignored"] {
        background: transparent !important;
        outline: none !important;
        opacity: 0.5;
    }

    /* Sentence-level suggestion highlights are applied per-word
       via data-suggestion-id on each .word element, using the
       same .word[data-suggestion-status] rules above. */

    /* Connective (coherence) merge marker: a small clickable chip at the start
       of the second sentence, proposing a verbindingswoord to join the pair. */
    .connective-marker {
        display: inline-flex;
        align-items: center;
        gap: 0.1em;
        margin-right: 0.35em;
        padding: 0.05em 0.45em;
        border-radius: 999px;
        font-size: 0.82em;
        font-style: italic;
        white-space: nowrap;
        cursor: pointer;
        background: var(--color-suggestion-pending);
        border: 1px solid color-mix(in oklch, var(--color-suggestion-pending) 70%, black);
        color: color-mix(in oklch, var(--color-suggestion-pending) 30%, black);
        transition: filter 0.12s ease;
    }
    .connective-marker:hover {
        filter: brightness(0.94);
    }

    /* Words of an accepted merged sentence stay clickable so the popup (and its
       "Ongedaan maken") is reachable. */
    .word[data-connective-id] {
        cursor: pointer;
    }

    /* Free editing: words the user wrote themselves (a dotted underline, no
       suggestion colour), and the placeholder of a deleted sentence. Plain
       words of an editable text open their sentence on click. */
    :host([free-edit][mode="editor"]) .sentence .word { cursor: pointer; }
    .word.user-edited {
        text-decoration: underline dotted color-mix(in oklch, currentColor 55%, transparent);
        text-underline-offset: 0.25em;
    }
    .sentence-deleted .word {
        font-style: italic;
        font-size: 0.85em;
        opacity: 0.6;
    }
    .sentence-edit-row {
        margin-top: 0.6em;
        padding-top: 0.5em;
        border-top: 1px solid color-mix(in oklch, currentColor 15%, transparent);
    }
    .sentence-edit-row .edit-btn { margin-left: 0; }

    /* A sentence absorbed into the preceding one by an accepted merge is hidden;
       its text now lives in the merged first sentence. */
    .connective-absorbed {
        display: none !important;
    }

    /* Enumeration → bullet-list. Pending chip mirrors the connective marker. */
    .enum-marker {
        display: inline-flex;
        align-items: center;
        gap: 0.1em;
        margin-right: 0.35em;
        padding: 0.05em 0.45em;
        border-radius: 999px;
        font-size: 0.82em;
        font-style: italic;
        white-space: nowrap;
        cursor: pointer;
        background: var(--color-suggestion-pending);
        border: 1px solid color-mix(in oklch, var(--color-suggestion-pending) 70%, black);
        color: color-mix(in oklch, var(--color-suggestion-pending) 30%, black);
        transition: filter 0.12s ease;
    }
    .enum-marker:hover { filter: brightness(0.94); }

    /* An accepted enumeration: a lead-in line + an indented bullet list. */
    .enum-accepted {
        display: block;
        /* The sentences view is a flex-wrap row of words; take a full row so the
           list stands on its own, with the previous sentence ending above it and
           the next sentence starting below it (rather than wrapping alongside). */
        flex: 0 0 100%;
        margin: 0.35em 0;
        cursor: pointer;
    }
    /* Bracket the whole block like a sentence: the index and opening bracket lead
       the intro line, and a foot carries the closing bracket followed by the
       level badge. The .sent-start/.sent-end glyph and .sent-idx rules are scoped
       to .sentence, so re-declare them here; colours still come from data-level. */
    .enum-accepted .sent-idx {
        font-size: .7em;
        font-family: monospace;
        margin-right: .3em;
        vertical-align: middle;
    }
    .enum-accepted .enum-intro { vertical-align: middle; }
    .enum-accepted .sent-start::before { content: '['; padding-right: 0.2em; }
    .enum-accepted .sent-end::after { content: ']'; padding-left: 0.2em; }
    .enum-accepted .sent-start::before,
    .enum-accepted .sent-end::after {
        font-family: monospace;
        font-size: 2.4em;
        vertical-align: middle;
        line-height: 0;
    }
    .enum-accepted .enum-foot {
        display: flex;
        align-items: center;
        margin-top: 0.15em;
    }
    .enum-accepted .enum-intro {
        display: inline-block;
        background: var(--color-suggestion-accepted);
        border-bottom: 2px solid hsl(120, 60%, 40%);
        padding: 0 0.15em;
    }
    .enum-accepted .enum-list {
        margin: 0.25em 0 0;
        padding-left: 1.5em;
        list-style: disc;
    }
    .enum-accepted .enum-item { margin: 0.1em 0; }

    /* Multi-variant sentence rewrite: a choice among conservative, intermediate and full. */
    .variant-choice-label {
        font-weight: 600;
        margin: 0.5em 0 0.25em;
    }
    .variant {
        /* Both options are equal green cards; hover emphasises the one under the
           cursor, and the accepted one gets a stronger fill (.variant-chosen). */
        border: 1px solid hsl(145, 45%, 58%);
        border-radius: 6px;
        padding: 0.4em 0.55em;
        margin-bottom: 0.45em;
        transition: background 0.15s ease, border-color 0.15s ease;
    }
    .variant:hover {
        border-color: hsl(145, 55%, 40%);
        background: color-mix(in oklch, hsl(145, 50%, 45%) 13%, transparent);
    }
    .variant-chosen {
        border-color: hsl(145, 55%, 40%);
        background: color-mix(in oklch, hsl(145, 50%, 45%) 18%, transparent);
    }
    .variant-head {
        display: flex;
        align-items: baseline;
        gap: 0.5em;
        margin-bottom: 0.2em;
    }
    .variant-label { font-weight: 600; }
    .variant-descr { font-size: 0.82em; opacity: 0.65; }
    .variant-action { margin-top: 0.4em; }
    @media (prefers-color-scheme: dark) {
        .variant { border-color: hsl(145, 35%, 42%); }
    }

    /* "Bewerk": edit a rewrite before accepting it. Secondary to accepting, so
       an outline; inside .suggestion-actions the shared button rule wins. */
    .edit-btn {
        margin-left: 0.4em;
        padding: 0.15em 0.6em;
        font-size: 0.85em;
        color: currentColor;
        background: transparent;
        border: 1px solid color-mix(in oklch, currentColor 45%, transparent);
        border-radius: 0.25rem;
        cursor: pointer;
    }
    .edit-btn:hover { background: color-mix(in oklch, currentColor 10%, transparent); }

    /* The edit box. 16px keeps iOS from zooming the page when it gets focus. */
    .edit-text {
        display: block;
        width: 100%;
        box-sizing: border-box;
        min-height: 5em;
        margin: 0.5em 0 0.25em;
        padding: 0.45em 0.55em;
        font: inherit;
        font-size: 16px;
        line-height: 1.4;
        color: inherit;
        background: color-mix(in oklch, currentColor 4%, transparent);
        border: 1px solid color-mix(in oklch, currentColor 35%, transparent);
        border-radius: 0.3rem;
        resize: vertical;
    }
    .edit-text:focus { outline: 2px solid hsl(145, 50%, 45%); outline-offset: 1px; }
    .edit-message { color: hsl(0, 65%, 50%); font-size: 0.85em; margin: 0.2em 0 0.4em; }
    .edit-message[hidden] { display: none; }

    /* How an accepted change moved its sentence's LiNT score (lower = easier). */
    .sentence-score { margin: 0.5em 0 0.35em; font-size: 0.9em; font-weight: 600; }
    .sentence-score-easier { color: hsl(145, 55%, 32%); }
    .sentence-score-harder { color: hsl(0, 60%, 45%); }
    .sentence-score-same, .sentence-score-scoring { font-weight: 400; opacity: 0.75; }
    .sentence-score-failed { font-weight: 400; color: hsl(0, 60%, 45%); }
    /* In an edit box: the score of the draft. It keeps its line while empty,
       so the text box does not jump, and dims while the draft is ahead of it. */
    .live-score { min-height: 1.35em; margin-bottom: 0; transition: opacity 0.15s; }
    .live-score-stale { opacity: 0.45; }
    @media (prefers-color-scheme: dark) {
        .sentence-score-easier { color: hsl(145, 50%, 60%); }
        .sentence-score-harder { color: hsl(0, 70%, 68%); }
    }

    /* Bullet-list preview inside the popup. */
    .enum-preview-intro { display: block; font-weight: 600; }
    .enum-preview {
        margin: 0.2em 0 0;
        padding-left: 1.3em;
        list-style: disc;
    }
    .enum-preview li { margin: 0.1em 0; }

    /* Suggestion popup */
    .suggestion-popup {
        display: none;
        pointer-events: auto;
        position: fixed;
        max-width: 500px;
        /* Clusters with several alternatives can be taller than the viewport;
           scroll inside the popup instead of clipping (Henk: "de tweede
           suggestie is maar half zichtbaar"). */
        max-height: calc(100vh - 2rem);
        /* The visible height on mobile: 100vh includes the area behind the
           browser's toolbars there. Ignored where dvh is unsupported. */
        max-height: calc(100dvh - 2rem);
        overflow-y: auto;
        padding: 1rem;
        border: 2px solid #b3b3ab;
        border-radius: 10px;
        background: white;
        color: #525347;
        font-family: Verdana, sans-serif;
        font-size: 12px;
        box-shadow: 5px 5px 8px rgba(0,0,0,0.2);
        z-index: 1001;

        &.visible {
            display: block;
        }
    }

    .suggestion-popup-content {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
    }

    .suggestion-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;

        .suggestion-type {
            font-weight: 600;
            font-size: 0.9em;
        }

        .suggestion-category {
            font-size: 0.75em;
            padding: 0.125rem 0.5rem;
            border-radius: 1rem;
            background: color-mix(in oklch, currentColor 10%, transparent);
            opacity: 0.8;
        }
    }

    .status-badge {
        display: inline-block;
        padding: 0.125rem 0.5rem;
        border-radius: 1rem;
        font-size: 0.75em;
        text-transform: uppercase;
        letter-spacing: 0.05em;

        &.pending {
            background: var(--color-suggestion-pending);
        }
        &.accepted {
            background: var(--color-suggestion-accepted);
        }
        &.ignored {
            background: var(--color-suggestion-ignored);
        }
    }

    .suggestion-comparison {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.75rem;
        background: color-mix(in oklch, currentColor 5%, transparent);
        border-radius: 0.25rem;

        .original, .suggested {
            display: flex;
            flex-direction: column;
            gap: 0.25rem;
        }

        .label {
            font-size: 0.75em;
            opacity: 0.7;
            text-transform: uppercase;
            letter-spacing: 0.05em;
        }

        .text {
            line-height: 1.5;

            del {
                text-decoration: line-through;
                opacity: 0.6;
                text-decoration-color: currentColor;
            }

            ins {
                text-decoration: none;
                font-style: normal;
                background: color-mix(in oklch, oklch(0.7 0.18 145) 30%, transparent);
                border-radius: 0.2em;
                padding: 0.05em 0.15em;
            }
        }
    }

    .suggestion-explanation {
        font-size: 0.9em;
        line-height: 1.5;
        padding: 0.5rem;
        background: color-mix(in oklch, currentColor 3%, transparent);
        border-radius: 0.25rem;
        border-left: 3px solid currentColor;

        .label {
            font-size: 0.75em;
            opacity: 0.7;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            display: block;
            margin-bottom: 0.25rem;
        }
    }

    /* Original score/level shown beside the current one for progress context. */
    .lint-score-orig,
    .level-orig {
        font-family: var(--font-ui, sans-serif);
        font-size: 0.62em;
        opacity: 0.55;
        font-weight: normal;
        margin-left: 0.4em;
        white-space: nowrap;
    }
    .lint-score-orig[hidden],
    .level-orig[hidden] {
        display: none;
    }

    /* Transient score-delta badge popped next to an accepted suggestion. */
    .score-flash {
        position: fixed;
        z-index: 1002;
        pointer-events: none;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.05rem;
        padding: 0.25rem 0.5rem;
        border-radius: 0.4rem;
        font-family: Verdana, sans-serif;
        font-size: 13px;
        font-weight: 700;
        line-height: 1.15;
        color: white;
        background: #2a5c38;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
        animation: score-flash-rise 1.6s ease-out forwards;
    }
    .score-flash.worse {
        background: #8a8a83;
    }
    .score-flash-level {
        font-size: 11px;
        font-weight: 500;
        opacity: 0.9;
    }
    @keyframes score-flash-rise {
        0%   { opacity: 0; transform: translateY(6px) scale(0.96); }
        15%  { opacity: 1; transform: translateY(0) scale(1); }
        70%  { opacity: 1; transform: translateY(-6px); }
        100% { opacity: 0; transform: translateY(-16px); }
    }
    @media (prefers-reduced-motion: reduce) {
        .score-flash { animation: score-flash-fade 1.6s ease-out forwards; }
        @keyframes score-flash-fade {
            0%, 80% { opacity: 1; }
            100%    { opacity: 0; }
        }
    }

    .suggestion-note {
        font-size: 0.85em;
        line-height: 1.45;
        font-style: italic;
        opacity: 0.85;
        padding: 0.4rem 0.5rem;
        border-radius: 0.25rem;
        background: color-mix(in oklch, #d8a200 12%, transparent);
    }

    .suggestion-group {
        font-size: 0.85em;
        line-height: 1.45;
        padding: 0.4rem 0.5rem;
        border-radius: 0.25rem;
        background: color-mix(in oklch, #5cb87a 12%, transparent);

        .suggestion-group-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 0.5rem;
            margin-top: 0.4rem;
        }

        button {
            flex: 1;
            padding: 0.35rem 0.75rem;
            font-size: 0.95em;
            color: currentColor;
            background: transparent;
            border: 1px solid currentColor;
            border-radius: 0.25rem;
            cursor: pointer;
        }

        .group-accept-btn {
            background: #9defb6;
            border-color: #5cb87a;
            color: #2a5c38;
        }
    }

    .suggestion-actions {
        display: flex;
        gap: 0.5rem;
        padding-top: 0.5rem;
        border-top: 1px solid color-mix(in oklch, currentColor 20%, transparent);

        button {
            flex: 1;
            padding: 0.5rem 1rem;
            font-size: 0.875em;
            color: currentColor;
            background: transparent;
            border: 1px solid currentColor;
            border-radius: 0.25rem;
            cursor: pointer;
            transition: all 0.2s;

            &:hover {
                background: color-mix(in oklch, currentColor 10%, transparent);
            }
        }

        .accept-btn {
            background: #9defb6;
            border-color: #5cb87a;
            color: #2a5c38;

            &:hover {
                background: #7de0a0;
            }
        }

        .ignore-btn {
            opacity: 0.7;

            &:hover {
                opacity: 1;
            }
        }

        .reset-btn {
            font-size: 0.8em;
        }
    }

    .suggestion-section {
        padding-bottom: 0.75rem;
        border-bottom: 1px solid color-mix(in oklch, currentColor 15%, transparent);

        &:last-child {
            padding-bottom: 0;
            border-bottom: none;
        }
    }

    .suggestion-section + .suggestion-section {
        padding-top: 0.75rem;
    }

    /* Whole-text summary: "biggest opportunity" headline + ranked kernmaat bars. */
    .text-summary {
        display: grid;
        gap: 0.85em;
        padding: 0.9em 1.1em;
        border-bottom: 1px solid currentColor;
        background: light-dark(hsl(60, 60%, 96%), hsl(60, 3%, 11%));
    }
    .text-summary .ts-headline {
        display: grid;
        gap: 0.15em;
    }
    .text-summary .ts-headline-label {
        font-size: 0.72em;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        opacity: 0.65;
    }
    .text-summary .ts-headline-dim {
        font-size: 1.15em;
        font-weight: 600;
    }
    .text-summary .ts-headline-tip {
        font-size: 0.9em;
        opacity: 0.8;
    }
    .text-summary .ts-headline.ts-balanced {
        font-size: 0.95em;
        opacity: 0.8;
    }
    .text-summary .ts-bars {
        display: grid;
        gap: 0.3em;
    }
    .text-summary .ts-row {
        display: grid;
        grid-template-columns: 12em 1fr 4.5em;
        align-items: center;
        gap: 0.6em;
        font-size: 0.85em;
    }
    .text-summary .ts-row.ts-ok {
        opacity: 0.45;
    }
    .text-summary .ts-bar {
        position: relative;
        height: 0.55em;
        border-radius: 0.3em;
        background: light-dark(hsl(60, 15%, 92%), hsl(60, 5%, 16%));
        overflow: hidden;
    }
    /* Grey baseline segment (whole original problem). The tail that shows
       through behind the coloured fill is the difficulty already resolved. */
    .text-summary .ts-bar-base {
        position: absolute;
        inset: 0 auto 0 0;
        height: 100%;
        border-radius: inherit;
        background: light-dark(hsl(60, 8%, 76%), hsl(60, 4%, 34%));
    }
    /* Coloured "still remaining" segment, painted over the grey baseline. */
    .text-summary .ts-bar-fill {
        position: absolute;
        inset: 0 auto 0 0;
        height: 100%;
        border-radius: inherit;
        background: var(--color-level-3);
        transition: width 0.3s ease;
    }
    .text-summary .ts-row:first-child .ts-bar-fill {
        background: var(--color-level-4);
    }
    .text-summary .ts-points {
        text-align: right;
        font-variant-numeric: tabular-nums;
        opacity: 0.7;
    }

    /* Narrow screens: the header, document scores and toolbar are flex rows
       with a large gap and no wrap, which overflow horizontally on a phone.
       Shrink the gap and let them wrap so everything stays within the viewport. */
    @media (max-width: 600px) {
        :host { --gap: 1em; max-width: 100%; }
        #content-area { max-width: 100%; overflow-x: hidden; }
        header {
            flex-wrap: wrap;
            gap: 0.75em;
            padding-right: 1.75em; /* room for the absolute view-toggle */
        }
        .document-scores { flex-wrap: wrap; gap: 1em; }
        .document-scores .doc-stat { gap: 0.5em; }
        .level-legend { display: none; } /* full legend lives in the uitleg panel */
        header .level-badge { font-size: 1.4em; }
        .editor-toolbar { flex-wrap: wrap; gap: 0.5rem; }
        .suggestion-counts { gap: 0.6rem; }
        .text-summary { padding: 0.75em 0.9em; }
        .text-summary .ts-row { grid-template-columns: 8.5em 1fr 4em; font-size: 0.8em; gap: 0.4em; }
        [data-view="sentences"] { font-size: 0.95em; padding-inline: .25em; }
        .word { padding-inline: .4em; }
        /* The closing bracket + level badge are the widest trailing unit and
           poked past the right edge; shrink the brackets and the badge's
           trailing margin so the sentence-end group stays inside the viewport. */
        .sent-start::before, .sent-end::after { font-size: 1.7em; }
        .level-badge { margin-right: .25em; }
        .suggestion-popup { max-width: calc(100vw - 1rem); }
    }
`
