// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const CLASS_PREFIX = 'class:';
const DEFAULT_ICON = 'application-x-executable';

const simplify = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// The list of applications where a tap on a text field opens the keyboard.
class HelpedApps {
    constructor(window, group, settings) {
        this._settings = settings;
        const add = new Adw.ButtonRow({title: _('Add an app'), start_icon_name: 'list-add-symbolic'});
        add.connect('activated', () => this._choose(window));

        let rows = [];
        const show = () => {
            for (const row of [...rows, add]) {
                if (row.get_parent())
                    group.remove(row);
            }
            const present = this._ids.map(id => this._describe(id)).filter(app => app);
            rows = this._sort(present).map(app => {
                const row = this._row(app);
                const remove = new Gtk.Button({
                    icon_name: 'user-trash-symbolic', tooltip_text: _('Remove'),
                    valign: Gtk.Align.CENTER, css_classes: ['flat'],
                });
                remove.connect('clicked', () => this._save(this._ids.filter(id => id !== app.id)));
                row.add_suffix(remove);
                return row;
            });
            for (const row of [...rows, add])
                group.add(row);
        };
        settings.connect('changed::helped-apps', show);
        show();
    }

    get _ids() {
        return this._settings.get_strv('helped-apps');
    }

    _save(ids) {
        this._settings.set_strv('helped-apps', ids);
    }

    // null if the application is not installed: it stays in the list without being shown.
    _describe(id) {
        if (id.startsWith(CLASS_PREFIX))
            return {id, name: id.slice(CLASS_PREFIX.length), detail: _('Window without a launcher'), icon: null};
        this._apps ??= new Map(Gio.AppInfo.get_all().map(info => [info.get_id(), info]));
        const info = this._apps.get(id);
        return info ? {id, name: info.get_display_name(), detail: '', icon: info.get_icon()} : null;
    }

    _sort(apps) {
        return apps.sort((a, b) => a.name.localeCompare(b.name));
    }

    _row(app) {
        const row = new Adw.ActionRow({title: app.name, subtitle: app.detail, use_markup: false});
        const image = app.icon ? Gtk.Image.new_from_gicon(app.icon) : Gtk.Image.new_from_icon_name(DEFAULT_ICON);
        image.pixel_size = 32;
        row.add_prefix(image);
        return row;
    }

    _choose(window) {
        this._apps = null; // an application may have been installed since
        const ids = [
            ...Gio.AppInfo.get_all().filter(info => info.should_show()).map(info => info.get_id()),
            ...this._settings.get_strv('windows-without-launcher').map(name => CLASS_PREFIX + name),
        ].filter(id => id && !this._ids.includes(id));
        const apps = this._sort(ids.map(id => this._describe(id)).filter(app => app));

        const search = new Gtk.SearchEntry({
            placeholder_text: _('Search'), margin_start: 12, margin_end: 12, margin_bottom: 6,
        });
        const list = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list'], valign: Gtk.Align.START,
            margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 12,
        });
        list.set_placeholder(new Gtk.Label({label: _('No app with this name'), margin_top: 24, margin_bottom: 24}));
        const view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({child: list, vexpand: true})});
        view.add_top_bar(new Adw.HeaderBar());
        view.add_top_bar(search);
        const dialog = new Adw.Dialog({
            title: _('Add an app'), child: view, content_width: 480, content_height: 640,
        });

        const names = new Map();
        for (const app of apps) {
            const row = this._row(app);
            row.activatable = true;
            row.connect('activated', () => {
                this._save([...this._ids, app.id]);
                dialog.close();
            });
            names.set(row, simplify(app.name));
            list.append(row);
        }
        list.set_filter_func(row => names.get(row).includes(simplify(search.text)));
        search.connect('search-changed', () => list.invalidate_filter());
        dialog.present(window);
    }
}

export default class TwoThumbsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        const page = new Adw.PreferencesPage();
        window.add(page);
        this._addLook(page, settings);
        this._addWords(page, settings);
        this._addVibration(page, settings);
        new HelpedApps(window, this._group(page, _('Apps that need help'),
            _('In these apps, tapping a text field opens the keyboard. Only add those where it does not come by itself.')), settings);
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

        const split = this._group(page, _('Split keyboard'));
        split.add(this._switch(settings, 'split', _('Split in landscape'),
            _('One half under each thumb. The middle letters are on both sides.')));
        const width = this._number(settings, 'split-width', _('Width of each half (% of the screen)'));
        settings.bind('split', width, 'sensitive', Gio.SettingsBindFlags.GET);
        split.add(width);

        const look = this._group(page, _('Look'));
        look.add(this._choice(settings, 'theme', _('Colours'),
            {auto: _('Same as GNOME'), light: _('Light'), dark: _('Dark')}));
        look.add(this._switch(settings, 'flick', _('Slide down for digits and signs'),
            _('Each letter shows in small what it types when you slide down on it.')));
        look.add(this._switch(settings, 'popups', _('Letter popups'),
            _('If TouchUp shows its own, those are kept instead.')));
    }

    _addWords(page, settings) {
        const group = this._group(page, _('Bar above the keys'));
        group.add(this._switch(settings, 'edit-keys', _('Cut, copy and paste'),
            _('A button at the left of the bar. While it is on, sliding on the space bar selects.')));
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
