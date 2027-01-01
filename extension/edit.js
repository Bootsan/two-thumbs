// SPDX-License-Identifier: GPL-2.0-or-later
// Cut, copy, paste and select all, above the keys. They send the usual shortcuts, so they work in
// applications that have nothing for fingers.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class EditKeys {
    // run(action) queues an action behind the text being typed.
    constructor(keyboard, {labels, words, run, onUsed, onChanged}) {
        this._run = run;
        this._onUsed = onUsed;
        this._onChanged = onChanged;
        this._words = words;
        this._open = false;

        const bar = keyboard._suggestions;
        this._toggle = new St.Button({
            child: new St.Icon({icon_name: 'edit-copy-symbolic'}),
            style_class: 'two-thumbs-edit-toggle',
            accessible_name: labels.edit,
        });
        this._toggle.connect('clicked', () => this.setOpen(!this._open));
        bar.insert_child_at_index(this._toggle, 0);

        this._box = new St.BoxLayout({x_expand: true});
        this._box.layout_manager.homogeneous = true;
        bar.add_child(this._box);
        this._buttons = {};
        for (const [name, key] of [
            ['all', Clutter.KEY_a],
            ['cut', Clutter.KEY_x],
            ['copy', Clutter.KEY_c],
            ['paste', Clutter.KEY_v],
        ]) {
            const button = new St.Button({label: labels[name], x_expand: true, style_class: 'two-thumbs-edit'});
            button.connect('clicked', () => this._press(keyboard, name, key));
            this._box.add_child(button);
            this._buttons[name] = button;
        }
        this.update();
    }

    // While it is open, sliding on the space bar selects instead of only moving the cursor.
    get selecting() {
        return this._open && !this._terminal;
    }

    get open() {
        return this._open;
    }

    get box() {
        return this._box;
    }

    get toggleWidth() {
        return this._toggle.get_preferred_width(-1)[1] + this._toggle.margin_left + this._toggle.margin_right;
    }

    get own() {
        return [this._toggle, this._box];
    }

    get _terminal() {
        return Main.inputMethod.contentPurpose === Clutter.InputContentPurpose.TERMINAL;
    }

    setOpen(open) {
        this._open = open;
        this.update();
    }

    // Where no words are suggested, the keys take the free room.
    update() {
        const words = this._words()?.allowed ?? false;
        const {PASSWORD, PIN} = Clutter.InputContentPurpose;
        const secret = [PASSWORD, PIN].includes(Main.inputMethod.contentPurpose);
        const visible = !Main.sessionMode.isLocked;
        this._toggle.visible = visible && !this._terminal;
        this._box.visible = visible && (this._open || !words);
        const wordBox = this._words()?.box;
        if (wordBox)
            wordBox.visible = words && !this._box.visible;
        this._buttons.all.visible = !this._terminal;
        this._buttons.cut.visible = !this._terminal && !secret;
        this._buttons.copy.visible = !secret;
        if (this._open)
            this._toggle.add_style_pseudo_class('checked');
        else
            this._toggle.remove_style_pseudo_class('checked');
        this._onChanged();
    }

    _press(keyboard, name, key) {
        const controller = keyboard._keyboardController;
        // In a terminal, Ctrl+C stops the program.
        const held = this._terminal
            ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L]
            : [Clutter.KEY_Control_L];
        this._run(() => {
            held.forEach(k => controller.keyvalPress(k));
            controller.keyvalPress(key);
            controller.keyvalRelease(key);
            held.reverse().forEach(k => controller.keyvalRelease(k));
        });
        this._onUsed();
        if (name !== 'all')
            this.setOpen(false);
    }
}
