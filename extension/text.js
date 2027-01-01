// SPDX-License-Identifier: GPL-2.0-or-later
// The text around the cursor. What the keyboard types is known at once and for sure. What the
// application reports often comes late: Firefox describes the text from before the last key, and
// never corrects it. So its reports only count when something else than the keyboard may have
// changed the text: a tap in the window, an arrow key, a paste...
import GLib from 'gi://GLib';

const LATE = 3000; // ms during which the application may still describe an older text
const LATE_STATES = 4; // the last ones, however old
const LONG = 600; // applications only give a part of a long text
const MISSING = 2; // letters a late report may lack
const RETRIES = 4;
const TAP_EFFECT = 1000; // ms for the application to report where a tap put the cursor

const now = () => GLib.get_monotonic_time() / 1000;
const count = text => [...text].length;
const firstLine = text => text.split('\n', 1)[0];
const lastLine = text => text.slice(text.lastIndexOf('\n') + 1);

export class FieldText {
    constructor() {
        this.forget();
    }

    // Another field, or a new start.
    forget() {
        this.before = null; // null when unknown
        this.after = '';
        this._typed = ''; // since the text was last unknown
        this._past = [];
        this.tapDate = 0;
        this._retries = 0;
    }

    // A tap in the window may have moved the cursor or emptied the field: the next report counts.
    tap() {
        this.tapDate = now();
        this._retries = 0;
        if (this.before === null)
            this._typed = '';
    }

    // The cursor moved or the text changed in an unknown way.
    lose() {
        this._remember();
        this.before = null;
        this.after = this._typed = '';
        this._retries = 0;
    }

    // Enter: a new line, or a message sent and an empty field. Either way no word before the cursor.
    newLine() {
        this._remember();
        this.before = '\n';
        this.after = this._typed = '';
        this._retries = 0;
    }

    type(text) {
        this._settleTap();
        this._typed += text;
        if (this.before !== null) {
            this._remember();
            this.before += text;
        } else if (/\s/.test(text)) {
            // Whatever was there, the next word starts here.
            this.before = this._typed;
        }
    }

    erase(number = 1) {
        this._settleTap();
        for (let i = 0; i < number; i++) {
            const known = this.before !== null;
            if (known) {
                this._remember();
                this.before = [...this.before].slice(0, -1).join('');
            }
            if (this._typed === '' && !known)
                this._retries = 0;
            this._typed = [...this._typed].slice(0, -1).join('');
        }
    }

    // A key right after a tap: the place of the cursor is not known yet.
    _settleTap() {
        if (this.tapDate && now() - this.tapDate < TAP_EFFECT && this.before !== null)
            this.lose();
        this.tapDate = 0;
    }

    eraseAfter(number) {
        this._remember();
        this.after = [...this.after].slice(number).join('');
    }

    _remember() {
        if (this.before === null)
            return;
        const oldest = now() - LATE;
        this._past = this._past.filter(({date}, i, all) => date > oldest || i > all.length - LATE_STATES);
        this._past.push({...this._here, date: now()});
    }

    get _here() {
        const start = lastLine(this.before);
        return {line: start + firstLine(this.after), place: count(start)};
    }

    // What the application says. date: when it said it. Returns 'changed', 'same', or 'later' to
    // look again in a moment.
    report(text, cursor, anchor, date) {
        // Firefox puts non-breaking spaces at the end of the text.
        const letters = [...text.replaceAll('\u00a0', ' ')];
        cursor = Math.min(cursor, letters.length);
        const moved = this.tapDate && date > this.tapDate;
        if (cursor !== Math.min(anchor, letters.length)) {
            const changed = this.before !== null;
            // Rich text editors select for an instant while they change the page.
            if (changed && !moved && this._later(null))
                return 'later';
            this.forget();
            return changed ? 'changed' : 'same';
        }

        const views = this._views(letters, cursor);
        // Rich text editors report an empty line for an instant while they change the page.
        if (text === '\n' && this.before && !moved)
            return 'same';
        if (this.before !== null) {
            const here = this._here;
            if (views.some(view => this._same(view, here))) {
                this._retries = 0;
                const view = views.find(v => v.line === here.line);
                if (!moved || !view || view.place === here.place)
                    return 'same';
                return this._adopt(view.before, view.after);
            }
            const late = this._past.filter(past => !moved || past.date > this.tapDate - LATE / 2);
            if (late.some(past => views.some(view => this._same(view, past) && (!moved || view.place >= past.place))))
                return moved ? this._later('same') : 'same';
        } else {
            // Nothing has moved yet: wait for it.
            const last = this._past.at(-1);
            if (last && !this._typed && this._retries < RETRIES &&
                views.some(view => this._same(view, last) && view.place === last.place))
                return this._later('same');
        }

        if (this.before !== null && !moved && this._retries < 1)
            return this._later('same');
        const found = this._complete(letters, cursor);
        if (found) {
            const typed = this._typed;
            this._adopt(found.before, found.after);
            this._typed = typed;
            // The same late report may come again.
            this._past = views.map(({line, place}) => ({line, place, date: now()}));
            return 'changed';
        }
        const later = this._later(null);
        if (later)
            return later;
        // The application has changed the text itself.
        if (this.before !== null)
            return this._adopt(letters.slice(0, cursor).join(''), letters.slice(cursor).join(''));
        return 'same';
    }

    _later(otherwise) {
        if (this._retries >= RETRIES)
            return otherwise;
        this._retries++;
        return 'later';
    }

    _adopt(before, after) {
        this.before = before;
        this.after = after;
        this._typed = '';
        this._past = [];
        this.tapDate = this._retries = 0;
        return 'changed';
    }

    // The line of the cursor. Rich text editors on the web end theirs with a line break, which Firefox
    // may put before the cursor.
    _views(letters, cursor) {
        const places = [cursor];
        if (cursor === letters.length && letters.at(-1) === '\n')
            places.push(cursor - 1);
        return places.map(place => {
            const [before, after] = [letters.slice(0, place).join(''), letters.slice(place).join('')];
            const start = lastLine(before);
            return {before, after, line: start + firstLine(after), place: count(start), length: letters.length};
        });
    }

    _same(view, {line, place}) {
        if (view.line === line)
            return true;
        if (view.length < LONG)
            return false;
        const near = [...line].slice(Math.max(0, place - 120), place + 60).join('');
        return near.length > 60 && view.line.includes(near);
    }

    // The text of a report, with the letters typed since that it may lack.
    _complete(letters, cursor) {
        const typed = [...this._typed];
        const end = letters.at(-1) === '\n' ? letters.length - 1 : letters.length;
        for (let missing = 0; missing <= Math.min(MISSING, typed.length); missing++) {
            const there = typed.slice(0, typed.length - missing).join('');
            // The cursor has often moved before the text.
            const places = missing ? [cursor >= end ? end : Math.max(0, cursor - missing)] : [Math.min(cursor, end), cursor];
            for (const place of places) {
                const before = letters.slice(0, place).join('');
                if (before.endsWith(there))
                    return {before: before + typed.slice(typed.length - missing).join(''), after: letters.slice(place).join('')};
            }
        }
        return null;
    }
}
