// The QuickBooks change-set view model for the estmere-qbo-card Desktop plugin (ADR-0067).
//
// Input: `{schema: 'qbo-change-set/1', text, ledger}`: the gateway's change-set text and the same change as the Ledger app's
// change-set payload (`ledger_change_set`), both from ONE `estmere_qbo_api_preview` result. Output: a bounded view model the
// plugin draws. Pure: nothing fetched; every string made safe to show (hidden and bidirectional characters become escapes);
// the plugin draws it with createElement, never innerHTML, so nothing here can inject markup.
export const CHANGE_SET_SCHEMA = 'qbo-change-set/1';
const MAX_TEXT = 12_000;
const MAX_LINES = 200;
const MAX_FIELDS = 120;
const MAX_STRING = 1_000;
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const LOOKALIKE_SPACE = /(?! )[\p{Zs}\u2423]/gu;
function escapeChar(char) {
    const code = char.codePointAt(0) ?? 0;
    const hex = code.toString(16);
    return code < 0x100 ? `\\x${hex.padStart(2, '0')}` : code < 0x10000 ? `\\u${hex.padStart(4, '0')}` : `\\U${hex.padStart(8, '0')}`;
}
/** A QuickBooks or gateway string as the person reads it: bounded, with hidden characters shown as escapes. */
export function safeText(value, limit = MAX_STRING) {
    const raw = typeof value === 'string'
        ? value
        : typeof value === 'number' || typeof value === 'boolean'
            ? String(value)
            : '';
    const cut = raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
    return cut.replace(HIDDEN, char => (char === '\n' ? ' ' : escapeChar(char))).replace(LOOKALIKE_SPACE, escapeChar);
}
const isObj = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const cents = (value) => Math.round((value ?? 0) * 100);
function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
/** The verbatim text, bounded and with hidden characters escaped (line breaks and indentation kept). */
export function safeBlock(value) {
    if (typeof value !== 'string') {
        return '';
    }
    return value
        .slice(0, MAX_TEXT)
        .replace(/\r\n?/g, '\n')
        .replace(/\t/g, '    ')
        .split('\n')
        .slice(0, 400)
        .map(line => line.replace(HIDDEN, escapeChar).replace(LOOKALIKE_SPACE, escapeChar).replace(/\s+$/, ''))
        .join('\n');
}
// -- the gateway text: header rows and warnings -------------------------------------------------------------------
const HEAD_LABEL = /^(Client|Company|Change|Date|Books|Reason|Fingerprint): *(.*)$/;
function readHead(text) {
    const head = [];
    const warnings = [];
    let ruled = false;
    let open = '';
    for (const line of text.split('\n')) {
        if (/^-{20,}$/.test(line.trim())) {
            ruled = true;
            open = '';
            continue;
        }
        const warning = /^WARNING: ?(.*)$/.exec(line);
        if (warning) {
            warnings.push(warning[1]);
            open = 'warning';
            continue;
        }
        if (!ruled) {
            const row = HEAD_LABEL.exec(line);
            if (row) {
                head.push([row[1], row[2]]);
                open = 'head';
                continue;
            }
        }
        // A wrapped value continues on a line that starts with spaces.
        if (open && /^ {4,}\S/.test(line)) {
            if (open === 'head' && head.length) {
                head[head.length - 1][1] += ` ${line.trim()}`;
            }
            else if (open === 'warning' && warnings.length) {
                warnings[warnings.length - 1] += ` ${line.trim()}`;
            }
            continue;
        }
        open = '';
    }
    return { head, warnings };
}
// -- lines ----------------------------------------------------------------------------------------------------------
function readLine(raw) {
    if (!isObj(raw)) {
        return null;
    }
    const posting = typeof raw.posting_type === 'string' ? raw.posting_type.toLowerCase() : '';
    return {
        account: safeText(raw.account) || (raw.account_id ? `Account ${safeText(raw.account_id)}` : '?'),
        amount: numberOrNull(raw.amount),
        side: posting === 'debit' ? 'debit' : posting === 'credit' ? 'credit' : '',
        entity: safeText(raw.entity),
        klass: safeText(raw.class ?? raw.klass),
        note: safeText(raw.description),
        mark: ''
    };
}
function readLines(raw) {
    const lines = [];
    const keys = [];
    for (const item of (Array.isArray(raw) ? raw : []).slice(0, MAX_LINES)) {
        const line = readLine(item);
        if (line) {
            lines.push(line);
            keys.push(lineKey(item, line));
        }
    }
    return { lines, keys };
}
// What makes two lines "the same line" for the marks: QuickBooks' own line id when there is one, and everything a
// reviewer can see in the row (account, side, amount, name, class, memo), so a change to any of them marks the row.
function lineKey(raw, line) {
    return [safeText(raw.line_id), safeText(raw.account_id) || line.account, line.side, cents(line.amount), line.entity, line.klass, line.note].join('|');
}
// -- fields: what the line tables do not show -----------------------------------------------------------------------
const SKIP_TOP = new Set(['Id', 'SyncToken', 'MetaData', 'domain', 'sparse', 'TotalAmt', 'Balance', 'time']);
// A leaf the line tables already show (account, amount, side, name, class, memo) is not repeated in the field list.
const SHOWN_IN_TABLE = /^Line\[\d+\]\.(Id|LineNum|Amount|Description|DetailType|\w+Detail\.(PostingType|AccountRef|ItemRef|ClassRef|Entity(\.EntityRef|\.Type)?))$/;
function isRef(value) {
    const keys = Object.keys(value);
    return keys.length > 0 && 'value' in value && keys.every(key => key === 'value' || key === 'name' || key === 'type');
}
function refText(value) {
    const name = safeText(value.name);
    const id = safeText(value.value);
    return name ? (id ? `${name} (id ${id})` : name) : id;
}
function leaves(node, path, out, depth = 0) {
    if (out.size > 1_500 || depth > 8) {
        return;
    }
    if (Array.isArray(node)) {
        node.slice(0, MAX_LINES).forEach((item, index) => leaves(item, `${path}[${index + 1}]`, out, depth + 1));
    }
    else if (isObj(node)) {
        if (isRef(node)) {
            out.set(path, refText(node));
            return;
        }
        for (const [key, value] of Object.entries(node)) {
            if (!path && SKIP_TOP.has(key)) {
                continue;
            }
            leaves(value, path ? `${path}.${key}` : key, out, depth + 1);
        }
    }
    else if (node !== null && node !== undefined) {
        out.set(path, safeText(typeof node === 'string' ? node : String(node)));
    }
}
// A line table row is wholly shown, so for a line whose ref leaves differ the path is the table's business. A leaf that
// ends in a Ref is table-covered when it sits where the table reads it.
function coveredByTable(path) {
    const plain = path.replace(/\.(value|name)$/, '');
    return SHOWN_IN_TABLE.test(path) || SHOWN_IN_TABLE.test(plain);
}
function fieldChanges(before, after, operation) {
    const now = new Map();
    const was = new Map();
    leaves(after, '', now);
    if (before) {
        leaves(before, '', was);
    }
    const out = [];
    for (const [path, value] of now) {
        if (coveredByTable(path) || path === 'TxnDate' || path === 'PrivateNote') {
            continue;
        }
        const old = was.get(path);
        if (operation === 'update' && old === value) {
            continue;
        }
        out.push({ path, was: old ?? '', now: value });
    }
    // A field the update drops is a change too.
    if (operation === 'update') {
        for (const [path, old] of was) {
            if (!now.has(path) && !coveredByTable(path) && path !== 'TxnDate' && path !== 'PrivateNote') {
                out.push({ path, was: old, now: '' });
            }
        }
    }
    return { fields: out.slice(0, MAX_FIELDS), more: Math.max(0, out.length - MAX_FIELDS) };
}
// -- the card ---------------------------------------------------------------------------------------------------------
function operationOf(item, display, head) {
    const change = (head.find(([label]) => label === 'Change')?.[1] ?? '').trim().toUpperCase();
    const op = `${safeText(display.operation)} ${safeText(display.op)} ${safeText(item.after?.op)}`.toLowerCase();
    if (/^VOID\b/.test(change) || /\bvoid/.test(op)) {
        return 'void';
    }
    if (/^DELETE\b/.test(change) || /\bdelete/.test(op)) {
        return 'delete';
    }
    if (/^CREATE\b/.test(change) || /create/.test(op)) {
        return 'create';
    }
    return 'update';
}
/** The bounded, safe view model of an approval's `change_set` field, or null when it is not one this card draws. */
export function parseChangeSetCard(raw) {
    if (!isObj(raw) || raw.schema !== CHANGE_SET_SCHEMA || !isObj(raw.ledger)) {
        return null;
    }
    const items = Array.isArray(raw.ledger.items) ? raw.ledger.items : [];
    const item = items.length === 1 && isObj(items[0]) ? items[0] : null;
    if (!item) {
        return null;
    }
    const display = isObj(item.display) ? item.display : {};
    const beforeSide = isObj(item.before) ? item.before : {};
    const afterSide = isObj(item.after) ? item.after : {};
    const text = safeBlock(raw.text);
    const { head, warnings } = readHead(text);
    const operation = operationOf(item, display, head);
    const afterBody = (isObj(afterSide.journal) ? afterSide.journal : isObj(afterSide.txn) ? afterSide.txn : {});
    const beforeBody = (isObj(beforeSide.journal) ? beforeSide.journal : isObj(beforeSide.txn) ? beforeSide.txn : null);
    const entity = safeText(item.txn_type) || 'Transaction';
    const isDelete = operation === 'delete' || operation === 'void';
    const shown = readLines(display.lines);
    const current = readLines(display.before_lines);
    // Marks: green for a line the change adds or alters, red for a line as it is now that it changes or removes.
    let lines = shown.lines;
    let beforeLines = [];
    if (isDelete) {
        // The whole entry, in red: the entry as it stands now (before), else the lines the payload lists.
        lines = (current.lines.length ? current : shown).lines.map(line => ({ ...line, mark: 'remove' }));
    }
    else if (operation === 'update' && current.lines.length) {
        const keepAfter = new Set(current.keys);
        const keepBefore = new Set(shown.keys);
        lines = shown.lines.map((line, index) => ({ ...line, mark: keepAfter.has(shown.keys[index]) ? '' : 'add' }));
        beforeLines = current.lines
            .map((line, index) => ({ line, key: current.keys[index] }))
            .filter(({ key }) => !keepBefore.has(key))
            .map(({ line }) => ({ ...line, mark: 'remove' }));
    }
    else if (operation === 'create') {
        lines = shown.lines.map(line => ({ ...line, mark: 'add' }));
    }
    const hasSides = lines.some(line => line.side) || beforeLines.some(line => line.side);
    const sum = (side) => lines.filter(line => line.side === side).reduce((total, line) => total + cents(line.amount), 0);
    const date = safeText(display.date) || safeText(afterBody.TxnDate);
    const memo = safeText(display.memo) || safeText(afterBody.PrivateNote);
    const wasDate = safeText(display.before_date) || safeText(beforeBody?.TxnDate);
    const wasMemo = safeText(beforeBody?.PrivateNote);
    const { fields, more } = fieldChanges(isDelete ? null : beforeBody, isDelete ? {} : afterBody, operation);
    const why = isObj(display.why) ? safeText(display.why.text) : safeText(display.why) || safeText(item.evidence);
    const dateRow = head.find(([label]) => label === 'Date' || label === 'Books')?.[1] ?? '';
    const alert = /CLOSED PERIOD/i.test(dateRow) ? dateRow : '';
    // Only what differs: a memo-only update says the memo, a date move says the date.
    const dateMoved = operation === 'update' && wasDate !== date;
    const memoMoved = operation === 'update' && wasMemo !== memo;
    const headerText = (day, note) => [dateMoved ? day || 'no date' : '', memoMoved ? (note ? `“${note}”` : 'no memo') : ''].filter(Boolean).join(' · ');
    const headerWas = dateMoved || memoMoved ? { text: headerText(wasDate, wasMemo) } : null;
    const headerNow = dateMoved || memoMoved ? headerText(date, memo) : '';
    return {
        operation,
        entity,
        txnId: safeText(item.txn_id ?? display.txn_id).replace(/^new:.*/, ''),
        docNumber: safeText(display.doc_number),
        headline: safeText(raw.ledger.headline) || `1 ${entity}`,
        head: head.filter(([label]) => label !== 'Reason'),
        warnings,
        alert,
        date,
        was: headerWas,
        now: { text: headerNow },
        memo,
        hasSides,
        lines,
        beforeLines,
        fields,
        fieldsMore: more,
        why: why || safeText(head.find(([label]) => label === 'Reason')?.[1]),
        syncToken: safeText(display.details?.sync_token ?? item.sync_token),
        text,
        balance: hasSides ? { debit: sum('debit'), credit: sum('credit') } : null
    };
}
// -- where the data comes from: the gateway's own preview result ------------------------------------------------------
//
// The plugin never draws what a message says. It draws what the Estie gateway RETURNED for `estmere_qbo_api_preview`, read
// from the live `tool.complete` event (server -> app, recorded by the Hermes process from the tool's result), keyed by the
// `preview_id` the gateway made. A directive in a message can only NAME a preview; it cannot supply a single drawn character.
/** The wire name Hermes gives the Estie gateway's preview tool: `mcp__<server>__<tool>` (tools/mcp_tool_schema.py::mcp_prefixed_tool_name), the server
 *  being `estie` in the managed layer. Exact on purpose: another MCP server's tool of the same short name is not the gateway. */
