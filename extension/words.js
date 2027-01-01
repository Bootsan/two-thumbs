// SPDX-License-Identifier: GPL-2.0-or-later
// Words suggested above the keys. words.py looks them up in a separate process: typing never waits
// for it, and if it fails the keyboard carries on without it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {FieldText} from './text.js';

const COUNT = 3;
const REST_OF_WORD = /^\p{L}*(?:['’-]\p{L}+)*/u;
const TOKEN = /\p{L}+(?:['’-]\p{L}+)*['’]?$/u;
// The application takes a moment to report its text after a key.
const SYNC_DELAY = 180;
const RETRY_DELAY = 250;
const COMPARED_LENGTH = 200;
// These signs stick to the word: remove the space added with the suggestion.
const GLUED = [',', '.', ')'];

export class Words {
    constructor(folder, settings) {
        this._program = GLib.build_filenamev([folder, 'words.py']);
        this._settings = settings;
        this._number = 0;
        this._failures = 0;
        this._field = new FieldText();
        this._tapped = false; // the cursor was put there with a finger
        this._lastTyped = 0;
        this._lastText = 0;
        this._spaceAdded = false;
        this._buttons = [];

        Main.inputMethod.connectObject('surrounding-text-set', () => {
            this._lastText = GLib.get_monotonic_time();
            this._syncLater();
        }, this);
        global.display.connectObject('notify::focus-window', () => this.forgetText(), this);
        for (const name of ['words-forgotten', 'word-languages'])
            settings.connectObject(`changed::${name}`, () => this._stop(), this);
    }

    destroy() {
        Main.inputMethod.disconnectObject(this);
        global.display.disconnectObject(this);
        this._settings.disconnectObject(this);
        clearTimeout(this._syncTimer);
        this._stop();
        this._keyboard = null;
        this.box = null;
        this._buttons = [];
    }

    // ---------- Bar ----------

    attach(keyboard, choose) {
        this._keyboard = keyboard;
        this.box = new St.BoxLayout({x_expand: true});
        this.box.layout_manager.homogeneous = true;
        keyboard._suggestions.add_child(this.box);
        this._buttons = [];
        for (let i = 0; i < COUNT; i++) {
            const label = new St.Label({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const button = new St.Button({child: label, x_expand: true, style_class: 'two-thumbs-word'});
            button.connect('clicked', () => {
                const word = button.held ?? button.word;
                button.held = null;
                if (word)
                    choose(word);
            });
            // The words may change between the moment the finger lands and the moment it lifts.
            button.connect('notify::pressed', () => {
                if (button.pressed)
                    button.held = button.word;
            });
            this.box.add_child(button);
            this._buttons.push(button);
        }
        // The best word in the middle.
        this._order = [this._buttons[1], this._buttons[0], this._buttons[2]];
        this._show([]);

        // GNOME's own bar is for its own suggestions, which would send every letter through IBus.
        keyboard.addSuggestion = keyboard.resetSuggestions = keyboard.setSuggestionsVisible = () => {};
        keyboard._keyboardController.setOskCompletion = async () => {};
        keyboard._keyboardController.connect('purpose-changed', () => this.forgetText());
        keyboard.connect('destroy', () => {
            if (this._keyboard === keyboard) {
                this._keyboard = null;
                this.box = null;
                this._buttons = [];
            }
        });
    }

    get _onLetters() {
        const {_currentPage: page, _layers: pages} = this._keyboard;
        return !!page && (page === pages?.['default'] || page === pages?.['shift']);
    }

    pageChanged(keyboard) {
        if (keyboard !== this._keyboard || this._onLetters === this._wereLetters)
            return;
        this._wereLetters = this._onLetters;
        this._ask();
    }

    isOn(keyboard) {
        return keyboard === this._keyboard;
    }

    get buttons() {
        return this._buttons;
    }

    // No passwords, terminals, addresses or numbers.
    get allowed() {
        const {contentPurpose: purpose, content_hints: hints} = Main.inputMethod;
        const {NORMAL, ALPHA, NAME} = Clutter.InputContentPurpose;
        const {HIDDEN_TEXT, SENSITIVE_DATA} = Clutter.InputContentHintFlags;
        return !!this._languages && [NORMAL, ALPHA, NAME].includes(purpose) && !(hints & (HIDDEN_TEXT | SENSITIVE_DATA));
    }

    _show(words, place = null) {
        this._shownPlace = place;
        this._order?.forEach((button, i) => {
            button.word = words[i] ?? null;
            button.child.text = words[i] ?? '';
            button.reactive = !!words[i];
        });
    }

    // ---------- Text around the cursor ----------

    get token() {
        return this._text?.match(TOKEN)?.[0] ?? '';
    }

    // The end of the word, when the cursor is inside it.
    get _wordEnd() {
        const [end] = this._following.match(REST_OF_WORD);
        return this.token || /^\p{L}/u.test(end) ? end : '';
    }

    // Where the word at the cursor starts, and what follows it: the same while it is being typed.
    get _place() {
        const text = this._text ?? '';
        const end = this._wordEnd;
        return JSON.stringify([text.slice(0, text.length - this.token.length).slice(-COMPARED_LENGTH),
            this._following.slice(end.length, COMPARED_LENGTH), end]);
    }

    get _text() {
        return this._field.before;
    }

    get _following() {
        return this._field.after;
    }

    forgetText() {
        this._field.forget();
        this._spaceAdded = this._tapped = false;
        this._show([]);
        this._syncLater();
    }

    // A finger on the window may have moved the cursor or emptied the field.
    tap() {
        this._field.tap();
        this._tapped = true;
        this._spaceAdded = false;
        this._syncLater();
    }

    // Called for every piece of text, before it is sent. Returns how many letters to erase first.
    type(text) {
        this._settleTap();
        // An application that never gives its text: start from nothing.
        if (this._text === null && typeof Main.inputMethod.getSurroundingText()[0] !== 'string')
            this._field.before = '';
        const word = this._wordEnd ? '' : this.token;
        const glue = this._spaceAdded && GLUED.includes(text);
        if (glue)
            this._field.erase();
        this._field.type(text);
        this._changed();
        if (word && !this._wordSuggested && !/^[\p{L}'’-]/u.test(text) && this._mayLearn())
            this._send({learn: word});
        this._wordSuggested = false;
        return glue ? 1 : 0;
    }

    erase(count = 1) {
        this._settleTap();
        this._field.erase(count);
        this._changed();
    }

    // A key soon after a tap: read now where the tap put the cursor, if the application has said it.
    _settleTap() {
        if (this._field.tapDate && this._lastText / 1000 > this._field.tapDate)
            this._sync();
    }

    // How many letters to erase for the last word, or 1 if it is unknown.
    get lastWordLength() {
        return [...this._text?.match(/\S*\s*$/)?.[0] ?? ''].length || 1;
    }

    // Keys whose effect on the text is unknown: arrows, paste...
    move() {
        this._field.lose();
        this._changed();
    }

    enter() {
        this._field.newLine();
        this._changed();
    }

    // The letters after the cursor are about to be erased.
    eraseAfter(count) {
        this._field.eraseAfter(count);
    }

    // What to erase on each side of the cursor and type for this word, or null if it no longer
    // matches the text.
    replace(word) {
        const token = this.token;
        // Words for another place in the text, or for the word before.
        if (this._text === null || this._shownPlace !== this._place)
            return null;
        const [old, added] = [[...token], [...word]];
        let common = 0;
        while (common < old.length && old[common] === added[common])
            common++;
        const end = this._wordEnd;
        const spaced = /^[\s,.;:!?)]/.test(this._following.slice(end.length)) && this._following.slice(end.length) !== '\n';
        const resume = word.endsWith("'") || spaced ? '' : ' ';
        return {
            eraseAfter: [...end].length, erase: old.length - common,
            type: added.slice(common).join('') + resume,
        };
    }

    wordChosen() {
        this._spaceAdded = this._text?.endsWith(' ') ?? false;
        this._wordSuggested = !this._spaceAdded;
    }

    _changed() {
        this._spaceAdded = this._tapped = false;
        this._lastTyped = GLib.get_monotonic_time();
        this._ask();
        this._syncLater();
    }

    _syncLater(delay = SYNC_DELAY) {
        clearTimeout(this._syncTimer);
        this._syncTimer = setTimeout(() => this._sync(), delay);
    }

    _sync() {
        this._syncTimer = 0;
        if (this._lastText < this._lastTyped)
            return;
        const [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
        if (typeof text !== 'string')
            return;
        const result = this._field.report(text, cursor, anchor, this._lastText / 1000);
        if (result === 'later') {
            this._syncLater(RETRY_DELAY);
        } else if (result === 'changed') {
            this._spaceAdded = false;
            this._ask();
        }
    }

    // ---------- Process ----------

    _mayLearn() {
        return this.allowed && this._settings.get_boolean('learn-words') &&
            !/Navigation privée|Private Browsing|InPrivate|Incognito/i.test(global.display.focus_window?.title ?? '');
    }

    _ask() {
        if (this._text === null || !this.allowed || !this._keyboard?.mapped || !this._onLetters) {
            this._number++; // an answer on its way no longer counts
            this._show([]);
            return;
        }
        this._askedPlace = this._place;
        this._sendLayout();
        const {_currentPage: page, _layers: pages} = this._keyboard;
        // On a word already written, suggest what could take its place.
        const end = this._wordEnd;
        this._send({
            n: ++this._number, before: this._text.slice(-400) + end,
            shift: !!page && page === pages?.['shift'],
            replace: !!end || this._tapped && !!this.token,
        });
    }

    // Automatic, from the language and regional formats of the system, and from the keyboard layouts:
    // many French speakers keep their system in English. Other languages have no words yet, so no bar.
    get _languages() {
        const choice = this._settings.get_string('word-languages');
        if (choice !== 'auto')
            return choice;
        const system = GLib.get_language_names()[0];
        const region = new Gio.Settings({schema_id: 'org.gnome.system.locale'}).get_string('region');
        const formats = ['LC_TIME', 'LC_NUMERIC', 'LC_MONETARY'].map(name => GLib.getenv(name) ?? '');
        const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'})
            .get_value('sources').deepUnpack().map(([, id]) => id);
        if ([system, region, ...formats, ...sources].some(name => /^fr([_+]|$)/.test(name)))
            return 'fr,en';
        return /^(en|C|POSIX)/.test(system) ? 'en' : '';
    }

    // Typos depend on which keys touch each other: QWERTY, AZERTY, QWERTZ...
    _sendLayout() {
        const page = this._keyboard._currentPage;
        if (page === this._layoutPage)
            return;
        const letters = page.get_children()
            .filter(key => /^\p{L}$/u.test(key.keyButton?.label ?? ''))
            .map(key => {
                const [x, y] = key.get_transformed_position();
                const [width, height] = key.get_transformed_size();
                return {letter: key.keyButton.label.toLowerCase(), x: x + width / 2, y: y + height / 2, width, height};
            });
        // New keys have no place yet: wait for the next time.
        if (!page.has_allocation() || letters.some(({x, width}) => !Number.isFinite(x) || width <= 0))
            return;
        this._layoutPage = page;
        const neighbours = {};
        for (const a of letters) {
            // On the split keyboard, some letters are there twice.
            const around = letters.filter(b => a.letter !== b.letter &&
                Math.abs(a.x - b.x) < a.width * 1.2 && Math.abs(a.y - b.y) < a.height * 1.2);
            neighbours[a.letter] = [...new Set([...neighbours[a.letter] ?? '', ...around.map(b => b.letter)])].join('');
        }
        this._send({neighbours});
    }

    prepare() {
        if (this._process || this._failures > 2)
            return;
        try {
            const process = Gio.Subprocess.new(['python3', '-I', this._program, '--languages', this._languages],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            this._process = process;
            this._layoutPage = null;
            this._stdin = process.get_stdin_pipe();
            this._read(process, new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}));
        } catch (error) {
            this._failures++;
            console.log(`Two Thumbs: no suggested words (${error.message})`);
        }
    }

    _read(process, stdout) {
        stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
            let line = null;
            try {
                [line] = stdout.read_line_finish_utf8(result);
            } catch {
                // Handled like the end of the process.
            }
            if (this._process !== process)
                return;
            if (line === null) {
                this._failures++;
                console.log('Two Thumbs: the word process stopped');
                this._stop();
                return;
            }
            const answer = JSON.parse(line);
            if (answer.n === this._number && this._text !== null)
                this._show(answer.words, this._askedPlace);
            this._read(process, stdout);
        });
    }

    _send(message) {
        this.prepare();
        try {
            this._stdin?.write(new TextEncoder().encode(`${JSON.stringify(message)}\n`), null);
        } catch {
            this._stop();
        }
    }

    // The process stops when its input closes.
    _stop() {
        this._process = null;
        this._stdin?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._stdin = null;
        this._show([]);
    }
}
