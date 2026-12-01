'use strict';
// Small syntax highlighter for reply code blocks. It colours comments,
// strings, numbers, keywords and calls with VS Code theme variables, and
// only builds text nodes and spans, so no markup from a reply is parsed.
(() => {
    const words = list => new Set(list.split(' '));
    const C_LIKE = words('if else for while do switch case default break continue return goto sizeof typedef struct union enum const static extern volatile inline void char short int long float double signed unsigned bool true false null nullptr NULL class public private protected virtual override template typename namespace using new delete this try catch throw final abstract interface extends implements package import func var let fn mut impl trait pub use mod match loop where self Self as in is go defer chan select type range map struct guard protocol extension init deinit some any async await yield');
    const JS = words('if else for while do switch case default break continue return function var let const new delete typeof instanceof in of void this class extends super import export from as async await yield try catch finally throw true false null undefined static get set constructor type interface enum implements readonly declare keyof namespace');
    const PY = words('def class if elif else for while break continue return import from as with try except finally raise pass lambda yield global nonlocal assert del in is not and or True False None async await match case self');
    const SH = words('if then else elif fi for while until do done case esac in function return local export source echo cd exit set unset readonly shift test');
    const SQL = words('select from where and or not insert into values update set delete create table index view drop alter join left right inner outer on group by order having limit offset as distinct union all null is primary key references default case when then else end');
    const LANGS = {
        js: {words: JS, line: '//', block: true, quotes: '\'"`'},
        py: {words: PY, line: '#', quotes: '\'"'},
        c: {words: C_LIKE, line: '//', block: true, quotes: '\'"`'},
        sh: {words: SH, line: '#', quotes: '\'"'},
        sql: {words: SQL, line: '--', block: true, quotes: '\'"', fold: true},
        css: {words: new Set(), block: true, quotes: '\'"'},
        json: {words: words('true false null'), quotes: '"'},
        yaml: {words: words('true false null yes no on off'), line: '#', quotes: '\'"'},
        markup: {markup: true},
        diff: {diff: true}
    };
    const ALIASES = {
        javascript:'js', jsx:'js', ts:'js', typescript:'js', tsx:'js', mjs:'js', cjs:'js', node:'js',
        python:'py', python3:'py', c:'c', h:'c', cpp:'c', 'c++':'c', cc:'c', hpp:'c', objc:'c', m:'c', swift:'c', go:'c', golang:'c',
        rust:'c', rs:'c', java:'c', kotlin:'c', kt:'c', cs:'c', csharp:'c', metal:'c', zig:'c', php:'c', dart:'c', scala:'c',
        sh:'sh', bash:'sh', zsh:'sh', shell:'sh', console:'sh', fish:'sh', makefile:'sh', make:'sh', dockerfile:'sh',
        sql:'sql', css:'css', scss:'css', less:'css', json:'json', jsonc:'json', yaml:'yaml', yml:'yaml', toml:'yaml', ini:'yaml',
        html:'markup', xml:'markup', svg:'markup', vue:'markup', diff:'diff', patch:'diff', ruby:'py', rb:'py', lua:'sql'
    };

    function span(className, text) {
        const node = document.createElement('span');
        node.className = className;
        node.textContent = text;
        return node;
    }
    function escape(text) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

    function codeTokens(spec) {
        const parts = [];
        if (spec.line) parts.push(escape(spec.line) + '[^\\n]*');
        if (spec.block) parts.push('/\\*[\\s\\S]*?(?:\\*/|$)');
        if (spec === LANGS.py) parts.push('"""[\\s\\S]*?(?:"""|$)', "'''[\\s\\S]*?(?:'''|$)");
        for (const q of spec.quotes) parts.push(q === '`' ? '`(?:\\\\[\\s\\S]|[^`\\\\])*`?' : escape(q) + '(?:\\\\.|[^' + escape(q) + '\\\\\\n])*' + escape(q) + '?');
        parts.push('\\b(?:0[xX][\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b', '[A-Za-z_$][\\w$]*');
        return new RegExp(parts.map(p => '(' + p + ')').join('|'), 'g');
    }

    function highlightCode(code, text, spec) {
        const pattern = codeTokens(spec);
        const commentIndex = (spec.line ? 1 : 0) + (spec.block ? 1 : 0) + (spec === LANGS.py ? 2 : 0);
        const stringEnd = commentIndex + spec.quotes.length;
        let last = 0, match;
        while ((match = pattern.exec(text))) {
            const group = match.slice(1).findIndex(value => value !== undefined);
            if (match.index > last) code.append(text.slice(last, match.index));
            const token = match[0];
            const pyDoc = spec === LANGS.py && (group === 1 || group === 2) && spec.line;
            if (group < commentIndex && !pyDoc) code.append(span('tok-c', token));
            else if (group < stringEnd) code.append(span('tok-s', token));
            else if (group === stringEnd) code.append(span('tok-n', token));
            else if (spec.words.has(spec.fold ? token.toLowerCase() : token)) code.append(span('tok-k', token));
            else if (text[pattern.lastIndex] === '(') code.append(span('tok-f', token));
            else code.append(token);
            last = pattern.lastIndex;
        }
        code.append(text.slice(last));
    }

    function highlightMarkup(code, text) {
        const pattern = /(<!--[\s\S]*?(?:-->|$))|(<\/?[\w:-]+)|([\w:-]+)(=)("[^"]*"?|'[^']*'?)|(\/?>)/g;
        let last = 0, match;
        while ((match = pattern.exec(text))) {
            if (match.index > last) code.append(text.slice(last, match.index));
            if (match[1]) code.append(span('tok-c', match[1]));
            else if (match[2]) code.append(span('tok-k', match[2]));
            else if (match[3]) code.append(span('tok-f', match[3]), match[4], span('tok-s', match[5]));
            else code.append(span('tok-k', match[6]));
            last = pattern.lastIndex;
        }
        code.append(text.slice(last));
    }

    function highlightDiff(code, text) {
        for (const line of text.split(/(?<=\n)/)) {
            const kind = /^\+(?!\+\+)/.test(line) ? 'tok-add' : /^-(?!--)/.test(line) ? 'tok-del' : /^@@/.test(line) ? 'tok-k' : '';
            code.append(kind ? span(kind, line) : line);
        }
    }

    /** Replace the text of `code` with highlighted spans for `language`. */
    window.highlightCodeBlock = (code, language) => {
        const key = String(language || '').toLowerCase();
        const spec = Object.hasOwn(LANGS, key) ? LANGS[key] : LANGS[ALIASES[key]];
        const text = code.textContent;
        if (!spec || !text || text.length > 200000) return;
        code.replaceChildren();
        if (spec.markup) highlightMarkup(code, text);
        else if (spec.diff) highlightDiff(code, text);
        else highlightCode(code, text, spec);
    };
})();