export const PREVIEW_TOOL = 'mcp__estie__estmere_qbo_api_preview';
const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{8,120}$/;
export const isPreviewTool = (name) => name === PREVIEW_TOOL;
export const isPreviewId = (value) => typeof value === 'string' && PREVIEW_ID_RE.test(value);
// The result as the event carries it: an object, or JSON text; an MCP envelope may hold the payload under `result` (an
// object or JSON text) or `structuredContent`. Bounded, and only the first level of each is read.
function candidates(result, out = [], depth = 0) {
    if (depth > 3 || out.length > 8) {
        return out;
    }
    if (typeof result === 'string' && result.length <= 400_000 && /^\s*[[{]/.test(result)) {
        try {
            return candidates(JSON.parse(result), out, depth + 1);
        }
        catch {
            return out;
        }
    }
    if (isObj(result)) {
        out.push(result);
        candidates(result.structuredContent, out, depth + 1);
        candidates(result.result, out, depth + 1);
    }
    return out;
}
/** The preview a `tool.complete` event carries, or null. Nothing here trusts a model: the result is the tool's own. */
export function previewFromEvent(event) {
    const payload = isObj(event) && isObj(event.payload) ? event.payload : null;
    if (!payload || !isPreviewTool(payload.name)) {
        return null;
    }
    for (const obj of candidates(payload.result)) {
        const text = obj.change_set;
        const ledger = obj.ledger_change_set;
        if (isPreviewId(obj.preview_id) && typeof text === 'string' && text.length > 0 && text.length <= 20_000 && isObj(ledger)) {
            const wire = { ledger, schema: CHANGE_SET_SCHEMA, text };
            if (parseChangeSetCard(wire)) {
                return { previewId: obj.preview_id, wire };
            }
        }
    }
    return null;
}
/** The fingerprint of a change set: the gateway's `Fingerprint:` header row (batch/1) or, in the older layout, the closing line
 *  ("... until you approve. Fingerprint f10eca0cc181."). The approval card shows the same text, so it shows the same fingerprint. */
export function fingerprintOf(text) {
    const header = /^Fingerprint: *([0-9a-f]{8,64})\.?\s*$/m.exec(text);
    if (header) {
        return header[1];
    }
    const last = /Fingerprint ([0-9a-f]{8,64})\.?\s*$/m.exec(text);
    return last ? last[1] : '';
}
const squash = (value) => value.replace(/\s+/g, '').toLowerCase();
/** Does the drawing say what the exact text says? Every drawn account and amount must be in the text (the gateway wraps long
 *  names, so spaces are ignored). A mismatch means: trust the text, not the drawing. */
export function agreesWithText(card) {
    const body = squash(card.text);
    const missing = [];
    for (const line of [...card.lines, ...card.beforeLines]) {
        // `\\u` escapes and ellipsis cuts only make a name longer in the drawing than in the text, so test the first 24 characters.
        const name = squash(line.account).slice(0, 24);
        if (name && !body.includes(name)) {
            missing.push(line.account);
        }
        if (line.amount !== null && !card.text.includes(line.amount.toFixed(2))) {
            missing.push(`amount ${line.amount.toFixed(2)}`);
        }
    }
    return { agrees: missing.length === 0, missing: [...new Set(missing)].slice(0, 6) };
}

// -- tying a pending approval to a preview ----------------------------------------------------------------------------
/** The comparison the plugin makes between the gateway's text and a pending approval's text: the approval display filter collapses long runs
 *  of spaces into `⟨+N whitespace chars⟩`, so that marker and all whitespace are removed on both sides. */
export const normText = (value) => String(value).replace(/⟨\+\d+ whitespace chars⟩/g, '').replace(/\s+/g, '');
/** The line core patch 0002 writes into every plain card (not agent-controlled): which server and tool the approval is for. */
export const WRITE_TOOL_LINE = /^Server: estie {4}Tool: estmere_qbo_api_write$/m;
/** True when `command` (a pending approval's text) is the approval for exactly this gateway text. */
export function isApprovalFor(command, previewText) {
    return typeof command === 'string' && WRITE_TOOL_LINE.test(command) && normText(command).includes(normText(previewText));
}
// -- the batch directive ------------------------------------------------------------------------------------------------
export const MAX_BATCH = 25;
/** `preview_ids="a,b,c"` (and optional `fingerprints="x,y,z"`) -> `[{id, fingerprint}]`; anything not an id is dropped, never repaired. */
export function parseBatchAttrs(attrs) {
    const ids = typeof attrs?.preview_ids === 'string' ? attrs.preview_ids.split(',').map(v => v.trim()) : [];
    const fps = typeof attrs?.fingerprints === 'string' ? attrs.fingerprints.split(',').map(v => v.trim()) : [];
    const out = [];
    for (let i = 0; i < ids.length && out.length < MAX_BATCH; i++) {
        if (isPreviewId(ids[i]) && !out.some(item => item.id === ids[i])) {
            out.push({ id: ids[i], fingerprint: /^[0-9a-f]{8,64}$/i.test(fps[i] ?? '') ? fps[i] : '' });
        }
    }
    return out;
}
