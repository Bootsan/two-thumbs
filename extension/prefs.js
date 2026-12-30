// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class TwoThumbsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        const page = new Adw.PreferencesPage();
        window.add(page);
        this._addLook(page, settings);
        this._addWords(page, settings);
        this._addVibration(page, settings);
    }

    _group(page, title, description = null) {
        const group = new Adw.PreferencesGroup({title, description});
        page.add(group);
        return group;
    }

    _switch(settings, name, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(name, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _number(settings, name, title, step = 1) {
        const [, range] = settings.settings_schema.get_key(name).get_range().recursiveUnpack();
        const row = new Adw.SpinRow({
            title,
            adjustment: new Gtk.Adjustment({lower: range[0], upper: range[1], step_increment: step}),
        });
        settings.bind(name, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _choice(settings, name, title, choices) {
        const values = Object.keys(choices);
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(Object.values(choices)),
            selected: values.indexOf(settings.get_string(name)),
        });
        row.connect('notify::selected', () => settings.set_string(name, values[row.selected]));
        return row;
    }

    _addLook(page, settings) {
        const height = this._group(page, _('Key height'),
            _('In % of the screen height. The keyboard changes live.'));
        height.add(this._number(settings, 'height-portrait', _('Portrait')));
        height.add(this._number(settings, 'height-landscape', _('Landscape')));

        const look = this._group(page, _('Look'));
        look.add(this._choice(settings, 'theme', _('Colours'),
            {auto: _('Same as GNOME'), light: _('Light'), dark: _('Dark')}));
        look.add(this._switch(settings, 'popups', _('Letter popups'),
            _('If TouchUp shows its own, those are kept instead.')));
    }

    _addWords(page, settings) {
        const group = this._group(page, _('Suggested words'));
        group.add(this._switch(settings, 'words', _('Word bar'), _('Three words above the keys.')));
        const languages = this._choice(settings, 'word-languages', _('Languages'), {
            'auto': _('Same as the system'),
            'fr,en': _('French and English'),
            'en': _('English'),
            'fr': _('French'),
        });
        const learn = this._switch(settings, 'learn-words', _('Remember my words'),
            _('Names, jargon… Kept on this device, never passwords.'));
        const forget = new Adw.ActionRow({title: _('Remembered words')});
        for (const row of [languages, learn])
            settings.bind('words', row, 'sensitive', Gio.SettingsBindFlags.GET);

        const button = new Gtk.Button({label: _('Erase'), valign: Gtk.Align.CENTER});
        button.connect('clicked', () => {
            const program = GLib.build_filenamev([this.path, 'words.py']);
            Gio.Subprocess.new(['python3', '-I', program, '--forget'], Gio.SubprocessFlags.NONE)
                .wait_async(null, process => {
                    const success = process.get_successful();
                    forget.subtitle = success ? _('Erased.') : _('They could not be erased.');
                    if (success)
                        settings.set_int('words-forgotten', settings.get_int('words-forgotten') % 1000 + 1);
                });
        });
        forget.add_suffix(button);
        for (const row of [languages, learn, forget])
            group.add(row);
    }

    _addVibration(page, settings) {
        const group = this._group(page, _('Vibration'));
        group.add(this._switch(settings, 'vibration', _('Vibrate on each key')));
        for (const [name, title, step] of [
            ['vibration-strength', _('Strength (%)'), 10],
            ['vibration-duration', _('Duration (milliseconds)'), 5],
        ]) {
            const row = this._number(settings, name, title, step);
            settings.bind('vibration', row, 'sensitive', Gio.SettingsBindFlags.GET);
            group.add(row);
        }

        const motor = new Adw.ActionRow({title: _('Vibration motor'), subtitle: '…'});
        const button = new Gtk.Button({label: _('Try'), valign: Gtk.Align.CENTER});
        motor.add_suffix(button);
        group.add(motor);

        const messages = {
            'ready': _('Ready (%s).'),
            'sent': _('Vibration sent to %s.'),
            'no-motor': _('No vibration motor found.'),
            'no-permission': _('Motor found (%s), but access is not allowed. Run install.sh again.'),
        };
        const ask = (...args) => {
            const program = GLib.build_filenamev([this.path, 'vibration.py']);
            try {
                Gio.Subprocess.new(['python3', '-I', program, ...args],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE)
                    .communicate_utf8_async(null, null, (process, result) => {
                        try {
                            const [, text] = process.communicate_utf8_finish(result);
                            const [status, detail = ''] = text.trim().split('\t');
                            motor.subtitle = (messages[status] ?? '%s').replace('%s', detail);
                        } catch (error) {
                            motor.subtitle = error.message;
                        }
                    });
            } catch (error) {
                motor.subtitle = error.message;
            }
        };
        button.connect('clicked', () => ask('--test',
            `${settings.get_int('vibration-strength')}`, `${settings.get_int('vibration-duration')}`));
        ask('--status');
    }
}
