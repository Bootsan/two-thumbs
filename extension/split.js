// SPDX-License-Identifier: GPL-2.0-or-later
// Cuts the rows of a GNOME layout in two, one half for each thumb, with an empty space between them.

const isSpace = key => key.strings?.[0] === ' ';
export const isSign = key => !!key.strings?.length && !key.action && !key.keyval && !isSpace(key);
const copy = key => ({...key, strings: key.strings && [...key.strings], width: key.width ?? 1});
const total = keys => keys.reduce((sum, key) => sum + key.width, 0);

function cutRow(row) {
    const keys = row.map(copy);
    const offset = keys[0]?.leftOffset ?? 0;
    keys.forEach(key => delete key.leftOffset);

    const space = keys.findIndex(isSpace);
    if (space >= 0) {
        const [left, right] = [keys.slice(0, space), keys.slice(space + 1)];
        return {space: keys[space], left, right, offset, minLeft: total(left) + 1, minRight: total(right) + 1};
    }

    const signs = keys.filter(isSign);
    const middle = signs[Math.ceil(signs.length / 2) - 1];
    const cut = middle ? keys.indexOf(middle) + 1 : Math.ceil(keys.length / 2);
    const [left, right] = [keys.slice(0, cut), keys.slice(cut)];
    // The last letter of the left half is on both sides: either thumb can take it.
    if (middle)
        right.unshift(copy(middle));
    // Delete, Enter and Shift end the row: they take the room that is left.
    const last = right.at(-1);
    if (last && !isSign(last))
        last.width = 1;
    // Some layouts of GNOME forget to indent the row of the "a".
    const indent = offset || (signs.length === 9 && isSign(keys[0]) ? 0.5 : 0);
    return {left, right, offset: indent, minLeft: indent + total(left), minRight: total(right),
        start: middle ? indent + total(left) - middle.width : undefined};
}

// The usual layouts, arranged like Apple's split keyboard: five letters or so on each side, only the
// inner letter of the second and third rows on both sides, Delete and Enter under the right thumb.
// Returns null for the other layouts (terminal...).
function compactPages(pages, share) {
    const parts = pages.map(rows => {
        if (rows.length !== 4)
            return null;
        const [top, home, bottom, last] = rows.map(row => row.map(copy));
        const space = last.findIndex(isSpace);
        const deleteKey = top.pop(), enter = home.pop(), shift = bottom.shift();
        if (deleteKey.action !== 'delete' || !enter.keyval || shift?.action !== 'levelSwitch' ||
            bottom.pop()?.action !== 'levelSwitch' || last[0].action !== 'levelSwitch' || space < 0 ||
            ![top, home, bottom].every(row => row.length && row.every(isSign)))
            return null;
        // The comma and the full stop go next to the space bar.
        const marks = last.slice(space + 1).filter(isSign);
        while ([',', '.'].includes(bottom.at(-1)?.strings[0]))
            marks.unshift(bottom.pop());
        const find = action => last.find(key => key.action === action);
        return {
            top, home, bottom, deleteKey, enter, shift, marks, space: last[space],
            mode: last[0], signs: last.slice(1, space).filter(isSign),
            language: find('languageMenu'), hide: find('hide'), emoji: find('emoji'),
        };
    });
    if (parts.includes(null))
        return null;

    const [{top: letters, home}] = parts;
    const half = Math.floor(letters.length / 2);
    const indent = home[0].leftOffset || home.length < letters.length ? 0.5 : 0;
    const size = (key, width) => ({...copy(key), width, leftOffset: 0});

    const cut = parts.map(part => {
        // The inner letter is on both sides.
        const both = (row, count) => {
            const keys = row.map(key => size(key, 1));
            const right = keys.slice(count);
            return [keys.slice(0, count), right.length ? [copy(keys[count - 1]), ...right] : []];
        };
        const top = part.top.map(key => size(key, 1));
        const [homeLeft, homeRight] = both(part.home, half);
        const [bottomLeft, bottomRight] = both(part.bottom, half - 1);
        const signs = [...part.signs];
        // Hide stays at the same place on every page.
        const second = signs.length > 1 ? signs.shift() : part.language;
        const tools = [part.mode, second, part.hide, part.signs.length ? null : part.emoji, ...signs].filter(key => key);
        return [
            {left: top.slice(0, half), right: top.slice(half), start: 1 - indent},
            {left: homeLeft, right: homeRight, offset: indent},
            {left: [size(part.shift, 1 + indent), ...bottomLeft], right: [...bottomRight, size(part.deleteKey, 1)], stretch: true},
            {
                left: tools.map(key => size(key, 1)), leftSpace: size(part.space, 1),
                right: [size(part.space, 1), ...part.marks.map(key => size(key, 1)), size(part.enter, 1.5)],
            },
        ];
    });

    const rows = cut.flat();
    const left = Math.max(...rows.map(row => (row.offset ?? 0) + total(row.left) + (row.leftSpace ? 1 : 0)));
    const right = Math.max(...rows.map(row => (row.start ?? 0) + total(row.right)));
    const columns = Math.max(left + right + 0.5, Math.round(2 * right / share) / 2);

    const fill = row => {
        const keys = {left: [...row.left], right: row.right};
        if (row.leftSpace) {
            keys.left.push({...row.leftSpace, width: left - total(keys.left)});
            keys.right[0].width += right - total(keys.right);
        } else if (row.stretch) {
            keys.right.at(-1).width += right - total(keys.right);
        }
        const offset = row.offset ?? 0;
        keys.left[0].leftOffset = offset;
        if (keys.right.length)
            keys.right[0].leftOffset = columns - right + (row.start ?? 0) - offset - total(keys.left);
        return [...keys.left, ...keys.right];
    };
    return {
        pages: cut.map(page => page.map(fill)),
        gap: {start: left, width: columns - left - right},
        left: left / columns, right: right / columns,
    };
}

// pages: for each page, its rows of keys. share: width of the right half, in parts of the keyboard.
// Returns the same pages with their gaps, the place of the gap in columns,
// and the part of the keyboard each half takes.
export function splitPages(pages, share) {
    const compact = compactPages(pages, share);
    if (compact)
        return compact;

    const cut = pages.map(rows => rows.map(cutRow));
    // The rows of the right half are staggered as on the whole keyboard, by one key at most.
    for (const page of cut) {
        const first = Math.min(...page.map(row => row.start ?? Infinity));
        for (const row of page) {
            row.indent = row.start === undefined ? 0 : Math.min(row.start - first, 1);
            row.minRight += row.indent;
        }
    }
    const rows = cut.flat();
    // The same for every page: a key must not change size when the page does.
    const left = Math.max(...rows.map(row => row.minLeft));
    const right = Math.max(...rows.map(row => row.minRight));
    const columns = Math.max(left + right + 0.5, Math.round(2 * right / share) / 2);

    const fill = row => {
        const {space} = row;
        const keys = {left: [...row.left], right: [...row.right]};
        if (space) {
            keys.left.push({...copy(space), width: left - total(keys.left)});
            keys.right.unshift({...copy(space), width: right - total(keys.right)});
        } else {
            // Room left at the end of the left half: the next letter fits there too.
            const next = keys.right[1];
            if (next && isSign(next) && left - row.minLeft >= 1)
                keys.left.push(copy(next));
            const last = keys.right.at(-1);
            if (last && !isSign(last))
                last.width += right - row.indent - total(keys.right);
        }
        const offset = space ? 0 : row.offset;
        if (keys.left.length)
            keys.left[0].leftOffset = offset;
        if (keys.right.length)
            keys.right[0].leftOffset = columns - right + row.indent - (keys.left.length ? offset + total(keys.left) : 0);
        return [...keys.left, ...keys.right];
    };
    return {
        pages: cut.map(page => page.map(fill)),
        gap: {start: left, width: columns - left - right},
        left: left / columns, right: right / columns,
    };
}
